import '../../../libs/common/src/instrumentation';
import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module';
import { registerWithConsul } from '../../../libs/common/src/consul';
import { OtelNestLogger } from '../../../libs/common/src/logging';

async function bootstrap() {
  const app = await NestFactory.create(AppModule, { logger: new OtelNestLogger() });
  const port = Number(process.env.PORT ?? 3003);
  await app.listen(port, '0.0.0.0');
  await registerWithConsul('grounding', port).catch((error: unknown) => Logger.error('Consul registration failed', error instanceof Error ? error.stack : String(error), 'Bootstrap'));
}
bootstrap();
