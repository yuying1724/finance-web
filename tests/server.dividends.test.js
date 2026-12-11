'use strict';
/** 台股／ETF 股息自動偵測（FinDividends）、股息確認、扣款日曆列出待確認股息、美股股息範本 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { loadBackend } = require('./helpers/backend.js');

function at(b, day, hour = 9) { b.mock.state.clock.now = new Date(`${day}T${String(hour).padStart(2, "0")}:00:00+08:00`).getTime(); if (b.token) b.login(); }

function fresh(day) {
  const b = loadBackend().setup();
  at(b, day); b.login();
  const acct = (name, type, sym = 'TWD') => { const r = b.call('upsertAccount', { account: { name, type, defaultSymbol: sym, institution: name } }); assert.ok(r.ok, JSON.stringify(r)); return r.data.account.id; };
  const inst = (o) => { const r = b.call('upsertInstrument', { instrument: Object.assign({ quote: 'TWD', decimals: 0, priceSource: '手動', isNew: true }, o) }); assert.ok(r.ok, JSON.stringify(r)); };
  const add = (tx) => { const r = b.call('addTransaction', { tx }); assert.ok(r.ok, JSON.stringify(r)); return r.data.transaction || r.data; };
  return Object.assign(b, { acct, inst, add });
}

/** 模擬證交所／櫃買中心的除權除息預告 */
function feeds(b, { twse = [], tpex = [], fail = {} } = {}) {
  b.state.urlFetch.handler = (url) => {
    if (/TWT48U_ALL/.test(url)) return fail.twse ? { code: 500, body: 'x' } : { body: twse };
    if (/tpex_exright_prepost/.test(url)) return fail.tpex ? { code: 500, body: 'x' } : { body: tpex };
    return { body: [] };
  };
}

function setupHoldings() {
  const b = fresh('2026-10-01');
  const broker = b.acct('元大-證券', '證券');
  const cma = b.acct('元大-CMA', '銀行');
  const settle = b.acct('元大-綜存', '銀行');
  assert.ok(b.call('upsertBrokerSettings', { broker: { accountId: broker, market: '台股', feeRate: 0.001425, feeDiscount: 1, feeCurrency: 'TWD', buySettleDays: 2, sellSettleDays: 2, calendar: '台灣', settleAccountId: settle, dividendAccountId: cma } }).ok);
  b.inst({ symbol: '0056', name: '元大高股息', type: 'ETF' });
  b.inst({ symbol: '2330', name: '台積電', type: '台股' });
  b.inst({ symbol: '6488', name: '環球晶', type: '台股' });
  b.inst({ symbol: '9999', name: '沒持有', type: '台股' });
  b.add({ type: '調整', date: '2026-09-01', dstAccount: settle, dstSymbol: 'TWD', dstQty: 5000000, categoryId: '' });
  // 0056 先買 30,000 股；除息日（10/16）前一天再買 1,000 股；除息當天買的 500 股不算
  b.add({ type: '買入', date: '2026-09-02', settleDate: '2026-09-04', srcAccount: settle, srcSymbol: 'TWD', srcQty: 1000000, dstAccount: broker, dstSymbol: '0056', dstQty: 30000, amount: 1000000, fee: 0, tax: 0 });
  b.add({ type: '買入', date: '2026-10-15', settleDate: '2026-10-19', srcAccount: settle, srcSymbol: 'TWD', srcQty: 35000, dstAccount: broker, dstSymbol: '0056', dstQty: 1000, amount: 35000, fee: 0, tax: 0 });
  b.add({ type: '買入', date: '2026-10-16', settleDate: '2026-10-20', srcAccount: settle, srcSymbol: 'TWD', srcQty: 17500, dstAccount: broker, dstSymbol: '0056', dstQty: 500, amount: 17500, fee: 0, tax: 0 });
  b.add({ type: '買入', date: '2026-09-02', settleDate: '2026-09-04', srcAccount: settle, srcSymbol: 'TWD', srcQty: 100000, dstAccount: broker, dstSymbol: '2330', dstQty: 100, amount: 100000, fee: 0, tax: 0 });
  b.add({ type: '買入', date: '2026-09-02', settleDate: '2026-09-04', srcAccount: settle, srcSymbol: 'TWD', srcQty: 50000, dstAccount: broker, dstSymbol: '6488', dstQty: 100, amount: 50000, fee: 0, tax: 0 });
  return { b, broker, cma, settle };
}

const pendingDivs = (b) => b.call('bootstrap').data.pendingConfirmations.filter((t) => t.type === '股息');

test('民國日期轉換與預估金額：元以下捨去、單筆 ≥ 2 萬才扣二代健保 2.11%、匯費 10 元', () => {
  const b = loadBackend();
  const D = b.ctx.FinDividends;
  assert.equal(D.rocToIso('1151016'), '2026-10-16');
  assert.equal(D.rocToIso('115/10/16'), '2026-10-16');
  assert.equal(D.rocToIso('20261016'), '2026-10-16');
  assert.equal(D.rocToIso(''), '');
  assert.equal(D.addMonthsToDate('2026-01-31', 1), '2026-02-28');
  const c = { settings: {} };
  const est = (cc, sh, cash) => JSON.parse(JSON.stringify(D.estimate(cc, sh, cash)));
  assert.deepEqual(est(c, 31000, 0.8), { gross: 24800, fee: 10, tax: 523, net: 24267 });
  assert.deepEqual(est(c, 100, 4.5), { gross: 450, fee: 10, tax: 0, net: 440 });
  assert.deepEqual(est(c, 1, 5), { gross: 5, fee: 0, tax: 0, net: 5 }, '金額小於匯費時不扣匯費');
  assert.deepEqual(est({ settings: { 股息匯費: '0', 二代健保門檻: '50000' } }, 31000, 0.8), { gross: 24800, fee: 0, tax: 0, net: 24800 }, '「設定」分頁可以覆寫');
});

test('除息日前先記住公告；到除息日才用前一天的持股產生待確認股息（入「股息入帳帳戶」、日期＝除息日＋1 個月）', () => {
  const { b, cma } = setupHoldings();
  const twse = [
    { Date: '1151016', Code: '0056', Name: '元大高股息', Exdividend: '息', CashDividend: '0.8', StockDividendRatio: '' },
    { Date: '1151016', Code: '9999', Name: '沒持有', Exdividend: '息', CashDividend: '1' },
    { Date: '1151016', Code: '1234', Name: '沒建立標的', Exdividend: '息', CashDividend: '1' },
    { Date: '1151016', Code: '2330', Name: '台積電', Exdividend: '權', CashDividend: '' },
  ];
  const tpex = [{ ExRrightsExDividendDate: '1151020', SecuritiesCompanyCode: '6488', CompanyName: '環球晶', ExRrightsExDividend: '除息', CashDividend: '4.50000000' }];
  feeds(b, { twse, tpex });
  at(b, '2026-10-10', 7);
  let r = b.call('checkDividends').data;
  assert.equal(r.created.length, 0, '還沒到除息日');
  assert.deepEqual(r.waiting.map((w) => w.symbol).sort(), ['0056', '6488', '9999'], '只記住有建立標的的台股／ETF；配股（權）不算');
  // 10/16 早上排程：預告表已經拿掉 0056 了也照樣產生
  feeds(b, { twse: [], tpex });
  at(b, '2026-10-16', 7);
  b.state.mail.length = 0;
  const sum = b.ctx.FinRecurringJob.runDaily(b.mock.state.clock.now);
  assert.equal(sum.dividends, 1);
  const list = pendingDivs(b);
  assert.equal(list.length, 1, '沒持有的 9999 不產生');
  const t = list[0];
  assert.equal(t.relatedSymbol, '0056');
  assert.equal(t.dstAccount, cma);
  assert.equal(t.plannedDate, '2026-10-16');
  assert.equal(t.date, '2026-11-16');
  assert.equal(t.amount, 24800, '31,000 股 × 0.8（除息當天買的 500 股不算）');
  assert.equal(t.fee, 10);
  assert.equal(t.tax, 523);
  assert.equal(t.dstQty, 24267);
  assert.equal(t.autoDividend, true);
  assert.match(t.templateName, /股息　0056 元大高股息/);
  assert.match(t.note, /除息日 2026-10-16，每股 0.8 元 × 31000 股/);
  const m = b.state.mail.find((x) => /偵測到股息/.test(x.subject));
  assert.ok(m, '有寄信通知');
  assert.match(m.body, /0056 元大高股息　除息日 2026-10-16　預估 24267 元入 元大-CMA/);
  // 再跑一次不重複
  at(b, '2026-10-17', 7);
  b.ctx.FinRecurringJob.runDaily(b.mock.state.clock.now);
  assert.equal(pendingDivs(b).length, 1);
  // 10/20 環球晶（上櫃）：100 股 × 4.5 = 450，未達門檻不扣健保
  at(b, '2026-10-20', 7);
  b.ctx.FinRecurringJob.runDaily(b.mock.state.clock.now);
  const g = pendingDivs(b).find((x) => x.relatedSymbol === '6488');
  assert.deepEqual([g.amount, g.fee, g.tax, g.dstQty, g.date], [450, 10, 0, 440, '2026-11-20']);
  // 扣款日曆：待確認股息列在 元大-CMA 的入帳
  const cf = b.call('getCashflow', { days: 60 }).data;
  const acc = cf.accounts.find((a) => a.accountId === cma);
  assert.ok(acc, '股息入帳帳戶出現在日曆');
  assert.deepEqual(acc.items.map((x) => [x.date, x.kind, x.direction, x.amount, x.estimated]), [['2026-11-16', '待確認', 'in', 24267, true], ['2026-11-20', '待確認', 'in', 440, true]]);
  assert.match(acc.items[0].name, /股息 0056 元大高股息（待確認）/);
  // 略過之後不會再產生
  assert.ok(b.call('skipPending', { id: g.id }).ok);
  at(b, '2026-10-21', 7);
  b.ctx.FinRecurringJob.runDaily(b.mock.state.clock.now);
  assert.ok(!pendingDivs(b).find((x) => x.relatedSymbol === '6488'));
  assert.equal(b.call('listTransactions', { filters: { type: '股息', includeVoid: true } }).data.items.filter((x) => x.relatedSymbol === '6488').length <= 1, true);
});

test('確認股息：可以改實收金額與入帳日，確認後計入餘額；自己先記過的不產生', () => {
  const { b, cma } = setupHoldings();
  feeds(b, { twse: [{ Date: '1151016', Code: '0056', Name: '元大高股息', Exdividend: '息', CashDividend: '0.8' }, { Date: '1151016', Code: '2330', Name: '台積電', Exdividend: '息', CashDividend: '5' }] });
  // 台積電的股息你自己先記了（除息後）
  b.add({ type: '股息', date: '2026-10-18', dstAccount: cma, dstSymbol: 'TWD', dstQty: 490, relatedSymbol: '2330', categoryId: '' });
  // 10/19 才第一次跑（排程停了幾天）：0056 照樣補產生；台積電已經手動記了 → 不產生
  at(b, '2026-10-19', 7);
  b.call('checkDividends');
  const list = pendingDivs(b);
  assert.deepEqual(list.map((x) => x.relatedSymbol), ['0056']);
  const t = list[0];
  const bal = () => b.call('bootstrap').data.balances.find((x) => x.accountId === cma && x.symbol === 'TWD');
  const before = bal() ? bal().qty : 0;
  // 缺實收金額 → 驗證錯誤
  const bad = b.call('confirmPending', { id: t.id, trade: { date: '2026-11-12' } });
  assert.equal(bad.error.code, 'VALIDATION');
  // 實際只收到 24,277（沒扣匯費）
  const ok = b.call('confirmPending', { id: t.id, trade: { date: '2026-11-12', dstQty: 24277, amount: 24800, fee: 0, tax: 523 } });
  assert.ok(ok.ok, JSON.stringify(ok));
  const row = b.call('listTransactions', { filters: { type: '股息' } }).data.items.find((x) => x.id === t.id);
  assert.deepEqual([row.status, row.date, row.dstQty, row.amount, row.fee, row.tax], ['有效', '2026-11-12', 24277, 24800, 0, 523]);
  at(b, '2026-11-13', 9);
  assert.equal(bal().qty - before, 24277);
  // 再跑排程也不會重複產生
  b.ctx.FinRecurringJob.runDaily(b.mock.state.clock.now);
  assert.equal(pendingDivs(b).length, 0);
});

test('來源抓不到不影響排程；證券帳戶沒有設定入帳帳戶就不產生（也不會因此卡住其他股票）', () => {
  const b = fresh('2026-10-01');
  const broker = b.acct('某證券', '證券');
  const bank = b.acct('銀行', '銀行');
  b.inst({ symbol: '0050', name: '元大台灣50', type: 'ETF' });
  b.add({ type: '調整', date: '2026-09-01', dstAccount: bank, dstSymbol: 'TWD', dstQty: 100000, categoryId: '' });
  b.add({ type: '買入', date: '2026-09-02', settleDate: '2026-09-04', srcAccount: bank, srcSymbol: 'TWD', srcQty: 10000, dstAccount: broker, dstSymbol: '0050', dstQty: 100, amount: 10000, fee: 0, tax: 0 });
  feeds(b, { twse: [{ Date: '1151016', Code: '0050', Name: '元大台灣50', Exdividend: '息', CashDividend: '1' }], fail: { tpex: true } });
  at(b, '2026-10-16', 7);
  const sum = b.ctx.FinRecurringJob.runDaily(b.mock.state.clock.now);
  assert.equal(sum.dividends, 0);
  assert.equal(sum.dividendErrors.length, 1);
  const r = b.call('checkDividends').data;
  assert.equal(r.skipped[0].reason, '證券帳戶沒有設定股息入帳帳戶或預設交割帳戶');
  // 補上設定（只填預設交割帳戶）之後隔天就會產生
  assert.ok(b.call('upsertBrokerSettings', { broker: { accountId: broker, market: '台股', feeCurrency: 'TWD', calendar: '台灣', settleAccountId: bank } }).ok);
  at(b, '2026-10-17', 7);
  b.ctx.FinRecurringJob.runDaily(b.mock.state.clock.now);
  const t = pendingDivs(b)[0];
  assert.equal(t.dstAccount, bank);
  assert.equal(t.dstQty, 90, '100 股 × 1 元 − 匯費 10');
  // 沒授權外部連線（UrlFetchApp 丟例外）也不會讓排程失敗
  b.state.urlFetch.handler = null;
  at(b, '2026-10-18', 7);
  const s2 = b.ctx.FinRecurringJob.runDaily(b.mock.state.clock.now);
  assert.equal(s2.dividends, 0);
});

test('美股股息範本：每季產生待確認、金額留空，確認時填實收（以「來源標的」記是哪檔股票）', () => {
  const b = fresh('2026-09-01');
  const fub = b.acct('元大-複委託', '證券', 'USD');
  const cma = b.acct('元大-CMA', '銀行');
  b.inst({ symbol: 'VOO', name: 'Vanguard S&P 500', type: 'ETF', quote: 'USD', decimals: 4 });
  const bad = b.call('upsertRecurring', { recurring: { name: 'VOO 股息', freq: '每季', days: [31], holiday: '不調整', startDate: '2026-09-30', type: '股息', dstAccount: cma, dstSymbol: 'TWD', mode: '提醒確認' } });
  assert.equal(bad.error.code, 'VALIDATION', '沒選標的');
  const r = b.call('upsertRecurring', { recurring: { name: 'VOO 股息', freq: '每季', days: [31], holiday: '不調整', startDate: '2026-09-30', type: '股息', srcAccount: fub, srcSymbol: 'VOO', dstAccount: cma, dstSymbol: 'TWD', mode: '提醒確認' } });
  assert.ok(r.ok, JSON.stringify(r));
  assert.equal(r.data.recurring.srcAccount, '', '股息範本沒有來源帳戶');
  at(b, '2026-09-30', 7);
  b.ctx.FinRecurringJob.runDaily(b.mock.state.clock.now);
  const t = pendingDivs(b)[0];
  assert.ok(t);
  assert.equal(t.relatedSymbol, 'VOO');
  assert.equal(t.date, '2026-09-30');
  assert.equal(t.dstQty, null, '金額等入帳再填');
  assert.equal(t.templateName, 'VOO 股息');
  // 日曆：金額未定
  const cf = b.call('getCashflow', { days: 120 }).data;
  const acc = cf.accounts.find((a) => a.accountId === cma);
  assert.equal(acc.items[0].amount, null);
  assert.equal(acc.items.filter((x) => x.kind === '定期').map((x) => x.date)[0], '2026-12-31', '下一季照樣列出');
  const ok = b.call('confirmPending', { id: t.id, trade: { date: '2026-10-02', dstQty: 1234 } });
  assert.ok(ok.ok, JSON.stringify(ok));
  const row = b.call('listTransactions', { filters: { type: '股息' } }).data.items[0];
  assert.deepEqual([row.status, row.dstQty, row.relatedSymbol, row.categoryId !== ''], ['有效', 1234, 'VOO', true]);
});

test('股息專區（dividendReport）：年度合計、每月、依標的＋殖利率、行事曆（待確認／已公告／預告／定期範本）', () => {
  const { b, broker, cma, settle } = setupHoldings();
  // 已入帳的股息：0056 兩次（其中一次在去年）、2330 一次；0056 用現價算市值殖利率
  const sh = b.ss.sheet('價格');
  const header = sh.dump()[0];
  const row = (sym) => sh.dump().findIndex((r) => r[header.indexOf('標的代號')] === sym) + 1;
  sh.poke(row('0056'), header.indexOf('上次有效價') + 1, 40);
  b.add({ type: '股息', date: '2025-12-20', dstAccount: cma, dstSymbol: 'TWD', dstQty: 5000, amount: 5010, fee: 10, tax: 0, relatedSymbol: '0056' });
  b.add({ type: '股息', date: '2026-03-20', dstAccount: cma, dstSymbol: 'TWD', dstQty: 23000, amount: 23500, fee: 10, tax: 490, relatedSymbol: '0056' });
  b.add({ type: '股息', date: '2026-09-25', dstAccount: cma, dstSymbol: 'TWD', dstQty: 1990, amount: 2000, fee: 10, tax: 0, relatedSymbol: '2330' });
  // 行事曆：0056 10/16 已公告 0.8、6488 10/20 預告（金額未定）
  const twse = [{ Date: '1151016', Code: '0056', Name: '元大高股息', Exdividend: '息', CashDividend: '0.8' }];
  const tpex = [{ ExRrightsExDividendDate: '1151020', SecuritiesCompanyCode: '6488', CompanyName: '環球晶', ExRrightsExDividend: '除息', CashDividend: '' }];
  feeds(b, { twse, tpex });
  at(b, '2026-10-10', 7);
  b.call('checkDividends');
  // 美股股息定期範本（下一次 12/31）
  const fub = b.acct('元大-複委託', '證券', 'USD');
  b.inst({ symbol: 'VOO', name: 'Vanguard S&P 500', type: 'ETF', quote: 'USD', decimals: 4 });
  assert.ok(b.call('upsertRecurring', { recurring: { name: 'VOO 股息', freq: '每季', days: [31], holiday: '不調整', startDate: '2026-12-31', type: '股息', srcAccount: fub, srcSymbol: 'VOO', dstAccount: cma, dstSymbol: 'TWD', mode: '提醒確認' } }).ok);
  // 一筆待確認的自動股息（模擬之前產生的）
  at(b, '2026-10-10', 9);
  const r = b.call('dividendReport', {});
  assert.ok(r.ok, JSON.stringify(r));
  const d = r.data;
  assert.equal(d.year, '2026');
  assert.deepEqual(d.years, ['2025', '2026']);
  assert.deepEqual(d.total, { net: 24990, gross: 25500, tax: 490, fee: 20, count: 2 });
  assert.equal(d.months[2].net, 23000, '3 月');
  assert.equal(d.months[8].net, 1990, '9 月');
  assert.equal(d.months.reduce((s, m) => s + m.net, 0), 24990);
  const s56 = d.bySymbol[0];
  assert.equal(s56.symbol, '0056');
  assert.deepEqual([s56.net, s56.count, s56.qty, s56.costBase, s56.mvBase], [23000, 1, 30000, 1000000, 1200000], '10/10 時只有先買的 30,000 股');
  assert.equal(Math.round(s56.yieldOnCost * 10000), 230, '23,000 ÷ 1,000,000 = 2.30%');
  assert.equal(Math.round(s56.yieldOnMv * 10000), 192, '23,000 ÷ 1,200,000 = 1.92%');
  assert.deepEqual(s56.items.map((i) => [i.date, i.net]), [['2026-03-20', 23000]]);
  assert.equal(d.bySymbol[1].symbol, '2330');
  assert.equal(d.bySymbol[1].mvBase, null, '台積電沒價格');
  // 行事曆
  assert.deepEqual(d.upcoming.map((u) => [u.kind, u.symbol, u.exDate, u.payDate, u.net]), [
    ['已公告', '0056', '2026-10-16', '2026-11-16', 23484], // 10/10 持有 30,000 股 × 0.8 = 24,000 − 匯費 10 − 二代健保 506
    ['預告', '6488', '2026-10-20', '2026-11-20', null],
    ['定期', 'VOO', '', '2026-12-31', null],
  ]);
  assert.equal(d.upcoming[0].shares, 30000);
  assert.equal(d.upcoming[0].cash, 0.8);
  // 到除息日產生待確認之後：行事曆改列「待確認」那一筆，不重複
  feeds(b, { twse: [], tpex });
  at(b, '2026-10-16', 7);
  b.ctx.FinRecurringJob.runDaily(b.mock.state.clock.now);
  at(b, '2026-10-16', 9);
  const d2 = b.call('dividendReport', { year: '2026' }).data;
  const u56 = d2.upcoming.filter((u) => u.symbol === '0056');
  assert.equal(u56.length, 1);
  assert.deepEqual([u56[0].kind, u56[0].net, u56[0].auto, u56[0].accountName], ['待確認', 24267, true, '元大-CMA']);
  assert.ok(u56[0].txId);
  // 去年
  const d25 = b.call('dividendReport', { year: '2025' }).data;
  assert.deepEqual([d25.total.net, d25.total.count, d25.bySymbol[0].symbol], [5000, 1, '0056']);
});

test('股息定期範本的預估：上次每股實收 × 目前持股（定期定額持股增加就跟著變大）；沒有入帳紀錄就用範本填的金額', () => {
  const b = fresh('2026-10-01');
  const broker = b.acct('元大-證券', '證券');
  const cma = b.acct('元大-CMA', '銀行');
  b.inst({ symbol: '2330', name: '台積電', type: '台股' });
  b.inst({ symbol: '0050', name: '元大台灣50', type: 'ETF' });
  b.add({ type: '調整', date: '2026-09-01', dstAccount: cma, dstSymbol: 'TWD', dstQty: 1000000 });
  b.add({ type: '買入', date: '2026-09-02', settleDate: '2026-09-02', srcAccount: cma, srcSymbol: 'TWD', srcQty: 100000, dstAccount: broker, dstSymbol: '2330', dstQty: 100, amount: 100000 });
  b.add({ type: '股息', date: '2026-09-25', dstAccount: cma, dstSymbol: 'TWD', dstQty: 1990, relatedSymbol: '2330' });
  // 入帳當天之後才買的不算進「上次每股實收」
  b.add({ type: '買入', date: '2026-09-25', settleDate: '2026-09-25', srcAccount: cma, srcSymbol: 'TWD', srcQty: 1000, dstAccount: broker, dstSymbol: '2330', dstQty: 1, amount: 1000 });
  b.add({ type: '買入', date: '2026-10-05', settleDate: '2026-10-05', srcAccount: cma, srcSymbol: 'TWD', srcQty: 49000, dstAccount: broker, dstSymbol: '2330', dstQty: 49, amount: 49000 });
  const tpl = (sym, qty) => { const r = b.call('upsertRecurring', { recurring: { name: sym + ' 股息', freq: '每季', days: [25], holiday: '不調整', startDate: '2026-12-25', type: '股息', srcAccount: broker, srcSymbol: sym, dstAccount: cma, dstSymbol: 'TWD', dstQty: qty, mode: '提醒確認' } }); assert.ok(r.ok, JSON.stringify(r)); return r.data.recurring.id; };
  const t2330 = tpl('2330', 1990), t0050 = tpl('0050', 500);
  at(b, '2026-10-10');
  const boot = b.call('bootstrap').data;
  assert.equal(boot.recurringNext[t2330].amount, 2985, '1,990 ÷ 100 股 × 150 股');
  assert.equal(boot.recurringNext[t0050].amount, 500, '沒有入帳紀錄：用範本填的金額');
  const cal = b.call('dividendReport', {}).data.upcoming.filter((u) => u.kind === '定期');
  const u = cal.find((x) => x.symbol === '2330');
  assert.deepEqual([u.net, u.estPerShare, u.estShares, u.estFrom], [2985, 19.9, 150, '2026-09-25']);
  assert.equal(cal.find((x) => x.symbol === '0050').estPerShare, null);
  // 未來扣款日曆也用預估
  const cf = b.call('getCashflow', { days: 90 }).data;
  const cfItem = JSON.stringify(cf).match(/"name":"2330 股息"[^}]*"amount":(\d+)/);
  assert.ok(cfItem && Number(cfItem[1]) === 2985, JSON.stringify(cf).slice(0, 400));
  // 到期產生待確認：先放預估金額
  at(b, '2026-12-25', 7);
  b.ctx.FinRecurringJob.runDaily(b.mock.state.clock.now);
  at(b, '2026-12-25', 9);
  const pend = b.call('bootstrap').data.pendingConfirmations.find((t) => t.recurringId === t2330);
  assert.equal(pend.dstQty, 2985);
});

test('股息預估：持股是配息後才補登（期初持股記在較晚日期）時，用配息後第一筆持股紀錄的股數當當時持股', () => {
  const b = fresh('2026-10-16');
  const broker = b.acct('複委託', '證券');
  const cma = b.acct('交割戶', '銀行');
  b.inst({ symbol: 'VOO', name: 'Vanguard S&P 500 ETF', type: 'ETF', decimals: 5 });
  b.add({ type: '調整', date: '2026-09-01', dstAccount: cma, dstSymbol: 'TWD', dstQty: 1000000 });
  b.add({ type: '股息', date: '2026-10-06', dstAccount: cma, dstSymbol: 'TWD', dstQty: 87, relatedSymbol: 'VOO' });
  b.add({ type: '買入', date: '2026-10-08', settleDate: '2026-10-08', srcAccount: cma, srcSymbol: 'TWD', srcQty: 43756, dstAccount: broker, dstSymbol: 'VOO', dstQty: 2.15468, amount: 43756 });
  b.add({ type: '買入', date: '2026-10-15', settleDate: '2026-10-15', srcAccount: cma, srcSymbol: 'TWD', srcQty: 2898, dstAccount: broker, dstSymbol: 'VOO', dstQty: 0.12632, amount: 2898 });
  const r = b.call('upsertRecurring', { recurring: { name: 'VOO 股息', freq: '每季', days: [6], holiday: '不調整', startDate: '2027-01-06', type: '股息', srcAccount: broker, srcSymbol: 'VOO', dstAccount: cma, dstSymbol: 'TWD', dstQty: null, mode: '提醒確認' } });
  assert.ok(r.ok, JSON.stringify(r));
  at(b, '2026-10-16');
  const u = b.call('dividendReport', {}).data.upcoming.find((x) => x.kind === '定期' && x.symbol === 'VOO');
  assert.equal(u.net, Math.round(87 / 2.15468 * 2.281), '87 ÷ 2.15468 × 2.281 ≈ 92');
  assert.equal(u.estApprox, true);
  assert.equal(b.call('bootstrap').data.recurringNext[r.data.recurring.id].amount, u.net);
});

/** 查發放日用的模擬：ETF 分配收益（證交所）與股利分派公告（公開資訊觀測站） */
function payFeeds(b, { twse = [], tpex = [], etf = {}, mops = {}, blocked = false } = {}) {
  b.state.urlFetch.handler = (url, opts) => {
    if (/TWT48U_ALL/.test(url)) return { body: twse };
    if (/tpex_exright_prepost/.test(url)) return { body: tpex };
    if (/ETF\/etfDiv/.test(url)) {
      if (blocked) return { body: '<html>因為安全性考量，您所執行的頁面無法呈現。</html>' };
      const sym = /stkNo=([^&]+)/.exec(url)[1];
      return { body: { status: 'ok', data: etf[sym] || [] } };
    }
    if (/ajax_t108sb27/.test(url)) {
      const p = String((opts && opts.payload) || '');
      const key = /TYPEK=(\w+)/.exec(p)[1] + '|' + /year=(\d+)/.exec(p)[1] + '|' + /month=(\d+)/.exec(p)[1];
      const rows = mops[key] || [];
      return { body: '<table>' + rows.map((r) => '<tr>' + r.map((c) => `<td>${c}</td>`).join('') + '</tr>').join('') + '</table>' };
    }
    return { body: [] };
  };
}
const mopsRow = (code, name, exDate, payDate) => [code, name, '115年前半年度', '115/10/26', '&nbsp;', '&nbsp;', '&nbsp;', '4.5', '&nbsp;', '&nbsp;', exDate, payDate, '&nbsp;', '&nbsp;', '&nbsp;', '1,000', '115/09/30', '15:00:00', '新台幣10.0000元'];

test('發放日：ETF 查證交所、股票查公開資訊觀測站，待確認股息的日期改成實際發放日；查不到就維持估計', () => {
  const { b } = setupHoldings();
  const twse = [{ Date: '1151016', Code: '0056', Name: '元大高股息', Exdividend: '息', CashDividend: '0.8' }];
  const tpex = [{ ExRrightsExDividendDate: '1151020', SecuritiesCompanyCode: '6488', CompanyName: '環球晶', ExRrightsExDividend: '除息', CashDividend: '4.5' }];
  payFeeds(b, { twse, tpex,
    etf: { '0056': [['0056', '元大高股息', '115年10月16日', '115年10月22日', '115年11月10日', '0.8'], ['0056', '元大高股息', '115年07月16日', '115年07月22日', '115年08月11日', '0.8']] },
    mops: { 'otc|115|9': [mopsRow('6488', '環球晶', '115/10/20', '115/11/18')] } });
  at(b, '2026-10-16', 7);
  const s1 = b.ctx.FinRecurringJob.runDaily(b.mock.state.clock.now);
  assert.equal(s1.dividends, 1);
  let d = pendingDivs(b).find((x) => x.relatedSymbol === '0056');
  assert.equal(d.date, '2026-11-10', 'ETF 用證交所查到的發放日');
  assert.match(d.note, /發放日已確認 2026-11-10（證交所）/);
  assert.doesNotMatch(d.note, /發放日為預估/);
  // 還沒除息的 6488：先查到發放日記住，除息當天產生就直接用
  at(b, '2026-10-20', 7);
  b.ctx.FinRecurringJob.runDaily(b.mock.state.clock.now);
  const g = pendingDivs(b).find((x) => x.relatedSymbol === '6488');
  assert.equal(g.date, '2026-11-18', '股票用公開資訊觀測站查到的發放日（公告在 9 月，往前找）');
  assert.match(g.note, /發放日已確認 2026-11-18（公開資訊觀測站）/);
  // 已確認過的不再查
  const before = b.state.urlFetch.calls.filter((c) => /etfDiv|t108sb27/.test(c.url)).length;
  at(b, '2026-10-21', 7);
  b.ctx.FinRecurringJob.runDaily(b.mock.state.clock.now);
  const after = b.state.urlFetch.calls.filter((c) => /etfDiv|t108sb27/.test(c.url)).length;
  assert.equal(after, before, '都確認過了就不再查');
});

test('發放日：證交所擋住或查不到時維持估計日期，隔天再查；手動按「查發放日」也可以', () => {
  const { b } = setupHoldings();
  const twse = [{ Date: '1151016', Code: '0056', Name: '元大高股息', Exdividend: '息', CashDividend: '0.8' }];
  payFeeds(b, { twse, blocked: true });
  at(b, '2026-10-16', 7);
  const s = b.ctx.FinRecurringJob.runDaily(b.mock.state.clock.now);
  let d = pendingDivs(b).find((x) => x.relatedSymbol === '0056');
  assert.equal(d.date, '2026-11-16', '被擋就維持除息日＋1 個月');
  assert.match(d.note, /發放日為預估/);
  assert.ok(s.payDateErrors && /拒絕/.test(s.payDateErrors[0]));
  // 隔天證交所恢復：手動查
  payFeeds(b, { twse: [], etf: { '0056': [['0056', '元大高股息', '115年10月16日', '115年10月22日', '115年11月10日', '0.8']] } });
  at(b, '2026-10-17', 10);
  const r = b.call('resolveDividendPayDates');
  assert.ok(r.ok, JSON.stringify(r));
  assert.deepEqual(r.data.updated.map((x) => [x.symbol, x.from, x.to]), [['0056', '2026-11-16', '2026-11-10']]);
  d = pendingDivs(b).find((x) => x.relatedSymbol === '0056');
  assert.equal(d.date, '2026-11-10');
  // 已確認的股息不受影響
  assert.ok(b.call('confirmPending', { id: d.id, trade: { date: '2026-11-10', dstQty: 24267 } }).ok);
  const r2 = b.call('resolveDividendPayDates').data;
  assert.equal(r2.checked, 0);
});

test('民國日期也看得懂「115年11月12日」的寫法', () => {
  const b = loadBackend().setup();
  assert.equal(b.ctx.FinDividends.rocToIso('115年11月12日'), '2026-11-12');
  assert.equal(b.ctx.FinDividends.rocToIso('115/10/19'), '2026-10-19');
});

test('發放日：證交所先回 307 並發 cookie 時，帶著 cookie 跟過去再要一次', () => {
  const { b } = setupHoldings();
  const twse = [{ Date: '1151016', Code: '0056', Name: '元大高股息', Exdividend: '息', CashDividend: '0.8' }];
  b.state.urlFetch.handler = (url, opts) => {
    if (/TWT48U_ALL/.test(url)) return { body: twse };
    if (/ETF\/etfDiv/.test(url)) {
      const ck = (opts && opts.headers && opts.headers.Cookie) || '';
      if (!/ts01=abc/.test(ck)) return { code: 307, body: '', headers: { Location: url, 'Set-Cookie': ['ts01=abc; Path=/'] } };
      return { body: { status: 'ok', data: [['0056', '元大高股息', '115年10月16日', '115年10月22日', '115年11月11日', '0.8']] } };
    }
    return { body: [] };
  };
  at(b, '2026-10-16', 7);
  b.ctx.FinRecurringJob.runDaily(b.mock.state.clock.now);
  const d = pendingDivs(b).find((x) => x.relatedSymbol === '0056');
  assert.equal(d.date, '2026-11-11');
});

test('發放日：網頁端查到的交給後端（setDividendPayDates），只改還沒確認過的自動股息；日期不合理的不收', () => {
  const { b } = setupHoldings();
  const twse = [{ Date: '1151016', Code: '0056', Name: '元大高股息', Exdividend: '息', CashDividend: '0.8' }];
  payFeeds(b, { twse, blocked: true });
  at(b, '2026-10-16', 7);
  b.ctx.FinRecurringJob.runDaily(b.mock.state.clock.now);
  let d = pendingDivs(b).find((x) => x.relatedSymbol === '0056');
  assert.equal(d.date, '2026-11-16');
  at(b, '2026-10-17', 10);
  let r = b.call('setDividendPayDates', { items: [{ symbol: '0056', exDate: '2026-10-16', payDate: '2026-10-01' }, { symbol: '0056', exDate: '2026-10-16', payDate: '2027-06-01' }] });
  assert.ok(r.ok, JSON.stringify(r));
  assert.equal(r.data.updated.length, 0, '早於除息日或晚太多的不收');
  r = b.call('setDividendPayDates', { items: [{ symbol: '0056', exDate: '2026-10-16', payDate: '2026-11-10' }] });
  assert.deepEqual(r.data.updated.map((x) => [x.symbol, x.from, x.to]), [['0056', '2026-11-16', '2026-11-10']]);
  d = pendingDivs(b).find((x) => x.relatedSymbol === '0056');
  assert.equal(d.date, '2026-11-10');
  assert.match(d.note, /發放日已確認 2026-11-10（證交所）/);
  r = b.call('setDividendPayDates', { items: [{ symbol: '0056', exDate: '2026-10-16', payDate: '2026-11-12' }] });
  assert.equal(r.data.updated.length, 0, '確認過發放日的不再被改');
});

test('股息重新估算：除息日前的定期定額買入晚幾天才確認，隔天排程把待確認股息的股數、金額、備註跟著改；自己改過金額的不動', () => {
  const b = fresh('2026-11-01');
  const broker = b.acct('元大-證券', '證券');
  const cma = b.acct('元大-CMA', '銀行');
  assert.ok(b.call('upsertBrokerSettings', { broker: { accountId: broker, market: '台股', feeRate: 0.001425, feeDiscount: 1, feeCurrency: 'TWD', buySettleDays: 2, sellSettleDays: 2, calendar: '台灣', settleAccountId: cma, dividendAccountId: cma } }).ok);
  b.inst({ symbol: '00850', name: '元大臺灣ESG永續', type: 'ETF' });
  b.inst({ symbol: '00878', name: '國泰永續高股息', type: 'ETF' });
  b.add({ type: '調整', date: '2026-11-01', dstAccount: cma, dstSymbol: 'TWD', dstQty: 3000000, categoryId: '' });
  const buy = (sym, date, qty, amt) => b.add({ type: '買入', date, settleDate: date, srcAccount: cma, srcSymbol: 'TWD', srcQty: amt, dstAccount: broker, dstSymbol: sym, dstQty: qty, amount: amt, fee: 0, tax: 0 });
  buy('00850', '2026-11-02', 14246, 1100000);
  buy('00878', '2026-11-02', 20000, 500000);
  feeds(b, { twse: [
    { Date: '1151120', Code: '00850', Name: '元大臺灣ESG永續', Exdividend: '息', CashDividend: '1' },
    { Date: '1151120', Code: '00878', Name: '國泰永續高股息', Exdividend: '息', CashDividend: '1.25' },
  ] });
  // 11/20 除息日：照當時的持股產生預估
  at(b, '2026-11-20', 7);
  assert.equal(b.ctx.FinRecurringJob.runDaily(b.mock.state.clock.now).dividends, 2);
  let d = Object.fromEntries(pendingDivs(b).map((t) => [t.relatedSymbol, t]));
  assert.deepEqual([d['00850'].amount, d['00850'].fee, d['00850'].tax, d['00850'].dstQty], [14246, 10, 0, 14236]);
  assert.deepEqual([d['00878'].amount, d['00878'].tax, d['00878'].dstQty], [25000, 528, 24462]);
  // 00878 的金額自己改過（改成沒扣二代健保）
  const dd = b.call('listTransactions', { filters: { includeVoid: true }, limit: 50 }).data.items.find((t) => t.id === d['00878'].id);
  assert.ok(b.call('updateTransaction', { id: dd.id, expectedUpdatedAt: dd.updatedAt, tx: Object.assign({}, dd, { tax: 0, dstQty: 24990 }) }).ok);
  // 11/22 才補記（確認）除息日前 11/16 成交的 17 股、以及除息日當天買的 5 股（不算）；兩檔都各多買
  at(b, '2026-11-22', 9);
  buy('00850', '2026-11-16', 17, 1410);
  buy('00850', '2026-11-20', 5, 420);
  buy('00878', '2026-11-16', 100, 2300);
  // 11/23 排程：00850 重新估算成 14,263 股；00878 改過金額所以不動
  at(b, '2026-11-23', 7);
  const sum = b.ctx.FinRecurringJob.runDaily(b.mock.state.clock.now);
  assert.equal(sum.dividends, 0);
  assert.equal(sum.dividendsRefreshed, 1);
  d = Object.fromEntries(pendingDivs(b).map((t) => [t.relatedSymbol, t]));
  assert.deepEqual([d['00850'].amount, d['00850'].fee, d['00850'].tax, d['00850'].dstQty, d['00850'].status], [14263, 10, 0, 14253, '待確認']);
  assert.match(d['00850'].note, /^自動股息：元大臺灣ESG永續　除息日 2026-11-20，每股 1 元 × 14263 股（稅前 14263－匯費 10，/);
  assert.deepEqual([d['00878'].amount, d['00878'].tax, d['00878'].dstQty], [25000, 0, 24990], '自己改過金額的不重新估算');
  assert.match(d['00878'].note, /× 20000 股/);
  // 再跑一次不會重複改；「檢查股息」按鈕也會回報
  const again = b.call('checkDividends').data;
  assert.deepEqual(again.refreshed, []);
  // 跨過二代健保門檻也會跟著算：再補 6,000 股 → 20,263 股，稅前 20,263 要扣 2.11%
  buy('00850', '2026-11-18', 6000, 480000);
  const r3 = b.call('checkDividends').data;
  assert.deepEqual(r3.refreshed.map((x) => [x.symbol, x.fromShares, x.toShares]), [['00850', 14263, 20263]]);
  d = Object.fromEntries(pendingDivs(b).map((t) => [t.relatedSymbol, t]));
  assert.deepEqual([d['00850'].amount, d['00850'].fee, d['00850'].tax, d['00850'].dstQty], [20263, 10, 428, 19825]);
  assert.match(d['00850'].note, /× 20263 股（稅前 20263－匯費 10－二代健保 428，/);
});
