import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import fastifyCookie from '@fastify/cookie';
import { Controller, Get, Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { parseConfig, type AppConfig } from '@pulse/config';
import { config as loadEnv } from 'dotenv';
import { AuthExceptionFilter } from './auth/auth-exception.filter.js';
import { Public } from './auth/auth.decorators.js';
import { AuthModule } from './auth/auth.module.js';
import { NotificationModule } from './notifications/notification.module.js';
import { ProviderModule } from './providers/provider.module.js';
import { isTrustedProxy, validateCidrs } from './auth/ip-policy.service.js';

@Controller('health')
class HealthController {
  @Public()
  @Get('live')
  public live() {
    return { status: 'ok' as const, service: 'api' as const };
  }
}

export interface BootstrapOptions {
  readonly config?: AppConfig;
}

function createAppModule(config: AppConfig) {
  @Module({
    imports: [AuthModule.register(config), NotificationModule, ProviderModule],
    controllers: [HealthController],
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
  });
  const app = await NestFactory.create<NestFastifyApplication>(createAppModule(config), adapter);
  await app.register(fastifyCookie);
  app.setGlobalPrefix('api/v1');
  app.enableCors({ origin: config.ALLOWED_ADMIN_ORIGINS, credentials: true });
  app.useGlobalFilters(new AuthExceptionFilter());
  app
    .getHttpAdapter()
    .getInstance()
    .addHook('onSend', (request, reply, payload, done) => {
      void reply.header('x-request-id', request.id);
      done(null, payload);
    });
  return app;
}

const sourceDirectory = dirname(fileURLToPath(import.meta.url));
loadEnv({ path: resolve(sourceDirectory, '../../../.env'), quiet: true });

if (process.env.NODE_ENV !== 'test') {
  void bootstrap().then((app) => app.listen({ host: '0.0.0.0', port: 3001 }));
}
