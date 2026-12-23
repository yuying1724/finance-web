'use strict';
/** 收支規則只有一份（core/flow.js）：首頁、月份統計、篩選合計、支出圖表、年度總覽的數字要一致，回饋從支出扣 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { loadBackend } = require('./helpers/backend.js');
const FinFlow = require('../core/flow.js');

test('回饋從支出扣、不算收入、淨額不變；首頁、月份統計、篩選合計、圖表、年度一致', () => {
  const b = loadBackend().setup();
  b.mock.state.clock.now = new Date('2026-10-20T09:00:00+08:00').getTime(); b.login();
  const ok = (r) => { assert.ok(r.ok, JSON.stringify(r)); return r.data; };
  const acct = (name, type, sym = 'TWD') => ok(b.call('upsertAccount', { account: { name, type, defaultSymbol: sym } })).account.id;
  const bank = acct('銀行', '銀行'), bank2 = acct('銀行2', '銀行'), card = acct('卡', '信用卡');
  const cats = b.call('bootstrap').data.categories;
  const cat = (n, t) => cats.find((c) => c.name === n && c.type === t).id;
  const food = cat('早餐', '支出'), salary = cat('薪資', '收入'), other = cat('其他收入', '收入');
  const cash = ok(b.call('upsertCategory', { category: { type: '收入', name: '現金回饋', parentId: '' } })).category.id;
  const add = (tx) => ok(b.call('addTransaction', { tx: { date: '2026-10-05', ...tx } }));
  const inn = (type, acc, qty, categoryId) => add({ type, dstAccount: acc, dstSymbol: 'TWD', dstQty: qty, categoryId });
  inn('收入', bank, 50000, salary);
  add({ type: '支出', srcAccount: card, srcSymbol: 'TWD', srcQty: 3000, categoryId: food });
  inn('退款', card, 200, food);
  inn('收入', card, 60, other);  // 刷卡回饋：入帳到信用卡
  inn('收入', bank, 40, cash);   // 分類名稱有「回饋」
  inn('收入', bank, 500, other); // 一般的其他收入
  add({ type: '轉帳', srcAccount: bank, srcSymbol: 'TWD', srcQty: 1000, dstAccount: bank2, dstSymbol: 'TWD', dstQty: 1000 });

  const want = [50500, 2700];
  const home = b.call('bootstrap').data.month, ms = ok(b.call('monthSummary', { ym: '2026-10' }));
  assert.deepEqual([home.income, home.expense, home.net], [...want, 47800], '首頁');
  assert.deepEqual([ms.income, ms.expense, ms.net], [...want, 47800], '月份統計；淨額跟回饋算收入時一樣');
  const ft = ok(b.call('listTransactions', { filters: { from: '2026-10-01', to: '2026-10-31' }, totals: true })).totals.currencies[0];
  assert.deepEqual([ft.income, ft.expense, ft.net], [...want, 47800], '篩選合計');

  const m = ok(b.call('getMonthlyExpenses', { months: 1 })).months[0];
  assert.equal(m.expense, 2700);
  assert.deepEqual(Object.fromEntries(m.byCategory.map((x) => [x.categoryId, x.amount])), { [food]: 2800, [FinFlow.REBATE_ID]: -100 });
  assert.equal(m.items.reduce((s, x) => s + x.amount, 0), 2700, '明細加總＝合計');
  assert.equal(m.items.filter((x) => x.kind === '回饋').length, 2);

  const y = ok(b.call('getYearSummary', {}));
  assert.deepEqual([y.months[9].income, y.months[9].expense], want, '年度總覽');
  assert.deepEqual(Object.fromEntries(y.months[9].incomeByCategory.map((x) => [x.categoryId, x.amount])), { [salary]: 50000, [other]: 500 }, '收入來源沒有回饋');
  assert.deepEqual(y.topItems.map((x) => x.kind), ['支出'], '最大筆的支出不列退款、回饋');
});

test('FinFlow.classify：換匯、投資、調整不列入；轉帳不影響收支', () => {
  for (const type of ['換匯', '買入', '賣出', '股息', '股數調整', '調整']) assert.equal(FinFlow.classify({ type }, {}), null, type);
  const x = FinFlow.classify({ type: '轉帳', srcAccount: 'a', srcSymbol: 'TWD', srcQty: 5 }, {});
  assert.deepEqual([x.kind, x.income, x.expense, x.qty], ['transfer', 0, 0, 5]);
});
