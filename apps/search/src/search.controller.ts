import CircuitBreaker from 'opossum';
import { Controller, Get, Logger, Query, ServiceUnavailableException } from '@nestjs/common';
import Redis from 'ioredis';
import { discoverService } from '../../../libs/common/src/consul';
import { database, embed, vectorLiteral } from '../../../libs/common/src/search';

const redis = new Redis(process.env.REDIS_URL ?? 'redis://localhost:6379', { lazyConnect: true, maxRetriesPerRequest: 1 });
const BREAKER_OPTIONS = { timeout: 10_000, errorThresholdPercentage: 50, resetTimeout: 10_000, volumeThreshold: 3 };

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
    if (!q?.trim()) return { results: [] };
    const relevantIds = relevantIdsParam?.split(',').map((id) => id.trim()).filter(Boolean);
    let filter: Record<string, unknown> = {};
    if (metadata) {
      try { filter = JSON.parse(metadata); } catch { return { error: 'metadata must be a JSON object' }; }
    }
    const key = `semantic:v3:${Buffer.from(JSON.stringify([q.trim().toLowerCase(), filter, [...(relevantIds ?? [])].sort()])).toString('base64url')}`;
    try {
      const cached = await redis.get(key);
      if (cached) return { ...JSON.parse(cached), cached: true };
      const vector = vectorLiteral(await embed(q));
      const found = await database().query(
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
      const grounded = await this.postJson('grounding', process.env.GROUNDING_URL ?? 'http://grounding:3003', '/ground', { candidates: found.rows, metadata: filter });
      const ranked = await this.postJson('reranking', process.env.RERANKING_URL ?? 'http://reranking:3004', '/rerank', { query: q, candidates: grounded, relevantIds });
      await redis.set(key, JSON.stringify(ranked), 'EX', 300);
      return { ...ranked, cached: false };
    } catch (error) {
      throw new ServiceUnavailableException(error instanceof Error ? error.message : 'Search dependency unavailable');
    }
  }

  private async postJson(service: 'grounding' | 'reranking', fallback: string, path: string, body: unknown) {
    const base = await discoverService(service, fallback);
    const breaker = service === 'grounding' ? this.groundingBreaker : this.rerankingBreaker;
    return breaker.fire(`${base}${path}`, body);
  }

  private async sendJson(url: string, body: unknown) {
    const response = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(9_000) });
    if (!response.ok) throw new Error(`Downstream service returned HTTP ${response.status}`);
    return response.json();
  }
}
