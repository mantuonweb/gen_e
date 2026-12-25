import { Controller, Get, Headers, Post, UnauthorizedException } from '@nestjs/common';
import { createRemoteJWKSet, jwtVerify } from 'jose';

const issuer = process.env.KEYCLOAK_ISSUER ?? 'http://localhost:8080/realms/semantic-search';
const jwksUri = process.env.KEYCLOAK_JWKS_URI ?? `${issuer}/protocol/openid-connect/certs`;
const jwks = createRemoteJWKSet(new URL(jwksUri));
const expectedClient = process.env.KEYCLOAK_CLIENT_ID ?? 'semantic-search-api';

@Controller()
export class AuthController {
  @Get('health') health() { return { status: 'ok', service: 'auth' }; }

  @Post('auth/verify')
  async verify(@Headers('authorization') authorization?: string) {
    const match = authorization?.match(/^Bearer\s+(.+)$/i);
    if (!match) throw new UnauthorizedException('Bearer access token is required');
    try {
      const { payload } = await jwtVerify(match[1], jwks, { issuer, algorithms: ['RS256'] });
      if (!payload.sub || payload.azp !== expectedClient) throw new UnauthorizedException('Token client is not authorized');
      const realmAccess = payload.realm_access;
      const roles =
        typeof realmAccess === 'object' && realmAccess !== null && 'roles' in realmAccess && Array.isArray(realmAccess.roles)
          ? realmAccess.roles.filter((role): role is string => typeof role === 'string')
          : [];
      return { sub: payload.sub, username: payload.preferred_username, email: payload.email, roles };
    } catch (error) {
      if (error instanceof UnauthorizedException) throw error;
      throw new UnauthorizedException('Access token is invalid or expired');
    }
  }
}
