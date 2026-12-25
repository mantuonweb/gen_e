import '../../../libs/common/src/instrumentation';
import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module';
import { registerWithConsul } from '../../../libs/common/src/consul';

async function bootstrap() {
  const app = await NestFactory.create(AppModule);
  app.enableCors();
  const port = Number(process.env.PORT ?? 3000);
  await app.listen(port, '0.0.0.0');
  await registerWithConsul('api-gateway', port).catch((error: unknown) => console.error('Consul registration failed', error));
}
bootstrap();
