/**
 * 初始化與維運：建立／修復 16 張資料表、寫入預設資料、排程工作。
 * 全部可重複執行（idempotent）：已存在的分頁與資料不會被覆蓋。
 */
var FinSetup = (function () {
  var HEADER_BG = '#efe3c8';

  function ensureSheet(ss, tableKey, report) {
    var isOptions = tableKey === 'options';
    var name = isOptions ? FinSchema.OPTIONS_SHEET : FinSchema.TABLES[tableKey].sheet;
    var headers = isOptions ? FinSchema.OPTION_LISTS.map(function (l) { return l.header; }) : FinSchema.headers(tableKey);
    var sheet = ss.getSheetByName(name);
    var created = false;
    if (!sheet) { sheet = ss.insertSheet(name, ss.getSheets().length); created = true; report.created.push(name); }

    var lastCol = sheet.getLastColumn();
    var existing = [];
    if (sheet.getLastRow() >= 1 && lastCol >= 1) existing = sheet.getRange(1, 1, 1, lastCol).getValues()[0].map(function (h) { return String(h || '').trim(); });
    var missing = headers.filter(function (h) { return existing.indexOf(h) < 0; });
    if (missing.length) {
      var startCol = existing.filter(function (h) { return h !== ''; }).length ? lastCol + 1 : 1;
      // 欄位超過工作表現有欄數（新分頁預設 26 欄）時先擴充，否則 getRange 會直接丟例外
      var needCols = startCol + missing.length - 1, maxCols = sheet.getMaxColumns();
      if (needCols > maxCols) sheet.insertColumnsAfter(maxCols, needCols - maxCols);
      sheet.getRange(1, startCol, 1, missing.length).setValues([missing]).setFontWeight('bold').setBackground(HEADER_BG);
      if (!created) report.repaired.push(name + '（補上欄位：' + missing.join('、') + '）');
    }
    sheet.setFrozenRows(1);

    // 文字型欄位設為純文字格式（避免日期被自動轉換、備註被當成公式）
    var finalHeader = sheet.getRange(1, 1, 1, sheet.getLastColumn()).getValues()[0];
    var maxRows = sheet.getMaxRows();
    if (isOptions) {
      sheet.getRange(1, 1, maxRows, sheet.getLastColumn()).setNumberFormat('@');
    } else {
      var h = FinRepo.headerIndex(tableKey, finalHeader);
      FinRepo.applyTextFormats(sheet, tableKey, h.idx, 2, Math.max(1, maxRows - 1));
    }
    return { sheet: sheet, created: created };
  }

  function hasData(sheet) { return sheet.getLastRow() > 1; }

  function seedIfEmpty(ss, report, nowStr) {
    var seed = FinSeed.build(nowStr);
    var plan = [['settings', seed.settings, {}], ['categories', seed.categories, {}], ['instruments', seed.instruments, {}], ['prices', seed.prices, { allowFormulas: true }], ['holidays', seed.holidays, {}]];
    plan.forEach(function (p) {
      var sheet = ss.getSheetByName(FinSchema.TABLES[p[0]].sheet);
      if (hasData(sheet)) return;
      FinRepo.append(p[0], p[1], p[2]);
      report.seeded.push(FinSchema.TABLES[p[0]].sheet + '：' + p[1].length + ' 筆');
    });
    var opt = ss.getSheetByName(FinSchema.OPTIONS_SHEET);
    if (!hasData(opt)) {
      var cols = FinSchema.OPTION_LISTS.map(function (l) { return seed.options[l.header]; });
      var rows = 0;
      cols.forEach(function (c) { if (c.length > rows) rows = c.length; });
      if (rows) {
        var matrix = [];
        for (var r = 0; r < rows; r++) matrix.push(cols.map(function (c) { return c[r] === undefined ? '' : c[r]; }));
        opt.getRange(2, 1, rows, cols.length).setValues(matrix);
        report.seeded.push('選項：' + cols.length + ' 份清單');
      }
    }
  }

  /** 建立或修復所有資料表。ss 省略時使用目前開啟的試算表（在 Apps Script 編輯器從試算表選單執行）。 */
  function initialize(ss) {
    ss = ss || SpreadsheetApp.getActiveSpreadsheet();
    var props = PropertiesService.getScriptProperties();
    props.setProperty('SHEET_ID', ss.getId());
    if (!props.getProperty('HMAC_KEY')) props.setProperty('HMAC_KEY', FinAuth.randomHex(48));
    FinRepo.reset();
    var report = { created: [], repaired: [], seeded: [] };
    var wasBlank = ss.getSheets().length === 1 && ss.getSheets()[0].getLastRow() === 0;
    var blankName = wasBlank ? ss.getSheets()[0].getName() : '';
    FinSchema.SHEET_ORDER.forEach(function (key) { ensureSheet(ss, key, report); });
    if (wasBlank) {
      var blank = ss.getSheetByName(blankName);
      if (blank && FinSchema.SHEET_ORDER.every(function (k) { return (k === 'options' ? FinSchema.OPTIONS_SHEET : FinSchema.TABLES[k].sheet) !== blankName; })) ss.deleteSheet(blank);
    }
    FinRepo.reset();
    seedIfEmpty(ss, report, FinDates.timestamp(FinClock.now()));
    FinRepo.reset();
    return report;
  }

  // 每天兩個排程：早上 7 點 dailyJob（價格＋定期交易＋提醒信）、傍晚 6 點 afternoonPriceJob（只更新價格；櫃買中心當日收盤行情下午 3 點多還沒出來，所以排在 6 點）
  var JOB_FUNCTIONS = ['dailyJob', 'afternoonPriceJob', 'weeklyBackupJob', 'pushJob'];
  function installDailyTrigger() {
    ScriptApp.getProjectTriggers().forEach(function (t) {
      if (JOB_FUNCTIONS.indexOf(t.getHandlerFunction()) >= 0) ScriptApp.deleteTrigger(t);
    });
    ScriptApp.newTrigger('dailyJob').timeBased().everyDays(1).atHour(7).create();
    ScriptApp.newTrigger('afternoonPriceJob').timeBased().everyDays(1).atHour(18).create();
    ScriptApp.newTrigger('weeklyBackupJob').timeBased().onWeekDay(ScriptApp.WeekDay.SUNDAY).atHour(4).create();
    ScriptApp.newTrigger('pushJob').timeBased().everyHours(1).create(); // 推播通知：每小時檢查一次，到了各裝置設定的時間才推
  }

  /** 檢查目前狀態，回傳給選單顯示 */
  function status() {
    var props = PropertiesService.getScriptProperties();
    var out = { initialized: !!props.getProperty('SHEET_ID'), pin: FinAuth.hasPin(), devices: FinAuth.listDevices(), triggers: 0, problems: [] };
    out.triggers = ScriptApp.getProjectTriggers().filter(function (t) { return t.getHandlerFunction() === 'dailyJob'; }).length;
    out.afternoonTriggers = ScriptApp.getProjectTriggers().filter(function (t) { return t.getHandlerFunction() === 'afternoonPriceJob'; }).length;
    out.backupTriggers = ScriptApp.getProjectTriggers().filter(function (t) { return t.getHandlerFunction() === 'weeklyBackupJob'; }).length;
    if (out.initialized) {
      try {
        FinRepo.reset();
        ['accounts', 'categories', 'instruments', 'transactions', 'prices', 'settings'].forEach(function (k) {
          FinRepo.readTable(k).bad.forEach(function (b) { out.problems.push(b.table + ' 第 ' + b.row + ' 列：' + b.problems.join('；')); });
        });
      } catch (e) { out.problems.push(e.message); }
    }
    return out;
  }

  return { initialize: initialize, installDailyTrigger: installDailyTrigger, status: status };
})();

/** 排程工作 */
var FinJobs = (function () {
  // 上櫃／興櫃股票 GOOGLEFINANCE 常常抓不到（例如太醫、綠界科技、元太），改用櫃買中心的收盤價當備援。免費、不用金鑰。
  // 兩個來源依序使用：
  //  1. 櫃買中心網站「上櫃股票每日收盤行情」指定今天日期：收盤後（約 14:30 起）就有當天收盤價；開盤前／假日回傳空清單
  //  2. 櫃買中心 OpenAPI：最近一個交易日的收盤價，但要到晚上才會換成當天的（所以早上 7 點跑的是前一天收盤）
  // 只有「現價」抓不到值時才會呼叫，每次 refreshPrices() 每個來源最多呼叫一次。
  // 需要 appsscript.json 的 script.external_request 權限；沒授權或抓取失敗都靜默回傳空物件，退回原本「沿用舊值」的邏輯。
  var TPEX_URL = 'https://www.tpex.org.tw/openapi/v1/tpex_mainboard_daily_close_quotes';
  var TPEX_DAILY_URL = 'https://www.tpex.org.tw/www/zh-tw/afterTrading/otc?type=EW&response=json&date=';
  function toClose_(v) {
    var n = Number(String(v === undefined || v === null ? '' : v).replace(/,/g, '').trim());
    return isFinite(n) && n > 0 ? n : 0;
  }
  function fetchTpexCloseMap_() {
    var map = {};
    try {
      var res = UrlFetchApp.fetch(TPEX_URL, { muteHttpExceptions: true });
      if (res.getResponseCode() !== 200) return map;
      var list = JSON.parse(res.getContentText());
      (list || []).forEach(function (it) {
        var code = String(it.SecuritiesCompanyCode || '').trim();
        var close = toClose_(it.Close);
        if (code && close) map[code] = close;
      });
    } catch (e) {
      try { Logger.log('TPEx 收盤價抓取失敗（沿用舊值）：' + (e && e.message ? e.message : e)); } catch (x) { /* ignore */ }
    }
    return map;
  }
  /** 櫃買中心網站指定日期（yyyy-MM-dd）的上櫃收盤行情：{ 代號: 收盤價 }；沒成交（收盤顯示 ----）的不列入 */
  function fetchTpexDailyMap_(date) {
    var map = {};
    try {
      var res = UrlFetchApp.fetch(TPEX_DAILY_URL + encodeURIComponent(String(date).replace(/-/g, '/')), { muteHttpExceptions: true });
      if (res.getResponseCode() !== 200) return map;
      var body = JSON.parse(res.getContentText()) || {};
      // 回應的日期要跟要求的一樣，避免拿到別天的資料
      if (body.date && String(body.date) !== String(date).replace(/-/g, '')) return map;
      (body.tables || []).forEach(function (t) {
        (t && t.data || []).forEach(function (row) {
          if (!Array.isArray(row)) return;
          var code = String(row[0] || '').trim();
          var close = toClose_(row[2]);
          if (code && close) map[code] = close;
        });
      });
    } catch (e) {
      try { Logger.log('TPEx 當日收盤行情抓取失敗：' + (e && e.message ? e.message : e)); } catch (x) { /* ignore */ }
    }
    return map;
  }

  // 上市股票／ETF（例如 0050）GOOGLEFINANCE 偶爾也會整檔回 #N/A，改用證交所的收盤行情當備援，做法比照櫃買中心：
  //  1. 證交所網站「每日收盤行情（全部）」指定今天日期：收盤後就有當天收盤價；開盤前／假日回的是別天，日期不符就不用
  //  2. 證交所 OpenAPI：最近一個交易日的收盤價（更新得比較晚）
  // 網站有時回 JSON、有時回 CSV（第一欄是民國日期，例如 1151012），兩種都看得懂。
  var TWSE_DAILY_URL = 'https://www.twse.com.tw/rwd/zh/afterTrading/STOCK_DAY_ALL?response=json&date=';
  var TWSE_OPEN_URL = 'https://openapi.twse.com.tw/v1/exchangeReport/STOCK_DAY_ALL';
  function rocToYmd_(v) {
    var s = String(v || '').replace(/[^0-9]/g, '');
    if (s.length === 7) return String(Number(s.slice(0, 3)) + 1911) + s.slice(3);
    return s; // 已經是西元 yyyyMMdd
  }
  function csvCells_(line) {
    var out = [], cur = '', q = false;
    for (var i = 0; i < line.length; i++) {
      var ch = line.charAt(i);
      if (q) { if (ch === '"') { if (line.charAt(i + 1) === '"') { cur += '"'; i++; } else q = false; } else cur += ch; }
      else if (ch === '"') q = true;
      else if (ch === ',') { out.push(cur); cur = ''; }
      else cur += ch;
    }
    out.push(cur);
    return out;
  }
  /** 證交所網站指定日期（yyyy-MM-dd）的上市收盤行情：{ 代號: 收盤價 }；回的是別天的資料就整份不用 */
  function fetchTwseDailyMap_(date) {
    var map = {}, want = String(date).replace(/-/g, '');
    try {
      var res = UrlFetchApp.fetch(TWSE_DAILY_URL + want, { muteHttpExceptions: true });
      if (res.getResponseCode() !== 200) return map;
      var text = String(res.getContentText() || '').replace(/^\uFEFF/, '').trim();
      if (text.charAt(0) === '{') {
        var body = JSON.parse(text) || {};
        if (body.date && rocToYmd_(body.date) !== want) return map;
        var fields = body.fields || [];
        var ci = fields.indexOf('證券代號'), pi = fields.indexOf('收盤價');
        if (ci < 0) ci = 0;
        if (pi < 0) pi = 7;
        (body.data || []).forEach(function (row) {
          if (!Array.isArray(row)) return;
          var code = String(row[ci] || '').trim(), close = toClose_(row[pi]);
          if (code && close) map[code] = close;
        });
      } else {
        var lines = text.split(/\r?\n/);
        var head = csvCells_(lines[0] || '');
        var di = head.indexOf('日期'), ci2 = head.indexOf('證券代號'), pi2 = head.indexOf('收盤價');
        if (ci2 < 0 || pi2 < 0) return map;
        for (var i = 1; i < lines.length; i++) {
          if (!lines[i]) continue;
          var c = csvCells_(lines[i]);
          if (di >= 0 && rocToYmd_(c[di]) !== want) continue;
          var code2 = String(c[ci2] || '').trim(), close2 = toClose_(c[pi2]);
          if (code2 && close2) map[code2] = close2;
        }
      }
    } catch (e) {
      try { Logger.log('證交所當日收盤行情抓取失敗：' + (e && e.message ? e.message : e)); } catch (x) { /* ignore */ }
    }
    return map;
  }
  /** 證交所 OpenAPI：最近一個交易日的上市收盤價 { 代號: 收盤價 } */
  function fetchTwseCloseMap_() {
    var map = {};
    try {
      var res = UrlFetchApp.fetch(TWSE_OPEN_URL, { muteHttpExceptions: true });
      if (res.getResponseCode() !== 200) return map;
      (JSON.parse(res.getContentText()) || []).forEach(function (it) {
        var code = String(it.Code || '').trim(), close = toClose_(it.ClosingPrice);
        if (code && close) map[code] = close;
      });
    } catch (e) {
      try { Logger.log('證交所收盤價抓取失敗（沿用舊值）：' + (e && e.message ? e.message : e)); } catch (x) { /* ignore */ }
    }
    return map;
  }

  // 加密貨幣可以改用 BitoPro（幣託）公開報價：跟 BitoPro app 顯示的市值／損益一致。免費、不用金鑰、不用登入。
  // 標的的「價格來源」選 BitoPro，「行情代碼」填交易對（例如 btc_twd；沒填就用「代號_計價幣別」）。
  var BITOPRO_URL = 'https://api.bitopro.com/v3/tickers';
  function fetchBitoProMap_() {
    var map = {};
    try {
      var res = UrlFetchApp.fetch(BITOPRO_URL, { muteHttpExceptions: true });
      if (res.getResponseCode() !== 200) return map;
      var body = JSON.parse(res.getContentText()) || {};
      (body.data || []).forEach(function (it) {
        var pair = String(it.pair || '').toLowerCase().trim();
        var price = toClose_(it.lastPrice);
        if (pair && price) map[pair] = price;
      });
    } catch (e) {
      try { Logger.log('BitoPro 報價抓取失敗（沿用舊值）：' + (e && e.message ? e.message : e)); } catch (x) { /* ignore */ }
    }
    return map;
  }
  /** BitoPro 日 K 線：{日期: 收盤價}（from～to，含頭尾；時間戳是 UTC 零點，換成台灣日期） */
  var BITOPRO_HISTORY_URL = 'https://api.bitopro.com/v3/trading-history/';
  function fetchBitoProHistory_(pair, from, to) {
    var map = {};
    try {
      var f = FinDates.parse(from), t = FinDates.parse(to);
      var fromSec = Math.floor(Date.UTC(f.y, f.m - 1, f.d - 1) / 1000), toSec = Math.floor(Date.UTC(t.y, t.m - 1, t.d + 1) / 1000);
      var res = UrlFetchApp.fetch(BITOPRO_HISTORY_URL + encodeURIComponent(pair) + '?resolution=1d&from=' + fromSec + '&to=' + toSec, { muteHttpExceptions: true });
      if (res.getResponseCode() !== 200) return map;
      var body = JSON.parse(res.getContentText()) || {};
      (body.data || []).forEach(function (k) {
        var close = toClose_(k.close), ts = Number(k.timestamp);
        if (!close || !(ts > 0)) return;
        var d = FinDates.today(ts); // 日 K 的時間戳是 UTC 當天 0 點＝台灣早上 8 點，算同一天
        if (d >= from && d <= to) map[d] = close;
      });
    } catch (e) {
      try { Logger.log('BitoPro 歷史價格失敗：' + (e && e.message ? e.message : e)); } catch (x) { /* ignore */ }
    }
    return map;
  }
  function bitoPair_(inst) {
    return (String(inst.quoteCode || '').trim() || (inst.symbol + '_' + (inst.quote || 'TWD'))).toLowerCase();
  }

  /** 把「現價」公式算出來的有效數字存進「上次有效價」；公式出錯就先查櫃買中心收盤價（當天優先），再不行就沿用舊值並標記狀態。
   *  價格來源是 BitoPro 的標的優先用 BitoPro 報價（抓不到才看公式），其餘照舊。 */
  function refreshPrices() {
    FinRepo.reset();
    var nowMs = FinClock.now();
    var now = FinDates.timestamp(nowMs);
    var today = FinDates.today(nowMs);
    var changed = 0, closes = []; // closes：這次拿到的有效價格，最後記進「價格歷史」（投資報表用）
    var dailyMap = null, openMap = null, bitoMap = null, twseDaily = null, twseOpen = null; // 第一次需要時才抓，整個執行每個來源只抓一次
    var instBySymbol = {};
    FinRepo.readTable('instruments').rows.forEach(function (i) { if (!i._bad) instBySymbol[String(i.symbol)] = i; });
    /** 台股（上市＋上櫃）收盤價備援：先找當天收盤（證交所→櫃買），沒有再找最近一個交易日（證交所→櫃買） */
    function twClose(symbol) {
      if (twseDaily === null) twseDaily = fetchTwseDailyMap_(today);
      if (twseDaily[symbol] > 0) return twseDaily[symbol];
      if (dailyMap === null) dailyMap = fetchTpexDailyMap_(today);
      if (dailyMap[symbol] > 0) return dailyMap[symbol];
      if (twseOpen === null) twseOpen = fetchTwseCloseMap_();
      if (twseOpen[symbol] > 0) return twseOpen[symbol];
      if (openMap === null) openMap = fetchTpexCloseMap_();
      return openMap[symbol] > 0 ? openMap[symbol] : 0;
    }
    FinRepo.readTable('prices').rows.forEach(function (r) {
      if (r._bad) return;
      var inst = instBySymbol[String(r.symbol)];
      if (inst && inst.priceSource === 'BitoPro') {
        if (bitoMap === null) bitoMap = fetchBitoProMap_();
        var bp = bitoMap[bitoPair_(inst)];
        if (bp > 0) {
          FinRepo.setCells('prices', r._row, { lastValid: bp, updatedAt: now, status: '正常' });
          closes.push({ symbol: String(r.symbol), close: bp });
          changed++;
          return;
        }
      }
      if (r.price > 0) {
        FinRepo.setCells('prices', r._row, { lastValid: r.price, updatedAt: now, status: '正常' });
        closes.push({ symbol: String(r.symbol), close: r.price });
        changed++;
        return;
      }
      // 只有台幣計價的台股／ETF 才查證交所＋櫃買中心；其他（外幣、美股、基金…）不查
      var isTw = !inst || (inst.quote === 'TWD' && (inst.type === '台股' || inst.type === 'ETF'));
      var close = isTw ? twClose(String(r.symbol)) : 0;
      if (close > 0) {
        FinRepo.setCells('prices', r._row, { lastValid: close, updatedAt: now, status: '正常' });
        closes.push({ symbol: String(r.symbol), close: close });
        changed++;
      } else if (r.lastValid > 0) {
        FinRepo.setCells('prices', r._row, { status: '沿用舊值' });
      } else {
        FinRepo.setCells('prices', r._row, { status: '缺價格' });
      }
    });
    try { recordCloses(today, closes); } catch (e) { try { Logger.log('記錄價格歷史失敗：' + (e && e.stack ? e.stack : e)); } catch (x) { /* ignore */ } }
    return changed;
  }

  // ---------- 價格歷史（投資報表算「某天收盤的市值」用） ----------
  // 每次更新價格時記下當天的價格（同一天記過就覆蓋：早上 7 點記的是前一天收盤，傍晚 6 點會換成當天收盤）。
  // 第一次用報表時另外補抓過去的收盤價：台股從證交所／櫃買中心的個股月成交資訊，其他（美股、匯率）用 GOOGLEFINANCE 歷史資料。
  var TWSE_MONTH_URL = 'https://www.twse.com.tw/rwd/zh/afterTrading/STOCK_DAY?response=json&date=';
  var TPEX_MONTH_URL = 'https://www.tpex.org.tw/www/zh-tw/afterTrading/tradingStock?response=json&code=';
  function ymdDash_(v) { var s = rocToYmd_(v); return s.length === 8 ? s.slice(0, 4) + '-' + s.slice(4, 6) + '-' + s.slice(6, 8) : ''; }
  function num_(v) { var n = Number(String(v === null || v === undefined ? '' : v).replace(/,/g, '')); return isFinite(n) ? n : 0; }

  /** 記下（或更新）某天的價格：list [{symbol, close}]；date 預設是同一天 */
  function recordCloses(date, list) {
    var rows = (list || []).filter(function (x) { return x && x.symbol && x.close > 0; });
    if (!rows.length) return 0;
    var existing = {};
    FinRepo.goodRows('priceHistory').forEach(function (r) { existing[r.date + '|' + r.symbol] = r; });
    var add = [], seen = {};
    rows.forEach(function (x) {
      var d = x.date || date, k = d + '|' + x.symbol, e = existing[k];
      if (seen[k]) return;
      seen[k] = true;
      if (e) { if (Number(e.close) !== Number(x.close)) FinRepo.setCells('priceHistory', e._row, { close: Number(x.close) }); }
      else add.push({ date: d, symbol: x.symbol, close: Number(x.close) });
    });
    if (add.length) FinRepo.append('priceHistory', add);
    return add.length;
  }

  /** 台股某檔某個月每天的收盤價 {日期: 收盤}：先查證交所（上市），沒有再查櫃買中心（上櫃） */
  function fetchTwMonth_(code, ym) {
    var out = {};
    try {
      var res = UrlFetchApp.fetch(TWSE_MONTH_URL + ym.replace('-', '') + '01&stockNo=' + encodeURIComponent(code), { muteHttpExceptions: true });
      if (res.getResponseCode() === 200) {
        var j = JSON.parse(res.getContentText());
        (j && j.stat === 'OK' && j.data || []).forEach(function (r) { var d = ymdDash_(r[0]), v = num_(r[6]); if (d && v > 0) out[d] = v; });
      }
    } catch (e) { /* 換櫃買中心 */ }
    if (Object.keys(out).length) return out;
    try {
      var res2 = UrlFetchApp.fetch(TPEX_MONTH_URL + encodeURIComponent(code) + '&date=' + ym.replace('-', '/') + '/01', { muteHttpExceptions: true });
      if (res2.getResponseCode() === 200) {
        var j2 = JSON.parse(res2.getContentText());
        var t = j2 && j2.tables && j2.tables[0];
        (t && t.data || []).forEach(function (r) { var d = ymdDash_(r[0]), v = num_(r[6]); if (d && v > 0) out[d] = v; });
      }
    } catch (e) { /* 查不到就算了 */ }
    return out;
  }

  /** GOOGLEFINANCE 歷史收盤（美股、匯率等）：在暫存分頁放公式、等算完讀回來，最後刪掉分頁。回傳 {代號: {日期: 收盤}} */
  /** jobs: [{inst, from, to}]（每檔只抓還缺的那段日期） */
  function googleHistory_(jobs) {
    var out = {};
    if (!jobs.length) return out;
    var insts = jobs.map(function (j) { return j.inst; });
    var ss = FinRepo.spreadsheet(), name = '_價格歷史暫存', sh = null;
    try {
      sh = ss.getSheetByName(name) || ss.insertSheet(name);
      sh.clear();
      jobs.forEach(function (j, i) {
        var f = FinDates.parse(j.from), t = FinDates.parse(j.to);
        var attr = /^CURRENCY:/i.test(j.inst.quoteCode) ? 'price' : 'close';
        sh.getRange(1, i * 2 + 1).setFormula('=GOOGLEFINANCE("' + j.inst.quoteCode + '","' + attr + '",DATE(' + f.y + ',' + f.m + ',' + f.d + '),DATE(' + t.y + ',' + t.m + ',' + t.d + ')+1,"DAILY")');
      });
      var vals = [];
      for (var tries = 0; tries < 12; tries++) {
        SpreadsheetApp.flush();
        vals = sh.getDataRange().getValues();
        var loading = insts.some(function (inst, i) { return /loading/i.test(String((vals[0] || [])[i * 2])); });
        if (!loading) break;
        Utilities.sleep(1500);
      }
      insts.forEach(function (inst, i) {
        var m = {};
        for (var r = 1; r < vals.length; r++) {
          var dv = vals[r][i * 2], cv = Number(vals[r][i * 2 + 1]);
          if (Object.prototype.toString.call(dv) !== '[object Date]' || !(cv > 0)) continue;
          m[FinDates.today(dv.getTime())] = cv;
        }
        out[inst.symbol] = m;
      });
    } catch (e) {
      try { Logger.log('GOOGLEFINANCE 歷史價格失敗：' + (e && e.stack ? e.stack : e)); } catch (x) { /* ignore */ }
    } finally {
      try { if (sh) ss.deleteSheet(sh); } catch (e) { /* ignore */ }
    }
    return out;
  }

  /**
   * 補抓歷史收盤價到「價格歷史」：opts {from, to, symbols, instruments, base}。已經有的日期不重抓、不覆蓋。
   * 回傳 {added, symbols: [{symbol, days}], failed: [代號]}
   */
  function backfillHistory(opts) {
    var from = opts.from, to = opts.to, base = opts.base || 'TWD', insts = opts.instruments || {};
    var have = {};
    FinRepo.goodRows('priceHistory').forEach(function (r) { have[r.date + '|' + r.symbol] = true; });
    var months = [];
    for (var ym = FinDates.ymOf(from); ym <= FinDates.ymOf(to); ym = FinDates.addMonths(ym, 1)) months.push(ym);
    var rows = [], report = [], failed = [], gf = [];
    function take(sym, map) {
      var n = 0;
      Object.keys(map).forEach(function (d) {
        if (d < from || d > to || have[d + '|' + sym]) return;
        have[d + '|' + sym] = true;
        rows.push({ date: d, symbol: sym, close: map[d] }); n++;
      });
      return n;
    }
    /** 這檔在 from～to 之間還缺的第一天與最後一天（weekdaysOnly：只看平日）；都有了回傳 null，就不用再抓 */
    var firstDate = opts.firstDate || {};
    function missingRange(sym, weekdaysOnly) {
      var first = '', last = '', start = firstDate[sym] && firstDate[sym] > from ? firstDate[sym] : from;
      for (var d = start; d <= to; d = FinDates.addDays(d, 1)) {
        if (weekdaysOnly) { var wd = FinDates.weekday(d); if (wd === 0 || wd === 6) continue; }
        if (have[d + '|' + sym]) continue;
        if (!first) first = d;
        last = d;
      }
      return first ? { from: first, to: last } : null;
    }
    (opts.symbols || []).forEach(function (sym) {
      var inst = insts[sym];
      if (!inst || sym === base) return;
      var isTw = (inst.quote || base) === 'TWD' && (inst.type === '台股' || inst.type === 'ETF');
      if (isTw) {
        var got = 0, any = false;
        var twStart = firstDate[sym] && firstDate[sym] > from ? firstDate[sym] : from;
        months.forEach(function (ym) {
          // 這個月的平日都有了就不用再抓；這檔第一筆交易之前的月份也不用
          var r = FinDates.monthRange(ym), a = r.from < twStart ? twStart : r.from, b = r.to > to ? to : r.to, need = false;
          if (a > b) { any = true; return; }
          for (var d = a; d <= b; d = FinDates.addDays(d, 1)) { var wd = FinDates.weekday(d); if (wd !== 0 && wd !== 6 && !have[d + '|' + sym]) { need = true; break; } }
          if (!need) { any = true; return; }
          var m = fetchTwMonth_(sym, ym);
          if (Object.keys(m).length) any = true;
          got += take(sym, m);
        });
        if (!any) failed.push(sym);
        report.push({ symbol: sym, days: got });
      } else if (inst.priceSource === 'BitoPro') {
        // 加密貨幣：BitoPro 的日 K 線（台灣時間每天一根，收盤價＝當天最後成交價）；只抓還缺的那段
        var mr = missingRange(sym, false);
        if (!mr) { report.push({ symbol: sym, days: 0 }); return; }
        var bm = fetchBitoProHistory_(bitoPair_(inst), mr.from, mr.to);
        if (!Object.keys(bm).length) failed.push(sym);
        report.push({ symbol: sym, days: take(sym, bm) });
      } else if (inst.quoteCode && inst.priceSource === 'GOOGLEFINANCE') {
        var gr = missingRange(sym, true);
        if (gr) gf.push({ inst: inst, from: gr.from, to: gr.to }); else report.push({ symbol: sym, days: 0 });
      }
    });
    var g = googleHistory_(gf);
    gf.forEach(function (j) {
      var m = g[j.inst.symbol] || {};
      if (!Object.keys(m).length) failed.push(j.inst.symbol);
      report.push({ symbol: j.inst.symbol, days: take(j.inst.symbol, m) });
    });
    rows.sort(function (a, b) { return a.date < b.date ? -1 : a.date > b.date ? 1 : (a.symbol < b.symbol ? -1 : 1); });
    if (rows.length) FinRepo.append('priceHistory', rows);
    return { added: rows.length, symbols: report, failed: failed };
  }

  return { refreshPrices: refreshPrices, recordCloses: recordCloses, backfillHistory: backfillHistory, fetchTwMonth_: fetchTwMonth_, fetchTpexCloseMap_: fetchTpexCloseMap_, fetchTpexDailyMap_: fetchTpexDailyMap_, fetchTwseDailyMap_: fetchTwseDailyMap_, fetchTwseCloseMap_: fetchTwseCloseMap_, fetchBitoProMap_: fetchBitoProMap_ };
})();
