import { LogBody, logs, SeverityNumber } from '@opentelemetry/api-logs';
import { ConsoleLogger } from '@nestjs/common';

type StructuredLog = Record<string, unknown>;

const logger = logs.getLogger('semantic-search-platform');

export class OtelNestLogger extends ConsoleLogger {
  log(message: unknown, ...optionalParams: unknown[]): void {
    super.log(message, ...optionalParams);
    this.emit(SeverityNumber.INFO, 'INFO', message, optionalParams);
  }

  error(message: unknown, ...optionalParams: unknown[]): void {
    super.error(message, ...optionalParams);
    this.emit(SeverityNumber.ERROR, 'ERROR', message, optionalParams);
  }

  warn(message: unknown, ...optionalParams: unknown[]): void {
    super.warn(message, ...optionalParams);
    this.emit(SeverityNumber.WARN, 'WARN', message, optionalParams);
  }

  debug(message: unknown, ...optionalParams: unknown[]): void {
    super.debug(message, ...optionalParams);
    this.emit(SeverityNumber.DEBUG, 'DEBUG', message, optionalParams);
  }

  verbose(message: unknown, ...optionalParams: unknown[]): void {
    super.verbose(message, ...optionalParams);
    this.emit(SeverityNumber.TRACE, 'TRACE', message, optionalParams);
  }

  fatal(message: unknown, ...optionalParams: unknown[]): void {
    super.fatal(message, ...optionalParams);
    this.emit(SeverityNumber.FATAL, 'FATAL', message, optionalParams);
  }

  private emit(severityNumber: SeverityNumber, severityText: string, message: unknown, optionalParams: unknown[]): void {
    const body = this.toBody(message);
    const attributes: Record<string, string | number | boolean> = {};
    const context = [...optionalParams].reverse().find((param: unknown): param is string => typeof param === 'string');
    if (context) attributes['logger.context'] = context;
    if (typeof body === 'object' && body !== null && !Array.isArray(body) && !(body instanceof Uint8Array)) {
      this.addStructuredAttributes(body, attributes);
    }
    logger.emit({ severityNumber, severityText, body, attributes });
  }

  private toBody(message: unknown): LogBody {
    if (message instanceof Error) return { error: message.message, name: message.name };
    if (typeof message === 'string') {
      try {
        return this.toAnyValue(JSON.parse(message));
      } catch {
        return message;
      }
    }
    return this.toAnyValue(message);
  }

  private toAnyValue(value: unknown): LogBody {
    if (value === null || typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') return value;
    if (Array.isArray(value)) return value.map((item) => this.toAnyValue(item));
    if (typeof value === 'object') {
      return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, this.toAnyValue(item)]));
    }
    return String(value);
  }

  private addStructuredAttributes(body: StructuredLog, attributes: Record<string, string | number | boolean>): void {
    if (typeof body.event === 'string') attributes['app.event'] = body.event;
    if (typeof body.rrfK === 'number') attributes['search.rrf.k'] = body.rrfK;
    if (typeof body.candidateCount === 'number') attributes['search.candidate_count'] = body.candidateCount;
    const evaluation = body.evaluation;
    if (typeof evaluation !== 'object' || evaluation === null || Array.isArray(evaluation)) return;
    const metrics = evaluation as StructuredLog;
    const names: Record<string, string> = {
      pAt5: 'search.evaluation.p_at_5',
      pAt10: 'search.evaluation.p_at_10',
      rAt5: 'search.evaluation.r_at_5',
      rAt10: 'search.evaluation.r_at_10',
      mrr: 'search.evaluation.mrr',
    };
    for (const [source, target] of Object.entries(names)) {
      const value = metrics[source];
      if (typeof value === 'number') attributes[target] = value;
    }
    if (Array.isArray(body.top)) attributes['search.rrf.top_results'] = JSON.stringify(body.top);
  }
}
