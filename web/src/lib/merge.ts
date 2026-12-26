// Folds a record from the server into what this device has. The server decides
// which value is current; this side makes sure no text typed here is lost.

import { newId, newNote, toRecord, type LocalRecord, type RemoteRecord } from './model';

const textFields = new Set(['title', 'body', 'text']);

export type Merged = {
  record: LocalRecord;
  /** New note or item holding text that lost to another device's edit. */
  copy?: LocalRecord;
  /** The other device changed something this device had not seen. */
  news: boolean;
};

const settle = (r: LocalRecord): LocalRecord => ({ ...r, pending: r.deleted || r.dirty.length ? 1 : 0 });

/** Merges a record that still exists on the server. */
export function mergeRecord(local: LocalRecord | undefined, remote: RemoteRecord, device: string): Merged {
  const record: LocalRecord = local
    ? { ...local, values: { ...local.values }, base: { ...local.base } }
    : { id: remote.id, type: remote.type, noteId: remote.noteId, values: {}, base: {}, dirty: [], deleted: false, pending: 0 };
  if (!record.noteId) delete record.noteId;
  const dirty = new Set(record.dirty);
  let copy: LocalRecord | undefined;
  let news = false;

  for (const [name, { v, r, w }] of Object.entries(remote.fields)) {
    const base = record.base[name] ?? 0;
    const mine = record.values[name];
    if (r < base) continue;
    const unseen = r > base && w !== device;
    if (unseen) news = true;
    record.base[name] = r;

    if (!dirty.has(name) || mine === v) {
      record.values[name] = v;
      dirty.delete(name);
    } else if (unseen && textFields.has(name)) {
      if (mine === '') {
        record.values[name] = v;
        dirty.delete(name);
      } else if (name === 'title') {
        if (v !== '') record.values[name] = `${v} / ${mine}`;
      } else {
        copy = name === 'body' ? copyOfNote(local!) : copyOfItem(local!);
        record.values[name] = v;
        dirty.delete(name);
      }
    }
  }

  // Someone else worked on what was deleted here, so it stays.
  if (record.deleted && news) record.deleted = false;
  record.dirty = [...dirty];
  return { record: settle(record), copy, news };
}

function copyOfNote({ values }: LocalRecord): LocalRecord {
  const { title = '', body, color = '', pinned = false } = values as { title?: string; body: string; color?: string; pinned?: boolean };
  return toRecord('note', newNote({ title, body, color, pinned }));
}

function copyOfItem({ values, noteId }: LocalRecord): LocalRecord {
  const { text, checked = false, pos = 0 } = values as { text: string; checked?: boolean; pos?: number };
  return toRecord('item', { id: newId(), noteId, text, checked, pos: pos + 1e-6 });
}

const hasUnsentText = (r: LocalRecord) => !r.deleted && r.dirty.some((f) => textFields.has(f) && r.values[f] !== '');

/** Under new ids, everything worth keeping of a note that was deleted elsewhere. */
export function rescueNote(note: LocalRecord, items: LocalRecord[]): LocalRecord[] {
  if (note.deleted || ![note, ...items].some(hasUnsentText)) return [];
  const id = newId();
  return [
    toRecord('note', { ...note.values, id }),
    ...items.filter((i) => !i.deleted).map((i) => toRecord('item', { ...i.values, id: newId(), noteId: id })),
  ];
}

export function rescueItem(item: LocalRecord): LocalRecord[] {
  return hasUnsentText(item) ? [toRecord('item', { ...item.values, id: newId(), noteId: item.noteId })] : [];
}

/** Marks everything as unsent, for a server that lost or never had it. */
export const resend = (r: LocalRecord): LocalRecord =>
  settle({ ...r, base: {}, dirty: r.deleted ? r.dirty : Object.keys(r.values) });
