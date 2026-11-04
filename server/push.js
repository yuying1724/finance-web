/**
 * 推播通知的訂閱管理與每小時排程。
 *  - 訂閱（每支手機一筆：推播網址、金鑰、要推播的時間、裝置摘要碼的雜湊）存在 Script Properties（PUSH_SUBS），不進試算表。
 *  - 每小時排程 pushJob：到了訂閱設定的「幾點」就算一次當天的待辦摘要，有事才推播（一天最多一則）；推播失效（404／410）就停用該訂閱。
 *  - 推播本身沒有內容：手機的 service worker 收到後拿「裝置摘要碼」向後端（pushSummary）取摘要，再顯示通知。
 */
var FinPush = (function () {
  var SUBS_PROP = 'PUSH_SUBS';
  var MAX_SUBS = 10;
  var DEFAULT_HOUR = 8;
  var TZ = 'Asia/Taipei';

  function props() { return PropertiesService.getScriptProperties(); }
  function load() {
    var raw = props().getProperty(SUBS_PROP);
    if (!raw) return [];
    try { var list = JSON.parse(raw); return Array.isArray(list) ? list : []; } catch (e) { return []; }
  }
  function save(list) { props().setProperty(SUBS_PROP, JSON.stringify(list)); }
  function toHex(bytes) { var out = ''; for (var i = 0; i < bytes.length; i++) { var b = bytes[i] & 0xff; out += (b < 16 ? '0' : '') + b.toString(16); } return out; }
  function sha256Hex(str) { return toHex(Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, str)); }
  function randomHex(n) { var out = ''; while (out.length < n) out += Utilities.getUuid().replace(/-/g, ''); return out.slice(0, n); }
  function validHour(h) { h = Number(h); return isFinite(h) && h >= 0 && h <= 23 && Math.floor(h) === h ? h : DEFAULT_HOUR; }
  function pub(s) { return { id: s.id, label: s.label, hour: s.hour, createdAt: s.createdAt, lastDate: s.lastDate || '', lastCode: s.lastCode || null, active: s.active !== false, deviceId: s.deviceId || '' }; }

  /** 新增（或更新同一個推播網址的）訂閱；回傳給前端的 token 只會出現這一次，後端只存雜湊 */
  function subscribe(p, env) {
    var endpoint = String(p.endpoint || '').trim();
    var keys = p.keys && typeof p.keys === 'object' ? p.keys : {};
    if (!/^https:\/\//.test(endpoint) || endpoint.length > 1000) throw FinFail('VALIDATION', '推播網址不正確');
    if (!keys.p256dh || !keys.auth) throw FinFail('VALIDATION', '缺少推播金鑰');
    var list = load();
    var token = randomHex(48);
    var now = FinDates.timestamp(env.now);
    var existing = list.filter(function (s) { return s.endpoint === endpoint; })[0];
    var sub = existing || { id: 'P' + randomHex(8), createdAt: now };
    sub.endpoint = endpoint; sub.p256dh = String(keys.p256dh).slice(0, 200); sub.auth = String(keys.auth).slice(0, 100);
    sub.label = String(p.label || env.device || '').slice(0, 40);
    sub.deviceId = env.session ? env.session.deviceId || '' : '';
    sub.hour = validHour(p.hour);
    sub.tokenHash = sha256Hex(token);
    sub.active = true; sub.fails = 0; sub.updatedAt = now;
    if (!existing) {
      if (list.length >= MAX_SUBS) throw FinFail('VALIDATION', '推播裝置最多 ' + MAX_SUBS + ' 個，請先移除用不到的');
      list.push(sub);
    }
    save(list);
    var trigger = ensureTrigger();
    return { id: sub.id, hour: sub.hour, token: token, trigger: trigger };
  }

  function update(p) {
    var list = load();
    var sub = list.filter(function (s) { return s.id === String(p.id || ''); })[0];
    if (!sub) throw FinFail('NOT_FOUND', '找不到這個推播訂閱（請重新開啟通知）');
    if (p.hour !== undefined) sub.hour = validHour(p.hour);
    if (p.label !== undefined) sub.label = String(p.label || '').slice(0, 40);
    save(list);
    return pub(sub);
  }

  /** 換一個新的裝置摘要碼（手機的快取被清掉時用）；舊的立刻失效 */
  function rotateToken(p) {
    var list = load();
    var sub = list.filter(function (s) { return s.id === String(p.id || ''); })[0];
    if (!sub || sub.active === false) throw FinFail('NOT_FOUND', '找不到這個推播訂閱（請重新開啟通知）');
    var token = randomHex(48);
    sub.tokenHash = sha256Hex(token);
    save(list);
    return { id: sub.id, token: token };
  }

  function unsubscribe(p) {
    var id = String(p.id || ''), endpoint = String(p.endpoint || '');
    var list = load();
    var next = list.filter(function (s) { return !(s.id === id || (endpoint && s.endpoint === endpoint)); });
    save(next);
    return { removed: list.length - next.length };
  }

  function listAll() { return load().map(pub); }

  function byToken(token) {
    if (!token) return null;
    var h = sha256Hex(String(token));
    return load().filter(function (s) { return s.tokenHash === h; })[0] || null;
  }

  /** 每小時排程：確保有裝（第一次訂閱時從網頁端呼叫；失敗就回傳 false，讓前端提醒去試算表選單安裝） */
  function ensureTrigger() {
    try {
      var has = ScriptApp.getProjectTriggers().some(function (t) { return t.getHandlerFunction() === 'pushJob'; });
      if (!has) ScriptApp.newTrigger('pushJob').timeBased().everyHours(1).create();
      return true;
    } catch (e) {
      try { Logger.log('安裝推播排程失敗：' + (e && e.message)); } catch (x) { /* ignore */ }
      return false;
    }
  }

  /** 送給某個訂閱（測試按鈕／排程共用）；回傳送出的結果並更新訂閱狀態 */
  function sendTo(sub, nowMs, list) {
    var r;
    try { r = FinWebPush.send(sub, nowMs); }
    catch (e) { r = { code: 0, ok: false, gone: false, body: String(e && e.message || e).slice(0, 200) }; }
    sub.lastCode = r.code; sub.lastAt = FinDates.timestamp(nowMs);
    if (r.ok) sub.fails = 0; else sub.fails = (sub.fails || 0) + 1;
    if (r.gone) sub.active = false;
    if (list) save(list);
    return r;
  }

  function hourOf(nowMs) { return Number(Utilities.formatDate(new Date(nowMs), TZ, 'HH')); }

  /** 每小時排程進入點：到了各訂閱設定的時間就推（一天一次），沒有待辦就不推 */
  function runHourly(nowMs) {
    var list = load();
    if (!list.length) return { checked: 0, sent: 0 };
    var hour = hourOf(nowMs), today = FinDates.today(nowMs);
    var due = list.filter(function (s) { return s.active !== false && Number(s.hour) === hour && s.lastDate !== today; });
    if (!due.length) return { checked: list.length, sent: 0 };
    var summary = null, sent = 0;
    try { summary = FinApi.pushSummary(FinApi.loadContext(nowMs)); }
    catch (e) { try { Logger.log('推播摘要失敗：' + (e && e.stack ? e.stack : e)); } catch (x) { /* ignore */ } return { checked: list.length, sent: 0, error: String(e && e.message) }; }
    due.forEach(function (s) {
      s.lastDate = today; // 一天只試一次
      if (!summary.count) { s.lastCode = 'skip'; return; }
      var r = sendTo(s, nowMs, null);
      if (r.ok) sent++;
    });
    save(list);
    return { checked: list.length, due: due.length, sent: sent, count: summary.count };
  }

  return { subscribe: subscribe, update: update, rotateToken: rotateToken, unsubscribe: unsubscribe, listAll: listAll, byToken: byToken, sendTo: sendTo, runHourly: runHourly,
    ensureTrigger: ensureTrigger, load: load, save: save, DEFAULT_HOUR: DEFAULT_HOUR, SUBS_PROP: SUBS_PROP };
})();
