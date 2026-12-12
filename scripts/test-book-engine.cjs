const test = require('node:test');
const assert = require('node:assert/strict');
const ts = require('typescript');
const fs = require('node:fs');
const vm = require('node:vm');
const source = fs.readFileSync('lib/kdp/bookEngine.ts', 'utf8');
const js = ts.transpile(source, { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 });
const loaded = { exports: {} };
vm.runInNewContext(js, { module: loaded, exports: loaded.exports });
const { buildLowContentBook } = loaded.exports;
test('low-content draft uses only provided category and inventory facts', () => {
  const book = buildLowContentBook('ornament_checklist', [{ title: '2004 Snowflake Ornament', category: 'Ornaments', sku: 'A1' }]);
  assert.equal(book.status, 'review_draft');
  assert.equal(book.uploadToKdp, false);
  assert.match(book.manuscript, /2004 Snowflake Ornament/);
  assert.match(book.manuscript, /Ornaments/);
  assert.doesNotMatch(book.manuscript, /Hallmark/);
  assert.equal(buildLowContentBook('inventory_tracker', []).categories.length, 0);
});
