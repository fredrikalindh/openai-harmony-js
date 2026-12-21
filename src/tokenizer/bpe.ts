import { HarmonyError } from "../errors.js";

const NO_RANK = -1;
/** A heap entry is rank * 2^32 + start, so the smallest entry is the lowest rank, leftmost. */
const START_RANGE = 2 ** 32;

/**
 * tiktoken's byte-pair merge: repeatedly join the adjacent pair of parts with the lowest
 * rank, the leftmost on a tie. `piece` has one char per byte, and `ranks` maps byte strings
 * to token ids. As in tiktoken, the caller first checks whether the whole piece is a token,
 * and calls this only when it is not.
 *
 * A port of tiktoken's `_byte_pair_merge_large`, which runs in O(n log n) where a rescan
 * after each merge would be O(n²) on a long run of one character. Parts form a linked list
 * by start offset, and a min-heap holds candidate merges. A merge invalidates its
 * neighbours' candidates by changing their `nextRank`, and a popped candidate whose rank no
 * longer matches is skipped.
 */
export function bytePairMerge(piece: string, ranks: ReadonlyMap<string, number>): number[] {
  const n = piece.length;
  // For the part starting at byte i: it ends at end[i], the part after it ends at nextEnd[i],
  // the part before it starts at prev[i], and merging it with the part after it has rank
  // nextRank[i], or NO_RANK when that pair is not a token.
  const { end, nextEnd, prev, nextRank } = n <= SCRATCH_LENGTH ? SCRATCH : newScratch(n);
  const heap = new MinHeap();

  const setNextEnd = (start: number, newNextEnd: number) => {
    nextEnd[start] = newNextEnd;
    nextRank[start] = NO_RANK;
    if (newNextEnd > n) return;
    const rank = ranks.get(piece.slice(start, newNextEnd));
    if (rank === undefined) return;
    nextRank[start] = rank;
    heap.push(rank * START_RANGE + start);
  };

  for (let i = 0; i < n; i += 1) {
    end[i] = i + 1;
    prev[i] = i - 1;
    setNextEnd(i, i + 2);
  }
  for (let entry = heap.pop(); entry !== undefined; entry = heap.pop()) {
    const left = entry % START_RANGE;
    const rank = (entry - left) / START_RANGE;
    const isStale = rank !== at(nextRank, left);
    if (isStale) continue;
    const right = at(end, left);
    const rightEnd = at(nextEnd, left);
    end[left] = rightEnd;
    setNextEnd(left, at(nextEnd, right));
    if (rightEnd < n) prev[rightEnd] = left;
    if (left > 0) setNextEnd(at(prev, left), rightEnd);
    nextRank[right] = NO_RANK;
  }

  const tokens: number[] = [];
  for (let i = 0; i < n; i = at(end, i)) {
    const rank = ranks.get(piece.slice(i, at(end, i)));
    if (rank === undefined) {
      throw new HarmonyError("INVALID_VOCABULARY", "A byte has no rank in the vocabulary");
    }
    tokens.push(rank);
  }
  return tokens;
}

/**
 * Working arrays reused by merges of pieces up to this length, because allocating them per
 * piece was a large share of encoding time. Longer pieces are rare and get their own. Each call
 * writes every index below its length before reading.
 */
const SCRATCH_LENGTH = 256;
const SCRATCH = newScratch(SCRATCH_LENGTH);

function newScratch(length: number) {
  return {
    end: new Int32Array(length),
    nextEnd: new Int32Array(length),
    prev: new Int32Array(length),
    nextRank: new Int32Array(length),
  };
}

/** Reads an index that the merge keeps in range. */
function at(array: ArrayLike<number>, i: number): number {
  const value = array[i];
  if (value === undefined) throw new RangeError(`Index ${i} is out of range`);
  return value;
}

/** A binary min-heap of numbers. */
class MinHeap {
  private readonly items: number[] = [];

  push(item: number): void {
    const { items } = this;
    let i = items.length;
    items.push(item);
    while (i > 0) {
      const parent = (i - 1) >> 1;
      const above = at(items, parent);
      if (above <= item) break;
      items[i] = above;
      i = parent;
    }
    items[i] = item;
  }

  pop(): number | undefined {
    const { items } = this;
    const top = items[0];
    const last = items.pop();
    if (last === undefined || items.length === 0) return top;
    let i = 0;
    for (;;) {
      let child = 2 * i + 1;
      if (child >= items.length) break;
      if (child + 1 < items.length && at(items, child + 1) < at(items, child)) child += 1;
      const below = at(items, child);
      if (last <= below) break;
      items[i] = below;
      i = child;
    }
    items[i] = last;
    return top;
  }
}
