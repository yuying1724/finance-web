/**
 * 台股／ETF 現金股息自動偵測：每天排程（dailyJob → FinRecurringJob.runDaily）呼叫一次。
 *  1. 抓證交所「除權除息預告表」與櫃買中心「除權除息預告」（免費、不用金鑰），只留下你有持有的台股／ETF。
 *     公告會在除息日前後從預告表消失，所以看到的公告先存在 ScriptProperties（DIV_SEEN），之後就算預告表拿掉了也還記得。
 *  2. 到了除息日（含當天）：用「除息日前一天」的持股股數 × 每股現金股利算出稅前股息，扣掉匯費與二代健保（單筆 ≥ 門檻才扣），
 *     產生一筆「待確認」的股息交易，日期＝預估發放日（除息日＋1 個月，公告不含發放日），計畫日期＝除息日。
 *     實際入帳後你只要到「待確認」確認（金額不同就改成實際收到的）。
 *  去重：同一標的、同一除息日只產生一次（不管之後是確認、略過還是作廢）；如果你已經自己記過這筆股息（除息日後 75 天內有同標的的股息），也不再產生。
 *  入帳帳戶：證券帳戶設定的「股息入帳帳戶」→ 沒填就用「預設交割帳戶」→ 都沒有就不產生（寫進 Logger）。
 *  費用（可在「設定」分頁加這幾個鍵覆寫）：股息匯費（預設 10）、二代健保費率（預設 0.0211）、二代健保門檻（預設 20000）。
 *  只處理現金股利；配股（股票股利）不會自動產生，仍請手動記「股數調整」。
 *  3. 查實際發放日（resolvePayDates）：預告表沒有發放日，所以另外查——ETF 查證交所「ETF 分配收益」、一般股票查公開資訊觀測站「股利分派公告」。
 *     查到就把待確認股息的日期改成實際發放日（備註標「發放日已確認」），還沒除息的公告也記住，產生時直接用；查不到就維持「除息日＋1 個月」的估計，隔天再查。
 *     證交所查太快會暫時擋，所以一次最多查幾檔、每次間隔幾秒，被擋就停、隔天再試。
 */
var FinDividends = (function () {
  var TWSE_URL = 'https://openapi.twse.com.tw/v1/exchangeReport/TWT48U_ALL';
  var TPEX_URL = 'https://www.tpex.org.tw/openapi/v1/tpex_exright_prepost';
  var PROP_KEY = 'DIV_SEEN';
  var KEEP_DAYS = 45; // 除息日過了這麼多天的公告就從記憶中移除
  var LATE_DAYS = 20; // 除息日過了這麼多天還沒產生（例如剛上線、排程停了），就不再補產生
  var MANUAL_WINDOW = 75; // 除息日後幾天內已有手動記錄的同標的股息，就視為已記過
  var DEFAULTS = { fee: 10, nhiRate: 0.0211, nhiThreshold: 20000 };
  var ETF_DIV_URL = 'https://www.twse.com.tw/rwd/zh/ETF/etfDiv';
  var MOPS_DIV_URL = 'https://mopsov.twse.com.tw/mops/web/ajax_t108sb27';
  var UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36';
  var PAY_MARK = '發放日已確認';
  var PAY_MAX_LOOKUPS = 4; // 一次排程最多查幾檔
  var PAY_SLEEP_MS = 2000; // 每次查詢間隔（避免被證交所擋）
  var PAY_WINDOW = 60; // 除息日前後幾天內的才查

  function ts(ms) { return FinDates.timestamp(ms); }

  /** 民國日期（1151008、115/10/08、115-10-08）→ 2026-10-08；看不懂回傳 '' */
  function rocToIso(v) {
    var s = String(v === undefined || v === null ? '' : v).trim().replace(/年|月/g, '/').replace(/日$/, '');
    if (/^(19|20)\d{6}$/.test(s)) { var ad = FinDates.format(+s.slice(0, 4), +s.slice(4, 6), +s.slice(6, 8)); return FinDates.isValid(ad) ? ad : ''; } // 西元 yyyyMMdd
    var m = s.match(/^(\d{2,3})[\/\-.]?(\d{1,2})[\/\-.]?(\d{1,2})$/);
    if (!m) return '';
    if (s.indexOf('/') < 0 && s.indexOf('-') < 0 && s.indexOf('.') < 0) {
      // 純數字：最後 4 碼是月日
      if (s.length < 6) return '';
      m = [s, s.slice(0, s.length - 4), s.slice(-4, -2), s.slice(-2)];
    }
    var y = Number(m[1]) + 1911, mo = Number(m[2]), d = Number(m[3]);
    var iso = FinDates.format(y, mo, d);
    return FinDates.isValid(iso) ? iso : '';
  }
  function num(v) {
    var n = Number(String(v === undefined || v === null ? '' : v).replace(/,/g, '').trim());
    return isFinite(n) ? n : 0;
  }
  /** 公告裡的除權息類型是否含現金股利（息、權息、除息、除權息） */
  function hasCash(kind) { return String(kind || '').indexOf('息') >= 0; }

  function fetchJson(url) {
    var res = UrlFetchApp.fetch(url, { muteHttpExceptions: true });
    if (res.getResponseCode() !== 200) throw new Error('HTTP ' + res.getResponseCode());
    return JSON.parse(res.getContentText());
  }

  /** 解析兩個來源 → [{symbol, exDate, cash(每股現金股利，0＝還沒公告), name, source}]；單一來源失敗不影響另一個 */
  function fetchAnnouncements() {
    var out = [], errors = [];
    try {
      (fetchJson(TWSE_URL) || []).forEach(function (it) {
        if (!hasCash(it.Exdividend)) return;
        var exDate = rocToIso(it.Date), symbol = String(it.Code || '').trim();
        if (exDate && symbol) out.push({ symbol: symbol, exDate: exDate, cash: num(it.CashDividend), name: String(it.Name || '').trim(), source: '證交所' });
      });
    } catch (e) { errors.push('證交所：' + (e && e.message ? e.message : e)); }
    try {
      (fetchJson(TPEX_URL) || []).forEach(function (it) {
        if (!hasCash(it.ExRrightsExDividend)) return;
        var exDate = rocToIso(it.ExRrightsExDividendDate), symbol = String(it.SecuritiesCompanyCode || '').trim();
        if (exDate && symbol) out.push({ symbol: symbol, exDate: exDate, cash: num(it.CashDividend), name: String(it.CompanyName || '').trim(), source: '櫃買中心' });
      });
    } catch (e) { errors.push('櫃買中心：' + (e && e.message ? e.message : e)); }
    return { items: out, errors: errors };
  }

  function loadSeen() {
    try { var v = PropertiesService.getScriptProperties().getProperty(PROP_KEY); return v ? JSON.parse(v) || {} : {}; } catch (e) { return {}; }
  }
  function saveSeen(seen) {
    try { PropertiesService.getScriptProperties().setProperty(PROP_KEY, JSON.stringify(seen)); } catch (e) { try { Logger.log('股息公告暫存失敗：' + e.message); } catch (x) { /* ignore */ } }
  }

  /** 會發台幣現金股息的標的：台股／ETF、以台幣計價 */
  function isTwEquity(inst) { return !!inst && (inst.type === '台股' || inst.type === 'ETF') && (inst.quote || 'TWD') === 'TWD'; }

  /** 除息日前一天，各證券帳戶持有該標的的股數：[{accountId, qty}]（只列正數） */
  function holdersAsOf(c, symbol, asOf) {
    var inst = c.instruments[symbol];
    var txs = c.txRows.filter(function (t) { return t.srcSymbol === symbol || t.dstSymbol === symbol; });
    var bal = FinLedger.computeBalances(txs, c.instruments, { asOf: asOf }).units;
    var out = [];
    Object.keys(bal).forEach(function (k) {
      var parts = k.split('|');
      if (parts[1] !== symbol) return;
      var acct = c.accounts[parts[0]];
      if (!acct || acct.type !== '證券') return;
      var qty = FinMoney.fromUnits(bal[k], inst.decimals);
      if (qty > 0) out.push({ accountId: acct.id, qty: qty });
    });
    out.sort(function (a, b) { return b.qty - a.qty; });
    return out;
  }

  function settingNum(c, key, dflt) {
    var v = c.settings ? c.settings[key] : undefined;
    if (v === undefined || v === null || v === '') return dflt;
    var n = Number(v);
    return isFinite(n) && n >= 0 ? n : dflt;
  }

  /** 稅前 → {gross, fee, tax, net}（台幣，元以下捨去；二代健保四捨五入） */
  function estimate(c, shares, cashPerShare) {
    var gross = Math.floor(shares * cashPerShare + 1e-9);
    var fee = settingNum(c, '股息匯費', DEFAULTS.fee);
    var threshold = settingNum(c, '二代健保門檻', DEFAULTS.nhiThreshold);
    var rate = settingNum(c, '二代健保費率', DEFAULTS.nhiRate);
    var tax = gross >= threshold ? Math.round(gross * rate) : 0;
    if (fee >= gross) fee = 0; // 金額太小時不扣匯費（避免變成負數）
    return { gross: gross, fee: fee, tax: tax, net: gross - fee - tax };
  }

  function dividendAccountFor(c, brokerAccountId) {
    var bs = c.brokerByAccount[brokerAccountId] || {};
    var id = bs.dividendAccountId || bs.settleAccountId || '';
    return id && c.accounts[id] ? id : '';
  }

  /** 日期加 n 個月（月底自動調整，例如 1/31 → 2/28） */
  function addMonthsToDate(d, n) {
    var ym = FinDates.addMonths(FinDates.ymOf(d), n);
    var last = FinDates.monthRange(ym).to;
    var day = d.slice(8, 10);
    var cand = ym + '-' + day;
    return cand > last ? last : cand;
  }

  function alreadyRecorded(c, symbol, exDate) {
    var until = FinDates.addDays(exDate, MANUAL_WINDOW);
    return c.txRows.some(function (t) {
      if (t.type !== '股息' || t.relatedSymbol !== symbol) return false;
      if (t.plannedDate === exDate) return true; // 自動產生過（任何狀態）
      return t.status !== '作廢' && t.status !== '已略過' && t.date >= exDate && t.date <= until; // 你自己記過
    });
  }

  /**
   * 重新估算還沒確認的自動股息：產生預估之後，除息日前的持股又變了就跟著改。
   * 常見情況：定期定額的買入在除息日前成交，但你過幾天才按「確認」，產生預估那天它還是「待確認」、沒算進股數。
   * 只動「待確認、自動產生、金額還是當初預估的那個數字」的股息（你自己改過金額的不碰）；回傳 [{id, symbol, exDate, fromShares, toShares, net}]
   */
  function refreshEstimates(c, env) {
    var out = [], now = ts(env.now);
    c.txRows.forEach(function (t) {
      if (t.type !== '股息' || t.status !== '待確認' || t.recurringId || !t.relatedSymbol || !t.plannedDate) return;
      var note = String(t.note || '');
      if (note.indexOf('自動股息') !== 0) return;
      var m = /每股 ([\d.]+) 元 × ([\d.]+) 股（稅前 (\d+)[^，）]*/.exec(note);
      if (!m) return;
      var cash = Number(m[1]), oldShares = Number(m[2]), oldGross = Number(m[3]);
      // 備註上寫的是當初預估的數字；交易上的稅前／匯費／二代健保／實收只要有一個跟備註不一樣，就是你改過了：不碰
      var fm = /匯費 (\d+)/.exec(m[0]), tm = /二代健保 (\d+)/.exec(m[0]);
      var oldFee = fm ? Number(fm[1]) : 0, oldTax = tm ? Number(tm[1]) : 0, oldNet = oldGross - oldFee - oldTax;
      if (!(cash > 0) || Number(t.amount) !== oldGross || (Number(t.fee) || 0) !== oldFee || (Number(t.tax) || 0) !== oldTax || Number(t.dstQty) !== oldNet) return;
      var shares = 0;
      holdersAsOf(c, t.relatedSymbol, FinDates.addDays(t.plannedDate, -1)).forEach(function (hh) { shares += hh.qty; });
      if (!(shares > 0) || shares === oldShares) return;
      var e = estimate(c, shares, cash);
      if (!(e.net > 0)) return;
      var row = FinRepo.findById('transactions', t.id);
      if (!row || row.status !== '待確認') return;
      var parts = ['稅前 ' + e.gross];
      if (e.fee) parts.push('匯費 ' + e.fee);
      if (e.tax) parts.push('二代健保 ' + e.tax);
      var newNote = note.replace(m[0], '每股 ' + m[1] + ' 元 × ' + shares + ' 股（' + parts.join('－'));
      FinRepo.updateRow('transactions', row._row, { amount: e.gross, fee: e.fee, tax: e.tax, dstQty: e.net, note: newNote, updatedAt: now });
      FinRepo.audit('修改', 'transactions', t.id, '股息重新估算：' + t.relatedSymbol + '（除息日 ' + t.plannedDate + '）' + oldShares + ' 股 → ' + shares + ' 股，預估 ' + oldNet + ' → ' + e.net, env.device || 'scheduler');
      t.amount = e.gross; t.fee = e.fee; t.tax = e.tax; t.dstQty = e.net; t.note = newNote; t.updatedAt = now;
      out.push({ id: t.id, symbol: t.relatedSymbol, exDate: t.plannedDate, fromShares: oldShares, toShares: shares, net: e.net });
    });
    return out;
  }

  /**
   * 把公告併入記憶，並為到了除息日的持股產生待確認股息。
   * announcements 省略時自己去抓。回傳 {created:[交易], waiting:[...], skipped:[...], errors:[...]}
   */
  function run(c, env, announcements) {
    var fetched = announcements ? { items: announcements, errors: [] } : fetchAnnouncements();
    var seen = loadSeen();
    var today = c.today;
    // 0. 之前產生的預估：除息日前的持股後來有變（晚確認的買入）就重新估算
    var refreshed = [];
    try { refreshed = refreshEstimates(c, env); } catch (x) { try { Logger.log('股息重新估算失敗：' + x); } catch (y) { /* ignore */ } }
    // 1. 只記住你有建立標的的台股／ETF 公告（避免把全市場幾百筆都存起來）
    fetched.items.forEach(function (a) {
      if (!isTwEquity(c.instruments[a.symbol])) return;
      var key = a.symbol + '|' + a.exDate;
      var prev = seen[key];
      if (!prev || (a.cash > 0 && prev.cash !== a.cash)) seen[key] = { symbol: a.symbol, exDate: a.exDate, cash: a.cash > 0 ? a.cash : (prev ? prev.cash : 0), name: a.name, source: a.source };
    });
    // 2. 到了除息日就產生
    var created = [], waiting = [], skipped = [];
    var catRow = c.categoryRows.filter(function (x) { return x.type === '系統' && x.name === '股息'; })[0];
    var now = ts(env.now);
    Object.keys(seen).sort().forEach(function (key) {
      var a = seen[key];
      if (FinDates.addDays(a.exDate, KEEP_DAYS) < today) { delete seen[key]; return; }
      if (a.done) return;
      if (a.exDate > today) { waiting.push({ symbol: a.symbol, exDate: a.exDate, cash: a.cash }); return; }
      if (!(a.cash > 0)) { waiting.push({ symbol: a.symbol, exDate: a.exDate, cash: 0 }); return; } // 已除息但每股金額還沒公告：等下次
      if (FinDates.addDays(a.exDate, LATE_DAYS) < today) { a.done = true; skipped.push({ symbol: a.symbol, exDate: a.exDate, reason: '除息日已過太久' }); return; }
      if (alreadyRecorded(c, a.symbol, a.exDate)) { a.done = true; return; }
      var holders = holdersAsOf(c, a.symbol, FinDates.addDays(a.exDate, -1));
      if (!holders.length) { a.done = true; return; } // 除息日前沒有持股
      var shares = 0; holders.forEach(function (hh) { shares += hh.qty; });
      var dst = '';
      for (var i = 0; i < holders.length && !dst; i++) dst = dividendAccountFor(c, holders[i].accountId);
      if (!dst) { skipped.push({ symbol: a.symbol, exDate: a.exDate, reason: '證券帳戶沒有設定股息入帳帳戶或預設交割帳戶' }); return; }
      var e = estimate(c, shares, a.cash);
      if (!(e.net > 0)) { a.done = true; return; }
      var dstAcct = c.accounts[dst];
      var inst = c.instruments[a.symbol];
      var parts = ['稅前 ' + e.gross];
      if (e.fee) parts.push('匯費 ' + e.fee);
      if (e.tax) parts.push('二代健保 ' + e.tax);
      var row = {
        date: a.payDate && a.payDate >= a.exDate ? a.payDate : addMonthsToDate(a.exDate, 1), settleDate: '', type: '股息',
        srcAccount: '', srcSymbol: '', srcQty: null,
        dstAccount: dst, dstSymbol: (dstAcct && dstAcct.defaultSymbol) || 'TWD', dstQty: e.net,
        categoryId: catRow ? catRow.id : '', amount: e.gross, fee: e.fee, tax: e.tax,
        relatedSymbol: a.symbol, groupId: '', relatedTxId: '', recurringId: '', plannedDate: a.exDate,
        note: '自動股息：' + ((inst && inst.name) || a.name || a.symbol) + '　除息日 ' + a.exDate + '，每股 ' + a.cash + ' 元 × ' + shares + ' 股（' + parts.join('－') + (a.payDate && a.payDate >= a.exDate ? '，' + PAY_MARK + ' ' + a.payDate + '（' + (a.paySource || '') + '），入帳後請確認金額）' : '，發放日為預估，入帳後請確認金額）'),
        status: '待確認', createdAt: now, updatedAt: now,
      };
      row.id = FinRepo.nextIds('transactions', 1)[0];
      FinRepo.append('transactions', [row]);
      c.txRows.push(row);
      FinRepo.audit('新增', 'transactions', row.id, '股息自動產生：' + a.symbol + '（除息日 ' + a.exDate + '，預估 ' + e.net + '）', env.device || 'scheduler');
      a.done = true;
      created.push(row);
    });
    saveSeen(seen);
    if (created.length) {
      FinMail.sendIfAny(created.map(function (r) {
        var inst = c.instruments[r.relatedSymbol];
        return { symbol: r.relatedSymbol, name: inst ? inst.name : '', exDate: r.plannedDate, payDate: r.date, net: r.dstQty, accountName: (c.accounts[r.dstAccount] || {}).name || r.dstAccount };
      }), FinMail.dividendDetected);
    }
    if (fetched.errors.length) { try { Logger.log('股息公告抓取失敗：' + fetched.errors.join('；')); } catch (x) { /* ignore */ } }
    return { created: created, waiting: waiting, skipped: skipped, errors: fetched.errors, refreshed: refreshed };
  }

  // ---------- 實際發放日 ----------
  function isEtfSymbol(c, symbol) { var inst = c.instruments[symbol]; return (inst && inst.type === 'ETF') || /^00/.test(symbol); }

  /** GET 並自己跟著轉址走（證交所有時先回 307 並發 cookie，要帶著 cookie 再要一次）；最多 4 次 */
  function fetchFollow(url, opts) {
    var cookies = {}, cur = url, res = null;
    for (var hop = 0; hop < 5; hop++) {
      var headers = {};
      Object.keys(opts.headers || {}).forEach(function (k) { headers[k] = opts.headers[k]; });
      var ck = Object.keys(cookies).map(function (k) { return k + '=' + cookies[k]; }).join('; ');
      if (ck) headers.Cookie = ck;
      res = UrlFetchApp.fetch(cur, { muteHttpExceptions: true, followRedirects: false, headers: headers });
      var code = res.getResponseCode();
      if ([301, 302, 303, 307, 308].indexOf(code) < 0) return res;
      var hd = (res.getAllHeaders ? res.getAllHeaders() : (res.getHeaders ? res.getHeaders() : {})) || {};
      var loc = '', sc = [];
      Object.keys(hd).forEach(function (k) {
        var lk = k.toLowerCase();
        if (lk === 'location') loc = String(hd[k]);
        if (lk === 'set-cookie') sc = sc.concat(hd[k]);
      });
      sc.forEach(function (line) { var kv = String(line).split(';')[0]; var i = kv.indexOf('='); if (i > 0) cookies[kv.slice(0, i).trim()] = kv.slice(i + 1).trim(); });
      if (!loc) return res;
      if (/^\//.test(loc)) loc = (/^(https?:\/\/[^/]+)/.exec(cur) || ['', ''])[1] + loc;
      else if (!/^https?:/i.test(loc)) loc = cur.replace(/[^/]*$/, '') + loc;
      cur = loc;
    }
    return res;
  }

  /** ETF：證交所「ETF 分配收益」（一檔一檔查）。回傳發放日（ISO）或 ''；被擋就丟 BLOCKED */
  function etfPayDate(symbol, exDate) {
    var y = exDate.slice(0, 4);
    var url = ETF_DIV_URL + '?stkNo=' + encodeURIComponent(symbol) + '&startDate=' + y + '0101&endDate=' + y + '1231&response=json';
    var res = fetchFollow(url, { headers: { 'User-Agent': UA, Accept: 'application/json' } });
    if (res.getResponseCode() !== 200) { var e2 = new Error('證交所 HTTP ' + res.getResponseCode()); e2.blocked = true; throw e2; }
    var txt = String(res.getContentText() || '').trim();
    if (txt.charAt(0) !== '{') { var err = new Error('證交所暫時拒絕查詢'); err.blocked = true; throw err; }
    var j = JSON.parse(txt);
    var rows = (j && j.data) || [];
    for (var i = 0; i < rows.length; i++) {
      if (rocToIso(rows[i][2]) === exDate) { var pd = rocToIso(rows[i][4]); return pd && pd >= exDate ? pd : ''; }
    }
    return '';
  }

  /** 公開資訊觀測站「股利分派公告資料彙總表」某年月（公告月份）的列：[[代號, …, 除息交易日(10), 現金股利發放日(11), …]] */
  function mopsRows(typek, ym) {
    var payload = 'encodeURIComponent=1&step=1&firstin=1&off=1&TYPEK=' + typek + '&year=' + (Number(ym.slice(0, 4)) - 1911) + '&month=' + Number(ym.slice(5, 7)) + '&b_date=&e_date=';
    var res = UrlFetchApp.fetch(MOPS_DIV_URL, { method: 'post', payload: payload, contentType: 'application/x-www-form-urlencoded', muteHttpExceptions: true, headers: { 'User-Agent': UA } });
    if (res.getResponseCode() !== 200) throw new Error('公開資訊觀測站 HTTP ' + res.getResponseCode());
    var html = String(res.getContentText() || '');
    var out = [];
    var trRe = /<tr[^>]*>([\s\S]*?)<\/tr>/gi, m;
    while ((m = trRe.exec(html))) {
      var cells = [], tdRe = /<td[^>]*>([\s\S]*?)<\/td>/gi, t;
      while ((t = tdRe.exec(m[1]))) cells.push(t[1].replace(/<[^>]+>/g, '').replace(/&nbsp;/g, ' ').replace(/\s+/g, ' ').trim());
      if (cells.length >= 12) out.push(cells);
    }
    return out;
  }

  /** 一般股票：查除息日當月與前兩個月的公告（上市、上櫃都查），找同代號、同除息日的那一列 */
  function stockPayDate(symbol, exDate, pause) {
    var ym0 = FinDates.ymOf(exDate);
    for (var k = 0; k <= 2; k++) {
      var ym = FinDates.addMonths(ym0, -k);
      var types = ['sii', 'otc'];
      for (var i = 0; i < types.length; i++) {
        pause();
        var rows = mopsRows(types[i], ym);
        for (var r = 0; r < rows.length; r++) {
          if (rows[r][0] === symbol && rocToIso(rows[r][10]) === exDate) { var pd = rocToIso(rows[r][11]); return pd && pd >= exDate ? pd : ''; }
        }
      }
    }
    return '';
  }

  function applyToTxs(txs, symbol, exDate, pd, source, env, now) {
    var out = [];
    txs.forEach(function (t) {
      var row = FinRepo.findById('transactions', t.id);
      if (!row || row.status !== '待確認') return;
      var note = String(row.note || '');
      var mark = PAY_MARK + ' ' + pd + '（' + source + '）';
      note = note.indexOf('發放日為預估') >= 0 ? note.replace('發放日為預估', mark) : note + '；' + mark;
      FinRepo.updateRow('transactions', row._row, { date: pd, note: note, updatedAt: now });
      FinRepo.audit('修改', 'transactions', t.id, '股息發放日：' + t.date + ' → ' + pd + '（' + source + '）', env.device || 'scheduler');
      out.push({ id: t.id, symbol: symbol, exDate: exDate, from: t.date, to: pd });
      t.date = pd; t.note = note;
    });
    return out;
  }

  /**
   * 網頁端（瀏覽器可以直接讀證交所的 ETF 分配收益）查到的發放日交給後端套用：items=[{symbol, exDate, payDate}]
   * 只改「待確認、自動產生、還沒確認過發放日」的股息；記住的公告也一併記下
   */
  function applyPayDates(c, env, items, source) {
    source = source || '證交所';
    var seen = loadSeen(), seenChanged = false, updated = [], now = ts(env.now);
    (items || []).slice(0, 20).forEach(function (it) {
      var symbol = String(it.symbol || '').trim(), exDate = String(it.exDate || ''), pd = String(it.payDate || '');
      if (!symbol || !FinDates.isValid(exDate) || !FinDates.isValid(pd) || pd < exDate || pd > FinDates.addDays(exDate, 120)) return;
      var key = symbol + '|' + exDate;
      if (seen[key] && seen[key].payDate !== pd) { seen[key].payDate = pd; seen[key].paySource = source; seenChanged = true; }
      var txs = c.txRows.filter(function (t) {
        return t.type === '股息' && t.status === '待確認' && !t.recurringId && t.relatedSymbol === symbol && t.plannedDate === exDate
          && String(t.note || '').indexOf('自動股息') === 0 && String(t.note || '').indexOf(PAY_MARK) < 0;
      });
      updated = updated.concat(applyToTxs(txs, symbol, exDate, pd, source, env, now));
    });
    if (seenChanged) saveSeen(seen);
    return { updated: updated };
  }

  /**
   * 查實際發放日：待確認的自動股息（還沒確認過發放日）＋記住的公告（還沒查到發放日），一次最多 PAY_MAX_LOOKUPS 檔。
   * 回傳 {checked, updated:[{id, symbol, exDate, from, to}], found:[{symbol, exDate, payDate}], errors:[]}
   */
  function resolvePayDates(c, env, opts) {
    opts = opts || {};
    var today = c.today, seen = loadSeen(), seenChanged = false;
    var targets = {}, order = [];
    function want(symbol, exDate) {
      var key = symbol + '|' + exDate;
      if (!targets[key]) { targets[key] = { symbol: symbol, exDate: exDate, txs: [] }; order.push(key); }
      return targets[key];
    }
    c.txRows.forEach(function (t) {
      if (t.type !== '股息' || t.status !== '待確認' || t.recurringId || !t.relatedSymbol || !t.plannedDate) return;
      if (String(t.note || '').indexOf('自動股息') !== 0 || String(t.note || '').indexOf(PAY_MARK) >= 0) return;
      if (FinDates.addDays(t.plannedDate, PAY_WINDOW) < today) return;
      want(t.relatedSymbol, t.plannedDate).txs.push(t);
    });
    Object.keys(seen).forEach(function (key) {
      var a = seen[key];
      if (a.payDate || a.done || !(a.cash > 0) || !isTwEquity(c.instruments[a.symbol])) return;
      if (FinDates.addDays(today, PAY_WINDOW) < a.exDate) return;
      if (!holdersAsOf(c, a.symbol, a.exDate <= today ? FinDates.addDays(a.exDate, -1) : today).length) return;
      want(a.symbol, a.exDate);
    });
    var updated = [], found = [], errors = [], checked = 0, first = true, twseBlocked = false;
    var sleepMs = opts.sleepMs === undefined ? PAY_SLEEP_MS : opts.sleepMs;
    function pause() { if (!first && sleepMs) Utilities.sleep(sleepMs); first = false; }
    var now = ts(env.now);
    for (var i = 0; i < order.length && checked < PAY_MAX_LOOKUPS; i++) {
      var g = targets[order[i]];
      var etf = isEtfSymbol(c, g.symbol);
      if (etf && twseBlocked) continue;
      checked++;
      var pd = '', source = etf ? '證交所' : '公開資訊觀測站';
      try {
        if (etf) { pause(); pd = etfPayDate(g.symbol, g.exDate); }
        else pd = stockPayDate(g.symbol, g.exDate, pause);
      } catch (e) {
        if (e && e.blocked) twseBlocked = true;
        errors.push(g.symbol + '：' + (e && e.message ? e.message : e));
        continue;
      }
      if (!pd) continue;
      found.push({ symbol: g.symbol, exDate: g.exDate, payDate: pd });
      var sk = order[i];
      if (seen[sk] && seen[sk].payDate !== pd) { seen[sk].payDate = pd; seen[sk].paySource = source; seenChanged = true; }
      updated = updated.concat(applyToTxs(g.txs, g.symbol, g.exDate, pd, source, env, now));
    }
    if (seenChanged) saveSeen(seen);
    if (errors.length) { try { Logger.log('股息發放日查詢：' + errors.join('；')); } catch (x) { /* ignore */ } }
    return { checked: checked, updated: updated, found: found, errors: errors };
  }

  /**
   * 股息行事曆用：記住的公告裡「還沒產生交易」的那些（還沒除息、或已除息但每股金額未公告），
   * 用目前持股估算 [{symbol, name, exDate, payDate(預估), cash, shares, gross, net, announced}]；沒持股的不列
   */
  function upcoming(c) {
    var seen = loadSeen();
    var out = [];
    Object.keys(seen).sort().forEach(function (key) {
      var a = seen[key];
      if (a.done) return;
      if (FinDates.addDays(a.exDate, KEEP_DAYS) < c.today) return;
      if (a.exDate <= c.today && a.cash > 0) return; // 到期的下一次排程就會產生待確認，不在這裡重複估
      var holders = holdersAsOf(c, a.symbol, a.exDate <= c.today ? FinDates.addDays(a.exDate, -1) : c.today);
      if (!holders.length) return;
      var shares = 0; holders.forEach(function (hh) { shares += hh.qty; });
      var inst = c.instruments[a.symbol];
      var e = a.cash > 0 ? estimate(c, shares, a.cash) : { gross: null, net: null, fee: 0, tax: 0 };
      out.push({ symbol: a.symbol, name: (inst && inst.name) || a.name || a.symbol, exDate: a.exDate, payDate: a.payDate || addMonthsToDate(a.exDate, 1), payConfirmed: !!a.payDate, cash: a.cash > 0 ? a.cash : null,
        shares: shares, gross: e.gross, net: e.net, announced: a.cash > 0 });
    });
    return out;
  }

  return { run: run, refreshEstimates: refreshEstimates, upcoming: upcoming, resolvePayDates: resolvePayDates, applyPayDates: applyPayDates, etfPayDate: etfPayDate, stockPayDate: stockPayDate, PAY_MARK: PAY_MARK, fetchAnnouncements: fetchAnnouncements, rocToIso: rocToIso, estimate: estimate, addMonthsToDate: addMonthsToDate, holdersAsOf: holdersAsOf, PROP_KEY: PROP_KEY };
})();
//#ifnode
module.exports = FinDividends;
//#endif
