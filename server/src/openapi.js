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
    '/api/eval/actors': {
      post: {
        summary: 'Create isolated evaluation actors (only mounted when ENABLE_EVAL_ACTORS=true)',
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                additionalProperties: false,
                required: ['riders', 'restaurants', 'customers', 'near'],
                properties: {
                  riders: { type: 'integer', minimum: 0, maximum: 500 },
                  restaurants: { type: 'integer', minimum: 0, maximum: 500 },
                  customers: { type: 'integer', minimum: 0, maximum: 500 },
                  near: {
                    type: 'object',
                    additionalProperties: false,
                    required: ['lat', 'lng'],
                    properties: {
                      lat: { type: 'number', minimum: -90, maximum: 90 },
                      lng: { type: 'number', minimum: -180, maximum: 180 },
                    },
                  },
                  rider_capacity: { type: 'integer', minimum: 1, maximum: 10, default: 1 },
                },
              },
            },
          },
        },
        responses: {
          201: {
            description: 'Independent non-admin actors created with expiring JWTs',
            headers: {
              'X-Request-Id': { schema: { type: 'string', format: 'uuid' } },
            },
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['riders', 'restaurants', 'customers'],
                  properties: {
                    riders: {
                      type: 'array',
                      items: {
                        type: 'object',
                        required: ['id', 'token', 'capacity'],
                        properties: {
                          id: { type: 'string', format: 'uuid' },
                          token: { type: 'string' },
                          capacity: { type: 'integer' },
                        },
                      },
                    },
                    restaurants: {
                      type: 'array',
                      items: {
                        type: 'object',
                        required: ['id', 'token'],
                        properties: {
                          id: { type: 'string', format: 'uuid' },
                          token: { type: 'string' },
                        },
                      },
                    },
                    customers: {
                      type: 'array',
                      items: {
                        type: 'object',
                        required: ['id', 'token'],
                        properties: {
                          id: { type: 'string', format: 'uuid' },
                          token: { type: 'string' },
                        },
                      },
                    },
                  },
                },
              },
            },
          },
          400: {
            description: 'Invalid counts, coordinates, capacity, or unexpected fields',
            content: { 'application/json': { schema: { $ref: '#/components/schemas/ErrorResponse' } } },
          },
          404: {
            description: 'Evaluation actor hook is disabled',
            content: { 'application/json': { schema: { $ref: '#/components/schemas/ErrorResponse' } } },
          },
        },
      },
    },
    '/api/restaurants/{id}/menu': {
      get: {
        summary: 'Discover menu items and server-owned prices (INR minor units) for a restaurant',
        parameters: [
          {
            name: 'id',
            in: 'path',
            required: true,
            schema: { type: 'string', format: 'uuid' },
          },
        ],
        responses: {
          200: {
            description: 'Restaurant menu catalog',
            headers: {
              'X-Request-Id': { schema: { type: 'string', format: 'uuid' } },
            },
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['restaurant_id', 'currency', 'items'],
                  properties: {
                    restaurant_id: { type: 'string', format: 'uuid' },
                    currency: { type: 'string', enum: ['INR'] },
                    items: {
                      type: 'array',
                      items: {
                        type: 'object',
                        required: ['id', 'name', 'price'],
                        properties: {
                          id: { type: 'string', format: 'uuid' },
                          name: { type: 'string' },
                          price: { type: 'integer', minimum: 1 },
                        },
                      },
                    },
                  },
                },
              },
            },
          },
          400: {
            description: 'Invalid restaurant ID',
            content: { 'application/json': { schema: { $ref: '#/components/schemas/ErrorResponse' } } },
          },
          404: {
            description: 'Restaurant not found',
            content: { 'application/json': { schema: { $ref: '#/components/schemas/ErrorResponse' } } },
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
