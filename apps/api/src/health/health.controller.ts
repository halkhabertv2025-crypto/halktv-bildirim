import { Controller, Get, Header, HttpCode, Inject } from '@nestjs/common';
import { Public } from '../auth/auth.decorators.js';
import { HealthService, type HealthProbe } from './health.service.js';
import { apiMetricsAsPrometheus } from './prometheus.js';

export const HEALTH_PROBE = Symbol('HEALTH_PROBE');

class ReadinessUnavailableError extends Error {
  public readonly code = 'SERVICE_NOT_READY';
  public readonly statusCode = 503;
  public constructor(public readonly details: unknown) {
    super('Service is not ready.');
  }
}

@Controller('health')
export class HealthController {
  public constructor(@Inject(HEALTH_PROBE) private readonly health: HealthProbe) {}

  @Public()
  @Get('live')
  public live() {
    return { status: 'ok' as const, service: 'api' as const };
  }

  @Public()
  @Get('ready')
  @HttpCode(200)
  public async ready() {
    const report = await this.health.ready();
    if (report.status !== 'ready') throw new ReadinessUnavailableError(report);
    return report;
  }
}

@Controller('internal')
export class InternalMetricsController {
  public constructor(@Inject(HEALTH_PROBE) private readonly health: HealthProbe) {}

  @Public()
  @Get('metrics')
  public metrics() {
    return this.health.metrics();
  }

  @Public()
  @Get('prometheus')
  @Header('content-type', 'text/plain; version=0.0.4; charset=utf-8')
  public async prometheus(): Promise<string> {
    return apiMetricsAsPrometheus(await this.health.metrics());
  }
}

export const productionHealthProvider = {
  provide: HEALTH_PROBE,
  useExisting: HealthService,
};
