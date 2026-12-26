import { SvelteMap } from 'svelte/reactivity';
import { byPosition, positionsFor, newItem, newNote, toItem, toNote, type Item, type ItemFields, type LocalRecord, type Note, type NoteFields, type Value } from './model';
import { dbName, syncTag } from './names';
import { isJSON, isLoginPage, Store, type Changes, type SyncResult } from './store';

export type View = 'notes' | 'archive' | 'trash';
export type Status = SyncResult | 'syncing';

/** How this server signs people in, or 'unknown' while it cannot be reached. */
export type SignInMode = 'password' | 'proxy' | 'unknown';

const views: View[] = ['notes', 'archive', 'trash'];
const maxRetryDelay = 60_000;

class App {
  ready = $state(false);
  signedIn = $state(false);
  view = $state<View>('notes');
  openId = $state<string | null>(null);
  mode = $state<SignInMode>('unknown');
  /** The proxy's user, if that user may not open these notes. */
  wrongUser = $state('');
  status = $state<Status>('synced');
  pending = $state(0);
  message = $state('');
  query = $state('');

  notes = new SvelteMap<string, Note>();
  items = new SvelteMap<string, Item>();

  #itemsByNote = $derived.by(() => {
    const groups = new Map<string, Item[]>();
    for (const item of this.items.values()) {
      const group = groups.get(item.noteId);
      if (group) group.push(item);
      else groups.set(item.noteId, [item]);
    }
    for (const group of groups.values()) group.sort(byPosition);
    return groups;
  });

  visible = $derived.by(() => {
    const words = this.query.toLocaleLowerCase().split(/\s+/).filter(Boolean);
    return [...this.notes.values()]
      .filter((n) => {
        if (n.trashed !== (this.view === 'trash')) return false;
        // Searching from the main view also finds archived notes.
        if (this.view !== 'trash' && !words.length && n.archived !== (this.view === 'archive')) return false;
        if (this.view === 'archive' && !n.archived) return false;
        if (!words.length) return true;
        const text = [n.title, n.body, ...this.itemsOf(n.id).map((i) => i.text)].join('\n').toLocaleLowerCase();
        return words.every((w) => text.includes(w));
      })
      .sort((a, b) => b.edited - a.edited || (a.id < b.id ? -1 : 1));
  });

  #store = new Store(dbName, {
    onChange: (changes) => this.#apply(changes),
    onConflict: () => this.say('This was also changed on another device. Both versions were kept.'),
  });
  #events: EventSource | undefined;
  #soon: ReturnType<typeof setTimeout> | undefined;
  #retry: ReturnType<typeof setTimeout> | undefined;
  #retryDelay = 0;
  #running = false;
  /** Positions of items whose move is still being saved. */
  #moving = new Map<string, number>();
  #again = false;
  #messageTimer: ReturnType<typeof setTimeout> | undefined;

  itemsOf = (noteId: string): Item[] => this.#itemsByNote.get(noteId) ?? [];

  async start() {
    this.#readLocation();
    addEventListener('popstate', () => this.#readLocation());
    addEventListener('online', () => this.#wake());
    addEventListener('focus', () => this.#wake());
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') this.#wake();
      else {
        // An idle connection would drain the battery in the background.
        this.#events?.close();
        this.#events = undefined;
        if (this.pending) void this.sync();
      }
    });
    const returning = new URLSearchParams(location.search).has('signed-in');
    if (returning) history.replaceState(null, '', '/');
    try {
      this.signedIn = await this.#store.signedIn();
      this.#apply(new Map((await this.#store.all()).map((r) => [r.id, r])));
      if (!this.signedIn) {
        const ok = await this.checkSession();
        if (ok && (returning || !(await this.#store.signedOut()))) await this.#enter();
      }
    } catch (err) {
      this.#failed(err);
    }
    this.ready = true;
    this.#wake();
  }

  #apply(changes: Changes) {
    for (const [id, record] of changes) {
      if (!record) {
        this.notes.delete(id);
        this.items.delete(id);
      } else this.#show(record);
    }
    void this.#store.pendingCount().then((n) => (this.pending = n), () => {});
  }

  #show(record: LocalRecord) {
    if (record.type === 'note') this.notes.set(record.id, toNote(record));
    else {
      const item = toItem(record);
      this.items.set(item.id, { ...item, pos: this.#moving.get(item.id) ?? item.pos });
    }
  }

  // Editing. Each method returns once the change is saved on this device.

  async #save(work: Promise<unknown>) {
    try {
      await work;
      this.#syncSoon();
    } catch (err) {
      this.#failed(err);
    }
  }

  #failed(err: unknown) {
    console.error(err);
    this.say('This device could not save your notes. Free up some storage and reload.', true);
  }

  /** Shows the note at once, so the keyboard can open in the same tap. */
  addNote(kind: NoteFields['kind']) {
    const note = newNote({ kind });
    const items = kind === 'list' ? [newItem(note.id)] : [];
    this.notes.set(note.id, note);
    for (const item of items) this.items.set(item.id, item);
    void this.#save(this.#store.create(note, items));
    this.open(note.id);
  }

  addItem(noteId: string, fields: Partial<ItemFields>): Item {
    const item = newItem(noteId, fields);
    this.items.set(item.id, item);
    void this.#save(this.#store.addItem(item));
    return item;
  }

  /** Moves an open item behind another one, or to the top. */
  moveItem(id: string, afterId: string | null) {
    const item = this.items.get(id);
    if (!item) return;
    const others = this.itemsOf(item.noteId).filter((i) => !i.checked && i.id !== id);
    const at = afterId ? others.findIndex((i) => i.id === afterId) + 1 : 0;
    const moves = positionsFor(item, others, at);
    // Shown at once, and kept until saved, so that quick moves in a row do not
    // make the list jump back to an earlier order.
    for (const [moved, pos] of moves) {
      this.#moving.set(moved.id, pos);
      this.items.set(moved.id, { ...moved, pos });
      const done = () => {
        if (this.#moving.get(moved.id) === pos) this.#moving.delete(moved.id);
      };
      void this.#save(this.#store.update(moved.id, { pos }).finally(done));
    }
  }

  update(id: string, values: Record<string, Value>) {
    return this.#save(this.#store.update(id, values));
  }

  remove(id: string) {
    this.items.delete(id);
    return this.#save(this.#store.remove(id));
  }

  convert(id: string) {
    return this.#save(this.#store.convert(id));
  }

  async move(id: string, values: Partial<Pick<NoteFields, 'archived' | 'trashed'>>, message: string) {
    if (this.openId === id) this.close();
    await this.update(id, values);
    this.say(message);
  }

  // Navigation. The address holds the open view and note, so the phone's back
  // gesture closes a note.

  #readLocation() {
    const [view, id] = location.hash.slice(1).split('/');
    const before = this.openId;
    this.view = views.find((v) => v === view) ?? 'notes';
    this.openId = id || null;
    if (before && before !== this.openId) void this.#save(this.#store.discardIfEmpty(before));
  }

  open(id: string) {
    history.pushState({ opened: true }, '', `#${this.view}/${id}`);
    this.openId = id;
  }

  close() {
    if (history.state?.opened) history.back();
    else {
      history.replaceState(null, '', `#${this.view}`);
      this.#readLocation();
    }
  }

  show(view: View) {
    history.pushState(null, '', `#${view}`);
    this.query = '';
    this.#readLocation();
    scrollTo(0, 0);
  }

  // Sync

  #wake() {
    if (!this.signedIn) return;
    this.#retryDelay = 0;
    void this.sync();
    if (document.visibilityState === 'visible' && (!this.#events || this.#events.readyState === EventSource.CLOSED)) {
      this.#events = new EventSource('/api/events');
      this.#events.onmessage = () => void this.sync();
    }
  }

  #syncSoon() {
    clearTimeout(this.#soon);
    this.#soon = setTimeout(() => void this.sync(), 800);
  }

  async sync() {
    if (!this.signedIn) return;
    if (this.#running) {
      this.#again = true;
      return;
    }
    this.#running = true;
    clearTimeout(this.#retry);
    if (this.status === 'synced') this.status = 'syncing';
    let result: SyncResult;
    try {
      do {
        this.#again = false;
        result = await this.#store.sync();
      } while (this.#again && result === 'synced');
    } catch (err) {
      this.#failed(err);
      result = 'error';
    }
    this.#running = false;
    this.status = result;
    if (result === 'signed-out') void this.checkSession();
    if (result === 'synced') this.#retryDelay = 0;
    else if (result !== 'signed-out') {
      this.#retryDelay = Math.min(Math.max(this.#retryDelay * 2, 4000), maxRetryDelay);
      this.#retry = setTimeout(() => void this.sync(), this.#retryDelay);
      if (result === 'offline' && this.pending) void this.#askForBackgroundSync();
    }
  }

  async #askForBackgroundSync() {
    try {
      const registration = (await navigator.serviceWorker.ready) as ServiceWorkerRegistration & {
        sync?: { register(tag: string): Promise<void> };
      };
      await registration.sync?.register(syncTag);
    } catch {
      // Not available here; the app syncs when it is next open.
    }
  }

  // Sign-in

  /** Asks the server how to sign in, and whether this device already is. */
  async checkSession(): Promise<boolean> {
    this.wrongUser = '';
    try {
      const res = await fetch('/api/session', { redirect: 'manual', signal: AbortSignal.timeout(10_000) });
      // The server itself always answers with JSON, so this is the proxy.
      if (isLoginPage(res) || (res.ok && !isJSON(res))) {
        this.mode = 'proxy';
        return false;
      }
      if (!res.ok) throw new Error(`status ${res.status}`);
      const session = (await res.json()) as { mode: 'password' | 'proxy'; signedIn: boolean; user?: string };
      this.mode = session.mode;
      if (!session.signedIn) this.wrongUser = session.user ?? '';
      return session.signedIn;
    } catch {
      this.mode = 'unknown';
      return false;
    }
  }

  async #enter() {
    await this.#store.setSignedIn();
    this.signedIn = true;
    this.status = 'syncing';
    // Asks the browser not to clear the notes when storage runs low.
    void navigator.storage?.persist?.();
    this.#events?.close();
    this.#events = undefined;
    this.#wake();
  }

  /** Returns a message to show, or nothing on success. */
  async signIn(password: string): Promise<string | undefined> {
    let res: Response;
    try {
      res = await fetch('/api/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ password }),
      });
    } catch {
      return 'No connection to your server. Check your network and try again.';
    }
    if (res.status === 401) return 'That password is not right.';
    if (res.status === 429) return 'Too many attempts. Wait a few seconds and try again.';
    if (!res.ok) return `Your server had a problem (${res.status}). Try again in a moment.`;
    await this.#enter();
  }

  /** Removes the notes from this device. Returns false when offline. */
  async signOut(): Promise<boolean> {
    try {
      const res = await fetch('/api/logout', { method: 'POST', redirect: 'manual' });
      if (!res.ok && !isLoginPage(res)) return false;
    } catch {
      return false;
    }
    this.signedIn = false;
    this.#events?.close();
    clearTimeout(this.#retry);
    clearTimeout(this.#soon);
    await this.#store.clear();
    location.replace('/');
    return true;
  }

  say(message: string, keep = false) {
    this.message = message;
    clearTimeout(this.#messageTimer);
    if (!keep) this.#messageTimer = setTimeout(() => (this.message = ''), 5000);
  }
}

export const app = new App();
