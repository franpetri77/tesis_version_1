// node --test test/email-change.test.cjs (después de npm run build).
// Cambio de email del cliente: pedido con contraseña, enlace al correo
// nuevo, aviso al actual y confirmación transaccional y auditada. La base
// es un doble en memoria; no se abre MySQL ni se envían correos.
const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const jwt = require('jsonwebtoken');
const bcrypt = require('bcryptjs');

const N = (s) => s.replace(/\s+/g, ' ').trim();
let users, tokens, audits, q, failUpdate;
const query = async (sql, p = []) => {
  const s = N(sql); q.push({ sql: s, p });
  if (s.startsWith('SELECT id, email, password, first_name, role FROM users WHERE id = ?')) return [users.filter((u) => u.id === p[0]), []];
  if (s.startsWith('SELECT id FROM users WHERE email = ? AND id <> ?')) return [users.filter((u) => u.email === p[0] && u.id !== p[1]).map((u) => ({ id: u.id })), []];
  if (s.startsWith("DELETE FROM auth_tokens WHERE user_id = ? AND type = 'change_email'")) { tokens = tokens.filter((t) => !(t.user_id === p[0] && t.type === 'change_email')); return [{}, []]; }
  if (s.startsWith('INSERT INTO auth_tokens')) {
    assert.match(s, /TIMESTAMPADD\(MINUTE, \?, UTC_TIMESTAMP\(\)\)/);
    const now = Date.now();
    tokens.push({ id: p[0], user_id: p[1], token_hash: p[2], type: 'change_email', new_email: p[3], expires_at: new Date(now + p[4] * 60_000), used_at: null, created_at: new Date(now) });
    return [{}, []];
  }
  if (s.startsWith('SELECT t.id, t.user_id, t.new_email')) {
    const t = tokens.find((x) => x.token_hash === p[0] && x.type === 'change_email');
    if (!t) return [[], []];
    const u = users.find((x) => x.id === t.user_id);
    return [[{ ...t, old_email: u.email, role: u.role }], []];
  }
  if (s.startsWith('UPDATE users SET email = ?')) {
    if (failUpdate) { const e = new Error('dup'); e.code = 'ER_DUP_ENTRY'; throw e; }
    const u = users.find((x) => x.id === p[1]); u.email = p[0]; u.email_verified = 1; return [{}, []];
  }
  if (s.startsWith('UPDATE auth_tokens SET used_at')) {
    assert.equal(s, 'UPDATE auth_tokens SET used_at = UTC_TIMESTAMP() WHERE id = ? AND used_at IS NULL AND expires_at > UTC_TIMESTAMP()');
    const now = new Date();
    const row = tokens.find((t) => t.id === p[0] && !t.used_at && t.expires_at > now);
    if (row) row.used_at = now;
    return [{ affectedRows: row ? 1 : 0 }, []];
  }
  if (s.startsWith('DELETE FROM auth_tokens WHERE user_id = ? AND used_at IS NULL AND id <> ?')) { tokens = tokens.filter((t) => !(t.user_id === p[0] && !t.used_at && t.id !== p[1])); return [{}, []]; }
  if (s.startsWith('INSERT INTO audit_logs')) { audits.push({ action: p[1], entity: p[3], user: p[4], prev: JSON.parse(p[5]), next: JSON.parse(p[6]) }); return [{}, []]; }
  if (s.startsWith('SELECT new_email FROM auth_tokens')) {
    assert.match(s, /expires_at > UTC_TIMESTAMP\(\)/);
    const t = tokens.filter((x) => x.user_id === p[0] && x.type === 'change_email' && !x.used_at && x.expires_at > new Date());
    return [t.length ? [{ new_email: t[t.length - 1].new_email }] : [], []];
  }
  if (s.startsWith('SELECT id, email, first_name, last_name, phone, role, email_verified')) return [users.filter((u) => u.id === p[0]), []];
  if (s.startsWith('UPDATE users SET first_name')) return [{}, []];
  return [[], []];
};
let txLog;
const pool = {
  query,
  getConnection: async () => {
    let snapshot;
    return {
      beginTransaction: async () => {
        snapshot = structuredClone({ users, tokens, audits });
        txLog.push('begin');
      },
      commit: async () => txLog.push('commit'),
      rollback: async () => {
        ({ users, tokens, audits } = snapshot);
        txLog.push('rollback');
      },
      release() {},
      query,
    };
  },
};
require.cache[require.resolve('../dist/db/database')] = { exports: { __esModule: true, default: pool } };
process.env.JWT_SECRET = 'email-change-local-memory-test-only';
process.env.EMAIL_DOMAIN_CHECK = 'off';
delete process.env.BREVO_API_KEY; delete process.env.SMTP_HOST;
const { authRouter } = require('../dist/routes/auth');
const { resetRateLimits } = require('../dist/services/rateLimit');

const HASH = bcrypt.hashSync('Clave1234', 4);
let server, base, logs, origWarn, origErr;
const sign = (id, role) => jwt.sign({ userId: id, role }, process.env.JWT_SECRET);
before(async () => {
  const app = express(); app.use(express.json()); app.use('/auth', authRouter);
  server = await new Promise((r) => { const s = app.listen(0, '127.0.0.1', () => r(s)); });
  base = 'http://127.0.0.1:' + server.address().port;
  origWarn = console.warn; origErr = console.error;
});
after(async () => { console.warn = origWarn; console.error = origErr; await new Promise((r) => server.close(r)); });
beforeEach(() => {
  users = [
    { id: 'c1', email: 'ana@example.invalid', password: HASH, first_name: 'Ana', last_name: 'Paz', phone: null, role: 'customer', email_verified: 1 },
    { id: 'c2', email: 'otro@example.invalid', password: HASH, first_name: 'Otro', last_name: 'X', phone: null, role: 'customer', email_verified: 1 },
    { id: 'a1', email: 'admin@example.invalid', password: HASH, first_name: 'Adm', last_name: 'X', phone: null, role: 'admin', email_verified: 1 },
  ];
  tokens = []; audits = []; q = []; txLog = []; failUpdate = false; logs = [];
  resetRateLimits();
  console.warn = (...a) => logs.push(a.join(' ')); console.error = (...a) => logs.push(a.join(' '));
});
const post = async (path, body, token) => {
  const res = await fetch(base + path, { method: 'POST', headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) }, body: JSON.stringify(body) });
  return { status: res.status, body: await res.json() };
};
const linkFrom = (to) => {
  const log = logs.find((l) => l.includes(`correo a ${to}`) && l.includes('/confirmar-email?token='));
  return log && log.match(/token=([a-f0-9]{64})/)[1];
};
const request = (body = { new_email: 'Nueva@Example.invalid', current_password: 'Clave1234' }, who = sign('c1', 'customer')) => post('/auth/email-change', body, who);

test('pedido válido: no cambia el email todavía, guarda sólo el hash y avisa a ambos correos', async () => {
  const r = await request();
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.data, { pending_email: 'nueva@example.invalid', expires_in_minutes: 60 });
  assert.equal(users[0].email, 'ana@example.invalid');
  assert.equal(tokens.length, 1);
  assert.equal(tokens[0].new_email, 'nueva@example.invalid');
  assert.equal(tokens[0].expires_at - tokens[0].created_at, 60 * 60_000);
  const raw = linkFrom('nueva@example.invalid');
  assert.ok(raw, 'el enlace va al correo nuevo');
  assert.notEqual(tokens[0].token_hash, raw, 'no se guarda el token en claro');
  assert.ok(logs.some((l) => l.includes('correo a ana@example.invalid') && l.includes('nueva@example.invalid')), 'aviso al correo actual');
  assert.ok(!logs.some((l) => l.includes('correo a ana@example.invalid') && l.includes('token=')), 'el aviso no lleva el enlace');
});

test('rechazos del pedido: sin sesión, contraseña incorrecta, mismo email, email ocupado, formato y personal', async () => {
  assert.equal((await request(undefined, null)).status, 401);
  const bad = await request({ new_email: 'n@example.invalid', current_password: 'otra1234' });
  assert.equal(bad.status, 400); assert.match(bad.body.error, /contraseña actual/);
  assert.equal((await request({ new_email: 'ANA@example.invalid', current_password: 'Clave1234' })).status, 400);
  const dup = await request({ new_email: 'otro@example.invalid', current_password: 'Clave1234' });
  assert.equal(dup.status, 409);
  assert.equal((await request({ new_email: 'no-es-email', current_password: 'Clave1234' })).status, 400);
  assert.equal((await request({ new_email: 'n2@example.invalid' })).status, 400);
  const staff = await request(undefined, sign('a1', 'admin'));
  assert.equal(staff.status, 403);
  assert.equal(tokens.length, 0);
});

test('un pedido nuevo reemplaza al anterior y el cupo frena los intentos repetidos', async () => {
  await request({ new_email: 'uno@example.invalid', current_password: 'Clave1234' });
  await request({ new_email: 'dos@example.invalid', current_password: 'Clave1234' });
  assert.deepEqual(tokens.map((t) => t.new_email), ['dos@example.invalid']);
  for (let i = 0; i < 3; i++) await request({ new_email: 'x@example.invalid', current_password: 'mal12345' });
  const limited = await request();
  assert.equal(limited.status, 429);
});

test('confirmación: aplica el cambio en una transacción, lo deja verificado, consume el enlace y audita', async () => {
  tokens.push({ id: 'old-reset', user_id: 'c1', token_hash: 'h', type: 'reset_password', new_email: null, expires_at: new Date(Date.now() + 1e6), used_at: null });
  await request();
  const raw = linkFrom('nueva@example.invalid');
  const r = await post('/auth/email-change/confirm', { token: raw });
  assert.equal(r.status, 200);
  assert.equal(r.body.data.email, 'nueva@example.invalid');
  assert.equal(users[0].email, 'nueva@example.invalid');
  assert.equal(users[0].email_verified, 1);
  assert.deepEqual(txLog, ['begin', 'commit']);
  assert.ok(!tokens.some((t) => t.id === 'old-reset'), 'se invalidan los enlaces pendientes del correo anterior');
  assert.deepEqual(audits, [{ action: 'user_email_change', entity: 'c1', user: 'c1', prev: { email: 'ana@example.invalid' }, next: { email: 'nueva@example.invalid' } }]);
  const again = await post('/auth/email-change/confirm', { token: raw });
  assert.equal(again.status, 400, 'el enlace es de un solo uso');
});

test('confirmación rechazada: token mal formado, vencido, o email tomado mientras tanto; sin cambios', async () => {
  assert.equal((await post('/auth/email-change/confirm', { token: 'abc' })).status, 400);
  await request();
  const raw = linkFrom('nueva@example.invalid');
  tokens[0].expires_at = new Date(Date.now() - 1000);
  assert.equal((await post('/auth/email-change/confirm', { token: raw })).status, 400);
  tokens[0].expires_at = new Date(Date.now() + 1e6);
  users[1].email = 'nueva@example.invalid';
  const taken = await post('/auth/email-change/confirm', { token: raw });
  assert.equal(taken.status, 409);
  assert.equal(users[0].email, 'ana@example.invalid');
  assert.deepEqual(txLog.slice(-2), ['begin', 'rollback']);
  users[1].email = 'otro@example.invalid'; failUpdate = true;
  assert.equal((await post('/auth/email-change/confirm', { token: raw })).status, 409, 'la clave única de la base también responde 409');
  assert.equal(audits.length, 0);
  assert.equal(tokens[0].used_at, null, 'el rollback conserva el enlace sin consumir');
});

test('GET /auth/me informa el email pendiente mientras el enlace está vigente', async () => {
  const me = async () => (await (await fetch(base + '/auth/me', { headers: { Authorization: 'Bearer ' + sign('c1', 'customer') } })).json()).data;
  assert.equal((await me()).pending_email, null);
  await request();
  assert.equal((await me()).pending_email, 'nueva@example.invalid');
  tokens[0].expires_at = new Date(Date.now() - 1000);
  assert.equal((await me()).pending_email, null);
});

test('PATCH /auth/me sin teléfono conserva el guardado; con teléfono lo actualiza', async () => {
  const patch = (body) => fetch(base + '/auth/me', { method: 'PATCH', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + sign('c1', 'customer') }, body: JSON.stringify(body) });
  await patch({ first_name: 'Ana', last_name: 'Paz' });
  let upd = q.filter((x) => x.sql.startsWith('UPDATE users SET first_name')).pop();
  assert.ok(!upd.sql.includes('phone'));
  await patch({ first_name: 'Ana', last_name: 'Paz', phone: '351 555' });
  upd = q.filter((x) => x.sql.startsWith('UPDATE users SET first_name')).pop();
  assert.deepEqual(upd.p, ['Ana', 'Paz', '351 555', 'c1']);
});

test('si el correo de confirmación no se puede enviar, se descarta el pedido y responde 503', async () => {
  const realFetch = global.fetch;
  process.env.BREVO_API_KEY = 'xkeysib-prueba-local';
  process.env.MAIL_FROM = 'Tele Import <ventas@example.invalid>';
  global.fetch = async (url, init) => String(url).startsWith(base) ? realFetch(url, init) : new Response('{"message":"error"}', { status: 500 });
  try {
    const r = await request();
    assert.equal(r.status, 503);
    assert.match(r.body.error, /No pudimos enviar/);
    assert.equal(tokens.length, 0, 'no queda un enlace pendiente');
    assert.equal(users[0].email, 'ana@example.invalid');
  } finally {
    global.fetch = realFetch; delete process.env.BREVO_API_KEY; delete process.env.MAIL_FROM;
  }
});

test('en producción, sin proveedor de correo el pedido se descarta y responde 503', async () => {
  process.env.NODE_ENV = 'production';
  try {
    const r = await request();
    assert.equal(r.status, 503);
    assert.equal(tokens.length, 0);
  } finally {
    delete process.env.NODE_ENV;
  }
});
