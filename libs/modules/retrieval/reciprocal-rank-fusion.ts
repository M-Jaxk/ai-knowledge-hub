export interface RankedItem<T> {
  id: string;
  item: T;
}

export interface FusedRankedItem<T> {
  id: string;
  item: T;
  score: number;
  ranks: number[];
}

/**
 * Reciprocal Rank Fusion merges multiple ranked lists.
 * score(d) = sum 1 / (k + rank) across lists where the document appears.
 */
export function reciprocalRankFusion<T>(
  lists: Array<Array<RankedItem<T>>>,
  options?: { k?: number; limit?: number },
): Array<FusedRankedItem<T>> {
  const k = options?.k ?? 60;
  const scores = new Map<string, FusedRankedItem<T>>();

  for (const list of lists) {
    list.forEach((entry, index) => {
      const rank = index + 1;
      const contribution = 1 / (k + rank);
      const existing = scores.get(entry.id);
      if (existing) {
        existing.score += contribution;
        existing.ranks.push(rank);
        return;
      }
      scores.set(entry.id, {
        id: entry.id,
        item: entry.item,
        score: contribution,
        ranks: [rank],
      });
    });
  }

  const fused = [...scores.values()].sort((left, right) => {
    if (right.score !== left.score) return right.score - left.score;
    return left.id.localeCompare(right.id);
  });

  return typeof options?.limit === 'number' ? fused.slice(0, options.limit) : fused;
}
