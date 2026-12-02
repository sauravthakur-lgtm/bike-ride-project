const test = require('node:test');
const assert = require('node:assert/strict');
const request = require('supertest');
const express = require('express');
const Joi = require('joi');

const env = require('../../src/config/env');
const app = require('../../src/app');
const { validate } = require('../../src/middleware/validate.middleware');
const { errorHandler } = require('../../src/middleware/error.middleware');

test('health returns the expected body with security headers', async () => {
  const res = await request(app).get('/api/v1/health').expect(200);
  assert.deepEqual(res.body, { success: true, message: 'PahadiRide API is running' });
  assert.equal(res.headers['x-content-type-options'], 'nosniff');
  assert.equal(res.headers['x-powered-by'], undefined);
  assert.ok(res.headers.ratelimit);
});

test('CORS allows only configured origins', async () => {
  const allowed = env.CORS_ORIGINS[0];
  const ok = await request(app).get('/api/v1/health').set('Origin', allowed);
  assert.equal(ok.headers['access-control-allow-origin'], allowed);
  const bad = await request(app).get('/api/v1/health').set('Origin', 'https://evil.example');
  assert.equal(bad.headers['access-control-allow-origin'], undefined);
});

test('unknown routes and malformed JSON use the error format', async () => {
  const missing = await request(app).get('/api/v1/nope').expect(404);
  assert.equal(missing.body.success, false);
  const bad = await request(app)
    .post('/api/v1/health')
    .set('Content-Type', 'application/json')
    .send('{oops')
    .expect(400);
  assert.deepEqual(bad.body, { success: false, message: 'Malformed JSON body' });
});

test('Swagger document lists the health endpoints', async () => {
  const res = await request(app).get('/api-docs.json').expect(200);
  assert.ok(res.body.paths['/health']);
  assert.ok(res.body.paths['/health/db']);
});

test('validation and unexpected-error handling', async (t) => {
  const probe = express();
  probe.use(express.json());
  probe.post('/v', validate({ body: Joi.object({ name: Joi.string().required() }) }), (req, res) => res.json(req.validated.body));
  probe.get('/boom', () => {
    throw new Error('secret internal detail');
  });
  probe.use(errorHandler);

  const invalid = await request(probe).post('/v').send({}).expect(422);
  assert.equal(invalid.body.errors[0].field, 'body.name');
  await request(probe).post('/v').send({ name: 'a', extra: 1 }).expect(200, { name: 'a' });

  t.mock.method(console, 'error', () => {});
  await request(probe).get('/boom').expect(500, { success: false, message: 'Internal server error' });
});
