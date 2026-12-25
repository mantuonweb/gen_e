import { Module } from '@nestjs/common';
import { RerankingController } from './reranking.controller';
@Module({ controllers: [RerankingController] })
export class AppModule {}
