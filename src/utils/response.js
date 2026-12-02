function success(res, { status = 200, message, data } = {}) {
  const body = { success: true, message };
  if (data !== undefined) body.data = data;
  return res.status(status).json(body);
}

function failure(res, { status = 500, message, errors } = {}) {
  const body = { success: false, message };
  if (errors !== undefined) body.errors = errors;
  return res.status(status).json(body);
}

module.exports = { success, failure };
