import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { reciprocalRankFusion } from './reciprocal-rank-fusion';

describe('reciprocalRankFusion', () => {
  it('boosts items that rank highly in multiple lists', () => {
    const fused = reciprocalRankFusion(
      [
        [
          { id: 'a', item: 'A' },
          { id: 'b', item: 'B' },
          { id: 'c', item: 'C' },
        ],
        [
          { id: 'b', item: 'B' },
          { id: 'a', item: 'A' },
          { id: 'd', item: 'D' },
        ],
      ],
      { k: 60, limit: 3 },
    );

    assert.deepEqual(
      fused.map((entry) => entry.id),
      ['a', 'b', 'c'],
    );
    assert.ok((fused[0]?.score ?? 0) >= (fused[1]?.score ?? 0));
    assert.equal(fused[0]?.ranks.length, 2);
  });

  it('preserves unique items from a single list', () => {
    const fused = reciprocalRankFusion([[{ id: 'only', item: { title: 'Only' } }]], { k: 60 });
    assert.equal(fused.length, 1);
    assert.equal(fused[0]?.id, 'only');
  });
});
