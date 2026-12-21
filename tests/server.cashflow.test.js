'use strict';
/** 未來扣款日曆（getCashflow）與餘額不足提醒 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { loadBackend } = require('./helpers/backend.js');

function fresh(day) {
  const b = loadBackend().setup();
  b.mock.state.clock.now = new Date(day + 'T09:00:00+08:00').getTime(); b.login();
  const acct = (name, type) => { const r = b.call('upsertAccount', { account: { name, type, defaultSymbol: 'TWD', institution: name } }); assert.ok(r.ok, JSON.stringify(r)); return r.data.account.id; };
  const cats = () => b.call('bootstrap').data.categories;
  const cat = (n) => cats().find((c) => c.name === n && c.type === '支出').id;
  return Object.assign(b, { acct, cat });
}

test('扣款日曆：信用卡上期帳單、本期預估、定期扣款都依「扣款帳戶」分組；從今天的餘額累計，不夠時標示不足的日期與金額', () => {
  const b = fresh('2026-10-09');
  const bank = b.acct('丙銀數位', '銀行');
  const other = b.acct('甲銀', '銀行');
  const cardA = b.acct('丙銀卡', '信用卡');
  const cardB = b.acct('沒設扣款帳戶的卡', '信用卡');
  assert.ok(b.call('addTransaction', { tx: { type: '調整', date: '2026-10-01', dstAccount: bank, dstSymbol: 'TWD', dstQty: 10000, categoryId: '' } }).ok);
  assert.ok(b.call('addTransaction', { tx: { type: '調整', date: '2026-10-01', dstAccount: other, dstSymbol: 'TWD', dstQty: 50000, categoryId: '' } }).ok);
  assert.ok(b.call('upsertCardSettings', { card: { accountId: cardA, statementDay: 5, dueDay: 20, limit: 100000, payAccountId: bank } }).ok);
  assert.ok(b.call('upsertCardSettings', { card: { accountId: cardB, statementDay: 5, dueDay: 25, limit: 100000 } }).ok);
  const food = b.cat('午餐');
  // 上期（9/6～10/5）刷 8,000 → 10/20 從丙銀數位扣；本期（10/6～）刷 3,000 → 11/20 繳（預估）
  assert.ok(b.call('addTransaction', { tx: { type: '支出', date: '2026-09-20', srcAccount: cardA, srcSymbol: 'TWD', srcQty: 8000, categoryId: food } }).ok);
  assert.ok(b.call('addTransaction', { tx: { type: '支出', date: '2026-10-07', srcAccount: cardA, srcSymbol: 'TWD', srcQty: 3000, categoryId: food } }).ok);
  assert.ok(b.call('addTransaction', { tx: { type: '支出', date: '2026-09-21', srcAccount: cardB, srcSymbol: 'TWD', srcQty: 500, categoryId: food } }).ok);
  // 每月 15 號從丙銀數位扣 1,500
  assert.ok(b.call('upsertRecurring', { recurring: { name: '保險', freq: '每月', days: [15], holiday: '不調整', startDate: '2026-10-15', type: '支出', srcAccount: bank, srcSymbol: 'TWD', srcQty: 1500, categoryId: food, mode: '自動入帳' } }).ok);

  const cf = b.call('getCashflow', { days: 60 }).data;
  const g = cf.accounts.find((a) => a.accountId === bank);
  assert.equal(g.balance, 10000);
  assert.deepEqual(g.items.map((r) => [r.date, r.amount, r.balanceAfter]), [
    ['2026-10-15', 1500, 8500], ['2026-10-20', 8000, 500], ['2026-11-15', 1500, -1000], ['2026-11-20', 3000, -4000],
  ]);
  assert.equal(g.shortDate, '2026-11-15');
  assert.equal(g.shortfall, 4000);
  assert.ok(g.items.find((r) => r.date === '2026-11-20').estimated, '本期帳單是預估');
  assert.equal(cf.accounts[0].accountId, bank, '不足的帳戶排最前面');
  assert.ok(!cf.accounts.find((a) => a.accountId === other), '沒有扣款的帳戶不列');
  // 沒設扣款帳戶的卡放在 unassigned
  assert.equal(cf.unassigned.length, 1);
  assert.match(cf.unassigned[0].name, /沒設扣款帳戶的卡/);
  assert.equal(cf.shortCount, 1);
  // 首頁摘要看 30 天：11/15 才不足，還不提醒；沒設扣款帳戶的卡（10/25 繳）算在 30 天內
  const alert = b.call('bootstrap').data.cashAlert;
  assert.equal(alert.days, 30);
  assert.equal(alert.short.length, 0);
  assert.equal(alert.unassigned, 1);
});

test('交割款：已成交、交割日還沒到的買入列在付款帳戶；餘額不足提醒在第一次不足的 3 天前與前 1 天寄信', () => {
  const b = fresh('2026-10-09');
  const bank = b.acct('交割帳戶', '銀行');
  const broker = b.acct('證券', '證券');
  assert.ok(b.call('addTransaction', { tx: { type: '調整', date: '2026-10-01', dstAccount: bank, dstSymbol: 'TWD', dstQty: 1000, categoryId: '' } }).ok);
  assert.ok(b.call('upsertInstrument', { instrument: { symbol: '2330', name: '台積電', type: '台股', quote: 'TWD', decimals: 0, priceSource: '手動', isNew: true } }).ok);
  const r = b.call('addTransaction', { tx: { type: '買入', date: '2026-10-09', settleDate: '2026-10-13', srcAccount: bank, srcSymbol: 'TWD', srcQty: 5000, dstAccount: broker, dstSymbol: '2330', dstQty: 5, amount: 5000, fee: 0, tax: 0 } });
  assert.ok(r.ok, JSON.stringify(r));
  const cf = b.call('getCashflow', { days: 30 }).data;
  const g = cf.accounts.find((a) => a.accountId === bank);
  assert.equal(g.items[0].kind, '交割');
  assert.equal(g.items[0].date, '2026-10-13');
  assert.equal(g.shortfall, 4000);
  // 10/10 是交割日前 3 天 → 寄信
  b.mock.state.clock.now = new Date('2026-10-10T07:00:00+08:00').getTime();
  b.state.mail.length = 0;
  b.ctx.FinRecurringJob.runDaily(b.mock.state.clock.now);
  const m = b.state.mail.find((x) => /餘額可能不夠扣款/.test(x.subject));
  assert.ok(m, '有寄餘額不足提醒');
  assert.match(m.body, /交割帳戶　2026-10-13 起可能不足，還差約 4000 TWD/);
  // 10/11（前 2 天）不寄
  b.mock.state.clock.now = new Date('2026-10-11T07:00:00+08:00').getTime();
  b.state.mail.length = 0;
  b.ctx.FinRecurringJob.runDaily(b.mock.state.clock.now);
  assert.ok(!b.state.mail.find((x) => /餘額可能不夠扣款/.test(x.subject)));
});

test('扣款日曆：定期刷信用卡不算「不夠扣款」（卡的餘額本來就是負的欠款），也不寄餘額不足提醒；繳卡費的銀行不夠才算', () => {
  const b = fresh('2026-10-09');
  const bank = b.acct('繳卡費銀行', '銀行');
  const card = b.acct('子卡二', '信用卡');
  assert.ok(b.call('addTransaction', { tx: { type: '調整', date: '2026-10-01', dstAccount: bank, dstSymbol: 'TWD', dstQty: 500, categoryId: '' } }).ok);
  assert.ok(b.call('upsertCardSettings', { card: { accountId: card, statementDay: 5, dueDay: 20, limit: 100000, payAccountId: bank } }).ok);
  const food = b.cat('午餐');
  assert.ok(b.call('addTransaction', { tx: { type: '支出', date: '2026-09-20', srcAccount: card, srcSymbol: 'TWD', srcQty: 2751, categoryId: food } }).ok);
  assert.ok(b.call('upsertRecurring', { recurring: { name: '手機-電信費', freq: '每月', days: [13], holiday: '不調整', startDate: '2026-10-13', type: '支出', srcAccount: card, srcSymbol: 'TWD', srcQty: 499, categoryId: food, mode: '自動入帳' } }).ok);
  const cf = b.call('getCashflow', { days: 30 }).data;
  const cg = cf.accounts.find((a) => a.accountId === card);
  assert.ok(cg.liability);
  assert.equal(cg.shortfall, 0);
  assert.equal(cg.shortDate, null);
  assert.equal(cg.totalOut, 499);
  assert.ok(cg.items.every((r) => r.onLiability));
  const bg = cf.accounts.find((a) => a.accountId === bank);
  assert.ok(!bg.liability);
  assert.equal(bg.shortfall, 2251, '繳卡費的銀行 500 不夠付 10/20 的 2,751');
  const alert = b.call('bootstrap').data.cashAlert;
  assert.deepEqual(alert.short.map((x) => x.accountId), [bank]);
  assert.match(alert.short[0].reason, /上期帳單|本期/, '第一次不夠的那天要扣什麼');
  assert.equal(alert.short[0].type, '銀行');
  // 10/10 起算 3 天後（10/13）刷卡，不寄不足提醒
  b.mock.state.clock.now = new Date('2026-10-10T07:00:00+08:00').getTime(); b.login();
  b.state.mail.length = 0;
  b.ctx.FinRecurringJob.runDaily(b.mock.state.clock.now);
  assert.ok(!b.state.mail.find((m) => /子卡二/.test((m.subject || '') + (m.body || m.htmlBody || ''))), '信用卡不寄不足提醒');
});

test('對帳紀錄：調整交易的日期算「上次對帳」；餘額相符時 markReconciled 記下日子（不能是未來）', () => {
  const b = fresh('2026-10-09');
  const bank = b.acct('對帳銀行', '銀行');
  const other = b.acct('沒對過', '銀行');
  assert.ok(b.call('addTransaction', { tx: { type: '調整', date: '2026-09-01', dstAccount: bank, dstSymbol: 'TWD', dstQty: 100, categoryId: '' } }).ok);
  let rec = b.call('bootstrap').data.reconciled;
  assert.equal(rec[bank], '2026-09-01');
  assert.equal(rec[other], undefined);
  assert.equal(b.call('markReconciled', { accountId: bank, date: '2026-10-10' }).error.code, 'VALIDATION');
  assert.equal(b.call('markReconciled', { accountId: 'A999' }).error.code, 'NOT_FOUND');
  const r = b.call('markReconciled', { accountId: bank });
  assert.ok(r.ok, JSON.stringify(r));
  assert.equal(r.data.date, '2026-10-09');
  assert.ok(b.call('markReconciled', { accountId: other, date: '2026-10-01' }).ok);
  rec = b.call('bootstrap').data.reconciled;
  assert.deepEqual([rec[bank], rec[other]], ['2026-10-09', '2026-10-01']);
  // 比較早的日子不會蓋掉比較晚的
  assert.ok(b.call('markReconciled', { accountId: bank, date: '2026-09-15' }).ok);
  assert.equal(b.call('bootstrap').data.reconciled[bank], '2026-10-09');
});

test('定期轉帳：轉出的帳戶扣、轉入的帳戶也算進帳（前一天轉進來、隔天再轉出去不會被當成不夠）；轉進信用卡的不列；待確認的轉帳兩邊都算', () => {
  const b = fresh('2026-12-11');
  const bankC = b.acct('丙銀-綜存', '銀行');
  const mainAcct = b.acct('甲銀-主帳', '銀行');
  const rent = b.acct('甲銀-雜支存戶', '銀行');
  const interest = b.acct('甲銀-利息存戶', '銀行');
  const card = b.acct('甲銀卡', '信用卡');
  const adj = (acct, qty) => assert.ok(b.call('addTransaction', { tx: { type: '調整', date: '2026-12-01', dstAccount: acct, dstSymbol: 'TWD', dstQty: qty, categoryId: '' } }).ok);
  adj(bankC, 30000); adj(mainAcct, 3400);
  const rec = (o) => { const r = b.call('upsertRecurring', { recurring: Object.assign({ freq: '每月', holiday: '不調整', type: '轉帳', srcSymbol: 'TWD', dstSymbol: 'TWD', mode: '自動入帳' }, o) }); assert.ok(r.ok, JSON.stringify(r)); return r.data.recurring.id; };
  // 12/15 丙銀 → 甲銀主帳 22,000；12/16 甲銀主帳 → 雜支存戶 22,000；12/20 丙銀 → 甲銀卡 5,000（還款，不算甲銀卡的進帳）
  const rIn = rec({ name: '[轉帳]丙銀→甲銀主帳', days: [15], startDate: '2026-12-15', srcAccount: bankC, dstAccount: mainAcct, srcQty: 22000, dstQty: 22000 });
  rec({ name: '[轉帳]甲銀主帳→雜支存戶', days: [16], startDate: '2026-12-16', srcAccount: mainAcct, dstAccount: rent, srcQty: 22000, dstQty: 22000 });
  rec({ name: '[轉帳]丙銀→甲銀卡', days: [20], startDate: '2026-12-20', srcAccount: bankC, dstAccount: card, srcQty: 5000, dstQty: 5000 });
  let cf = b.call('getCashflow', { days: 7 }).data;
  const grp = (id) => cf.accounts.find((a) => a.accountId === id);
  // 甲銀主帳：12/15 先進 22,000，12/16 再出 22,000 → 夠
  assert.deepEqual(grp(mainAcct).items.map((r) => [r.date, r.direction, r.amount, r.balanceAfter]), [['2026-12-15', 'in', 22000, 25400], ['2026-12-16', 'out', 22000, 3400]]);
  assert.equal(grp(mainAcct).shortfall, 0);
  assert.equal(grp(mainAcct).items[0].transferIn, true);
  assert.equal(grp(mainAcct).items[0].recurringId, rIn);
  // 丙銀：轉出照扣
  assert.deepEqual(grp(bankC).items.map((r) => [r.date, r.direction, r.amount, r.balanceAfter]), [['2026-12-15', 'out', 22000, 8000]]);
  // 雜支存戶：只有進帳
  assert.deepEqual(grp(rent).items.map((r) => [r.direction, r.amount, r.balanceAfter]), [['in', 22000, 22000]]);
  assert.equal(b.call('bootstrap').data.cashAlert.short.length, 0, '首頁／待辦不再提醒甲銀主帳不夠');
  // 30 天：丙銀還要還卡費 5,000（12/20），甲銀卡不會多一列「進帳」；1/15、1/16 那一輪也照算
  cf = b.call('getCashflow', { days: 40 }).data;
  assert.ok(!grp(card) || grp(card).items.every((r) => r.direction !== 'in'), '轉進信用卡的不列成進帳');
  assert.deepEqual(grp(bankC).items.map((r) => [r.date, r.amount]), [['2026-12-15', 22000], ['2026-12-20', 5000], ['2027-01-15', 22000], ['2027-01-20', 5000]]);
  assert.equal(grp(bankC).shortDate, '2027-01-15', '丙銀自己不夠還是會提醒');
  assert.deepEqual(grp(mainAcct).items.map((r) => [r.date, r.direction, r.balanceAfter]), [['2026-12-15', 'in', 25400], ['2026-12-16', 'out', 3400], ['2027-01-15', 'in', 25400], ['2027-01-16', 'out', 3400]]);
  // 真的不夠的情況還是會抓到：甲銀主帳 12/14 先要轉出 5,000（比進帳早一天）
  rec({ name: '[轉帳]甲銀主帳→利息存戶', days: [14], startDate: '2026-12-14', srcAccount: mainAcct, dstAccount: interest, srcQty: 5000, dstQty: 5000 });
  cf = b.call('getCashflow', { days: 7 }).data;
  assert.equal(grp(mainAcct).shortDate, '2026-12-14');
  assert.equal(grp(mainAcct).shortfall, 1600);
  // 待確認的轉帳（提醒確認、已產生）：兩邊都算，日期已過當作今天
  const b2 = fresh('2026-12-11');
  const a1 = b2.acct('己銀銀行', '銀行'), a2 = b2.acct('甲銀-利息存戶', '銀行');
  assert.ok(b2.call('addTransaction', { tx: { type: '調整', date: '2026-12-01', dstAccount: a1, dstSymbol: 'TWD', dstQty: 10, categoryId: '' } }).ok);
  const r2 = b2.call('upsertRecurring', { recurring: { name: '[轉帳]己銀利息→甲銀利息存戶', freq: '每月', days: [10], holiday: '不調整', startDate: '2026-12-10', type: '轉帳', srcAccount: a1, srcSymbol: 'TWD', srcQty: 15, dstAccount: a2, dstSymbol: 'TWD', dstQty: 15, mode: '提醒確認' } });
  assert.ok(r2.ok, JSON.stringify(r2));
  assert.equal(r2.data.generated.length, 1, '昨天就到期的那一期，存檔當下就產生待確認（不用等排程）');
  assert.equal(b2.ctx.FinRecurringJob.runDaily(b2.mock.state.clock.now).created, 0, '排程不會再產生一次');
  b2.mock.state.clock.now = new Date('2026-12-11T09:00:00+08:00').getTime(); b2.login();
  const cf2 = b2.call('getCashflow', { days: 7 }).data;
  const g1 = cf2.accounts.find((a) => a.accountId === a1), g2 = cf2.accounts.find((a) => a.accountId === a2);
  assert.deepEqual(g1.items.map((r) => [r.date, r.kind, r.direction, r.amount, r.balanceAfter]), [['2026-12-11', '待確認', 'out', 15, -5]]);
  assert.deepEqual(g2.items.map((r) => [r.date, r.kind, r.direction, r.amount, r.balanceAfter]), [['2026-12-11', '待確認', 'in', 15, 15]]);
  assert.equal(g1.shortfall, 5);
});

test('一進一出的定期（利息當天進、當天轉走）：進帳金額未定時，當天的轉出不算進不夠扣；其他扣款與信用卡帳單照常判斷', () => {
  const b = fresh('2027-01-08');
  const bank = b.acct('乙銀', '銀行'), save = b.acct('乙銀-利息存戶', '銀行'), loanPay = b.acct('還款專戶', '銀行');
  const card = b.acct('乙銀卡', '信用卡'), cardBank = b.acct('丁銀', '銀行');
  const adj = (acct, qty) => assert.ok(b.call('addTransaction', { tx: { type: '調整', date: '2027-01-01', dstAccount: acct, dstSymbol: 'TWD', dstQty: qty, categoryId: '' } }).ok);
  adj(bank, 12793); adj(cardBank, 1000);
  const rec = (o) => { const r = b.call('upsertRecurring', { recurring: Object.assign({ freq: '每月', holiday: '不調整', srcSymbol: 'TWD', dstSymbol: 'TWD', mode: '提醒確認' }, o) }); assert.ok(r.ok, JSON.stringify(r)); return r.data.recurring.id; };
  const incomeCat = b.call('bootstrap').data.categories.find((c) => c.type === '收入').id;
  // 1/11 利息進帳（金額未定）、同一天轉出 16；1/14 轉出 12,793（還款）
  rec({ name: '定存利息', days: [11], startDate: '2027-01-11', type: '收入', dstAccount: bank, categoryId: incomeCat });
  const out16 = rec({ name: '[轉帳]利息→利息存戶', days: [11], startDate: '2027-01-11', type: '轉帳', srcAccount: bank, dstAccount: save, srcQty: 16, dstQty: 16 });
  rec({ name: '[轉帳]信貸還款', days: [14], startDate: '2027-01-14', type: '轉帳', srcAccount: bank, dstAccount: loanPay, srcQty: 12793, dstQty: 12793 });
  let cf = b.call('getCashflow', { days: 7 }).data;
  const grp = (id) => cf.accounts.find((a) => a.accountId === id);
  assert.deepEqual(grp(bank).items.map((r) => [r.date, r.direction, r.amount, r.balanceAfter, !!r.offsetByUnknownIn]), [
    ['2027-01-11', 'in', null, 12793, false], ['2027-01-11', 'out', 16, 12793, true], ['2027-01-14', 'out', 12793, 0, false],
  ]);
  assert.equal(grp(bank).items[1].recurringId, out16);
  assert.equal(grp(bank).shortfall, 0);
  assert.equal(grp(bank).shortDate, null);
  assert.equal(cf.shortCount, 0);
  assert.equal(b.call('bootstrap').data.cashAlert.short.length, 0, '首頁／待辦不提醒');
  // 轉入的那個帳戶照樣算進帳
  assert.deepEqual(grp(save).items.map((r) => [r.direction, r.amount, r.balanceAfter]), [['in', 16, 16]]);

  // 同一天還有另一筆比較大的轉出：一筆未定進帳只抵一筆（金額小的），大的照扣 → 照常提醒
  const big = rec({ name: '[轉帳]乙銀→還款專戶', days: [11], startDate: '2027-01-11', type: '轉帳', srcAccount: bank, dstAccount: loanPay, srcQty: 500, dstQty: 500 });
  cf = b.call('getCashflow', { days: 7 }).data;
  assert.deepEqual(grp(bank).items.filter((r) => r.direction === 'out').map((r) => [r.amount, !!r.offsetByUnknownIn]), [[16, true], [500, false], [12793, false]]);
  assert.equal(grp(bank).shortDate, '2027-01-14');
  assert.equal(grp(bank).shortfall, 500);
  assert.ok(b.call('setRecurringActive', { id: big, active: false }).ok);

  // 當天是「支出」不是轉到自己的帳戶：不抵，照扣
  rec({ name: '管理費', days: [11], startDate: '2027-01-11', type: '支出', srcAccount: bank, srcQty: 30, categoryId: b.cat('午餐'), mode: '自動入帳' });
  cf = b.call('getCashflow', { days: 7 }).data;
  assert.equal(grp(bank).shortfall, 30);
  assert.ok(!grp(bank).items.find((r) => r.amount === 30).offsetByUnknownIn);

  // 沒有未定進帳的帳戶：信用卡帳單扣款不足照常顯示
  assert.ok(b.call('upsertCardSettings', { card: { accountId: card, statementDay: 5, dueDay: 12, limit: 100000, payAccountId: cardBank } }).ok);
  assert.ok(b.call('addTransaction', { tx: { type: '支出', date: '2026-12-20', srcAccount: card, srcSymbol: 'TWD', srcQty: 3000, categoryId: b.cat('午餐') } }).ok);
  cf = b.call('getCashflow', { days: 7 }).data;
  assert.equal(grp(cardBank).shortDate, '2027-01-12');
  assert.equal(grp(cardBank).shortfall, 2000);
  assert.ok(b.call('bootstrap').data.cashAlert.short.some((a) => a.accountId === cardBank), '信用卡扣款不足照常提醒');
});
