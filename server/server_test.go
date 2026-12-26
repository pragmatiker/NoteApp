package main

import (
	"encoding/json"
	"io"
	"net/http"
	"net/http/cookiejar"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"
	"testing/fstest"
	"time"
)

const (
	phone  = "device-phone"
	laptop = "device-laptop"
	noteID = "note-0001"
	itemID = "item-0001"
)

func newStore(t *testing.T) *Store {
	t.Helper()
	s, err := OpenStore(filepath.Join(t.TempDir(), "notes.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { s.Close() })
	return s
}

func sent(v any, base int64) SentField {
	raw, _ := json.Marshal(v)
	return SentField{Value: raw, Base: base}
}

func note(fields map[string]SentField) Change {
	return Change{ID: noteID, Type: "note", Fields: fields}
}

func mustSync(t *testing.T, s *Store, device string, since int64, changes ...Change) *SyncResponse {
	t.Helper()
	res, _, err := s.Sync(&SyncRequest{Device: device, Since: since, Changes: changes})
	if err != nil {
		t.Fatal(err)
	}
	return res
}

func find(t *testing.T, res *SyncResponse, id string) *Record {
	t.Helper()
	for _, r := range res.Records {
		if r.ID == id {
			return r
		}
	}
	t.Fatalf("%s not in response", id)
	return nil
}

func expect(t *testing.T, r *Record, field, want string) {
	t.Helper()
	if got := string(r.Fields[field].Value); got != want {
		t.Errorf("%s = %s, want %s", field, got, want)
	}
}

func TestOtherDeviceReceivesOnlyNewChanges(t *testing.T) {
	s := newStore(t)
	first := mustSync(t, s, phone, 0, note(map[string]SentField{"title": sent("Milk", 0)}))
	res := mustSync(t, s, laptop, 0)
	expect(t, find(t, res, noteID), "title", `"Milk"`)
	if res.Cursor != first.Cursor {
		t.Errorf("cursor = %d, want %d", res.Cursor, first.Cursor)
	}
	if again := mustSync(t, s, laptop, res.Cursor); len(again.Records) != 0 {
		t.Errorf("got %d records after catching up", len(again.Records))
	}
}

func TestDifferentFieldsMerge(t *testing.T) {
	s := newStore(t)
	c := mustSync(t, s, phone, 0, note(map[string]SentField{"title": sent("a", 0), "body": sent("b", 0)})).Cursor
	mustSync(t, s, phone, c, note(map[string]SentField{"title": sent("phone", c)}))
	res := mustSync(t, s, laptop, c, note(map[string]SentField{"body": sent("laptop", c)}))
	expect(t, find(t, res, noteID), "title", `"phone"`)
	expect(t, find(t, res, noteID), "body", `"laptop"`)
}

func TestStaleTextIsRefusedButStaleFlagIsNot(t *testing.T) {
	s := newStore(t)
	c := mustSync(t, s, phone, 0, note(map[string]SentField{"body": sent("start", 0), "pinned": sent(false, 0)})).Cursor
	mustSync(t, s, phone, c, note(map[string]SentField{"body": sent("phone", c)}))
	res := mustSync(t, s, laptop, c, note(map[string]SentField{"body": sent("laptop", c), "pinned": sent(true, 0)}))
	expect(t, find(t, res, noteID), "body", `"phone"`)
	expect(t, find(t, res, noteID), "pinned", `true`)
}

func TestRetryAfterLostReplyIsNotAConflict(t *testing.T) {
	s := newStore(t)
	mustSync(t, s, phone, 0, note(map[string]SentField{"body": sent("hel", 0)}))
	res := mustSync(t, s, phone, 0, note(map[string]SentField{"body": sent("hello", 0)}))
	expect(t, find(t, res, noteID), "body", `"hello"`)
}

func TestUnchangedValueIsStillAnswered(t *testing.T) {
	s := newStore(t)
	c := mustSync(t, s, phone, 0, note(map[string]SentField{"pinned": sent(true, 0)})).Cursor
	res := mustSync(t, s, phone, c, note(map[string]SentField{"pinned": sent(true, c)}))
	find(t, res, noteID)
	if res.Cursor != c {
		t.Errorf("cursor moved from %d to %d", c, res.Cursor)
	}
}

func TestDeleteTakesItemsAndBlocksLateOnes(t *testing.T) {
	s := newStore(t)
	item := Change{ID: itemID, Type: "item", NoteID: noteID, Fields: map[string]SentField{"text": sent("eggs", 0)}}
	c := mustSync(t, s, phone, 0, note(map[string]SentField{"title": sent("a", 0)}), item).Cursor
	mustSync(t, s, phone, c, Change{ID: noteID, Type: "note", Deleted: true})

	late := Change{ID: "item-0002", Type: "item", NoteID: noteID, Fields: map[string]SentField{"text": sent("late", 0)}}
	res := mustSync(t, s, laptop, c, late)
	for _, id := range []string{noteID, itemID} {
		if r := find(t, res, id); !r.Deleted || len(r.Fields) != 0 {
			t.Errorf("%s not cleared: %+v", id, r)
		}
	}
	for _, r := range res.Records {
		if r.ID == late.ID {
			t.Error("item was added to a deleted note")
		}
	}
}

func TestDeleteOfUnknownNoteIsConfirmed(t *testing.T) {
	res := mustSync(t, newStore(t), phone, 0, Change{ID: noteID, Type: "note", Deleted: true})
	if !find(t, res, noteID).Deleted {
		t.Error("delete not confirmed")
	}
}

func TestDeleteDoesNotDestroyUnseenEdit(t *testing.T) {
	s := newStore(t)
	c := mustSync(t, s, phone, 0, note(map[string]SentField{"title": sent("a", 0)})).Cursor
	mustSync(t, s, laptop, c, Change{ID: itemID, Type: "item", NoteID: noteID, Fields: map[string]SentField{"text": sent("new", 0)}})
	res := mustSync(t, s, phone, c, Change{ID: noteID, Type: "note", Deleted: true})
	if find(t, res, noteID).Deleted || find(t, res, itemID).Deleted {
		t.Error("delete destroyed an edit the phone had not seen")
	}
}

func TestResetWhenDatabaseIsOlderOrDifferent(t *testing.T) {
	s := newStore(t)
	for _, req := range []SyncRequest{{Device: phone, Since: 9}, {Device: phone, Epoch: "another"}} {
		res, _, err := s.Sync(&req)
		if err != nil || !res.Reset {
			t.Errorf("%+v: reset = %v, err = %v", req, res.Reset, err)
		}
	}
}

func TestInvalidChangesAreRefused(t *testing.T) {
	s := newStore(t)
	for name, c := range map[string]Change{
		"type":  {ID: noteID, Type: "user"},
		"field": note(map[string]SentField{"nope": sent("x", 0)}),
		"value": note(map[string]SentField{"title": sent(3, 0)}),
		"color": note(map[string]SentField{"color": sent("red; x", 0)}),
		"null":  note(map[string]SentField{"title": sent(nil, 0)}),
		"item":  {ID: itemID, Type: "item"},
	} {
		if _, _, err := s.Sync(&SyncRequest{Device: phone, Changes: []Change{c}}); err == nil {
			t.Errorf("%s: accepted", name)
		}
	}
}

func TestSignIn(t *testing.T) {
	s := newStore(t)
	if err := s.SetPassword("correct horse"); err != nil {
		t.Fatal(err)
	}
	ts := httptest.NewServer(NewServer(t.Context(), s, ProxyAuth{}, fstest.MapFS{"index.html": {Data: []byte("app")}}))
	defer ts.Close()
	jar, _ := cookiejar.New(nil)
	client := &http.Client{Jar: jar}
	post := func(path, body string) int {
		res, err := client.Post(ts.URL+path, "application/json", strings.NewReader(body))
		if err != nil {
			t.Fatal(err)
		}
		io.Copy(io.Discard, res.Body)
		res.Body.Close()
		return res.StatusCode
	}
	step := func(path, body string, want int) {
		t.Helper()
		if got := post(path, body); got != want {
			t.Fatalf("%s: status %d, want %d", path, got, want)
		}
	}
	empty := `{"device":"device-phone"}`
	step("/api/sync", empty, 401)
	step("/api/login", `{"password":"wrong"}`, 401)
	step("/api/login", `{"password":"correct horse"}`, 204)
	step("/api/sync", empty, 200)
	if err := s.SetPassword("another password"); err != nil {
		t.Fatal(err)
	}
	step("/api/sync", empty, 401)
	step("/api/login", `{"password":"another password"}`, 204)
	step("/api/logout", ``, 204)
	step("/api/sync", empty, 401)
}

func TestProxySignIn(t *testing.T) {
	auth := ProxyAuth{User: "tim", Header: "Remote-User"}
	h := NewServer(t.Context(), newStore(t), auth, fstest.MapFS{"index.html": {Data: []byte("app")}})
	status := func(path string, users ...string) int {
		r := httptest.NewRequest("POST", path, strings.NewReader(`{"device":"device-phone"}`))
		for _, u := range users {
			r.Header.Add("Remote-User", u)
		}
		w := httptest.NewRecorder()
		h.ServeHTTP(w, r)
		return w.Code
	}
	for _, c := range []struct {
		name  string
		users []string
		want  int
	}{
		{"right user", []string{"tim"}, 200},
		{"no header", nil, 401},
		{"empty header", []string{""}, 401},
		{"another user", []string{"eve"}, 401},
		{"header sent twice", []string{"tim", "eve"}, 401},
	} {
		if got := status("/api/sync", c.users...); got != c.want {
			t.Errorf("%s: status %d, want %d", c.name, got, c.want)
		}
	}
	if got := status("/api/login"); got == 204 || got == 401 {
		t.Errorf("password sign-in still answers: %d", got)
	}
}

func TestProxyHeaderIsIgnoredWithPassword(t *testing.T) {
	h := NewServer(t.Context(), newStore(t), ProxyAuth{Header: "Remote-User"}, fstest.MapFS{})
	r := httptest.NewRequest("POST", "/api/sync", strings.NewReader(`{"device":"device-phone"}`))
	r.Header.Set("Remote-User", "tim")
	w := httptest.NewRecorder()
	h.ServeHTTP(w, r)
	if w.Code != 401 {
		t.Errorf("status %d, want 401", w.Code)
	}
}

func TestLoginLimiter(t *testing.T) {
	var l loginLimiter
	now := time.Now()
	for range loginBurst {
		if !l.allow(now) {
			t.Fatal("burst refused")
		}
	}
	if l.allow(now) {
		t.Fatal("guess after the burst allowed")
	}
	if !l.allow(now.Add(loginInterval)) {
		t.Fatal("still refused after waiting")
	}
}

func TestBackup(t *testing.T) {
	s := newStore(t)
	mustSync(t, s, phone, 0, note(map[string]SentField{"title": sent("keep", 0)}))
	path := filepath.Join(t.TempDir(), "backup.db")
	if err := s.Backup(path); err != nil {
		t.Fatal(err)
	}
	b, err := OpenStore(path)
	if err != nil {
		t.Fatal(err)
	}
	defer b.Close()
	expect(t, find(t, mustSync(t, b, phone, 0), noteID), "title", `"keep"`)
}
