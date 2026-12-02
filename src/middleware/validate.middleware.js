const { AppError } = require('../utils/appError');

/**
 * validate({ body, query, params }) where each is a Joi schema.
 * Unknown keys are stripped. Parsed values are exposed on req.validated
 * (req.query is read-only in Express 5).
 */
const validate = (schemas) => (req, res, next) => {
  const validated = {};
  const errors = [];

  for (const [source, schema] of Object.entries(schemas)) {
    // A missing body or query is treated as empty; required fields are still enforced individually.
    const { value, error } = schema.validate(req[source] ?? {}, {
      abortEarly: false,
      stripUnknown: true,
      errors: { wrap: { label: false } },
    });
    if (error) {
      errors.push(
        ...error.details.map((d) => ({ field: [source, ...d.path].join('.'), message: d.message })),
      );
    } else {
      validated[source] = value;
    }
  }

  if (errors.length) return next(new AppError(422, 'Validation failed', errors));
  // Merge, so several validate() calls on one route (e.g. params, then body) all keep their results.
  req.validated = { ...req.validated, ...validated };
  return next();
};

module.exports = { validate };
