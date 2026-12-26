<script lang="ts">
  import Icon from './Icon.svelte';

  let { checked, label, disabled = false, onchange }: {
    checked: boolean;
    label: string;
    disabled?: boolean;
    onchange: (checked: boolean) => void;
  } = $props();
</script>

<button type="button" role="checkbox" aria-checked={checked} aria-label={label || 'Empty item'} {disabled} onclick={() => onchange(!checked)}>
  <span class={{ checked }}>{#if checked}<Icon name="check" size={14} />{/if}</span>
</button>

<style>
  button {
    display: grid;
    place-items: center;
    flex: none;
    width: 36px;
    min-height: 36px;
    padding: 0;
    border-radius: 8px;
  }
  span {
    display: grid;
    place-items: center;
    width: 18px;
    height: 18px;
    border: 1.7px solid var(--soft);
    border-radius: 5px;
  }
  .checked {
    background: var(--accent);
    border-color: var(--accent);
    color: var(--on-accent);
  }
</style>
