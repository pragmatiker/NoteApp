// Notes in IndexedDB, and their sync with the server. Every edit is saved here
// first. The page and the service worker both use this module.

import { openDB, type DBSchema, type IDBPDatabase, type IDBPTransaction } from 'idb';
import { mergeRecord, rescueItem, rescueNote, resend } from './merge';
import { newId, toRecord, type Item, type LocalRecord, type Note, type RecordType, type RemoteRecord, type Value } from './model';

interface Schema extends DBSchema {
  records: { key: string; value: LocalRecord; indexes: { pending: number; noteId: string } };
  meta: { key: string; value: string | number | boolean };
}
type Tx = IDBPTransaction<Schema, ('records' | 'meta')[], 'readwrite'>;

type SyncResponse = { epoch: string; reset?: boolean; cursor: number; records: RemoteRecord[] };

export type SyncResult = 'synced' | 'offline' | 'signed-out' | 'error';
/** What changed: a record's new state, or null once it is gone. */
export type Changes = Map<string, LocalRecord | null>;

type Options = {
  fetch?: typeof fetch;
  onChange?: (changes: Changes) => void;
  /** Called when another device's edit forced a copy of text written here. */
  onConflict?: () => void;
};

const batchSize = 500;

export class Store {
  #name: string;
  #db: Promise<IDBPDatabase<Schema>> | undefined;
  #fetch: typeof fetch;
  #onChange: (changes: Changes) => void;
  #onConflict: () => void;
  #channel: BroadcastChannel | undefined;
  #queue: Promise<unknown> = Promise.resolve();

  constructor(name: string, options: Options = {}) {
    this.#name = name;
    this.#fetch = options.fetch ?? ((...args) => fetch(...args));
    this.#onChange = options.onChange ?? (() => {});
    this.#onConflict = options.onConflict ?? (() => {});
    if (typeof BroadcastChannel !== 'undefined') {
      this.#channel = new BroadcastChannel(name);
      this.#channel.onmessage = ({ data }) => this.#reload(data as string[]);
    }
  }

  close() {
    this.#channel?.close();
    void this.#db?.then((db) => db.close());
    this.#db = undefined;
  }

  #open() {
    this.#db ??= openDB<Schema>(this.#name, 1, {
      upgrade(db) {
        const records = db.createObjectStore('records', { keyPath: 'id' });
        records.createIndex('pending', 'pending');
        records.createIndex('noteId', 'noteId');
        db.createObjectStore('meta');
      },
      terminated: () => (this.#db = undefined),
    });
    this.#db.catch(() => (this.#db = undefined));
    return this.#db;
  }

  /** Runs one all-or-nothing change and reports what it wrote. */
  async #write<T>(work: (tx: Tx, put: (r: LocalRecord) => void, drop: (id: string) => void) => Promise<T>): Promise<T> {
    let tx: Tx;
    try {
      tx = (await this.#open()).transaction(['records', 'meta'], 'readwrite');
    } catch {
      // iOS can close the database while the app is suspended.
      this.#db = undefined;
      tx = (await this.#open()).transaction(['records', 'meta'], 'readwrite');
    }
    const changes: Changes = new Map();
    const records = tx.objectStore('records');
    const ignore = () => {}; // a failed request also fails tx.done
    let result: T;
    try {
      result = await work(
        tx,
        (r) => {
          records.put(r).catch(ignore);
          changes.set(r.id, r.deleted ? null : r);
        },
        (id) => {
          records.delete(id).catch(ignore);
          changes.set(id, null);
        },
      );
    } catch (err) {
      tx.done.catch(ignore);
      try {
        tx.abort();
      } catch {
        // It already ended.
      }
      throw err;
    }
    await tx.done;
    if (changes.size) {
      this.#onChange(changes);
      this.#channel?.postMessage([...changes.keys()]);
    }
    return result;
  }

  /** Another tab or the service worker wrote these records. */
  async #reload(ids: string[]) {
    const records = (await this.#open()).transaction('records').store;
    const found = await Promise.all(ids.map((id) => records.get(id)));
    this.#onChange(new Map(ids.map((id, i) => [id, found[i] && !found[i].deleted ? found[i] : null])));
  }

  async all(): Promise<LocalRecord[]> {
    return (await (await this.#open()).getAll('records')).filter((r) => !r.deleted);
  }

  async pendingCount(): Promise<number> {
    return (await this.#open()).countFromIndex('records', 'pending', 1);
  }

  async signedIn(): Promise<boolean> {
    return !!(await (await this.#open()).get('meta', 'signedIn'));
  }

  async setSignedIn() {
    const tx = (await this.#open()).transaction('meta', 'readwrite');
    void tx.store.put(true, 'signedIn');
    void tx.store.delete('signedOut');
    await tx.done;
  }

  /** True after signing out here, so the app waits to be asked back in. */
  async signedOut(): Promise<boolean> {
    return !!(await (await this.#open()).get('meta', 'signedOut'));
  }

  /** Signs out: removes everything from this device. */
  async clear() {
    await this.#exclusive(async () => {
      const tx = (await this.#open()).transaction(['records', 'meta'], 'readwrite');
      void tx.objectStore('records').clear();
      void tx.objectStore('meta').clear();
      void tx.objectStore('meta').put(true, 'signedOut');
      await tx.done;
    });
  }

  create(note: Note, items: Item[] = []) {
    return this.#write(async (_tx, put) => {
      put(toRecord('note', note));
      for (const item of items) put(toRecord('item', item));
    });
  }

  /** Adds an item to a note that still exists. */
  addItem(item: Item) {
    return this.#write(async (tx, put) => {
      const note = await tx.objectStore('records').get(item.noteId);
      if (!note || note.deleted) return;
      put(toRecord('item', item));
      put(edit(note, { edited: Date.now() }));
    });
  }

  /** Changes fields of a note or item. Content changes also move the note's edited time. */
  update(id: string, values: Record<string, Value>) {
    return this.#write(async (tx, put) => {
      const records = tx.objectStore('records');
      const record = await records.get(id);
      if (!record || record.deleted) return;
      const content = record.type === 'item' || 'title' in values || 'body' in values;
      if (record.type === 'note') {
        put(edit(record, content ? { ...values, edited: Date.now() } : values));
        return;
      }
      put(edit(record, values));
      const note = await records.get(record.noteId!);
      if (note && !note.deleted) put(edit(note, { edited: Date.now() }));
    });
  }

  remove(id: string) {
    return this.#write(async (tx, put) => {
      const record = await tx.objectStore('records').get(id);
      if (record) put({ ...record, deleted: true, pending: 1 });
    });
  }

  /**
   * Removes a note without any text. Checked here and not in the page, because
   * the last letters typed may still be on their way to the database.
   */
  discardIfEmpty(id: string) {
    return this.#write(async (tx, put) => {
      const records = tx.objectStore('records');
      const note = await records.get(id);
      if (!note || note.deleted) return;
      const items = (await records.index('noteId').getAll(id)).filter((i) => !i.deleted);
      const texts = [note.values.title, note.values.body, ...items.map((i) => i.values.text)];
      if (!texts.some((t) => String(t ?? '').trim())) put({ ...note, deleted: true, pending: 1 });
    });
  }

  /** Turns the lines of a text note into items, or the items back into lines. */
  convert(id: string) {
    return this.#write(async (tx, put) => {
      const records = tx.objectStore('records');
      const note = await records.get(id);
      if (!note || note.deleted) return;
      const items = (await records.index('noteId').getAll(id)).filter((i) => !i.deleted);
      items.sort((a, b) => Number(a.values.pos) - Number(b.values.pos));
      const body = String(note.values.body ?? '');
      const lines = body.split('\n').filter((line) => line.trim());
      const edited = Date.now();
      if (note.values.kind === 'list') {
        for (const item of items) put({ ...item, deleted: true, pending: 1 });
        const text = [...lines, ...items.map((i) => i.values.text)].join('\n');
        put(edit(note, { kind: 'text', body: text, edited }));
      } else {
        const last = Number(items.at(-1)?.values.pos ?? 0);
        lines.forEach((text, i) =>
          put(toRecord('item', { id: newId(), noteId: id, text: text.trim(), checked: false, pos: last + i + 1 })),
        );
        put(edit(note, { kind: 'list', body: '', edited }));
      }
    });
  }

  /** One sync at a time, also across tabs and the service worker. */
  #exclusive<T>(work: () => Promise<T>): Promise<T> {
    if (typeof navigator !== 'undefined' && navigator.locks) {
      return navigator.locks.request(`${this.#name}-sync`, work) as Promise<T>;
    }
    const result = this.#queue.then(work, work);
    this.#queue = result.catch(() => {});
    return result;
  }

  /** Sends local changes and fetches everything new. */
  sync(): Promise<SyncResult> {
    return this.#exclusive(async () => {
      // Each round settles what it sent; the cap only guards against a bug.
      for (let round = 0; round < 100; round++) {
        const result = await this.#syncOnce();
        if (result !== 'more') return result;
      }
      return 'error';
    });
  }

  async #syncOnce(): Promise<SyncResult | 'more'> {
    const db = await this.#open();
    let device = (await db.get('meta', 'device')) as string | undefined;
    if (!device) {
      device = newId();
      await db.put('meta', device, 'device');
    }
    const since = ((await db.get('meta', 'cursor')) as number | undefined) ?? 0;
    const epoch = ((await db.get('meta', 'epoch')) as string | undefined) ?? '';
    const pending = await db.getAllFromIndex('records', 'pending', 1);
    pending.sort((a, b) => rank(a.type) - rank(b.type));
    const changes = pending.slice(0, batchSize).map(toChange);

    let reply: SyncResponse;
    try {
      const res = await this.#fetch('/api/sync', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ device, epoch, since, changes }),
        signal: AbortSignal.timeout(60_000),
        redirect: 'manual',
      });
      if (isLoginPage(res)) return 'signed-out';
      // A proxy answers with these when the server behind it is down.
      if ([502, 503, 504].includes(res.status)) return 'offline';
      if (!res.ok) return 'error';
      if (!isJSON(res)) return 'signed-out';
      reply = await res.json();
    } catch {
      return 'offline';
    }

    let conflict = false;
    await this.#write(async (tx, put, drop) => {
      const records = tx.objectStore('records');
      const meta = tx.objectStore('meta');
      if (reply.reset) {
        for (const r of await records.getAll()) put(resend(r));
        await meta.put(0, 'cursor');
        await meta.put(reply.epoch, 'epoch');
        return;
      }
      // Notes first: a deleted note must be rescued while its items are here.
      for (const remote of reply.records.toSorted((a, b) => rank(a.type) - rank(b.type))) {
        const local = await records.get(remote.id);
        if (remote.deleted) {
          if (!local) continue;
          const items = local.type === 'note' ? await records.index('noteId').getAll(local.id) : [];
          for (const r of local.type === 'note' ? rescueNote(local, items) : rescueItem(local)) put(r);
          for (const r of [local, ...items]) drop(r.id);
          continue;
        }
        const { record, copy, news } = mergeRecord(local, remote, device);
        put(record);
        if (copy) {
          put(copy);
          conflict = true;
        }
        if (news && record.noteId) {
          const note = await records.get(record.noteId);
          if (note?.deleted) put({ ...note, deleted: false, pending: note.dirty.length ? 1 : 0 });
        }
        if (local?.deleted && !record.deleted && record.type === 'note') {
          // Its items were hidden, not removed, so show them again.
          for (const item of await records.index('noteId').getAll(record.id)) put(item);
        }
      }
      await meta.put(reply.cursor, 'cursor');
      await meta.put(reply.epoch, 'epoch');
    });
    if (conflict) this.#onConflict();
    return reply.reset || (await this.pendingCount()) > 0 ? 'more' : 'synced';
  }
}

/** A forward auth proxy answers for the server when its own login has expired. */
export const isLoginPage = (res: Response) => res.type === 'opaqueredirect' || (res.status >= 300 && res.status < 400) || [401, 403].includes(res.status);

export const isJSON = (res: Response) => !!res.headers.get('Content-Type')?.startsWith('application/json');

const rank = (type: RecordType) => (type === 'note' ? 0 : 1);

function edit(record: LocalRecord, values: Record<string, Value>): LocalRecord {
  const changed = Object.keys(values).filter((f) => values[f] !== record.values[f]);
  if (!changed.length) return record;
  return {
    ...record,
    values: { ...record.values, ...values },
    dirty: [...new Set([...record.dirty, ...changed])],
    pending: 1,
  };
}

function toChange(r: LocalRecord) {
  const { id, type, noteId } = r;
  if (r.deleted) return { id, type, noteId, deleted: true };
  const fields = Object.fromEntries(r.dirty.map((f) => [f, { v: r.values[f], base: r.base[f] ?? 0 }]));
  return { id, type, noteId, fields };
}
