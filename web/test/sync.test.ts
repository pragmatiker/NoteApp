import 'fake-indexeddb/auto';
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer, type AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, expect, inject, test } from 'vitest';
import { byPosition, newItem, newNote, toItem, toNote } from '../src/lib/model';
import { Store } from '../src/lib/store';

const password = 'test password';
let port: number;
let dataDir: string;
let server: ChildProcess;

async function startServer() {
  dataDir = mkdtempSync(join(tmpdir(), 'noteapp-data-'));
  server = spawn(inject('binary'), {
    env: { NOTEAPP_DATA: dataDir, NOTEAPP_LISTEN: `127.0.0.1:${port}`, NOTEAPP_PASSWORD: password },
    stdio: 'ignore',
  });
  for (let i = 0; i < 200; i++) {
    if (await fetch(`http://127.0.0.1:${port}/api/health`).then((r) => r.ok, () => false)) return;
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error('server did not start');
}

async function stopServer() {
  const exited = new Promise((r) => server.once('exit', r));
  server.kill();
  await exited;
  rmSync(dataDir, { recursive: true });
}

beforeAll(async () => {
  port = await new Promise<number>((resolve) => {
    const probe = createServer().listen(0, '127.0.0.1', () => {
      const { port } = probe.address() as AddressInfo;
      probe.close(() => resolve(port));
    });
  });
  await startServer();
});
afterAll(stopServer);

class Device {
  online = true;
  loseReply = false;
  conflicts = 0;
  cookie = '';
  store: Store;

  constructor() {
    this.store = new Store(crypto.randomUUID(), {
      fetch: async (url, init) => {
        if (!this.online) throw new TypeError('offline');
        const res = await fetch(`http://127.0.0.1:${port}${url}`, {
          ...init,
          headers: { ...(init?.headers as Record<string, string>), cookie: this.cookie },
        });
        if (this.loseReply) {
          this.loseReply = false;
          throw new TypeError('connection lost');
        }
        return res;
      },
      onConflict: () => this.conflicts++,
    });
  }

  async signIn() {
    const res = await fetch(`http://127.0.0.1:${port}/api/login`, { method: 'POST', body: JSON.stringify({ password }) });
    this.cookie = res.headers.get('set-cookie')!.split(';')[0];
  }

  /** What the user sees: each note as title, body and item texts. */
  async view() {
    const records = await this.store.all();
    const items = records.filter((r) => r.type === 'item').map(toItem).sort(byPosition);
    return records
      .filter((r) => r.type === 'note')
      .map(toNote)
      .map((n) => ({ title: n.title, body: n.body, items: items.filter((i) => i.noteId === n.id).map((i) => i.text) }))
      .sort((a, b) => (a.body + a.title < b.body + b.title ? -1 : 1));
  }
}

// Signing in is rate limited, so the tests share two sessions.
const cookies: string[] = [];
let phone: Device;
let laptop: Device;

beforeEach(async () => {
  phone = new Device();
  laptop = new Device();
  for (const [i, d] of [phone, laptop].entries()) {
    if (!cookies[i]) {
      await d.signIn();
      cookies[i] = d.cookie;
    }
    d.cookie = cookies[i];
  }
});
afterEach(async () => {
  // Leave an empty server for the next test.
  phone.online = true;
  await settle();
  for (const r of await phone.store.all()) if (r.type === 'note') await phone.store.remove(r.id);
  await phone.store.sync();
  phone.store.close();
  laptop.store.close();
});

async function settle() {
  for (const d of [phone, laptop, phone]) expect(await d.store.sync()).toBe('synced');
}

async function sharedNote(fields = {}, texts: string[] = []) {
  const note = newNote({ title: 'Shared', ...fields });
  const items = texts.map((text, i) => newItem(note.id, { text, pos: i + 1 }));
  await phone.store.create(note, items);
  await settle();
  return { note, items };
}

async function expectBoth(view: unknown) {
  expect(await phone.view()).toEqual(view);
  expect(await laptop.view()).toEqual(view);
}

test('a note written offline reaches the other device later', async () => {
  phone.online = false;
  await phone.store.create(newNote({ title: 'Trip', body: 'pack' }));
  expect(await phone.store.sync()).toBe('offline');
  expect(await phone.store.pendingCount()).toBe(1);
  phone.online = true;
  await settle();
  expect(await phone.store.pendingCount()).toBe(0);
  await expectBoth([{ title: 'Trip', body: 'pack', items: [] }]);
});

test('a proxy that asks for a login signs out and loses nothing', async () => {
  const answers = [
    new Response(null, { status: 302, headers: { Location: 'https://auth.example.com' } }),
    new Response('login', { status: 401 }),
    new Response('<html>login</html>', { headers: { 'Content-Type': 'text/html' } }),
  ];
  const store = new Store(crypto.randomUUID(), { fetch: async () => answers.shift()! });
  await store.create(newNote({ title: 'Trip' }));
  while (answers.length) expect(await store.sync()).toBe('signed-out');
  expect(await store.pendingCount()).toBe(1);
  store.close();
});

test('ticks and new items from both devices are combined', async () => {
  const { note, items } = await sharedNote({ kind: 'list' }, ['milk', 'eggs']);
  await phone.store.update(items[0].id, { checked: true });
  await phone.store.addItem(newItem(note.id, { text: 'bread', pos: 3 }));
  await laptop.store.update(items[1].id, { checked: true });
  await laptop.store.addItem(newItem(note.id, { text: 'tea', pos: 4 }));
  await settle();
  await expectBoth([{ title: 'Shared', body: '', items: ['milk', 'eggs', 'bread', 'tea'] }]);
  const ticked = (await phone.store.all()).filter((r) => r.values.checked).length;
  expect(ticked).toBe(2);
});

test('two versions of the same text are both kept', async () => {
  const { note } = await sharedNote({ body: 'start' });
  await phone.store.update(note.id, { body: 'from phone' });
  await laptop.store.update(note.id, { body: 'from laptop' });
  await settle();
  await expectBoth([
    { title: 'Shared', body: 'from laptop', items: [] },
    { title: 'Shared', body: 'from phone', items: [] },
  ]);
  expect([phone.conflicts, laptop.conflicts]).toEqual([0, 1]);
});

test('two titles are joined and two item texts are both kept', async () => {
  const { note, items } = await sharedNote({ kind: 'list' }, ['milk']);
  await phone.store.update(note.id, { title: 'A' });
  await phone.store.update(items[0].id, { text: 'oat milk' });
  await laptop.store.update(note.id, { title: 'B' });
  await laptop.store.update(items[0].id, { text: 'soy milk' });
  await settle();
  await expectBoth([{ title: 'A / B', body: '', items: ['oat milk', 'soy milk'] }]);
});

test('typing on after a lost reply makes no copy', async () => {
  const { note } = await sharedNote();
  await phone.store.update(note.id, { body: 'hel' });
  phone.loseReply = true;
  expect(await phone.store.sync()).toBe('offline');
  await phone.store.update(note.id, { body: 'hello' });
  await settle();
  await expectBoth([{ title: 'Shared', body: 'hello', items: [] }]);
});

test('a conflict after a lost reply is copied once', async () => {
  const { note } = await sharedNote({ body: 'start' });
  await phone.store.update(note.id, { body: 'from phone' });
  await phone.store.sync();
  await laptop.store.update(note.id, { body: 'from laptop' });
  laptop.loseReply = true;
  await laptop.store.sync();
  await settle();
  expect(await phone.view()).toHaveLength(2);
});

test('edits to a note deleted elsewhere bring the whole note back', async () => {
  const { note, items } = await sharedNote({ kind: 'list' }, ['milk', 'eggs']);
  await phone.store.remove(note.id);
  await laptop.store.update(items[1].id, { text: '12 eggs' });
  await settle();
  await expectBoth([{ title: 'Shared', body: '', items: ['milk', '12 eggs'] }]);
});

test('a delete does not destroy an edit this device has not seen', async () => {
  const { note, items } = await sharedNote({ kind: 'list' }, ['milk', 'eggs']);
  await laptop.store.update(items[1].id, { text: '12 eggs' });
  await laptop.store.sync();
  await phone.store.remove(note.id);
  await settle();
  await expectBoth([{ title: 'Shared', body: '', items: ['milk', '12 eggs'] }]);
});

test('an unchanged note is deleted on both devices', async () => {
  const { note } = await sharedNote({ kind: 'list' }, ['milk']);
  await laptop.store.remove(note.id);
  await settle();
  await expectBoth([]);
  expect(await phone.store.all()).toEqual([]);
});

test('a note deleted before it was ever sent leaves nothing behind', async () => {
  const note = newNote();
  await phone.store.create(note);
  await phone.store.remove(note.id);
  await settle();
  expect(await phone.store.pendingCount()).toBe(0);
});

test('closing a note right after typing keeps it, and an empty one goes', async () => {
  const [typed, empty] = [newNote(), newNote()];
  await phone.store.create(typed);
  await phone.store.create(empty);
  void phone.store.update(typed.id, { body: 'x' });
  await Promise.all([phone.store.discardIfEmpty(typed.id), phone.store.discardIfEmpty(empty.id)]);
  expect(await phone.view()).toEqual([{ title: '', body: 'x', items: [] }]);
});

test('converting to a list and back keeps the lines', async () => {
  const { note } = await sharedNote({ body: 'milk\n\neggs' });
  await phone.store.convert(note.id);
  await settle();
  await expectBoth([{ title: 'Shared', body: '', items: ['milk', 'eggs'] }]);
  await laptop.store.convert(note.id);
  await settle();
  await expectBoth([{ title: 'Shared', body: 'milk\neggs', items: [] }]);
});

test('more changes than fit in one request all arrive', async () => {
  const note = newNote({ title: 'Long', kind: 'list' });
  const texts = Array.from({ length: 1200 }, (_, i) => `item ${i}`);
  await phone.store.create(note, texts.map((text, i) => newItem(note.id, { text, pos: i })));
  await settle();
  expect((await laptop.view())[0].items).toEqual(texts);
});

test('devices that edit at random always end up the same', async () => {
  let state = 7;
  const random = (n: number) => (state = (state * 48271) % 2147483647) % n;
  const { note } = await sharedNote({ kind: 'list', body: 'x' }, ['a', 'b', 'c']);
  for (let step = 0; step < 150; step++) {
    const device = [phone, laptop][random(2)];
    const records = await device.store.all();
    const target = records[random(records.length || 1)];
    const action = random(10);
    if (action === 0) await device.store.create(newNote({ title: `n${step}` }));
    else if (action === 1) await device.store.addItem(newItem(note.id, { text: `i${step}`, pos: random(9) }));
    else if (action === 2 && target) await device.store.remove(target.id);
    else if (action === 3 && target?.type === 'note') await device.store.convert(target.id);
    else if (action <= 5) {
      device.loseReply = random(3) === 0;
      await device.store.sync();
      device.loseReply = false;
    } else if (target) {
      await device.store.update(target.id, target.type === 'note' ? { body: `b${step}` } : { text: `t${step}`, checked: !!random(2) });
    }
  }
  await settle();
  await settle();
  expect(await laptop.view()).toEqual(await phone.view());
});

// Last, because it replaces the server and with it the shared sessions.
test('a new empty server gets everything back from the devices', async () => {
  await sharedNote({ kind: 'list' }, ['milk']);
  await stopServer();
  await startServer();
  expect(await phone.store.sync()).toBe('signed-out');
  cookies.length = 0;
  for (const d of [phone, laptop]) {
    await d.signIn();
    cookies.push(d.cookie);
  }
  await settle();
  await expectBoth([{ title: 'Shared', body: '', items: ['milk'] }]);
});
