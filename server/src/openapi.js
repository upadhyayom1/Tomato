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
    '/api/admin/orders': {
      get: {
        summary: 'List the latest 50 orders for operations staff',
        security: [{ bearerAuth: [] }],
        responses: {
          200: { description: 'Orders sorted by creation time, newest first' },
          401: { $ref: '#/components/responses/Unauthorized' },
          403: { $ref: '#/components/responses/Forbidden' },
        },
      },
    },
    '/api/eval/orders/{id}/pay': {
      post: {
        summary: 'Confirm test payment for an owned order on evaluation hosts',
        security: [{ bearerAuth: [] }],
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } }],
        responses: {
          200: { description: 'Test payment confirmed' },
          401: { $ref: '#/components/responses/Unauthorized' },
          403: { $ref: '#/components/responses/Forbidden' },
          429: { $ref: '#/components/responses/TooManyRequests' },
        },
      },
    },
    '/api/eval/actors': {
      post: {
        parameters: [{ name: 'menu', in: 'query', schema: { type: 'string', enum: ['storefront'] } }],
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
          429: { $ref: '#/components/responses/TooManyRequests' },
          503: {
            description: 'Rate limiter Redis unavailable (fail-closed route)',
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
    '/api/orders': {
      post: {
        summary: 'Create a placed order priced from database menu snapshots',
        security: [{ bearerAuth: [] }],
        parameters: [
          {
            name: 'Idempotency-Key',
            in: 'header',
            required: true,
            schema: { type: 'string', minLength: 1, maxLength: 255 },
          },
        ],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                additionalProperties: false,
                required: ['restaurant_id', 'items', 'dropoff'],
                properties: {
                  restaurant_id: { type: 'string', format: 'uuid' },
                  items: {
                    type: 'array',
                    minItems: 1,
                    maxItems: 100,
                    items: {
                      type: 'object',
                      additionalProperties: false,
                      required: ['menu_item_id', 'quantity'],
                      properties: {
                        menu_item_id: { type: 'string', format: 'uuid' },
                        quantity: { type: 'integer', minimum: 1 },
                      },
                    },
                  },
                  dropoff: {
                    type: 'object',
                    additionalProperties: false,
                    required: ['lat', 'lng'],
                    properties: {
                      lat: { type: 'number', minimum: -90, maximum: 90 },
                      lng: { type: 'number', minimum: -180, maximum: 180 },
                    },
                  },
                },
              },
            },
          },
        },
        responses: {
          201: {
            description: 'Order created (or replayed identically for a matching Idempotency-Key)',
            headers: {
              'X-Request-Id': { schema: { type: 'string', format: 'uuid' } },
              'Idempotency-Replayed': { schema: { type: 'string', enum: ['true'] } },
            },
            content: {
              'application/json': {
                schema: { $ref: '#/components/schemas/CreatedOrder' },
              },
            },
          },
          400: {
            description: 'Invalid payload, missing Idempotency-Key, mixed restaurants, or overflow',
            content: { 'application/json': { schema: { $ref: '#/components/schemas/ErrorResponse' } } },
          },
          401: { $ref: '#/components/responses/Unauthorized' },
          403: { $ref: '#/components/responses/Forbidden' },
          404: {
            description: 'Restaurant not found',
            content: { 'application/json': { schema: { $ref: '#/components/schemas/ErrorResponse' } } },
          },
          409: {
            description: 'Idempotency-Key was already used with a different request payload',
            content: { 'application/json': { schema: { $ref: '#/components/schemas/ErrorResponse' } } },
          },
          429: { $ref: '#/components/responses/TooManyRequests' },
        },
      },
    },
    '/api/orders/{id}': {
      get: {
        summary: 'Retrieve an order scoped to the owning customer, restaurant, assigned rider, or admin',
        security: [{ bearerAuth: [] }],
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
            description: 'Order details filtered by caller role',
            headers: {
              'X-Request-Id': { schema: { type: 'string', format: 'uuid' } },
            },
            content: {
              'application/json': {
                schema: { $ref: '#/components/schemas/OrderDetail' },
              },
            },
          },
          400: {
            description: 'Invalid order ID',
            content: { 'application/json': { schema: { $ref: '#/components/schemas/ErrorResponse' } } },
          },
          401: { $ref: '#/components/responses/Unauthorized' },
          403: { $ref: '#/components/responses/Forbidden' },
          404: {
            description: 'Order not found',
            content: { 'application/json': { schema: { $ref: '#/components/schemas/ErrorResponse' } } },
          },
        },
      },
    },
    '/api/orders/{id}/status': {
      post: {
        summary: 'Transition order state under row lock and record history plus outbox event',
        security: [{ bearerAuth: [] }],
        parameters: [
          {
            name: 'id',
            in: 'path',
            required: true,
            schema: { type: 'string', format: 'uuid' },
          },
        ],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                additionalProperties: false,
                required: ['status'],
                properties: {
                  status: {
                    type: 'string',
                    enum: ['ACCEPTED', 'READY', 'PICKED_UP', 'DELIVERED', 'CANCELLED'],
                  },
                },
              },
            },
          },
        },
        responses: {
          200: {
            description: 'Order status updated and durable outbox event written',
            headers: {
              'X-Request-Id': { schema: { type: 'string', format: 'uuid' } },
            },
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['id', 'status', 'previous_status', 'total', 'updated_at'],
                  properties: {
                    id: { type: 'string', format: 'uuid' },
                    status: {
                      type: 'string',
                      enum: ['ACCEPTED', 'READY', 'PICKED_UP', 'DELIVERED', 'CANCELLED'],
                    },
                    previous_status: {
                      type: 'string',
                      enum: ['PLACED', 'ACCEPTED', 'READY', 'PICKED_UP'],
                    },
                    total: { type: 'integer', minimum: 1 },
                    updated_at: { type: 'string', format: 'date-time' },
                  },
                },
              },
            },
          },
          400: {
            description: 'Invalid order ID or status payload',
            content: { 'application/json': { schema: { $ref: '#/components/schemas/ErrorResponse' } } },
          },
          401: { $ref: '#/components/responses/Unauthorized' },
          403: { $ref: '#/components/responses/Forbidden' },
          404: {
            description: 'Order not found',
            content: { 'application/json': { schema: { $ref: '#/components/schemas/ErrorResponse' } } },
          },
          409: {
            description: 'Illegal transition, terminal state, or unpaid order acceptance',
            content: { 'application/json': { schema: { $ref: '#/components/schemas/ErrorResponse' } } },
          },
        },
      },
    },
    '/api/orders/{id}/route': {
      get: {
        summary: 'Street geometry for an authorized order map',
        security: [{ bearerAuth: [] }],
        parameters: [
          { name: 'leg', in: 'query', schema: { type: 'string', enum: ['pickup', 'delivery'], default: 'delivery' } },
          { name: 'id', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } }],
        responses: {
          200: { description: 'Ordered lat/lng points and distance_meters. Empty points indicate unavailable routing.' },
          401: { $ref: '#/components/responses/Unauthorized' },
          403: { $ref: '#/components/responses/Forbidden' },
        },
      },
    },
    '/api/orders/{id}/track': {
      get: {
        summary: 'Stream real-time order status, assigned rider coordinates, and route-aware ETA via SSE',
        security: [{ bearerAuth: [] }],
        parameters: [
          { name: 'id', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } },
        ],
        responses: {
          200: {
            description: 'Server-sent events stream (order_status, rider_location, heartbeat comments)',
            content: { 'text/event-stream': { schema: { type: 'string' } } },
          },
          400: {
            description: 'Invalid order ID',
            content: { 'application/json': { schema: { $ref: '#/components/schemas/ErrorResponse' } } },
          },
          401: { $ref: '#/components/responses/Unauthorized' },
          403: { $ref: '#/components/responses/Forbidden' },
          404: {
            description: 'Order not found',
            content: { 'application/json': { schema: { $ref: '#/components/schemas/ErrorResponse' } } },
          },
          429: { $ref: '#/components/responses/TooManyRequests' },
          503: {
            description: 'Tracking Pub/Sub unavailable',
            content: { 'application/json': { schema: { $ref: '#/components/schemas/ErrorResponse' } } },
          },
        },
      },
    },
    '/api/payments/webhook': {
      post: {
        summary: 'Verify a signed payment.succeeded webhook and mark the order payment SUCCEEDED',
        parameters: [
          {
            name: 'X-Signature',
            in: 'header',
            required: true,
            description: 'Format: t=<unix seconds>,v1=<hex HMAC-SHA256 of `${t}.${rawBody}`>',
            schema: { type: 'string' },
          },
        ],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['id', 'type', 'data'],
                properties: {
                  id: { type: 'string', minLength: 1, maxLength: 255 },
                  type: { type: 'string', enum: ['payment.succeeded'] },
                  data: {
                    type: 'object',
                    required: ['order_id', 'amount'],
                    properties: {
                      order_id: { type: 'string', format: 'uuid' },
                      amount: { type: 'integer', minimum: 1 },
                    },
                  },
                },
              },
            },
          },
        },
        responses: {
          200: {
            description: 'Payment recorded as SUCCEEDED; order status remains PLACED',
            headers: {
              'X-Request-Id': { schema: { type: 'string', format: 'uuid' } },
            },
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['received', 'event_id', 'order_id', 'payment_status', 'order_status'],
                  properties: {
                    received: { type: 'boolean' },
                    event_id: { type: 'string' },
                    order_id: { type: 'string', format: 'uuid' },
                    payment_status: { type: 'string', enum: ['SUCCEEDED'] },
                    order_status: { type: 'string', enum: ['PLACED'] },
                  },
                },
              },
            },
          },
          400: {
            description: 'Malformed JSON, unsupported type, invalid payload, or amount mismatch',
            content: { 'application/json': { schema: { $ref: '#/components/schemas/ErrorResponse' } } },
          },
          401: {
            description: 'Missing, invalid, or expired webhook signature',
            content: { 'application/json': { schema: { $ref: '#/components/schemas/ErrorResponse' } } },
          },
          404: {
            description: 'Order or payment not found',
            content: { 'application/json': { schema: { $ref: '#/components/schemas/ErrorResponse' } } },
          },
          409: {
            description: 'Duplicate event ID, payment already succeeded, or order not payable',
            content: { 'application/json': { schema: { $ref: '#/components/schemas/ErrorResponse' } } },
          },
          429: { $ref: '#/components/responses/TooManyRequests' },
        },
      },
    },
    '/api/riders/{id}/location': {
      post: {
        summary: 'Update the authenticated rider position atomically in Redis GEO and last-seen index',
        security: [{ bearerAuth: [] }],
        parameters: [
          {
            name: 'id',
            in: 'path',
            required: true,
            schema: { type: 'string', format: 'uuid' },
          },
        ],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                additionalProperties: false,
                required: ['lat', 'lng'],
                properties: {
                  lat: { type: 'number', minimum: -85.05112878, maximum: 85.05112878 },
                  lng: { type: 'number', minimum: -180, maximum: 180 },
                },
              },
            },
          },
        },
        responses: {
          200: {
            description: 'Location recorded and published for live tracking',
            headers: {
              'X-Request-Id': { schema: { type: 'string', format: 'uuid' } },
            },
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['rider_id', 'status', 'observed_at', 'online_window_seconds'],
                  properties: {
                    rider_id: { type: 'string', format: 'uuid' },
                    status: { type: 'string', enum: ['online'] },
                    observed_at: { type: 'string', format: 'date-time' },
                    online_window_seconds: { type: 'integer', enum: [60] },
                  },
                },
              },
            },
          },
          400: {
            description: 'Invalid coordinates or unexpected fields',
            content: { 'application/json': { schema: { $ref: '#/components/schemas/ErrorResponse' } } },
          },
          401: { $ref: '#/components/responses/Unauthorized' },
          403: { $ref: '#/components/responses/Forbidden' },
          429: { $ref: '#/components/responses/TooManyRequests' },
          503: {
            description: 'Redis location store unavailable',
            content: { 'application/json': { schema: { $ref: '#/components/schemas/ErrorResponse' } } },
          },
        },
      },
    },
    '/api/riders/{id}/offers': {
      get: {
        summary: 'List unexpired pending delivery offers for the authenticated rider',
        security: [{ bearerAuth: [] }],
        parameters: [
          { name: 'expiry', in: 'query', schema: { type: 'boolean', default: false } },
          {
            name: 'id',
            in: 'path',
            required: true,
            schema: { type: 'string', format: 'uuid' },
          },
        ],
        responses: {
          200: {
            description: 'Unexpired pending offers',
            headers: {
              'X-Request-Id': { schema: { type: 'string', format: 'uuid' } },
            },
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['offers'],
                  properties: {
                    offers: {
                      type: 'array',
                      items: {
                        type: 'object',
                        required: ['offer_id', 'order_id'],
                        properties: {
                          expires_at: { type: 'string', format: 'date-time', description: 'Only with expiry=true' },
                          offer_id: { type: 'string', format: 'uuid' },
                          order_id: { type: 'string', format: 'uuid' },
                        },
                      },
                    },
                  },
                },
              },
            },
          },
          401: { $ref: '#/components/responses/Unauthorized' },
          403: { $ref: '#/components/responses/Forbidden' },
          429: { $ref: '#/components/responses/TooManyRequests' },
        },
      },
    },
    '/api/riders/{id}/offers/{offerId}/accept': {
      post: {
        summary: 'Atomically accept a pending unexpired offer and convert reservation to active assignment',
        security: [{ bearerAuth: [] }],
        parameters: [
          { name: 'id', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } },
          { name: 'offerId', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } },
        ],
        responses: {
          200: {
            description: 'Offer accepted; order stays READY until pickup',
            headers: {
              'X-Request-Id': { schema: { type: 'string', format: 'uuid' } },
            },
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['offer_id', 'order_id', 'rider_id', 'status', 'order_status', 'assigned_at'],
                  properties: {
                    offer_id: { type: 'string', format: 'uuid' },
                    order_id: { type: 'string', format: 'uuid' },
                    rider_id: { type: 'string', format: 'uuid' },
                    status: { type: 'string', enum: ['ACCEPTED'] },
                    order_status: { type: 'string', enum: ['READY'] },
                    assigned_at: { type: 'string', format: 'date-time' },
                  },
                },
              },
            },
          },
          400: {
            description: 'Invalid offer ID',
            content: { 'application/json': { schema: { $ref: '#/components/schemas/ErrorResponse' } } },
          },
          401: { $ref: '#/components/responses/Unauthorized' },
          403: { $ref: '#/components/responses/Forbidden' },
          404: {
            description: 'Offer not found',
            content: { 'application/json': { schema: { $ref: '#/components/schemas/ErrorResponse' } } },
          },
          409: {
            description: 'Offer expired, already accepted, cancelled, route incompatible, or order unavailable',
            content: { 'application/json': { schema: { $ref: '#/components/schemas/ErrorResponse' } } },
          },
          429: { $ref: '#/components/responses/TooManyRequests' },
        },
      },
    },
    '/api/support/ask': {
      post: {
        summary: 'Answer a customer question grounded strictly in ownership-scoped order, dispatch, and ETA tools',
        security: [{ bearerAuth: [] }],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                additionalProperties: false,
                required: ['order_id', 'question'],
                properties: {
                  order_id: { type: 'string', format: 'uuid' },
                  question: { type: 'string', minLength: 1, maxLength: 1000 },
                },
              },
            },
          },
        },
        responses: {
          200: {
            description: 'Grounded support response with verified facts and tool call trace',
            content: { 'application/json': { schema: { type: 'object' } } },
          },
          400: {
            description: 'Invalid support payload',
            content: { 'application/json': { schema: { $ref: '#/components/schemas/ErrorResponse' } } },
          },
          401: { $ref: '#/components/responses/Unauthorized' },
          403: { $ref: '#/components/responses/Forbidden' },
          404: {
            description: 'Order not found',
            content: { 'application/json': { schema: { $ref: '#/components/schemas/ErrorResponse' } } },
          },
          429: { $ref: '#/components/responses/TooManyRequests' },
        },
      },
    },
    '/api/admin/orders/{id}/delay-evidence': {
      get: {
        summary: 'Inspect classified operational delay evidence and thresholds for an order (admin only)',
        security: [{ bearerAuth: [] }],
        parameters: [
          { name: 'id', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } },
        ],
        responses: {
          200: {
            description: 'Delay evidence classification and supporting timestamps/counts',
            content: { 'application/json': { schema: { type: 'object' } } },
          },
          401: { $ref: '#/components/responses/Unauthorized' },
          403: { $ref: '#/components/responses/Forbidden' },
          404: {
            description: 'Order not found',
            content: { 'application/json': { schema: { $ref: '#/components/schemas/ErrorResponse' } } },
          },
          429: { $ref: '#/components/responses/TooManyRequests' },
        },
      },
    },
    '/api/admin/orders/{id}/dispatch-decisions': {
      get: {
        summary: 'Inspect compact explainable dispatch attempt timeline for an order (admin only)',
        security: [{ bearerAuth: [] }],
        parameters: [
          { name: 'id', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } },
        ],
        responses: {
          200: {
            description: 'Ordered list of dispatch attempt decisions without full location trails',
            content: { 'application/json': { schema: { type: 'object' } } },
          },
          401: { $ref: '#/components/responses/Unauthorized' },
          403: { $ref: '#/components/responses/Forbidden' },
          404: {
            description: 'Order not found',
            content: { 'application/json': { schema: { $ref: '#/components/schemas/ErrorResponse' } } },
          },
          429: { $ref: '#/components/responses/TooManyRequests' },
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
      TooManyRequests: {
        description: 'Distributed rate limit exceeded',
        headers: {
          'X-Request-Id': { schema: { type: 'string', format: 'uuid' } },
          'Retry-After': { schema: { type: 'integer', minimum: 1 } },
          'X-RateLimit-Limit': { schema: { type: 'integer', minimum: 1 } },
          'X-RateLimit-Remaining': { schema: { type: 'integer', minimum: 0 } },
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
      CreatedOrder: {
        type: 'object',
        required: ['id', 'status', 'total', 'currency', 'restaurant_id', 'dropoff', 'items', 'payment_status', 'created_at'],
        properties: {
          id: { type: 'string', format: 'uuid' },
          status: { type: 'string', enum: ['PLACED', 'ACCEPTED', 'READY', 'PICKED_UP', 'DELIVERED', 'CANCELLED'] },
          total: { type: 'integer', minimum: 1 },
          currency: { type: 'string', enum: ['INR'] },
          restaurant_id: { type: 'string', format: 'uuid' },
          dropoff: {
            type: 'object',
            required: ['lat', 'lng'],
            properties: { lat: { type: 'number' }, lng: { type: 'number' } },
          },
          items: {
            type: 'array',
            items: {
              type: 'object',
              required: ['menu_item_id', 'name', 'unit_price', 'quantity'],
              properties: {
                menu_item_id: { type: 'string', format: 'uuid' },
                name: { type: 'string' },
                unit_price: { type: 'integer', minimum: 1 },
                quantity: { type: 'integer', minimum: 1 },
              },
            },
          },
          payment_status: { type: 'string', enum: ['PENDING', 'SUCCEEDED', 'FAILED'] },
          created_at: { type: 'string', format: 'date-time' },
        },
      },
      OrderDetail: {
        type: 'object',
        required: ['id', 'status', 'total', 'currency', 'restaurant_id', 'pickup', 'dropoff', 'items', 'assigned_rider_id', 'history', 'created_at'],
        properties: {
          id: { type: 'string', format: 'uuid' },
          status: { type: 'string', enum: ['PLACED', 'ACCEPTED', 'READY', 'PICKED_UP', 'DELIVERED', 'CANCELLED'] },
          total: { type: 'integer', minimum: 1 },
          currency: { type: 'string', enum: ['INR'] },
          restaurant_id: { type: 'string', format: 'uuid' },
          customer_id: { type: 'string', format: 'uuid' },
          pickup: {
            type: 'object',
            required: ['lat', 'lng'],
            properties: { lat: { type: 'number' }, lng: { type: 'number' } },
          },
          dropoff: {
            type: 'object',
            required: ['lat', 'lng'],
            properties: { lat: { type: 'number' }, lng: { type: 'number' } },
          },
          items: {
            type: 'array',
            items: {
              type: 'object',
              required: ['menu_item_id', 'name', 'unit_price', 'quantity'],
              properties: {
                menu_item_id: { type: 'string', format: 'uuid' },
                name: { type: 'string' },
                unit_price: { type: 'integer', minimum: 1 },
                quantity: { type: 'integer', minimum: 1 },
              },
            },
          },
          assigned_rider_id: { type: 'string', format: 'uuid', nullable: true },
          payment_status: { type: 'string', enum: ['PENDING', 'SUCCEEDED', 'FAILED'], nullable: true },
          history: {
            type: 'array',
            items: {
              type: 'object',
              required: ['status', 'at'],
              properties: {
                status: { type: 'string' },
                at: { type: 'string', format: 'date-time' },
              },
            },
          },
          created_at: { type: 'string', format: 'date-time' },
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
