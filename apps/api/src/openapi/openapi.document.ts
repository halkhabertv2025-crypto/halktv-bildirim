import { Controller, Get } from '@nestjs/common';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import {
  ApiExcludeController,
  DocumentBuilder,
  SwaggerModule,
  type OpenAPIObject,
} from '@nestjs/swagger';
import { Public, RequireAnyPermission } from '../auth/auth.decorators.js';

const HTTP_OPERATIONS = [
  'get',
  'put',
  'post',
  'delete',
  'options',
  'head',
  'patch',
  'trace',
] as const;
type PathItemObject = OpenAPIObject['paths'][string];
type OperationObject = NonNullable<PathItemObject['get']>;

const PUBLIC_PATHS = [
  /^\/api\/v1\/health\//u,
  /^\/api\/v1\/auth\/(login|refresh)$/u,
  /^\/api\/v1\/devices\/register$/u,
  /^\/api\/v1\/devices\/[^/]+\/(heartbeat|unsubscribe)$/u,
  /^\/api\/v1\/sdk\//u,
];

const STANDARD_ERROR_RESPONSES = {
  '400': {
    description: 'Request validation failed.',
    content: {
      'application/json': {
        schema: { $ref: '#/components/schemas/ErrorResponse' },
      },
    },
  },
  '401': {
    description: 'Authentication is required or invalid.',
    content: {
      'application/json': {
        schema: { $ref: '#/components/schemas/ErrorResponse' },
      },
    },
  },
  '403': {
    description: 'The actor lacks permission, MFA, step-up proof, or an allowed origin/IP.',
    content: {
      'application/json': {
        schema: { $ref: '#/components/schemas/ErrorResponse' },
      },
    },
  },
  '409': {
    description: 'The request conflicts with current state, version, or idempotency history.',
    content: {
      'application/json': {
        schema: { $ref: '#/components/schemas/ErrorResponse' },
      },
    },
  },
  '422': {
    description: 'The request is valid JSON but violates a business rule.',
    content: {
      'application/json': {
        schema: { $ref: '#/components/schemas/ErrorResponse' },
      },
    },
  },
  '429': {
    description: 'The request was rate limited.',
    content: {
      'application/json': {
        schema: { $ref: '#/components/schemas/ErrorResponse' },
      },
    },
  },
  '500': {
    description: 'An internal error occurred. Secret-bearing details are never returned.',
    content: {
      'application/json': {
        schema: { $ref: '#/components/schemas/ErrorResponse' },
      },
    },
  },
} as const;

function isPublicPath(path: string): boolean {
  return PUBLIC_PATHS.some((pattern) => pattern.test(path));
}

function documentSchemas(): OpenAPIObject['components'] {
  return {
    securitySchemes: {
      bearer: {
        type: 'http',
        scheme: 'bearer',
        bearerFormat: 'JWT',
        description: 'Short-lived asymmetric access token.',
      },
      apiKey: {
        type: 'apiKey',
        in: 'header',
        name: 'X-API-Key',
        description:
          'Scoped server-to-server key. The plaintext key is never returned after creation.',
      },
    },
    schemas: {
      ErrorResponse: {
        type: 'object',
        additionalProperties: false,
        required: ['error'],
        properties: {
          error: {
            type: 'object',
            additionalProperties: false,
            required: ['code', 'message', 'requestId'],
            properties: {
              code: { type: 'string', example: 'VALIDATION_ERROR' },
              message: { type: 'string', example: 'Request validation failed.' },
              requestId: {
                type: 'string',
                format: 'uuid',
                example: '10000000-0000-4000-8000-000000000001',
              },
              details: {
                type: 'array',
                items: {
                  type: 'object',
                  additionalProperties: false,
                  properties: {
                    field: { type: 'string', example: 'title' },
                    message: { type: 'string', example: 'Maximum length is 160.' },
                  },
                },
              },
            },
          },
        },
      },
      CursorPage: {
        type: 'object',
        additionalProperties: false,
        required: ['limit', 'nextCursor', 'hasMore'],
        properties: {
          limit: { type: 'integer', minimum: 1, maximum: 100, example: 50 },
          nextCursor: {
            oneOf: [{ type: 'string' }, { type: 'string', nullable: true }],
            example: null,
          },
          hasMore: { type: 'boolean', example: false },
        },
      },
      NotificationDraftInput: {
        type: 'object',
        additionalProperties: false,
        required: ['title', 'body', 'priority', 'targets'],
        properties: {
          externalId: { type: 'string', maxLength: 190, example: 'cms-news-728394' },
          title: { type: 'string', minLength: 1, maxLength: 160, example: 'Son Dakika' },
          body: { type: 'string', minLength: 1, maxLength: 500, example: 'Haber özeti' },
          priority: {
            type: 'string',
            enum: ['low', 'normal', 'high', 'breaking'],
            example: 'breaking',
          },
          ttlSeconds: { type: 'integer', minimum: 0, maximum: 2419200, example: 1800 },
          targets: {
            type: 'array',
            minItems: 1,
            items: {
              type: 'object',
              required: ['type', 'include'],
              properties: {
                type: {
                  type: 'string',
                  enum: [
                    'all',
                    'platform',
                    'topic',
                    'segment',
                    'device',
                    'external_user',
                    'test_group',
                  ],
                },
                include: { type: 'boolean' },
                topicSlug: { type: 'string', maxLength: 80 },
              },
            },
          },
        },
      },
      DeviceRegistrationInput: {
        type: 'object',
        additionalProperties: false,
        required: ['installationId', 'platform', 'environment', 'push'],
        properties: {
          installationId: { type: 'string', maxLength: 190, example: 'fake-installation-id' },
          platform: { type: 'string', enum: ['web', 'android', 'ios'], example: 'web' },
          environment: {
            type: 'string',
            enum: ['development', 'staging', 'production'],
            example: 'development',
          },
          push: {
            type: 'object',
            description:
              'Sensitive token/endpoint/key values are accepted only at registration and are never returned.',
          },
          topicSlugs: {
            type: 'array',
            maxItems: 100,
            items: { type: 'string', maxLength: 80 },
            example: ['breaking-news'],
          },
        },
      },
    },
  };
}

function hardenOperation(
  path: string,
  method: (typeof HTTP_OPERATIONS)[number],
  operation: OperationObject,
): OperationObject {
  const mutates = !['get', 'head', 'options'].includes(method);
  const requestBody =
    mutates && operation.requestBody === undefined
      ? {
          required: false,
          content: {
            'application/json': {
              schema:
                path === '/api/v1/notifications' && method === 'post'
                  ? { $ref: '#/components/schemas/NotificationDraftInput' }
                  : path === '/api/v1/devices/register' && method === 'post'
                    ? { $ref: '#/components/schemas/DeviceRegistrationInput' }
                    : { type: 'object', additionalProperties: true },
            },
          },
        }
      : operation.requestBody;
  return {
    ...operation,
    ...(requestBody ? { requestBody } : {}),
    ...(isPublicPath(path) ? {} : { security: [{ bearer: [] }, { apiKey: [] }] }),
    responses: {
      ...operation.responses,
      ...STANDARD_ERROR_RESPONSES,
    },
  };
}

function hardenPaths(paths: OpenAPIObject['paths']): OpenAPIObject['paths'] {
  return Object.fromEntries(
    Object.entries(paths)
      .filter(([path]) => !path.startsWith('/api/v1/internal/') && path !== '/api/openapi.json')
      .map(([path, item]) => {
        const source = item;
        const target: PathItemObject = { ...source };
        for (const method of HTTP_OPERATIONS) {
          const operation = source[method];
          if (operation) target[method] = hardenOperation(path, method, operation);
        }
        return [path, target];
      }),
  );
}

let activeDocument: OpenAPIObject | undefined;

export function createOpenApiDocument(app: NestFastifyApplication): OpenAPIObject {
  const base = SwaggerModule.createDocument(
    app,
    new DocumentBuilder()
      .setTitle('HalkTV Bildirim Platformu API')
      .setDescription(
        'Organization-scoped notification administration and SDK API. Raw credentials and push destinations are never returned.',
      )
      .setVersion('1.0.0')
      .addBearerAuth(undefined, 'bearer')
      .addApiKey({ type: 'apiKey', in: 'header', name: 'X-API-Key' }, 'apiKey')
      .build(),
    {
      deepScanRoutes: true,
      operationIdFactory: (controllerKey, methodKey) => `${controllerKey}_${methodKey}`,
    },
  );
  activeDocument = {
    ...base,
    openapi: '3.1.0',
    jsonSchemaDialect: 'https://json-schema.org/draft/2020-12/schema',
    paths: hardenPaths(base.paths),
    components: documentSchemas(),
  } as OpenAPIObject;
  return activeDocument;
}

export function currentOpenApiDocument(): OpenAPIObject {
  if (!activeDocument) throw new Error('OpenAPI document has not been initialized.');
  return activeDocument;
}

@ApiExcludeController()
@Controller('api/openapi.json')
export class PublicOpenApiController {
  @Public()
  @Get()
  public document(): OpenAPIObject {
    return currentOpenApiDocument();
  }
}

@ApiExcludeController()
@Controller('api/openapi.json')
export class ProtectedOpenApiController {
  @Get()
  @RequireAnyPermission('settings.manage', 'audit.read')
  public document(): OpenAPIObject {
    return currentOpenApiDocument();
  }
}
