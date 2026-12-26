// Command noteapp serves the notes web app and its sync API from one binary.
package main

import (
	"context"
	"errors"
	"fmt"
	"io/fs"
	"log"
	"net/http"
	"os"
	"os/signal"
	"path/filepath"
	"syscall"
	"time"

	"github.com/pragmatiker/noteapp/server/web"
)

func env(key, fallback string) string {
	if v := os.Getenv(key); v != "" {
		return v
	}
	return fallback
}

func main() {
	if err := run(os.Args[1:]); err != nil {
		log.Fatal(err)
	}
}

func run(args []string) error {
	dbPath := filepath.Join(env("NOTEAPP_DATA", "data"), "notes.db")

	if len(args) == 2 && args[0] == "backup" {
		if _, err := os.Stat(dbPath); err != nil {
			return err
		}
		store, err := OpenStore(dbPath)
		if err != nil {
			return err
		}
		defer store.Close()
		return store.Backup(args[1])
	}
	if len(args) > 0 {
		return errors.New("usage: noteapp [backup <new-file>]")
	}

	password := os.Getenv("NOTEAPP_PASSWORD")
	if len(password) < 10 || len(password) > 72 {
		return errors.New("NOTEAPP_PASSWORD must be set and between 10 and 72 bytes long")
	}
	if err := os.MkdirAll(filepath.Dir(dbPath), 0o700); err != nil {
		return err
	}
	store, err := OpenStore(dbPath)
	if err != nil {
		return fmt.Errorf("open database: %w", err)
	}
	defer store.Close()
	if err := store.SetPassword(password); err != nil {
		return err
	}

	dist, err := fs.Sub(web.Dist, "dist")
	if err != nil {
		return err
	}
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()

	srv := &http.Server{
		Addr:              env("NOTEAPP_LISTEN", ":8080"),
		Handler:           NewServer(ctx, store, dist),
		ReadHeaderTimeout: 10 * time.Second,
		ReadTimeout:       time.Minute,
		IdleTimeout:       2 * time.Minute,
	}
	failed := make(chan error, 1)
	go func() { failed <- srv.ListenAndServe() }()
	log.Printf("listening on %s", srv.Addr)

	select {
	case err := <-failed:
		return err
	case <-ctx.Done():
		shutdown, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		return srv.Shutdown(shutdown)
	}
}
