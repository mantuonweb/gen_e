import CircuitBreaker = require('opossum');
import { Controller, Get, Logger, Query, ServiceUnavailableException } from '@nestjs/common';
import Redis from 'ioredis';
import { discoverService } from '../../../libs/common/src/consul';
import { recordSearchMetrics } from '../../../libs/common/src/metrics';
import { database, embed, vectorLiteral } from '../../../libs/common/src/search';
import { withSpan } from '../../../libs/common/src/tracing';

const redis = new Redis(process.env.REDIS_URL ?? 'redis://localhost:6379', { lazyConnect: true, maxRetriesPerRequest: 1 });
const BREAKER_OPTIONS = { timeout: 10_000, errorThresholdPercentage: 50, resetTimeout: 10_000, volumeThreshold: 3 };

type Evaluation = {
  pAt5: number;
  pAt10: number;
  rAt5: number;
  rAt10: number;
  mrr: number;
  relevantCount: number;
  evaluatedCount: number;
};
type RankedResponse = {
  results?: Array<{ id: string; score?: number; rrf?: { vectorRank: number; lexicalRank: number; vectorContribution: number; lexicalContribution: number; score: number } }>;
  evaluation?: Evaluation | null;
};

const MIN_SEARCH_SIMILARITY = Number(process.env.MIN_SEARCH_SIMILARITY ?? 0.2);
if (!Number.isFinite(MIN_SEARCH_SIMILARITY) || MIN_SEARCH_SIMILARITY < 0 || MIN_SEARCH_SIMILARITY > 1) {
  throw new Error('MIN_SEARCH_SIMILARITY must be a number between 0 and 1');
}

@Controller()
export class SearchController {
  private readonly logger = new Logger(SearchController.name);
  private readonly groundingBreaker = new CircuitBreaker((url: string, body: unknown) => this.sendJson(url, body), BREAKER_OPTIONS);
  private readonly rerankingBreaker = new CircuitBreaker((url: string, body: unknown) => this.sendJson(url, body), BREAKER_OPTIONS);

  constructor() {
    this.groundingBreaker.on('open', () => this.logger.warn('Opossum circuit opened for grounding'));
    this.rerankingBreaker.on('open', () => this.logger.warn('Opossum circuit opened for reranking'));
  }

  @Get('health') health() { return { status: 'ok', service: 'search' }; }

  @Get('search')
  async search(@Query('q') q: string, @Query('metadata') metadata?: string, @Query('relevantIds') relevantIdsParam?: string) {
    return withSpan('search.request', {
      'search.query.length': q?.length ?? 0,
      'search.relevant_id_count': relevantIdsParam?.split(',').filter(Boolean).length ?? 0,
    }, async (span) => {
      if (!q?.trim()) {
        span.setAttribute('search.result_count', 0);
        return { results: [] };
      }
      const relevantIds = relevantIdsParam?.split(',').map((id) => id.trim()).filter(Boolean);
      let filter: Record<string, unknown> = {};
      if (metadata) {
        try { filter = JSON.parse(metadata); } catch { return { error: 'metadata must be a JSON object' }; }
      }
      span.setAttribute('search.metadata_filter_key_count', Object.keys(filter).length);
      span.setAttribute('search.vector_similarity.minimum', MIN_SEARCH_SIMILARITY);
      const key = `semantic:v4:${Buffer.from(JSON.stringify([q.trim().toLowerCase(), filter, [...(relevantIds ?? [])].sort(), MIN_SEARCH_SIMILARITY])).toString('base64url')}`;
      try {
        const cached = await withSpan('search.cache.lookup', {}, () => redis.get(key));
        if (cached) {
          const response = { ...JSON.parse(cached), cached: true } as RankedResponse & { cached: boolean };
          this.setRankingAttributes(span, response, true);
          this.logSearchSummary(response, true, relevantIds?.length ?? 0);
          return response;
        }
        const vector = vectorLiteral(await embed(q));
        const found = await withSpan('search.vector_retrieval', {}, async (retrievalSpan) => {
          const result = await database().query(
            `WITH ranked_chunks AS (
          SELECT document_id AS id, id AS "chunkId", chunk_index AS "chunkIndex", content, metadata,
            1 - (embedding <=> $1::vector) AS score,
            row_number() OVER (PARTITION BY document_id ORDER BY embedding <=> $1::vector) AS document_rank
          FROM document_chunks
        )
        SELECT id, "chunkId", "chunkIndex", content, metadata, score
        FROM ranked_chunks
        WHERE document_rank = 1
        ORDER BY score DESC
        LIMIT 30`,
            [vector],
          );
          const candidates = result.rows.filter((candidate) => Number(candidate.score) >= MIN_SEARCH_SIMILARITY);
          retrievalSpan.setAttribute('search.raw_candidate_count', result.rowCount ?? result.rows.length);
          retrievalSpan.setAttribute('search.candidate_count', candidates.length);
          retrievalSpan.setAttribute('search.vector_similarity.minimum', MIN_SEARCH_SIMILARITY);
          retrievalSpan.setAttribute('search.vector_similarity.filtered_count', result.rows.length - candidates.length);
          if (result.rows.length) {
            retrievalSpan.setAttribute('search.vector_similarity.top_score', Number(result.rows[0].score));
          }
          return { ...result, rows: candidates };
        });
        const grounded = await this.postJson<Array<Record<string, unknown>>>(
          'grounding',
          process.env.GROUNDING_URL ?? 'http://grounding:3003',
          '/ground',
          { candidates: found.rows, metadata: filter },
          found.rows.length,
        );
        const ranked = await this.postJson<RankedResponse>(
          'reranking',
          process.env.RERANKING_URL ?? 'http://reranking:3004',
          '/rerank',
          { query: q, candidates: grounded, relevantIds },
          grounded.length,
        );
        this.setRankingAttributes(span, ranked, false);
        this.logSearchSummary(ranked, false, relevantIds?.length ?? 0);
        await withSpan('search.cache.store', { 'search.result_count': ranked.results?.length ?? 0 }, () => redis.set(key, JSON.stringify(ranked), 'EX', 300));
        return { ...ranked, cached: false };
      } catch (error) {
        throw new ServiceUnavailableException(error instanceof Error ? error.message : 'Search dependency unavailable');
      }
    });
  }

  private setRankingAttributes(span: import('@opentelemetry/api').Span, response: RankedResponse, cached: boolean): void {
    const results = response.results ?? [];
    recordSearchMetrics(response, cached);
    span.setAttribute('search.cached', cached);
    span.setAttribute('search.result_count', results.length);
    span.setAttribute('search.rrf.top_results', JSON.stringify(results.map(({ id, rrf }, index) => ({ rank: index + 1, id, ...rrf }))));
    if (response.evaluation) {
      span.setAttribute('search.evaluation.p_at_5', response.evaluation.pAt5);
      span.setAttribute('search.evaluation.p_at_10', response.evaluation.pAt10);
      span.setAttribute('search.evaluation.r_at_5', response.evaluation.rAt5);
      span.setAttribute('search.evaluation.r_at_10', response.evaluation.rAt10);
      span.setAttribute('search.evaluation.mrr', response.evaluation.mrr);
      span.setAttribute('search.evaluation.relevant_count', response.evaluation.relevantCount);
      span.setAttribute('search.evaluation.evaluated_count', response.evaluation.evaluatedCount);
    }
  }

  private logSearchSummary(response: RankedResponse, cached: boolean, relevantIdCount: number): void {
    this.logger.log(JSON.stringify({
      event: 'search.completed',
      cached,
      resultCount: response.results?.length ?? 0,
      relevantIdCount,
      evaluation: response.evaluation ?? null,
      top: (response.results ?? []).map(({ id, rrf }, index) => ({ rank: index + 1, id, ...rrf })),
    }));
  }

  private async postJson<T>(
    service: 'grounding' | 'reranking',
    fallback: string,
    path: string,
    body: unknown,
    candidateCount: number,
  ): Promise<T> {
    return withSpan(`search.${service}`, {
      'search.candidate_count': candidateCount,
    }, async () => {
      const base = await discoverService(service, fallback);
      const breaker = service === 'grounding' ? this.groundingBreaker : this.rerankingBreaker;
      return await breaker.fire(`${base}${path}`, body) as T;
    });
  }

  private async sendJson(url: string, body: unknown) {
    const response = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(9_000) });
    if (!response.ok) throw new Error(`Downstream service returned HTTP ${response.status}`);
    return response.json();
  }
}
