// node --test test/user-delete.test.cjs (después de npm run build).
// Baja de usuarios desde el panel: con pedidos en curso se rechaza; sin
// historial se borra; con historial se anonimiza y se conservan los registros.
const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const jwt = require('jsonwebtoken');

const N = (s) => s.replace(/\s+/g, ' ').trim();
let q, user, counts, txLog;
const query = async (sql, p = []) => {
  const s = N(sql);
  if (s.includes('AS panel_role')) return [p[0] === 'u-admin' ? [{ panel_role: 'admin' }] : [], []];
  q.push({ sql: s, p });
  if (s.startsWith("SELECT id FROM users WHERE role = 'admin' FOR UPDATE")) return [[{ id: 'u-admin' }, { id: 'a2' }], []];
  if (s.startsWith('SELECT id, email, role FROM users WHERE id = ? FOR UPDATE')) return [user && p[0] === user.id ? [user] : [], []];
  if (s.includes('FROM orders WHERE user_id = ? AND status IN')) return [[{ n: counts.active }], []];
  if (s.includes('FROM product_reviews WHERE user_id = ?')) return [[{ n: counts.history }], []];
  return [{ affectedRows: 1 }, []];
};
const pool = {
  query,
  getConnection: async () => ({ beginTransaction: async () => txLog.push('begin'), commit: async () => txLog.push('commit'),
    rollback: async () => txLog.push('rollback'), release() {}, query }),
};
require.cache[require.resolve('../dist/db/database')] = { exports: { __esModule: true, default: pool } };
process.env.JWT_SECRET = 'user-delete-local-memory-test-only';
const { adminRouter } = require('../dist/routes/admin');

let server, base;
const admin = jwt.sign({ userId: 'u-admin', role: 'admin' }, process.env.JWT_SECRET);
before(async () => {
  const app = express(); app.use(express.json()); app.use('/admin', adminRouter);
  server = await new Promise((r) => { const s = app.listen(0, '127.0.0.1', () => r(s)); });
  base = 'http://127.0.0.1:' + server.address().port;
});
after(async () => { await new Promise((r) => server.close(r)); });
beforeEach(() => { q = []; txLog = []; user = { id: 'c1', email: 'ana@example.invalid', role: 'customer' }; counts = { active: 0, history: 0 }; });
const del = async (id) => { const r = await fetch(base + '/admin/users/' + id, { method: 'DELETE', headers: { Authorization: 'Bearer ' + admin } }); return { status: r.status, body: await r.json() }; };
const ran = (prefix) => q.some((x) => x.sql.startsWith(prefix));

test('con un pedido en curso (por ejemplo, enviado) la baja se rechaza con un motivo claro y sin cambios', async () => {
  counts.active = 1;
  const r = await del('c1');
  assert.equal(r.status, 409);
  assert.match(r.body.error, /pedido en curso/);
  assert.ok(!ran('DELETE FROM users') && !ran('UPDATE users SET email'));
  assert.deepEqual(txLog, ['begin', 'rollback']);
  const sql = q.find((x) => x.sql.includes('AND status IN')).sql;
  for (const s of ['pending', 'paid', 'processing', 'ready_to_ship', 'shipped']) assert.match(sql, new RegExp(`'${s}'`));
  assert.doesNotMatch(sql, /'cancelled'|'delivered'|'refunded'/);
});

test('sin historial, la cuenta se borra y queda auditada', async () => {
  const r = await del('c1');
  assert.equal(r.status, 200); assert.equal(r.body.mode, 'deleted');
  assert.ok(ran('DELETE FROM users WHERE id = ?'));
  const audit = q.find((x) => x.sql.startsWith('INSERT INTO audit_logs'));
  assert.equal(audit.p[1], 'user_delete');
  assert.deepEqual(JSON.parse(audit.p[6]), { modo: 'eliminado' });
});

test('con pedidos terminados (cancelados, entregados) u otro historial, la cuenta se anonimiza y los registros se conservan', async () => {
  counts.history = 3;
  const r = await del('c1');
  assert.equal(r.status, 200); assert.equal(r.body.mode, 'anonymized');
  assert.ok(!ran('DELETE FROM users'));
  const upd = q.find((x) => x.sql.startsWith('UPDATE users SET email = ?'));
  assert.equal(upd.p[0], 'baja-c1@usuario-eliminado.invalid');
  assert.match(upd.p[1], /^\$2[aby]\$10\$/, 'contraseña reemplazada por un hash inutilizable');
  assert.match(upd.sql, /deleted_at = NOW\(\)/);
  assert.match(upd.sql, /phone = NULL/);
  for (const t of ['addresses', 'auth_tokens', 'notifications']) assert.ok(ran(`DELETE FROM ${t} WHERE user_id = ?`), t);
  assert.ok(!ran('DELETE FROM orders') && !ran('DELETE FROM product_reviews'));
  const audit = q.find((x) => x.sql.startsWith('INSERT INTO audit_logs'));
  assert.deepEqual(JSON.parse(audit.p[6]), { modo: 'anonimizado' });
});

test('el listado del panel no muestra cuentas dadas de baja e informa si el correo está verificado', async () => {
  await fetch(base + '/admin/users', { headers: { Authorization: 'Bearer ' + admin } });
  const sel = q.find((x) => x.sql.includes('FROM users WHERE deleted_at IS NULL'));
  assert.ok(sel); assert.match(sel.sql, /email_verified/);
});
