import { Catch, type ArgumentsHost, type ExceptionFilter } from '@nestjs/common';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { AuthError } from './auth.types.js';

interface ApiErrorLike extends Error {
  readonly code: string;
  readonly statusCode: number;
  readonly details?: unknown;
}

function isApiError(error: unknown): error is ApiErrorLike {
  return error instanceof Error && 'code' in error && 'statusCode' in error;
}

@Catch()
export class AuthExceptionFilter implements ExceptionFilter {
  public catch(error: unknown, host: ArgumentsHost): void {
    const http = host.switchToHttp();
    const request = http.getRequest<FastifyRequest>();
    const reply = http.getResponse<FastifyReply>();
    const authError = isApiError(error)
      ? error
      : new AuthError('AUTH_TOKEN_INVALID', 500, 'Internal server error.');
    void reply.status(authError.statusCode).send({
      error: {
        code: authError.code,
        message: authError.message,
        requestId: request.id,
        ...('details' in authError && authError.details ? { details: authError.details } : {}),
      },
    });
  }
}
