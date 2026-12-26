<script lang="ts">
  import { flushSync } from 'svelte';
  import { app, type View } from '../lib/app.svelte';
  import type { Note } from '../lib/model';
  import Editor from './Editor.svelte';
  import Icon, { type IconName } from './Icon.svelte';
  import Login from './Login.svelte';
  import NoteCard from './NoteCard.svelte';

  const tabs: { view: View; label: string; icon: IconName }[] = [
    { view: 'notes', label: 'Notes', icon: 'text' },
    { view: 'archive', label: 'Archive', icon: 'archive' },
    { view: 'trash', label: 'Trash', icon: 'trash' },
  ];

  let width = $state(0);
  let account: HTMLDialogElement | undefined = $state();
  let signOutProblem = $state('');
  let message: HTMLElement;

  const columns = $derived(Math.max(1, Math.min(5, Math.floor((width + 12) / 252))));
  const pinned = $derived(app.view === 'notes' ? app.visible.filter((n) => n.pinned) : []);
  const others = $derived(app.view === 'notes' ? app.visible.filter((n) => !n.pinned) : app.visible);
  const openNote = $derived(app.openId ? app.notes.get(app.openId) : undefined);

  const waiting = $derived(app.pending === 1 ? '1 change waiting' : `${app.pending} changes waiting`);
  const status = $derived.by((): { icon: IconName; text: string } => {
    if (app.status === 'signed-out') return { icon: 'offline', text: 'Sign in again to sync' };
    if (app.status === 'error') return { icon: 'offline', text: 'Sync problem, trying again' };
    if (app.status === 'offline') return { icon: 'offline', text: app.pending ? `Offline, ${waiting}` : 'Offline' };
    if (app.pending) return { icon: 'syncing', text: 'Syncing' };
    return { icon: 'synced', text: 'Synced' };
  });

  $effect(() => {
    // The open note was deleted on another device, or the address is old.
    if (app.ready && app.openId && !openNote) app.close();
  });

  $effect(() => {
    message.hidePopover();
    if (app.message) message.showPopover();
  });

  /** Fills columns by estimated height, so they end up about equally long. */
  function layout(notes: Note[]): Note[][] {
    const cols = Array.from({ length: columns }, () => ({ height: 0, notes: [] as Note[] }));
    for (const note of notes) {
      const col = cols.reduce((a, b) => (b.height < a.height ? b : a));
      const lines = note.body.split('\n').reduce((sum, l) => sum + 1 + Math.floor(l.length / 32), 0);
      const open = app.itemsOf(note.id).filter((i) => !i.checked).length;
      col.height += 50 + (note.title ? 24 : 0) + Math.min(lines, 12) * 23 + Math.min(open, 10) * 36;
      col.notes.push(note);
    }
    return cols.map((c) => c.notes);
  }

  function add(kind: Note['kind']) {
    app.query = '';
    if (app.view !== 'notes') app.show('notes');
    // iOS opens the keyboard only if the field gets focus during the tap.
    flushSync(() => app.addNote(kind));
  }

  function openAccount() {
    void app.checkSession();
    account?.showModal();
  }

  async function signOut() {
    signOutProblem = '';
    if (!(await app.signOut())) signOutProblem = 'You can only sign out while your server can be reached.';
  }

  void app.start();
</script>

{#snippet grid(notes: Note[])}
  <div class="grid">
    {#each layout(notes) as column, i (i)}
      <div class="column">
        {#each column as note (note.id)}<NoteCard {note} />{/each}
      </div>
    {/each}
  </div>
{/snippet}

{#if app.ready && !app.signedIn}
  <main class="login"><Login heading="Notes" /></main>
{:else if app.ready}
  <header>
    <label class="search">
      <Icon name="search" size={20} />
      <input type="search" placeholder="Search" aria-label="Search notes" bind:value={app.query} />
    </label>
    <button class="status" onclick={openAccount}>
      <Icon name={status.icon} /><span>{status.text}</span>
    </button>
  </header>

  <nav aria-label="Views">
    {#each tabs as { view, label, icon } (view)}
      <button aria-current={app.view === view ? 'page' : undefined} onclick={() => app.show(view)}>
        <Icon name={icon} size={20} />{label}
      </button>
    {/each}
  </nav>

  <main bind:clientWidth={width}>
    {#if width}
      {#if app.visible.length === 0}
        <p class="empty">
          {#if app.query}No notes match “{app.query}”.
          {:else if app.view === 'archive'}Archived notes appear here.
          {:else if app.view === 'trash'}Notes you delete wait here until you delete them forever.
          {:else}No notes yet. Start one with the buttons below.{/if}
        </p>
      {/if}
      {#if pinned.length}
        <h2>Pinned</h2>
        {@render grid(pinned)}
        {#if others.length}<h2>Others</h2>{/if}
      {/if}
      {@render grid(others)}
    {/if}
  </main>

  <div class="new">
    <button onclick={() => add('list')}><Icon name="list" /> New list</button>
    <button onclick={() => add('text')}><Icon name="plus" /> New note</button>
  </div>

  {#if openNote}
    {#key openNote.id}<Editor note={openNote} />{/key}
  {/if}

  <dialog class="account" bind:this={account} aria-label="Sync and sign-in" onclose={() => (signOutProblem = '')}>
    <h2>{status.text}</h2>
    {#if app.status === 'signed-out'}
      <Login />
    {:else}
      <p>
        {#if app.pending}Everything is saved on this device. It will sync when your server can be reached.
        {:else}Your notes are saved on this device and on your server.{/if}
      </p>
    {/if}
    <p>
      Signing out removes the notes from this device.
      {#if app.mode === 'proxy'}It does not end the session with your login provider.{/if}
      {#if app.pending}<strong>{waiting}. Signing out now loses {app.pending === 1 ? 'it' : 'them'}.</strong>{/if}
    </p>
    {#if signOutProblem}<p role="alert" class="problem">{signOutProblem}</p>{/if}
    <div class="actions">
      <button class="button danger" onclick={signOut}>Sign out</button>
      <button class="button" onclick={() => account?.close()}>Close</button>
    </div>
  </dialog>
{/if}

<!-- A popover, so that it also shows above an open note. -->
<div class="message" role="status" popover="manual" bind:this={message}>{app.message}</div>

<style>
  .login {
    display: grid;
    min-height: 100dvh;
  }
  header {
    position: sticky;
    top: 0;
    z-index: 2;
    display: flex;
    align-items: center;
    gap: 8px;
    padding: calc(10px + env(safe-area-inset-top)) 16px 8px;
    background: var(--bg);
  }
  .search {
    display: flex;
    flex: 1;
    align-items: center;
    gap: 10px;
    max-width: 560px;
    min-height: 46px;
    padding: 0 14px;
    color: var(--soft);
    background: var(--card);
    border: 1px solid var(--line);
    border-radius: 12px;
  }
  .search:focus-within {
    border-color: var(--accent);
  }
  .search input {
    width: 100%;
    color: var(--ink);
    background: none;
    border: 0;
    outline: 0;
    appearance: none;
  }
  .status {
    display: flex;
    align-items: center;
    gap: 7px;
    min-width: 44px;
    min-height: 44px;
    margin-left: auto;
    padding: 0 10px;
    font-size: 0.875rem;
    color: var(--soft);
    border-radius: 10px;
  }
  nav {
    display: flex;
    gap: 4px;
    padding: 0 12px 8px;
  }
  nav button {
    display: flex;
    align-items: center;
    gap: 7px;
    min-height: 44px;
    padding: 0 12px;
    color: var(--soft);
    border-radius: 10px;
  }
  nav [aria-current] {
    font-weight: 600;
    color: var(--accent);
    background: var(--hover);
  }
  main:not(.login) {
    margin: 0 16px calc(110px + env(safe-area-inset-bottom));
  }
  main h2 {
    margin: 14px 2px 8px;
    font-size: 0.875rem;
    font-weight: 600;
    color: var(--soft);
  }
  .grid {
    display: flex;
    align-items: flex-start;
    gap: 12px;
  }
  .column {
    display: grid;
    flex: 1;
    gap: 12px;
    min-width: 0;
  }
  .empty {
    padding: 18vh 24px 0;
    text-align: center;
    color: var(--soft);
  }
  .new {
    position: fixed;
    right: calc(16px + env(safe-area-inset-right));
    bottom: calc(18px + env(safe-area-inset-bottom));
    z-index: 2;
    display: flex;
    overflow: hidden;
    color: var(--on-accent);
    background: var(--accent);
    border-radius: 14px;
    box-shadow: 0 6px 20px #08100d40;
  }
  .new button {
    display: flex;
    align-items: center;
    gap: 8px;
    min-height: 54px;
    padding: 0 18px;
    font-weight: 600;
  }
  .new button:focus-visible {
    outline-color: var(--on-accent);
    outline-offset: -5px;
  }
  .new button + button {
    border-left: 1px solid color-mix(in srgb, var(--on-accent) 30%, transparent);
  }
  .account {
    width: min(400px, calc(100vw - 32px));
    padding: 22px;
  }
  .account h2 {
    margin-bottom: 8px;
    font-size: 1.15rem;
  }
  .account :global(form) {
    width: 100%;
    padding: 0 0 18px;
  }
  .account p {
    margin-bottom: 12px;
  }
  .problem {
    color: var(--danger);
  }
  .actions {
    display: flex;
    justify-content: space-between;
    margin: 6px -10px -8px;
  }
  .message {
    inset: auto auto calc(88px + env(safe-area-inset-bottom)) 50%;
    margin: 0;
    border: 0;
    width: max-content;
    max-width: calc(100vw - 32px);
    padding: 12px 18px;
    color: var(--bg);
    background: var(--ink);
    border-radius: 10px;
    transform: translateX(-50%);
  }
  @media (max-width: 640px) {
    .status span {
      position: absolute;
      width: 1px;
      height: 1px;
      overflow: hidden;
      clip-path: inset(50%);
      white-space: nowrap;
    }
  }
</style>
