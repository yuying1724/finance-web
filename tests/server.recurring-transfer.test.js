'use strict';
/**
 * 定期範本的「確認後轉到」（收入＋提醒確認，例如利息）：在待辦確認金額時，連帶記一筆同金額的轉帳，
 * 從入帳帳戶轉到指定帳戶；入帳帳戶就是那個帳戶就不轉；作廢／還原那筆收入時連帶的轉帳一起處理。
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { loadBackend } = require('./helpers/backend.js');

function fresh() {
  const b = loadBackend().setup();
  b.acct = (name, type = '銀行', sym = 'TWD') => {
    const r = b.call('upsertAccount', { account: { name, type, defaultSymbol: sym, institution: name } });
    assert.ok(r.ok, JSON.stringify(r));
    return r.data.account.id;
  };
  b.boot = () => { const r = b.call('bootstrap'); assert.ok(r.ok, JSON.stringify(r)); return r.data; };
  b.runAt = (day, hour = '09:00:00') => {
    b.mock.state.clock.now = new Date(day + 'T' + hour + '+08:00').getTime();
    b.login();
    const r = b.call('runRecurringScheduler', {});
    assert.ok(r.ok, JSON.stringify(r));
    return r.data;
  };
  b.intCat = () => b.boot().categories.find((x) => x.name === '利息收入' && x.type === '收入').id;
  /** 利息範本：每月 21 號進 dst，金額每次確認；extra 可帶 confirmTransferTo */
  b.interest = (dst, extra = {}) => b.call('upsertRecurring', { recurring: Object.assign({ name: '甲銀-利息', freq: '每月', days: [21], holiday: '不調整', startDate: '2026-12-01',
    type: '收入', mode: '提醒確認', dstAccount: dst, dstSymbol: 'TWD', categoryId: b.intCat() }, extra) });
  b.txs = (filters = {}) => b.call('listTransactions', { filters: Object.assign({ includeVoid: true }, filters), limit: 200 }).data.items;
  b.bal = (id) => { const x = b.boot().balances.find((r) => r.accountId === id && r.symbol === 'TWD'); return x ? x.qty : 0; };
  b.pending = () => b.boot().pendingConfirmations;
  return b;
}

test('範本驗證：確認後轉到只能用在「收入＋提醒確認」，帳戶要存在、幣別要相同；可以設定、修改、清掉；沒帶就是空的', () => {
  const b = fresh();
  const main = b.acct('甲銀-活存'), save = b.acct('甲銀-利息存戶'), usd = b.acct('甲銀-美元', '銀行', 'USD');
  const plain = b.interest(main);
  assert.ok(plain.ok, JSON.stringify(plain));
  assert.equal(plain.data.recurring.confirmTransferTo, '', '沒帶就不設');

  const bad = (extra, msg) => { const r = b.interest(main, extra); assert.equal(r.ok, false, msg); assert.equal(r.error.code, 'VALIDATION', msg); assert.equal(r.error.details.errors[0].field, 'confirmTransferTo', msg); };
  bad({ confirmTransferTo: 'A999' }, '帳戶不存在');
  bad({ confirmTransferTo: usd }, '幣別不同');
  bad({ confirmTransferTo: save, mode: '自動入帳', dstQty: 10 }, '自動入帳沒有確認這一步');
  const exp = b.call('upsertRecurring', { recurring: { name: '電話費', freq: '每月', days: [10], type: '支出', mode: '提醒確認', srcAccount: main, srcSymbol: 'TWD', srcQty: 600, startDate: '2026-12-01',
    categoryId: b.boot().categories.find((x) => x.type === '支出').id, confirmTransferTo: save } });
  assert.equal(exp.error.code, 'VALIDATION', '支出不能設');

  const ok = b.interest(main, { confirmTransferTo: save });
  assert.ok(ok.ok, JSON.stringify(ok));
  assert.equal(ok.data.recurring.confirmTransferTo, save);
  assert.equal(b.boot().recurring.find((t) => t.id === ok.data.recurring.id).confirmTransferTo, save, '存進試算表、重新讀得到');
  // 入帳帳戶本身就是目標帳戶：可以設（確認時不會產生轉帳）
  assert.ok(b.interest(save, { name: '利息存戶自己的利息', confirmTransferTo: save }).ok);
  // 修改時清掉
  const cur = ok.data.recurring;
  const cleared = b.call('upsertRecurring', { recurring: Object.assign({}, cur, { days: [21], confirmTransferTo: '' }), expectedUpdatedAt: cur.updatedAt });
  assert.ok(cleared.ok, JSON.stringify(cleared));
  assert.equal(cleared.data.recurring.confirmTransferTo, '');
});

test('確認利息：同時記一筆同金額的轉帳（入帳帳戶→確認後轉到的帳戶），日期預設同一天；重送同一個請求不會多記', () => {
  const b = fresh();
  const main = b.acct('甲銀-活存'), save = b.acct('甲銀-利息存戶');
  const rid = b.interest(main, { confirmTransferTo: save }).data.recurring.id;
  assert.equal(b.runAt('2026-12-21').created, 1);
  const p = b.pending()[0];
  assert.equal(p.confirmTransferTo, save, '待確認清單帶出會轉到哪個帳戶（畫面用來顯示轉帳日期）');
  assert.equal(b.txs().length, 1, '確認之前沒有轉帳');

  const params = { id: p.id, trade: { date: '2026-12-21', dstQty: 123, dstAccount: main }, requestId: 'req-int-1' };
  const c = b.call('confirmPending', params);
  assert.ok(c.ok, JSON.stringify(c));
  assert.equal(c.data.transactions.length, 2);
  const [inc, xfer] = c.data.transactions;
  assert.deepEqual([inc.type, inc.status, inc.dstAccount, inc.dstQty, inc.recurringId], ['收入', '有效', main, 123, rid]);
  assert.deepEqual([xfer.type, xfer.status, xfer.date, xfer.srcAccount, xfer.srcQty, xfer.dstAccount, xfer.dstQty, xfer.srcSymbol, xfer.dstSymbol],
    ['轉帳', '有效', '2026-12-21', main, 123, save, 123, 'TWD', 'TWD']);
  assert.equal(xfer.relatedTxId, inc.id, '轉帳記著是哪一筆利息帶出來的');
  assert.equal(xfer.recurringId, '', '轉帳不算這條規則的一期（不影響去重、下一次的推算）');
  assert.match(xfer.note, /甲銀-利息.*確認後轉到 甲銀-利息存戶/);
  assert.equal(b.bal(main), 0, '進來又轉走');
  assert.equal(b.bal(save), 123);

  // 網路重試（同一個 requestId）：不會再記一次
  assert.deepEqual(b.call('confirmPending', params).data, c.data);
  assert.equal(b.txs().length, 2);
  assert.equal(b.bal(save), 123);
  // 下個月照常產生下一筆待確認
  assert.equal(b.runAt('2027-01-21').created, 1);
});

test('確認利息：轉帳日期可以改；日期格式不對就整筆不確認', () => {
  const b = fresh();
  const main = b.acct('甲銀-活存'), save = b.acct('甲銀-利息存戶');
  b.interest(main, { confirmTransferTo: save });
  b.runAt('2026-12-21');
  const p = b.pending()[0];
  const bad = b.call('confirmPending', { id: p.id, trade: { date: '2026-12-21', dstQty: 88, transferDate: '2026-13-40' } });
  assert.equal(bad.error.code, 'VALIDATION');
  assert.equal(bad.error.details.errors[0].field, 'transferDate');
  assert.equal(b.pending().length, 1, '還是待確認');
  assert.equal(b.txs().length, 1, '沒有記轉帳');

  const c = b.call('confirmPending', { id: p.id, trade: { date: '2026-12-21', dstQty: 88, transferDate: '2026-12-23' } });
  assert.ok(c.ok, JSON.stringify(c));
  assert.deepEqual(c.data.transactions.map((t) => [t.type, t.date, t.type === '收入' ? t.dstQty : t.srcQty]), [['收入', '2026-12-21', 88], ['轉帳', '2026-12-23', 88]]);
});

test('不產生轉帳：範本沒設、入帳帳戶就是目標帳戶、確認時把入帳帳戶改成目標帳戶', () => {
  const b = fresh();
  const main = b.acct('甲銀-活存'), save = b.acct('甲銀-利息存戶');
  b.interest(main, { name: '沒設的利息' });
  b.interest(save, { name: '利息存戶自己的利息', confirmTransferTo: save });
  b.interest(main, { name: '這次直接進利息存戶', confirmTransferTo: save });
  assert.equal(b.runAt('2026-12-21').created, 3);
  const by = (name) => b.pending().find((t) => t.templateName === name);
  assert.equal(by('沒設的利息').confirmTransferTo, undefined);

  let c = b.call('confirmPending', { id: by('沒設的利息').id, trade: { dstQty: 10 } });
  assert.equal(c.data.transactions.length, 1, '沒設：跟以前一樣只有收入');
  c = b.call('confirmPending', { id: by('利息存戶自己的利息').id, trade: { dstQty: 20 } });
  assert.equal(c.data.transactions.length, 1, '入帳帳戶就是目標帳戶：不轉');
  c = b.call('confirmPending', { id: by('這次直接進利息存戶').id, trade: { dstQty: 30, dstAccount: save } });
  assert.equal(c.data.transactions.length, 1, '確認時改成直接進目標帳戶：不轉');
  assert.equal(c.data.transactions[0].dstAccount, save);

  assert.equal(b.txs({ type: '轉帳' }).length, 0);
  assert.equal(b.bal(main), 10);
  assert.equal(b.bal(save), 50);
});

test('沒帶修改資料直接確認（金額用範本預設的）：一樣連帶記轉帳', () => {
  const b = fresh();
  const main = b.acct('甲銀-活存'), save = b.acct('甲銀-利息存戶');
  b.interest(main, { confirmTransferTo: save, dstQty: 55 });
  b.runAt('2026-12-21');
  const c = b.call('confirmPending', { id: b.pending()[0].id });
  assert.ok(c.ok, JSON.stringify(c));
  assert.deepEqual(c.data.transactions.map((t) => t.type), ['收入', '轉帳']);
  assert.equal(b.bal(save), 55);
});

test('作廢那筆利息：連帶的轉帳一起作廢；還原時一起還原；另外單獨作廢的轉帳不會被還原；單獨作廢轉帳不影響利息', () => {
  const b = fresh();
  const main = b.acct('甲銀-活存'), save = b.acct('甲銀-利息存戶');
  b.interest(main, { confirmTransferTo: save });
  b.runAt('2026-12-21');
  const c = b.call('confirmPending', { id: b.pending()[0].id, trade: { dstQty: 123 } });
  let [inc, xfer] = c.data.transactions;

  b.advance(60000);
  const v = b.call('voidTransaction', { id: inc.id, expectedUpdatedAt: inc.updatedAt });
  assert.ok(v.ok, JSON.stringify(v));
  assert.deepEqual(v.data.txs.map((t) => [t.id, t.status]).sort(), [[inc.id, '作廢'], [xfer.id, '作廢']].sort());
  assert.equal(b.bal(main), 0); assert.equal(b.bal(save), 0, '沒有留下孤兒轉帳');

  b.advance(60000);
  const r = b.call('restoreTransaction', { id: inc.id, expectedUpdatedAt: v.data.tx.updatedAt });
  assert.ok(r.ok, JSON.stringify(r));
  assert.equal(r.data.txs.length, 2, '一起還原');
  assert.equal(b.bal(main), 0); assert.equal(b.bal(save), 123);
  inc = r.data.tx; xfer = r.data.txs.find((t) => t.id === xfer.id);

  // 單獨作廢轉帳（例如這次其實沒轉）：利息不受影響
  b.advance(60000);
  const vx = b.call('voidTransaction', { id: xfer.id, expectedUpdatedAt: xfer.updatedAt });
  assert.ok(vx.ok, JSON.stringify(vx));
  assert.equal(vx.data.txs, undefined);
  assert.equal(b.bal(main), 123); assert.equal(b.bal(save), 0);
  // 之後作廢再還原利息：那筆早就單獨作廢的轉帳不會被帶回來
  b.advance(60000);
  const v2 = b.call('voidTransaction', { id: inc.id, expectedUpdatedAt: inc.updatedAt });
  assert.equal(v2.data.txs, undefined, '轉帳已經是作廢，這次只動利息');
  b.advance(60000);
  const r2 = b.call('restoreTransaction', { id: inc.id, expectedUpdatedAt: v2.data.tx.updatedAt });
  assert.equal(r2.data.txs, undefined);
  assert.equal(b.txs().find((t) => t.id === xfer.id).status, '作廢');
  assert.equal(b.bal(main), 123); assert.equal(b.bal(save), 0);
});

test('編輯過連帶的轉帳（例如改日期）之後，作廢利息還是會一起作廢；一般轉帳不受影響', () => {
  const b = fresh();
  const main = b.acct('甲銀-活存'), save = b.acct('甲銀-利息存戶');
  b.interest(main, { confirmTransferTo: save });
  b.runAt('2026-12-21');
  const [inc, xfer] = b.call('confirmPending', { id: b.pending()[0].id, trade: { dstQty: 123 } }).data.transactions;
  const other = b.call('addTransaction', { tx: { type: '轉帳', date: '2026-12-21', srcAccount: save, srcSymbol: 'TWD', srcQty: 5, dstAccount: main, dstSymbol: 'TWD', dstQty: 5 } }).data.tx;

  b.advance(60000);
  const { id, status, createdAt, updatedAt, ...body } = xfer; void id; void status; void createdAt;
  const e = b.call('updateTransaction', { id: xfer.id, expectedUpdatedAt: updatedAt, tx: Object.assign({}, body, { date: '2026-12-22', relatedTxId: '' }) });
  assert.ok(e.ok, JSON.stringify(e));
  assert.equal(e.data.tx.relatedTxId, inc.id, '編輯後還記得是哪筆利息帶出來的');

  b.advance(60000);
  const v = b.call('voidTransaction', { id: inc.id, expectedUpdatedAt: inc.updatedAt });
  assert.equal(v.data.txs.length, 2);
  const after = b.txs();
  assert.equal(after.find((t) => t.id === xfer.id).status, '作廢');
  assert.equal(after.find((t) => t.id === other.id).status, '有效', '別的轉帳不動');
});

test('舊試算表的「定期」分頁沒有「確認後轉到」欄：自動補上，現有規則都是空的（不會轉），之後可以設定', () => {
  const b = fresh();
  const main = b.acct('甲銀-活存'), save = b.acct('甲銀-利息存戶');
  const old = b.interest(main).data.recurring;
  // 模擬舊版試算表：表頭還沒有這一欄
  const sh = b.ss.getSheetByName('定期');
  const col = sh.getRange(1, 1, 1, sh.getLastColumn()).getValues()[0].indexOf('確認後轉到') + 1;
  assert.ok(col > 0);
  sh.getRange(1, col).setValue('');
  assert.ok(!sh.getRange(1, 1, 1, sh.getMaxColumns()).getValues()[0].includes('確認後轉到'));
  // 讀取不會壞，表頭自動補上，現有規則沒有設定
  assert.equal(b.boot().recurring.find((t) => t.id === old.id).confirmTransferTo, '');
  assert.ok(sh.getRange(1, 1, 1, sh.getLastColumn()).getValues()[0].includes('確認後轉到'));
  b.runAt('2026-12-21');
  assert.equal(b.call('confirmPending', { id: b.pending()[0].id, trade: { dstQty: 7 } }).data.transactions.length, 1, '現有規則照舊，不會轉');
  // 之後在網站上設定
  const cur = b.boot().recurring.find((t) => t.id === old.id);
  const set = b.call('upsertRecurring', { recurring: Object.assign({}, cur, { days: [21], confirmTransferTo: save }), expectedUpdatedAt: cur.updatedAt });
  assert.ok(set.ok, JSON.stringify(set));
  assert.equal(b.boot().recurring.find((t) => t.id === old.id).confirmTransferTo, save);
});

test('確認當下可以改：這次不轉（transfer:false）、這次轉到別的帳戶；都不會改到定期的設定', () => {
  const b = fresh();
  const main = b.acct('甲銀-活存'), save = b.acct('甲銀-利息存戶'), other = b.acct('乙銀-活存');
  const rid = b.interest(main, { confirmTransferTo: save }).data.recurring.id;
  b.runAt('2026-12-21');
  // 這次不轉
  let c = b.call('confirmPending', { id: b.pending()[0].id, trade: { dstQty: 100, transfer: false, transferTo: save } });
  assert.ok(c.ok, JSON.stringify(c));
  assert.equal(c.data.transactions.length, 1, '取消勾選：只記利息');
  assert.equal(b.bal(main), 100); assert.equal(b.bal(save), 0);
  // 下一期：這次轉到別的帳戶、日期也改
  b.runAt('2027-01-21');
  c = b.call('confirmPending', { id: b.pending()[0].id, trade: { dstQty: 40, transfer: true, transferTo: other, transferDate: '2027-01-20' } });
  assert.ok(c.ok, JSON.stringify(c));
  const xfer = c.data.transactions[1];
  assert.deepEqual([xfer.type, xfer.srcAccount, xfer.dstAccount, xfer.srcQty, xfer.date, xfer.relatedTxId], ['轉帳', main, other, 40, '2027-01-20', c.data.transactions[0].id]);
  assert.equal(b.bal(other), 40); assert.equal(b.bal(save), 0);
  assert.equal(b.boot().recurring.find((t) => t.id === rid).confirmTransferTo, save, '定期的設定不變');
  // 再下一期：勾著但沒另外選帳戶 → 用定期設定的
  b.runAt('2027-02-21');
  c = b.call('confirmPending', { id: b.pending()[0].id, trade: { dstQty: 7, transfer: true } });
  assert.equal(c.data.transactions[1].dstAccount, save);
  // 這次選的帳戶剛好就是入帳帳戶：不轉
  b.runAt('2027-03-21');
  c = b.call('confirmPending', { id: b.pending()[0].id, trade: { dstQty: 9, transfer: true, transferTo: main } });
  assert.equal(c.data.transactions.length, 1);
});

test('定期沒設「確認後轉到」：確認當下也可以臨時勾「這次要轉帳」；沒選帳戶、幣別不同、沒填金額都擋下來，不會只確認一半', () => {
  const b = fresh();
  const main = b.acct('甲銀-活存'), save = b.acct('甲銀-利息存戶'), usd = b.acct('甲銀-美元', '銀行', 'USD');
  b.interest(main);
  b.runAt('2026-12-21');
  const p = b.pending()[0];
  const bad = (trade, field, msg) => {
    const r = b.call('confirmPending', { id: p.id, trade });
    assert.equal(r.ok, false, msg); assert.equal(r.error.code, 'VALIDATION', msg); assert.equal(r.error.details.errors[0].field, field, msg);
    assert.equal(b.pending().length, 1, msg + '：還是待確認'); assert.equal(b.txs().length, 1, msg + '：沒有記轉帳');
  };
  bad({ dstQty: 50, transfer: true }, 'transferTo', '勾了但沒選帳戶');
  bad({ dstQty: 50, transfer: true, transferTo: 'A999' }, 'transferTo', '帳戶不存在');
  bad({ dstQty: 50, transfer: true, transferTo: usd }, 'transferTo', '幣別不同');
  bad({ transfer: true, transferTo: save }, 'dstQty', '沒填金額');

  const c = b.call('confirmPending', { id: p.id, trade: { dstQty: 50, transfer: true, transferTo: save } });
  assert.ok(c.ok, JSON.stringify(c));
  const [inc, xfer] = c.data.transactions;
  assert.deepEqual([xfer.type, xfer.srcAccount, xfer.dstAccount, xfer.srcQty, xfer.relatedTxId], ['轉帳', main, save, 50, inc.id]);
  assert.equal(b.bal(save), 50);
  // 臨時轉的也一樣：作廢利息時一起作廢
  b.advance(60000);
  assert.equal(b.call('voidTransaction', { id: inc.id, expectedUpdatedAt: inc.updatedAt }).data.txs.length, 2);
  assert.equal(b.bal(save), 0);
});
