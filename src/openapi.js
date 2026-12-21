export const openapi = {
  openapi: '3.0.3',
  info: { title: 'Tomato Live', version: '0.1.0' },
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
  },
  components: {
    schemas: {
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
