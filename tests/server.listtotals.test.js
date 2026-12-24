'use strict';
/** 交易清單的篩選合計（listTransactions 的 totals）：跟著所有篩選走、退款與回饋扣支出、轉帳另列、外幣分開 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { loadBackend } = require('./helpers/backend.js');
const FinReport = require('../core/report.js');
const { masters, tx } = require('./helpers/fixtures.js');

function setup() {
  const b = loadBackend().setup();
  b.mock.state.clock.now = new Date('2026-10-20T09:00:00+08:00').getTime(); b.login();
  const ok = (r) => { assert.ok(r.ok, JSON.stringify(r)); return r.data; };
  const acct = (name, type, sym = 'TWD') => ok(b.call('upsertAccount', { account: { name, type, defaultSymbol: sym } })).account.id;
  const bank = acct('銀行', '銀行'), bank2 = acct('銀行2', '銀行'), card = acct('卡', '信用卡'), usd = acct('美元戶', '銀行', 'USD');
  const cats = b.call('bootstrap').data.categories;
  const cat = (n, t = '支出') => cats.find((c) => c.name === n && c.type === t).id;
  const add = (t) => ok(b.call('addTransaction', { tx: t })).tx;
  const out = (date, acc, sym, qty, c, extra) => add(Object.assign({ type: '支出', date, srcAccount: acc, srcSymbol: sym, srcQty: qty, categoryId: cat(c) }, extra));
  const inn = (type, date, acc, sym, qty, categoryId, extra) => add(Object.assign({ type, date, dstAccount: acc, dstSymbol: sym, dstQty: qty, categoryId }, extra));
  const totals = (filters, limit = 500) => ok(b.call('listTransactions', { filters, limit, totals: true })).totals;
  const cur = (t, sym = 'TWD') => { const c = t.currencies.find((x) => x.symbol === sym); return c && [c.income, c.expense, c.offset, c.net, c.transfer]; };
  return { b, ok, bank, bank2, card, usd, cat, add, out, inn, totals, cur };
}

test('篩選合計：收入、支出、淨額、筆數；退款與刷卡回饋扣支出；轉帳與調整不算收支；外幣分開', () => {
  const s = setup();
  s.inn('調整', '2026-10-01', s.bank, 'TWD', 100000, '');
  s.inn('調整', '2026-10-01', s.usd, 'USD', 1000, '');
  s.inn('收入', '2026-10-02', s.bank, 'TWD', 50000, s.cat('薪資', '收入'));
  s.out('2026-10-03', s.card, 'TWD', 300, '早餐');
  s.out('2026-10-04', s.bank, 'TWD', 700, '大眾運輸', { merchant: '台鐵' });
  s.inn('退款', '2026-10-05', s.bank, 'TWD', 200, s.cat('大眾運輸'));
  s.inn('收入', '2026-10-06', s.card, 'TWD', 50, s.cat('其他收入', '收入'));
  s.add({ type: '轉帳', date: '2026-10-07', srcAccount: s.bank, srcSymbol: 'TWD', srcQty: 9000, dstAccount: s.bank2, dstSymbol: 'TWD', dstQty: 9000 });
  s.out('2026-10-08', s.usd, 'USD', 10.1, '早餐'); s.out('2026-10-09', s.usd, 'USD', 0.2, '午餐');
  s.out('2026-09-30', s.bank, 'TWD', 999, '早餐');
  const oct = { from: '2026-10-01', to: '2026-10-31' };

  const t = s.totals(oct);
  assert.deepEqual(t.currencies.map((c) => c.symbol), ['TWD', 'USD'], '台幣在前，外幣分開');
  assert.deepEqual(s.cur(t), [50000, 750, 250, 49250, 9000]);
  assert.deepEqual(s.cur(t, 'USD'), [0, 10.3, 0, -10.3, 0], '不換算台幣，也沒有浮點誤差');
  assert.deepEqual([t.count, t.incomeCount, t.expenseCount, t.offsetCount, t.transferCount, t.other, t.excluded], [10, 1, 4, 2, 1, 2, 0]);

  assert.deepEqual(s.cur(s.totals({})), [50000, 1749, 250, 48251, 9000], '日期範圍：不限時含 9 月');
  assert.deepEqual(s.cur(s.totals({ ...oct, categoryId: s.cat('飲食') })), [0, 300, 0, -300, 0], '大分類連子分類一起算');
  assert.deepEqual(s.cur(s.totals({ ...oct, categoryId: s.cat('飲食') }), 'USD'), [0, 10.3, 0, -10.3, 0]);
  assert.deepEqual(s.cur(s.totals({ ...oct, categoryId: s.cat('交通') })), [0, 500, 200, -500, 0]);
  assert.deepEqual(s.cur(s.totals({ ...oct, type: '支出' })), [0, 1000, 0, -1000, 0], '只看支出：沒有退款可扣');
  assert.deepEqual(s.cur(s.totals({ ...oct, type: '轉帳' })), [0, 0, 0, 0, 9000]);
  assert.deepEqual(s.cur(s.totals({ ...oct, accountId: s.card })), [0, 250, 50, -250, 0]);
  assert.deepEqual(s.cur(s.totals({ q: '台鐵' })), [0, 700, 0, -700, 0]);
  assert.deepEqual(s.totals({ q: '沒有這種東西' }).currencies, []);
  assert.deepEqual(s.totals(oct, 1), t, '不受每頁筆數影響');
  assert.equal(s.b.call('listTransactions', {}).data.totals, undefined, '沒要求就不算');
});

test('篩選合計：作廢的只算進筆數、不計入金額', () => {
  const s = setup();
  s.inn('調整', '2026-10-01', s.bank, 'TWD', 1000, '');
  s.out('2026-10-03', s.bank, 'TWD', 100, '早餐');
  const v = s.out('2026-10-04', s.bank, 'TWD', 200, '早餐');
  s.ok(s.b.call('voidTransaction', { id: v.id, expectedUpdatedAt: v.updatedAt }));
  const on = s.totals({ type: '支出', includeVoid: true }), off = s.totals({ type: '支出' });
  assert.deepEqual([on.count, on.expenseCount, on.excluded, s.cur(on)[1]], [2, 1, 1, 100]);
  assert.deepEqual([off.count, off.excluded, s.cur(off)[1]], [1, 0, 100]);
});

test('篩選合計：分類或上層分類名稱有「回饋」的收入，存進銀行也從支出扣；待確認、金額壞掉的不計入', () => {
  const m = masters();
  m.categories.X1 = { id: 'X1', type: '收入', parentId: '', name: '現金回饋' };
  m.categories.X2 = { id: 'X2', type: '收入', parentId: 'X1', name: '電子支付' };
  const inc = (categoryId, dstQty, extra) => tx(Object.assign({ type: '收入', dstAccount: 'A001', dstSymbol: 'TWD', dstQty, categoryId }, extra));
  const r = FinReport.listTotals([inc('X1', 30), inc('X2', 20), inc(m.catByName('薪資', '收入').id, 1000), inc('X1', 5, { status: '待確認' }), inc('X1', null),
    tx({ type: '支出', srcAccount: 'A001', srcSymbol: 'TWD', srcQty: 80, categoryId: m.catByName('早餐').id })], m);
  assert.deepEqual(r.currencies, [{ symbol: 'TWD', income: 1000, expense: 30, offset: 50, net: 970, transfer: 0 }]);
  assert.deepEqual([r.count, r.offsetCount, r.excluded], [6, 2, 2]);
});

test('篩選合計「不算收支」：股息、買賣、換匯、調整、配股與拆股各列各的，不進收入／支出／淨額', () => {
  const m = masters();
  m.instruments.VOO = { symbol: 'VOO', name: 'VOO', type: 'ETF', quote: 'USD', decimals: 5, active: true };
  const div = (o) => tx(Object.assign({ type: '股息', dstAccount: 'A001', dstSymbol: 'TWD', relatedSymbol: '0050' }, o));
  const buy = (o) => tx(Object.assign({ type: '買入', srcAccount: 'A001', srcSymbol: 'TWD', dstAccount: 'A005', dstSymbol: '0050', dstQty: 10 }, o));
  const r = FinReport.listTotals([
    div({ dstQty: 1000, amount: 1010, fee: 10, tax: 0 }), div({ dstQty: 500 }), div({ dstSymbol: 'USD', dstQty: 7, amount: 10, tax: 3 }), div({ dstSymbol: '0050', dstQty: 12 }),
    div({ dstQty: 999, status: '待確認' }), div({ dstQty: null }),
    buy({ srcQty: 1002, amount: 1000, fee: 2 }), buy({ srcQty: 32100, amount: 1000, fee: 1.5, dstSymbol: 'VOO' }),
    tx({ type: '賣出', srcAccount: 'A005', srcSymbol: '0050', srcQty: 5, dstAccount: 'A001', dstSymbol: 'TWD', dstQty: 597, amount: 600, fee: 1, tax: 2 }),
    tx({ type: '換匯', srcAccount: 'A001', srcSymbol: 'TWD', srcQty: 3200, dstAccount: 'A004', dstSymbol: 'USD', dstQty: 100.1 }),
    tx({ type: '換匯', srcAccount: 'A001', srcSymbol: 'TWD', srcQty: 3200, dstAccount: 'A004', dstSymbol: 'USD', dstQty: 0.2 }),
    tx({ type: '調整', dstAccount: 'A001', dstSymbol: 'TWD', dstQty: 50 }), tx({ type: '調整', srcAccount: 'A001', srcSymbol: 'TWD', srcQty: 120 }),
    tx({ type: '股數調整', dstAccount: 'A005', dstSymbol: '0050', dstQty: 30 }),
  ], m);
  assert.deepEqual(r.currencies, [], '沒有收支就沒有收入／支出／淨額');
  assert.deepEqual([r.count, r.other, r.excluded], [14, 12, 2], '待確認和金額壞掉的只算筆數');
  const x = r.extra;
  assert.deepEqual(x.dividend, { count: 4, noGross: 1, cash: [{ symbol: 'TWD', net: 1500, gross: 1010, fee: 10, tax: 0 }, { symbol: 'USD', net: 7, gross: 10, fee: 0, tax: 3 }], shares: [{ symbol: '0050', up: 12, net: 12 }] });
  assert.deepEqual(x.buy, { count: 2, cash: [{ symbol: 'TWD', cash: 33102 }], costs: [{ symbol: 'TWD', fee: 2, tax: 0 }, { symbol: 'USD', fee: 1.5, tax: 0 }] }, '台幣買美股：實付是台幣、手續費是美元');
  assert.deepEqual(x.sell, { count: 1, cash: [{ symbol: 'TWD', cash: 597 }], costs: [{ symbol: 'TWD', fee: 1, tax: 2 }] });
  assert.deepEqual(x.fx, { count: 2, pairs: [{ from: 'TWD', to: 'USD', out: 6400, in: 100.3 }] }, '沒有浮點誤差');
  assert.deepEqual(x.adjust, { count: 2, items: [{ symbol: 'TWD', up: 50, down: 120, net: -70 }] });
  assert.deepEqual(x.share, { count: 1, items: [{ symbol: '0050', up: 30, down: 0, net: 30 }] });
});

test('搜尋：標的代號與名稱、金額（含千分位、全形、拆帳總額）；0050 不會當成金額 50', () => {
  const m = masters();
  const FinLedger = require('../core/ledger.js');
  const sp = (srcQty, o) => tx(Object.assign({ type: '支出', srcAccount: 'A001', srcSymbol: 'TWD', srcQty }, o));
  const list = [
    tx({ id: 'buy', type: '買入', srcAccount: 'A001', srcSymbol: 'TWD', srcQty: 1002, amount: 1000, dstAccount: 'A005', dstSymbol: '0050', dstQty: 77 }),
    tx({ id: 'div', type: '股息', dstAccount: 'A001', dstSymbol: 'TWD', dstQty: 490, amount: 500, relatedSymbol: '0050' }),
    sp(50, { id: 'fifty' }), sp(1280, { id: 'a1280' }), sp(12800, { id: 'a12800' }), sp(300, { id: 'fx', fxSymbol: 'JPY', fxQty: 1400 }),
    sp(1000.5, { id: 'g1', groupId: 'g1' }), sp(499.5, { id: 'g2', groupId: 'g1' }), sp(499.5, { id: 'g3', groupId: 'g1', status: '作廢' }),
  ];
  const find = (q) => FinLedger.filterTransactions(list, { q }, m).map((t) => t.id).sort();
  assert.deepEqual(find('0050'), ['buy', 'div']);
  assert.deepEqual(find('台灣50'), ['buy', 'div']);
  assert.deepEqual(find('1280'), ['a1280'], '金額要一樣才算，不會帶出 12800');
  for (const q of ['1,280', 'NT$1,280', '-1280', '１２８０', '1280元']) assert.deepEqual(find(q), ['a1280'], q);
  assert.deepEqual(find('500'), ['div'], '稅前金額也找得到'); assert.deepEqual(find('490'), ['div']);
  assert.deepEqual(find('1500'), ['g1', 'g2'], '拆帳搜總額，整組都列出來（作廢的不算）');
  assert.deepEqual(find('1400'), ['fx'], '原幣金額');
  assert.deepEqual(find('77'), [], '股數不是金額'); assert.deepEqual(find('twd'), [], '幣別不算標的');
});

test('搜尋不比對交易編號：搜 00878 只找到這檔股票，不會帶出 T000878；代號、名稱、商家、備註、金額照舊', () => {
  const m = masters();
  m.instruments['00878'] = Object.assign({}, m.instruments['0050'], { symbol: '00878', name: '國泰永續高股息' });
  const FinLedger = require('../core/ledger.js');
  const sp = (id, srcQty, o) => tx(Object.assign({ id, type: '支出', srcAccount: 'A001', srcSymbol: 'TWD', srcQty }, o));
  const list = [
    tx({ id: 'T000012', type: '買入', srcAccount: 'A001', srcSymbol: 'TWD', srcQty: 2001, amount: 2000, dstAccount: 'A005', dstSymbol: '00878', dstQty: 100 }),
    sp('T000878', 65, { merchant: '早餐店' }), sp('T000879', 878, { note: '修車' }), sp('T000880', 30, { note: '問過 00878 的配息' }),
  ];
  const find = (q) => FinLedger.filterTransactions(list, { q }, m).map((t) => t.id).sort();
  assert.deepEqual(find('00878'), ['T000012', 'T000880'], '股票代號、備註');
  for (const q of ['T000878', 't000878', 'T0008']) assert.deepEqual(find(q), [], q);
  assert.deepEqual(find('永續高股息'), ['T000012']); assert.deepEqual(find('早餐店'), ['T000878']); assert.deepEqual(find('修車'), ['T000879']);
  assert.deepEqual(find('878'), ['T000012', 'T000879', 'T000880'], '金額 878 元，以及代號、備註含 878 的');
});
