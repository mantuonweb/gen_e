import { APP_GUARD } from '@nestjs/core';
import { Module } from '@nestjs/common';
import { AuthGuard } from './auth.guard';
import { GatewayController } from './gateway.controller';
import { RateLimitGuard } from './rate-limit.guard';

@Module({
  controllers: [GatewayController],
  providers: [
    { provide: APP_GUARD, useClass: RateLimitGuard },
    { provide: APP_GUARD, useClass: AuthGuard },
  ],
})
export class AppModule {}
