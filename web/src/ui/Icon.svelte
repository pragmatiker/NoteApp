<script module lang="ts">
  const paths = {
    pin: 'M9 4h6l-1 6 3 3v2H7v-2l3-3-1-6ZM12 15v6',
    archive: 'M4 5h16v4H4zM6 9v10h12V9M10 13h4',
    unarchive: 'M4 5h16v4H4zM6 9v10h12V9M12 17v-5M9.5 14.5 12 12l2.5 2.5',
    trash: 'M5 7h14M10 7V4h4v3M7 7l1 13h8l1-13M10 11v5M14 11v5',
    restore: 'M5 12a7 7 0 1 0 2.5-5.4M5 4v4h4',
    palette: 'M12 3a9 9 0 1 0 0 18c1.4 0 2-.9 2-1.8 0-1.3-1-1.6-1-2.7 0-.9.7-1.5 1.6-1.5H17a4 4 0 0 0 4-4c0-4.500-4-8-9-8ZM7.500 12h.01M9.500 8h.01M14.500 8h.01',
    grip: 'M9 6h.01M15 6h.01M9 12h.01M15 12h.01M9 18h.01M15 18h.01',
    list: 'M4 5h4v4H4zM4 15h4v4H4zM12 7h8M12 17h8',
    text: 'M5 6h14M5 10h14M5 14h14M5 18h8',
    back: 'M19 12H5M11 6l-6 6 6 6',
    close: 'M6 6l12 12M18 6 6 18',
    plus: 'M12 5v14M5 12h14',
    search: 'M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14ZM16 16l5 5',
    check: 'M5 12.5 10 17 19 7',
    synced: 'M7 18a4 4 0 0 1-.6-7.95A6 6 0 0 1 18 9.5 4.3 4.3 0 0 1 17.5 18ZM9.5 13l2 2 3.5-3.8',
    offline: 'M7 18a4 4 0 0 1-.6-7.95A6 6 0 0 1 18 9.5 4.3 4.3 0 0 1 17.5 18ZM4 4l16 17',
    syncing: 'M7 18a4 4 0 0 1-.6-7.95A6 6 0 0 1 18 9.5 4.3 4.3 0 0 1 17.5 18ZM12 15v-4.5M10 12.3l2-2 2 2',
  };
  export type IconName = keyof typeof paths;
</script>

<script lang="ts">
  let { name, filled = false, size = 22 }: { name: IconName; filled?: boolean; size?: number } = $props();
</script>

<svg
  width={size}
  height={size}
  viewBox="0 0 24 24"
  fill={filled ? 'currentColor' : 'none'}
  stroke="currentColor"
  stroke-width="1.7"
  stroke-linecap="round"
  stroke-linejoin="round"
  aria-hidden="true"><path d={paths[name]} /></svg
>
