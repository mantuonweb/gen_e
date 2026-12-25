import { Body, Controller, Logger, Post } from '@nestjs/common';
import { withSpan } from '../../../libs/common/src/tracing';

type Candidate = { id: string; content: string; score: number | string; [key: string]: unknown };
type RankedCandidate = Candidate & {
  score: number;
  rrf: { vectorRank: number; lexicalRank: number; vectorContribution: number; lexicalContribution: number; score: number };
};

const RRF_K = 60;
const TOP_K = 10;

@Controller()
export class RerankingController {
  private readonly logger = new Logger(RerankingController.name);

  @Post('rerank')
  rerank(@Body() body: { query?: string; candidates?: Candidate[]; relevantIds?: string[] }) {
    return withSpan('search.rerank', {
      'search.query.length': body.query?.length ?? 0,
      'search.candidate_count': body.candidates?.length ?? 0,
      'search.relevant_id_count': body.relevantIds?.length ?? 0,
      'search.rrf.k': RRF_K,
      'search.rrf.top_k': TOP_K,
    }, (span) => {
      const candidates = body.candidates ?? [];
      const queryTerms = new Set((body.query ?? '').toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []);

      // Search delivers candidates in vector-rank order. Derive a separate lexical ranking.
      const lexicalRanked = candidates.map((candidate, index) => {
        const words = (candidate.content ?? '').toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
        const overlap = words.length ? words.filter((word) => queryTerms.has(word)).length / words.length : 0;
        return { candidate, index, overlap };
      }).sort((a, b) => b.overlap - a.overlap || a.index - b.index);
      const lexicalRanks = new Map(lexicalRanked.map((item, index) => [item.candidate.id, index + 1]));

      const results: RankedCandidate[] = candidates.map((candidate, index) => {
        const vectorRank = index + 1;
        const lexicalRank = lexicalRanks.get(candidate.id) ?? candidates.length + 1;
        const vectorContribution = 1 / (RRF_K + vectorRank);
        const lexicalContribution = 1 / (RRF_K + lexicalRank);
        const score = vectorContribution + lexicalContribution;
        return {
          ...candidate,
          score,
          rrf: { vectorRank, lexicalRank, vectorContribution, lexicalContribution, score },
        };
      }).sort((a, b) => b.score - a.score).slice(0, TOP_K);

      const metrics = body.relevantIds?.length ? this.evaluate(results, new Set(body.relevantIds.map(String))) : null;
      span.setAttribute('search.result_count', results.length);
      span.setAttribute('search.rrf.top_results', JSON.stringify(results.map(({ id, rrf }, index) => ({
        rank: index + 1,
        id,
        ...rrf,
      }))));
      if (metrics) {
        span.setAttribute('search.evaluation.p_at_5', metrics.pAt5);
        span.setAttribute('search.evaluation.p_at_10', metrics.pAt10);
        span.setAttribute('search.evaluation.r_at_5', metrics.rAt5);
        span.setAttribute('search.evaluation.r_at_10', metrics.rAt10);
        span.setAttribute('search.evaluation.mrr', metrics.mrr);
        span.setAttribute('search.evaluation.relevant_count', metrics.relevantCount);
        span.setAttribute('search.evaluation.evaluated_count', metrics.evaluatedCount);
      }
      this.logger.log(JSON.stringify({
        event: 'search.rrf',
        rrfK: RRF_K,
        candidateCount: candidates.length,
        top: results.map(({ id, rrf }) => ({ id, ...rrf })),
        evaluation: metrics,
      }));

      return { results, evaluation: metrics };
    });
  }

  private evaluate(results: RankedCandidate[], relevantIds: Set<string>) {
    const at5 = results.slice(0, 5);
    const at10 = results.slice(0, 10);
    const relevantAt5 = at5.filter((item) => relevantIds.has(String(item.id))).length;
    const relevantAt10 = at10.filter((item) => relevantIds.has(String(item.id))).length;
    const firstRelevantRank = results.findIndex((item) => relevantIds.has(String(item.id))) + 1;
    return {
      pAt5: relevantAt5 / 5,
      pAt10: relevantAt10 / 10,
      rAt5: relevantAt5 / relevantIds.size,
      rAt10: relevantAt10 / relevantIds.size,
      mrr: firstRelevantRank === 0 ? 0 : 1 / firstRelevantRank,
      relevantCount: relevantIds.size,
      evaluatedCount: results.length,
    };
  }
}
