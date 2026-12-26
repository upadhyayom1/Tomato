import { AppError } from '../errors/appError.js';
import { log, classifyErrorCode } from '../logger.js';

function sendError(res, status, code, message) {
  log.requestError(res, status, code);
  res.status(status).json({
    error: { code, message, request_id: res.locals.requestId },
  });
}

export function notFound(req, res) {
  sendError(res, 404, 'NOT_FOUND', 'Route not found');
}

export function handleError(err, req, res, next) {
  if (res.headersSent) {
    log.requestError(res, 500, 'RESPONSE_INTERRUPTED');
    return res.destroy();
  }

  if (err instanceof AppError) {
    return sendError(res, err.status, err.code, err.message);
  }

  switch (err.type) {
    case 'entity.parse.failed':
      return sendError(res, 400, 'INVALID_JSON', 'Malformed JSON body');
    case 'entity.too.large':
      return sendError(res, 413, 'BODY_TOO_LARGE', 'Request body too large');
    case 'charset.unsupported':
    case 'encoding.unsupported':
      return sendError(res, 415, 'UNSUPPORTED_ENCODING', 'Unsupported body encoding');
    default:
      // Preserve the public error envelope. Log only allowlisted causes and
      // the Express route template, never the request URL, body or exception.
      log.error('http.unexpected_error', {
        code: classifyErrorCode(err),
        requestId: res.locals.requestId,
        method: req.method,
        route: req.route?.path,
      });
      return sendError(res, 500, 'INTERNAL_ERROR', 'Internal server error');
  }
}
