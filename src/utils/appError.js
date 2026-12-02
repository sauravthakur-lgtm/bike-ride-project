class AppError extends Error {
  constructor(status, message, errors, { headers } = {}) {
    super(message);
    this.name = 'AppError';
    this.status = status;
    this.errors = errors;
    this.headers = headers;
  }
}

module.exports = { AppError };
