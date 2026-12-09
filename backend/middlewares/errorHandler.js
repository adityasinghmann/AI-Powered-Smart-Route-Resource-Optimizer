import { HttpError } from '../utils/httpError.js';

export function notFound(req, _res, next) {
  next(new HttpError(404, `No route for ${req.method} ${req.path}`));
}

/** Single place that turns errors into JSON responses. Internal details are never sent to clients. */
// eslint-disable-next-line no-unused-vars
export function errorHandler(error, req, res, _next) {
  let status = 500;
  let body = { message: 'Internal server error' };

  if (error instanceof HttpError) {
    status = error.status;
    body = { message: error.message, ...(error.details ? { details: error.details } : {}) };
    if (status === 503 && error.details?.retryAfterSeconds) res.setHeader('Retry-After', String(error.details.retryAfterSeconds));
  } else if (error?.type === 'entity.parse.failed') {
    status = 400;
    body = { message: 'Malformed JSON in request body' };
  } else if (error?.type === 'entity.too.large') {
    status = 413;
    body = { message: 'Request body too large' };
  } else if (error?.status >= 400 && error?.status < 500) {
    status = error.status;
    body = { message: error.expose ? error.message : 'Bad request' };
  }

  if (status >= 500) console.error(`[error] ${req.method} ${req.originalUrl}`, error);
  if (res.headersSent) return;
  res.status(status).json(body);
}
