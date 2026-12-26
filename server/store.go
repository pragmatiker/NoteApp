package main

import (
	"crypto/rand"
	"crypto/sha256"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"net/url"
	"time"

	"golang.org/x/crypto/bcrypt"
	_ "modernc.org/sqlite"
)

const sessionLifetime = 400 * 24 * time.Hour // the longest browsers keep a cookie

const schema = `
CREATE TABLE IF NOT EXISTS meta (
	key   TEXT PRIMARY KEY,
	value TEXT NOT NULL
) STRICT;
CREATE TABLE IF NOT EXISTS sessions (
	token_hash BLOB PRIMARY KEY,
	expires_at INTEGER NOT NULL
) STRICT;
-- Notes and checklist items. Every write takes the next seq, so a device
-- catches up by asking for everything above the last seq it has seen.
CREATE TABLE IF NOT EXISTS records (
	id      TEXT PRIMARY KEY,
	type    TEXT NOT NULL,
	note_id TEXT NOT NULL, -- an item's parent; empty for notes
	seq     INTEGER NOT NULL UNIQUE,
	writer  TEXT NOT NULL, -- device that made the last write
	deleted INTEGER NOT NULL DEFAULT 0,
	fields  TEXT NOT NULL
) STRICT;
CREATE INDEX IF NOT EXISTS records_note ON records (note_id) WHERE note_id <> '';
`

// Store is the SQLite database behind the server.
type Store struct {
	db    *sql.DB
	epoch string // identifies this database, so devices notice a new one
}

func OpenStore(path string) (*Store, error) {
	q := url.Values{"_pragma": {"journal_mode(WAL)", "busy_timeout(5000)", "synchronous(FULL)"}, "_txlock": {"immediate"}}
	db, err := sql.Open("sqlite", (&url.URL{Scheme: "file", Opaque: (&url.URL{Path: path}).EscapedPath(), RawQuery: q.Encode()}).String())
	if err != nil {
		return nil, err
	}
	// One connection keeps writes in order; plenty for one person's devices.
	db.SetMaxOpenConns(1)
	s := &Store{db: db}
	if _, err := db.Exec(schema); err != nil {
		db.Close()
		return nil, err
	}
	if _, err := db.Exec(`INSERT OR IGNORE INTO meta VALUES ('epoch', ?)`, rand.Text()); err != nil {
		db.Close()
		return nil, err
	}
	if err := db.QueryRow(`SELECT value FROM meta WHERE key = 'epoch'`).Scan(&s.epoch); err != nil {
		db.Close()
		return nil, err
	}
	return s, nil
}

func (s *Store) Close() error { return s.db.Close() }

// Backup writes a consistent copy to a file that must not exist yet. It is
// safe while the server is running.
func (s *Store) Backup(path string) error {
	_, err := s.db.Exec(`VACUUM INTO ?`, path)
	return err
}

// SetPassword stores the configured password. Changing it signs every device out.
func (s *Store) SetPassword(password string) error {
	if s.CheckPassword(password) {
		return nil
	}
	hash, err := bcrypt.GenerateFromPassword([]byte(password), bcrypt.DefaultCost)
	if err != nil {
		return err
	}
	tx, err := s.db.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()
	if _, err := tx.Exec(`DELETE FROM sessions`); err != nil {
		return err
	}
	if _, err := tx.Exec(`INSERT OR REPLACE INTO meta VALUES ('password', ?)`, string(hash)); err != nil {
		return err
	}
	return tx.Commit()
}

func (s *Store) CheckPassword(password string) bool {
	var hash string
	if err := s.db.QueryRow(`SELECT value FROM meta WHERE key = 'password'`).Scan(&hash); err != nil {
		return false
	}
	return bcrypt.CompareHashAndPassword([]byte(hash), []byte(password)) == nil
}

func hashToken(token string) []byte {
	sum := sha256.Sum256([]byte(token))
	return sum[:]
}

func (s *Store) CreateSession() (string, error) {
	if _, err := s.db.Exec(`DELETE FROM sessions WHERE expires_at < ?`, time.Now().Unix()); err != nil {
		return "", err
	}
	token := rand.Text()
	_, err := s.db.Exec(`INSERT INTO sessions VALUES (?, ?)`, hashToken(token), time.Now().Add(sessionLifetime).Unix())
	return token, err
}

// ExtendSession reports whether the token is signed in. It renews a session
// that has used up more than a day, and then renewed is true.
func (s *Store) ExtendSession(token string) (ok, renewed bool, err error) {
	var expires int64
	err = s.db.QueryRow(`SELECT expires_at FROM sessions WHERE token_hash = ?`, hashToken(token)).Scan(&expires)
	if errors.Is(err, sql.ErrNoRows) {
		return false, false, nil
	}
	if err != nil {
		return false, false, err
	}
	now := time.Now()
	if expires < now.Unix() {
		return false, false, nil
	}
	fresh := now.Add(sessionLifetime).Unix()
	if fresh-expires < 24*60*60 {
		return true, false, nil
	}
	_, err = s.db.Exec(`UPDATE sessions SET expires_at = ? WHERE token_hash = ?`, fresh, hashToken(token))
	return true, true, err
}

func (s *Store) DeleteSession(token string) error {
	_, err := s.db.Exec(`DELETE FROM sessions WHERE token_hash = ?`, hashToken(token))
	return err
}

// Field is one value with the seq and device of its last write.
type Field struct {
	Value  json.RawMessage `json:"v"`
	Rev    int64           `json:"r"`
	Writer string          `json:"w"`
}

type Record struct {
	ID      string           `json:"id"`
	Type    string           `json:"type"`
	NoteID  string           `json:"noteId,omitempty"`
	Seq     int64            `json:"seq"`
	Deleted bool             `json:"deleted,omitempty"`
	Fields  map[string]Field `json:"fields"`
	writer  string
}

type querier interface {
	QueryRow(string, ...any) *sql.Row
}

func maxSeq(q querier) (seq int64, err error) {
	err = q.QueryRow(`SELECT COALESCE(MAX(seq), 0) FROM records`).Scan(&seq)
	return seq, err
}

const recordColumns = `id, type, note_id, seq, writer, deleted, fields`

func scanRecord(scan func(...any) error) (*Record, error) {
	var r Record
	var fields []byte
	if err := scan(&r.ID, &r.Type, &r.NoteID, &r.Seq, &r.writer, &r.Deleted, &fields); err != nil {
		return nil, err
	}
	if err := json.Unmarshal(fields, &r.Fields); err != nil {
		return nil, fmt.Errorf("record %s: %w", r.ID, err)
	}
	return &r, nil
}

// getRecord returns nil when there is no such record.
func getRecord(tx *sql.Tx, id string) (*Record, error) {
	r, err := scanRecord(tx.QueryRow(`SELECT `+recordColumns+` FROM records WHERE id = ?`, id).Scan)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, nil
	}
	return r, err
}

func listRecords(tx *sql.Tx, where string, args ...any) ([]*Record, error) {
	rows, err := tx.Query(`SELECT `+recordColumns+` FROM records WHERE `+where+` ORDER BY seq`, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	list := []*Record{}
	for rows.Next() {
		r, err := scanRecord(rows.Scan)
		if err != nil {
			return nil, err
		}
		list = append(list, r)
	}
	return list, rows.Err()
}

func putRecord(tx *sql.Tx, r *Record) error {
	fields, err := json.Marshal(r.Fields)
	if err != nil {
		return err
	}
	_, err = tx.Exec(`INSERT OR REPLACE INTO records (`+recordColumns+`) VALUES (?, ?, ?, ?, ?, ?, ?)`,
		r.ID, r.Type, r.NoteID, r.Seq, r.writer, r.Deleted, string(fields))
	return err
}
