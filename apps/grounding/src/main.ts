import '../../../libs/common/src/instrumentation';
import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module';
import { registerWithConsul } from '../../../libs/common/src/consul';

async function bootstrap() {
  const app = await NestFactory.create(AppModule);
  const port = Number(process.env.PORT ?? 3003);
  await app.listen(port, '0.0.0.0');
  await registerWithConsul('grounding', port).catch((error: unknown) => console.error('Consul registration failed', error));
}
bootstrap();
