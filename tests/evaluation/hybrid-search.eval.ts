import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { reciprocalRankFusion } from '../../libs/modules/retrieval/reciprocal-rank-fusion';

interface EvalCase {
  id: string;
  query: string;
  relevantIds: string[];
  semanticRanking: string[];
  keywordRanking: string[];
}

interface EvalDataset {
  name: string;
  rrfK: number;
  topK: number;
  cases: EvalCase[];
}

function recallAtK(ranking: string[], relevantIds: string[], k: number): number {
  if (relevantIds.length === 0) return ranking.slice(0, k).length === 0 ? 1 : 0;
  const hit = ranking.slice(0, k).some((id) => relevantIds.includes(id));
  return hit ? 1 : 0;
}

function mrr(ranking: string[], relevantIds: string[]): number {
  if (relevantIds.length === 0) return ranking.length === 0 ? 1 : 0;
  const index = ranking.findIndex((id) => relevantIds.includes(id));
  return index === -1 ? 0 : 1 / (index + 1);
}

function hybridRanking(semantic: string[], keyword: string[], rrfK: number, topK: number): string[] {
  const fused = reciprocalRankFusion(
    [
      semantic.map((id) => ({ id, item: id })),
      keyword.map((id) => ({ id, item: id })),
    ],
    { k: rrfK, limit: topK },
  );
  return fused.map((entry) => entry.id);
}

const datasetPath = join(dirname(fileURLToPath(import.meta.url)), 'hybrid-search.dataset.json');
const dataset = JSON.parse(readFileSync(datasetPath, 'utf8')) as EvalDataset;

describe('hybrid search evaluation', () => {
  it('improves mean Recall@K and MRR versus semantic-only on the representative dataset', () => {
    let semanticRecall = 0;
    let hybridRecall = 0;
    let semanticMrr = 0;
    let hybridMrr = 0;

    for (const testCase of dataset.cases) {
      const semanticTop = testCase.semanticRanking.slice(0, dataset.topK);
      const hybridTop = hybridRanking(
        testCase.semanticRanking,
        testCase.keywordRanking,
        dataset.rrfK,
        dataset.topK,
      );

      semanticRecall += recallAtK(semanticTop, testCase.relevantIds, dataset.topK);
      hybridRecall += recallAtK(hybridTop, testCase.relevantIds, dataset.topK);
      semanticMrr += mrr(semanticTop, testCase.relevantIds);
      hybridMrr += mrr(hybridTop, testCase.relevantIds);
    }

    const count = dataset.cases.length;
    const semanticRecallMean = semanticRecall / count;
    const hybridRecallMean = hybridRecall / count;
    const semanticMrrMean = semanticMrr / count;
    const hybridMrrMean = hybridMrr / count;

    assert.ok(
      hybridRecallMean >= semanticRecallMean,
      `expected hybrid Recall@${dataset.topK} (${hybridRecallMean}) >= semantic (${semanticRecallMean})`,
    );
    assert.ok(
      hybridMrrMean > semanticMrrMean,
      `expected hybrid MRR (${hybridMrrMean}) > semantic MRR (${semanticMrrMean})`,
    );
  });
});
