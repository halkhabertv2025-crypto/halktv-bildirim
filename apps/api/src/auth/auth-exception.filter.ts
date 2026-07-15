import { Catch, type ArgumentsHost, type ExceptionFilter } from '@nestjs/common';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { AuthError } from './auth.types.js';

@Catch()
export class AuthExceptionFilter implements ExceptionFilter {
  public catch(error: unknown, host: ArgumentsHost): void {
    const http = host.switchToHttp();
    const request = http.getRequest<FastifyRequest>();
    const reply = http.getResponse<FastifyReply>();
    const authError =
      error instanceof AuthError
        ? error
        : new AuthError('AUTH_TOKEN_INVALID', 500, 'Internal authentication error.');
    void reply.status(authError.statusCode).send({
      error: {
        code: authError.code,
        message: authError.message,
        requestId: request.id,
      },
    });
  }
}
