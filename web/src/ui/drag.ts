import type { Attachment } from 'svelte/attachments';

const edge = 70; // px from the edge of the note where it starts to scroll

/**
 * Lets rows be dragged by their [data-grip] with a finger, pen or mouse. The
 * rows only shift visually; dropping reports the row and the one before it.
 */
export function dragRows(onmove: (id: string, afterId: string | null) => void): Attachment<HTMLElement> {
  return (list) => {
    let stop: (() => void) | undefined;

    function start(event: PointerEvent) {
      const grip = (event.target as Element).closest<HTMLElement>('[data-grip]');
      const row = grip?.closest<HTMLElement>('[data-id]');
      if (!grip || !row || stop || event.button !== 0) return;
      event.preventDefault(); // keeps the phone's keyboard as it is

      const rows = [...list.querySelectorAll<HTMLElement>('[data-id]')];
      const from = rows.indexOf(row);
      const boxes = rows.map((r) => ({ top: r.offsetTop, height: r.offsetHeight }));
      const scroller = list.closest('dialog')!;
      const startY = event.clientY;
      const startScroll = scroller.scrollTop;
      let y = startY;
      let to = from;
      let frame = 0;

      function place() {
        const last = boxes[boxes.length - 1];
        const wanted = y - startY + scroller.scrollTop - startScroll;
        // The row stays inside the list.
        const shift = Math.max(
          boxes[0].top - boxes[from].top,
          Math.min(wanted, last.top + last.height - boxes[from].top - boxes[from].height),
        );
        const top = boxes[from].top + shift;
        const bottom = top + boxes[from].height;
        // A neighbour makes room once the row covers half of it.
        const middle = (b: { top: number; height: number }) => b.top + b.height / 2;
        to = from;
        while (to > 0 && top <= middle(boxes[to - 1])) to--;
        while (to < rows.length - 1 && bottom >= middle(boxes[to + 1])) to++;
        rows.forEach((r, i) => {
          const gap = i > from && i <= to ? -1 : i < from && i >= to ? 1 : 0;
          r.style.transform = `translateY(${i === from ? shift : gap * boxes[from].height}px)`;
        });
      }

      function scroll() {
        const { top, bottom } = scroller.getBoundingClientRect();
        const past = y < top + edge ? y - top - edge : y > bottom - edge ? y - bottom + edge : 0;
        if (past) {
          scroller.scrollTop += Math.max(-14, Math.min(14, past / 5));
          place();
        }
        frame = requestAnimationFrame(scroll);
      }

      function move(e: PointerEvent) {
        if (e.pointerId !== event.pointerId) return;
        y = e.clientY;
        place();
      }

      function end(e: PointerEvent) {
        if (e.pointerId !== event.pointerId) return;
        stop?.();
        if (e.type !== 'pointerup' || to === from) return;
        const others = rows.filter((r) => r !== row);
        onmove(row!.dataset.id!, others[to - 1]?.dataset.id ?? null);
      }

      const events = ['pointerup', 'pointercancel', 'lostpointercapture'] as const;
      stop = () => {
        stop = undefined;
        cancelAnimationFrame(frame);
        grip.removeEventListener('pointermove', move);
        for (const name of events) grip.removeEventListener(name, end);
        delete row.dataset.dragged;
        for (const r of rows) r.style.transform = r.style.transition = '';
      };

      grip.setPointerCapture(event.pointerId);
      grip.addEventListener('pointermove', move);
      for (const name of events) grip.addEventListener(name, end);
      row.dataset.dragged = '';
      for (const r of rows) if (r !== row) r.style.transition = 'transform 120ms';
      frame = requestAnimationFrame(scroll);
    }

    list.addEventListener('pointerdown', start);
    return () => {
      stop?.();
      list.removeEventListener('pointerdown', start);
    };
  };
}
