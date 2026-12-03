const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');
const ts = require('typescript');
const file = path.join(__dirname, '../src/lib/utils/format.ts');
const js = ts.transpileModule(fs.readFileSync(file, 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
}).outputText;
const mod = new Module(file); mod.filename = file; mod._compile(js, file);
const { formatDate, formatDateTime, parseServerDate, storeDay } = mod.exports;

test('D07: una fecha DATETIME sin zona es UTC y se muestra en hora de Córdoba', () => {
  assert.equal(parseServerDate('2026-08-11 01:00:00').toISOString(), '2026-08-11T01:00:00.000Z');
  assert.match(formatDateTime('2026-08-11 01:00:00'), /^10\/08\/2026,? /);
  assert.equal(formatDate('2026-08-11 01:00:00'), '10 de agosto de 2026');
  assert.equal(formatDate('2026-08-11 03:00:00'), '11 de agosto de 2026');
});

test('D07: una fecha ISO con zona se respeta', () => {
  assert.equal(parseServerDate('2026-08-11T01:00:00.000Z').toISOString(), '2026-08-11T01:00:00.000Z');
  assert.equal(parseServerDate('2026-08-10T22:00:00-03:00').toISOString(), '2026-08-11T01:00:00.000Z');
});

test('D07: el día de la tienda es el de Córdoba también de noche y a fin de mes', () => {
  assert.equal(storeDay(new Date('2026-12-01T01:30:00Z')), '2026-11-30');
  assert.equal(storeDay(new Date('2026-12-01T03:00:00Z')), '2026-12-01');
});
