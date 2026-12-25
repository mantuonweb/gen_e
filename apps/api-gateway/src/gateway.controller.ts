import CircuitBreaker = require('opossum');
import { Body, Controller, Get, Logger, Param, Post, Put, Query, ServiceUnavailableException } from '@nestjs/common';
import { discoverService } from '../../../libs/common/src/consul';
import { withSpan } from '../../../libs/common/src/tracing';

@Controller()
export class GatewayController {
  private readonly logger = new Logger(GatewayController.name);
  private readonly downstreamBreaker = new CircuitBreaker(async (url: string, init?: RequestInit) => {
    const response = await fetch(url, { ...init, signal: AbortSignal.timeout(15_000) });
    const data = await response.json();
    if (!response.ok) throw new Error(`Downstream returned HTTP ${response.status}`);
    return data;
  }, { timeout: 16_000, errorThresholdPercentage: 50, resetTimeout: 10_000, volumeThreshold: 3 });

  constructor() {
    this.downstreamBreaker.on('open', () => this.logger.warn('Opossum circuit opened for gateway downstream calls'));
    this.downstreamBreaker.on('halfOpen', () => this.logger.log('Opossum circuit half-open; probing downstream'));
    this.downstreamBreaker.on('close', () => this.logger.log('Opossum circuit closed'));
  }

  @Get('health') health() { return { status: 'ok', service: 'api-gateway' }; }

  @Get('documents')
  async listDocuments() {
    return this.forward('ingest', process.env.INGEST_URL ?? 'http://ingest:3001', '/documents');
  }

  @Get('documents/:id')
  async getDocument(@Param('id') id: string) {
    return this.forward('ingest', process.env.INGEST_URL ?? 'http://ingest:3001', `/documents/${encodeURIComponent(id)}`);
  }

  @Post('documents')
  async ingest(@Body() body: { content: string; metadata?: Record<string, unknown> }) {
    return this.forward('ingest', process.env.INGEST_URL ?? 'http://ingest:3001', '/documents', {
      method: 'POST', body: JSON.stringify(body), headers: { 'content-type': 'application/json' },
    });
  }

  @Put('documents/:id')
  async updateDocument(@Param('id') id: string, @Body() body: { content: string; metadata?: Record<string, unknown> }) {
    return this.forward('ingest', process.env.INGEST_URL ?? 'http://ingest:3001', `/documents/${encodeURIComponent(id)}`, {
      method: 'PUT', body: JSON.stringify(body), headers: { 'content-type': 'application/json' },
    });
  }

  @Get('search')
  async search(@Query('q') q: string, @Query('metadata') metadata?: string, @Query('relevantIds') relevantIds?: string) {
    if (!q?.trim()) return { results: [], error: 'q is required' };
    const params = new URLSearchParams({ q });
    if (metadata) params.set('metadata', metadata);
    if (relevantIds) params.set('relevantIds', relevantIds);
    return this.forward('search', process.env.SEARCH_URL ?? 'http://search:3002', `/search?${params}`);
  }

  private async forward(service: string, fallback: string, path: string, init?: RequestInit) {
    return withSpan('gateway.forward', {
      'downstream.service': service,
      'http.request.method': init?.method ?? 'GET',
      'http.route': path.split('?')[0],
    }, async () => {
      try {
        const base = await discoverService(service, fallback);
        return await this.downstreamBreaker.fire(`${base}${path}`, init);
      } catch {
        throw new ServiceUnavailableException(`Downstream service '${service}' is unavailable`);
      }
    });
  }
}
