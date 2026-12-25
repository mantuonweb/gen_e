import { Body, Controller, Post } from '@nestjs/common';
import { withSpan } from '../../../libs/common/src/tracing';

@Controller()
export class GroundingController {
  @Post('ground')
  ground(@Body() body: { candidates?: Array<{ metadata?: Record<string, unknown> }>; metadata?: Record<string, unknown> }) {
    return withSpan('search.ground', {
      'search.candidate_count': body.candidates?.length ?? 0,
      'search.metadata_filter_key_count': Object.keys(body.metadata ?? {}).length,
    }, (span) => {
      const candidates = body.candidates ?? [];
      const expected = body.metadata ?? {};
      const grounded = candidates.filter((candidate) => Object.entries(expected).every(([key, value]) => candidate.metadata?.[key] === value));
      span.setAttribute('search.grounded_count', grounded.length);
      return grounded;
    });
  }
}
