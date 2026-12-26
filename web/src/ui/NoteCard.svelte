<script lang="ts">
  import { app } from '../lib/app.svelte';
  import type { Note } from '../lib/model';
  import Icon from './Icon.svelte';
  import Tick from './Tick.svelte';

  const maxItems = 10;

  let { note }: { note: Note } = $props();

  const items = $derived(app.itemsOf(note.id));
  const open = $derived(items.filter((i) => !i.checked));
  const shown = $derived(open.slice(0, maxItems));
  const rest = $derived(open.length - shown.length);
  const ticked = $derived(items.length - open.length);
  const name = $derived(note.title || note.body.slice(0, 60) || items[0]?.text || 'Empty note');
</script>

<article data-color={note.color || undefined}>
  <button class="open" aria-label="Open {name}" onclick={() => app.open(note.id)}></button>
  {#if note.title}<h2>{note.title}</h2>{/if}
  {#if note.body}<p class="body">{note.body}</p>{/if}
  {#if note.kind === 'list'}
    <ul>
      {#each shown as item (item.id)}
        <li>
          <Tick
            checked={item.checked}
            label={item.text}
            disabled={note.trashed}
            onchange={(checked) => app.update(item.id, { checked })}
          />
          <span>{item.text}</span>
        </li>
      {/each}
    </ul>
    {#if rest || ticked}
      <p class="more">{[rest && `${rest} more`, ticked && `${ticked} ticked`].filter(Boolean).join(', ')}</p>
    {/if}
  {/if}
  {#if app.query && note.archived && app.view === 'notes'}<p class="more">In archive</p>{/if}
  {#if !note.title && !note.body && !items.length}<p class="more">Empty note</p>{/if}
  {#if !note.trashed}
    <button
      class={['icon-button pin', { pinned: note.pinned }]}
      aria-pressed={note.pinned}
      aria-label="Pin {name}"
      onclick={() => app.update(note.id, { pinned: !note.pinned })}><Icon name="pin" size={19} filled={note.pinned} /></button
    >
  {/if}
</article>

<style>
  article {
    position: relative;
    padding: 14px 16px;
    background: var(--card);
    border: 1px solid var(--line);
    border-radius: 12px;
  }
  .open {
    position: absolute;
    inset: 0;
    width: 100%;
    border-radius: inherit;
  }
  h2 {
    margin-right: 30px;
    font-size: 1rem;
    font-weight: 650;
    line-height: 1.35;
  }
  .body {
    display: -webkit-box;
    -webkit-box-orient: vertical;
    -webkit-line-clamp: 12;
    line-clamp: 12;
    overflow: hidden;
    white-space: pre-wrap;
  }
  .body:first-of-type:not(h2 + .body) {
    margin-right: 30px;
  }
  h2 + .body,
  h2 + ul {
    margin-top: 6px;
  }
  /* Taps on text open the note; only the tick boxes sit above that button. */
  h2,
  p,
  li span {
    pointer-events: none;
  }
  ul {
    margin-left: -9px;
  }
  li {
    display: flex;
    align-items: flex-start;
    pointer-events: none;
  }
  li :global(button) {
    position: relative;
    pointer-events: auto;
  }
  li span {
    padding: 6px 30px 6px 0;
  }
  .more {
    margin-top: 6px;
    font-size: 0.875rem;
    color: var(--soft);
  }
  .pin {
    position: absolute;
    top: 2px;
    right: 2px;
  }
  .pinned {
    color: var(--accent);
  }
  @media (hover: hover) {
    .pin:not(.pinned) {
      opacity: 0;
    }
    article:hover .pin,
    .pin:focus-visible {
      opacity: 1;
    }
    article:hover {
      border-color: var(--soft);
    }
  }
</style>
