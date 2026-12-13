'use strict';
/** 待辦「要核對」：備註開頭「分類待確認」的交易，推播摘要也會提醒；還沒對帳的信用卡不列；0.9.95 的一次性整理（清掉現有的分類待確認） */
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

// ---------- 0.9.95 一次性整理：把現有的「分類待確認」清掉 ----------
const once = (b, params) => b.post({ action: 'categoryCleanupOnce', params: params || {} }); // 不帶 session：不用登入
const notesOf = (b) => { const d = b.call('listTransactions', {}).data; const rows = d.items || d.transactions || d; return Object.fromEntries(rows.map((t) => [t.id, t.note])); };
const auditCount = (b) => b.ss.sheet('異動紀錄').dump().filter((r) => r.some((v) => /一次整理/.test(String(v)))).length;

test('一次性整理：先試算筆數不動資料；執行時先存原本的備註、每筆只拿掉前綴並記一列稽核；只跑一次，之後新的分類待確認照常列出', () => {
  const { b, ok, acct, food, add } = setup();
  const bank = acct('銀行', '銀行');
  add({ type: '調整', date: '2026-08-01', dstAccount: bank, dstSymbol: 'TWD', dstQty: 100000 });
  const t1 = add({ type: '支出', date: '2026-10-01', srcAccount: bank, srcSymbol: 'TWD', srcQty: 77, categoryId: food, merchant: '假超商', note: '分類待確認；補登：假超商' });
  const t2 = add({ type: '支出', date: '2026-10-02', srcAccount: bank, srcSymbol: 'TWD', srcQty: 88, categoryId: food, note: '分類待確認' });
  const t3 = add({ type: '支出', date: '2026-10-03', srcAccount: bank, srcSymbol: 'TWD', srcQty: 99, categoryId: food, note: '分類待確認：' + '很長的備註'.repeat(40) });
  const plain = add({ type: '支出', date: '2026-10-04', srcAccount: bank, srcSymbol: 'TWD', srcQty: 50, categoryId: food, note: '早餐（分類待確認）' });
  const voided = add({ type: '支出', date: '2026-10-05', srcAccount: bank, srcSymbol: 'TWD', srcQty: 10, categoryId: food, note: '分類待確認；作廢的' });
  ok(b.call('voidTransaction', { id: voided.id, expectedUpdatedAt: voided.updatedAt }));

  // 試算：只回筆數，什麼都不動
  const dry = once(b, { dryRun: true });
  assert.deepEqual(dry.data, { dryRun: true, count: 3 }, JSON.stringify(dry));
  assert.equal(b.call('bootstrap').data.categoryChecks.length, 3);
  assert.equal(auditCount(b), 0);
  assert.equal(b.mock.state.props.CATCHECK_CLEANUP_V1, undefined);

  b.mock.state.clock.now += 60000;
  const run = once(b);
  assert.equal(run.ok, true, JSON.stringify(run));
  assert.equal(run.data.count, 3);
  assert.equal(run.session, undefined);
  assert.deepEqual(b.call('bootstrap').data.categoryChecks, []);
  const notes = notesOf(b);
  assert.equal(notes[t1.id], '補登：假超商');
  assert.equal(notes[t2.id], '');
  assert.equal(notes[t3.id], '很長的備註'.repeat(40));
  assert.equal(notes[plain.id], '早餐（分類待確認）', '不是開頭的不動');
  assert.equal(auditCount(b), 3, '每筆一列稽核');
  // 備份：交易編號＋原本的備註，分段存在 Script Properties
  const props = b.mock.state.props;
  let text = ''; for (let i = 0; props['CATCHECK_CLEANUP_V1_BAK_' + i] !== undefined; i++) text += props['CATCHECK_CLEANUP_V1_BAK_' + i];
  const backup = JSON.parse(text);
  assert.deepEqual(backup.map((x) => x.id).sort(), [t1.id, t2.id, t3.id].sort());
  assert.equal(backup.find((x) => x.id === t1.id).note, '分類待確認；補登：假超商');
  assert.equal(JSON.parse(props.CATCHECK_CLEANUP_V1).count, 3);

  // 之後新記的分類待確認照常列出；再呼叫一次不會再清
  const t5 = add({ type: '支出', date: '2026-10-06', srcAccount: bank, srcSymbol: 'TWD', srcQty: 66, categoryId: food, note: '分類待確認；新的' });
  const again = once(b);
  assert.equal(again.data.already, true);
  assert.equal(again.data.count, 3);
  assert.equal(once(b, { dryRun: true }).data.already, true);
  assert.deepEqual(b.call('bootstrap').data.categoryChecks.map((t) => t.id), [t5.id]);
  assert.equal(auditCount(b), 3);
});

test('一次性整理：筆數比預期多很多就不執行；過了期限這個入口就關掉', () => {
  const { b, acct, food, add } = setup();
  const bank = acct('銀行', '銀行');
  add({ type: '調整', date: '2026-08-01', dstAccount: bank, dstSymbol: 'TWD', dstQty: 100000 });
  for (let i = 0; i < 61; i++) add({ type: '支出', date: '2026-10-01', srcAccount: bank, srcSymbol: 'TWD', srcQty: 10 + i, categoryId: food, note: '分類待確認；第 ' + i + ' 筆' });
  assert.equal(once(b, { dryRun: true }).data.count, 61);
  const r = once(b);
  assert.equal(r.ok, false);
  assert.equal(r.error.code, 'VALIDATION');
  assert.equal(b.call('bootstrap').data.categoryChecks.length, 61, '什麼都沒動');
  assert.equal(b.mock.state.props.CATCHECK_CLEANUP_V1, undefined);
  assert.equal(b.mock.state.props.CATCHECK_CLEANUP_V1_BAK_0, undefined);

  b.mock.state.clock.now = new Date('2026-12-21T09:00:00+08:00').getTime();
  const late = once(b, { dryRun: true });
  assert.equal(late.ok, false);
  assert.equal(late.error.code, 'BAD_ACTION');
});

test('一次性整理可以還原：備註沒再動過的改回原樣，自己改過的不動；還原後不會再自動清一次', () => {
  const { b, ok, acct, food, add } = setup();
  const bank = acct('銀行', '銀行');
  add({ type: '調整', date: '2026-08-01', dstAccount: bank, dstSymbol: 'TWD', dstQty: 100000 });
  const t1 = add({ type: '支出', date: '2026-10-01', srcAccount: bank, srcSymbol: 'TWD', srcQty: 77, categoryId: food, note: '分類待確認；甲' });
  const t2 = add({ type: '支出', date: '2026-10-02', srcAccount: bank, srcSymbol: 'TWD', srcQty: 88, categoryId: food, note: '分類待確認；乙' });
  assert.throws(() => b.ctx.FinApi.undoCategoryCleanup(b.state.clock.now), /還沒有執行過/);
  assert.equal(once(b).data.count, 2);
  // 乙之後自己改過備註
  const d = b.call('listTransactions', {}).data; const rows = d.items || d.transactions || d;
  const row2 = rows.find((t) => t.id === t2.id);
  ok(b.call('updateTransaction', { id: t2.id, expectedUpdatedAt: row2.updatedAt, tx: Object.assign({}, row2, { note: '乙（改過）' }) }));
  const u = b.ctx.FinApi.undoCategoryCleanup(b.state.clock.now);
  assert.deepEqual(JSON.parse(JSON.stringify(u)), { restored: 1, skipped: 1 });
  const notes = notesOf(b);
  assert.equal(notes[t1.id], '分類待確認；甲');
  assert.equal(notes[t2.id], '乙（改過）');
  assert.equal(b.ctx.FinApi.undoCategoryCleanup(b.state.clock.now).already, true);
  assert.equal(once(b).data.already, true, '還原後不會再自動清一次');
  assert.deepEqual(b.call('bootstrap').data.categoryChecks.map((t) => t.id), [t1.id]);
});
