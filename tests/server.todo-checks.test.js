'use strict';
/** 待辦「要核對」：備註開頭「分類待確認」的交易，推播摘要也會提醒；還沒對帳的信用卡不列 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { loadBackend } = require('./helpers/backend.js');

function setup() {
  const b = loadBackend().setup();
  b.mock.state.clock.now = new Date('2026-10-15T09:00:00+08:00').getTime(); b.login();
  const ok = (r) => { assert.ok(r.ok, JSON.stringify(r)); return r.data; };
  const acct = (name, type) => ok(b.call('upsertAccount', { account: { name, type, defaultSymbol: 'TWD', institution: name } })).account.id;
  const cats = b.call('bootstrap').data.categories;
  const food = cats.find((c) => c.name === '午餐' && c.type === '支出').id;
  const add = (tx) => ok(b.call('addTransaction', { tx })).tx;
  return { b, ok, acct, food, cats, add };
}

test('還沒對帳的信用卡：不列在待辦資料（bootstrap 沒有 cardReconDue），也不進推播摘要；對帳畫面照舊看得到', () => {
  const { b, ok, acct, food, add } = setup();
  const bank = acct('銀行', '銀行'), C = acct('乙銀卡', '信用卡');
  ok(b.call('upsertCardSettings', { card: { accountId: C, statementDay: 12, dueDay: 28, limit: 100000, payAccountId: bank } }));
  add({ type: '調整', date: '2026-08-01', dstAccount: bank, dstSymbol: 'TWD', dstQty: 100000 });
  add({ type: '支出', date: '2026-09-25', srcAccount: C, srcSymbol: 'TWD', srcQty: 700, categoryId: food });
  const boot = b.call('bootstrap').data;
  assert.equal('cardReconDue' in boot, false);
  const s = b.ctx.FinApi.pushSummary(b.ctx.FinApi.loadContext(b.state.clock.now));
  assert.ok(!s.lines.some((l) => /還沒對帳/.test(l)), JSON.stringify(s.lines));
  assert.equal(s.categoryChecks, 0);
  const recon = ok(b.call('getCardRecon', { accountId: C, closeDate: '' }));
  assert.equal(recon.total, 700, '信用卡對帳畫面照舊');
  assert.equal(recon.bankAmount, null);
});

test('分類待確認：列出備註開頭寫「分類待確認」的有效交易；按沒問題只拿掉那幾個字；作廢的不列；版本不對要擋', () => {
  const { b, ok, acct, food, cats, add } = setup();
  const bank = acct('銀行', '銀行');
  add({ type: '調整', date: '2026-08-01', dstAccount: bank, dstSymbol: 'TWD', dstQty: 100000 });
  const t1 = add({ type: '支出', date: '2026-10-01', srcAccount: bank, srcSymbol: 'TWD', srcQty: 77, categoryId: food, merchant: '7-ELEVEN', note: '分類待確認；網銀未出帳補登：統一超商' });
  const t2 = add({ type: '支出', date: '2026-10-03', srcAccount: bank, srcSymbol: 'TWD', srcQty: 89, categoryId: food, note: '分類待確認' });
  const t3 = add({ type: '支出', date: '2026-10-02', srcAccount: bank, srcSymbol: 'TWD', srcQty: 50, categoryId: food, note: '早餐（分類待確認）' }); // 不是開頭，不算
  const t4 = add({ type: '支出', date: '2026-10-04', srcAccount: bank, srcSymbol: 'TWD', srcQty: 10, categoryId: food, note: '分類待確認; 之後作廢' });
  ok(b.call('voidTransaction', { id: t4.id, expectedUpdatedAt: t4.updatedAt }));

  let list = b.call('bootstrap').data.categoryChecks;
  assert.deepEqual(list.map((t) => t.id), [t2.id, t1.id], '新到舊；作廢和備註中間才寫的不算');
  assert.ok(!list.some((t) => t.id === t3.id));

  // 版本不對
  assert.equal(b.call('clearCategoryCheck', { id: t1.id, expectedUpdatedAt: '2000-01-01 00:00:00' }).error.code, 'CONFLICT');

  b.mock.state.clock.now += 60000;
  const r = ok(b.call('clearCategoryCheck', { id: t1.id, expectedUpdatedAt: t1.updatedAt }));
  assert.equal(r.tx.note, '網銀未出帳補登：統一超商');
  assert.equal(r.tx.categoryId, food, '分類不動');
  const r2 = ok(b.call('clearCategoryCheck', { id: t2.id, expectedUpdatedAt: t2.updatedAt }));
  assert.equal(r2.tx.note, '');
  list = b.call('bootstrap').data.categoryChecks;
  assert.deepEqual(list, []);
  const saved = b.call('listTransactions', {}).data;
  const rows = saved.items || saved.transactions || saved;
  const s1 = rows.find((t) => t.id === t1.id);
  assert.equal(s1.note, '網銀未出帳補登：統一超商');
  assert.equal(Number(s1.srcQty), 77);
  // 已經沒有前綴的再按一次：不改
  const again = ok(b.call('clearCategoryCheck', { id: t1.id, expectedUpdatedAt: r.tx.updatedAt }));
  assert.equal(again.unchanged, true);
  assert.ok(cats.length > 0);
});

test('推播摘要：分類待確認會提醒（不管幾筆算 1 件）；還沒對帳的卡不提醒', () => {
  const { b, ok, acct, food, add } = setup();
  const bank = acct('銀行', '銀行'), C = acct('乙銀卡', '信用卡');
  ok(b.call('upsertCardSettings', { card: { accountId: C, statementDay: 12, dueDay: 28, limit: 100000, payAccountId: bank } }));
  add({ type: '調整', date: '2026-08-01', dstAccount: bank, dstSymbol: 'TWD', dstQty: 100000 });
  add({ type: '支出', date: '2026-09-25', srcAccount: C, srcSymbol: 'TWD', srcQty: 700, categoryId: food });
  const s0 = b.ctx.FinApi.pushSummary(b.ctx.FinApi.loadContext(b.state.clock.now));
  add({ type: '支出', date: '2026-10-01', srcAccount: bank, srcSymbol: 'TWD', srcQty: 77, categoryId: food, note: '分類待確認；A' });
  add({ type: '支出', date: '2026-10-02', srcAccount: bank, srcSymbol: 'TWD', srcQty: 78, categoryId: food, note: '分類待確認；B' });
  const s = b.ctx.FinApi.pushSummary(b.ctx.FinApi.loadContext(b.state.clock.now));
  assert.ok(!s.lines.some((l) => /還沒對帳/.test(l)), JSON.stringify(s.lines));
  assert.ok(s.lines.includes('• 分類待確認 2 筆'), JSON.stringify(s.lines));
  assert.equal(s.categoryChecks, 2);
  assert.equal(s.count, s0.count + 1, JSON.stringify(s));
});

test('0.9.95 的一次性整理入口已經拿掉：不用登入的 categoryCleanupOnce 現在是不支援的操作', () => {
  const { b } = setup();
  const r = b.post({ action: 'categoryCleanupOnce', params: { dryRun: true } });
  assert.equal(r.ok, false);
  assert.equal(r.error.code, 'BAD_ACTION');
  assert.equal(typeof b.ctx.FinApi.categoryCleanup, 'undefined');
  assert.equal(typeof b.ctx.restoreCategoryCleanup, 'undefined');
});
