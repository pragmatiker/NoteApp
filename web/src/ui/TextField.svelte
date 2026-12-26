<script lang="ts">
  import { untrack } from 'svelte';

  let { value, label, placeholder = '', readonly = false, onsave, onkeydown, id, class: className = '' }: {
    value: string;
    label: string;
    placeholder?: string;
    readonly?: boolean;
    onsave: (value: string) => Promise<unknown>;
    onkeydown?: (event: KeyboardEvent & { currentTarget: HTMLTextAreaElement }) => void;
    id?: string;
    class?: string;
  } = $props();

  // The field shows its own draft while saves are running. Otherwise a save
  // that finishes late would put back an older text under the cursor.
  let draft = $state(untrack(() => value));
  let saving = $state(0);
  let element: HTMLTextAreaElement;

  $effect(() => {
    if (saving === 0 && value !== untrack(() => draft)) draft = value;
  });

  function fit() {
    element.style.height = 'auto';
    element.style.height = `${element.scrollHeight}px`;
  }

  $effect(() => {
    void draft;
    fit();
  });

  $effect(() => {
    let width = element.clientWidth;
    const observer = new ResizeObserver(() => {
      if (element.clientWidth === width) return;
      width = element.clientWidth;
      fit();
    });
    observer.observe(element);
    return () => observer.disconnect();
  });

  async function save() {
    saving++;
    try {
      await onsave(draft);
    } finally {
      saving--;
    }
  }
</script>

<textarea
  bind:this={element}
  bind:value={draft}
  {id}
  {placeholder}
  {readonly}
  {onkeydown}
  class={className}
  aria-label={label}
  rows="1"
  oninput={save}
></textarea>

<style>
  textarea {
    display: block;
    width: 100%;
    padding: 0;
    border: 0;
    outline: 0;
    resize: none;
    overflow: hidden;
    background: none;
  }
  textarea::placeholder {
    color: var(--soft);
    opacity: 1;
  }
</style>
