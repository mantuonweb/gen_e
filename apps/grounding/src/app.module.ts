import { Module } from '@nestjs/common';
import { GroundingController } from './grounding.controller';
@Module({ controllers: [GroundingController] })
export class AppModule {}
