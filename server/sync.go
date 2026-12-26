package main

import (
	"bytes"
	"database/sql"
	"encoding/json"
	"fmt"
	"regexp"
	"slices"
)

// Sync protocol. A device sends the fields it changed, each with the revision
// it last saw, and gets back every record that changed since its cursor plus
// every record it just sent. The server never merges text: when another device
// changed the same text first, the server keeps what it has, and the sending
// device sees the difference in the reply and saves its own version as a copy.

type fieldSpec struct {
	valid func(json.RawMessage) bool
	text  bool // a stale write is refused instead of overwriting
}

func isA[T any](raw json.RawMessage) bool {
	var v *T
	return json.Unmarshal(raw, &v) == nil && v != nil
}

func isKind(raw json.RawMessage) bool {
	s := string(raw)
	return s == `"text"` || s == `"list"`
}

var colorName = regexp.MustCompile(`^"[a-z]{0,20}"$`)

// isColor accepts any name, so that new colors only need a change in the app.
func isColor(raw json.RawMessage) bool { return colorName.Match(raw) }

var (
	textField = fieldSpec{valid: isA[string], text: true}
	boolField = fieldSpec{valid: isA[bool]}
	numField  = fieldSpec{valid: isA[float64]}

	recordTypes = map[string]map[string]fieldSpec{
		"note": {
			"title": textField, "body": textField,
			"kind":   {valid: isKind},
			"color":  {valid: isColor},
			"pinned": boolField, "archived": boolField, "trashed": boolField,
			"created": numField, "edited": numField,
		},
		"item": {"text": textField, "checked": boolField, "pos": numField},
	}
)

type SentField struct {
	Value json.RawMessage `json:"v"`
	Base  int64           `json:"base"`
}

type Change struct {
	ID      string               `json:"id"`
	Type    string               `json:"type"`
	NoteID  string               `json:"noteId"`
	Deleted bool                 `json:"deleted"`
	Fields  map[string]SentField `json:"fields"`
}

type SyncRequest struct {
	Device  string   `json:"device"`
	Epoch   string   `json:"epoch"` // empty on a device's first sync
	Since   int64    `json:"since"`
	Changes []Change `json:"changes"`
}

type SyncResponse struct {
	Epoch   string    `json:"epoch"`
	Reset   bool      `json:"reset,omitempty"` // start over from 0 and send everything
	Cursor  int64     `json:"cursor"`
	Records []*Record `json:"records"`
}

type badRequest string

func (e badRequest) Error() string { return string(e) }

func validID(id string) bool { return len(id) >= 8 && len(id) <= 64 }

func (c *Change) validate() error {
	specs, ok := recordTypes[c.Type]
	if !ok {
		return badRequest(fmt.Sprintf("unknown type %q", c.Type))
	}
	if !validID(c.ID) || (c.Type == "item") != validID(c.NoteID) {
		return badRequest("invalid id")
	}
	for name, f := range c.Fields {
		spec, ok := specs[name]
		if !ok || !spec.valid(f.Value) {
			return badRequest(fmt.Sprintf("invalid %s field %q", c.Type, name))
		}
	}
	return nil
}

// Sync applies a device's changes and reports whether anything changed.
func (s *Store) Sync(req *SyncRequest) (*SyncResponse, bool, error) {
	if !validID(req.Device) {
		return nil, false, badRequest("invalid device")
	}
	for i := range req.Changes {
		if err := req.Changes[i].validate(); err != nil {
			return nil, false, err
		}
	}

	tx, err := s.db.Begin()
	if err != nil {
		return nil, false, err
	}
	defer tx.Rollback()

	start, err := maxSeq(tx)
	if err != nil {
		return nil, false, err
	}
	// The device last synced with another database, or with this one before an
	// older backup was restored.
	if (req.Epoch != "" && req.Epoch != s.epoch) || req.Since > start {
		return &SyncResponse{Epoch: s.epoch, Reset: true, Records: []*Record{}}, false, nil
	}

	seq := start
	answer := map[string]bool{}  // records to return even if they did not change
	deletes := map[string]bool{} // so a delete of an unknown record is confirmed too
	for i := range req.Changes {
		c := &req.Changes[i]
		answer[c.ID] = true
		if c.NoteID != "" {
			answer[c.NoteID] = true
		}
		if c.Deleted {
			deletes[c.ID] = true
			err = applyDelete(tx, req, c, &seq)
		} else {
			err = applyFields(tx, req, c, &seq)
		}
		if err != nil {
			return nil, false, err
		}
	}

	records, err := listRecords(tx, `seq > ?`, req.Since)
	if err != nil {
		return nil, false, err
	}
	for _, r := range records {
		delete(answer, r.ID)
	}
	for id := range answer {
		r, err := getRecord(tx, id)
		if err != nil {
			return nil, false, err
		}
		if r == nil && deletes[id] {
			r = &Record{ID: id, Deleted: true, Fields: map[string]Field{}}
		}
		if r != nil {
			records = append(records, r)
		}
	}
	slices.SortFunc(records, func(a, b *Record) int { return int(a.Seq - b.Seq) })

	if err := tx.Commit(); err != nil {
		return nil, false, err
	}
	return &SyncResponse{Epoch: s.epoch, Cursor: seq, Records: records}, seq > start, nil
}

func applyFields(tx *sql.Tx, req *SyncRequest, c *Change, seq *int64) error {
	r, err := getRecord(tx, c.ID)
	if err != nil {
		return err
	}
	if r != nil && (r.Deleted || r.Type != c.Type || r.NoteID != c.NoteID) {
		return nil
	}
	if r == nil {
		if c.Type == "item" {
			note, err := getRecord(tx, c.NoteID)
			if err != nil {
				return err
			}
			if note != nil && note.Deleted {
				return nil
			}
		}
		r = &Record{ID: c.ID, Type: c.Type, NoteID: c.NoteID, Fields: map[string]Field{}}
	}

	changed := false
	for name, sent := range c.Fields {
		have, exists := r.Fields[name]
		if exists {
			if bytes.Equal(canonical(have.Value), canonical(sent.Value)) {
				continue
			}
			// A stale write from the field's own last writer is a retry after
			// a lost reply, not a conflict.
			stale := have.Rev > sent.Base && have.Writer != req.Device
			if stale && recordTypes[c.Type][name].text {
				continue
			}
		}
		r.Fields[name] = Field{Value: sent.Value, Rev: *seq + 1, Writer: req.Device}
		changed = true
	}
	if !changed {
		return nil
	}
	*seq++
	r.Seq, r.writer = *seq, req.Device
	return putRecord(tx, r)
}

// canonical makes equal values compare equal however they were encoded.
func canonical(raw json.RawMessage) []byte {
	var v any
	if json.Unmarshal(raw, &v) != nil {
		return raw
	}
	b, err := json.Marshal(v)
	if err != nil {
		return raw
	}
	return b
}

// applyDelete replaces a record, and a note's items, with tombstones. It does
// nothing if another device changed any of them after this device last synced,
// so a delete never destroys an edit its sender has not seen.
func applyDelete(tx *sql.Tx, req *SyncRequest, c *Change, seq *int64) error {
	records, err := listRecords(tx, `id = ? OR note_id = ?`, c.ID, c.ID)
	if err != nil {
		return err
	}
	for _, r := range records {
		if r.Seq > req.Since && r.writer != req.Device {
			return nil
		}
	}
	for _, r := range records {
		if r.Deleted {
			continue
		}
		*seq++
		r.Seq, r.writer, r.Deleted, r.Fields = *seq, req.Device, true, map[string]Field{}
		if err := putRecord(tx, r); err != nil {
			return err
		}
	}
	return nil
}
