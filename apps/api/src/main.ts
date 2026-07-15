import 'reflect-metadata';
import { Controller, Get, Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';

@Controller('health')
class HealthController {
  @Get('live') public live() {
    return { status: 'ok' as const, service: 'api' as const };
  }
}
@Module({ controllers: [HealthController] })
// Nest modules are declarative metadata containers by design.
// eslint-disable-next-line @typescript-eslint/no-extraneous-class
class AppModule {}

export async function bootstrap(): Promise<NestFastifyApplication> {
  const app = await NestFactory.create<NestFastifyApplication>(AppModule, new FastifyAdapter());
  app.setGlobalPrefix('api/v1');
  return app;
}
if (process.env.NODE_ENV !== 'test') {
  void bootstrap().then((app) => app.listen({ host: '0.0.0.0', port: 3001 }));
}
