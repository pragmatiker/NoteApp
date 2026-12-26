import { expect, test } from 'vitest';
import { byPosition, newItem, positionsFor, type Item } from '../src/lib/model';

function move(items: Item[], from: number, to: number) {
  const others = items.toSpliced(from, 1);
  const moves = new Map(positionsFor(items[from], others, to).map(([i, pos]) => [i.id, pos]));
  const result = items.map((i) => ({ ...i, pos: moves.get(i.id) ?? i.pos })).sort(byPosition);
  return { result, writes: moves.size };
}

const list = (positions: number[]) => positions.map((pos, i) => newItem('n', { text: 'abcdef'[i], pos })).sort(byPosition);
const text = (items: Item[]) => items.map((i) => i.text).join('');

test('moving changes one item', () => {
  const items = list([1, 2, 3, 4]);
  for (const [from, to, want] of [[3, 0, 'dabc'], [0, 3, 'bcda'], [0, 1, 'bacd'], [3, 1, 'adbc']] as const) {
    const { result, writes } = move(items, from, to);
    expect([text(result), writes]).toEqual([want, 1]);
  }
});

test('items that share a position can still be sorted', () => {
  const items = list([1, 1, 1, 2]);
  const want = items.toSpliced(3, 1).toSpliced(1, 0, items[3]);
  expect(text(move(items, 3, 1).result)).toBe(text(want));
});

test('the same gap can be used again and again', () => {
  let items = list([1, 2, 3, 4]);
  for (let i = 0; i < 200; i++) {
    const last = items[3].id;
    items = move(items, 3, 1).result;
    expect(items[1].id).toBe(last);
  }
});
