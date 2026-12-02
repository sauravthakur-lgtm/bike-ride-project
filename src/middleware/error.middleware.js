const { ValidationError, UniqueConstraintError, ForeignKeyConstraintError } = require('sequelize');
const { AppError } = require('../utils/appError');
const { failure } = require('../utils/response');

function notFound(req, res) {
  return failure(res, { status: 404, message: `Route not found: ${req.method} ${req.path}` });
}

const fieldErrors = (err) => err.errors.map((e) => ({ field: e.path, message: e.message }));

// Express recognises error handlers by their four arguments.
// eslint-disable-next-line no-unused-vars
function errorHandler(err, req, res, next) {
  if (res.headersSent) return next(err);

  if (err instanceof AppError) {
    if (err.headers) res.set(err.headers);
    return failure(res, { status: err.status, message: err.message, errors: err.errors });
  }
  // UniqueConstraintError extends ValidationError, so it must be checked first.
  if (err instanceof UniqueConstraintError) {
    return failure(res, { status: 409, message: 'Resource already exists', errors: fieldErrors(err) });
  }
  if (err instanceof ValidationError) {
    return failure(res, { status: 422, message: 'Validation failed', errors: fieldErrors(err) });
  }
  if (err instanceof ForeignKeyConstraintError) {
    return failure(res, { status: 409, message: 'Related resource conflict' });
  }
  if (err.type === 'entity.parse.failed') {
    return failure(res, { status: 400, message: 'Malformed JSON body' });
  }
  if (err.type === 'entity.too.large') {
    return failure(res, { status: 413, message: 'Request body too large' });
  }

  // Log the stack only: Sequelize errors also carry SQL parameters, which can hold hashes.
  console.error(err.stack || String(err));
  return failure(res, { status: 500, message: 'Internal server error' });
}

module.exports = { notFound, errorHandler };
