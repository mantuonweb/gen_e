import CircuitBreaker = require('opossum');
import { CanActivate, ExecutionContext, Injectable, Logger, ServiceUnavailableException, UnauthorizedException } from '@nestjs/common';
import type { Request } from 'express';
import { discoverService } from '../../../libs/common/src/consul';

type VerifiedUser = { sub: string; username?: string; email?: string; roles?: string[] };
type VerifyResponse = { status: number; user?: VerifiedUser };
type AuthenticatedRequest = Request & { user?: VerifiedUser };

@Injectable()
export class AuthGuard implements CanActivate {
  private readonly logger = new Logger(AuthGuard.name);
  private readonly breaker = new CircuitBreaker(async (authorization: string): Promise<VerifyResponse> => {
    const base = await discoverService('auth', process.env.AUTH_URL ?? 'http://auth:3005');
    const response = await fetch(`${base}/auth/verify`, {
      method: 'POST',
      headers: { authorization },
      signal: AbortSignal.timeout(4_500),
    });
    return { status: response.status, user: response.ok ? await response.json() as VerifiedUser : undefined };
  }, { timeout: 5_000, errorThresholdPercentage: 50, resetTimeout: 10_000, volumeThreshold: 3 });

  constructor() {
    this.breaker.on('open', () => this.logger.error('Opossum circuit opened for auth service'));
    this.breaker.on('halfOpen', () => this.logger.warn('Opossum auth circuit half-open'));
    this.breaker.on('close', () => this.logger.log('Opossum auth circuit closed'));
  }

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<AuthenticatedRequest>();
    if (request.path === '/health') return true;
    const authorization = request.headers.authorization;
    if (!authorization?.startsWith('Bearer ')) throw new UnauthorizedException('Bearer access token is required');
    try {
      const result = await this.breaker.fire(authorization);
      if (result.status === 401) throw new UnauthorizedException('Access token is invalid or expired');
      if (result.status < 200 || result.status >= 300 || !result.user) throw new ServiceUnavailableException('Authentication service is unavailable');
      request.user = result.user;
      return true;
    } catch (error) {
      if (error instanceof UnauthorizedException || error instanceof ServiceUnavailableException) throw error;
      throw new ServiceUnavailableException('Authentication service is unavailable');
    }
  }
}
