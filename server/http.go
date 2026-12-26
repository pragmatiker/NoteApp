package main

import (
	"compress/gzip"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"log"
	"mime"
	"net/http"
	"strings"
	"sync"
	"time"
)

const (
	cookieName  = "noteapp_session"
	maxSyncBody = 32 << 20
)

// ProxyAuth leaves sign-in to a reverse proxy with forward auth, which names
// the signed-in user in a header. An empty User means password sign-in.
type ProxyAuth struct {
	User   string // the only user who may open the notes
	Header string
}

func (a ProxyAuth) enabled() bool { return a.User != "" }

// userOf returns the user the proxy named. More than one value means that a
// header sent by the client got through, so none of them can be trusted.
func (a ProxyAuth) userOf(r *http.Request) string {
	if values := r.Header.Values(a.Header); len(values) == 1 {
		return values[0]
	}
	return ""
}

type server struct {
	ctx   context.Context // ends when the server shuts down
	store *Store
	auth  ProxyAuth
	login loginLimiter

	mu        sync.Mutex
	listeners map[chan struct{}]struct{}
}

func NewServer(ctx context.Context, store *Store, auth ProxyAuth, dist fs.FS) http.Handler {
	s := &server{ctx: ctx, store: store, auth: auth, listeners: map[chan struct{}]struct{}{}}
	mux := http.NewServeMux()
	mux.HandleFunc("GET /api/health", func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(http.StatusNoContent) })
	mux.HandleFunc("GET /api/session", s.handleSession)
	if auth.enabled() {
		mux.HandleFunc("GET /api/signin", s.handleProxySignIn)
	} else {
		mux.HandleFunc("POST /api/login", s.handleLogin)
	}
	mux.HandleFunc("POST /api/logout", s.handleLogout)
	mux.HandleFunc("POST /api/sync", s.signedIn(s.handleSync))
	mux.HandleFunc("GET /api/events", s.signedIn(s.handleEvents))
	mux.HandleFunc("/api/", http.NotFound)
	mux.Handle("/", staticFiles(dist))
	return securityHeaders(http.NewCrossOriginProtection().Handler(mux))
}

func securityHeaders(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		h := w.Header()
		h.Set("Content-Security-Policy", "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'")
		h.Set("X-Content-Type-Options", "nosniff")
		h.Set("Referrer-Policy", "no-referrer")
		next.ServeHTTP(w, r)
	})
}

// staticFiles serves the built app. Files under /assets/ have a hash in their
// name and never change; everything else must be checked again on each load.
func staticFiles(dist fs.FS) http.Handler {
	mime.AddExtensionType(".webmanifest", "application/manifest+json")
	files := http.FileServerFS(dist)
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if strings.HasPrefix(r.URL.Path, "/assets/") {
			w.Header().Set("Cache-Control", "public, max-age=31536000, immutable")
		} else {
			w.Header().Set("Cache-Control", "no-cache")
		}
		files.ServeHTTP(w, r)
	})
}

// loginLimiter allows a burst of guesses and then one per interval. It is
// global because the server sits behind a proxy and sees one address.
// Devices that are already signed in are not affected.
type loginLimiter struct {
	mu    sync.Mutex
	ready time.Time
}

const (
	loginInterval = 3 * time.Second
	loginBurst    = 10
)

func (l *loginLimiter) allow(now time.Time) bool {
	l.mu.Lock()
	defer l.mu.Unlock()
	if l.ready.Before(now) {
		l.ready = now
	}
	if l.ready.Sub(now) > (loginBurst-1)*loginInterval {
		return false
	}
	l.ready = l.ready.Add(loginInterval)
	return true
}

func setCookie(w http.ResponseWriter, r *http.Request, token string, maxAge int) {
	http.SetCookie(w, &http.Cookie{
		Name: cookieName, Value: token, Path: "/", MaxAge: maxAge,
		HttpOnly: true, SameSite: http.SameSiteStrictMode,
		Secure: r.TLS != nil || r.Header.Get("X-Forwarded-Proto") == "https",
	})
}

func (s *server) handleLogin(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Password string `json:"password"`
	}
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 4096)).Decode(&body); err != nil {
		http.Error(w, "invalid request", http.StatusBadRequest)
		return
	}
	if !s.login.allow(time.Now()) {
		w.Header().Set("Retry-After", "3")
		http.Error(w, "too many attempts", http.StatusTooManyRequests)
		return
	}
	if !s.store.CheckPassword(body.Password) {
		http.Error(w, "wrong password", http.StatusUnauthorized)
		return
	}
	token, err := s.store.CreateSession()
	if err != nil {
		serverError(w, err)
		return
	}
	setCookie(w, r, token, int(sessionLifetime.Seconds()))
	w.WriteHeader(http.StatusNoContent)
}

// handleSession tells the app how to sign in and whether it already is.
func (s *server) handleSession(w http.ResponseWriter, r *http.Request) {
	session := struct {
		Mode     string `json:"mode"`
		SignedIn bool   `json:"signedIn"`
		User     string `json:"user,omitempty"`
	}{Mode: "password"}
	if s.auth.enabled() {
		session.Mode = "proxy"
		session.User = s.auth.userOf(r)
	}
	ok, err := s.authenticate(w, r)
	if err != nil {
		serverError(w, err)
		return
	}
	session.SignedIn = ok
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "no-store")
	json.NewEncoder(w).Encode(session)
}

// handleProxySignIn is a page load that always goes through the proxy, which
// shows its login page first if needed. The app's own pages come from the
// device and never reach the proxy.
func (s *server) handleProxySignIn(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	http.Redirect(w, r, "/?signed-in", http.StatusSeeOther)
}

func (s *server) handleLogout(w http.ResponseWriter, r *http.Request) {
	if c, err := r.Cookie(cookieName); err == nil {
		if err := s.store.DeleteSession(c.Value); err != nil {
			serverError(w, err)
			return
		}
	}
	setCookie(w, r, "", -1)
	w.WriteHeader(http.StatusNoContent)
}

func (s *server) authenticate(w http.ResponseWriter, r *http.Request) (bool, error) {
	if s.auth.enabled() {
		return s.auth.userOf(r) == s.auth.User, nil
	}
	c, err := r.Cookie(cookieName)
	if err != nil {
		return false, nil
	}
	ok, renewed, err := s.store.ExtendSession(c.Value)
	if renewed && err == nil {
		setCookie(w, r, c.Value, int(sessionLifetime.Seconds()))
	}
	return ok, err
}

func (s *server) signedIn(next http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		ok, err := s.authenticate(w, r)
		if err != nil {
			serverError(w, err)
			return
		}
		if !ok {
			http.Error(w, "not signed in", http.StatusUnauthorized)
			return
		}
		next(w, r)
	}
}

func (s *server) handleSync(w http.ResponseWriter, r *http.Request) {
	var req SyncRequest
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, maxSyncBody)).Decode(&req); err != nil {
		http.Error(w, "invalid request", http.StatusBadRequest)
		return
	}
	res, changed, err := s.store.Sync(&req)
	var bad badRequest
	if errors.As(err, &bad) {
		http.Error(w, bad.Error(), http.StatusBadRequest)
		return
	}
	if err != nil {
		serverError(w, err)
		return
	}
	if changed {
		s.notify()
	}
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "no-store")
	if !strings.Contains(r.Header.Get("Accept-Encoding"), "gzip") {
		json.NewEncoder(w).Encode(res)
		return
	}
	w.Header().Set("Content-Encoding", "gzip")
	gz := gzip.NewWriter(w)
	json.NewEncoder(gz).Encode(res)
	gz.Close()
}

func (s *server) notify() {
	s.mu.Lock()
	defer s.mu.Unlock()
	for ch := range s.listeners {
		select {
		case ch <- struct{}{}:
		default: // a wake-up is already waiting
		}
	}
}

// handleEvents tells open apps that something changed. The apps then sync.
func (s *server) handleEvents(w http.ResponseWriter, r *http.Request) {
	ch := make(chan struct{}, 1)
	s.mu.Lock()
	s.listeners[ch] = struct{}{}
	s.mu.Unlock()
	defer func() {
		s.mu.Lock()
		delete(s.listeners, ch)
		s.mu.Unlock()
	}()

	w.Header().Set("Content-Type", "text/event-stream")
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("X-Accel-Buffering", "no") // stops nginx from holding events back
	rc := http.NewResponseController(w)
	ping := time.NewTicker(25 * time.Second)
	defer ping.Stop()
	message := ": connected\n\n"
	for {
		if _, err := fmt.Fprint(w, message); err != nil {
			return
		}
		if err := rc.Flush(); err != nil {
			return
		}
		select {
		case <-ch:
			message = "data: changed\n\n"
		case <-ping.C:
			message = ": ping\n\n"
		case <-r.Context().Done():
			return
		case <-s.ctx.Done():
			return
		}
	}
}

func serverError(w http.ResponseWriter, err error) {
	log.Printf("error: %v", err)
	http.Error(w, "server error", http.StatusInternalServerError)
}
