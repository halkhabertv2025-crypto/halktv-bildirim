import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import fastifyCookie from '@fastify/cookie';
import { Module, RequestMethod } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { parseConfig, type AppConfig } from '@pulse/config';
import { config as loadEnv } from 'dotenv';
import { AuthExceptionFilter } from './auth/auth-exception.filter.js';
import { AuthModule } from './auth/auth.module.js';
import { NotificationModule } from './notifications/notification.module.js';
import { ProviderModule } from './providers/provider.module.js';
import { isTrustedProxy, validateCidrs } from './auth/ip-policy.service.js';
import {
  HEALTH_PROBE,
  HealthController,
  InternalMetricsController,
  productionHealthProvider,
} from './health/health.controller.js';
import { HealthService, type HealthProbe } from './health/health.service.js';
import { recordApiRequest } from './health/runtime-metrics.js';
import {
  createOpenApiDocument,
  ProtectedOpenApiController,
  PublicOpenApiController,
} from './openapi/openapi.document.js';

export interface BootstrapOptions {
  readonly config?: AppConfig;
  readonly healthProbe?: HealthProbe;
}

function createAppModule(config: AppConfig, healthProbe?: HealthProbe) {
  @Module({
    imports: [AuthModule.register(config), NotificationModule, ProviderModule],
    controllers: [
      HealthController,
      InternalMetricsController,
      config.NODE_ENV === 'production' ? ProtectedOpenApiController : PublicOpenApiController,
    ],
    providers: [
      HealthService,
      healthProbe ? { provide: HEALTH_PROBE, useValue: healthProbe } : productionHealthProvider,
    ],
  })
  // Nest modules are declarative metadata containers by design.
  // eslint-disable-next-line @typescript-eslint/no-extraneous-class
  class AppModule {}
  return AppModule;
}

function requestId(request: IncomingMessage): string {
  const incoming = request.headers['x-request-id'];
  return typeof incoming === 'string' && /^[0-9a-f-]{36}$/iu.test(incoming)
    ? incoming
    : randomUUID();
}

export async function bootstrap(options: BootstrapOptions = {}): Promise<NestFastifyApplication> {
  const config = options.config ?? parseConfig(process.env);
  if (!validateCidrs(config.TRUSTED_PROXY_CIDRS)) {
    throw new Error('TRUSTED_PROXY_CIDRS contains an invalid CIDR.');
  }
  const adapter = new FastifyAdapter({
    genReqId: requestId,
    trustProxy: (address) => isTrustedProxy(address, config.TRUSTED_PROXY_CIDRS),
    logger:
      config.NODE_ENV === 'staging' || config.NODE_ENV === 'production'
        ? {
            level: process.env.LOG_LEVEL ?? 'info',
            base: { service: 'api', environment: config.NODE_ENV },
            redact: {
              paths: [
                'req.headers.authorization',
                'req.headers.cookie',
                'password',
                'refreshToken',
                'token',
                'endpoint',
                'p256dh',
                'auth',
                'ciphertext',
                'privateKey',
              ],
              censor: '[REDACTED]',
            },
          }
        : false,
  });
  const app = await NestFactory.create<NestFastifyApplication>(
    createAppModule(config, options.healthProbe),
    adapter,
  );
  app.enableShutdownHooks();
  await app.register(fastifyCookie);
  app.setGlobalPrefix('api/v1', {
    exclude: [{ path: 'api/openapi.json', method: RequestMethod.GET }],
  });
  app.enableCors({ origin: config.ALLOWED_ADMIN_ORIGINS, credentials: true });
  app.useGlobalFilters(new AuthExceptionFilter());
  app
    .getHttpAdapter()
    .getInstance()
    .addHook('onRequest', (request, _reply, done) => {
      (request as typeof request & { pulseStartedAt?: number }).pulseStartedAt = performance.now();
      done();
    })
    .addHook('onResponse', (request, reply, done) => {
      const started =
        (request as typeof request & { pulseStartedAt?: number }).pulseStartedAt ??
        performance.now();
      recordApiRequest(reply.statusCode, performance.now() - started);
      done();
    })
    .addHook('onSend', (request, reply, payload, done) => {
      void reply.header('x-request-id', request.id);
      done(null, payload);
    });
  createOpenApiDocument(app);
  return app;
}

const sourceDirectory = dirname(fileURLToPath(import.meta.url));
loadEnv({
  path: [
    resolve(process.cwd(), '../../.env'),
    resolve(process.cwd(), '.env'),
    resolve(sourceDirectory, '../../../.env'),
    resolve(sourceDirectory, '../../../../.env'),
  ],
  quiet: true,
});

if (process.env.NODE_ENV !== 'test' && process.env.PULSE_OPENAPI_GENERATION !== 'true') {
  void bootstrap().then((app) =>
    app.listen({ host: '0.0.0.0', port: Number(process.env.API_PORT ?? 3001) }),
  );
}
