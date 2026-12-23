'use strict';
/** 待確認「一次確認多筆」與「略過可以還原」 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { loadBackend } = require('./helpers/backend.js');

function setup() {
  const b = loadBackend().setup();
  const ok = (r) => { assert.ok(r.ok, JSON.stringify(r)); return r.data; };
  const run = (day) => { b.mock.state.clock.now = new Date(day + 'T09:00:00+08:00').getTime(); b.login(); return ok(b.call('runRecurringScheduler', {})); };
  b.mock.state.clock.now = new Date('2026-12-01T09:00:00+08:00').getTime(); b.login();
  const acct = (name, type = '銀行') => ok(b.call('upsertAccount', { account: { name, type, defaultSymbol: 'TWD' } })).account.id;
  const bank = acct('甲銀'), save = acct('乙銀');
  const cat = (n) => b.call('bootstrap').data.categories.find((c) => c.name === n).id;
  const rule = (name, extra) => ok(b.call('upsertRecurring', { recurring: Object.assign({ name, freq: '每月', days: [10], holiday: '不調整', startDate: '2026-12-02', type: '支出', mode: '提醒確認',
    srcAccount: bank, srcSymbol: 'TWD', srcQty: 500, categoryId: cat('早餐') }, extra) })).recurring;
  const income = (name, extra) => rule(name, Object.assign({ type: '收入', srcAccount: '', srcSymbol: '', srcQty: null, dstAccount: bank, dstSymbol: 'TWD', dstQty: 300, categoryId: cat('薪資') }, extra));
  const pend = (name) => b.call('bootstrap').data.pendingConfirmations.find((t) => t.templateName === name);
  const item = (t) => ({ id: t.id, updatedAt: t.updatedAt });
  const bal = (id) => (b.call('bootstrap').data.balances.find((x) => x.accountId === id) || { qty: 0 }).qty;
  return { b, ok, run, bank, save, rule, income, pend, item, bal };
}

test('一次確認多筆：照原本金額入帳、連帶「確認後轉到」；重送不會重複；金額不固定的不能勾', () => {
  const s = setup();
  s.rule('房租'); s.income('利息', { confirmTransferTo: s.save }); s.rule('電話費', { srcQty: null });
  s.rule('電費', { monthEstimates: '12月:900' }); s.rule('月票', { freq: '每N天', days: '30', anchor: '實際日期', startDate: '2026-12-10' });
  s.run('2026-12-10');
  const names = ['房租', '利息', '電話費', '電費', '月票'];
  assert.deepEqual(names.map((n) => s.pend(n).batchable), [true, true, false, false, false]);
  const params = { items: [s.item(s.pend('房租')), s.item(s.pend('利息'))], requestId: 'batch-1' };
  const r = s.ok(s.b.call('confirmPendingBatch', params));
  assert.deepEqual([r.count, r.transfers, r.transactions.length], [2, 1, 3]);
  assert.deepEqual([s.bal(s.bank), s.bal(s.save)], [-500, 300], '房租 -500；利息 300 進來又轉走');
  s.ok(s.b.call('confirmPendingBatch', params));
  assert.deepEqual([s.bal(s.bank), s.bal(s.save)], [-500, 300], '同一個請求重送不會再記一次');
  const no = s.b.call('confirmPendingBatch', { items: [s.item(s.pend('電費'))] });
  assert.match(no.error.message, /「電費」每個月金額不同/);
});

test('一次確認多筆：有一筆已被處理或改過，就全部不確認', () => {
  const s = setup();
  s.rule('房租'); s.rule('網路費'); s.run('2026-12-10');
  const a = s.pend('房租'), c = s.pend('網路費');
  let r = s.b.call('confirmPendingBatch', { items: [s.item(a), { id: c.id, updatedAt: '2020-01-01 00:00:00' }] });
  assert.equal(r.error.code, 'CONFLICT');
  s.ok(s.b.call('skipPending', { id: c.id }));
  r = s.b.call('confirmPendingBatch', { items: [s.item(a), s.item(c)] });
  assert.equal(r.error.code, 'BAD_STATE'); assert.match(r.error.message, /「網路費」已經處理過了，所以這次都沒有確認/);
  assert.ok(s.pend('房租'), '房租還在待確認'); assert.equal(s.bal(s.bank), 0);
});

test('略過可以還原成待確認：排程不會多產生；狀態不對或被改過會擋', () => {
  const s = setup();
  s.rule('房租'); s.run('2026-12-10');
  const p = s.pend('房租'), sk = s.ok(s.b.call('skipPending', { id: p.id }));
  assert.equal(s.pend('房租'), undefined);
  assert.equal(s.b.call('unskipPending', { id: p.id, expectedUpdatedAt: 'x' }).error.code, 'CONFLICT');
  s.ok(s.b.call('unskipPending', { id: p.id, expectedUpdatedAt: sk.updatedAt }));
  assert.equal(s.pend('房租').id, p.id);
  assert.equal(s.b.call('unskipPending', { id: p.id, expectedUpdatedAt: sk.updatedAt }).error.code, 'BAD_STATE');
  assert.equal(s.run('2026-12-11').created, 0);
  s.ok(s.b.call('confirmPendingBatch', { items: [s.item(s.pend('房租'))] })); assert.equal(s.bal(s.bank), -500);
});

test('從實際付款日起算的：略過後下一期已經產生，就不能再還原（不會變成兩筆）', () => {
  const s = setup();
  s.rule('月票', { freq: '每N天', days: '5', anchor: '實際日期', startDate: '2026-12-10' });
  s.run('2026-12-10');
  const p = s.pend('月票'), sk = s.ok(s.b.call('skipPending', { id: p.id }));
  s.run('2026-12-15'); assert.ok(s.pend('月票'));
  const r = s.b.call('unskipPending', { id: p.id, expectedUpdatedAt: sk.updatedAt });
  assert.equal(r.error.code, 'BAD_STATE'); assert.match(r.error.message, /下一期（2026-12-15）已經產生/);
});

test('新增分類重名：那一個是停用的，錯誤訊息會說可以重新啟用', () => {
  const { b, ok } = setup();
  const c = ok(b.call('upsertCategory', { category: { name: '寵物', type: '支出' } })).category;
  const again = () => b.call('upsertCategory', { category: { name: '寵物', type: '支出' } }).error.message;
  assert.equal(again(), '同一層已經有「寵物」');
  ok(b.call('setCategoryActive', { id: c.id, active: false }));
  assert.match(again(), /停用中；到「設定 → 分類管理」/);
});
