export type NoteFields = {
  title: string;
  body: string;
  kind: 'text' | 'list';
  pinned: boolean;
  archived: boolean;
  trashed: boolean;
  created: number;
  edited: number;
};

export type ItemFields = { text: string; checked: boolean; pos: number };

export type Note = NoteFields & { id: string };
export type Item = ItemFields & { id: string; noteId: string };

export type Value = string | number | boolean;
export type RecordType = 'note' | 'item';

/** A note or checklist item as this device stores it. */
export type LocalRecord = {
  id: string;
  type: RecordType;
  noteId?: string;
  values: Record<string, Value>;
  /** Server revision each value is based on. A missing entry means 0. */
  base: Record<string, number>;
  /** Fields changed here that the server has not confirmed. */
  dirty: string[];
  /** Deleted here, not confirmed by the server yet. */
  deleted: boolean;
  /** 1 while there is something to send. A number because IndexedDB cannot index booleans. */
  pending: 0 | 1;
};

export type RemoteRecord = {
  id: string;
  type: RecordType;
  noteId?: string;
  seq: number;
  deleted?: boolean;
  fields: Record<string, { v: Value; r: number; w: string }>;
};

export const newId = () => crypto.randomUUID();

const noteDefaults = (): NoteFields => ({
  title: '',
  body: '',
  kind: 'text',
  pinned: false,
  archived: false,
  trashed: false,
  created: 0,
  edited: 0,
});

export function newNote(fields: Partial<NoteFields> = {}): Note {
  const now = Date.now();
  return { ...noteDefaults(), created: now, edited: now, ...fields, id: newId() };
}

export function newItem(noteId: string, fields: Partial<ItemFields> = {}): Item {
  return { text: '', checked: false, pos: 1, ...fields, id: newId(), noteId };
}

export const toNote = (r: LocalRecord): Note => ({ ...noteDefaults(), ...r.values, id: r.id });

export const toItem = (r: LocalRecord): Item => ({
  text: '',
  checked: false,
  pos: 0,
  ...r.values,
  id: r.id,
  noteId: r.noteId!,
});

/** A record the server has never seen. */
export function toRecord(type: RecordType, source: Record<string, Value | undefined>): LocalRecord {
  const { id, noteId, ...values } = source as { id: string; noteId?: string } & Record<string, Value>;
  return { id, type, ...(noteId && { noteId }), values, base: {}, dirty: Object.keys(values), deleted: false, pending: 1 };
}

export const byPosition = (a: { pos: number; id: string }, b: { pos: number; id: string }) =>
  a.pos - b.pos || (a.id < b.id ? -1 : 1);
