'use strict';
/** 持倉每一檔的報酬率文字：損益 ÷ 成本 */
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const load = () => import(pathToFileURL(path.join(__dirname, '..', 'docs', 'js', 'retcalc.js')).href);

test('retPct：損益 ÷ 成本，兩位小數，正的帶 +、負的帶 -', async () => {
  const { retPct } = await load();
  assert.equal(retPct(1923, 10000), '+19.23%'); // 損益 1,923 ÷ 成本 10,000 → 19.23%
  assert.equal(retPct(-3136, 20000), '-15.68%');
  assert.equal(retPct(0, 1000), '0.00%');
  assert.equal(retPct(-0.001, 1000), '0.00%'); // 四捨五入後是 0，不要出現「-0.00%」
});

test('retPct：沒有成本或數字不合理就不顯示', async () => {
  const { retPct } = await load();
  assert.equal(retPct(100, 0), '');
  assert.equal(retPct(100, -5), '');
  assert.equal(retPct(NaN, 100), '');
  assert.equal(retPct(100, undefined), '');
});
