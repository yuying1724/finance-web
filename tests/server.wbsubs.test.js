'use strict';
/** 工作台連結：訂閱清單（workbenchSubscriptions）。訂閱的正本在財務的「定期」，工作台用同一把金鑰唯讀拿來顯示和提醒。 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { loadBackend } = require('./helpers/backend.js');

function setup(day) {
  const b = loadBackend().setup();
  b.mock.state.clock.now = new Date(day + 'T09:00:00+08:00').getTime(); b.login();
  const acct = (name, type, sym = 'TWD') => b.call('upsertAccount', { account: { name, type, defaultSymbol: sym, institution: name } }).data.account.id;
  const boot = () => b.call('bootstrap').data;
  const catId = (name) => boot().categories.find((c) => c.name === name && c.type === '支出').id;
  const newCat = (name, parentId) => { const r = b.call('upsertCategory', { category: { type: '支出', parentId: parentId || '', name } }); assert.ok(r.ok, JSON.stringify(r)); return r.data.category.id; };
  const rec = (o) => { const r = b.call('upsertRecurring', { recurring: Object.assign({ holiday: '不調整', type: '支出', mode: '自動入帳' }, o) }); assert.ok(r.ok, JSON.stringify(r)); return r.data.recurring.id; };
  return { b, acct, catId, newCat, rec };
}
const subs = (b, key) => b.post({ action: 'workbenchSubscriptions', params: { key } });

test('沒有金鑰或金鑰不對：AUTH_FAILED，不會發工作階段', () => {
  const { b } = setup('2026-12-13');
  for (const k of [undefined, '', 'a'.repeat(48)]) {
    const r = subs(b, k);
    assert.equal(r.ok, false);
    assert.equal(r.error.code, 'AUTH_FAILED');
  }
  b.ctx.FinWbLink.generate(b.mock.state.clock.now);
  assert.equal(subs(b, 'b'.repeat(48)).ok, false);
});

test('只列分類（或上層分類）有「訂閱」的支出定期；下次日期、每月金額、扣款帳戶名稱、已付總額', () => {
  const { b, acct, catId, newCat, rec } = setup('2026-12-13');
  const key = b.ctx.FinWbLink.generate(b.mock.state.clock.now);
  const bank = acct('甲銀活存', '銀行');
  const top = newCat('訂閱服務');
  const ai = newCat('AI工具', top);
  const video = newCat('影音', top);
  rec({ name: '房租', freq: '每月', days: [5], startDate: '2026-01-05', srcAccount: bank, srcSymbol: 'TWD', srcQty: 20000, categoryId: catId('房租房貸') });
  const music = rec({ name: '音樂串流', freq: '每月', days: [20], startDate: '2026-11-20', srcAccount: bank, srcSymbol: 'TWD', srcQty: 149, categoryId: video });
  const cloud = rec({ name: '雲端空間年費', freq: '每年', days: [1], startDate: '2027-03-01', srcAccount: bank, srcSymbol: 'TWD', srcQty: 1200, categoryId: ai, mode: '提醒確認' });
  // 跑排程讓 11/20 那期入帳
  assert.ok(b.call('runRecurringScheduler', {}).ok);
  const r = subs(b, key);
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.session, undefined);
  const d = r.data;
  assert.equal(d.today, '2026-12-13');
  assert.deepEqual(d.items.map((x) => x.name).sort(), ['雲端空間年費', '音樂串流'], '房租不是訂閱');
  const m = d.items.find((x) => x.id === music);
  assert.equal(m.category, '訂閱服務>影音');
  assert.equal(m.account, '甲銀活存');
  assert.equal(m.canceled, false);
  assert.equal(m.nextDate, '2026-12-20');
  assert.equal(m.monthlyBase, 149);
  assert.equal(m.paidCount, 1, JSON.stringify(m));
  assert.equal(m.paidBase, 149);
  assert.equal(m.lastPaid, '2026-11-20');
  const c = d.items.find((x) => x.id === cloud);
  assert.equal(c.monthlyBase, 100, '年費 1200 → 每月 100');
  assert.equal(c.nextDate, '2027-03-01');
  assert.equal(c.paidCount, 0);
  assert.ok(!('srcAccount' in m) && !('categoryId' in m), '只回名稱，不回內部 ID 欄位');
});

test('停用或結束日已過的訂閱：canceled，沒有下次日期，每月金額算 0', () => {
  const { b, acct, newCat, rec } = setup('2026-12-13');
  const key = b.ctx.FinWbLink.generate(b.mock.state.clock.now);
  const bank = acct('甲銀活存', '銀行');
  const cat = newCat('遊戲訂閱');
  const off = rec({ name: '舊影音', freq: '每月', days: [1], startDate: '2026-01-01', srcAccount: bank, srcSymbol: 'TWD', srcQty: 270, categoryId: cat });
  const ended = rec({ name: '短期方案', freq: '每月', days: [1], startDate: '2026-01-01', endDate: '2026-06-30', srcAccount: bank, srcSymbol: 'TWD', srcQty: 99, categoryId: cat });
  assert.ok(b.call('setRecurringActive', { id: off, active: false }).ok);
  const items = subs(b, key).data.items;
  for (const id of [off, ended]) {
    const x = items.find((i) => i.id === id);
    assert.equal(x.canceled, true, id);
    assert.equal(x.nextDate, '');
    assert.equal(x.monthlyBase, 0);
  }
});

test('外幣訂閱用目前匯率換成台幣；沒有範本的訂閱類交易列在 untemplated 給搬資料比對', () => {
  const { b, acct, newCat, rec } = setup('2026-12-13');
  const key = b.ctx.FinWbLink.generate(b.mock.state.clock.now);
  const bank = acct('甲銀活存', '銀行'), usd = acct('美元帳戶', '銀行', 'USD');
  const cat = newCat('訂閱服務');
  assert.ok(b.call('addTransaction', { tx: { type: '調整', date: '2026-10-01', dstAccount: usd, dstSymbol: 'USD', dstQty: 500 } }).ok);
  assert.ok(b.call('addTransaction', { tx: { type: '調整', date: '2026-10-01', dstAccount: bank, dstSymbol: 'TWD', dstQty: 50000 } }).ok);
  rec({ name: 'AI 助理', freq: '每月', days: [15], startDate: '2027-01-15', srcAccount: usd, srcSymbol: 'USD', srcQty: 20, categoryId: cat });
  const sh = b.ss.sheet('價格');
  const header = sh.dump()[0];
  const col = (n) => header.indexOf(n) + 1;
  const rowOf = (sym) => sh.dump().findIndex((r) => r[col('標的代號') - 1] === sym) + 1;
  sh.poke(rowOf('USD'), col('上次有效價'), 32);
  assert.ok(b.call('addTransaction', { tx: { type: '支出', date: '2026-11-03', srcAccount: bank, srcSymbol: 'TWD', srcQty: 90, categoryId: cat, merchant: '影片平台' } }).ok);
  assert.ok(b.call('addTransaction', { tx: { type: '支出', date: '2026-12-03', srcAccount: bank, srcSymbol: 'TWD', srcQty: 99, categoryId: cat, merchant: '影片平台' } }).ok);
  const d = subs(b, key).data;
  const ai = d.items.find((x) => x.name === 'AI 助理');
  assert.equal(ai.symbol, 'USD');
  assert.equal(ai.amount, 20);
  assert.equal(ai.monthlyBase, 640);
  assert.equal(d.untemplated.length, 1, JSON.stringify(d.untemplated));
  assert.deepEqual({ ...d.untemplated[0] }, { name: '影片平台', category: '訂閱服務', count: 2, lastDate: '2026-12-03', amount: 99, symbol: 'TWD' });
});
