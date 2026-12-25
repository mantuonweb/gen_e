import { metrics } from '@opentelemetry/api';

const meter = metrics.getMeter('semantic-search-platform');

const searchRequests = meter.createCounter('semantic_search_requests', {
  description: 'Completed semantic search requests',
});
const searchResults = meter.createHistogram('semantic_search_result_count', {
  description: 'Number of results returned by semantic search',
  unit: '{result}',
});
const precisionAt5 = meter.createHistogram('semantic_search_p_at_5', {
  description: 'Search precision at rank 5 for evaluated requests',
  unit: '1',
  advice: { explicitBucketBoundaries: [0, 0.05, 0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9, 1, 1.1] },
});
const recallAt5 = meter.createHistogram('semantic_search_r_at_5', {
  description: 'Search recall at rank 5 for evaluated requests',
  unit: '1',
  advice: { explicitBucketBoundaries: [0, 0.05, 0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9, 1, 1.1] },
});
const meanReciprocalRank = meter.createHistogram('semantic_search_mrr', {
  description: 'Mean reciprocal rank for evaluated requests',
  unit: '1',
  advice: { explicitBucketBoundaries: [0, 0.05, 0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9, 1, 1.1] },
});
const reciprocalRankFusionScores = meter.createHistogram('semantic_search_rrf_score', {
  description: 'RRF scores for returned search results',
  unit: '1',
  advice: { explicitBucketBoundaries: [0, 0.01, 0.02, 0.03, 0.04, 0.05, 0.06, 0.08, 0.1, 0.15, 0.2, 0.3, 0.5, 1] },
});
const documentsIndexed = meter.createCounter('semantic_documents_indexed', {
  description: 'Documents successfully indexed or updated',
});
const documentChunks = meter.createHistogram('semantic_document_chunk_count', {
  description: 'Chunks written when indexing a document',
  unit: '{chunk}',
});

export function recordSearchMetrics(
  response: {
    results?: Array<{ rrf?: { score?: number } }>;
    evaluation?: { pAt5: number; rAt5: number; mrr: number } | null;
  },
  cached: boolean,
): void {
  const results = response.results ?? [];
  searchRequests.add(1, { cached });
  searchResults.record(results.length, { cached });
  for (const result of results) {
    if (typeof result.rrf?.score === 'number') reciprocalRankFusionScores.record(result.rrf.score, { cached });
  }
  if (response.evaluation) {
    precisionAt5.record(response.evaluation.pAt5);
    recallAt5.record(response.evaluation.rAt5);
    meanReciprocalRank.record(response.evaluation.mrr);
  }
}

export function recordDocumentIndexing(operation: 'create' | 'update', chunkCount: number): void {
  documentsIndexed.add(1, { operation });
  documentChunks.record(chunkCount, { operation });
}
