'use strict';
/** 持倉每一檔的報酬率文字：損益 ÷ 成本 */
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

const load = () => import(path.join(__dirname, '..', 'docs', 'js', 'retcalc.js'));

test('retPct：損益 ÷ 成本，兩位小數，正的帶 +、負的帶 -', async () => {
  const { retPct } = await load();
  assert.equal(retPct(114065, 593206), '+19.23%'); // 券商 app：均價 49.95 × 11,876 股，損益 114,065 → 19.23%
  assert.equal(retPct(-43734, 278941), '-15.68%');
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
