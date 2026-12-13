'use strict';
/** 工作台連結（唯讀）：金鑰只存雜湊、重新產生舊的失效、停用；workbenchTodo 不用登入但要金鑰，回跟推播一樣的待辦摘要 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { loadBackend } = require('./helpers/backend.js');

function fresh(day) {
  const b = loadBackend().setup();
  b.mock.state.clock.now = new Date(day + 'T09:00:00+08:00').getTime(); b.login();
  return b;
}
const todo = (b, key) => b.post({ action: 'workbenchTodo', params: { key } });

test('沒產生金鑰：workbenchTodo 一律 AUTH_FAILED（空的、亂打的都不行）', () => {
  const b = fresh('2026-12-13');
  for (const k of [undefined, '', 'a'.repeat(48), 'x']) {
    const r = todo(b, k);
    assert.equal(r.ok, false);
    assert.equal(r.error.code, 'AUTH_FAILED');
  }
});

test('產生金鑰：只存雜湊；用金鑰不用登入就能讀待辦摘要（件數、各行、今天），跟推播摘要一樣', () => {
  const b = fresh('2026-12-13');
  const W = b.ctx.FinWbLink;
  const key = W.generate(b.mock.state.clock.now);
  assert.match(key, /^[a-f0-9]{48}$/);
  const stored = JSON.stringify(b.mock.state.props);
  assert.ok(!stored.includes(key), 'Script Properties 裡不能有金鑰本身');
  const r = todo(b, key);
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.deepEqual(Object.keys(r.data).sort(), ['categoryChecks', 'count', 'lines', 'today']);
  assert.equal(r.data.categoryChecks, 0);
  const s = b.ctx.FinApi.pushSummary(b.ctx.FinApi.loadContext(b.mock.state.clock.now));
  assert.equal(r.data.count, s.count);
  assert.deepEqual(r.data.lines, JSON.parse(JSON.stringify(s.lines)));
  assert.equal(r.data.today, '2026-12-13');
  assert.equal(r.session, undefined, '不會發工作階段');
});

test('重新產生：舊金鑰立刻失效、新的可用；停用後都不行', () => {
  const b = fresh('2026-12-13');
  const W = b.ctx.FinWbLink;
  const k1 = W.generate(b.mock.state.clock.now);
  const k2 = W.generate(b.mock.state.clock.now);
  assert.notEqual(k1, k2);
  assert.equal(todo(b, k1).ok, false);
  assert.equal(todo(b, k2).ok, true);
  assert.equal(W.status().enabled, true);
  W.disable();
  assert.equal(W.status().enabled, false);
  assert.equal(todo(b, k2).ok, false);
});

test('有分類待確認的交易時：摘要裡看得到件數（工作台會拿到同一份）', () => {
  const b = fresh('2026-12-13');
  const key = b.ctx.FinWbLink.generate(b.mock.state.clock.now);
  const before = todo(b, key).data.count;
  const acct = b.call('upsertAccount', { account: { name: '乙銀活存', type: '銀行', defaultSymbol: 'TWD', institution: '乙銀' } }).data.account.id;
  const cat = b.call('bootstrap').data.categories.find((c) => c.name === '午餐' && c.type === '支出').id;
  assert.ok(b.call('addTransaction', { tx: { type: '調整', date: '2026-12-01', dstAccount: acct, dstSymbol: 'TWD', dstQty: 10000 } }).ok);
  const tx = b.call('addTransaction', { tx: { type: '支出', date: '2026-12-13', srcAccount: acct, srcSymbol: 'TWD', srcQty: 100, categoryId: cat, note: '分類待確認；補登' } });
  assert.ok(tx.ok, JSON.stringify(tx));
  const after = todo(b, key).data;
  assert.equal(after.count, before + 1);
  assert.equal(after.categoryChecks, 1, '工作台用這個數字決定要不要顯示財務待辦卡');
  assert.ok(after.lines.some((l) => /分類待確認 1 筆/.test(l)), JSON.stringify(after.lines));
});
