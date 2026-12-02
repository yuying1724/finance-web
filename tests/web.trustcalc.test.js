'use strict';
/** 員工持股信託的計算：累計提存（公提／自提）、各月買入、網銀對帳、每月確認的成交金額 */
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

const load = () => import(path.join(__dirname, '..', 'docs', 'js', 'trustcalc.js'));

// 跟實際帳戶同樣的形狀（A056 持股信託）：開帳＋2026/10、11 月
const TXS = [
  { id: 'T1', date: '2026-10-10', type: '調整', dstAccount: 'A056', dstSymbol: 'TWD', dstQty: 193086, note: '開帳：持股信託累計提存（公提 97,000＋自提 96,086，截至 2026/10 網銀）', status: '有效' },
  { id: 'T2', date: '2026-10-10', type: '買入', srcAccount: 'A056', dstAccount: 'A056', srcSymbol: 'TWD', dstSymbol: '2881', srcQty: 202494, dstQty: 2503, amount: 202129, fee: 365, note: '開帳：持股信託累計 2,503 股', status: '有效' },
  { id: 'T3', date: '2026-06-15', type: '收入', dstAccount: 'A056', dstSymbol: 'TWD', dstQty: 6, categoryId: 'C057', note: '利息', status: '有效' },
  { id: 'T4', date: '2026-07-15', type: '股息', dstAccount: 'A056', dstSymbol: 'TWD', dstQty: 9755, relatedSymbol: '2881', note: '股利', status: '有效' },
  { id: 'T5', date: '2026-10-15', type: '轉帳', srcAccount: 'A002', dstAccount: 'A056', srcSymbol: 'TWD', dstSymbol: 'TWD', srcQty: 3000, dstQty: 3000, status: '有效' },
  { id: 'T6', date: '2026-10-15', type: '收入', dstAccount: 'A056', dstSymbol: 'TWD', dstQty: 3000, categoryId: 'C056', status: '有效' },
  { id: 'T7', date: '2026-10-15', type: '買入', srcAccount: 'A056', dstAccount: 'A056', srcSymbol: 'TWD', dstSymbol: '2881', srcQty: 6067, dstQty: 38, amount: 6001, fee: 66, status: '有效' },
  { id: 'T8', date: '2026-11-13', type: '轉帳', srcAccount: 'A002', dstAccount: 'A056', srcSymbol: 'TWD', dstSymbol: 'TWD', srcQty: 3000, dstQty: 3000, status: '有效' },
  { id: 'T9', date: '2026-11-13', type: '收入', dstAccount: 'A056', dstSymbol: 'TWD', dstQty: 3000, categoryId: 'C056', status: '有效' },
  { id: 'T10', date: '2026-11-13', type: '買入', srcAccount: 'A056', dstAccount: 'A056', srcSymbol: 'TWD', dstSymbol: '2881', srcQty: 5996, dstQty: 40, amount: 5932, fee: 64, status: '有效' },
  { id: 'T11', date: '2026-11-14', type: '買入', srcAccount: 'A056', dstAccount: 'A056', srcSymbol: 'TWD', dstSymbol: '2881', srcQty: 1, dstQty: 1, amount: 1, fee: 0, status: '作廢' },
];

test('summarize：累計公提／自提跟網銀一致（自提扣作業處理費與保管費，公提不扣）', async () => {
  const t = await load();
  const s = t.summarize(TXS, { accountId: 'A056', interestCategoryIds: ['C057'], qty: 2581, cash: 290, year: '2026' });
  assert.equal(s.pub, 103000);
  assert.equal(s.self, 101956);
  assert.equal(s.total, 204956);
  assert.equal(s.fees, 130); // 開帳那筆的 365 不再扣一次（網銀的 96,086 本來就已經扣過）
  assert.equal(s.openingFees, 365);
  assert.equal(s.splitKnown, true);
  assert.equal(s.symbol, '2881');
  assert.equal(s.ytdDividend, 9755); assert.equal(s.ytdInterest, 6);
  assert.equal(s.dividendTotal, 9755); assert.equal(s.interestTotal, 6);
});

test('summarize：利息不算公提；作廢的交易不算；各月買入新到舊、不含開帳', async () => {
  const t = await load();
  const s = t.summarize(TXS, { accountId: 'A056', interestCategoryIds: ['C057'] });
  assert.deepEqual(s.months.map((m) => m.ym), ['2026-11', '2026-10']);
  assert.equal(s.months[0].qty, 40);
  assert.ok(Math.abs(s.months[0].avg - 5932 / 40) < 1e-9);
  assert.equal(s.months.length, 2);
});

test('summarize：沒有開帳備註時公自提拆不開，但總額照算', async () => {
  const t = await load();
  const txs = TXS.filter((x) => x.id !== 'T1').concat([{ id: 'T0', date: '2026-09-01', type: '調整', dstAccount: 'A056', dstQty: 1000, note: '手動調整', status: '有效' }]);
  const s = t.summarize(txs, { accountId: 'A056', interestCategoryIds: ['C057'] });
  assert.equal(s.splitKnown, false);
  assert.equal(s.unsplit, 1000);
  assert.equal(s.total, 12870); // 公提 6,000＋自提 6,000 扣手續費 130＋手動調整 1,000
});

test('reconcile：逐欄比對網銀數字，沒填的欄位不判斷', async () => {
  const t = await load();
  const mine = { pub: 103000, self: 101956, qty: 2581, cash: 290 };
  const r = t.reconcile(mine, { pub: 103000, self: '101,956'.replace(/,/g, ''), qty: 2580, cash: '' });
  assert.equal(r.find((x) => x.key === 'pub').ok, true);
  assert.equal(r.find((x) => x.key === 'self').ok, true);
  const q = r.find((x) => x.key === 'qty');
  assert.equal(q.ok, false); assert.equal(q.diff, 1);
  assert.equal(r.find((x) => x.key === 'cash').ok, null);
  assert.equal(t.reconcile(mine, null).every((x) => x.ok === null), true);
});

test('monthlyBuy：成交金額＝可用現金－剩餘現金－手續費（11 月的實例）', async () => {
  const t = await load();
  const r = t.monthlyBuy({ available: 6286, qty: 40, fee: 64, leftover: 290 });
  assert.equal(r.error, '');
  assert.equal(r.amount, 5932);
  assert.equal(r.cashQty, 5996);
  assert.ok(Math.abs(r.avg - 148.3) < 1e-9);
  assert.match(t.monthlyBuy({ available: 6286, qty: 0, fee: 64, leftover: 290 }).error, /分配單位數/);
  assert.match(t.monthlyBuy({ available: 100, qty: 1, fee: 64, leftover: 90 }).error, /沒有剩下/);
  assert.match(t.monthlyBuy({ available: 6286, qty: 40, fee: -1, leftover: 0 }).error, /負的/);
});

test('isTrustAccount：名稱含「持股信託」且啟用', async () => {
  const t = await load();
  assert.equal(t.isTrustAccount({ name: '富邦金持股信託', active: true }), true);
  assert.equal(t.isTrustAccount({ name: '富邦金持股信託', active: false }), false);
  assert.equal(t.isTrustAccount({ name: '元大-證券' }), false);
  assert.equal(t.isTrustAccount(null), false);
});
