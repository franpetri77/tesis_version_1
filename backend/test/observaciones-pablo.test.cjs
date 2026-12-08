// Observaciones de prueba de Pablo (07/12/2026): direcciones, dominio del
// correo y reseñas sólo de quien compró. Base simulada en memoria, sin red.
// npm run build && node --test test/observaciones-pablo.test.cjs
const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const jwt = require('jsonwebtoken');

let q, handlers;
const N = (s) => s.replace(/\s+/g, ' ').trim();
const pool = {
  query: async (sql, p = []) => {
    const s = N(sql); q.push({ sql: s, p });
    for (const [match, fn] of handlers) if (match(s)) return [await fn(p, s), []];
    return [[], []];
  },
};
require.cache[require.resolve('../dist/db/database')] = { exports: { __esModule: true, default: pool } };
process.env.JWT_SECRET = 'observaciones-pablo-test-only';
delete process.env.SMTP_HOST; delete process.env.BREVO_API_KEY;

const { addressError, normalizePostalCode } = require('../dist/services/address');
const { domainAcceptsMail, emailDomainError } = require('../dist/services/emailDomain');
const { catalogRouter } = require('../dist/routes/catalog');
const { authRouter } = require('../dist/routes/auth');

const on = (needle, fn) => handlers.push([(s) => s.includes(needle), fn]);
let server, base, origErr;
before(async () => {
  const app = express(); app.use(express.json());
  app.use('/catalog', catalogRouter); app.use('/auth', authRouter);
  server = await new Promise((r) => { const s = app.listen(0, '127.0.0.1', () => r(s)); });
  base = 'http://127.0.0.1:' + server.address().port;
  origErr = console.error;
});
after(async () => { console.error = origErr; await new Promise((r) => server.close(r)); });
beforeEach(() => { q = []; handlers = []; console.error = () => {}; delete process.env.EMAIL_DOMAIN_CHECK; });
const call = async (method, url, { token, body } = {}) => {
  const headers = { 'Content-Type': 'application/json' };
  if (token) headers.Authorization = 'Bearer ' + token;
  const res = await fetch(base + url, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: res.status, body: await res.json().catch(() => null) };
};
const token = jwt.sign({ userId: 'cliente-1', role: 'customer' }, process.env.JWT_SECRET);

// ── Direcciones ──────────────────────────────────────────────────────────────
const ok = { street: 'Av. Colón', number: '1234', city: 'Córdoba', province: 'Córdoba', postal_code: '5000' };

test('P5: dirección válida con código postal de 4 dígitos o CPA', () => {
  assert.equal(addressError(ok), null);
  assert.equal(addressError({ ...ok, postal_code: 'x5000abc' }), null);
  assert.equal(addressError({ ...ok, city: "Villa Carlos Paz", province: 'Ciudad Autónoma de Buenos Aires' }), null);
  assert.equal(addressError({ ...ok, province: 'CABA' }), null, 'las direcciones cargadas antes con CABA siguen valiendo');
  assert.equal(normalizePostalCode(' x5000 abc '), 'X5000ABC');
});

test('P5: rechaza ciudad con números y código postal inválido', () => {
  for (const city of ['1234', 'C', '5000 Córdoba', '!!!']) assert.match(addressError({ ...ok, city }), /ciudad/, city);
  for (const postal_code of ['50', '500000', 'ABCD', '5000ABC', 'X500ABC']) assert.match(addressError({ ...ok, postal_code }), /código postal/, postal_code);
  assert.match(addressError({ ...ok, province: 'Narnia' }), /provincia/);
  assert.match(addressError({ ...ok, city: ' ' }), /requeridos/);
});

test('P5: la API de direcciones responde 400 sin escribir', async () => {
  for (const method of ['POST', 'PUT']) {
    q = [];
    const url = method === 'POST' ? '/auth/addresses' : '/auth/addresses/a1';
    const r = await call(method, url, { token, body: { ...ok, postal_code: '12' } });
    assert.equal(r.status, 400); assert.match(r.body.error, /código postal/);
    assert.equal(q.length, 0);
  }
});

test('P5: la dirección válida se guarda con el código postal normalizado', async () => {
  on('SELECT * FROM addresses', () => [{ id: 'a1' }]);
  const r = await call('POST', '/auth/addresses', { token, body: { ...ok, postal_code: 'x5000abc' } });
  assert.equal(r.status, 201);
  const insert = q.find((x) => x.sql.startsWith('INSERT INTO addresses'));
  assert.equal(insert.p[8], 'X5000ABC');
});

// ── Dominio del correo ───────────────────────────────────────────────────────
const err = (code) => Object.assign(new Error(code), { code });
const resolver = (mx, a = err('ENOTFOUND'), aaaa = err('ENOTFOUND')) => ({
  resolveMx: async () => { if (mx instanceof Error) throw mx; return mx; },
  resolve4: async () => { if (a instanceof Error) throw a; return a; },
  resolve6: async () => { if (aaaa instanceof Error) throw aaaa; return aaaa; },
});

test('P1: acepta dominios con MX, o sin MX pero con dirección', async () => {
  assert.equal(await domainAcceptsMail('gmail.com', resolver([{ exchange: 'gmail-smtp-in.l.google.com' }])), true);
  // testuser.com (compradores de prueba de Mercado Pago) publica un MX
  assert.equal(await domainAcceptsMail('testuser.com', resolver([{ exchange: 'localhost' }])), true);
  assert.equal(await domainAcceptsMail('empresa.com.ar', resolver(err('ENODATA'), ['200.1.2.3'])), true);
});

test('P1: rechaza dominios inexistentes y MX nulo', async () => {
  assert.equal(await domainAcceptsMail('gmial.con', resolver(err('ENOTFOUND'))), false);
  assert.equal(await domainAcceptsMail('nada.com', resolver([{ exchange: '' }])), false);
  assert.match(await emailDomainError('ana@gmial.con', resolver(err('ENOTFOUND'))), /gmial\.con/);
});

test('P1: si el DNS falla, no bloquea el registro; con EMAIL_DOMAIN_CHECK=off no consulta', async () => {
  assert.equal(await domainAcceptsMail('lento.com', resolver(err('ETIMEOUT'))), true);
  assert.equal(await domainAcceptsMail('raro.com', resolver(err('ENOTFOUND'), err('ESERVFAIL'))), true);
  process.env.EMAIL_DOMAIN_CHECK = 'off';
  assert.equal(await emailDomainError('ana@gmial.con', resolver(err('ENOTFOUND'))), null);
});

test('P1: el registro con un dominio inexistente responde 400 sin crear la cuenta', async () => {
  const r = await call('POST', '/auth/register', {
    body: { first_name: 'Ana', last_name: 'Paz', email: 'ana@dominio-que-no-existe.invalid', password: 'clave1234' },
  });
  assert.equal(r.status, 400); assert.match(r.body.error, /no recibe correos/);
  assert.equal(q.filter((x) => x.sql.startsWith('INSERT')).length, 0);
});

// ── Reseñas ──────────────────────────────────────────────────────────────────
const review = { rating: 5, body: 'Muy bueno' };
const product = () => on('SELECT id FROM products WHERE id = ?', () => [{ id: 'prod-1' }]);

test('P8: sin compra pagada no se puede reseñar (403, sin insertar)', async () => {
  product();
  const e = await call('GET', '/catalog/products/prod-1/reviews/eligibility', { token });
  assert.deepEqual(e.body, { can_review: false, reason: 'purchase_required' });
  const r = await call('POST', '/catalog/products/prod-1/reviews', { token, body: review });
  assert.equal(r.status, 403); assert.match(r.body.error, /compraste/);
  assert.equal(q.filter((x) => x.sql.startsWith('INSERT')).length, 0);
  const bought = q.find((x) => x.sql.includes('FROM order_items oi JOIN orders o'));
  assert.deepEqual(bought.p, ['prod-1', 'cliente-1', ['paid', 'processing', 'ready_to_ship', 'shipped', 'delivered']]);
});

test('P8: con un pedido pagado que incluye el producto, se reseña', async () => {
  product();
  on('FROM order_items oi JOIN orders o', () => [{ 1: 1 }]);
  const e = await call('GET', '/catalog/products/prod-1/reviews/eligibility', { token });
  assert.deepEqual(e.body, { can_review: true, reason: null });
  const r = await call('POST', '/catalog/products/prod-1/reviews', { token, body: review });
  assert.equal(r.status, 201);
  assert.equal(q.filter((x) => x.sql.startsWith('INSERT INTO product_reviews')).length, 1);
});

test('P8: una sola reseña por producto (409) y la consulta pide sesión', async () => {
  product();
  on('FROM product_reviews WHERE product_id = ? AND user_id = ?', () => [{ id: 'r1' }]);
  const e = await call('GET', '/catalog/products/prod-1/reviews/eligibility', { token });
  assert.deepEqual(e.body, { can_review: false, reason: 'already_reviewed' });
  assert.equal((await call('POST', '/catalog/products/prod-1/reviews', { token, body: review })).status, 409);
  assert.equal((await call('GET', '/catalog/products/prod-1/reviews/eligibility')).status, 401);
});
