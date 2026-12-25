import { CanActivate, ExecutionContext, HttpException, HttpStatus, Injectable, ServiceUnavailableException } from '@nestjs/common';
import type { Request, Response } from 'express';
import Redis from 'ioredis';
import { RateLimiterRedis } from 'rate-limiter-flexible';

const redis = new Redis(process.env.REDIS_URL ?? 'redis://localhost:6379', {
  lazyConnect: true,
  maxRetriesPerRequest: 1,
  enableOfflineQueue: false,
});
const limiter = new RateLimiterRedis({
  storeClient: redis,
  keyPrefix: 'gateway:rate-limit',
  points: Number(process.env.RATE_LIMIT_POINTS ?? 60),
  duration: Number(process.env.RATE_LIMIT_DURATION_SECONDS ?? 60),
  blockDuration: Number(process.env.RATE_LIMIT_BLOCK_SECONDS ?? 60),
});

@Injectable()
export class RateLimitGuard implements CanActivate {
  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<Request>();
    if (request.path === '/health') return true;
    const response = context.switchToHttp().getResponse<Response>();
    const key = request.ip || request.socket.remoteAddress || 'unknown-client';
    try {
      await limiter.consume(key);
      return true;
    } catch (error) {
      if (typeof error === 'object' && error !== null && 'msBeforeNext' in error) {
        const retryAfter = Math.max(1, Math.ceil(Number((error as { msBeforeNext: number }).msBeforeNext) / 1000));
        response.setHeader('Retry-After', String(retryAfter));
        throw new HttpException({ statusCode: HttpStatus.TOO_MANY_REQUESTS, message: 'Rate limit exceeded', retryAfterSeconds: retryAfter }, HttpStatus.TOO_MANY_REQUESTS);
      }
      throw new ServiceUnavailableException('Rate limiter storage is unavailable');
    }
  }
}
