import { Body, Controller, Post } from '@nestjs/common';

@Controller()
export class GroundingController {
  @Post('ground')
  ground(@Body() body: { candidates?: Array<{ metadata?: Record<string, unknown> }>; metadata?: Record<string, unknown> }) {
    const candidates = body.candidates ?? [];
    const expected = body.metadata ?? {};
    return candidates.filter((candidate) => Object.entries(expected).every(([key, value]) => candidate.metadata?.[key] === value));
  }
}
