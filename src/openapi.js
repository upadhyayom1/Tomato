export const openapi = {
  openapi: '3.0.3',
  info: { title: 'Tomato Live', version: '0.2.0' },
  paths: {
    '/health': {
      get: {
        summary: 'Check API process liveness',
        responses: {
          200: {
            description: 'The HTTP server is responding',
            headers: {
              'X-Request-Id': { schema: { type: 'string', format: 'uuid' } },
            },
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['status'],
                  properties: { status: { type: 'string', enum: ['ok'] } },
                },
              },
            },
          },
        },
      },
    },
    '/ready': {
      get: {
        summary: 'Check PostgreSQL and Redis readiness',
        responses: {
          200: {
            description: 'All required runtime dependencies are reachable',
            headers: {
              'X-Request-Id': { schema: { type: 'string', format: 'uuid' } },
            },
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['status', 'dependencies'],
                  properties: {
                    status: { type: 'string', enum: ['ready'] },
                    dependencies: { $ref: '#/components/schemas/DependencyStatus' },
                  },
                },
              },
            },
          },
          503: {
            description: 'One or more dependencies are unavailable or unconfigured',
            headers: {
              'X-Request-Id': { schema: { type: 'string', format: 'uuid' } },
            },
            content: {
              'application/json': {
                schema: {
                  allOf: [
                    { $ref: '#/components/schemas/ErrorResponse' },
                    {
                      type: 'object',
                      required: ['status', 'dependencies'],
                      properties: {
                        status: { type: 'string', enum: ['not_ready'] },
                        dependencies: { $ref: '#/components/schemas/DependencyStatus' },
                      },
                    },
                  ],
                },
              },
            },
          },
        },
      },
    },
  },
  components: {
    securitySchemes: {
      bearerAuth: {
        type: 'http',
        scheme: 'bearer',
        bearerFormat: 'JWT',
      },
    },
    responses: {
      Unauthorized: {
        description: 'Missing, expired, or invalid bearer token',
        headers: {
          'X-Request-Id': { schema: { type: 'string', format: 'uuid' } },
        },
        content: {
          'application/json': {
            schema: { $ref: '#/components/schemas/ErrorResponse' },
          },
        },
      },
      Forbidden: {
        description: 'Authenticated actor lacks role or resource ownership',
        headers: {
          'X-Request-Id': { schema: { type: 'string', format: 'uuid' } },
        },
        content: {
          'application/json': {
            schema: { $ref: '#/components/schemas/ErrorResponse' },
          },
        },
      },
    },
    schemas: {
      DependencyStatus: {
        type: 'object',
        required: ['database', 'redis'],
        properties: {
          database: { type: 'string', enum: ['ok', 'down', 'unconfigured'] },
          redis: { type: 'string', enum: ['ok', 'down', 'unconfigured'] },
        },
      },
      ErrorResponse: {
        type: 'object',
        required: ['error'],
        properties: {
          error: {
            type: 'object',
            required: ['code', 'message', 'request_id'],
            properties: {
              code: { type: 'string' },
              message: { type: 'string' },
              request_id: { type: 'string', format: 'uuid' },
            },
          },
        },
      },
    },
  },
};
