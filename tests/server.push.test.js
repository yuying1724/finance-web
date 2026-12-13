'use strict';
/** 推播通知：VAPID 簽章（用 Node 的 WebCrypto 驗證我們自己算的 P-256／ECDSA）、訂閱管理、每小時排程、待辦摘要 */
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { loadBackend } = require('./helpers/backend.js');

function fresh(day) {
  const b = loadBackend().setup();
  b.mock.state.clock.now = new Date(day + 'T09:00:00+08:00').getTime(); b.login();
  const acct = (name, type) => { const r = b.call('upsertAccount', { account: { name, type, defaultSymbol: 'TWD', institution: name } }); assert.ok(r.ok, JSON.stringify(r)); return r.data.account.id; };
  const cat = (n) => b.call('bootstrap').data.categories.find((c) => c.name === n && c.type === '支出').id;
  return Object.assign(b, { acct, cat });
}
const SUB = { endpoint: 'https://fcm.googleapis.com/fcm/send/abc123', keys: { p256dh: 'BPx', auth: 'au' } };
const b64urlToBuf = (s) => Buffer.from(s.replace(/-/g, '+').replace(/_/g, '/'), 'base64');

test('P-256／ECDSA：自己算的公鑰跟 Node 一致，簽章能用 Node 驗證（RFC 6979 決定性簽章，同一訊息簽兩次一樣）', () => {
  const b = loadBackend();
  const W = b.ctx.FinWebPush;
  // 用 Node 產生的金鑰：我們算的公鑰要跟 Node 的一樣
  const { privateKey, publicKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const jwk = privateKey.export({ format: 'jwk' });
  const d = b64urlToBuf(jwk.d).toString('hex');
  const pub = W.pubFromPriv(BigInt('0x' + d));
  assert.equal(W.hex(W.bigToBytes(pub.x, 32)), b64urlToBuf(jwk.x).toString('hex'));
  assert.equal(W.hex(W.bigToBytes(pub.y, 32)), b64urlToBuf(jwk.y).toString('hex'));
  const msg = W.utf8('eyJ0eXAiOiJKV1QiLCJhbGciOiJFUzI1NiJ9.eyJhdWQiOiJodHRwczovL2ZjbS5nb29nbGVhcGlzLmNvbSJ9');
  const sig1 = W.sign(msg, d), sig2 = W.sign(msg, d);
  assert.equal(sig1.length, 64);
  assert.deepEqual(sig1, sig2, '決定性簽章');
  assert.ok(crypto.verify('sha256', Buffer.from(msg), { key: publicKey, dsaEncoding: 'ieee-p1363' }, Buffer.from(sig1)), 'Node 驗證通過');
  // 改一個位元組就驗不過
  const bad = sig1.slice(); bad[5] ^= 1;
  assert.ok(!crypto.verify('sha256', Buffer.from(msg), { key: publicKey, dsaEncoding: 'ieee-p1363' }, Buffer.from(bad)));
  // RFC 6979 測試向量（P-256, SHA-256, message "sample"）：r/s 應為標準值（低 s 正規化後 s 不變）
  const x = 'C9AFA9D845BA75166B5C215767B1D6934E50C3DB36E89B127B8A622B120F6721'.toLowerCase();
  const sig = W.sign(W.utf8('sample'), x);
  assert.equal(W.hex(sig.slice(0, 32)), 'efd48b2aacb6a8fd1140dd9cd45e81d69d2c877b56aaf991c34d0ea84eaf3716');
  // 我們一律輸出「低 s」（s > n/2 就改成 n − s；驗證端都接受），所以這個向量的 s 會是 n − 標準值
  const N = BigInt('0xFFFFFFFF00000000FFFFFFFFFFFFFFFFBCE6FAADA7179E84F3B9CAC2FC632551');
  assert.equal(BigInt('0x' + W.hex(sig.slice(32))), N - BigInt('0xf7cb1c942d657c41d436c7a1b6e29f65f3e900dbb9aff4064dc4ab2f843acda8'));
});

test('VAPID：金鑰只產生一次存 Script Properties；JWT 有 aud／exp／sub、簽章可驗；Authorization 標頭格式正確', () => {
  const b = loadBackend();
  const W = b.ctx.FinWebPush;
  const k1 = W.loadKeys(), k2 = W.loadKeys();
  assert.deepEqual(k1, k2, '第二次讀同一組');
  assert.equal(b.state.props[W.KEYS_PROP] !== undefined, true);
  const pk = W.publicKey();
  const raw = b64urlToBuf(pk);
  assert.equal(raw.length, 65); assert.equal(raw[0], 4);
  const now = new Date('2026-11-03T08:00:00+08:00').getTime();
  const auth = W.authorization(SUB.endpoint, now);
  const m = /^vapid t=([^,]+), k=(.+)$/.exec(auth);
  assert.ok(m, auth);
  assert.equal(m[2], pk);
  const [h, c, s] = m[1].split('.');
  assert.deepEqual(JSON.parse(b64urlToBuf(h).toString()), { typ: 'JWT', alg: 'ES256' });
  const claims = JSON.parse(b64urlToBuf(c).toString());
  assert.equal(claims.aud, 'https://fcm.googleapis.com');
  assert.equal(claims.exp, Math.floor(now / 1000) + 12 * 3600);
  assert.match(claims.sub, /^mailto:|^https:/);
  const pubKey = crypto.createPublicKey({ key: { kty: 'EC', crv: 'P-256', x: Buffer.from(k1.x, 'hex').toString('base64url'), y: Buffer.from(k1.y, 'hex').toString('base64url') }, format: 'jwk' });
  assert.ok(crypto.verify('sha256', Buffer.from(h + '.' + c), { key: pubKey, dsaEncoding: 'ieee-p1363' }, b64urlToBuf(s)), 'JWT 簽章可用公鑰驗證');
});

test('訂閱：pushInfo 給公鑰；pushSubscribe 存訂閱（token 只回傳一次、後端存雜湊）並安裝每小時排程；同網址再訂閱是更新；pushUpdate 改時間；pushUnsubscribe 移除', () => {
  const b = fresh('2026-11-03');
  const info = b.call('pushInfo').data;
  assert.ok(info.publicKey && info.subscriptions.length === 0 && info.defaultHour === 8);
  const r = b.call('pushSubscribe', { ...SUB, hour: 7, label: '我的手機' });
  assert.ok(r.ok, JSON.stringify(r));
  assert.match(r.data.id, /^P[0-9a-f]{8}$/); assert.equal(r.data.hour, 7); assert.equal(r.data.token.length, 48); assert.equal(r.data.trigger, true);
  assert.ok(b.state.triggers.some((t) => t.getHandlerFunction() === 'pushJob' && t.spec.hours === 1), '裝了每小時排程');
  const stored = JSON.parse(b.state.props.PUSH_SUBS);
  assert.equal(stored.length, 1); assert.equal(stored[0].endpoint, SUB.endpoint); assert.ok(!('token' in stored[0])); assert.equal(stored[0].tokenHash.length, 64);
  assert.equal(stored[0].deviceId, b.deviceId);
  // 同一個網址再訂一次：同一筆、換新 token、不會重複裝排程
  const r2 = b.call('pushSubscribe', { ...SUB, hour: 9 });
  assert.equal(r2.data.id, r.data.id); assert.notEqual(r2.data.token, r.data.token);
  assert.equal(JSON.parse(b.state.props.PUSH_SUBS).length, 1);
  assert.equal(b.state.triggers.filter((t) => t.getHandlerFunction() === 'pushJob').length, 1);
  assert.equal(b.call('pushInfo').data.subscriptions[0].hour, 9);
  // 改時間
  assert.equal(b.call('pushUpdate', { id: r.data.id, hour: 20 }).data.hour, 20);
  assert.equal(b.call('pushUpdate', { id: r.data.id, hour: 99 }).data.hour, 8, '不合法的時間退回預設');
  // 驗證
  assert.equal(b.call('pushSubscribe', { endpoint: 'http://x', keys: SUB.keys }).error.code, 'VALIDATION');
  assert.equal(b.call('pushSubscribe', { endpoint: SUB.endpoint, keys: {} }).error.code, 'VALIDATION');
  // 換摘要碼：舊的失效、新的可用
  const tok1 = r2.data.token;
  const rot = b.call('pushRotateToken', { id: r.data.id });
  assert.ok(rot.ok, JSON.stringify(rot)); assert.equal(rot.data.token.length, 48); assert.notEqual(rot.data.token, tok1);
  assert.equal(b.post({ action: 'pushSummary', params: { token: tok1 } }).error.code, 'AUTH_FAILED');
  assert.ok(b.post({ action: 'pushSummary', params: { token: rot.data.token } }).ok);
  assert.equal(b.call('pushRotateToken', { id: 'Pnope' }).error.code, 'NOT_FOUND');
  // 取消
  assert.equal(b.call('pushUnsubscribe', { id: r.data.id }).data.removed, 1);
  assert.equal(b.call('pushInfo').data.subscriptions.length, 0);
  // 沒登入不能訂閱
  assert.equal(b.post({ action: 'pushSubscribe', params: SUB }).error.code, 'AUTH_REQUIRED');
});

test('待辦摘要：不夠扣款的帳戶、7 天內到期的卡費、今天的待確認、明天的交割；沒事 count=0', () => {
  const b = fresh('2026-11-03');
  const bank = b.acct('扣款銀行', '銀行');
  const card = b.acct('某某卡', '信用卡');
  const broker = b.acct('證券', '證券');
  b.call('upsertCardSettings', { card: { accountId: card, statementDay: 20, dueDay: 5, limit: 50000, payAccountId: bank } });
  const food = b.cat('午餐');
  assert.ok(b.call('addTransaction', { tx: { type: '調整', date: '2026-10-01', dstAccount: bank, dstSymbol: 'TWD', dstQty: 1000, categoryId: '' } }).ok);
  assert.ok(b.call('addTransaction', { tx: { type: '支出', date: '2026-10-15', srcAccount: card, srcSymbol: 'TWD', srcQty: 3000, categoryId: food } }).ok); // 10/20 結帳 → 11/5 繳 3,000
  assert.ok(b.call('setCardRecon', { accountId: card, closeDate: '2026-10-20', bankAmount: 3000 }).ok); // 已對帳（還沒對帳的提醒另外測，見 server.todo-checks）
  // 到期的待確認（今天）
  assert.ok(b.call('upsertRecurring', { recurring: { name: '健身房', freq: '每月', days: [3], holiday: '不調整', startDate: '2026-11-03', type: '支出', srcAccount: bank, srcSymbol: 'TWD', srcQty: 100, categoryId: food, mode: '提醒確認' } }).ok);
  b.ctx.FinRecurringJob.runDaily(b.state.clock.now);
  // 明天交割 2,000
  b.call('upsertInstrument', { instrument: { symbol: '0050', name: '元大台灣50', type: 'ETF', quote: 'TWD', decimals: 0, priceSource: '手動', isNew: true } });
  assert.ok(b.call('addTransaction', { tx: { type: '買入', date: '2026-11-02', settleDate: '2026-11-04', srcAccount: bank, srcSymbol: 'TWD', srcQty: 2000, dstAccount: broker, dstSymbol: '0050', dstQty: 10, amount: 2000, fee: 0 } }).ok);
  const s = b.ctx.FinApi.pushSummary(b.ctx.FinApi.loadContext(b.state.clock.now));
  assert.equal(s.count, 4, JSON.stringify(s));
  assert.equal(s.title, '待辦提醒：4 件');
  assert.match(s.lines[0], /^⚠ 11\/4 扣款銀行 不夠扣，差 \$4,200$/);
  assert.match(s.lines[1], /^• 11\/5 某某卡 卡費 \$3,000$/);
  assert.match(s.lines[2], /^• 待確認 1 筆：健身房$/);
  assert.match(s.lines[3], /^• 明天 扣款銀行 交割 \$2,000$/);
  // 卡名的末四碼拿掉、逾期的用 ⚠
  b.state.clock.now = new Date('2026-11-07T09:00:00+08:00').getTime(); b.login();
  b.call('upsertAccount', { account: { id: card, name: '某某卡(1234)', type: '信用卡', defaultSymbol: 'TWD', institution: '某某卡' }, expectedUpdatedAt: b.call('bootstrap').data.accounts.find((a) => a.id === card).updatedAt });
  const s2 = b.ctx.FinApi.pushSummary(b.ctx.FinApi.loadContext(b.state.clock.now));
  assert.ok(s2.lines.some((l) => /^⚠ 某某卡 卡費逾期 \$3,000$/.test(l)), JSON.stringify(s2.lines));
  assert.equal(s.body.split('\n').length, 4);
  // 全新帳本：沒事
  const empty = fresh('2026-11-03');
  const e = empty.ctx.FinApi.pushSummary(empty.ctx.FinApi.loadContext(empty.state.clock.now));
  assert.equal(e.count, 0); assert.equal(e.title, '今天沒有待辦');
});

test('每小時排程：到了訂閱設定的時間才推、一天一次、沒待辦不推；推播 410 就停用訂閱；pushSummary 用裝置碼拿摘要、pushTest 立刻推', () => {
  const b = fresh('2026-11-03');
  const bank = b.acct('扣款銀行', '銀行');
  const card = b.acct('某某卡', '信用卡');
  b.call('upsertCardSettings', { card: { accountId: card, statementDay: 20, dueDay: 5, limit: 50000, payAccountId: bank } });
  const food = b.cat('午餐');
  assert.ok(b.call('addTransaction', { tx: { type: '調整', date: '2026-10-01', dstAccount: bank, dstSymbol: 'TWD', dstQty: 9000, categoryId: '' } }).ok);
  assert.ok(b.call('addTransaction', { tx: { type: '支出', date: '2026-10-15', srcAccount: card, srcSymbol: 'TWD', srcQty: 3000, categoryId: food } }).ok);
  assert.ok(b.call('setCardRecon', { accountId: card, closeDate: '2026-10-20', bankAmount: 3000 }).ok); // 已對帳
  const sub = b.call('pushSubscribe', { ...SUB, hour: 8 }).data;
  const at = (hm) => { b.state.clock.now = new Date('2026-11-03T' + hm + ':00+08:00').getTime(); };
  const sent = [];
  b.state.urlFetch.handler = (url, opts) => { sent.push({ url, opts }); return { code: 201, body: '' }; };
  const P = b.ctx.FinPush;
  at('07:23'); assert.deepEqual(P.runHourly(b.state.clock.now).sent, 0, '還沒到 8 點');
  at('08:23');
  const r = P.runHourly(b.state.clock.now);
  assert.equal(r.sent, 1); assert.equal(r.count, 1);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].url, SUB.endpoint);
  assert.equal(sent[0].opts.method, 'post'); assert.equal(sent[0].opts.payload, '');
  assert.match(sent[0].opts.headers.Authorization, /^vapid t=.+, k=.+$/);
  assert.equal(sent[0].opts.headers.TTL, '86400');
  at('09:23'); assert.equal(P.runHourly(b.state.clock.now).sent, 0, '同一天不再推');
  const st = JSON.parse(b.state.props.PUSH_SUBS)[0];
  assert.equal(st.lastDate, '2026-11-03'); assert.equal(st.lastCode, 201);
  // 隔天 8 點：卡費繳掉了、沒待辦 → 不推
  b.call('addCardPayment', { accountIds: [card], fromAccount: bank, amount: 3000, date: '2026-11-04' });
  b.state.clock.now = new Date('2026-11-04T08:10:00+08:00').getTime();
  const r2 = P.runHourly(b.state.clock.now);
  assert.equal(r2.sent, 0); assert.equal(r2.count, 0);
  assert.equal(JSON.parse(b.state.props.PUSH_SUBS)[0].lastCode, 'skip');
  // service worker 用裝置碼拿摘要（不用登入）；錯的碼拒絕
  const sm = b.post({ action: 'pushSummary', params: { token: sub.token } });
  assert.ok(sm.ok, JSON.stringify(sm)); assert.equal(sm.data.count, 0); assert.equal(sm.data.title, '今天沒有待辦');
  assert.equal(b.post({ action: 'pushSummary', params: { token: 'nope' } }).error.code, 'AUTH_FAILED');
  // 測試推播：不管時間
  b.login();
  const t = b.call('pushTest', { id: sub.id });
  assert.ok(t.ok, JSON.stringify(t)); assert.equal(t.data.code, 201); assert.equal(sent.length, 2);
  // 推播服務說訂閱失效 → 停用，摘要也拿不到
  b.state.urlFetch.handler = () => ({ code: 410, body: 'gone' });
  const t2 = b.call('pushTest', { id: sub.id });
  assert.equal(t2.error.code, 'PUSH_FAILED'); assert.match(t2.error.message, /重新開啟通知/);
  assert.equal(JSON.parse(b.state.props.PUSH_SUBS)[0].active, false);
  assert.equal(b.post({ action: 'pushSummary', params: { token: sub.token } }).error.code, 'AUTH_FAILED');
  b.state.clock.now = new Date('2026-11-05T08:10:00+08:00').getTime();
  assert.equal(P.runHourly(b.state.clock.now).due, undefined, '停用的訂閱不再處理');
});
