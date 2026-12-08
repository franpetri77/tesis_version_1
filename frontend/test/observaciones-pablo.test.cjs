// Observaciones de prueba de Pablo (07/12/2026): validación de direcciones y
// destino de los botones del banner del catálogo.
// node --test test/observaciones-pablo.test.cjs   (desde frontend/)
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');
const ts = require('typescript');
function load(rel) {
  const file = path.join(__dirname, '../src', rel);
  const js = ts.transpileModule(fs.readFileSync(file, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } }).outputText;
  const mod = new Module(file); mod.filename = file; mod._compile(js, file); return mod.exports;
}
const { addressError, normalizePostalCode, PROVINCES } = load('lib/address.ts');
const { isCurrentPage } = load('lib/currentPage.ts');

const ok = { street: 'Av. Colón', number: '1234', city: 'Córdoba', province: 'Córdoba', postal_code: '5000' };

test('P5: direcciones válidas', () => {
  assert.equal(addressError(ok), null);
  assert.equal(addressError({ ...ok, postal_code: 'x5000 abc' }), null);
  assert.equal(addressError({ ...ok, city: "San Martín de los Andes", province: 'Neuquén' }), null);
  assert.equal(normalizePostalCode('x5000 abc'), 'X5000ABC');
  assert.equal(PROVINCES.length, 24);
});

test('P5: ciudad con números, código postal o provincia inválidos', () => {
  assert.match(addressError({ ...ok, city: '1234' }), /ciudad/);
  assert.match(addressError({ ...ok, postal_code: '50' }), /código postal/);
  assert.match(addressError({ ...ok, postal_code: 'ABCD' }), /código postal/);
  assert.match(addressError({ ...ok, province: 'Otra' }), /provincia/);
  assert.match(addressError({ ...ok, number: '' }), /Completá/);
});

test('P2: el botón del banner reconoce la página abierta', () => {
  assert.equal(isCurrentPage('/catalogo', '/catalogo', ''), true);
  assert.equal(isCurrentPage('/catalogo?destacados=true', '/catalogo', 'destacados=true'), true);
  assert.equal(isCurrentPage('/catalogo?destacados=true', '/catalogo', ''), false);
  assert.equal(isCurrentPage('/catalogo', '/catalogo', 'categoria=gaming'), false);
  assert.equal(isCurrentPage('/catalogo', '/catalogo', 'pagina=3'), false, 'desde otra página vuelve a la primera');
  assert.equal(isCurrentPage('/presupuesto', '/catalogo', ''), false);
});
