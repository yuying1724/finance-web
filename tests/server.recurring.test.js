'use strict';
/**
 * 第 4 批：定期交易（四種執行方式）、待確認、確認／略過／延後、排程、提醒信——端對端測試，透過真正的 API／排程層。
 * 直接對應 claude/verify_recurring.py 與 claude/verify_recurring_modes.py 的情境（R8~R17、M4~M13、M17、M18；
 * 到期日推算與交割天數的純數學部分已在 tests/core.recurring.test.js 驗證過，這裡驗證的是「排程＋帳本＋API」整條路徑）。
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { loadBackend } = require('./helpers/backend.js');

function fresh() {
  const b = loadBackend().setup();
  const acct = (name, type, sym = 'TWD') => {
    const r = b.call('upsertAccount', { account: { name, type, defaultSymbol: sym, institution: name } });
    assert.ok(r.ok, JSON.stringify(r));
    return r.data.account.id;
  };
  const boot = () => { const r = b.call('bootstrap'); assert.ok(r.ok, JSON.stringify(r)); return r.data; };
  const add = (tx, requestId) => b.call('addTransaction', { tx, requestId });
  const inst = (o) => { const r = b.call('upsertInstrument', { instrument: o }); assert.ok(r.ok, JSON.stringify(r)); return r.data.instrument; };
  const broker = (o) => { const r = b.call('upsertBrokerSettings', { broker: o }); assert.ok(r.ok, JSON.stringify(r)); return r.data.broker; };
  const loan = (o) => { const r = b.call('upsertLoanSettings', { loan: o }); assert.ok(r.ok, JSON.stringify(r)); return r.data.loan; };
  const recurring = (o) => b.call('upsertRecurring', { recurring: o });
  const setActive = (id, active) => b.call('setRecurringActive', { id, active });
  /** 把時間調到某一天（建立範本之前用：範本存檔當下就會產生已到期的那幾期，要測排程就得在到期日之前建立） */
  const at = (day, hour = '09:00:00') => { b.mock.state.clock.now = new Date(day + 'T' + hour + '+08:00').getTime(); b.login(); };
  const runAt = (day, hour = '09:00:00') => {
    b.mock.state.clock.now = new Date(day + 'T' + hour + '+08:00').getTime();
    b.login();
    const r = b.call('runRecurringScheduler', {});
    assert.ok(r.ok, JSON.stringify(r));
    return r.data;
  };
  const cat = (name, type = '支出') => { const c = boot().categories.find((x) => x.name === name && x.type === type); return c ? c.id : boot().categories.find((x) => x.type === type).id; };
  return Object.assign(b, { acct, boot, add, inst, broker, loan, recurring, setActive, runAt, cat, at });
}

test('範本驗證：類型與執行方式必須相容；帳戶／標的必須存在；買入的目的標的不能是現金', () => {
  const b = fresh();
  const bank = b.acct('銀行', '銀行');
  const brokerAcct = b.acct('壬證證券', '證券');
  assert.equal(b.recurring({ name: '房租', freq: '每月', days: [5], type: '支出', mode: '手動下單', srcAccount: bank, srcSymbol: 'TWD', srcQty: 15000, startDate: '2026-01-01', categoryId: b.cat('房租') }).error.code, 'VALIDATION', '手動下單只能用在買入/賣出');
  assert.equal(b.recurring({ name: '亂填', freq: '每月', days: [5], type: '支出', mode: '自動入帳', srcAccount: 'A999', srcSymbol: 'TWD', srcQty: 100, startDate: '2026-01-01', categoryId: b.cat('房租') }).error.code, 'VALIDATION', '帳戶不存在');
  const inst = b.inst({ symbol: 'VOO', name: 'Vanguard S&P500', type: '美股', quote: 'USD', decimals: 5 });
  void inst;
  assert.equal(b.recurring({ name: '定期定額', freq: '每月', days: [6], type: '買入', mode: '券商定期定額', srcAccount: bank, srcSymbol: 'TWD', dstAccount: brokerAcct, dstSymbol: 'TWD', srcQty: 3000, startDate: '2026-01-01' }).error.code, 'VALIDATION', '買入的目的標的不能是現金');
  const ok = b.recurring({ name: '房租', freq: '每月', days: [5], holiday: '順延', type: '支出', mode: '自動入帳', srcAccount: bank, srcSymbol: 'TWD', srcQty: 15000, startDate: '2026-01-01', categoryId: b.cat('房租') });
  assert.ok(ok.ok, JSON.stringify(ok));
  assert.equal(ok.data.recurring.active, true);
});

test('自動入帳：到期直接產生「有效」交易；停用的範本排程不會處理；重複執行不會重複產生（R9/R16 對應）', () => {
  const b = fresh();
  const bank = b.acct('銀行', '銀行');
  b.recurring({ name: '房租', freq: '每月', days: [5], type: '支出', mode: '自動入帳', srcAccount: bank, srcSymbol: 'TWD', srcQty: 15000, startDate: '2026-06-01', categoryId: b.cat('房租') });
  const inactiveId = b.recurring({ name: '停用中', freq: '每月', days: [5], type: '支出', mode: '自動入帳', srcAccount: bank, srcSymbol: 'TWD', srcQty: 1, startDate: '2026-06-01', categoryId: b.cat('房租') }).data.recurring.id;
  b.setActive(inactiveId, false);

  const r1 = b.runAt('2026-06-05');
  assert.equal(r1.created, 1, '只有啟用中的範本會產生');
  let d = b.boot();
  const tx = d.recent.length ? null : null; void tx;
  const list = b.call('listTransactions', { filters: { type: '支出' } }).data.items;
  assert.equal(list.length, 1);
  assert.equal(list[0].status, '有效');
  assert.equal(list[0].date, '2026-06-05');
  assert.equal(list[0].srcQty, 15000);

  // 同一天重複執行排程，不會重複產生
  const r2 = b.runAt('2026-06-05', '18:00:00');
  assert.equal(r2.created, 0);
  assert.equal(b.call('listTransactions', { filters: { type: '支出' } }).data.total, 1);
});

test('漏跑補跑：好幾個月沒執行，一次補齊，且不重複（對應 R11）', () => {
  const b = fresh();
  const bank = b.acct('銀行', '銀行');
  b.recurring({ name: '房租', freq: '每月', days: [5], type: '支出', mode: '自動入帳', srcAccount: bank, srcSymbol: 'TWD', srcQty: 15000, startDate: '2026-06-01', categoryId: b.cat('房租') });
  const r = b.runAt('2026-09-10'); // 6、7、8、9 月的 5 號都補上
  assert.equal(r.created, 4);
  const again = b.runAt('2026-09-11');
  assert.equal(again.created, 0);
});

test('提醒確認：產生待確認、不影響餘額，確認後可用不同金額入帳、確認後才計入餘額（R8/R10/R12/R14 對應）', () => {
  const b = fresh();
  const bank = b.acct('銀行', '銀行');
  b.add({ type: '調整', date: '2026-01-01', dstAccount: bank, dstSymbol: 'TWD', dstQty: 100000 });
  b.recurring({ name: '電話費', freq: '每月', days: [10], type: '支出', mode: '提醒確認', srcAccount: bank, srcSymbol: 'TWD', srcQty: 600, startDate: '2026-06-01', categoryId: b.cat('日用') });
  const r = b.runAt('2026-06-10');
  assert.equal(r.created, 1);
  const pend = b.boot().pendingConfirmations;
  assert.equal(pend.length, 1);
  assert.equal(pend[0].status, '待確認');
  const before = b.boot().balances.find((x) => x.accountId === bank && x.symbol === 'TWD').qty;
  assert.equal(before, 100000, '待確認不影響餘額');

  const c = b.call('confirmPending', { id: pend[0].id, trade: { srcQty: 650 } }); // 實際帳單比預計金額高
  assert.ok(c.ok, JSON.stringify(c));
  assert.equal(c.data.transactions[0].status, '有效');
  assert.equal(c.data.transactions[0].srcQty, 650);
  const after = b.boot().balances.find((x) => x.accountId === bank && x.symbol === 'TWD').qty;
  assert.equal(after, 100000 - 650);
  assert.equal(b.boot().pendingConfirmations.length, 0);
});

test('略過：不入帳、不再是待確認，之後排程再跑也不會重新產生（R15/R16 對應）', () => {
  const b = fresh();
  const bank = b.acct('銀行', '銀行');
  b.recurring({ name: '電話費', freq: '每月', days: [10], type: '支出', mode: '提醒確認', srcAccount: bank, srcSymbol: 'TWD', srcQty: 600, startDate: '2026-06-01', categoryId: b.cat('日用') });
  b.runAt('2026-06-10');
  const pend = b.boot().pendingConfirmations[0];
  const s = b.call('skipPending', { id: pend.id });
  assert.ok(s.ok, JSON.stringify(s));
  assert.equal(b.boot().pendingConfirmations.length, 0);
  assert.equal(b.call('listTransactions', { filters: { status: '已略過' } }).data.total, 1);
  const again = b.runAt('2026-06-10', '18:00:00');
  assert.equal(again.created, 0, '略過後不會重新產生同一（定期ID、預定日）');
});

test('券商定期定額（買入）：交割日＝成交日（0 天），待確認不影響餘額，確認後碎股 5 位小數不失真（對應 R17、M4/M5）', () => {
  const b = fresh();
  const bank = b.acct('銀行', '銀行');
  const brokerAcct = b.acct('壬證複委託', '證券');
  b.broker({ accountId: brokerAcct, market: '複委託', buySettleDays: 1, sellSettleDays: 2, calendar: '台灣+美國', settleAccountId: bank });
  b.inst({ symbol: 'VOO', name: 'Vanguard S&P500', type: '美股', quote: 'USD', decimals: 5 });
  b.add({ type: '調整', date: '2026-01-01', dstAccount: bank, dstSymbol: 'TWD', dstQty: 100000 });
  b.recurring({ name: 'VOO定期定額', freq: '每月', days: [6], type: '買入', mode: '券商定期定額', srcAccount: bank, srcSymbol: 'TWD', dstAccount: brokerAcct, dstSymbol: 'VOO', srcQty: 3000, startDate: '2026-06-01' });
  const r = b.runAt('2026-06-06'); // 週六 -> 順延（预定日6/6是週六，2026年查證：實際看排程結果即可）
  assert.equal(r.created, 1);
  const pend = b.boot().pendingConfirmations[0];
  assert.equal(pend.mode, '券商定期定額');
  assert.equal(pend.settleDate, pend.date, '交割日＝成交日（0 天）');
  const bal0 = b.boot().balances.find((x) => x.accountId === bank && x.symbol === 'TWD');
  assert.equal(bal0 ? bal0.qty : 0, 100000, '確認前餘額不受影響');

  const c = b.call('confirmPending', { id: pend.id, trade: { date: pend.date, qty: '0.13456', cashQty: '3001', amount: '94.71', fee: '0.03' } });
  assert.ok(c.ok, JSON.stringify(c));
  const t = c.data.transactions[0];
  assert.equal(t.settleDate, t.date, '確認後仍是當天交割，沒有待交割款');
  assert.equal(t.dstQty, 0.13456);
  // 到期日（交割日）本身才是餘額真正變動的那一天
  b.mock.state.clock.now = new Date(t.date + 'T09:00:00+08:00').getTime(); b.login();
  const bal1 = b.boot().balances.find((x) => x.accountId === bank && x.symbol === 'TWD').qty;
  assert.equal(bal1, 100000 - 3001);
  const pending1 = b.boot().pending;
  assert.equal(pending1.length, 0, '券商定期定額當天交割，沒有待交割款');
});

test('待辦確認買入、賣出：手續費和稅款是負數或不是數字、股數和金額不是大於 0，就擋下、不入帳；手續費和稅款 0 或空白可以', () => {
  const b = fresh();
  const bank = b.acct('銀行', '銀行'), sec = b.acct('證券', '證券');
  b.broker({ accountId: sec, market: '台股', buySettleDays: 2, sellSettleDays: 2, calendar: '台灣', settleAccountId: bank });
  b.inst({ symbol: '0056', name: '元大高股息', type: 'ETF', quote: 'TWD', decimals: 0 });
  b.at('2026-03-01');
  const base = { freq: '每月', days: [4], mode: '手動下單', startDate: '2026-03-01' };
  b.recurring({ ...base, name: '買', type: '買入', srcAccount: bank, srcSymbol: 'TWD', srcQty: 1000, dstAccount: sec, dstSymbol: '0056' });
  b.recurring({ ...base, name: '賣', type: '賣出', srcAccount: sec, srcSymbol: '0056', srcQty: 10, dstAccount: bank, dstSymbol: 'TWD' });
  b.runAt('2026-03-04');
  const trade = { date: '2026-03-04', qty: 10, amount: 1000, cashQty: 1000 };
  const pend = (type) => b.boot().pendingConfirmations.find((t) => t.type === type);
  for (const [type, good] of [['買入', { fee: 0, tax: '' }], ['賣出', { fee: '', tax: '0' }]]) {
    const p = pend(type); assert.ok(p, type);
    for (const [k, label] of [['fee', '手續費'], ['tax', '稅款']]) for (const [v, msg] of [[-5, '不能是負數'], ['-5', '不能是負數'], ['abc', '不是有效的數字']]) {
      const r = b.call('confirmPending', { id: p.id, trade: { ...trade, [k]: v } });
      assert.equal(r.ok, false, type + k + v); assert.equal(r.error.code, 'VALIDATION');
      assert.deepEqual(r.error.details.errors, [{ field: k, message: label + msg }]);
      assert.ok(pend(type), '還是待確認，沒有入帳');
    }
    for (const [k, label] of [['qty', '股數'], ['amount', '成交金額'], ['cashQty', type === '買入' ? '實付金額' : '實收金額']]) {
      for (const [v, msg] of [[0, label + '必須大於 0'], ['0', label + '必須大於 0'], [-5, label + '必須大於 0'], ['abc', label + '不是有效的數字'], ['', '請輸入' + label], [' ', '請輸入' + label], [null, '請輸入' + label]]) {
        const r = b.call('confirmPending', { id: p.id, trade: { ...trade, [k]: v } });
        assert.equal(r.ok, false, type + k + v); assert.deepEqual(r.error.details.errors, [{ field: k, message: msg }]);
        const now = pend(type); assert.ok(now, '還是待確認，沒有入帳'); assert.equal(now.updatedAt, p.updatedAt, '完全沒動到');
      }
    }
    const r = b.call('confirmPending', { id: p.id, trade: { ...trade, ...good } });
    assert.ok(r.ok, JSON.stringify(r)); const t = r.data.transactions[0];
    assert.deepEqual([t.status, t.fee, t.tax, t.amount], ['有效', 0, 0, 1000]);
  }
});

test('待辦確認支出、收入、轉帳、換匯：金額不是大於 0 就擋下、整筆不動；沒改金額照原本的入帳，金額未定的要先填', () => {
  const b = fresh();
  const bank = b.acct('銀行', '銀行'), bank2 = b.acct('銀行二', '銀行'), usd = b.acct('美元', '銀行', 'USD');
  b.at('2026-03-01');
  const base = { freq: '每月', days: [4], mode: '提醒確認', startDate: '2026-03-01' }, hint = '；這一期真的是 0 元的話，請按「略過」';
  const src = { srcAccount: bank, srcSymbol: 'TWD' }, food = b.cat('日用'), inc = b.call('bootstrap').data.categories.find((c) => c.type === '收入').id;
  const kinds = [
    ['支出', { ...src, categoryId: food }, { srcQty: 100 }, [['srcQty', '金額']]],
    ['收入', { dstAccount: bank, dstSymbol: 'TWD', categoryId: inc }, { dstQty: 100 }, [['dstQty', '金額']]],
    ['轉帳', { ...src, dstAccount: bank2, dstSymbol: 'TWD' }, { srcQty: 100, dstQty: 100 }, [['srcQty', '金額']]],
    ['換匯', { ...src, dstAccount: usd, dstSymbol: 'USD' }, { srcQty: 3200, dstQty: 100 }, [['srcQty', '賣出金額'], ['dstQty', '買入金額']]],
  ];
  for (const [type, o, qty] of kinds) { b.recurring({ ...base, ...o, ...qty, name: type + '有金額', type }); b.recurring({ ...base, ...o, name: type + '未定', type }); }
  b.runAt('2026-03-04');
  const pend = (name) => b.boot().pendingConfirmations.find((t) => t.templateName === name);
  const total = () => b.call('listTransactions', { filters: { status: '有效' } }).data.total;
  for (const [type, , qty, sides] of kinds) {
    const p = pend(type + '有金額'), open = pend(type + '未定'), before = total();
    const bad = (item, trade, field, msg) => {
      const r = b.call('confirmPending', { id: item.id, ...(trade ? { trade } : {}) });
      assert.equal(r.ok, false, type + JSON.stringify(trade)); assert.deepEqual(r.error.details.errors, [{ field, message: msg }]);
      assert.deepEqual([pend(item.templateName).updatedAt, total()], [item.updatedAt, before], '整筆不動，還是待確認');
    };
    for (const [k, label] of sides) for (const [v, msg] of [[0, label + '必須大於 0' + hint], ['0', label + '必須大於 0' + hint], [-5, label + '必須大於 0'], ['abc', label + '不是有效的數字']]) bad(p, { ...qty, [k]: v }, k, msg);
    bad(open, null, sides[0][0], '請輸入' + sides[0][1]); bad(open, {}, sides[0][0], '請輸入' + sides[0][1]);
    const vals = (r) => { assert.ok(r.ok, JSON.stringify(r)); const t = r.data.transactions[0]; return Object.fromEntries(Object.keys(qty).map((k) => [k, t[k]])); };
    assert.deepEqual(vals(b.call('confirmPending', { id: p.id, trade: { date: '2026-03-04' } })), qty, '沒改金額');
    assert.deepEqual(vals(b.call('confirmPending', { id: open.id, trade: qty })), qty, '確認時才填');
  }
});

test('手動下單：當天提醒不影響餘額；延後不會多產生一筆；確認時依「實際成交日」重算交割日（對應 M6/M7/M8/M9/M10/M11）', () => {
  const b = fresh();
  const bank = b.acct('銀行', '銀行');
  const brokerAcct = b.acct('壬證證券', '證券');
  b.broker({ accountId: brokerAcct, market: '台股', buySettleDays: 2, sellSettleDays: 2, calendar: '台灣', settleAccountId: bank });
  b.inst({ symbol: '00631L', name: '元大台灣50正2', type: 'ETF', quote: 'TWD', decimals: 0 });
  b.add({ type: '調整', date: '2026-01-01', dstAccount: bank, dstSymbol: 'TWD', dstQty: 500000 });
  b.at('2026-03-01');
  b.recurring({ name: '正二不定額', freq: '每月', days: [4], type: '買入', mode: '手動下單', srcAccount: bank, srcSymbol: 'TWD', dstAccount: brokerAcct, dstSymbol: '00631L', srcQty: 20000, startDate: '2026-03-01' });
  const wed = '2026-03-04';
  const r = b.runAt(wed);
  assert.equal(r.created, 1);
  let pend = b.boot().pendingConfirmations[0];
  assert.equal(pend.date, wed);
  const balBefore = b.boot().balances.find((x) => x.accountId === bank && x.symbol === 'TWD').qty;
  assert.equal(balBefore, 500000, '待確認（尚未下單）不影響餘額');

  // 延後到隔天，仍是同一筆待確認
  const pp = b.call('postponePending', { id: pend.id, date: '2026-03-05' });
  assert.ok(pp.ok, JSON.stringify(pp));
  assert.equal(b.boot().pendingConfirmations.length, 1);
  assert.equal(b.boot().pendingConfirmations[0].date, '2026-03-05');

  // 隔天實際下單：100 股、實付 20020
  const c = b.call('confirmPending', { id: pend.id, trade: { date: '2026-03-05', qty: '100', cashQty: '20020', amount: '20000', fee: '20' } });
  assert.ok(c.ok, JSON.stringify(c));
  const t = c.data.transactions[0];
  assert.equal(t.date, '2026-03-05');
  assert.equal(t.settleDate, '2026-03-09', '依實際成交日（週四）+2 個營業日＝週一 3/9，不是提醒日 3/4 起算');

  // 交割前（3/6，成交日之後、交割日 3/9 之前）：銀行餘額不變、股票已入帳、有待交割款
  b.mock.state.clock.now = new Date('2026-03-06T09:00:00+08:00').getTime(); b.login();
  const holdingsMid = b.call('getHoldings', { asOf: '2026-03-06' }).data.positions;
  const pos = holdingsMid.find((p) => p.symbol === '00631L');
  assert.equal(pos.qty, 100, '成交日起就計入持倉');
  const balMid = b.boot().balances.find((x) => x.accountId === bank && x.symbol === 'TWD').qty;
  assert.equal(balMid, 500000, '交割前銀行餘額不變（與銀行 App 一致）');
  const pendingList = b.boot().pending;
  assert.equal(pendingList.length, 1);
  assert.equal(pendingList[0].qty, -20020, '待交割款只來自手動下單這筆');
});

test('貸款還款範本：自動入帳直接產生同群組的轉帳(本金)+支出(利息)；提醒確認則產生待確認、群組一次確認（對應貸款還款流程）', () => {
  const b = fresh();
  const bank = b.acct('銀行', '銀行');
  const loanAcct = b.acct('房貸', '貸款');
  b.add({ type: '調整', date: '2026-01-01', dstAccount: bank, dstSymbol: 'TWD', dstQty: 500000 });
  b.add({ type: '轉帳', date: '2026-01-15', srcAccount: loanAcct, srcSymbol: 'TWD', srcQty: 120000, dstAccount: bank, dstSymbol: 'TWD', dstQty: 120000 });
  b.loan({ accountId: loanAcct, principal: 120000, rate: 12, terms: 12, startDate: '2026-01-15', payDay: 15, method: '本息平均攤還', payAccountId: bank });
  b.at('2026-02-01');
  b.recurring({ name: '房貸月付', freq: '每月', days: [15], type: '貸款還款', mode: '提醒確認', srcAccount: bank, dstAccount: loanAcct, startDate: '2026-02-01' });
  const r = b.runAt('2026-02-15');
  assert.equal(r.created, 2, '本金+利息兩筆');
  const pend = b.boot().pendingConfirmations;
  assert.equal(pend.length, 2);
  assert.equal(pend[0].groupId, pend[1].groupId);
  const c = b.call('confirmPending', { id: pend[0].id }); // 沒有 trade：群組一次確認，金額已由攤還表算好
  assert.ok(c.ok, JSON.stringify(c));
  assert.equal(c.data.transactions.length, 2);
  assert.ok(c.data.transactions.every((t) => t.status === '有效'));
  assert.equal(b.boot().pendingConfirmations.length, 0);
});

test('貸款還款遇假日順延：期別用原訂還款日找，不會跳到下一期（11/15 週日順延到 11/16 仍是第 1 期）', () => {
  const b = fresh();
  const bank = b.acct('銀行', '銀行');
  const loanAcct = b.acct('信貸', '貸款');
  b.add({ type: '調整', date: '2026-10-01', dstAccount: bank, dstSymbol: 'TWD', dstQty: 500000 });
  b.add({ type: '轉帳', date: '2026-10-15', srcAccount: loanAcct, srcSymbol: 'TWD', srcQty: 900000, dstAccount: bank, dstSymbol: 'TWD', dstQty: 900000 });
  b.loan({ accountId: loanAcct, principal: 900000, rate: 2.5, terms: 84, startDate: '2026-10-15', payDay: 15, method: '本息平均攤還', payAccountId: bank, payment: 11689, interestBasis: '按月' });
  b.recurring({ name: '信貸還款', freq: '每月', days: [15], holiday: '順延', type: '貸款還款', mode: '自動入帳', srcAccount: bank, dstAccount: loanAcct, startDate: '2026-11-01' });
  const sched = b.call('getLoanSchedule', { accountId: loanAcct }).data.schedule;
  b.runAt('2026-11-16');
  const rows = () => b.call('listTransactions', { filters: {}, limit: 200 }).data.items.filter((t) => t.recurringId).sort((x, y) => (x.date + x.type < y.date + y.type ? -1 : 1));
  let r = rows();
  assert.deepEqual(r.map((t) => [t.date, t.plannedDate, t.type, t.srcQty]).sort(), [['2026-11-16', '2026-11-15', '支出', sched[0].interest], ['2026-11-16', '2026-11-15', '轉帳', sched[0].principal]].sort());
  assert.ok(r.every((t) => /第 1 期/.test(t.note)), '順延後還是第 1 期');
  b.runAt('2026-12-15');
  r = rows().filter((t) => t.plannedDate === '2026-12-15');
  assert.deepEqual(r.map((t) => t.srcQty).sort(), [sched[1].interest, sched[1].principal].sort());
  assert.ok(r.every((t) => /第 2 期/.test(t.note)));
});

test('確認買入待確認時沒有帶實際成交結果會被擋下（避免產生金額是空的交易）', () => {
  const b = fresh();
  const bank = b.acct('銀行', '銀行');
  const brokerAcct = b.acct('壬證證券', '證券');
  b.broker({ accountId: brokerAcct, market: '台股', buySettleDays: 2, sellSettleDays: 2, calendar: '台灣', settleAccountId: bank });
  b.inst({ symbol: '00631L', name: '元大台灣50正2', type: 'ETF', quote: 'TWD', decimals: 0 });
  b.recurring({ name: '正二不定額', freq: '每月', days: [4], type: '買入', mode: '手動下單', srcAccount: bank, srcSymbol: 'TWD', dstAccount: brokerAcct, dstSymbol: '00631L', srcQty: 20000, startDate: '2026-03-01' });
  b.runAt('2026-03-04');
  const pend = b.boot().pendingConfirmations[0];
  const r = b.call('confirmPending', { id: pend.id });
  assert.equal(r.error.code, 'VALIDATION');
  assert.equal(b.boot().pendingConfirmations.length, 1, '沒有成功確認，仍然是待確認');
});

test('資金備妥提醒信：券商定期定額到期日前一個營業日會寄信；手動下單當天會寄「今天該買」的信', () => {
  const b = fresh();
  const bank = b.acct('銀行', '銀行');
  const brokerAcct = b.acct('壬證複委託', '證券');
  b.broker({ accountId: brokerAcct, market: '複委託', buySettleDays: 1, sellSettleDays: 2, calendar: '台灣+美國', settleAccountId: bank });
  b.inst({ symbol: 'VOO', name: 'Vanguard S&P500', type: '美股', quote: 'USD', decimals: 5 });
  b.recurring({ name: 'VOO定期定額', freq: '每月', days: [10], type: '買入', mode: '券商定期定額', srcAccount: bank, srcSymbol: 'TWD', dstAccount: brokerAcct, dstSymbol: 'VOO', srcQty: 3000, startDate: '2026-06-01', remindDays: 1 });
  b.mock.state.mail.length = 0;
  const r = b.runAt('2026-06-09'); // 6/10 前一個營業日（週三）
  void r;
  const fundingMail = b.mock.state.mail.filter((m) => m.subject.indexOf('資金備妥') >= 0);
  assert.ok(fundingMail.length >= 1, '應該寄出資金備妥提醒信');

  const brokerAcct2 = b.acct('壬證證券', '證券');
  b.broker({ accountId: brokerAcct2, market: '台股', buySettleDays: 2, sellSettleDays: 2, calendar: '台灣', settleAccountId: bank });
  b.inst({ symbol: '00631L', name: '元大台灣50正2', type: 'ETF', quote: 'TWD', decimals: 0 });
  b.recurring({ name: '正二不定額', freq: '每月', days: [11], type: '買入', mode: '手動下單', srcAccount: bank, srcSymbol: 'TWD', dstAccount: brokerAcct2, dstSymbol: '00631L', srcQty: 20000, startDate: '2026-06-01' });
  b.mock.state.mail.length = 0;
  b.runAt('2026-06-11');
  const todayMail = b.mock.state.mail.filter((m) => m.subject.indexOf('今天該買') >= 0);
  assert.ok(todayMail.length >= 1, '手動下單當天應該寄提醒信');
});

test('待確認放太久會寄提醒信', () => {
  const b = fresh();
  const bank = b.acct('銀行', '銀行');
  b.recurring({ name: '電話費', freq: '每月', days: [10], type: '支出', mode: '提醒確認', srcAccount: bank, srcSymbol: 'TWD', srcQty: 600, startDate: '2026-06-01', categoryId: b.cat('日用') });
  b.runAt('2026-06-10');
  b.mock.state.mail.length = 0;
  b.runAt('2026-06-14'); // 放了 4 天
  const staleMail = b.mock.state.mail.filter((m) => m.subject.indexOf('放了好幾天') >= 0);
  assert.ok(staleMail.length >= 1);
});

test('建議金額出現在手動下單模式的待確認清單裡（有部位時用平均成本當基準）', () => {
  const b = fresh();
  const bank = b.acct('銀行', '銀行');
  const brokerAcct = b.acct('壬證證券', '證券');
  b.broker({ accountId: brokerAcct, market: '台股', buySettleDays: 2, sellSettleDays: 2, calendar: '台灣', settleAccountId: bank });
  b.inst({ symbol: '00631L', name: '元大台灣50正2', type: 'ETF', quote: 'TWD', decimals: 0 });
  b.add({ type: '調整', date: '2026-01-01', dstAccount: bank, dstSymbol: 'TWD', dstQty: 500000 });
  // 先建立一個部位：均價 100
  b.add({ type: '買入', date: '2026-02-01', settleDate: '2026-02-03', srcAccount: bank, srcSymbol: 'TWD', srcQty: 10000, dstAccount: brokerAcct, dstSymbol: '00631L', dstQty: 100, amount: 10000, fee: 0, tax: 0 });
  b.recurring({ name: '正二不定額', freq: '每月', days: [4], type: '買入', mode: '手動下單', srcAccount: bank, srcSymbol: 'TWD', dstAccount: brokerAcct, dstSymbol: '00631L', srcQty: 20000, startDate: '2026-03-01' });
  b.runAt('2026-03-04');
  // 手動把現價設低於基準 5% 以上（94），驗證建議金額出現且方向正確
  const priceSheet = b.ss.sheet('價格');
  const dump = priceSheet.dump();
  const rowIdx = dump.findIndex((row) => row[0] === '00631L');
  assert.ok(rowIdx >= 0, '找不到 00631L 的價格列');
  priceSheet.poke(rowIdx + 1, 2, 94);
  const pend = b.boot().pendingConfirmations[0];
  assert.ok(pend.suggested, JSON.stringify(pend));
  assert.equal(pend.suggested.amount, 24000);
});

test('未來 30 天預覽（bootstrap.upcoming）：定期到期、信用卡繳款、貸款本期都列出，已產生的定期不重複，只加總基準幣別', () => {
  const b = loadBackend().setup();
  const acct = (name, type, sym = 'TWD') => b.call('upsertAccount', { account: { name, type, defaultSymbol: sym, institution: name } }).data.account.id;
  const bank = acct('銀行', '銀行'), card = acct('丙銀-子卡一', '信用卡'), loan = acct('房貸', '貸款'), usd = acct('美元帳戶', '銀行', 'USD');
  const boot0 = b.call('bootstrap').data;
  const cat = (n) => boot0.categories.find((c) => c.name === n && c.type === '支出').id;
  // 今天 2026-03-10。定期：每月 15 號房租 20,000（自動入帳）；每月 20 號美元訂閱 10 USD
  assert.ok(b.call('upsertRecurring', { recurring: { name: '房租', freq: '每月', days: [15], holiday: '不調整', startDate: '2026-01-15', type: '支出', srcAccount: bank, srcSymbol: 'TWD', srcQty: 20000, categoryId: cat('房租房貸'), mode: '自動入帳' } }).ok);
  assert.ok(b.call('upsertRecurring', { recurring: { name: '美元訂閱', freq: '每月', days: [20], holiday: '不調整', startDate: '2026-01-20', type: '支出', srcAccount: usd, srcSymbol: 'USD', srcQty: 10, categoryId: cat('房租房貸'), mode: '自動入帳' } }).ok);
  // 信用卡：每月 12 號結帳、28 號繳；上期（1/13～2/12）刷了 5,000 → 2/28 到期，今天 3/10 已逾期，也要列出來
  assert.ok(b.call('upsertCardSettings', { card: { accountId: card, statementDay: 12, dueDay: 28, limit: 100000 } }).ok);
  assert.ok(b.call('addTransaction', { tx: { type: '支出', date: '2026-02-05', srcAccount: card, srcSymbol: 'TWD', srcQty: 5000, categoryId: cat('房租房貸') } }).ok);
  // 貸款：每月 25 號還款
  assert.ok(b.call('upsertLoanSettings', { loan: { accountId: loan, principal: 1200000, rate: 2.0, terms: 240, startDate: '2026-01-25', payDay: 25, method: '本息平均攤還' } }).ok);
  const up = b.call('bootstrap').data.upcoming;
  assert.equal(up.from, '2026-03-10'); assert.equal(up.to, '2026-04-09');
  const names = up.items.map((x) => x.kind + ':' + x.name + '@' + x.date);
  assert.ok(names.includes('定期:房租@2026-03-15'), names.join(' | '));
  assert.ok(names.includes('定期:美元訂閱@2026-03-20'));
  assert.ok(names.some((n) => n.startsWith('信用卡:丙銀-子卡一@2026-02-28')), names.join(' | '));
  assert.equal(up.items.find((x) => x.kind === '信用卡').overdue, true);
  assert.ok(names.some((n) => n.startsWith('貸款:房貸 第') && n.endsWith('@2026-03-25')));
  assert.ok(!names.includes('定期:房租@2026-04-15'), '4/15 超過 30 天');
  assert.equal(up.items[0].date <= up.items[1].date, true, '依日期排序');
  const loanItem = up.items.find((x) => x.kind === '貸款');
  assert.equal(up.totalOut, 20000 + 5000 + loanItem.amount, '美元的不加總');
  assert.equal(up.hasForeign, true);
  // 排程跑過（3/15 已產生房租）之後，房租那筆不再出現在預覽
  b.mock.state.clock.now = new Date('2026-03-16T09:00:00+08:00').getTime(); b.login();
  assert.ok(b.call('runRecurringScheduler', {}).ok);
  const up2 = b.call('bootstrap').data.upcoming;
  assert.ok(!up2.items.some((x) => x.name === '房租' && x.date === '2026-03-15'));
});

test('新增／修改範本當下就產生已到期的那幾期（不用等隔天早上的排程）；排程不會重複產生；處理過的不會再出現', () => {
  const b = fresh();
  const bank = b.acct('銀行', '銀行');
  b.add({ type: '調整', date: '2026-01-01', dstAccount: bank, dstSymbol: 'TWD', dstQty: 100000 });
  const pend = () => b.boot().pendingConfirmations;
  b.at('2026-12-21', '10:30:00'); // 早上 7 點的排程已經跑過，10:30 才新增今天到期的規則
  const mk = (o) => b.recurring(Object.assign({ freq: '每N個月', days: [6], holiday: '不調整', startDate: '2026-12-21', type: '收入', mode: '提醒確認', dstAccount: bank, dstSymbol: 'TWD', categoryId: b.cat('利息收入', '收入') }, o));

  // 今天到期：新增當下就進待辦
  const r = mk({ name: '利息-半年' });
  assert.ok(r.ok, JSON.stringify(r));
  assert.equal(r.data.generated.length, 1);
  assert.deepEqual([r.data.generated[0].status, r.data.generated[0].date, r.data.generated[0].plannedDate], ['待確認', '2026-12-21', '2026-12-21']);
  assert.equal(r.data.recurring.lastRun, '2026-12-21', '回傳的是產生之後最新的範本');
  assert.equal(pend().length, 1);
  // 回傳的更新時間可以直接拿來再編輯（不會被當成衝突）；再存一次不會多產生
  const again = b.call('upsertRecurring', { recurring: Object.assign({}, r.data.recurring, { days: [6], note: '改備註' }), expectedUpdatedAt: r.data.recurring.updatedAt });
  assert.ok(again.ok, JSON.stringify(again));
  assert.equal(again.data.generated.length, 0);
  assert.equal(pend().length, 1);
  // 隔天早上的排程也不會再產生一次
  assert.equal(b.runAt('2026-12-22', '07:00:00').created, 0);
  // 略過之後再編輯：那一期不會跑回來
  assert.ok(b.call('skipPending', { id: pend()[0].id }).ok);
  const cur = b.boot().recurring.find((t) => t.id === r.data.recurring.id);
  const e2 = b.call('upsertRecurring', { recurring: Object.assign({}, cur, { days: [6], note: '再改' }), expectedUpdatedAt: cur.updatedAt });
  assert.equal(e2.data.generated.length, 0);
  assert.equal(pend().length, 0);

  // 還沒到期的規則：不產生
  assert.equal(mk({ name: '下個月才開始', startDate: '2027-01-21' }).data.generated.length, 0);
  // 自動入帳：跟排程一樣直接入帳
  const auto = mk({ name: '固定收入', mode: '自動入帳', dstQty: 500 });
  assert.deepEqual(auto.data.generated.map((t) => [t.status, t.dstQty]), [['有效', 500]]);
  // 起始日填得比今天早：跟排程一樣把之前的期數都補出來（6/21、12/21），回傳有幾筆讓畫面提示
  const old = mk({ name: '起始日填半年前', startDate: '2026-06-21' });
  assert.deepEqual(old.data.generated.map((t) => t.plannedDate), ['2026-06-21', '2026-12-21']);
  // 修改還沒產生今天這期的舊規則（例如部署前就新增的）：存檔時補上
  const late = mk({ name: '先停用再處理', startDate: '2027-06-21' });
  const moved = b.call('upsertRecurring', { recurring: Object.assign({}, late.data.recurring, { days: [6], startDate: '2026-12-21' }), expectedUpdatedAt: late.data.recurring.updatedAt });
  assert.equal(moved.data.generated.length, 1, '編輯後變成今天到期：存檔當下產生');
  // 停用中的規則：編輯不會產生
  const off = mk({ name: '停用中', startDate: '2027-06-21' });
  const offRow = b.setActive(off.data.recurring.id, false).data.recurring;
  const offEdit = b.call('upsertRecurring', { recurring: Object.assign({}, offRow, { days: [6], startDate: '2026-12-21' }), expectedUpdatedAt: offRow.updatedAt });
  assert.ok(offEdit.ok, JSON.stringify(offEdit));
  assert.equal(offEdit.data.generated.length, 0);
});
