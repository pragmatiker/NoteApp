<script lang="ts">
  import { flushSync, onMount } from 'svelte';
  import { app } from '../lib/app.svelte';
  import type { Item, Note } from '../lib/model';
  import Icon from './Icon.svelte';
  import TextField from './TextField.svelte';
  import Tick from './Tick.svelte';

  let { note }: { note: Note } = $props();

  let dialog: HTMLDialogElement;
  let confirming = $state(false);
  let pressedBackdrop = false;

  const items = $derived(app.itemsOf(note.id));
  const open = $derived(items.filter((i) => !i.checked));
  const ticked = $derived(items.filter((i) => i.checked));
  const edited = $derived(new Date(note.edited).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' }));

  onMount(() => {
    dialog.showModal();
    const empty = !note.title && !note.body && !items.some((i) => i.text);
    if (empty && !note.trashed) focusField(note.kind === 'list' && items[0] ? items[0].id : 'note-body');
    else dialog.focus();
  });

  function focusField(id: string, atEnd = false) {
    const field = document.getElementById(id) as HTMLTextAreaElement | null;
    field?.focus();
    if (atEnd) field?.setSelectionRange(field.value.length, field.value.length);
  }

  function addAfter(item?: Item) {
    const next = item && open[open.indexOf(item) + 1];
    const last = items.at(-1)?.pos ?? 0;
    const pos = item && next ? (item.pos + next.pos) / 2 : last + 1;
    const added = app.addItem(note.id, { pos });
    flushSync();
    focusField(added.id);
  }

  function itemKey(event: KeyboardEvent & { currentTarget: HTMLTextAreaElement }, item: Item) {
    if (event.isComposing) return;
    if (event.key === 'Enter') {
      event.preventDefault();
      if (event.currentTarget.value.trim()) addAfter(item);
    } else if (event.key === 'Backspace' && !event.currentTarget.value) {
      event.preventDefault();
      removeItem(item);
    }
  }

  function removeItem(item: Item) {
    const previous = open[open.indexOf(item) - 1];
    void app.remove(item.id);
    flushSync();
    if (previous) focusField(previous.id, true);
  }

  function titleKey(event: KeyboardEvent) {
    if (event.key !== 'Enter' || event.isComposing) return;
    event.preventDefault();
    if (note.kind === 'text') focusField('note-body');
    else if (open[0]) focusField(open[0].id);
    else addAfter();
  }

  function deleteForever() {
    app.close();
    void app.remove(note.id);
  }
</script>

{#snippet row(item: Item)}
  <li class={{ checked: item.checked }}>
    <Tick
      checked={item.checked}
      label={item.text}
      disabled={note.trashed}
      onchange={(checked) => app.update(item.id, { checked })}
    />
    <TextField
      id={item.id}
      value={item.text}
      label="List item"
      readonly={note.trashed}
      onsave={(text) => app.update(item.id, { text })}
      onkeydown={(e) => itemKey(e, item)}
    />
    {#if !note.trashed}
      <button class="icon-button" aria-label="Remove {item.text || 'empty item'}" onclick={() => removeItem(item)}>
        <Icon name="close" size={18} />
      </button>
    {/if}
  </li>
{/snippet}

<!-- svelte-ignore a11y_no_noninteractive_element_interactions, a11y_click_events_have_key_events -->
<dialog
  bind:this={dialog}
  aria-label={note.title || 'Note'}
  tabindex="-1"
  oncancel={(e) => {
    e.preventDefault();
    app.close();
  }}
  onpointerdown={(e) => (pressedBackdrop = e.target === dialog)}
  onclick={(e) => {
    if (pressedBackdrop && e.target === dialog) app.close();
  }}
>
  <div class="sheet">
    <header>
      <button class="icon-button" aria-label="Close note" onclick={() => app.close()}><Icon name="back" /></button>
      <span class="space"></span>
      {#if note.trashed}
        <button class="button" onclick={() => app.move(note.id, { trashed: false }, 'Note restored')}>Restore</button>
        {#if confirming}
          <button class="button danger" onclick={deleteForever}>Yes, delete forever</button>
        {:else}
          <button class="button danger" onclick={() => (confirming = true)}>Delete forever</button>
        {/if}
      {:else}
        <button
          class={['icon-button', { on: note.pinned }]}
          aria-label="Pin"
          title="Pin"
          aria-pressed={note.pinned}
          onclick={() => app.update(note.id, { pinned: !note.pinned })}><Icon name="pin" filled={note.pinned} /></button
        >
        <button
          class="icon-button"
          aria-label={note.kind === 'list' ? 'Turn into text' : 'Turn into checklist'}
          title={note.kind === 'list' ? 'Turn into text' : 'Turn into checklist'}
          onclick={() => app.convert(note.id)}><Icon name={note.kind === 'list' ? 'text' : 'list'} /></button
        >
        <button
          class="icon-button"
          aria-label={note.archived ? 'Unarchive' : 'Archive'}
          title={note.archived ? 'Unarchive' : 'Archive'}
          onclick={() => app.move(note.id, { archived: !note.archived }, note.archived ? 'Moved back to notes' : 'Note archived')}
          ><Icon name={note.archived ? 'unarchive' : 'archive'} /></button
        >
        <button
          class="icon-button"
          aria-label="Move to trash"
          title="Move to trash"
          onclick={() => app.move(note.id, { trashed: true }, 'Note moved to trash')}><Icon name="trash" /></button
        >
      {/if}
    </header>

    <div class="content">
      <TextField
        class="title"
        value={note.title}
        label="Title"
        placeholder="Title"
        readonly={note.trashed}
        onsave={(title) => app.update(note.id, { title })}
        onkeydown={titleKey}
      />
      {#if note.kind === 'text' || note.body}
        <TextField
          id="note-body"
          class="body"
          value={note.body}
          label="Note"
          placeholder="Note"
          readonly={note.trashed}
          onsave={(body) => app.update(note.id, { body })}
        />
      {/if}
      {#if note.kind === 'list'}
        <ul>
          {#each open as item (item.id)}{@render row(item)}{/each}
        </ul>
        {#if !note.trashed}
          <button class="add" onclick={() => addAfter()}><Icon name="plus" size={18} /> Add item</button>
        {/if}
        {#if ticked.length}
          <h2>Ticked ({ticked.length})</h2>
          <ul>
            {#each ticked as item (item.id)}{@render row(item)}{/each}
          </ul>
        {/if}
      {/if}
    </div>
    <footer>Edited {edited}</footer>
  </div>
</dialog>

<style>
  dialog {
    width: min(620px, calc(100vw - 48px));
    max-height: min(760px, calc(100dvh - 80px));
    padding: 0;
    overflow: auto;
    outline: 0;
  }
  .sheet {
    display: flex;
    flex-direction: column;
    min-height: 300px;
  }
  header {
    position: sticky;
    top: 0;
    z-index: 1;
    display: flex;
    align-items: center;
    padding: 6px;
    background: var(--card);
  }
  .space {
    flex: 1;
  }
  .on {
    color: var(--accent);
  }
  .content {
    flex: 1;
    padding: 6px 20px 20px;
  }
  .content :global(.title) {
    margin-bottom: 10px;
    font-size: 1.3rem;
    font-weight: 650;
    line-height: 1.3;
  }
  .content :global(.body) {
    min-height: 8em;
  }
  ul {
    margin: 0 -12px 0 -9px;
  }
  li {
    display: flex;
    align-items: flex-start;
  }
  li > :global(button:first-child) {
    min-height: 44px;
  }
  li > :global(textarea) {
    padding: 10px 0;
  }
  .checked > :global(textarea) {
    color: var(--soft);
    text-decoration: line-through;
  }
  h2 {
    margin: 18px 0 4px;
    font-size: 0.875rem;
    font-weight: 600;
    color: var(--soft);
  }
  .add {
    display: flex;
    align-items: center;
    gap: 9px;
    min-height: 44px;
    padding: 0;
    color: var(--soft);
  }
  footer {
    padding: 10px 20px calc(12px + env(safe-area-inset-bottom));
    font-size: 0.8125rem;
    color: var(--soft);
  }
  @media (max-width: 640px) {
    dialog {
      width: 100vw;
      max-width: none;
      height: 100dvh;
      max-height: none;
      border: 0;
      border-radius: 0;
    }
    .sheet {
      min-height: 100%;
    }
    header {
      padding-top: calc(6px + env(safe-area-inset-top));
    }
  }
</style>
