/**
 * 財務管理系統 — Apps Script 後端（自動產生，請勿直接編輯）
 * 由 tools/build-gas.js 從 core/ 與 server/ 合併而成。
 */

// ==================== core/schema.js ====================
/**
 * 資料表結構：程式內用英文 key，Sheet 表頭用中文（依表頭文字對應，欄位順序可被你手動調整）。
 * 欄位型別：text 文字、num 數字、date 日期（yyyy-MM-dd 文字）、ts 時間戳記文字、bool 是／否
 */
var FinSchema = (function () {
  var ENUMS = {
    accountTypes: ['銀行', '數位錢包', '現金', '證券', '加密交易所', '信用卡', '貸款', '應收', '應付', '點數'],
    txTypes: ['收入', '支出', '轉帳', '換匯', '買入', '賣出', '股息', '股數調整', '退款', '調整'],
    instrumentTypes: ['法幣', '台股', '美股', 'ETF', '加密', '點數'],
    txStatus: ['有效', '作廢', '待確認', '已略過'],
    categoryTypes: ['收入', '支出', '系統'],
    recurFreq: ['每週', '每月', '每N個月', '每季', '每年', '每N天'],
    recurAnchor: ['固定', '實際日期'],
    recurMode: ['自動入帳', '提醒確認', '券商定期定額', '手動下單'],
    recurHoliday: ['順延', '提前', '不調整'],
    recurTypes: ['收入', '支出', '轉帳', '換匯', '買入', '賣出', '股息', '貸款還款'],
    priceSources: ['GOOGLEFINANCE', 'BitoPro', 'CoinGecko', '固定值', '手動'],
  };
  // 第 1 批已開放的交易類型；其餘類型在後續批次啟用
  var ENABLED_TX_TYPES = ['收入', '支出', '轉帳', '換匯', '買入', '賣出', '股息', '股數調整', '退款', '調整'];
  var LIABILITY_TYPES = ['信用卡', '貸款', '應付'];

  function c(key, header, type, tolerant, autoAdd) { return { key: key, header: header, type: type || 'text', tolerant: !!tolerant, autoAdd: !!autoAdd }; }
  // autoAdd：後來才加的選填欄位。舊試算表沒有這一欄時，程式第一次讀寫會自動在表頭最右邊補上，不用手動執行「初始化／修復資料表」

  var TABLES = {
    settings: { sheet: '設定', idKey: 'key', cols: [c('key', '鍵'), c('value', '值'), c('note', '說明')] },
    auditLog: {
      sheet: '異動紀錄', idKey: null,
      cols: [c('at', '時間', 'ts'), c('action', '動作'), c('table', '資料表'), c('refId', '資料ID'), c('summary', '摘要'), c('device', '裝置')],
    },
    accounts: {
      sheet: '帳戶', idKey: 'id', idPrefix: 'A', idWidth: 3,
      cols: [c('id', '帳戶ID'), c('name', '名稱'), c('institution', '機構'), c('type', '類型'), c('defaultSymbol', '預設幣別'),
        c('sort', '排序', 'num'), c('active', '啟用', 'bool'), c('note', '備註'), c('createdAt', '建立時間', 'ts'), c('updatedAt', '更新時間', 'ts')],
    },
    cardSettings: {
      sheet: '信用卡設定', idKey: 'accountId',
      cols: [c('accountId', '帳戶ID'), c('limit', '額度', 'num'), c('statementDay', '結帳日', 'num'), c('dueDay', '繳款日', 'num'),
        c('expiry', '到期年月'), c('payAccountId', '預設繳款帳戶ID'), c('note', '備註'), c('limitGroup', '額度群組'),
        c('postDelayDays', '通常幾天後請款', 'num', true)],
    },
    loanSettings: {
      sheet: '貸款設定', idKey: 'accountId',
      cols: [c('accountId', '帳戶ID'), c('principal', '貸款金額', 'num'), c('rate', '年利率', 'num'), c('terms', '期數', 'num'),
        c('startDate', '起貸日', 'date'), c('payDay', '每月還款日', 'num'), c('method', '還款方式'), c('payAccountId', '預設扣款帳戶ID'),
        c('payment', '每期還款金額', 'num', true), c('openTerm', '開帳前已繳期數', 'num', true), c('openBalance', '開帳時剩餘本金', 'num', true),
        c('interestBasis', '計息方式', 'text', true, true)],
    },
    brokerSettings: {
      sheet: '證券帳戶設定', idKey: 'accountId',
      cols: [c('accountId', '帳戶ID'), c('market', '市場'), c('feeRate', '手續費率', 'num'), c('feeDiscount', '手續費折扣', 'num'),
        c('feeCurrency', '手續費幣別'), c('minFee', '最低手續費', 'num'), c('oddLotMinFee', '零股最低手續費', 'num'),
        c('sipFixedFee', '定期定額固定手續費', 'num'), c('sipFeeRate', '定期定額手續費率', 'num'), c('sipFeeCap', '定期定額每筆上限', 'num'),
        c('sipMinAmount', '定期定額最低單筆投入', 'num'), c('taxRateStock', '證交稅率(股票)', 'num'), c('taxRateEtf', '證交稅率(ETF)', 'num'),
        c('buySettleDays', '買入交割天數', 'num'), c('sellSettleDays', '賣出交割天數', 'num'), c('calendar', '交割日曆'),
        c('settleAccountId', '預設交割帳戶ID'), c('note', '備註'), c('dividendAccountId', '股息入帳帳戶ID')],
    },
    categories: {
      sheet: '分類', idKey: 'id', idPrefix: 'C', idWidth: 3,
      cols: [c('id', '分類ID'), c('type', '類型'), c('parentId', '上層分類ID'), c('name', '名稱'), c('icon', '圖示'), c('color', '顏色'),
        c('sort', '排序', 'num'), c('active', '啟用', 'bool'), c('createdAt', '建立時間', 'ts'), c('updatedAt', '更新時間', 'ts')],
    },
    instruments: {
      sheet: '標的', idKey: 'symbol',
      cols: [c('symbol', '標的代號'), c('name', '名稱'), c('type', '類型'), c('quote', '計價幣別'), c('decimals', '小數位數', 'num'),
        c('priceSource', '價格來源'), c('quoteCode', '行情代碼'), c('active', '啟用', 'bool'), c('note', '備註'),
        c('createdAt', '建立時間', 'ts'), c('updatedAt', '更新時間', 'ts')],
    },
    transactions: {
      sheet: '交易', idKey: 'id', idPrefix: 'T', idWidth: 6,
      cols: [c('id', '交易ID'), c('date', '日期', 'date'), c('settleDate', '交割日', 'date'), c('type', '類型'),
        c('srcAccount', '來源帳戶'), c('srcSymbol', '來源標的'), c('srcQty', '來源數量', 'num'),
        c('dstAccount', '目的帳戶'), c('dstSymbol', '目的標的'), c('dstQty', '目的數量', 'num'),
        c('categoryId', '分類ID'), c('amount', '成交金額', 'num'), c('fee', '手續費', 'num'), c('tax', '稅款', 'num'),
        c('relatedSymbol', '關聯標的'), c('groupId', '群組ID'), c('relatedTxId', '關聯交易ID'), c('recurringId', '定期ID'),
        c('note', '備註'), c('status', '狀態'), c('createdAt', '建立時間', 'ts'), c('updatedAt', '更新時間', 'ts'),
        c('plannedDate', '計畫日期', 'date'),
        // 2026-09-24 A 組新增（加在最後，部署後要跑「初始化／修復資料表」補欄位）
        c('merchant', '商家'), c('tags', '標籤'), c('fxSymbol', '原幣'), c('fxQty', '原幣金額', 'num')],
    },
    txTags: { sheet: '交易標籤', idKey: null, cols: [c('txId', '交易ID'), c('tag', '標籤')] },
    // 信用卡分期（零利率）：購買當下以一筆「支出」記全額（txId），這裡只記期數與零頭放哪；金額、日期、卡片一律取自那筆交易，
    // 改了原交易就自動重算。帳單只把當期那一份算進待繳／本期消費（core/creditcard.js）。
    installments: {
      sheet: '分期', idKey: 'id', idPrefix: 'I', idWidth: 3,
      cols: [c('id', '分期ID'), c('txId', '交易ID'), c('terms', '期數', 'num'), c('remainderOn', '零頭'), c('payoffDate', '提前清償日', 'date'),
        c('createdAt', '建立時間', 'ts'), c('updatedAt', '更新時間', 'ts')],
    },
    recurring: {
      sheet: '定期', idKey: 'id', idPrefix: 'R', idWidth: 3,
      cols: [c('id', '定期ID'), c('name', '名稱'), c('freq', '頻率'), c('days', '執行日'), c('holiday', '假日處理'),
        c('startDate', '起始日', 'date'), c('endDate', '結束日', 'date'), c('type', '類型'),
        c('srcAccount', '來源帳戶'), c('srcSymbol', '來源標的'), c('srcQty', '來源數量', 'num'),
        c('dstAccount', '目的帳戶'), c('dstSymbol', '目的標的'), c('dstQty', '目的數量', 'num'),
        c('categoryId', '分類ID'), c('mode', '執行方式'), c('remindDays', '資金備妥提醒', 'num'), c('settleDays', '交割天數', 'num'),
        c('active', '啟用', 'bool'), c('lastRun', '上次執行日', 'date'), c('note', '備註'),
        c('createdAt', '建立時間', 'ts'), c('updatedAt', '更新時間', 'ts'),
        // 2026-10-10 新增：「每N天」頻率的起算方式（固定＝從起始日每 N 天；實際日期＝從上一次實際付款／略過的日子再算 N 天）；2026-10-11 起「每N個月」也適用
        c('anchor', '起算方式'),
        // 2026-10-11 新增：各月預估（「1月:2500、3月:670」＝哪個月大約付多少；電費這種有季節的帳單用，確認入帳時自動更新成實際金額）
        c('monthEstimates', '各月預估'),
        // 2026-12-21 新增：確認後轉到（收入＋提醒確認用，例如利息）：在待辦確認金額時，同時記一筆同金額的轉帳，從入帳帳戶轉到這個帳戶；
        // 留空＝不轉；入帳帳戶就是這個帳戶也不轉。autoAdd：舊試算表第一次讀寫時自動補上這一欄
        c('confirmTransferTo', '確認後轉到', 'text', false, true)],
    },
    prices: {
      sheet: '價格', idKey: 'symbol',
      cols: [c('symbol', '標的代號'), c('price', '現價', 'num', true), c('lastValid', '上次有效價', 'num'), c('quote', '計價幣別'),
        c('updatedAt', '更新時間', 'ts'), c('status', '狀態')],
    },
    priceHistory: { sheet: '價格歷史', idKey: null, cols: [c('date', '日期', 'date'), c('symbol', '標的代號'), c('close', '收盤價', 'num')] },
    holidays: {
      sheet: '休市日', idKey: null,
      cols: [c('market', '市場'), c('date', '日期', 'date'), c('name', '名稱'), c('trading', '有交易', 'bool'), c('settling', '有辦理交割', 'bool'), c('source', '來源')],
    },
    snapshots: {
      sheet: '快照', idKey: null,
      cols: [c('date', '日期', 'date'), c('cash', '現金存款', 'num'), c('fxCash', '外幣現金', 'num'), c('stocks', '股票與ETF', 'num'),
        c('crypto', '加密', 'num'), c('receivable', '應收', 'num'), c('cardDebt', '信用卡負債', 'num'), c('loanDebt', '貸款負債', 'num'),
        c('payable', '應付', 'num'), c('assets', '總資產', 'num'), c('liabilities', '總負債', 'num'), c('netWorth', '淨資產', 'num')],
    },
  };

  // 「選項」是橫向表：每一欄是一份清單
  var OPTION_LISTS = [
    { header: '帳戶類型', enumKey: 'accountTypes' }, { header: '交易類型', enumKey: 'txTypes' },
    { header: '標的類型', enumKey: 'instrumentTypes' }, { header: '定期頻率', enumKey: 'recurFreq' },
    { header: '定期執行方式', enumKey: 'recurMode' }, { header: '價格來源', enumKey: 'priceSources' },
    { header: '交易狀態', enumKey: 'txStatus' }, { header: '標籤', enumKey: null },
  ];
  var OPTIONS_SHEET = '選項';

  // 建立 Sheet 的順序（也是分頁順序）
  var SHEET_ORDER = ['settings', 'options', 'auditLog', 'accounts', 'cardSettings', 'loanSettings', 'brokerSettings', 'categories',
    'instruments', 'transactions', 'txTags', 'recurring', 'prices', 'priceHistory', 'holidays', 'snapshots', 'installments'];

  function headers(tableKey) { return TABLES[tableKey].cols.map(function (col) { return col.header; }); }
  function colOf(tableKey, key) {
    var cols = TABLES[tableKey].cols;
    for (var i = 0; i < cols.length; i++) if (cols[i].key === key) return cols[i];
    return null;
  }

  var api = {
    ENUMS: ENUMS, ENABLED_TX_TYPES: ENABLED_TX_TYPES, LIABILITY_TYPES: LIABILITY_TYPES, TABLES: TABLES,
    OPTION_LISTS: OPTION_LISTS, OPTIONS_SHEET: OPTIONS_SHEET, SHEET_ORDER: SHEET_ORDER, headers: headers, colOf: colOf,
    DB_VERSION: 1,
    APP_VERSION: '0.9.112',
  };
  return api;
})();

// ==================== core/money.js ====================
/**
 * 金額精度：Sheet 存自然單位（USD 100.25），計算時先轉成「整數最小單位」再加減，
 * 避免浮點誤差（0.1 + 0.2 = 0.3）。四捨五入一律「四捨五入到最近，正好一半時進位（遠離 0）」。
 */
var FinMoney = (function () {
  function toUnits(amount, decimals) {
    var n = Number(amount);
    if (amount === null || amount === '' || amount === undefined || !isFinite(n)) throw new Error('金額不是有效數字');
    var neg = n < 0;
    // 用字串移動小數點，避免 1.005 * 100 = 100.49999999999999 這類問題
    var s = Math.abs(n).toFixed(Math.max(decimals + 4, 10));
    var dot = s.indexOf('.');
    var ip = s.slice(0, dot);
    var fp = s.slice(dot + 1);
    var u = Number(ip + fp.slice(0, decimals));
    if (fp.charAt(decimals) >= '5') u += 1;
    if (!Number.isSafeInteger(u)) throw new Error('金額過大');
    return u === 0 ? 0 : (neg ? -u : u);
  }

  function fromUnits(units, decimals) {
    return units / Math.pow(10, decimals);
  }

  /** 金額的小數位數是否在標的允許範圍內（例如 TWD 不能有小數） */
  function fitsDecimals(amount, decimals) {
    var n = Number(amount);
    if (!isFinite(n)) return false;
    var s = Math.abs(n).toFixed(decimals + 4);
    var fp = s.slice(s.indexOf('.') + 1).slice(decimals);
    return /^0*$/.test(fp);
  }

  function round(amount, decimals) { return fromUnits(toUnits(amount, decimals), decimals); }

  function groupDigits(intStr) {
    return intStr.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  }

  /**
   * 帳單／分期／貸款用的位數：台幣、日圓、韓元的銀行帳單習慣以「整數元」計算，
   * 即使帳戶允許記到小數（例如電子支付餘額 537.75），分期每期金額與貸款利息仍算到整數元。
   */
  var WHOLE_CURRENCIES = { TWD: true, JPY: true, KRW: true };
  function billingDecimals(symbol, decimals) { return WHOLE_CURRENCIES[symbol] ? Math.min(0, decimals) : decimals; }

  /** 顯示用：千分位、固定小數位數。opts.sign 顯示正號；opts.trim 去掉多餘的尾端 0；opts.trimWhole 小數全是 0 時整段不顯示 */
  function format(amount, decimals, opts) {
    opts = opts || {};
    var n = Number(amount);
    if (!isFinite(n)) return '';
    var units = toUnits(n, decimals);
    var neg = units < 0;
    var s = (Math.abs(units) / Math.pow(10, decimals)).toFixed(decimals);
    var parts = s.split('.');
    var frac = parts[1] || '';
    if (opts.trim) frac = frac.replace(/0+$/, '');
    if (opts.trimWhole && /^0*$/.test(frac)) frac = ''; // 整數金額不顯示 .00（例如台幣 1,140；有角分時才顯示 537.75）
    var out = groupDigits(parts[0]) + (frac ? '.' + frac : '');
    if (neg) out = '-' + out;
    else if (opts.sign && units > 0) out = '+' + out;
    return out;
  }

  /** 換算：某標的數量 × 匯率（或價格）→ 另一個標的的自然單位數字（不四捨五入，彙總後再取整） */
  function mul(qty, rate) { return Number(qty) * Number(rate); }

  var api = { toUnits: toUnits, fromUnits: fromUnits, fitsDecimals: fitsDecimals, round: round, format: format, mul: mul, billingDecimals: billingDecimals };
  return api;
})();

// ==================== core/dates.js ====================
/**
 * 日期工具：日期一律用 'yyyy-MM-dd' 文字，時間戳記用台灣時間（UTC+8，無日光節約）'yyyy-MM-dd HH:mm:ss'。
 * 不依賴 Date 的本地時區，Node 與 Apps Script 結果一致。
 */
var FinDates = (function () {
  var TZ_OFFSET_MS = 8 * 3600 * 1000;

  function pad(n, w) { var s = String(n); while (s.length < (w || 2)) s = '0' + s; return s; }

  function daysInMonth(y, m) { return new Date(Date.UTC(y, m, 0)).getUTCDate(); }

  function parse(str) {
    var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(str === null || str === undefined ? '' : str).trim());
    if (!m) return null;
    var y = +m[1], mo = +m[2], d = +m[3];
    if (mo < 1 || mo > 12 || d < 1 || d > daysInMonth(y, mo)) return null;
    return { y: y, m: mo, d: d };
  }

  function isValid(str) { return parse(str) !== null; }
  function format(y, m, d) { return pad(y, 4) + '-' + pad(m) + '-' + pad(d); }

  function addDays(str, n) {
    var p = parse(str);
    if (!p) throw new Error('日期格式錯誤：' + str);
    var t = new Date(Date.UTC(p.y, p.m - 1, p.d + n));
    return format(t.getUTCFullYear(), t.getUTCMonth() + 1, t.getUTCDate());
  }

  /** 兩個日期相差幾天（b − a；同一天是 0） */
  function daysBetween(a, b) {
    var pa = parse(a), pb = parse(b);
    if (!pa || !pb) throw new Error('日期格式錯誤：' + (pa ? b : a));
    return Math.round((Date.UTC(pb.y, pb.m - 1, pb.d) - Date.UTC(pa.y, pa.m - 1, pa.d)) / 86400000);
  }

  function weekday(str) { // 0=週日
    var p = parse(str);
    return new Date(Date.UTC(p.y, p.m - 1, p.d)).getUTCDay();
  }

  function ymOf(str) { return String(str).slice(0, 7); }
  function monthRange(ym) {
    var y = +ym.slice(0, 4), m = +ym.slice(5, 7);
    return { from: format(y, m, 1), to: format(y, m, daysInMonth(y, m)) };
  }
  function addMonths(ym, n) {
    var y = +ym.slice(0, 4), m = +ym.slice(5, 7) - 1 + n;
    y += Math.floor(m / 12); m = ((m % 12) + 12) % 12;
    return pad(y, 4) + '-' + pad(m + 1);
  }

  /** 毫秒時間戳 → 台灣時間 'yyyy-MM-dd HH:mm:ss' */
  function timestamp(ms) {
    var t = new Date(ms + TZ_OFFSET_MS);
    return format(t.getUTCFullYear(), t.getUTCMonth() + 1, t.getUTCDate()) + ' ' +
      pad(t.getUTCHours()) + ':' + pad(t.getUTCMinutes()) + ':' + pad(t.getUTCSeconds());
  }
  function today(ms) { return timestamp(ms).slice(0, 10); }

  /** Sheet 讀到的日期儲存格可能是字串或 Date 物件（手動輸入時），統一成 'yyyy-MM-dd'；無法辨識回傳 null */
  function fromCell(v) {
    if (v === null || v === undefined || v === '') return '';
    if (Object.prototype.toString.call(v) === '[object Date]') {
      if (isNaN(v.getTime())) return null;
      return today(v.getTime());
    }
    var s = String(v).trim();
    if (isValid(s)) return s;
    // 也接受 '2026/3/4'、'2026.3.4'、'2026-3-4'，以及後面帶時間的寫法（例如 Sheets API 把日期時間格輸出成 '2026/3/4 上午 12:00:00'）
    var m = /^(\d{4})[\/.\-](\d{1,2})[\/.\-](\d{1,2})(?:[ T].*)?$/.exec(s);
    if (m) { var f = format(+m[1], +m[2], +m[3]); return isValid(f) ? f : null; }
    return null;
  }


  /** 某市場在這天是否「辦理交割」的營業日：週六日一律不算；holidaySet 為 {'市場|日期': {trading,settling}} */
  function isSettleDay(str, market, holidaySet) {
    var wd = weekday(str);
    if (wd === 0 || wd === 6) return false;
    var h = holidaySet ? holidaySet[market + '|' + str] : null;
    if (h && h.settling === false) return false;
    return true;
  }

  /** 某市場在這天是否「有交易」：週六日一律不算；holidaySet 為 {'市場|日期': {trading,settling}}。
   * 與 isSettleDay 的差異：春節封關「僅辦理結算交割作業」的日子 trading=false、settling=true，isTradingDay 回傳 false、isSettleDay 回傳 true。 */
  function isTradingDay(str, market, holidaySet) {
    var wd = weekday(str);
    if (wd === 0 || wd === 6) return false;
    var h = holidaySet ? holidaySet[market + '|' + str] : null;
    if (h && h.trading === false) return false;
    return true;
  }

  /** 成交日後第 n 個營業日（依 markets 陣列全部都要是營業日才算，例如複委託用 ['台灣','美國']） */
  function addSettleDays(tradeDate, n, markets, holidaySet) {
    var d = tradeDate, count = 0, guard = 0;
    while (count < n) {
      d = addDays(d, 1);
      var ok = true;
      for (var i = 0; i < markets.length; i++) { if (!isSettleDay(d, markets[i], holidaySet)) { ok = false; break; } }
      if (ok) count++;
      if (++guard > 3650) throw new Error('交割日推算超出範圍');
    }
    return d;
  }

  /** 把「休市日」表的列轉成 isSettleDay/addSettleDays 用的查表：{'市場|日期': {trading, settling}} */
  function buildHolidaySet(rows) {
    var set = {};
    (rows || []).forEach(function (r) { set[r.market + '|' + r.date] = { trading: r.trading, settling: r.settling }; });
    return set;
  }

  var api = {
    parse: parse, isValid: isValid, format: format, addDays: addDays, daysBetween: daysBetween, weekday: weekday, ymOf: ymOf, monthRange: monthRange,
    addMonths: addMonths, timestamp: timestamp, today: today, fromCell: fromCell, daysInMonth: daysInMonth,
    isSettleDay: isSettleDay, isTradingDay: isTradingDay, addSettleDays: addSettleDays, buildHolidaySet: buildHolidaySet,
  };
  return api;
})();

// ==================== core/recurring.js ====================
/**
 * 定期交易（設計文件 db-design.md §7.5）：到期日推算、資金備妥提醒日、交割天數預設值、
 * 「交割日是自動算出還是手動改過」判斷、去重、定期不定額的建議金額。全部是純函式，不做任何 I/O。
 *
 * 名詞：
 *  - 「預定日」（planned）：範本設定的日期（例如每月 6 號），不受假日調整影響，是去重用的鍵。
 *  - 「到期日」（due）：依「假日處理」規則調整後、實際會執行／產生待確認的日子。
 *  - 「有交易」：休市日表的 trading 欄位，用在到期日的假日順延／提前判斷。
 *  - 「有辦理交割」：休市日表的 settling 欄位，用在資金備妥提醒與交割日推算；春節封關「僅辦理交割」的日子
 *    trading=false、settling=true，兩者在這種日子會給出不同答案（db-design 7.4／7.5 的重點）。
 */
var FinRecurring = (function () {

  var HOLIDAY_POLICIES = ['順延', '提前', '不調整'];

  function allTradingDay(d, markets, holidaySet) {
    for (var i = 0; i < markets.length; i++) if (!FinDates.isTradingDay(d, markets[i], holidaySet)) return false;
    return true;
  }
  function allSettleDay(d, markets, holidaySet) {
    for (var i = 0; i < markets.length; i++) if (!FinDates.isSettleDay(d, markets[i], holidaySet)) return false;
    return true;
  }

  // ---------- 到期日推算 ----------

  /** 範本「每月」頻率在某年某月的候選「預定日」（未經假日調整），31 號遇小月取月底 */
  function monthlyRawDates(days, year, month) {
    var last = FinDates.daysInMonth(year, month);
    var uniq = {};
    (days || []).forEach(function (dd) { uniq[Math.min(Math.max(1, Number(dd) || 1), 31)] = true; });
    return Object.keys(uniq).map(Number).sort(function (a, b) { return a - b; })
      .map(function (dd) { return FinDates.format(year, month, Math.min(dd, last)); });
  }

  /** 把「預定日」依假日處理政策調整成「到期日」：markets 全部都要「有交易」才算 */
  function adjustForHoliday(planned, holiday, markets, holidaySet) {
    var d = planned;
    if (holiday === '提前') {
      while (!allTradingDay(d, markets, holidaySet)) d = FinDates.addDays(d, -1);
      return d;
    }
    if (holiday === '不調整') return d;
    // 預設／'順延'：順延到下一個「有交易」的日子（券商台股定期定額的做法）
    while (!allTradingDay(d, markets, holidaySet)) d = FinDates.addDays(d, 1);
    return d;
  }

  /** 資金備妥提醒日 = 到期日之前第 remindDays 個「有辦理交割」的營業日（預設 1） */
  function fundingReminderDate(dueDate, remindDays, markets, holidaySet) {
    var n = remindDays === undefined || remindDays === null || remindDays === '' ? 1 : Math.max(0, Number(remindDays) || 0);
    var d = dueDate;
    for (var i = 0; i < n; i++) {
      d = FinDates.addDays(d, -1);
      while (!allSettleDay(d, markets, holidaySet)) d = FinDates.addDays(d, -1);
    }
    return d;
  }

  /**
   * 範本在 (fromExclusive, toInclusive] 區間內的所有「(預定日, 到期日)」，依頻率展開，
   * 並依範本的起始日／結束日裁切。用於排程「漏跑補跑」一次補齊多筆，以及查詢「即將到來」的到期日。
   */
  function occurrences(tpl, fromExclusive, toInclusive, markets, holidaySet) {
    var out = [];
    var lowerBound = tpl.startDate && tpl.startDate > fromExclusive ? FinDates.addDays(tpl.startDate, -1) : fromExclusive;
    function pushIfInRange(planned) {
      if (planned <= lowerBound) return;
      if (planned > toInclusive) return;
      if (tpl.endDate && planned > tpl.endDate) return;
      out.push({ planned: planned, due: adjustForHoliday(planned, tpl.holiday, markets, holidaySet) });
    }
    if (toInclusive < lowerBound) return out;
    var guard = 0;
    if (tpl.freq === '每月') {
      var ym = FinDates.ymOf(FinDates.addDays(lowerBound, 1));
      var endYm = FinDates.ymOf(toInclusive);
      while (ym <= endYm) {
        var y = +ym.slice(0, 4), m = +ym.slice(5, 7);
        monthlyRawDates(tpl.days, y, m).forEach(pushIfInRange);
        ym = FinDates.addMonths(ym, 1);
        if (++guard > 2400) throw new Error('定期範圍推算超出範圍');
      }
    } else if (tpl.freq === '每週') {
      var d = FinDates.addDays(lowerBound, 1);
      var weekdays = (tpl.days || []).map(Number);
      while (d <= toInclusive) {
        if (weekdays.indexOf(FinDates.weekday(d)) >= 0) pushIfInRange(d);
        d = FinDates.addDays(d, 1);
        if (++guard > 3660) throw new Error('定期範圍推算超出範圍');
      }
    } else if (tpl.freq === '每N天') {
      // 每 N 天：從起始日開始每隔 N 天一次（不管大小月），N 放在執行日欄位
      var n = intervalDays(tpl);
      if (!n || !tpl.startDate) return out;
      var k = 0;
      var first = tpl.startDate;
      // 跳到區間附近再開始逐一推（避免從很久以前的起始日一路加）
      var gap = daysBetween(first, lowerBound);
      if (gap > 0) k = Math.floor(gap / n);
      var p = FinDates.addDays(first, k * n);
      while (p <= toInclusive) {
        pushIfInRange(p);
        p = FinDates.addDays(p, n);
        if (++guard > 3660) throw new Error('定期範圍推算超出範圍');
      }
    } else if (tpl.freq === '每季' || tpl.freq === '每年' || tpl.freq === '每N個月') {
      // 每N個月：N 放在執行日欄位，日子跟著起始日的「幾號」（例如起始日 1/29、每 6 個月 → 1/29、7/29）
      var nMonths = tpl.freq === '每N個月' ? intervalMonths(tpl) : 0;
      if (tpl.freq === '每N個月' && (!nMonths || !tpl.startDate)) return out;
      var step = tpl.freq === '每季' ? 3 : tpl.freq === '每年' ? 12 : nMonths;
      var anchorYm = FinDates.ymOf(tpl.startDate || FinDates.addDays(lowerBound, 1));
      var startYm2 = FinDates.ymOf(FinDates.addDays(lowerBound, 1));
      var ym2 = anchorYm;
      while (ym2 < startYm2) ym2 = FinDates.addMonths(ym2, step);
      // 找不到明確頻率日時，用起始日的「幾號」當每次發生的日子
      var fallbackDay = tpl.startDate ? +tpl.startDate.slice(8, 10) : 1;
      var endYm2 = FinDates.ymOf(toInclusive);
      while (ym2 <= endYm2) {
        var y2 = +ym2.slice(0, 4), m2 = +ym2.slice(5, 7);
        monthlyRawDates(tpl.freq !== '每N個月' && tpl.days && tpl.days.length ? tpl.days : [fallbackDay], y2, m2).forEach(pushIfInRange);
        ym2 = FinDates.addMonths(ym2, step);
        if (++guard > 800) throw new Error('定期範圍推算超出範圍');
      }
    }
    out.sort(function (a, b) { return a.planned < b.planned ? -1 : a.planned > b.planned ? 1 : 0; });
    return out;
  }

  function daysBetween(a, b) {
    var pa = FinDates.parse(a), pb = FinDates.parse(b);
    if (!pa || !pb) return 0;
    return Math.round((Date.UTC(pb.y, pb.m - 1, pb.d) - Date.UTC(pa.y, pa.m - 1, pa.d)) / 86400000);
  }

  /** 「每N天」的 N（執行日欄位第一個數字），不合法回傳 0 */
  function intervalDays(tpl) {
    var d = Array.isArray(tpl.days) ? tpl.days[0] : String(tpl.days || '').split(',')[0];
    var n = Math.floor(Number(d));
    return isFinite(n) && n >= 1 && n <= 366 ? n : 0;
  }

  /** 「每N個月」的 N（執行日欄位第一個數字，1～24），不合法回傳 0 */
  function intervalMonths(tpl) {
    var d = Array.isArray(tpl.days) ? tpl.days[0] : String(tpl.days || '').split(',')[0];
    var n = Math.floor(Number(d));
    return isFinite(n) && n >= 1 && n <= 24 ? n : 0;
  }

  /** 日期加 N 個月，遇到小月取月底（1/31 + 1 個月 → 2/28） */
  function addMonthsToDate(date, n) {
    var p = FinDates.parse(date);
    if (!p) return date;
    var ym = FinDates.addMonths(FinDates.ymOf(date), n);
    var y = +ym.slice(0, 4), m = +ym.slice(5, 7);
    return FinDates.format(y, m, Math.min(p.d, FinDates.daysInMonth(y, m)));
  }

  /** 間隔的說明文字：「30 天」「2 個月」 */
  function intervalLabel(tpl) {
    if (tpl.freq === '每N個月') { var m = intervalMonths(tpl); return m ? m + ' 個月' : ''; }
    var d = intervalDays(tpl); return d ? d + ' 天' : '';
  }

  /** 範本的「下一次」：每N天加天數、每N個月加月數 */
  function stepFrom(tpl, date) {
    return tpl.freq === '每N個月' ? addMonthsToDate(date, intervalMonths(tpl)) : FinDates.addDays(date, intervalDays(tpl));
  }
  function hasInterval(tpl) { return tpl.freq === '每N個月' ? !!intervalMonths(tpl) : !!intervalDays(tpl); }

  /** 是否為「從實際日期起算」的範本（每N天或每N個月） */
  function isActualAnchored(tpl) { return (tpl.freq === '每N天' || tpl.freq === '每N個月') && tpl.anchor === '實際日期'; }

  /**
   * 「從實際日期起算」的下一次預定日：
   *  - 還沒產生過任何一筆 → 起始日
   *  - 最近一筆還在「待確認」→ null（等你確認、延後或略過，不會再多產生）
   *  - 最近一筆已確認（有效）→ 實際日期＋N 天；已略過 → 略過那天＋N 天
   * 作廢的不算。回傳 {planned} 或 {pending: 交易} 或 null（N 不合法）。
   */
  function actualAnchoredNext(tpl, txRows) {
    if (!hasInterval(tpl)) return null;
    var latest = null;
    (txRows || []).forEach(function (t) {
      if (t.recurringId !== tpl.id || t.status === '作廢') return;
      if (!latest || (t.plannedDate || '') > (latest.plannedDate || '') || ((t.plannedDate || '') === (latest.plannedDate || '') && String(t.createdAt || '') > String(latest.createdAt || ''))) latest = t;
    });
    if (!latest) return { planned: tpl.startDate };
    if (latest.status === '待確認') return { pending: latest };
    var base = latest.status === '有效' ? latest.date : (String(latest.updatedAt || '').slice(0, 10) || latest.plannedDate);
    if (!FinDates.isValid(base)) base = latest.plannedDate;
    var next = stepFrom(tpl, base);
    // 預定日只會往後走：避免「確認日期比預定日還早」時算出比上一次預定日更早、和舊的那筆撞在一起
    if (latest.plannedDate && next <= latest.plannedDate) next = FinDates.addDays(latest.plannedDate, 1);
    return { planned: next };
  }

  /** 從實際日期起算的範本，在 (fromExclusive, toInclusive] 內預估的日期（第一次之後每 N 天推估，給「即將到來」用） */
  function actualAnchoredProjection(tpl, txRows, fromExclusive, toInclusive, markets, holidaySet) {
    var nx = actualAnchoredNext(tpl, txRows);
    if (!nx || !nx.planned) return [];
    var out = [], p = nx.planned, guard = 0;
    if (p <= fromExclusive) p = FinDates.addDays(fromExclusive, 1); // 已經到期但還沒產生（排程還沒跑）：當作今天
    while (p <= toInclusive) {
      if (!(tpl.endDate && p > tpl.endDate)) out.push({ planned: p, due: adjustForHoliday(p, tpl.holiday, markets, holidaySet) });
      p = stepFrom(tpl, p);
      if (++guard > 400) break;
    }
    return out;
  }

  // ---------- 各月預估（電費這種夏天高、冬天低的帳單）----------
  // 範本「各月預估」欄位：「1月:2500、3月:670、5月:1800」＝哪個月付大約多少（存成有「月」字的文字，試算表不會誤判成時間）；確認入帳時自動把那個月改成實際金額（明年就是「去年同期」）

  /** 「1月:2500、3月:670」（也接受 1:2500,3:670）→ {1:2500, 3:670}；格式不對的部分略過 */
  function parseMonthEstimates(s) {
    var out = {};
    String(s === null || s === undefined ? '' : s).split(/[,，、;；]/).forEach(function (part) {
      var m = /^\s*(\d{1,2})\s*月?\s*[:：=]?\s*([\d.]+)\s*$/.exec(part);
      if (!m) return;
      var mon = Number(m[1]), amt = Number(m[2]);
      if (mon >= 1 && mon <= 12 && isFinite(amt) && amt > 0) out[mon] = amt;
    });
    return out;
  }
  function formatMonthEstimates(obj) {
    return Object.keys(obj || {}).map(Number).filter(function (m) { return m >= 1 && m <= 12 && obj[m] > 0; })
      .sort(function (a, b) { return a - b; }).map(function (m) { return m + '月:' + obj[m]; }).join('、');
  }
  /** 只有收入／支出／轉帳這種「一個金額」的範本才用各月預估 */
  function usesMonthEstimates(tpl) { return ['收入', '支出', '轉帳'].indexOf(tpl.type) >= 0 && Object.keys(parseMonthEstimates(tpl.monthEstimates)).length > 0; }
  /**
   * 這一次（預定日 planned）的預估金額：有填各月預估就用那個月的；那個月沒填就看前一個月、再看後一個月
   * （兩個月一期、繳費日前後飄幾天也找得到）；都沒有就用範本金額。回傳 {amount, basis:'各月'|'範本'}
   */
  function estimateFor(tpl, planned) {
    var base = tpl.type === '收入' ? tpl.dstQty : tpl.srcQty;
    if (!usesMonthEstimates(tpl) || !planned) return { amount: base, basis: '範本' };
    var m = parseMonthEstimates(tpl.monthEstimates), mon = Number(String(planned).slice(5, 7));
    var tries = [mon, mon === 1 ? 12 : mon - 1, mon === 12 ? 1 : mon + 1];
    for (var i = 0; i < tries.length; i++) if (m[tries[i]] > 0) return { amount: m[tries[i]], basis: '各月', month: tries[i] };
    return { amount: base, basis: '範本' };
  }
  /** 確認入帳後更新各月預估：實際付款日那個月改成實際金額（同一期如果之前記在前後一個月，就更新那個月，避免同一期變兩筆） */
  function learnMonthEstimate(tpl, date, amount) {
    if (!usesMonthEstimates(tpl) || !(Number(amount) > 0) || !FinDates.isValid(date)) return null;
    var m = parseMonthEstimates(tpl.monthEstimates), mon = Number(date.slice(5, 7));
    var key = mon;
    if (!(m[mon] > 0)) {
      var prev = mon === 1 ? 12 : mon - 1, next = mon === 12 ? 1 : mon + 1;
      if (m[prev] > 0) key = prev; else if (m[next] > 0) key = next;
    }
    m[key] = Number(amount);
    return formatMonthEstimates(m);
  }

  // ---------- 交割天數與交割日 ----------

  /** 範本的交割天數：範本本身有填就優先；否則券商定期定額固定 0（扣款當天）、手動下單取證券帳戶設定的買入交割天數 */
  function defaultSettleDays(tpl, brokerBuySettleDays) {
    if (tpl.settleDays !== null && tpl.settleDays !== undefined && tpl.settleDays !== '') return Number(tpl.settleDays);
    if (tpl.mode === '券商定期定額') return 0;
    return brokerBuySettleDays === null || brokerBuySettleDays === undefined ? 2 : Number(brokerBuySettleDays);
  }

  function computeSettleDate(tradeDate, settleDays, markets, holidaySet) {
    return FinDates.addSettleDays(tradeDate, settleDays, markets, holidaySet);
  }

  /** 現有交割日是否等於「依舊成交日自動算出」的結果——是就代表當初是自動帶出的 */
  function wasSettleDateAuto(currentSettleDate, oldTradeDate, settleDays, markets, holidaySet) {
    if (!currentSettleDate) return true;
    return currentSettleDate === computeSettleDate(oldTradeDate, settleDays, markets, holidaySet);
  }

  /** 修改成交日時的交割日：自動帶出的就跟著重算，手動改過的維持不動（不需要額外欄位，見 db-design 7.5） */
  function recalcSettleDateOnTradeChange(opts) {
    var wasAuto = wasSettleDateAuto(opts.currentSettleDate, opts.oldTradeDate, opts.settleDays, opts.markets, opts.holidaySet);
    return wasAuto ? computeSettleDate(opts.newTradeDate, opts.settleDays, opts.markets, opts.holidaySet) : opts.currentSettleDate;
  }

  // ---------- 去重 ----------

  function dedupKey(recurringId, plannedDate) { return recurringId + '|' + plannedDate; }

  // ---------- 定期不定額的建議金額（選配功能，db-design 7.5「待你決定要不要做」）----------
  //
  // 設計決策（詳見 claude/進度與決策.md 第 4 批）：只用在「手動下單」模式的買入範本。
  // 基準價＝該持倉的平均成本（有部位時）或近 20 個交易日均價（沒有部位時，例如第一次買）；
  // 現價偏離基準 ±5% 時，用「預計金額」的 20% 當一級加碼／減碼（現價低就加碼、現價高就減碼），
  // 偏離在 ±5% 以內則維持原本的預計金額。這只是畫面上的提示，使用者確認時仍可自行輸入任何金額。
  var SUGGEST_THRESHOLD_PCT = 0.05;
  var SUGGEST_STEP_RATIO = 0.2;

  function suggestedAmount(baseAmount, referencePrice, currentPrice) {
    var base = Number(baseAmount) || 0;
    if (!(referencePrice > 0) || !(currentPrice > 0) || !(base > 0)) {
      return { amount: base, adjustment: 0, deviationPct: null, reason: '' };
    }
    var dev = (currentPrice - referencePrice) / referencePrice;
    var step = base * SUGGEST_STEP_RATIO;
    if (dev <= -SUGGEST_THRESHOLD_PCT) {
      return { amount: base + step, adjustment: step, deviationPct: dev, reason: '現價比基準低 ' + Math.round(Math.abs(dev) * 100) + '%，建議加碼' };
    }
    if (dev >= SUGGEST_THRESHOLD_PCT) {
      var amt = Math.max(base - step, 0);
      return { amount: amt, adjustment: amt - base, deviationPct: dev, reason: '現價比基準高 ' + Math.round(dev * 100) + '%，建議減碼' };
    }
    return { amount: base, adjustment: 0, deviationPct: dev, reason: '現價接近基準，維持預計金額' };
  }

  var api = {
    HOLIDAY_POLICIES: HOLIDAY_POLICIES,
    monthlyRawDates: monthlyRawDates, adjustForHoliday: adjustForHoliday, fundingReminderDate: fundingReminderDate,
    occurrences: occurrences, defaultSettleDays: defaultSettleDays, computeSettleDate: computeSettleDate,
    wasSettleDateAuto: wasSettleDateAuto, recalcSettleDateOnTradeChange: recalcSettleDateOnTradeChange,
    dedupKey: dedupKey, suggestedAmount: suggestedAmount,
    parseMonthEstimates: parseMonthEstimates, formatMonthEstimates: formatMonthEstimates, usesMonthEstimates: usesMonthEstimates, estimateFor: estimateFor, learnMonthEstimate: learnMonthEstimate,
    intervalDays: intervalDays, intervalMonths: intervalMonths, intervalLabel: intervalLabel, addMonthsToDate: addMonthsToDate, isActualAnchored: isActualAnchored, actualAnchoredNext: actualAnchoredNext, actualAnchoredProjection: actualAnchoredProjection,
    SUGGEST_THRESHOLD_PCT: SUGGEST_THRESHOLD_PCT, SUGGEST_STEP_RATIO: SUGGEST_STEP_RATIO,
  };
  return api;
})();

// ==================== core/ids.js ====================
/** ID 產生：前綴 + 補零流水號（T000001、A001）。以「目前最大號 + 1」計算，手動改過 Sheet 也不會撞號。 */
var FinIds = (function () {
  function parseSeq(id, prefix) {
    var s = String(id === null || id === undefined ? '' : id);
    if (s.indexOf(prefix) !== 0) return 0;
    var rest = s.slice(prefix.length);
    return /^\d+$/.test(rest) ? parseInt(rest, 10) : 0;
  }
  function pad(n, width) { var s = String(n); while (s.length < width) s = '0' + s; return s; }

  /** 回傳 count 個新 ID */
  function next(existingIds, prefix, width, count) {
    var max = 0;
    for (var i = 0; i < existingIds.length; i++) {
      var n = parseSeq(existingIds[i], prefix);
      if (n > max) max = n;
    }
    var out = [];
    for (var k = 1; k <= (count || 1); k++) out.push(prefix + pad(max + k, width));
    return out;
  }
  return { next: next, parseSeq: parseSeq };
})();

// ==================== core/us-holidays.js ====================
/**
 * 美股（NYSE／NASDAQ）休市日：依規則產生（設計文件 §5 休市日：美國「由程式依規則產生」）。
 * 包含：元旦、馬丁路德金日（1月第3個週一）、總統日（2月第3個週一）、耶穌受難日（復活節前的週五）、
 *       陣亡將士紀念日（5月最後一個週一）、六月節（6/19）、獨立紀念日（7/4）、勞動節（9月第1個週一）、
 *       感恩節（11月第4個週四）、聖誕節（12/25）。
 * 遇週六補放週五、遇週日補放週一（美股市場假日的一般補假規則）。
 */
var FinUsHolidays = (function () {
  function pad(n) { return n < 10 ? '0' + n : String(n); }
  function fmt(y, m, d) { return y + '-' + pad(m) + '-' + pad(d); }
  function dow(y, m, d) { return new Date(Date.UTC(y, m - 1, d)).getUTCDay(); } // 0=日 1=一 ... 6=六

  /** 某月第 n 個星期 wd（0=日...6=六） */
  function nthWeekday(y, m, wd, n) {
    var d = 1, count = 0;
    while (true) {
      if (dow(y, m, d) === wd) { count++; if (count === n) return d; }
      d++;
    }
  }
  /** 某月最後一個星期 wd */
  function lastWeekday(y, m, wd) {
    var days = new Date(Date.UTC(y, m, 0)).getUTCDate();
    for (var d = days; d >= 1; d--) if (dow(y, m, d) === wd) return d;
  }

  /** Anonymous Gregorian algorithm：計算某年復活節（公曆）的月/日 */
  function easter(y) {
    var a = y % 19, b = Math.floor(y / 100), c = y % 100;
    var d = Math.floor(b / 4), e = b % 4, f = Math.floor((b + 8) / 25);
    var g = Math.floor((b - f + 1) / 3), h = (19 * a + b - d - g + 15) % 30;
    var i = Math.floor(c / 4), k = c % 4, l = (32 + 2 * e + 2 * i - h - k) % 7;
    var m = Math.floor((a + 11 * h + 22 * l) / 451);
    var month = Math.floor((h + l - 7 * m + 114) / 31);
    var day = ((h + l - 7 * m + 114) % 31) + 1;
    return { m: month, d: day };
  }

  /** 遇週六補放週五、遇週日補放週一（不改變原始日期名稱，只有補假才另外標一列） */
  function observed(y, m, d) {
    var wd = dow(y, m, d);
    if (wd === 6) return { y: y, m: m, d: d - 1 };
    if (wd === 0) return { y: y, m: m, d: d + 1 };
    return { y: y, m: m, d: d };
  }

  /** 回傳某年美股休市日清單 [{date, name}]（yyyy-MM-dd） */
  function generate(year) {
    var out = [];
    function add(name, y, m, d) {
      var o = observed(y, m, d);
      out.push({ date: fmt(o.y, o.m, o.d), name: name + (o.d !== d || o.m !== m ? '（補假）' : '') });
    }
    add('元旦', year, 1, 1);
    add('馬丁路德金日', year, 1, nthWeekday(year, 1, 1, 3));
    add('總統日', year, 2, nthWeekday(year, 2, 1, 3));
    var e = easter(year);
    var goodFriday = new Date(Date.UTC(year, e.m - 1, e.d - 2));
    out.push({ date: fmt(goodFriday.getUTCFullYear(), goodFriday.getUTCMonth() + 1, goodFriday.getUTCDate()), name: '耶穌受難日' });
    add('陣亡將士紀念日', year, 5, lastWeekday(year, 5, 1));
    add('六月節', year, 6, 19);
    add('獨立紀念日', year, 7, 4);
    add('勞動節', year, 9, nthWeekday(year, 9, 1, 1));
    var thanksgiving = nthWeekday(year, 11, 4, 4);
    out.push({ date: fmt(year, 11, thanksgiving), name: '感恩節' });
    add('聖誕節', year, 12, 25);
    out.sort(function (a, b) { return a.date < b.date ? -1 : 1; });
    return out;
  }

  return { generate: generate, easter: easter };
})();

// ==================== core/valuation.js ====================
/**
 * 估值：把（帳戶、標的、數量）換成基準幣別（預設 TWD）。
 * 標的價格以「計價幣別」表示（USD 的計價幣別是 TWD；VOO 的計價幣別是 USD），沿著計價幣別一路換算到基準幣別。
 */
var FinValuation = (function () {

  /** 1 單位標的 = 多少基準幣別；查不到價格回傳 null */
  function unitPrice(symbol, instruments, prices, base, depth) {
    if (symbol === base) return 1;
    depth = depth || 0;
    if (depth > 4) return null;
    var inst = instruments[symbol];
    if (!inst) return null;
    var p = Number(prices[symbol]);
    if (!(p > 0)) return null;
    var quote = inst.quote || base;
    if (quote === symbol) return null;
    var q = unitPrice(quote, instruments, prices, base, depth + 1);
    return q === null ? null : p * q;
  }

  /**
   * balanceList: [{accountId, symbol, qty}]
   * ctx: {instruments, prices, accounts(map), base}
   */
  function netWorth(balanceList, ctx) {
    var base = ctx.base || 'TWD';
    var baseDec = ctx.instruments[base] ? ctx.instruments[base].decimals : 0;
    var byAccount = {}, byType = {}, missing = [], rows = [];
    var assets = 0, liabilities = 0;
    for (var i = 0; i < balanceList.length; i++) {
      var b = balanceList[i];
      if (!b.qty) continue;
      var up = unitPrice(b.symbol, ctx.instruments, ctx.prices, base, 0);
      var value = up === null ? null : b.qty * up;
      if (value === null && missing.indexOf(b.symbol) < 0) missing.push(b.symbol);
      rows.push({ accountId: b.accountId, symbol: b.symbol, qty: b.qty, value: value });
      if (value === null) continue;
      byAccount[b.accountId] = (byAccount[b.accountId] || 0) + value;
    }
    var total = 0;
    Object.keys(byAccount).forEach(function (id) {
      var acc = ctx.accounts[id];
      var type = acc ? acc.type : '未知';
      var v = byAccount[id];
      byType[type] = (byType[type] || 0) + v;
      total += v;
      // 帳戶餘額為正算資產、為負算負債（信用卡欠款、貸款、應付、透支的存款都是負值）
      if (v < 0) liabilities += -v; else assets += v;
    });
    function r(x) { return FinMoney.round(x, baseDec); }
    Object.keys(byAccount).forEach(function (k) { byAccount[k] = r(byAccount[k]); });
    Object.keys(byType).forEach(function (k) { byType[k] = r(byType[k]); });
    return { base: base, total: r(total), assets: r(assets), liabilities: r(liabilities), byAccount: byAccount, byType: byType, missing: missing, rows: rows };
  }

  return { unitPrice: unitPrice, netWorth: netWorth };
})();

// ==================== core/ledger.js ====================
/**
 * 兩端分錄式帳本：每筆交易有「來源」與「目的」兩端（帳戶、標的、數量），任一端可為空。
 * 餘額 = Σ目的 − Σ來源，全部用整數最小單位計算。只有狀態為「有效」的交易計入。
 * 每一端算入的日期：現金（法幣）用交割日（沒填就用日期），其他標的（股票等）用日期（成交日）。
 */
var FinLedger = (function () {

  function legDate(tx, inst) {
    return inst && inst.type === '法幣' ? (tx.settleDate || tx.date) : tx.date;
  }

  /** 回傳 {units: {'帳戶|標的': 整數單位}, issues: [...]}；asOf 含當天，省略代表全部 */
  function computeBalances(txs, instruments, opts) {
    opts = opts || {};
    var asOf = opts.asOf || null;
    var units = {}, issues = [];
    function apply(tx, acct, sym, qty, sign) {
      if (!acct || !sym || qty === null || qty === undefined || qty === '') return;
      var inst = instruments[sym];
      if (!inst) { issues.push({ txId: tx.id, message: '找不到標的：' + sym }); return; }
      if (asOf && legDate(tx, inst) > asOf) return;
      var key = acct + '|' + sym;
      try {
        units[key] = (units[key] || 0) + sign * FinMoney.toUnits(qty, inst.decimals);
      } catch (e) {
        issues.push({ txId: tx.id, message: '數量無法計算：' + e.message });
      }
    }
    for (var i = 0; i < txs.length; i++) {
      var tx = txs[i];
      if (tx.status !== '有效') continue;
      apply(tx, tx.srcAccount, tx.srcSymbol, tx.srcQty, -1);
      apply(tx, tx.dstAccount, tx.dstSymbol, tx.dstQty, +1);
    }
    return { units: units, issues: issues };
  }

  /** 整數單位 → [{accountId, symbol, qty(自然單位), units}]，排除 0 */
  function balanceList(units, instruments) {
    var out = [];
    Object.keys(units).forEach(function (key) {
      if (!units[key]) return;
      var p = key.split('|');
      var inst = instruments[p[1]];
      out.push({ accountId: p[0], symbol: p[1], units: units[key], qty: FinMoney.fromUnits(units[key], inst ? inst.decimals : 0) });
    });
    out.sort(function (a, b) { return a.accountId < b.accountId ? -1 : a.accountId > b.accountId ? 1 : a.symbol < b.symbol ? -1 : 1; });
    return out;
  }

  /** 對帳用：輸入實際餘額，算出要補的差額。回傳 {side:'dst'|'src'|null, qty} */
  function adjustmentFor(currentUnits, targetAmount, decimals) {
    var target = FinMoney.toUnits(targetAmount, decimals);
    var diff = target - (currentUnits || 0);
    if (diff === 0) return { side: null, qty: 0 };
    return { side: diff > 0 ? 'dst' : 'src', qty: FinMoney.fromUnits(Math.abs(diff), decimals) };
  }

  /** 搜尋的關鍵字是不是金額：1280、1,280、NT$1,280、-1280 元 → 1280；代號（0050）這種 0 開頭的不當金額；不是就回 null */
  function searchAmount(q) {
    var m = /^[-+]?\s*(?:nt\$|us\$|\$)?\s*([\d,]+(?:\.\d+)?)\s*元?$/.exec(q);
    if (!m || /^0\d/.test(m[1])) return null;
    var n = Number(m[1].replace(/,/g, ''));
    return n > 0 ? n : null;
  }
  function near(a, b) { return a !== null && a !== undefined && a !== '' && Math.abs(Number(a) - b) < 1e-6; }

  /** 交易清單篩選 + 排序（日期新到舊，同日依 ID 新到舊） */
  function filterTransactions(txs, f, lookups) {
    f = f || {}; lookups = lookups || {};
    var accounts = lookups.accounts || {}, categories = lookups.categories || {};
    var instruments = lookups.instruments || {};
    var q = f.q ? String(f.q).normalize('NFKC').trim().toLowerCase() : ''; // 全形數字、英文也找得到
    var amount = q ? searchAmount(q) : null, groupSum = {};
    // 拆帳、混合付款、貸款還款：清單或存摺上看到的是整組的總額，搜總額要找得到
    if (amount !== null) txs.forEach(function (t) {
      if (!t.groupId || !t.srcSymbol || (t.type !== '支出' && t.type !== '轉帳')) return;
      var k = [t.groupId, t.status, t.date, t.srcSymbol].join('|');
      groupSum[k] = (groupSum[k] || 0) + (Number(t.srcQty) || 0);
    });
    function isCash(sym) { return !instruments[sym] || instruments[sym].type === '法幣'; }
    function hasAmount(t) {
      return (isCash(t.srcSymbol) && near(t.srcQty, amount)) || (isCash(t.dstSymbol) && near(t.dstQty, amount)) || near(t.amount, amount) || near(t.fxQty, amount)
        || (!!t.groupId && (t.type === '支出' || t.type === '轉帳') && near(groupSum[[t.groupId, t.status, t.date, t.srcSymbol].join('|')], amount));
    }
    /** 投資標的的代號與名稱（現金的幣別不算，不然搜 TWD 會全部都是） */
    function symText(sym) { return sym && instruments[sym] && instruments[sym].type !== '法幣' ? sym + ' ' + (instruments[sym].name || '') : ''; }
    var out = txs.filter(function (t) {
      if (f.status ? t.status !== f.status : false) return false;
      if (!f.status && !f.includeVoid && t.status !== '有效' && t.status !== '待確認') return false;
      if (f.from && t.date < f.from) return false;
      if (f.to && t.date > f.to) return false;
      if (f.type === '投資') { if (['買入', '賣出', '股息', '股數調整'].indexOf(t.type) < 0) return false; } // 「投資」＝買入／賣出／股息／股數調整
      else if (f.type && t.type !== f.type) return false;
      if (f.tag && (',' + (t.tags || '') + ',').indexOf(',' + f.tag + ',') < 0) return false;
      if (f.merchant && t.merchant !== f.merchant) return false;
      if (f.groupId && t.groupId !== f.groupId) return false;
      if (f.accountId && t.srcAccount !== f.accountId && t.dstAccount !== f.accountId) return false;
      if (f.categoryId) {
        var cat = categories[t.categoryId];
        if (t.categoryId !== f.categoryId && !(cat && cat.parentId === f.categoryId)) return false;
      }
      if (q) {
        var hay = [t.note, t.merchant, /* 不比對交易編號：搜 00878 不該找到 T000878 */ t.tags, (categories[t.categoryId] || {}).name,
          (accounts[t.srcAccount] || {}).name, (accounts[t.dstAccount] || {}).name,
          symText(t.srcSymbol), symText(t.dstSymbol), t.relatedSymbol !== t.srcSymbol && t.relatedSymbol !== t.dstSymbol ? symText(t.relatedSymbol) : ''].join(' ').normalize('NFKC').toLowerCase();
        if (hay.indexOf(q) < 0 && !(amount !== null && hasAmount(t))) return false;
      }
      return true;
    });
    out.sort(function (a, b) {
      if (a.date !== b.date) return a.date < b.date ? 1 : -1;
      return a.id < b.id ? 1 : a.id > b.id ? -1 : 0;
    });
    return out;
  }

  /** 待交割款（設計文件 7.4）：成交日 <= asOf < 現金腿的交割日，這段期間的現金還沒真的進出，回傳 [{accountId,symbol,qty}]（買入為負待付、賣出為正待收） */
  function pendingSettlement(txs, instruments, asOf) {
    var out = {};
    function apply(tx, acct, sym, qty, sign) {
      if (!acct || !sym || qty === null || qty === undefined || qty === '') return;
      var inst = instruments[sym];
      if (!inst || inst.type !== '法幣') return;
      var ld = legDate(tx, inst);
      if (tx.date <= asOf && ld > asOf) {
        var key = acct + '|' + sym;
        out[key] = (out[key] || 0) + sign * qty;
      }
    }
    for (var i = 0; i < txs.length; i++) {
      var tx = txs[i];
      if (tx.status !== '有效') continue;
      apply(tx, tx.srcAccount, tx.srcSymbol, tx.srcQty, -1);
      apply(tx, tx.dstAccount, tx.dstSymbol, tx.dstQty, +1);
    }
    var list = [];
    Object.keys(out).forEach(function (k) {
      if (!out[k]) return;
      var p = k.split('|');
      list.push({ accountId: p[0], symbol: p[1], qty: out[k] });
    });
    list.sort(function (a, b) { return a.accountId < b.accountId ? -1 : a.accountId > b.accountId ? 1 : (a.symbol < b.symbol ? -1 : 1); });
    return list;
  }

  return { computeBalances: computeBalances, balanceList: balanceList, adjustmentFor: adjustmentFor, filterTransactions: filterTransactions, legDate: legDate, pendingSettlement: pendingSettlement };
})();

// ==================== core/holdings.js ====================
/**
 * 投資持倉／成本／損益（設計文件 db-design.md §7、§7.3）。平均成本法。
 * 每個持倉（帳戶 × 標的）同時記錄：qty（股數）、costNative（計價幣別成本，例如 VOO 記 USD）、costBase（基準幣別／台幣成本，取自實際進出的台幣）。
 * 買入：qty += 目的數量；costNative += 成交金額+手續費+稅款；costBase += 來源那筆現金換算成基準幣別的金額（來源本來就是 TWD 時直接用，否則用成交當日的歷史價格估算，並標記 estimated）。
 * 賣出：依「賣出股數 / 持有股數」比例扣除兩種成本；已實現損益 = 淨收入(成交金額-手續費-稅款/入帳金額) − 被扣除的成本。
 * 股息：目的標的若與持倉標的相同（配股）→ 只加股數、成本不變；否則是現金股息，只記录收入，不影響持倉成本。
 * 股數調整：只改股數（拆股／併股／標的更名），總成本不變；調整後股數變成 0 的部位不再列入持倉（剩下的成本不計入）。
 */
var FinHoldings = (function () {

  var HOLDING_TYPES = ['買入', '賣出', '股息', '股數調整'];

  function key(acct, sym) { return acct + '|' + sym; }

  /**
   * txs: 交易陣列（含所有類型，函式內部會篩選）
   * instruments: {symbol: {type, quote, decimals, ...}}
   * ctx: { base, asOf(選填，含當天), priceHistory(選填) {'yyyy-MM-dd|symbol': 該日收盤價（該標的計價幣別對基準幣別，僅用於非基準幣別現金直接購買外幣標的時估算台幣成本）}
   * }
   * 回傳 { positions: [{accountId,symbol,qty,costNative,costBase,estimated}], realized: [...], dividends: [...], issues: [...] }
   */
  function computeHoldings(txs, instruments, ctx) {
    ctx = ctx || {};
    var base = ctx.base || 'TWD';
    var asOf = ctx.asOf || null;
    var priceHistory = ctx.priceHistory || {};
    var pos = {}, realized = [], dividends = [], issues = [];

    function get(acct, sym) {
      var k = key(acct, sym);
      if (!pos[k]) pos[k] = { accountId: acct, symbol: sym, qty: 0, costNative: 0, costBase: 0, estimated: false };
      return pos[k];
    }

    /** 某個非基準幣別的現金標的，在某天值多少基準幣別；優先用當時的歷史收盤價，找不到就退回目前價格（並標記為估算） */
    function baseValueOfCash(sym, qty, date) {
      if (sym === base) return { value: qty, estimated: false };
      var hp = priceHistory[date + '|' + sym];
      if (hp && hp > 0) return { value: qty * hp, estimated: false };
      var up = FinValuation.unitPrice(sym, instruments, ctx.prices || {}, base, 0);
      if (up !== null) return { value: qty * up, estimated: true };
      return { value: null, estimated: true };
    }

    var relevant = txs.filter(function (t) {
      if (t.status !== '有效') return false;
      if (HOLDING_TYPES.indexOf(t.type) < 0) return false;
      if (asOf && t.date > asOf) return false;
      return true;
    }).slice().sort(function (a, b) {
      if (a.date !== b.date) return a.date < b.date ? -1 : 1;
      return a.id < b.id ? -1 : (a.id > b.id ? 1 : 0);
    });

    relevant.forEach(function (t) {
      if (t.type === '買入') {
        var p = get(t.dstAccount, t.dstSymbol);
        p.qty += t.dstQty;
        p.costNative += (t.amount || 0) + (t.fee || 0) + (t.tax || 0);
        var bv = baseValueOfCash(t.srcSymbol, t.srcQty, t.date);
        if (bv.value === null) { issues.push({ txId: t.id, message: '找不到 ' + t.date + ' ' + t.srcSymbol + ' 的歷史價格，無法估算台幣成本' }); }
        else { p.costBase += bv.value; if (bv.estimated) p.estimated = true; }
      } else if (t.type === '賣出') {
        var p2 = get(t.srcAccount, t.srcSymbol);
        if (t.srcQty > p2.qty + 1e-9) { issues.push({ txId: t.id, message: '賣出數量超過持有量（' + t.srcSymbol + '）' }); }
        var frac = p2.qty > 0 ? Math.min(t.srcQty / p2.qty, 1) : 0;
        var rmNative = p2.costNative * frac, rmBase = p2.costBase * frac;
        var netNative = (t.amount || 0) - (t.fee || 0) - (t.tax || 0);
        var bv2 = baseValueOfCash(t.dstSymbol, t.dstQty, t.date);
        var realizedBase = bv2.value === null ? null : (bv2.value - rmBase);
        if (bv2.value === null) issues.push({ txId: t.id, message: '找不到 ' + t.date + ' ' + t.dstSymbol + ' 的歷史價格，無法估算已實現台幣損益' });
        realized.push({
          txId: t.id, date: t.date, accountId: t.srcAccount, symbol: t.srcSymbol, qty: t.srcQty,
          quote: (instruments[t.srcSymbol] || {}).quote || base,
          realizedNative: netNative - rmNative, realizedBase: realizedBase,
          removedNative: rmNative, removedBase: rmBase, estimated: bv2.estimated || p2.estimated,
        });
        p2.qty -= t.srcQty; p2.costNative -= rmNative; p2.costBase -= rmBase;
        if (Math.abs(p2.qty) < 1e-9) p2.qty = 0;
      } else if (t.type === '股息') {
        var isShareDividend = t.dstSymbol && instruments[t.dstSymbol] && instruments[t.dstSymbol].type !== '法幣';
        if (isShareDividend) {
          var p3 = get(t.dstAccount, t.dstSymbol);
          p3.qty += t.dstQty; // 配股：成本不變
        } else {
          dividends.push({
            txId: t.id, date: t.date, accountId: t.dstAccount, symbol: t.dstSymbol, relatedSymbol: t.relatedSymbol,
            gross: t.amount || 0, tax: t.tax || 0, fee: t.fee || 0, net: t.dstQty,
          });
        }
      } else if (t.type === '股數調整') {
        if (t.dstAccount && t.dstSymbol && t.dstQty !== null) {
          get(t.dstAccount, t.dstSymbol).qty += t.dstQty;
        } else if (t.srcAccount && t.srcSymbol && t.srcQty !== null) {
          var p4 = get(t.srcAccount, t.srcSymbol);
          p4.qty -= t.srcQty;
          if (Math.abs(p4.qty) < 1e-9) p4.qty = 0;
          if (p4.qty < 0) issues.push({ txId: t.id, message: '股數調整後變成負數（' + t.srcSymbol + '）' });
        }
      }
    });

    // 股數已經是 0 的不算持倉（例如用「股數調整」把已賣出的舊部位扣掉、沒有記賣出金額時，會留下 0 股但還有成本的部位），不顯示在持倉清單
    var positions = Object.keys(pos).map(function (k) { return pos[k]; }).filter(function (p) { return Math.abs(p.qty) > 1e-9; });
    positions.sort(function (a, b) { return a.accountId < b.accountId ? -1 : a.accountId > b.accountId ? 1 : (a.symbol < b.symbol ? -1 : 1); });
    return { positions: positions, realized: realized, dividends: dividends, issues: issues };
  }

  /**
   * 未實現損益。priceNative：標的現價（計價幣別）；fxNow：計價幣別 → 基準幣別 的匯率（1 單位計價幣別 = 多少基準幣別）。
   * 回傳 { mvNative, mvBase, totalBase, pricePl, fxPl, fxAvg }；fxPl 恆為 0（同幣別，例如台股對台幣）。
   */
  function unrealized(position, priceNative, fxNow) {
    var mvNative = position.qty * priceNative;
    var mvBase = mvNative * fxNow;
    var totalBase = mvBase - position.costBase;
    var fxAvg = position.costNative ? (position.costBase / position.costNative) : fxNow;
    var pricePl = (mvNative - position.costNative) * fxNow;
    var fxPl = position.costNative * (fxNow - fxAvg);
    return { mvNative: mvNative, mvBase: mvBase, totalBase: totalBase, pricePl: pricePl, fxPl: fxPl, fxAvg: fxAvg };
  }

  /** 一次算好所有持倉的現價市值與損益，需要 instruments/prices 來查現價與匯率 */
  function valuePositions(positions, instruments, prices, base) {
    return positions.map(function (p) {
      var inst = instruments[p.symbol];
      var quote = inst ? (inst.quote || base) : base;
      var priceNative = Number(prices[p.symbol]);
      var fxNow = quote === base ? 1 : FinValuation.unitPrice(quote, instruments, prices, base, 0);
      if (!(priceNative > 0) || fxNow === null) {
        return { accountId: p.accountId, symbol: p.symbol, qty: p.qty, costNative: p.costNative, costBase: p.costBase, estimated: p.estimated, missing: true };
      }
      var u = unrealized(p, priceNative, fxNow);
      return {
        accountId: p.accountId, symbol: p.symbol, qty: p.qty, costNative: p.costNative, costBase: p.costBase, estimated: p.estimated,
        quote: quote, priceNative: priceNative, fxNow: fxNow, mvNative: u.mvNative, mvBase: u.mvBase,
        totalBase: u.totalBase, pricePl: u.pricePl, fxPl: u.fxPl, fxAvg: u.fxAvg, missing: false,
      };
    });
  }

  /**
   * 預估「現在全部賣掉」要付的手續費＋證交稅（基準幣別），跟券商 app 的「損益」一樣先扣掉。
   * 只算台股（計價幣別＝基準幣別、類型為台股或 ETF）；複委託／美股券商 app 的損益不扣費用，這裡也回傳 0。
   * 手續費率：證券帳戶設定有填就用「費率 × 折扣」，沒填（0）用法定上限 0.1425%（券商 app 預估損益也是用這個）。
   * 證交稅：股票 0.3%、ETF 0.1%（證券帳戶設定有填就用設定值）。各自無條件捨去到整數元；手續費最低 20 元。
   */
  function estimateSellCost(valued, inst, broker, base) {
    if (!valued || valued.missing || !inst) return { fee: 0, tax: 0, total: 0, feeRate: 0, taxRate: 0 };
    var quote = inst.quote || base;
    if (quote !== base || (inst.type !== '台股' && inst.type !== 'ETF')) return { fee: 0, tax: 0, total: 0, feeRate: 0, taxRate: 0 };
    if (broker && broker.market === '複委託') return { fee: 0, tax: 0, total: 0, feeRate: 0, taxRate: 0 };
    var b = broker || {};
    var feeRate = Number(b.feeRate) > 0 ? Number(b.feeRate) * (Number(b.feeDiscount) > 0 ? Number(b.feeDiscount) : 1) : 0.001425;
    var taxRaw = inst.type === 'ETF' ? b.taxRateEtf : b.taxRateStock;
    var taxRate = taxRaw === undefined || taxRaw === null || taxRaw === '' || !isFinite(Number(taxRaw)) ? (inst.type === 'ETF' ? 0.001 : 0.003) : Number(taxRaw);
    var mv = Math.max(0, valued.mvBase || 0);
    // 手續費有最低收費（券商 app 預估也用 20 元；證券帳戶設定的「最低手續費」有填就用設定值）
    var minFee = Number(b.minFee) > 0 ? Number(b.minFee) : 20;
    var fee = mv > 0 ? Math.max(Math.floor(mv * feeRate + 1e-9), minFee) : 0, tax = Math.floor(mv * taxRate + 1e-9);
    return { fee: fee, tax: tax, total: fee + tax, feeRate: feeRate, taxRate: taxRate };
  }

  return { computeHoldings: computeHoldings, unrealized: unrealized, valuePositions: valuePositions, estimateSellCost: estimateSellCost, HOLDING_TYPES: HOLDING_TYPES };
})();

// ==================== core/loan.js ====================
/**
 * 貸款攤還計算（設計文件 db-design.md §7、批次 3）。
 * 三種還款方式：本息平均攤還（等額本息）、本金平均攤還（等額本金）、只繳息（到期還本，中間只繳利息）。
 * 一律以整數最小單位計算利息與本金（避免浮點誤差），最後一期吸收所有捨入尾差，
 * 因此 schedule 最後一期的餘額保證剛好是 0，各期本金加總剛好等於貸款金額。
 */
var FinLoan = (function () {

  var METHODS = ['本息平均攤還', '本金平均攤還', '只繳息'];
  /** 計息方式：按月＝餘額 × 年利率 ÷ 12（每期一樣）；按日＝餘額 × 年利率 × 這期實際天數 ÷ 365（多數銀行信貸，大月利息較多） */
  var INTEREST_BASIS = ['按月', '按日'];

  /** 第 period 期（1 起算）的還款日：起貸日所在月份 + period 個月，日數取「每月還款日」，當月不夠天數時取月底 */
  function paymentDateForPeriod(settings, period) {
    var startYm = FinDates.ymOf(settings.startDate);
    var ym = FinDates.addMonths(startYm, period);
    var y = +ym.slice(0, 4), m = +ym.slice(5, 7);
    var day = Math.min(Number(settings.payDay) || 1, FinDates.daysInMonth(y, m));
    return FinDates.format(y, m, day);
  }

  /**
   * settings: { principal, rate(年利率，百分比數字，例如 2.5 代表 2.5%), terms(期數), startDate, payDay, method, payment(選填), openTerm／openBalance(選填) }
   * openTerm／openBalance：貸款中途才開始記帳時，「開帳前已繳幾期」與「當時剩下的本金」。有填就只列出之後的各期，
   *   期別跟銀行一樣從 openTerm＋1 起算（例如第 37 期），本金從 openBalance 開始攤還；principal／terms／startDate 仍是原始貸款資料。
   * interestBasis：'按月'（預設）或 '按日'（上一期還款日到這一期還款日的實際天數 ÷ 365）。
   * payment：銀行固定的每期還款金額（本息平均攤還才用）。有填就照這個金額攤還（利息照餘額算、其餘還本金），
   *   最後一期把剩下的本金一次還清；沒填才用公式從利率算出每期金額。
   * decimals: 該貸款幣別的小數位數（預設 0，例如 TWD）
   * 回傳 [{period, date, payment, principal, interest, balance}]（皆為自然單位數字）
   */
  function schedule(settings, decimals) {
    decimals = decimals === undefined || decimals === null ? 0 : decimals;
    var totalTerms = Math.max(1, Math.floor(Number(settings.terms) || 0));
    var openTerm = Math.floor(Number(settings.openTerm) || 0), openBalance = Number(settings.openBalance) || 0;
    var offset = openTerm > 0 && openTerm < totalTerms && openBalance > 0 ? openTerm : 0; // 開帳前已繳的期數（不列出）
    var n = totalTerms - offset; // 要列出（攤還）的期數
    var method = settings.method;
    var rate = Number(settings.rate) || 0;
    var monthlyRate = rate / 100 / 12;
    var startPrincipal = offset ? openBalance : Number(settings.principal);
    var balanceUnits = FinMoney.toUnits(startPrincipal, decimals);

    var levelPaymentUnits = 0; // 本息平均攤還：每期固定還款金額（最後一期仍可能因捨入微調）
    var levelPrincipalUnits = 0; // 本金平均攤還：每期固定本金（最後一期吸收尾差）
    if (method === '本息平均攤還') {
      var paymentNatural;
      if (Number(settings.payment) > 0) paymentNatural = Number(settings.payment);
      else if (monthlyRate === 0) paymentNatural = startPrincipal / n;
      else paymentNatural = (startPrincipal * monthlyRate) / (1 - Math.pow(1 + monthlyRate, -n));
      levelPaymentUnits = FinMoney.toUnits(paymentNatural, decimals);
    } else if (method === '本金平均攤還') {
      levelPrincipalUnits = Math.floor(balanceUnits / n);
    }

    var byDay = settings.interestBasis === '按日';
    var prevDate = offset ? paymentDateForPeriod(settings, offset) : settings.startDate; // 這一期計息的起日
    var rows = [];
    for (var i = 1; i <= n; i++) {
      var isLast = i === n;
      var date = paymentDateForPeriod(settings, offset + i);
      var periodRate = byDay ? rate / 100 * FinDates.daysBetween(prevDate, date) / 365 : monthlyRate;
      prevDate = date;
      var interestUnits = periodRate === 0 ? 0 : FinMoney.toUnits(FinMoney.fromUnits(balanceUnits, decimals) * periodRate, decimals);
      var principalUnits;
      if (method === '只繳息') {
        principalUnits = isLast ? balanceUnits : 0;
      } else if (method === '本金平均攤還') {
        principalUnits = isLast ? balanceUnits : levelPrincipalUnits;
      } else { // 本息平均攤還
        principalUnits = isLast ? balanceUnits : (levelPaymentUnits - interestUnits);
        if (principalUnits < 0) principalUnits = 0; // 極端輸入（利率過高）的保底，不應發生於合理資料
        if (principalUnits > balanceUnits) principalUnits = balanceUnits;
      }
      var paymentUnits = principalUnits + interestUnits;
      balanceUnits -= principalUnits;
      rows.push({
        period: offset + i,
        date: date,
        payment: FinMoney.fromUnits(paymentUnits, decimals),
        principal: FinMoney.fromUnits(principalUnits, decimals),
        interest: FinMoney.fromUnits(interestUnits, decimals),
        balance: FinMoney.fromUnits(balanceUnits, decimals),
      });
      if (balanceUnits <= 0) break; // 固定每期金額較高時可能提前還清：之後不再有還款期
    }
    return rows;
  }

  /** 依日期找「目前應繳（尚未繳清）」的那一期：第一期還款日 >= asOfDate 的那一列；全部都已過期就回傳 null（已繳清） */
  function findPeriod(sched, asOfDate) {
    for (var i = 0; i < sched.length; i++) if (sched[i].date >= asOfDate) return sched[i];
    return null;
  }

  /** 摘要：目前應繳期別、已繳期數、剩餘本金、下一次繳款日與金額 */
  function summarize(sched, asOfDate) {
    var current = findPeriod(sched, asOfDate);
    var offset = sched.length ? sched[0].period - 1 : 0; // 開帳前已繳的期數
    var paidCount = offset + sched.filter(function (r) { return r.date < asOfDate; }).length;
    var totalInterest = sched.reduce(function (s, r) { return s + r.interest; }, 0);
    var last = sched[sched.length - 1];
    return {
      terms: sched.length ? sched[sched.length - 1].period : 0, paidCount: paidCount, settled: current === null,
      currentPeriod: current, remainingBalance: current ? (current.balance + current.principal) : 0,
      totalInterest: totalInterest, finalDate: last ? last.date : null,
    };
  }

  return { METHODS: METHODS, INTEREST_BASIS: INTEREST_BASIS, schedule: schedule, findPeriod: findPeriod, summarize: summarize, paymentDateForPeriod: paymentDateForPeriod };
})();

// ==================== core/creditcard.js ====================
/**
 * 信用卡帳單計算（設計文件 db-design.md §7：「依結帳日切分區間，累計該區間內以該卡為來源的支出，並扣掉退款與還款；
 * 繳款日前顯示待繳金額」）。假設一張信用卡只用一種幣別（帳戶的「預設幣別」）記帳。
 * 一律以整數最小單位計算，避免浮點誤差。
 */
var FinCreditCard = (function () {

  /**
   * 信用卡帳務用的日期：有「入帳日」（交易的 settleDate 欄位）就用入帳日，沒有才用消費日。
   * 銀行是依入帳日決定一筆消費進哪一期帳單（例如結帳日前一天刷、三天後才請款，會列入下一期）。
   */
  function billDate(t) { return (t && t.settleDate) || (t && t.date) || ''; }

  /** 「可能列入下期」的判斷範圍：結帳日（含）往前 N 天內、沒有填入帳日的消費 */
  var NEAR_CLOSE_DAYS = 3;

  function clampDay(y, m, day) { return Math.min(Math.max(1, Number(day) || 1), FinDates.daysInMonth(y, m)); }

  /** 某个「結帳日」在某個 yyyy-MM 當月對應的實際日期（超過當月天數時取月底） */
  function statementDateIn(ym, statementDay) {
    var y = +ym.slice(0, 4), m = +ym.slice(5, 7);
    return FinDates.format(y, m, clampDay(y, m, statementDay));
  }

  /** 給定某個結帳日 end，回傳「上一個」結帳日（end 所在月往前一個月的結帳日） */
  function prevStatementEnd(statementDay, end) {
    return statementDateIn(FinDates.addMonths(FinDates.ymOf(end), -1), statementDay);
  }
  /** 給定某個結帳日 end，回傳「下一個」結帳日 */
  function nextStatementEnd(statementDay, end) {
    return statementDateIn(FinDates.addMonths(FinDates.ymOf(end), 1), statementDay);
  }

  /** 含 refDate 的結帳區間 {start, end}：end 是這個週期的結帳日（含當天），start 是上一個結帳日隔天 */
  function periodContaining(statementDay, refDate) {
    var end = statementDateIn(FinDates.ymOf(refDate), statementDay);
    if (refDate > end) end = nextStatementEnd(statementDay, end);
    var start = FinDates.addDays(prevStatementEnd(statementDay, end), 1);
    return { start: start, end: end };
  }

  /** 繳款截止日：結帳日之後最近一個「繳款日」（同月來不及就順延到下個月） */
  function dueDateFor(dueDay, periodEnd) {
    var d = statementDateIn(FinDates.ymOf(periodEnd), dueDay);
    if (d <= periodEnd) d = statementDateIn(FinDates.addMonths(FinDates.ymOf(periodEnd), 1), dueDay);
    return d;
  }

  /** 某帳戶（或同額度群組多張卡，cardAccountIds 可傳陣列）、某標的，從交易列表算出「截至 asOfDate」的餘額（整數單位） */
  function balanceUnitsAsOf(txs, cardAccountIds, symbol, decimals, asOfDate) {
    var idSet = toIdSet(cardAccountIds);
    var units = 0;
    for (var i = 0; i < txs.length; i++) {
      var t = txs[i];
      if (t.status !== '有效' || billDate(t) > asOfDate) continue;
      if (idSet[t.srcAccount] && t.srcSymbol === symbol && t.srcQty !== null && t.srcQty !== undefined && t.srcQty !== '') {
        units -= FinMoney.toUnits(t.srcQty, decimals);
      }
      if (idSet[t.dstAccount] && t.dstSymbol === symbol && t.dstQty !== null && t.dstQty !== undefined && t.dstQty !== '') {
        units += FinMoney.toUnits(t.dstQty, decimals);
      }
    }
    return units;
  }

  function toIdSet(cardAccountIds) {
    var ids = Array.isArray(cardAccountIds) ? cardAccountIds : [cardAccountIds];
    var set = {};
    ids.forEach(function (id) { set[id] = true; });
    return set;
  }

  /** 某區間內：以這張卡（或同額度群組多張卡，cardAccountIds 可傳陣列）為來源的「支出」（含從卡片轉出的轉帳）總額，扣掉退回的「退款」（不含還款轉帳，還款不算這期的消費） */
  function periodSpend(txs, cardAccountIds, symbol, decimals, period, excludeTxIds) {
    var idSet = toIdSet(cardAccountIds);
    var spendUnits = 0, refundUnits = 0;
    for (var i = 0; i < txs.length; i++) {
      var t = txs[i];
      var bd = billDate(t);
      if (t.status !== '有效' || bd < period.start || bd > period.end) continue;
      if (excludeTxIds && excludeTxIds[t.id]) continue; // 分期的原始消費：本期消費只算當期那一份（另外加）
      // 支出，以及從卡片「轉出」的轉帳（例如幫同事代墊、預借現金）都算這張卡的消費；轉進卡片的才是還款
      if ((t.type === '支出' || t.type === '轉帳') && idSet[t.srcAccount] && t.srcSymbol === symbol && t.srcQty !== null) spendUnits += FinMoney.toUnits(t.srcQty, decimals);
      else if (t.type === '退款' && idSet[t.dstAccount] && t.dstSymbol === symbol && t.dstQty !== null) refundUnits += FinMoney.toUnits(t.dstQty, decimals);
    }
    return FinMoney.fromUnits(spendUnits - refundUnits, decimals);
  }

  // ---------- 分期（零利率） ----------
  /**
   * 把一筆分期展開成每期：{ accountId, symbol, txId, total, terms, periods: [{ n, amount, closeDate }] }
   * inst: 分期列 { id, txId, terms, remainderOn('首期'|'末期'), payoffDate }；tx: 對應的「支出」交易（金額、日期、卡片以它為準）
   * 第 1 期落在刷卡日所在週期的結帳日，之後每個結帳日一期；除不盡的零頭預設放第 1 期。
   * 提前清償：清償日所在週期之後的各期，全部改到清償日所在週期的結帳日。回傳 null 表示不成立（交易不存在／作廢／不是支出）。
   */
  function expandInstallment(inst, tx, statementDay, decimals, billDecimals) {
    if (!inst || !tx || tx.status !== '有效' || tx.type !== '支出' || !tx.srcAccount || !(Number(tx.srcQty) > 0)) return null;
    var terms = Math.max(1, Math.floor(Number(inst.terms) || 1));
    var totalUnits = FinMoney.toUnits(tx.srcQty, decimals);
    // 每期金額以「帳單位數」為單位（台幣是整數元），零頭（含角分）都放在首期／末期；單位仍用帳戶幣別的最小單位
    var step = billDecimals !== undefined && billDecimals !== null && billDecimals < decimals ? Math.pow(10, decimals - billDecimals) : 1;
    var base = Math.floor(totalUnits / terms / step) * step, rem = totalUnits - base * terms;
    var txBill = billDate(tx);
    var close = periodContaining(statementDay, txBill).end;
    var payoffClose = inst.payoffDate ? periodContaining(statementDay, inst.payoffDate < txBill ? txBill : inst.payoffDate).end : null;
    var periods = [];
    for (var n = 1; n <= terms; n++) {
      var u = base + ((inst.remainderOn === '末期' ? n === terms : n === 1) ? rem : 0);
      var cd = payoffClose && close > payoffClose ? payoffClose : close;
      periods.push({ n: n, amount: FinMoney.fromUnits(u, decimals), units: u, closeDate: cd });
      close = nextStatementEnd(statementDay, close);
    }
    return { id: inst.id, accountId: tx.srcAccount, symbol: tx.srcSymbol, txId: tx.id, txBill: txBill, total: FinMoney.fromUnits(totalUnits, decimals), terms: terms, periods: periods, paidOff: !!inst.payoffDate };
  }

  /** 截至某個結帳日（含）還沒出帳的分期金額（整數單位）：closeDate 晚於 date 的各期 */
  function unbilledUnitsAt(schedules, idSet, symbol, date) {
    var u = 0;
    (schedules || []).forEach(function (s) {
      if (!idSet[s.accountId] || s.symbol !== symbol) return;
      // 分期的原始消費在 date 之後才入帳：它還不在 date 當時的欠款裡，所以也不能把它的未出帳各期加回去（否則會把那期帳單算少）
      if (s.txBill && s.txBill > date) return;
      s.periods.forEach(function (p) { if (p.closeDate > date) u += p.units; });
    });
    return u;
  }

  /**
   * cardSettings: { statementDay, dueDay, limit }
   * txs: 全部交易（函式內部依日期與帳戶篩選）；symbol/decimals：這張卡記帳用的幣別與其小數位數
   * asOfDate: 'yyyy-MM-dd'，通常是今天
   * groupAccountIds（選填）：同一「額度群組」所有卡片的帳戶ID陣列（含 cardAccountId 自己），長度 > 1 才視為有群組。
   * 台灣的信用卡實務上，共用額度的多張卡通常是銀行合併成一張帳單寄出（同一結帳日／繳款日、一個總金額），
   * 所以傳入 groupAccountIds 時，本期消費／上期帳單待繳／目前總欠款／可用額度全部都是「整個群組加總」的結果，
   * 不是只看 cardAccountId 這張卡自己的交易；cardSettings（結帳日／繳款日／額度）則沿用呼叫端傳入的這一份
   * （假設同群組卡片的結帳日／繳款日／額度本來就該一致，呼叫端另外用 groupDateMismatch／groupLimitMismatch 標記不一致的情況）。
   * 沒有傳 groupAccountIds（或只有 1 個 id）時，行為等同單張卡，不受影響。
   */
  function summary(txs, cardAccountId, symbol, decimals, cardSettings, asOfDate, groupAccountIds, installmentSchedules) {
    var ids = (groupAccountIds && groupAccountIds.length > 1) ? groupAccountIds : [cardAccountId];
    var hasGroup = ids.length > 1;
    var idSetAll = toIdSet(ids);
    // 這張卡（或同群組）的分期：原始消費記全額（影響欠款、可用額度），但帳單只算已輪到的各期
    var sched = (installmentSchedules || []).filter(function (s) { return idSetAll[s.accountId] && s.symbol === symbol; });
    var instTxIds = {};
    sched.forEach(function (s) { instTxIds[s.txId] = true; });

    var current = periodContaining(cardSettings.statementDay, asOfDate);
    var currentSpend = periodSpend(txs, ids, symbol, decimals, { start: current.start, end: asOfDate }, instTxIds);
    var currentInstUnits = 0;
    sched.forEach(function (s) { s.periods.forEach(function (p) { if (p.closeDate === current.end) currentInstUnits += p.units; }); });
    if (currentInstUnits) currentSpend = FinMoney.fromUnits(FinMoney.toUnits(currentSpend, decimals) + currentInstUnits, decimals);
    var lastClosedEnd = prevStatementEnd(cardSettings.statementDay, current.end);
    var lastClosedStart = FinDates.addDays(prevStatementEnd(cardSettings.statementDay, lastClosedEnd), 1);
    var lastClosed = { start: lastClosedStart, end: lastClosedEnd };

    var dueDate = dueDateFor(cardSettings.dueDay, lastClosed.end);
    var balanceAtCloseUnits = balanceUnitsAsOf(txs, ids, symbol, decimals, lastClosed.end) + unbilledUnitsAt(sched, idSetAll, symbol, lastClosed.end);
    var debtAtCloseUnits = balanceAtCloseUnits < 0 ? -balanceAtCloseUnits : 0;
    // 結帳之後、今天之前，任何轉入這張卡（或同群組任一張卡）的金額（還款、退款…）都算已經繳掉這期帳單，扣掉之後才是這期還欠多少
    var idSet = toIdSet(ids);
    var creditsAfterCloseUnits = 0;
    for (var ci = 0; ci < txs.length; ci++) {
      var ct = txs[ci];
      var cbd = billDate(ct);
      if (ct.status !== '有效' || cbd <= lastClosed.end || cbd > asOfDate) continue;
      if (idSet[ct.dstAccount] && ct.dstSymbol === symbol && ct.dstQty !== null && ct.dstQty !== undefined && ct.dstQty !== '') {
        creditsAfterCloseUnits += FinMoney.toUnits(ct.dstQty, decimals);
      }
    }
    var statementDueUnits = Math.max(0, debtAtCloseUnits - creditsAfterCloseUnits);
    var statementAmountDue = FinMoney.fromUnits(statementDueUnits, decimals);

    var balanceTodayUnits = balanceUnitsAsOf(txs, ids, symbol, decimals, asOfDate);
    var currentlyOwed = balanceTodayUnits < 0 ? FinMoney.fromUnits(-balanceTodayUnits, decimals) : 0;

    // 貼心提醒：上期結帳日前 N 天內刷、但還沒填入帳日的消費，銀行常常隔幾天才入帳、會列到下一期。
    // 如果「上期待繳」全部都可能是這些消費造成的，就標示「可能列入下期」，不當成逾期。
    var nearStart = FinDates.addDays(lastClosed.end, -NEAR_CLOSE_DAYS);
    var nearUnits = 0, nearCount = 0;
    for (var ni = 0; ni < txs.length; ni++) {
      var nt = txs[ni];
      if (nt.status !== '有效' || nt.settleDate || nt.type !== '支出' || instTxIds[nt.id]) continue;
      if (!idSet[nt.srcAccount] || nt.srcSymbol !== symbol || nt.srcQty === null || nt.srcQty === undefined || nt.srcQty === '') continue;
      if (nt.date < nearStart || nt.date > lastClosed.end) continue;
      nearUnits += FinMoney.toUnits(nt.srcQty, decimals); nearCount++;
    }
    var dueLikelyNextPeriod = statementDueUnits > 0 && statementDueUnits <= nearUnits;

    var limit = Number(cardSettings.limit) || 0;
    var availableCredit = limit > 0 ? FinMoney.round(Math.max(0, limit - currentlyOwed), decimals) : null;

    return {
      currentPeriod: current, currentSpend: currentSpend,
      lastClosedPeriod: lastClosed, statementAmountDue: statementAmountDue, dueDate: dueDate,
      currentlyOwed: currentlyOwed, overdue: statementAmountDue > 0 && asOfDate > dueDate && !dueLikelyNextPeriod,
      nearCloseUnposted: { count: nearCount, amount: FinMoney.fromUnits(nearUnits, decimals), from: nearStart, to: lastClosed.end },
      dueLikelyNextPeriod: dueLikelyNextPeriod,
      limit: limit || null, availableCredit: availableCredit,
      sharedLimit: hasGroup, groupSize: hasGroup ? ids.length : null,
      // 分期：之後各期（不含本期）還沒出帳的金額；目前總欠款與可用額度已經含全額
      installmentRemaining: FinMoney.fromUnits(unbilledUnitsAt(sched, idSetAll, symbol, current.end), decimals),
      installmentCount: sched.filter(function (s) { return s.periods.some(function (p) { return p.closeDate >= current.end; }); }).length,
    };
  }

  return {
    billDate: billDate, NEAR_CLOSE_DAYS: NEAR_CLOSE_DAYS,
    periodContaining: periodContaining, dueDateFor: dueDateFor, periodSpend: periodSpend, expandInstallment: expandInstallment, unbilledUnitsAt: unbilledUnitsAt,
    balanceUnitsAsOf: balanceUnitsAsOf, summary: summary,
    prevStatementEnd: prevStatementEnd, nextStatementEnd: nextStatementEnd, statementDateIn: statementDateIn,
  };
})();

// ==================== core/validate.js ====================
/**
 * 交易驗證與正規化。回傳 {ok, errors:[{field,message}], warnings:[string], tx}
 * ctx: {accounts, categories, instruments (皆為 map), transactions (map, 查關聯交易), prices, base, today, existing}
 */
var FinValidate = (function () {

  var MAX_NOTE = 500;

  function str(v) { return v === null || v === undefined ? '' : String(v).trim(); }
  function numOrNull(v) {
    if (v === null || v === undefined || v === '') return null;
    var n = Number(v);
    return isFinite(n) ? n : NaN;
  }
  /** 使用者輸入的文字若以 = + - @ 開頭，在試算表可能被當成公式，前面補一個空白 */
  function safeText(s) { return /^[=+\-@]/.test(s) ? ' ' + s : s; }

  function validateTransaction(input, ctx) {
    var errors = [], warnings = [];
    var existing = ctx.existing || null;
    function err(field, message) { errors.push({ field: field, message: message }); }

    var t = {
      id: existing ? existing.id : '',
      type: str(input.type),
      date: str(input.date),
      settleDate: str(input.settleDate),
      srcAccount: str(input.srcAccount), srcSymbol: str(input.srcSymbol), srcQty: numOrNull(input.srcQty),
      dstAccount: str(input.dstAccount), dstSymbol: str(input.dstSymbol), dstQty: numOrNull(input.dstQty),
      categoryId: str(input.categoryId),
      amount: numOrNull(input.amount), fee: numOrNull(input.fee), tax: numOrNull(input.tax),
      relatedSymbol: str(input.relatedSymbol), groupId: str(input.groupId), relatedTxId: str(input.relatedTxId),
      recurringId: str(input.recurringId), note: safeText(str(input.note)),
      merchant: safeText(str(input.merchant)).slice(0, 40), tags: normalizeTags(input.tags),
      fxSymbol: str(input.fxSymbol), fxQty: numOrNull(input.fxQty),
      status: existing ? existing.status : '有效',
    };

    // ---- 類型 ----
    if (FinSchema.ENUMS.txTypes.indexOf(t.type) < 0) err('type', '請選擇交易類型');
    else if (FinSchema.ENABLED_TX_TYPES.indexOf(t.type) < 0 && !(existing && existing.type === t.type)) err('type', '「' + t.type + '」尚未開放（之後的版本會加入）');

    // ---- 日期 ----
    if (!FinDates.isValid(t.date)) err('date', '日期格式不正確');
    else {
      var y = +t.date.slice(0, 4);
      if (y < 2000 || y > 2100) err('date', '日期超出合理範圍');
      else if (ctx.today && t.date > ctx.today) warnings.push('這筆交易的日期在未來，今天之前不會計入餘額');
    }
    var isCardType = t.type === '支出' || t.type === '退款';
    if (t.settleDate && !FinDates.isValid(t.settleDate)) err('settleDate', (isCardType ? '入帳日' : '交割日') + '格式不正確');
    // 支出／退款的 settleDate 是信用卡「入帳日」（銀行請款入帳那天，決定列入哪一期帳單），不能早於消費日
    else if (isCardType && t.settleDate && FinDates.isValid(t.date) && t.settleDate < t.date) err('settleDate', '入帳日不能早於消費日');
    else if (isCardType && t.settleDate === t.date) t.settleDate = ''; // 跟消費日同一天就不用另外記
    if (t.note.length > MAX_NOTE) err('note', '備註過長（上限 ' + MAX_NOTE + ' 字）');
    // ---- 原幣金額（選填）：台幣帳戶刷外幣時保留原幣，兩個欄位要一起填 ----
    if (t.fxSymbol || t.fxQty !== null) {
      if (!t.fxSymbol) err('fxSymbol', '請選擇原幣幣別');
      else if (!ctx.instruments || !ctx.instruments[t.fxSymbol] || ctx.instruments[t.fxSymbol].type !== '法幣') err('fxSymbol', '原幣必須是幣別（法幣）');
      if (t.fxQty === null || isNaN(t.fxQty) || t.fxQty <= 0) err('fxQty', '原幣金額必須大於 0');
    }

    // ---- 每一端 ----
    function checkLeg(prefix, label, required, instKind) {
      var acct = t[prefix + 'Account'], sym = t[prefix + 'Symbol'], qty = t[prefix + 'Qty'];
      var any = acct || sym || (qty !== null);
      if (!any) { if (required) err(prefix + 'Account', '請選擇' + label + '帳戶'); return; }
      var a = ctx.accounts[acct];
      if (!acct || !a) { err(prefix + 'Account', '找不到' + label + '帳戶'); }
      else if (!a.active && !(existing && existing[prefix + 'Account'] === acct)) err(prefix + 'Account', label + '帳戶「' + a.name + '」已停用');
      var inst = ctx.instruments[sym];
      if (!sym || !inst) err(prefix + 'Symbol', '找不到' + label + '幣別／標的');
      else if (!inst.active && !(existing && existing[prefix + 'Symbol'] === sym)) err(prefix + 'Symbol', label + '幣別／標的「' + sym + '」已停用');
      else if (instKind === 'cash' && inst.type !== '法幣') err(prefix + 'Symbol', label + '請選擇現金（法幣）');
      else if (instKind === 'invest' && inst.type === '法幣') err(prefix + 'Symbol', label + '請選擇股票／ETF／加密貨幣等投資標的，不能是現金');
      if (qty === null) err(prefix + 'Qty', '請輸入' + label + '金額');
      else if (isNaN(qty)) err(prefix + 'Qty', label + '金額不是有效數字');
      else if (qty <= 0) err(prefix + 'Qty', label + '金額必須大於 0');
      else if (inst && !FinMoney.fitsDecimals(qty, inst.decimals)) {
        err(prefix + 'Qty', sym + ' 最多 ' + inst.decimals + ' 位小數');
      } else if (inst) {
        try { FinMoney.toUnits(qty, inst.decimals); } catch (e) { err(prefix + 'Qty', label + '金額過大'); }
      }
    }
    function mustEmpty(prefix, label) {
      if (t[prefix + 'Account'] || t[prefix + 'Symbol'] || t[prefix + 'Qty'] !== null) err(prefix + 'Account', t.type + '不需要填' + label);
    }
    function checkMoney(field, label, required) {
      var v = t[field];
      if (v === null) { if (required) err(field, '請輸入' + label); return; }
      if (isNaN(v)) { err(field, label + '不是有效數字'); return; }
      if (v < 0) err(field, label + '不能是負數');
    }

    var typeOk = FinSchema.ENUMS.txTypes.indexOf(t.type) >= 0;
    if (typeOk) {
      switch (t.type) {
        case '收入': case '退款':
          mustEmpty('src', '來源'); checkLeg('dst', '入帳', true); break;
        case '支出':
          mustEmpty('dst', '目的'); checkLeg('src', '付款', true); break;
        case '轉帳':
          checkLeg('src', '轉出', true); checkLeg('dst', '轉入', true);
          if (t.srcAccount && t.srcAccount === t.dstAccount) err('dstAccount', '轉出與轉入不能是同一個帳戶');
          if (t.srcSymbol !== t.dstSymbol) err('dstSymbol', '轉帳的幣別必須相同（不同幣別請用「換匯」）');
          else if (t.srcQty !== t.dstQty) err('dstQty', '轉帳的轉出與轉入金額必須相同');
          break;
        case '換匯':
          checkLeg('src', '賣出', true); checkLeg('dst', '買入', true);
          if (t.srcSymbol && t.srcSymbol === t.dstSymbol) err('dstSymbol', '換匯的兩邊幣別不能相同');
          ['src', 'dst'].forEach(function (p) {
            var inst = ctx.instruments[t[p + 'Symbol']];
            if (inst && inst.type !== '法幣') err(p + 'Symbol', '換匯只能用法幣');
          });
          break;
        case '調整':
          if ((t.srcAccount || t.srcSymbol || t.srcQty !== null) && (t.dstAccount || t.dstSymbol || t.dstQty !== null)) {
            err('srcAccount', '餘額調整只能填一邊（調少填來源、調多填目的）');
          } else if (!(t.srcAccount || t.srcSymbol || t.srcQty !== null) && !(t.dstAccount || t.dstSymbol || t.dstQty !== null)) {
            err('dstAccount', '請輸入調整的帳戶與金額');
          } else {
            if (t.srcAccount || t.srcSymbol || t.srcQty !== null) checkLeg('src', '調整', true); else checkLeg('dst', '調整', true);
          }
          break;
        case '買入':
          checkLeg('src', '付款', true, 'cash'); checkLeg('dst', '投資', true, 'invest');
          checkMoney('amount', '成交金額', true); checkMoney('fee', '手續費', false); checkMoney('tax', '稅款', false);
          break;
        case '賣出':
          checkLeg('src', '賣出', true, 'invest'); checkLeg('dst', '收款', true, 'cash');
          checkMoney('amount', '成交金額', true); checkMoney('fee', '手續費', false); checkMoney('tax', '稅款', false);
          break;
        case '股息':
          mustEmpty('src', '來源'); checkLeg('dst', '入帳', true);
          checkMoney('amount', '稅前股息', false); checkMoney('fee', '手續費', false); checkMoney('tax', '稅款／預扣稅', false);
          if (!t.relatedSymbol) err('relatedSymbol', '請選擇這筆股息屬於哪個標的');
          else if (!ctx.instruments[t.relatedSymbol]) err('relatedSymbol', '找不到關聯標的');
          break;
        case '股數調整':
          if ((t.srcAccount || t.srcSymbol || t.srcQty !== null) && (t.dstAccount || t.dstSymbol || t.dstQty !== null)) {
            err('srcAccount', '股數調整只能填一邊（減少填來源、增加填目的）');
          } else if (!(t.srcAccount || t.srcSymbol || t.srcQty !== null) && !(t.dstAccount || t.dstSymbol || t.dstQty !== null)) {
            err('dstAccount', '請輸入股數調整的帳戶與股數');
          } else if (t.srcAccount || t.srcSymbol || t.srcQty !== null) {
            checkLeg('src', '調整', true, 'invest');
          } else {
            checkLeg('dst', '調整', true, 'invest');
          }
          break;
        default:
          break; // 尚未開放的類型：只在編輯既有資料時走到這裡，不重新驗證兩端
      }
    }

    // ---- 分類 ----
    var cats = ctx.categories;
    if (t.type === '收入' || t.type === '支出' || t.type === '退款') {
      var wantType = t.type === '收入' ? '收入' : '支出';
      var cat = cats[t.categoryId];
      if (!t.categoryId) err('categoryId', '請選擇分類');
      else if (!cat) err('categoryId', '找不到分類');
      else if (cat.type !== wantType) err('categoryId', t.type + '請選擇「' + wantType + '」分類');
      else if (!cat.active && !(existing && existing.categoryId === t.categoryId)) err('categoryId', '分類「' + cat.name + '」已停用');
    } else if (t.type === '調整') {
      var sys = Object.keys(cats).map(function (k) { return cats[k]; }).filter(function (c) { return c.type === '系統' && c.name === '餘額調整'; })[0];
      t.categoryId = sys ? sys.id : '';
    } else if (t.type === '股息') {
      var sysDiv = Object.keys(cats).map(function (k) { return cats[k]; }).filter(function (c) { return c.type === '系統' && c.name === '股息'; })[0];
      t.categoryId = sysDiv ? sysDiv.id : '';
    } else if (t.type === '轉帳' || t.type === '換匯' || t.type === '買入' || t.type === '賣出' || t.type === '股數調整') {
      t.categoryId = '';
    }

    // ---- 退款連回原消費 ----
    if (t.type === '退款' && t.relatedTxId) {
      var orig = ctx.transactions ? ctx.transactions[t.relatedTxId] : null;
      if (!orig) err('relatedTxId', '找不到要退款的原交易');
      else if (orig.type !== '支出') err('relatedTxId', '退款只能連回「支出」交易');
      else {
        if (orig.srcSymbol && t.dstSymbol && orig.srcSymbol !== t.dstSymbol) warnings.push('退款幣別與原消費不同');
        if (orig.srcSymbol === t.dstSymbol && t.dstQty !== null && t.dstQty > orig.srcQty) warnings.push('退款金額大於原消費金額');
      }
    } else if (t.type !== '退款') {
      // 「確認後轉到」連帶產生的轉帳：關聯交易ID 記著是哪一筆收入帶出來的（作廢那筆收入時要一起作廢），編輯這筆轉帳時要留著
      t.relatedTxId = t.type === '轉帳' && existing && existing.type === '轉帳' && existing.relatedTxId ? existing.relatedTxId : '';
    }
    if (t.type !== '股息') t.relatedSymbol = '';

    // ---- 換匯匯率合理性（與市價差太多多半是輸入錯誤）----
    if (t.type === '換匯' && !errors.length && ctx.prices) {
      var base = ctx.base || 'TWD';
      var sv = FinValuation.unitPrice(t.srcSymbol, ctx.instruments, ctx.prices, base, 0);
      var dv = FinValuation.unitPrice(t.dstSymbol, ctx.instruments, ctx.prices, base, 0);
      if (sv && dv) {
        var ratio = (t.dstQty * dv) / (t.srcQty * sv);
        if (Math.abs(ratio - 1) > 0.03) {
          warnings.push('這筆換匯的匯率與目前市價相差約 ' + Math.round(Math.abs(ratio - 1) * 100) + '%，請確認金額');
        }
      }
    }

    // ---- 複委託「隱含匯率」合理性：實付/實收台幣 vs（成交金額+手續費+稅款）換算出的匯率，與市價差太多多半是輸入錯誤（暫定 3%）----
    if ((t.type === '買入' || t.type === '賣出') && !errors.length && ctx.prices) {
      var baseC = ctx.base || 'TWD';
      var dstInst = t.type === '買入' ? ctx.instruments[t.dstSymbol] : null;
      var cashSym = t.type === '買入' ? t.srcSymbol : t.dstSymbol;
      var cashQty = t.type === '買入' ? t.srcQty : t.dstQty;
      var quoteSym = t.type === '買入' ? (dstInst ? dstInst.quote : null) : (ctx.instruments[t.srcSymbol] ? ctx.instruments[t.srcSymbol].quote : null);
      if (quoteSym && cashSym !== quoteSym) {
        var gross = (t.amount || 0) + (t.fee || 0) + (t.tax || 0);
        if (gross > 0 && cashQty > 0) {
          var implied = cashQty / gross;
          var marketFx = FinValuation.unitPrice(quoteSym, ctx.instruments, ctx.prices, cashSym, 0);
          if (marketFx && Math.abs(implied - marketFx) / marketFx > 0.03) {
            warnings.push('隱含匯率約 ' + implied.toFixed(4) + '，與目前市價匯率 ' + marketFx.toFixed(4) + ' 相差超過 3%，請確認金額是否輸入正確');
          }
        }
      }
    }

    // 未使用的欄位保持空白，避免髒資料
    ['srcQty', 'dstQty', 'amount', 'fee', 'tax', 'fxQty'].forEach(function (k) { if (t[k] !== null && isNaN(t[k])) t[k] = null; });
    return { ok: errors.length === 0, errors: errors, warnings: warnings, tx: t };
  }

  /** 標籤：逗號／頓號分隔，去空白、去重、最多 8 個、每個最多 20 字，存成「a,b,c」 */
  function normalizeTags(v) {
    var list = Array.isArray(v) ? v : String(v === null || v === undefined ? '' : v).split(/[,，、]/);
    var out = [], seen = {};
    list.forEach(function (x) { var s = safeText(String(x)).trim().slice(0, 20); if (s && !seen[s]) { seen[s] = true; out.push(s); } });
    return out.slice(0, 8).join(',');
  }

  return { validateTransaction: validateTransaction, safeText: safeText, normalizeTags: normalizeTags };
})();

// ==================== core/flow.js ====================
/**
 * 收支分類規則：一筆交易在收支統計裡算什麼。前後端所有收支統計（首頁、交易頁月份統計、篩選合計、支出圖表、年度總覽、
 * 存檔當下的本機估算）都用這一份，要改規則只改這裡。
 *  - 收入：「收入」，但不含回饋
 *  - 支出：「支出」－退款－回饋
 *  - 轉帳：不算收支（篩選合計另外列）；換匯、買賣、股息、股數調整、調整：都不算
 */
var FinFlow = (function () {
  /** 回饋沒有對應的支出分類，在分類統計裡歸到這個虛擬分類（金額是負的） */
  var REBATE_ID = '__rebate';

  /** 這筆「收入」是不是回饋：入帳到信用卡（跟信用卡對帳同一個規則），或分類／上層分類的名稱有「回饋」 */
  function isRebate(t, lookups) {
    if (t.type !== '收入') return false;
    var acct = (lookups.accounts || {})[t.dstAccount];
    if (acct && acct.type === '信用卡') return true;
    var cats = lookups.categories || {}, cat = cats[t.categoryId], parent = cat && cat.parentId ? cats[cat.parentId] : null;
    return [cat, parent].some(function (x) { return !!x && String(x.name || '').indexOf('回饋') >= 0; });
  }

  /**
   * lookups：{ accounts, categories }（id → 資料）。不看狀態（有效／作廢由呼叫的地方決定）。
   * 回傳 { kind: 'income'|'spent'|'refund'|'rebate'|'transfer', symbol, qty, account, categoryId,
   *        income: 收入的正負號, expense: 支出的正負號 }；不列入的類型回傳 null
   */
  function classify(t, lookups) {
    function leg(kind, side, categoryId, income, expense) {
      return { kind: kind, symbol: t[side + 'Symbol'], qty: t[side + 'Qty'], account: t[side + 'Account'], categoryId: categoryId, income: income, expense: expense };
    }
    switch (t.type) {
      case '支出': return leg('spent', 'src', t.categoryId, 0, 1);
      case '退款': return leg('refund', 'dst', t.categoryId, 0, -1);
      case '收入': return isRebate(t, lookups || {}) ? leg('rebate', 'dst', REBATE_ID, 0, -1) : leg('income', 'dst', t.categoryId, 1, 0);
      case '轉帳': return leg('transfer', 'src', '', 0, 0);
      default: return null;
    }
  }

  return { REBATE_ID: REBATE_ID, isRebate: isRebate, classify: classify };
})();

// ==================== core/report.js ====================
/**
 * 收支統計（設計文件 7.2）：每筆交易怎麼算由 FinFlow.classify 決定，加總只有 tally 這一段；
 * 月份統計（換算成基準幣別）與篩選合計（各幣別分開）都從 tally 的結果來，不要另外再加一次。
 * 外幣以「目前價格」換算；歷史匯率會在報表批次加入。
 */
var FinReport = (function () {

  /**
   * 把一批交易加總，全部用整數最小單位：
   *  bySym：{ 幣別: { dec, income, spent, offset（退款＋回饋）, transfer, flow（有收支） } }
   *  byCat：{ '收入|分類ID' 或 '支出|分類ID': { type, categoryId, units: { 幣別: 單位 } } }（退款、回饋是負的支出）
   *  counts：各種筆數；other＝不算收支的類型，excluded＝沒計入的（待確認、作廢、已略過，或試算表手動改壞的金額）
   */
  function tally(txs, lookups) {
    var instruments = lookups.instruments || {}, bySym = {}, byCat = {};
    var n = { income: 0, spent: 0, refund: 0, rebate: 0, transfer: 0, other: 0, excluded: 0 }, others = [];
    txs.forEach(function (t) {
      if (t.status !== '有效') { n.excluded++; return; }
      var x = FinFlow.classify(t, lookups);
      if (!x) { n.other++; others.push(t); return; }
      var dec = instruments[x.symbol] ? instruments[x.symbol].decimals : 8, units;
      try { units = FinMoney.toUnits(x.qty, dec); } catch (e) { n.excluded++; return; }
      n[x.kind]++;
      var r = bySym[x.symbol] || (bySym[x.symbol] = { dec: dec, income: 0, spent: 0, offset: 0, transfer: 0, flow: false });
      r[x.kind === 'refund' || x.kind === 'rebate' ? 'offset' : x.kind] += units;
      if (x.kind === 'transfer') return;
      r.flow = true;
      var type = x.income ? '收入' : '支出', key = type + '|' + x.categoryId;
      var c = byCat[key] || (byCat[key] = { type: type, categoryId: x.categoryId, units: {} });
      c.units[x.symbol] = (c.units[x.symbol] || 0) + (x.income || x.expense) * units;
    });
    return { bySym: bySym, byCat: byCat, counts: n, others: others };
  }

  function baseFirst(base) { return function (a, b) { return a === base ? -1 : b === base ? 1 : a < b ? -1 : a > b ? 1 : 0; }; }

  /**
   * 不算收支的交易（tally 的 others）各多少，給篩選合計用；各幣別分開、不換算。
   *  dividend：net 實收、gross 稅前、fee、tax；noGross＝沒填稅前的筆數；shares＝配股（股數）
   *  buy／sell：cash＝實際付出／收到的錢（已含手續費和稅）；costs＝手續費、稅，幣別是標的的計價幣別（可能跟 cash 不同，例如台幣買美股）
   *  fx：每一組幣別 換出 out → 換入 in；adjust：調多 up、調少 down（也可能是股票或加密貨幣）；share：拆股、併股的股數
   * 金額壞掉的不計入，回傳在 bad
   */
  function nonFlow(txs, lookups) {
    var ins = lookups.instruments || {}, order = baseFirst(lookups.base || 'TWD'), bad = 0;
    var groups = {}, count = {};
    function dec(sym) { return ins[sym] ? ins[sym].decimals : 8; }
    function add(name, ops, extra) {
      var us;
      try { us = ops.map(function (o) { return FinMoney.toUnits(o[2], dec(o[1])); }); } catch (e) { bad++; return; }
      count[name] = (count[name] || 0) + 1;
      ops.forEach(function (o, i) {
        var g = groups[o[3] || name] || (groups[o[3] || name] = {}), r = g[o[4] || o[1]] || (g[o[4] || o[1]] = {});
        r[o[0]] = { sym: o[1], units: (r[o[0]] ? r[o[0]].units : 0) + us[i] };
      });
      if (extra) count[extra] = (count[extra] || 0) + 1;
    }
    function costs(t, sym) { return ['fee', 'tax'].filter(function (k) { return Number(t[k]) > 0; }).map(function (k) { return [k, sym, t[k]]; }); }
    txs.forEach(function (t) {
      var up = !!t.dstAccount, side = up ? 'dst' : 'src';
      if (t.type === '股息') {
        if (ins[t.dstSymbol] && ins[t.dstSymbol].type !== '法幣') { add('dividend', [['up', t.dstSymbol, t.dstQty, 'dividendShares']]); return; }
        var g = Number(t.amount) > 0;
        add('dividend', [['net', t.dstSymbol, t.dstQty]].concat(g ? [['gross', t.dstSymbol, t.amount]] : [], costs(t, t.dstSymbol)), g ? '' : 'noGross');
      } else if (t.type === '買入' || t.type === '賣出') {
        var buy = t.type === '買入', name = buy ? 'buy' : 'sell', cash = buy ? 'src' : 'dst', inst = ins[t[(buy ? 'dst' : 'src') + 'Symbol']];
        add(name, [['cash', t[cash + 'Symbol'], t[cash + 'Qty']]].concat(costs(t, (inst && inst.quote) || lookups.base || 'TWD').map(function (o) { return o.concat(name + 'Costs'); })));
      } else if (t.type === '換匯') {
        var key = t.srcSymbol + '>' + t.dstSymbol;
        add('fx', [['out', t.srcSymbol, t.srcQty, 'fx', key], ['in', t.dstSymbol, t.dstQty, 'fx', key]]);
      } else if (t.type === '調整' || t.type === '股數調整') add(t.type === '調整' ? 'adjust' : 'share', [[up ? 'up' : 'down', t[side + 'Symbol'], t[side + 'Qty']]]);
    });
    function list(name, fields) {
      var g = groups[name] || {};
      return Object.keys(g).sort(order).map(function (k) {
        var o = { symbol: k };
        fields.forEach(function (f) { o[f] = g[k][f] ? FinMoney.fromUnits(g[k][f].units, dec(g[k][f].sym)) : 0; });
        if (fields.indexOf('up') >= 0) o.net = FinMoney.fromUnits((g[k].up ? g[k].up.units : 0) - (g[k].down ? g[k].down.units : 0), dec(k));
        return o;
      });
    }
    var trade = function (name) { return { count: count[name] || 0, cash: list(name, ['cash']), costs: list(name + 'Costs', ['fee', 'tax']) }; };
    return {
      bad: bad,
      dividend: { count: count.dividend || 0, noGross: count.noGross || 0, cash: list('dividend', ['net', 'gross', 'fee', 'tax']), shares: list('dividendShares', ['up']) },
      buy: trade('buy'), sell: trade('sell'),
      fx: { count: count.fx || 0, pairs: list('fx', ['out', 'in']).map(function (x) { var p = x.symbol.split('>'); return { from: p[0], to: p[1], out: x.out, in: x['in'] }; }) },
      adjust: { count: count.adjust || 0, items: list('adjust', ['up', 'down']) },
      share: { count: count.share || 0, items: list('share', ['up', 'down']) },
    };
  }

  /** 一個月的收入、支出（已扣退款與回饋）、結餘，換算成基準幣別。ctx：{ instruments, prices, base, categories, accounts } */
  function monthSummary(txs, ctx, ym) {
    var base = ctx.base || 'TWD';
    var dec = ctx.instruments[base] ? ctx.instruments[base].decimals : 0;
    var sum = tally(txs.filter(function (t) { return t.status === '有效' && t.date.slice(0, 7) === ym; }), ctx);
    var price = {}, missing = [], income = 0, expense = 0;
    Object.keys(sum.bySym).forEach(function (sym) {
      var r = sum.bySym[sym];
      if (!r.flow) return;
      var up = FinValuation.unitPrice(sym, ctx.instruments, ctx.prices, base, 0);
      if (up === null) { missing.push(sym); return; }
      price[sym] = up;
      income += FinMoney.fromUnits(r.income, r.dec) * up;
      expense += FinMoney.fromUnits(r.spent - r.offset, r.dec) * up;
    });
    var cats = [];
    Object.keys(sum.byCat).forEach(function (key) {
      var c = sum.byCat[key], amount = 0, any = false;
      Object.keys(c.units).forEach(function (sym) {
        if (price[sym] === undefined) return;
        any = true; amount += FinMoney.fromUnits(c.units[sym], sum.bySym[sym].dec) * price[sym];
      });
      if (any) cats.push({ categoryId: c.categoryId, type: c.type, amount: FinMoney.round(amount, dec) });
    });
    return {
      ym: ym, base: base,
      income: FinMoney.round(income, dec), expense: FinMoney.round(expense, dec),
      net: FinMoney.round(income - expense, dec), byCategory: cats, missing: missing,
    };
  }

  /** 交易清單篩選結果的合計（txs＝已經篩選好的全部交易，不是只有畫面上那一頁）。各幣別分開、不換算；轉帳和不算收支的（extra）另外列 */
  function listTotals(txs, lookups) {
    var base = lookups.base || 'TWD', sum = tally(txs, lookups), n = sum.counts, extra = nonFlow(sum.others, lookups);
    return {
      count: txs.length, incomeCount: n.income, expenseCount: n.spent, offsetCount: n.refund + n.rebate, transferCount: n.transfer, other: n.other - extra.bad, excluded: n.excluded + extra.bad, extra: extra,
      currencies: Object.keys(sum.bySym).sort(baseFirst(base)).map(function (sym) {
        var r = sum.bySym[sym], q = function (u) { return FinMoney.fromUnits(u, r.dec); };
        return { symbol: sym, income: q(r.income), expense: q(r.spent - r.offset), offset: q(r.offset), net: q(r.income - r.spent + r.offset), transfer: q(r.transfer) };
      }),
    };
  }

  return { monthSummary: monthSummary, listTotals: listTotals };
})();

// ==================== core/investreport.js ====================
/**
 * 投資報表（投資頁「報表」分頁、首頁投資收益、交易頁月份統計共用）。
 *
 * 某段期間的投資損益 = 未實現損益的變化 + 已實現損益 + 股息
 *   ＝ 期末市值 − 期初市值 − 淨投入（買入 − 賣出入帳）＋ 股息（兩種算法結果相同）。
 * 期初＝期間開始「前一天收盤」的持倉市值；期末＝期間最後一天收盤（今天用目前價格）。
 * 歷史價格從「價格歷史」取「該日或之前最近一筆收盤價」；找不到就用目前價格並標記為估算。
 *
 * 投資紀錄的第一天（通常是舊部位一次補登的那天）視為「期初」：那天記的買入不算投入，
 * 期間最早只能從那天收盤開始算（之前的歷史還原不了）。之後才補登／開帳的部位（備註有「補登」「開帳」）、
 * 以及「股數調整」增減的股數，都以當天市值「轉入／轉出」，不算投入的錢，也不把補登前累積的漲跌算進來。
 *
 * 報酬率用「修正 Dietz 法」：損益 ÷（期初市值 + 期間每筆投入 × 留在期間內的天數比例），
 * 定期定額這種期間中一直投入的情況才不會被低估或高估。
 * 年化報酬率＝(1＋期間報酬率)^(365÷期間天數)－1；期間太短時數字會被放大，前端會提醒。
 */
var FinInvestReport = (function () {

  var INVEST_TYPES = ['買入', '賣出', '股息', '股數調整'];

  /** 舊部位補登／開帳的買入（備註寫「補登」或「開帳」）：不是期間內新投入的錢 */
  function isOpening(t) { return /補登|開帳/.test(String(t.note || '')); }

  function dayNum(str) { var p = FinDates.parse(str); return Date.UTC(p.y, p.m - 1, p.d) / 86400000; }

  /** 價格歷史 {'日期|代號': 收盤價} → 每個代號依日期排序，查「該日或之前最近一筆」 */
  function historyIndex(priceHistory) {
    var by = {};
    Object.keys(priceHistory || {}).forEach(function (k) {
      var i = k.indexOf('|'), d = k.slice(0, i), sym = k.slice(i + 1), v = Number(priceHistory[k]);
      if (!(v > 0) || !FinDates.isValid(d)) return;
      (by[sym] || (by[sym] = [])).push([d, v]);
    });
    Object.keys(by).forEach(function (s) { by[s].sort(function (a, b) { return a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0; }); });
    return function closeOn(sym, date) {
      var list = by[sym];
      if (!list) return null;
      var lo = 0, hi = list.length - 1, ans = null;
      while (lo <= hi) { var mid = (lo + hi) >> 1; if (list[mid][0] <= date) { ans = list[mid][1]; lo = mid + 1; } else hi = mid - 1; }
      return ans;
    };
  }

  /**
   * txs：全部交易列；instruments：{代號: 標的}；
   * ctx：{ base, today, prices（目前價格 {代號: 價格}）, priceHistory（{'日期|代號': 收盤}）, from, to, names（選填 {代號: 名稱}） }
   */
  function build(txs, instruments, ctx) {
    var base = ctx.base || 'TWD';
    var dec = instruments[base] ? instruments[base].decimals : 0;
    var today = ctx.today;
    var prices = ctx.prices || {};
    var ph = ctx.priceHistory || {};
    var closeOn = historyIndex(ph);
    var valid = txs.filter(function (t) { return t.status === '有效' && INVEST_TYPES.indexOf(t.type) >= 0 && FinDates.isValid(t.date) && t.date <= today; });
    if (!valid.length) return { base: base, empty: true };
    var dataStart = valid.reduce(function (m, t) { return t.date < m ? t.date : m; }, valid[0].date);

    var missing = {}, estimated = false;
    var holdCache = {};
    function holdingsAt(date) {
      if (!holdCache[date]) holdCache[date] = FinHoldings.computeHoldings(txs, instruments, { base: base, asOf: date, prices: prices, priceHistory: ph });
      return holdCache[date];
    }
    /** 某天收盤的價格表（今天用目前價格）；沒有歷史價時退回目前價格並記為估算 */
    var priceCache = {};
    function priceOf(sym, date) {
      if (sym === base) return 1;
      if (date >= today) return Number(prices[sym]) > 0 ? Number(prices[sym]) : null;
      var k = sym + '|' + date;
      if (k in priceCache) return priceCache[k];
      var v = closeOn(sym, date);
      if (v === null && Number(prices[sym]) > 0) { v = Number(prices[sym]); estimated = true; missing[sym] = true; }
      priceCache[k] = v;
      return v;
    }
    function unitBase(sym, date, depth) {
      if (sym === base) return 1;
      depth = depth || 0;
      if (depth > 4) return null;
      var inst = instruments[sym]; if (!inst) return null;
      var p = priceOf(sym, date); if (!(p > 0)) return null;
      var q = inst.quote || base; if (q === sym) return null;
      var u = unitBase(q, date, depth + 1);
      return u === null ? null : p * u;
    }
    /** 某天收盤：依標的彙總 {代號: {qty, mv, cost}}；查不到價格的用成本當市值（不算損益） */
    var valCache = {};
    function valueAt(date) {
      if (valCache[date]) return valCache[date];
      var out = {};
      holdingsAt(date).positions.forEach(function (p) {
        var o = out[p.symbol] || (out[p.symbol] = { qty: 0, mv: 0, cost: 0 });
        var u = unitBase(p.symbol, date, 0);
        if (u === null) { missing[p.symbol] = true; u = p.qty ? p.costBase / p.qty : 0; }
        o.qty += p.qty; o.mv += p.qty * u; o.cost += p.costBase;
      });
      valCache[date] = out;
      return out;
    }
    function cashBase(sym, qty, date) {
      if (!qty) return 0;
      var u = unitBase(sym, date, 0);
      if (u === null) { missing[sym] = true; return 0; }
      return qty * u;
    }

    /** 股票數量在某天收盤的市值（基準幣別）；查不到價格回 0 並列入缺價格 */
    function marketValue(sym, qty, date) {
      var u = unitBase(sym, date, 0);
      if (u === null) { missing[sym] = true; return 0; }
      return qty * u;
    }

    /** 年化：(1＋R)^(365÷天數)－1；期間不到一天或 1＋R 不是正數就不算 */
    function annualize(r, days) {
      if (r === null || !(days > 0) || !(1 + r > 0)) return null;
      return Math.round((Math.pow(1 + r, 365 / days) - 1) * 10000) / 10000;
    }

    /** 一段期間 [a, b]（含頭尾）；起點是 a 前一天收盤，若 a 是第一天就從那天收盤開始 */
    function period(a, b, perSymbol) {
      var v0 = a <= dataStart ? dataStart : FinDates.addDays(a, -1);
      var days = Math.max(0, dayNum(b) - dayNum(v0));
      var s0 = valueAt(v0), s1 = valueAt(b);
      var syms = {};
      function S(sym) { return syms[sym] || (syms[sym] = { symbol: sym, startValue: 0, endValue: 0, startCost: 0, endCost: 0, buys: 0, sells: 0, transfers: 0, inflow: 0, realized: 0, dividends: 0, weighted: 0, endQty: 0 }); }
      Object.keys(s0).forEach(function (k) { var x = S(k); x.startValue = s0[k].mv; x.startCost = s0[k].cost; });
      Object.keys(s1).forEach(function (k) { var x = S(k); x.endValue = s1[k].mv; x.endCost = s1[k].cost; x.endQty = s1[k].qty; });
      var w = function (d) { return days > 0 ? (dayNum(b) - dayNum(d)) / days : 0; };
      valid.forEach(function (t) {
        if (t.date <= v0 || t.date > b) return;
        if (t.type === '買入' && isOpening(t)) {
          // 舊部位補登／開帳：不是新投入的錢，當天以市值「轉入」，之前累積的漲跌不算在這段期間
          var o = S(t.dstSymbol), mvIn = marketValue(t.dstSymbol, t.dstQty, t.date);
          o.transfers += mvIn; o.inflow += mvIn; o.weighted += mvIn * w(t.date);
        } else if (t.type === '買入') { var x = S(t.dstSymbol), amt = cashBase(t.srcSymbol, t.srcQty, t.date); x.buys += amt; x.inflow += amt; x.weighted += amt * w(t.date); }
        else if (t.type === '賣出') { var y = S(t.srcSymbol), got = cashBase(t.dstSymbol, t.dstQty, t.date); y.sells += got; y.weighted -= got * w(t.date); }
        else if (t.type === '股數調整') {
          // 只改股數、沒有錢進出：增加的股數以當天市值「轉入」，減少的以當天市值「轉出」（例如賣出款項另外記在餘額調整）。
          // 期間內的漲跌算在未實現（已實現只算真的有「賣出」紀錄的，跟券商 app 對得起來）。拆股／併股不適用這個假設，目前沒有這種資料。
          if (t.dstAccount && t.dstSymbol && t.dstQty) {
            var ai = S(t.dstSymbol), v = marketValue(t.dstSymbol, t.dstQty, t.date);
            ai.transfers += v; ai.inflow += v; ai.weighted += v * w(t.date);
          } else if (t.srcAccount && t.srcSymbol && t.srcQty) {
            var ao = S(t.srcSymbol), vo = marketValue(t.srcSymbol, t.srcQty, t.date);
            ao.transfers -= vo; ao.weighted -= vo * w(t.date);
          }
        }
      });
      var hb = holdingsAt(b);
      hb.realized.forEach(function (r) { if (r.date > v0 && r.date <= b && r.realizedBase !== null) S(r.symbol).realized += r.realizedBase; });
      hb.dividends.forEach(function (d) {
        if (d.date <= v0 || d.date > b) return;
        S(d.relatedSymbol || d.symbol).dividends += cashBase(d.symbol, d.net, d.date);
      });
      var tot = { startValue: 0, endValue: 0, buys: 0, sells: 0, transfers: 0, realized: 0, dividends: 0, unrealizedChange: 0, weighted: 0 };
      var list = Object.keys(syms).map(function (k) {
        var x = syms[k];
        // 損益＝期末市值－期初市值－淨投入－補登／調整轉入＋股息；未實現變化＝損益－已實現－股息
        x.total = x.endValue - x.startValue - (x.buys - x.sells) - x.transfers + x.dividends;
        x.unrealizedChange = x.total - x.realized - x.dividends;
        // 單一標的的報酬率：損益 ÷（期初市值＋期間投入／轉入）。單一標的常常是期間中才買，用修正 Dietz 會把短期報酬放大，這裡用比較直覺的算法
        var denom = x.startValue + x.inflow;
        x.returnPct = denom > 0 ? x.total / denom : null;
        ['startValue', 'endValue', 'buys', 'sells', 'transfers', 'realized', 'dividends', 'unrealizedChange', 'weighted'].forEach(function (f) { tot[f] += x[f]; });
        return x;
      });
      var R = function (v) { return FinMoney.round(v, dec); };
      var total = tot.unrealizedChange + tot.realized + tot.dividends;
      var denomAll = tot.startValue + tot.weighted;
      var returnPct = denomAll > 0 ? total / denomAll : null;
      var summary = {
        from: a, to: b, startDate: v0, days: days,
        startValue: R(tot.startValue), endValue: R(tot.endValue), buys: R(tot.buys), sells: R(tot.sells), netInvest: R(tot.buys - tot.sells), transfers: R(tot.transfers),
        realized: R(tot.realized), dividends: R(tot.dividends), unrealizedChange: R(tot.unrealizedChange), total: R(total),
        returnPct: returnPct === null ? null : Math.round(returnPct * 10000) / 10000,
        annualized: annualize(returnPct, days),
      };
      if (!perSymbol) return summary;
      summary.bySymbol = list.filter(function (x) {
        return Math.abs(x.startValue) > 0.5 || Math.abs(x.endValue) > 0.5 || x.buys || x.sells || x.transfers || x.dividends || x.realized;
      }).map(function (x) {
        return {
          symbol: x.symbol, name: (instruments[x.symbol] || {}).name || x.symbol, held: x.endQty > 0,
          startValue: R(x.startValue), endValue: R(x.endValue), buys: R(x.buys), sells: R(x.sells), netInvest: R(x.buys - x.sells), transfers: R(x.transfers),
          realized: R(x.realized), dividends: R(x.dividends), unrealizedChange: R(x.unrealizedChange), total: R(x.total),
          returnPct: x.returnPct === null ? null : Math.round(x.returnPct * 10000) / 10000,
        };
      }).sort(function (p, q) { return q.total - p.total; });
      return summary;
    }

    var from = FinDates.isValid(ctx.from) ? ctx.from : dataStart;
    var to = FinDates.isValid(ctx.to) && ctx.to < today ? ctx.to : today;
    if (from < dataStart) from = dataStart;
    if (from > to) from = to;
    var main = period(from, to, true);
    var bySymbol = main.bySymbol; delete main.bySymbol;
    if (ctx.noMonths) return { base: base, today: today, dataStart: dataStart, summary: main, bySymbol: bySymbol, estimated: estimated, missing: Object.keys(missing).sort() };

    // 每月一覽：從第一個月到今天（跟上面選的期間無關，點長條可以切到那個月）
    var months = [];
    for (var ym = FinDates.ymOf(dataStart); ym <= FinDates.ymOf(today); ym = FinDates.addMonths(ym, 1)) {
      var r = FinDates.monthRange(ym);
      var a = r.from < dataStart ? dataStart : r.from, b = r.to > today ? today : r.to;
      var m = period(a, b, false);
      m.ym = ym;
      months.push(m);
    }
    return {
      base: base, today: today, dataStart: dataStart, summary: main, bySymbol: bySymbol, months: months,
      estimated: estimated, missing: Object.keys(missing).sort(),
    };
  }

  return { build: build, INVEST_TYPES: INVEST_TYPES };
})();

// ==================== core/seed.js ====================
/** 初始資料（第一次「初始化」時寫入）。分類與設定都是預設值，之後可在系統裡自行調整。 */
var FinSeed = (function () {

  var EXPENSE = [
    ['cup', '飲食', '#d99a6c', ['早餐', '午餐', '晚餐', '飲料點心', '聚餐', '生鮮雜貨']],
    ['car', '交通', '#7fa0b8', ['大眾運輸', '計程車', '油資', '停車費', '高鐵台鐵', '保養維修']],
    ['home', '居住', '#b89f7a', ['房租房貸', '水電瓦斯', '管理費', '網路電話', '家具家電', '修繕']],
    ['bag', '購物', '#c98fa5', ['衣物鞋包', '日用品', '3C 電子', '美妝保養']],
    ['controller', '娛樂', '#9b8fc9', ['旅遊', '電影演出', '遊戲訂閱', '運動健身']],
    ['capsule', '醫療保健', '#8fbf97', ['門診', '藥品', '保健食品', '保險費']],
    ['book', '學習', '#6fa8a0', ['書籍', '課程']],
    ['gift', '人情', '#d98a86', ['禮金', '禮物', '孝親']],
    ['card', '金融費用', '#a3a3a3', ['手續費', '利息', '年費']],
    ['receipt', '稅費', '#8f8f7a', ['所得稅', '房屋稅', '牌照燃料稅']],
    ['dots', '其他支出', '#b3a58c', []],
  ];
  var INCOME = [
    ['briefcase', '薪資', '#7fa887', ['薪資', '獎金', '加班費']],
    ['bank', '利息收入', '#8fac97', []],
    ['stars', '其他收入', '#dba86a', ['禮金收入', '退稅', '二手轉售']],
  ];
  var SYSTEM = [['sliders', '餘額調整', '#b3a58c'], ['coin', '股息', '#8fac97']];

  var CURRENCIES = [
    ['TWD', '新台幣', 0, 'TWD'], ['USD', '美元', 2, 'USDTWD'], ['JPY', '日圓', 0, 'JPYTWD'], ['EUR', '歐元', 2, 'EURTWD'],
    ['CNY', '人民幣', 2, 'CNYTWD'], ['HKD', '港幣', 2, 'HKDTWD'], ['KRW', '韓元', 0, 'KRWTWD'],
    ['GBP', '英鎊', 2, 'GBPTWD'], ['AUD', '澳幣', 2, 'AUDTWD'],
  ];

  // 台灣證券市場 2026 年休市日（對照 twse.com.tw 開休市公告、券商春節交易公告核對，之後年度需自行更新或改為排程匯入，見 db-design.md §9）
  var TW_HOLIDAYS_2026 = [
    ['2026-01-01', '元旦', false],
    ['2026-02-12', '農曆春節（僅辦理結算交割作業）', true],
    ['2026-02-13', '農曆春節（僅辦理結算交割作業）', true],
    ['2026-02-16', '農曆春節', false], ['2026-02-17', '農曆春節', false], ['2026-02-18', '農曆春節', false],
    ['2026-02-19', '農曆春節', false], ['2026-02-20', '農曆春節', false],
    ['2026-02-27', '和平紀念日補假', false],
    ['2026-04-03', '兒童節補假', false],
    ['2026-04-06', '民族掃墓節（清明）補假', false],
    ['2026-05-01', '勞動節', false],
    ['2026-06-19', '端午節', false],
    ['2026-09-25', '中秋節', false],
    ['2026-09-28', '教師節', false],
    ['2026-10-09', '國慶日補假', false],
    ['2026-10-26', '台灣光復節補假', false],
    ['2026-12-25', '行憲紀念日', false],
    ['2027-01-01', '元旦（跨年安全邊界）', false],
  ];

  function build(nowStr) {
    var settings = [
      { key: '基準幣別', value: 'TWD', note: '所有金額換算與淨值使用的幣別（第 1 版固定為 TWD）' },
      { key: '資料庫版本', value: String(FinSchema.DB_VERSION), note: '程式用，請勿修改' },
      { key: '成本計算法', value: '平均成本', note: '投資成本計算方式' },
      { key: '月結起始日', value: '1', note: '每月統計從幾號開始' },
      { key: '閒置登出分鐘', value: '60', note: '超過這段時間沒操作就要重新輸入 PIN' },
      { key: '失敗鎖定次數', value: '5', note: 'PIN 連續輸錯幾次就暫時鎖定' },
      { key: '鎖定分鐘', value: '15', note: '鎖定持續多久' },
      { key: '時區', value: 'Asia/Taipei', note: '' },
    ];

    var categories = [], n = 0;
    function id() { n += 1; return 'C' + (n < 10 ? '00' : n < 100 ? '0' : '') + n; }
    function addGroup(type, list) {
      list.forEach(function (g, gi) {
        var pid = id();
        categories.push({ id: pid, type: type, parentId: '', name: g[1], icon: g[0], color: g[2], sort: (gi + 1) * 10, active: true, createdAt: nowStr, updatedAt: nowStr });
        g[3].forEach(function (name, ci) {
          categories.push({ id: id(), type: type, parentId: pid, name: name, icon: '', color: g[2], sort: (ci + 1) * 10, active: true, createdAt: nowStr, updatedAt: nowStr });
        });
      });
    }
    addGroup('支出', EXPENSE);
    addGroup('收入', INCOME);
    SYSTEM.forEach(function (s, i) {
      categories.push({ id: id(), type: '系統', parentId: '', name: s[1], icon: s[0], color: s[2], sort: 900 + i, active: true, createdAt: nowStr, updatedAt: nowStr });
    });

    var instruments = CURRENCIES.map(function (c) {
      var isBase = c[0] === 'TWD';
      return {
        symbol: c[0], name: c[1], type: '法幣', quote: 'TWD', decimals: c[2],
        priceSource: isBase ? '固定值' : 'GOOGLEFINANCE', quoteCode: isBase ? '' : 'CURRENCY:' + c[3], active: true, note: '',
        createdAt: nowStr, updatedAt: nowStr,
      };
    });
    var prices = CURRENCIES.filter(function (c) { return c[0] !== 'TWD'; }).map(function (c) {
      return { symbol: c[0], price: '=GOOGLEFINANCE("CURRENCY:' + c[3] + '")', lastValid: '', quote: 'TWD', updatedAt: '', status: '尚未更新' };
    });

    var options = {};
    FinSchema.OPTION_LISTS.forEach(function (l) { options[l.header] = l.enumKey ? FinSchema.ENUMS[l.enumKey].slice() : []; });

    var holidays = TW_HOLIDAYS_2026.map(function (r) {
      return { market: '台灣', date: r[0], name: r[1], trading: false, settling: r[2], source: '手動' };
    });
    var year = +String(nowStr).slice(0, 4) || 2026;
    [year, year + 1].forEach(function (y) {
      FinUsHolidays.generate(y).forEach(function (r) {
        holidays.push({ market: '美國', date: r.date, name: r.name, trading: false, settling: false, source: '程式產生' });
      });
    });
    holidays.sort(function (a, b) { return a.date < b.date ? -1 : a.date > b.date ? 1 : 0; });

    return { settings: settings, categories: categories, instruments: instruments, prices: prices, options: options, holidays: holidays };
  }

  return { build: build };
})();

// ==================== server/repo.js ====================
/**
 * Sheet 存取層：依 core/schema.js 的欄位定義讀寫，表頭以「中文文字」對應（欄位順序可被手動調整）。
 * 讀取時容忍手動編輯：空白列略過；欄位值不合法的列標記為 _bad 並回報，不讓整個系統壞掉。
 */
var FinClock = { now: function () { return Date.now(); } };

function FinFail(code, message, extra) {
  var e = new Error(message);
  e.finCode = code;
  e.extra = extra || null;
  return e;
}

var FinRepo = (function () {
  var cache = {};
  var ssCache = null;
  // 一次預載的分頁內容 { 分頁名稱: values[][] }，只活在同一次執行裡（見下方 preload）
  var preloaded = null;

  function props() { return PropertiesService.getScriptProperties(); }

  function reset() { cache = {}; ssCache = null; preloaded = null; }
  function invalidate() { cache = {}; preloaded = null; }

  function spreadsheet() {
    if (ssCache) return ssCache;
    var id = props().getProperty('SHEET_ID');
    if (!id) throw FinFail('NOT_INITIALIZED', '尚未初始化：請在試算表的「財務系統」選單執行「第一次設定」');
    ssCache = SpreadsheetApp.openById(id);
    return ssCache;
  }

  function sheetOf(tableKey) {
    var def = FinSchema.TABLES[tableKey];
    var sheet = spreadsheet().getSheetByName(def.sheet);
    if (!sheet) throw FinFail('SCHEMA', '找不到分頁「' + def.sheet + '」，請在「財務系統」選單重新執行「初始化／修復資料表」');
    return sheet;
  }

  // ---------- 欄位值解析 ----------
  function parseCell(v, type) {
    if (type === 'num') {
      if (v === '' || v === null || v === undefined) return { v: null };
      if (typeof v === 'number') return isFinite(v) ? { v: v } : { err: '不是有效數字' };
      var s = String(v).replace(/[,\s]/g, '');
      var n = Number(s);
      return s !== '' && isFinite(n) ? { v: n } : { err: '不是有效數字：「' + String(v) + '」' };
    }
    if (type === 'date') {
      var d = FinDates.fromCell(v);
      return d === null ? { err: '日期格式不正確：「' + String(v) + '」' } : { v: d };
    }
    if (type === 'ts') {
      if (v === null || v === undefined) return { v: '' };
      if (Object.prototype.toString.call(v) === '[object Date]') return { v: isNaN(v.getTime()) ? '' : FinDates.timestamp(v.getTime()) };
      return { v: String(v).trim() };
    }
    if (type === 'bool') {
      if (v === '' || v === null || v === undefined) return { v: true };
      if (typeof v === 'boolean') return { v: v };
      var t = String(v).trim().toUpperCase();
      return { v: !(t === 'FALSE' || t === '否' || t === 'N' || t === 'NO' || t === '0' || t === '停用') };
    }
    if (v === null || v === undefined) return { v: '' };
    if (Object.prototype.toString.call(v) === '[object Date]') return { v: isNaN(v.getTime()) ? '' : FinDates.today(v.getTime()) };
    return { v: String(v).trim() };
  }

  function encodeCell(v, type, allowFormula) {
    if (type === 'num') {
      if (allowFormula && typeof v === 'string' && v.charAt(0) === '=') return v;
      return (v === null || v === undefined || v === '') ? '' : Number(v);
    }
    if (type === 'bool') return v === false ? false : (v === true || v === undefined || v === null || v === '') ? true : !!v;
    return v === null || v === undefined ? '' : String(v);
  }

  function isBlankRow(row) {
    for (var i = 0; i < row.length; i++) if (row[i] !== '' && row[i] !== null && row[i] !== undefined) return false;
    return true;
  }

  function headerIndex(tableKey, headerRow) {
    var def = FinSchema.TABLES[tableKey];
    var header = headerRow.map(function (h) { return String(h === null || h === undefined ? '' : h).trim(); });
    var idx = {}, missing = [];
    def.cols.forEach(function (col) {
      var i = header.indexOf(col.header);
      idx[col.key] = i;
      if (i < 0) missing.push(col.header);
    });
    return { idx: idx, missing: missing, width: header.length };
  }

  /**
   * 舊試算表缺少「後來才加的選填欄位」（schema 標了 autoAdd）時，直接在表頭最右邊補上，不用手動執行「初始化／修復資料表」。
   * 缺的欄位只要有一個不是 autoAdd 就不動（交給呼叫端照舊報「缺少欄位」）。補上之後舊資料在這些欄位都是空白。
   */
  function addAutoColumns(tableKey, h, sheet) {
    if (!h.missing.length) return h;
    var def = FinSchema.TABLES[tableKey];
    var add = def.cols.filter(function (col) { return h.idx[col.key] < 0; });
    if (add.some(function (col) { return !col.autoAdd; })) return h;
    sheet = sheet || sheetOf(tableKey);
    var start = Math.max(h.width, sheet.getLastColumn());
    var need = start + add.length - sheet.getMaxColumns();
    if (need > 0) sheet.insertColumnsAfter(sheet.getMaxColumns(), need);
    sheet.getRange(1, start + 1, 1, add.length).setValues([add.map(function (col) { return col.header; })]);
    add.forEach(function (col, i) { h.idx[col.key] = start + i; });
    h.missing = []; h.width = start + add.length;
    return h;
  }

  // ---------- 一次預載所有常用分頁（Sheets 進階服務 Values.batchGet） ----------
  // 2026-09-24 效能調整：SpreadsheetApp 每張分頁 getSheetByName + getRange().getValues() 都是各自一趟服務呼叫，
  // loadContext 一次要讀 10 幾張分頁，光讀表就好幾秒。改用 Sheets API 的 Values.batchGet 一趟把所有分頁的值拿回來
  // （只拿值不拿格式，回應小、快），同一次執行內 readTable / readOptions 直接用這份，不再逐張呼叫 SpreadsheetApp。
  // 需要在 Apps Script 專案的「服務」加入 Google Sheets API（識別碼 Sheets；appsscript.json 的 enabledAdvancedServices）。
  // 沒加、或 API 呼叫失敗（例如分頁改名），都自動退回原本逐張讀取，功能一樣只是慢。
  // 之後新增「每次請求都會讀」的分頁要記得加進 PRELOAD_TABLES；不加也能用，只是那幾張會逐張讀。
  // 價格歷史也一起預載：首頁（投資收益）、交易頁（月份統計）、投資報表都要用，省一趟讀取
  var PRELOAD_TABLES = ['settings', 'accounts', 'categories', 'instruments', 'transactions', 'prices', 'brokerSettings',
    'holidays', 'cardSettings', 'loanSettings', 'recurring', 'installments', 'priceHistory'];

  function padRows(rows) {
    // getValues() 回的是整齊的矩形（空格為 ''），API 會省略列尾的空格與最後的空白列，這裡補齊
    var width = 0;
    rows.forEach(function (r) { if (r.length > width) width = r.length; });
    return rows.map(function (r) {
      var out = r.map(function (v) { return v === null || v === undefined ? '' : v; });
      while (out.length < width) out.push('');
      return out;
    });
  }

  /** 一次讀完 PRELOAD_TABLES 與「選項」分頁；成功回傳 true，沒有 Sheets 服務或失敗回傳 false（之後逐張讀） */
  function preload() {
    if (preloaded) return true;
    if (typeof Sheets === 'undefined' || !Sheets || !Sheets.Spreadsheets || !Sheets.Spreadsheets.Values) return false;
    var id = props().getProperty('SHEET_ID');
    if (!id) return false;
    var names = PRELOAD_TABLES.map(function (k) { return FinSchema.TABLES[k].sheet; }).concat([FinSchema.OPTIONS_SHEET]);
    try {
      var res = Sheets.Spreadsheets.Values.batchGet(id, {
        ranges: names.map(function (n) { return "'" + String(n).replace(/'/g, "''") + "'"; }),
        valueRenderOption: 'UNFORMATTED_VALUE',   // 數字就是數字、布林就是布林；公式格拿到算出來的值（#N/A 會是字串）
        dateTimeRenderOption: 'FORMATTED_STRING', // 日期格依儲存格格式輸出成字串，parseCell 的 FinDates.fromCell 會統一成 yyyy-MM-dd
      });
      var ranges = (res && res.valueRanges) || [];
      if (ranges.length !== names.length) throw new Error('回傳的範圍數量不符：' + ranges.length + ' / ' + names.length);
      var out = {};
      ranges.forEach(function (vr, i) { out[names[i]] = padRows(vr.values || []); });
      preloaded = out;
      return true;
    } catch (e) {
      try { Logger.log('預載分頁失敗，改為逐張讀取：' + (e && e.message ? e.message : e)); } catch (x) { /* ignore */ }
      preloaded = null;
      return false;
    }
  }
  function preloadedValues(sheetName) {
    return preloaded && Object.prototype.hasOwnProperty.call(preloaded, sheetName) ? preloaded[sheetName] : null;
  }

  // ---------- 讀取 ----------
  function readTable(tableKey) {
    if (cache[tableKey]) return cache[tableKey];
    var def = FinSchema.TABLES[tableKey];
    var values = preloadedValues(def.sheet);
    if (!values) {
      var sheet = sheetOf(tableKey);
      var lastRow = sheet.getLastRow(), lastCol = sheet.getLastColumn();
      if (lastRow < 1 || lastCol < 1) throw FinFail('SCHEMA', '分頁「' + def.sheet + '」沒有表頭，請重新執行初始化');
      values = sheet.getRange(1, 1, lastRow, lastCol).getValues();
    }
    if (!values.length || !values[0].length) throw FinFail('SCHEMA', '分頁「' + def.sheet + '」沒有表頭，請重新執行初始化');
    var h = addAutoColumns(tableKey, headerIndex(tableKey, values[0]));
    if (h.missing.length) throw FinFail('SCHEMA', '分頁「' + def.sheet + '」缺少欄位：' + h.missing.join('、') + '。請執行「初始化／修復資料表」');
    var rows = [], bad = [], seen = {};
    for (var r = 1; r < values.length; r++) {
      var raw = values[r];
      if (isBlankRow(raw)) continue;
      var obj = { _row: r + 1 };
      var problems = [];
      def.cols.forEach(function (col) {
        var p = parseCell(raw[h.idx[col.key]], col.type);
        if (p.err) {
          // 公式欄位（例如現價）算出 #N/A 是正常狀況，視為「沒有價格」，不算資料錯誤
          if (!col.tolerant) problems.push(col.header + '：' + p.err);
          obj[col.key] = col.type === 'num' ? null : '';
        }
        else obj[col.key] = p.v;
      });
      if (def.idKey) {
        var id = obj[def.idKey];
        if (!id) problems.push(FinSchema.colOf(tableKey, def.idKey).header + '是空的');
        else if (seen[id]) problems.push('重複的 ' + FinSchema.colOf(tableKey, def.idKey).header + '：' + id + '（第 ' + seen[id] + ' 列已使用）');
        else seen[id] = r + 1;
      }
      if (problems.length) {
        obj._bad = problems;
        bad.push({ table: def.sheet, row: r + 1, id: def.idKey ? obj[def.idKey] : '', problems: problems });
      }
      rows.push(obj);
    }
    var result = { rows: rows, bad: bad };
    cache[tableKey] = result;
    return result;
  }

  /** 略過有問題（_bad）的列 */
  function goodRows(tableKey) {
    return readTable(tableKey).rows.filter(function (r) { return !r._bad; });
  }

  function findById(tableKey, id) {
    var def = FinSchema.TABLES[tableKey];
    var rows = readTable(tableKey).rows;
    for (var i = 0; i < rows.length; i++) if (rows[i][def.idKey] === id) return rows[i];
    return null;
  }

  function allIds(tableKey) {
    var def = FinSchema.TABLES[tableKey];
    return readTable(tableKey).rows.map(function (r) { return r[def.idKey]; });
  }

  function nextIds(tableKey, count) {
    var def = FinSchema.TABLES[tableKey];
    return FinIds.next(allIds(tableKey), def.idPrefix, def.idWidth, count || 1);
  }

  // ---------- 選項、設定 ----------
  function readOptions() {
    var out = {};
    var cols = {};
    var values = preloadedValues(FinSchema.OPTIONS_SHEET);
    if (!values) {
      var sheet = spreadsheet().getSheetByName(FinSchema.OPTIONS_SHEET);
      if (sheet && sheet.getLastRow() >= 1 && sheet.getLastColumn() >= 1) values = sheet.getRange(1, 1, sheet.getLastRow(), sheet.getLastColumn()).getValues();
    }
    if (values && values.length && values[0].length) {
      for (var c = 0; c < values[0].length; c++) {
        var name = String(values[0][c] || '').trim();
        if (!name) continue;
        cols[name] = [];
        for (var r = 1; r < values.length; r++) {
          var v = String(values[r][c] === null || values[r][c] === undefined ? '' : values[r][c]).trim();
          if (v) cols[name].push(v);
        }
      }
    }
    FinSchema.OPTION_LISTS.forEach(function (l) {
      var list = cols[l.header] || [];
      if (l.enumKey) {
        var canon = FinSchema.ENUMS[l.enumKey];
        var filtered = list.filter(function (v) { return canon.indexOf(v) >= 0; });
        out[l.header] = filtered.length ? filtered : canon.slice();
      } else {
        out[l.header] = list;
      }
    });
    return out;
  }

  function getSettings() {
    var map = {};
    goodRows('settings').forEach(function (r) { map[r.key] = r.value; });
    return map;
  }

  // ---------- 寫入 ----------
  function textColumnRuns(tableKey, idx) {
    var def = FinSchema.TABLES[tableKey];
    var cols = [];
    def.cols.forEach(function (col) {
      if ((col.type === 'text' || col.type === 'date' || col.type === 'ts') && idx[col.key] >= 0) cols.push(idx[col.key] + 1);
    });
    cols.sort(function (a, b) { return a - b; });
    var runs = [];
    cols.forEach(function (c) {
      var last = runs[runs.length - 1];
      if (last && last.end + 1 === c) last.end = c; else runs.push({ start: c, end: c });
    });
    return runs;
  }

  /** 把文字型欄位（含日期、時間戳記）設成純文字格式，避免 Sheets 自動把 '2026-03-04' 轉成日期、把 '=…' 當公式 */
  function applyTextFormats(sheet, tableKey, idx, startRow, numRows) {
    textColumnRuns(tableKey, idx).forEach(function (run) {
      sheet.getRange(startRow, run.start, numRows, run.end - run.start + 1).setNumberFormat('@');
    });
  }

  function ensureCapacity(sheet, tableKey, idx, lastNeeded) {
    var max = sheet.getMaxRows();
    if (lastNeeded > max) {
      var add = Math.max(lastNeeded - max, 200);
      sheet.insertRowsAfter(max, add);
      applyTextFormats(sheet, tableKey, idx, max + 1, add);
    }
  }

  function append(tableKey, objs, opts) {
    if (!objs.length) return [];
    var allowFormula = !!(opts && opts.allowFormulas);
    var def = FinSchema.TABLES[tableKey];
    var sheet = sheetOf(tableKey);
    var width = sheet.getLastColumn();
    var h = addAutoColumns(tableKey, headerIndex(tableKey, sheet.getRange(1, 1, 1, width).getValues()[0]), sheet);
    if (h.missing.length) throw FinFail('SCHEMA', '分頁「' + def.sheet + '」缺少欄位：' + h.missing.join('、'));
    var start = Math.max(sheet.getLastRow(), 1) + 1;
    ensureCapacity(sheet, tableKey, h.idx, start + objs.length - 1);
    var rows = objs.map(function (o) {
      var row = [];
      for (var i = 0; i < h.width; i++) row.push('');
      def.cols.forEach(function (col) { row[h.idx[col.key]] = encodeCell(o[col.key], col.type, allowFormula); });
      return row;
    });
    sheet.getRange(start, 1, rows.length, h.width).setValues(rows);
    invalidate();
    return objs.map(function (o, i) { return start + i; });
  }

  /** 只更新 patch 裡有的欄位（保留其他欄位與你自己加的欄位） */
  function updateRow(tableKey, rowNumber, patch) {
    var def = FinSchema.TABLES[tableKey];
    var sheet = sheetOf(tableKey);
    var h = addAutoColumns(tableKey, headerIndex(tableKey, sheet.getRange(1, 1, 1, sheet.getLastColumn()).getValues()[0]), sheet);
    var keys = Object.keys(patch).filter(function (k) { return h.idx[k] !== undefined && h.idx[k] >= 0; });
    if (!keys.length) return;
    var min = 1e9, max = -1;
    keys.forEach(function (k) { if (h.idx[k] < min) min = h.idx[k]; if (h.idx[k] > max) max = h.idx[k]; });
    var range = sheet.getRange(rowNumber, min + 1, 1, max - min + 1);
    var cur = range.getValues()[0];
    keys.forEach(function (k) { cur[h.idx[k] - min] = encodeCell(patch[k], FinSchema.colOf(tableKey, k).type); });
    range.setValues([cur]);
    invalidate();
  }

  /** 刪掉一整列（目前只給「刪除定期範本」用；刪除前呼叫端要自己檢查沒有其他資料引用它） */
  function deleteRow(tableKey, rowNumber) {
    if (!(rowNumber > 1)) throw new Error('不能刪除標題列');
    sheetOf(tableKey).deleteRow(rowNumber);
    invalidate();
  }

  /** 單一儲存格寫入（用於不能覆蓋公式的欄位，例如價格表的「現價」旁邊的欄位） */
  function setCells(tableKey, rowNumber, patch, opts) {
    var allowFormula = !!(opts && opts.allowFormulas);
    var sheet = sheetOf(tableKey);
    var h = addAutoColumns(tableKey, headerIndex(tableKey, sheet.getRange(1, 1, 1, sheet.getLastColumn()).getValues()[0]), sheet);
    Object.keys(patch).forEach(function (k) {
      if (h.idx[k] === undefined || h.idx[k] < 0) return;
      sheet.getRange(rowNumber, h.idx[k] + 1).setValue(encodeCell(patch[k], FinSchema.colOf(tableKey, k).type, allowFormula));
    });
    invalidate();
  }

  function withLock(fn) {
    var lock = LockService.getScriptLock();
    try { lock.waitLock(20000); } catch (e) { throw FinFail('BUSY', '系統忙碌中，請稍後再試'); }
    try {
      invalidate();
      return fn();
    } finally {
      lock.releaseLock();
    }
  }

  function audit(action, tableKey, refId, summary, device) {
    try {
      append('auditLog', [{ at: FinDates.timestamp(FinClock.now()), action: action, table: FinSchema.TABLES[tableKey].sheet, refId: refId || '', summary: summary || '', device: device || '' }]);
    } catch (e) {
      // 稽核紀錄失敗不應讓主要操作失敗
    }
  }

  /** 試算表網址：直接由 SHEET_ID 組出來，不用 openById 多跑一趟（bootstrap 每次都會回傳這個） */
  function sheetUrl() {
    try { var id = props().getProperty('SHEET_ID'); return id ? 'https://docs.google.com/spreadsheets/d/' + id + '/edit' : ''; } catch (e) { return ''; }
  }

  return {
    reset: reset, invalidate: invalidate, preload: preload, PRELOAD_TABLES: PRELOAD_TABLES, spreadsheet: spreadsheet, sheetOf: sheetOf, readTable: readTable, goodRows: goodRows,
    findById: findById, allIds: allIds, nextIds: nextIds, readOptions: readOptions, getSettings: getSettings, append: append,
    updateRow: updateRow, deleteRow: deleteRow, setCells: setCells, withLock: withLock, audit: audit, headerIndex: headerIndex,
    applyTextFormats: applyTextFormats, sheetUrl: sheetUrl, encodeCell: encodeCell, parseCell: parseCell,
  };
})();

// ==================== server/auth.js ====================
/**
 * 登入與工作階段：
 *  - 裝置授權碼（每台裝置一組，可個別撤銷）+ PIN，兩者都只存「加鹽雜湊」在 Script Properties
 *  - 授權碼正確但 PIN 錯誤才計入失敗次數（5 次鎖定 15 分鐘）。授權碼錯誤不計次，
 *    這樣不知道授權碼的人無法靠亂試把你鎖在門外。
 *  - 工作階段碼 = 裝置ID.發出時間.到期時間.效期.HMAC簽章；每次請求後若剩餘不到一半效期就自動續期
 */
var FinAuth = (function () {
  var DEVICES_KEY = 'DEVICES', PIN_KEY = 'PIN', HMAC_KEY = 'HMAC_KEY';
  var TOKEN_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // 去掉容易看錯的 I O 0 1
  var MIN_PIN_LENGTH = 6;

  function props() { return PropertiesService.getScriptProperties(); }

  function toHex(bytes) {
    var out = '';
    for (var i = 0; i < bytes.length; i++) {
      var b = bytes[i] & 0xff; // Apps Script 回傳有號位元組
      out += (b < 16 ? '0' : '') + b.toString(16);
    }
    return out;
  }
  function sha256Hex(str) { return toHex(Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, str)); }
  function hmacHex(message, key) { return toHex(Utilities.computeHmacSha256Signature(message, key)); }

  function constEq(a, b) {
    a = String(a); b = String(b);
    var diff = a.length === b.length ? 0 : 1;
    var n = Math.max(a.length, b.length);
    for (var i = 0; i < n; i++) diff |= (a.charCodeAt(i) || 0) ^ (b.charCodeAt(i) || 0);
    return diff === 0;
  }

  function randomHex(n) {
    var out = '';
    while (out.length < n) out += Utilities.getUuid().replace(/-/g, '');
    return out.slice(0, n);
  }

  function generateToken() {
    var hex = randomHex(64), chars = '';
    for (var i = 0; i < 20; i++) chars += TOKEN_ALPHABET.charAt(parseInt(hex.substr(i * 2, 2), 16) & 31);
    return chars.replace(/(.{5})(?=.)/g, '$1-'); // XXXXX-XXXXX-XXXXX-XXXXX
  }
  function normalizeToken(t) { return String(t || '').toUpperCase().replace(/[^A-Z0-9]/g, ''); }

  function loadDevices() {
    var raw = props().getProperty(DEVICES_KEY);
    if (!raw) return [];
    try { return JSON.parse(raw); } catch (e) { return []; }
  }
  function saveDevices(list) { props().setProperty(DEVICES_KEY, JSON.stringify(list)); }

  function hmacKey() {
    var k = props().getProperty(HMAC_KEY);
    if (!k) throw FinFail('NOT_INITIALIZED', '尚未初始化：請執行「第一次設定」');
    return k;
  }

  // ---------- 設定（選單使用） ----------
  function addDevice(name) {
    name = String(name || '').trim().slice(0, 30) || '未命名裝置';
    var list = loadDevices();
    var max = 0;
    list.forEach(function (d) { var n = parseInt(String(d.id).slice(1), 10); if (n > max) max = n; });
    var token = generateToken();
    var salt = randomHex(16);
    var dev = { id: 'D' + (max + 1), name: name, salt: salt, hash: sha256Hex(salt + ':' + normalizeToken(token)), createdAt: FinDates.timestamp(FinClock.now()) };
    list.push(dev);
    saveDevices(list);
    return { id: dev.id, name: dev.name, token: token };
  }
  function listDevices() {
    return loadDevices().map(function (d) { return { id: d.id, name: d.name, createdAt: d.createdAt }; });
  }
  function revokeDevice(id) {
    var list = loadDevices();
    var next = list.filter(function (d) { return d.id !== id; });
    if (next.length === list.length) return false;
    saveDevices(next);
    return true;
  }
  function pinPolicyError(pin) {
    pin = String(pin || '');
    if (pin.length < MIN_PIN_LENGTH) return 'PIN 至少要 ' + MIN_PIN_LENGTH + ' 碼';
    if (/^(.)\1+$/.test(pin)) return 'PIN 不能全部是同一個字元';
    return '';
  }
  function setPin(pin) {
    var bad = pinPolicyError(pin);
    if (bad) throw FinFail('WEAK_PIN', bad);
    var salt = randomHex(16);
    props().setProperty(PIN_KEY, JSON.stringify({ salt: salt, hash: sha256Hex(salt + ':' + String(pin)) }));
  }
  function hasPin() { return !!props().getProperty(PIN_KEY); }
  function checkPin(pin) {
    var raw = props().getProperty(PIN_KEY);
    if (!raw) return false;
    var rec = JSON.parse(raw);
    return constEq(sha256Hex(rec.salt + ':' + String(pin === null || pin === undefined ? '' : pin)), rec.hash);
  }
  function signOutAll() { props().setProperty(HMAC_KEY, randomHex(48)); }

  // ---------- 登入 ----------
  function numSetting(settings, key, def, min, max) {
    var n = Number(settings && settings[key]);
    if (!isFinite(n) || n <= 0) n = def;
    return Math.min(max, Math.max(min, n));
  }

  function issueSession(device, ttlMs, nowMs) {
    var payload = [device.id, nowMs, nowMs + ttlMs, ttlMs].join('.');
    return payload + '.' + hmacHex(payload, hmacKey());
  }

  function login(token, pin, settings, ttlMinutes) {
    var now = FinClock.now();
    var tok = normalizeToken(token);
    var match = null;
    loadDevices().forEach(function (d) {
      if (constEq(sha256Hex(d.salt + ':' + tok), d.hash)) match = d;
    });
    if (!match) {
      Utilities.sleep(700); // 拖慢亂猜
      throw FinFail('AUTH_FAILED', '授權碼或 PIN 錯誤');
    }
    var cache = CacheService.getScriptCache();
    var maxFails = numSetting(settings, '失敗鎖定次數', 5, 3, 20);
    var lockSec = numSetting(settings, '鎖定分鐘', 15, 1, 360) * 60;
    var lockKey = 'lock:' + match.id, failKey = 'fail:' + match.id;
    var until = Number(cache.get(lockKey) || 0);
    if (until > now) {
      var wait = Math.ceil((until - now) / 60000);
      throw FinFail('LOCKED', '嘗試次數過多，請 ' + wait + ' 分鐘後再試', { retryAfterSec: Math.ceil((until - now) / 1000) });
    }
    if (!hasPin()) throw FinFail('NOT_INITIALIZED', 'PIN 尚未設定：請在試算表選單執行「設定或變更 PIN」');
    if (!checkPin(pin)) {
      var fails = Number(cache.get(failKey) || 0) + 1;
      if (fails >= maxFails) {
        cache.put(lockKey, String(now + lockSec * 1000), lockSec);
        cache.remove(failKey);
        throw FinFail('LOCKED', '輸入錯誤次數過多，已鎖定 ' + Math.round(lockSec / 60) + ' 分鐘', { retryAfterSec: lockSec });
      }
      cache.put(failKey, String(fails), lockSec);
      throw FinFail('AUTH_FAILED', '授權碼或 PIN 錯誤（還可以再試 ' + (maxFails - fails) + ' 次）', { remaining: maxFails - fails });
    }
    cache.remove(failKey);
    // 閒置多久要重新登入：這台裝置有指定（設定頁選的）就用它，否則用試算表「設定」的「閒置登出分鐘」；最短 5 分鐘、最長 30 天
    var ttlMs = numSetting(ttlMinutes > 0 ? { v: ttlMinutes } : settings, ttlMinutes > 0 ? 'v' : '閒置登出分鐘', 60, 5, MAX_TTL_MIN) * 60000;
    return { session: issueSession(match, ttlMs, now), device: { id: match.id, name: match.name }, ttlMinutes: Math.round(ttlMs / 60000) };
  }

  var MAX_TTL_MIN = 30 * 24 * 60;
  /** 已登入的裝置改「閒置多久要重新登入」：用同一台裝置的身分換發一張新效期的工作階段碼 */
  function reissue(sess, ttlMinutes, nowMs, settings) {
    var ttlMs = numSetting(ttlMinutes > 0 ? { v: ttlMinutes } : settings, ttlMinutes > 0 ? 'v' : '閒置登出分鐘', 60, 5, MAX_TTL_MIN) * 60000;
    return { session: issueSession({ id: sess.deviceId }, ttlMs, nowMs), ttlMinutes: Math.round(ttlMs / 60000) };
  }

  /** 驗證工作階段碼，回傳 {deviceId, deviceName, ttlMs, expMs}；失敗丟出 AUTH_REQUIRED */
  function verifySession(session, nowMs) {
    var fail = function () { return FinFail('AUTH_REQUIRED', '登入已過期，請重新登入'); };
    if (!session || typeof session !== 'string') throw fail();
    var parts = session.split('.');
    if (parts.length !== 5) throw fail();
    var payload = parts.slice(0, 4).join('.');
    var key;
    try { key = hmacKey(); } catch (e) { throw fail(); }
    if (!constEq(hmacHex(payload, key), parts[4])) throw fail();
    var exp = Number(parts[2]), ttl = Number(parts[3]);
    if (!(exp > nowMs)) throw fail();
    var dev = null;
    loadDevices().forEach(function (d) { if (d.id === parts[0]) dev = d; });
    if (!dev) throw fail(); // 裝置已被撤銷
    return { deviceId: dev.id, deviceName: dev.name, ttlMs: ttl, expMs: exp };
  }

  /** 剩餘不到一半效期就換發新的（滑動視窗） */
  function refreshIfNeeded(sess, nowMs) {
    if (sess.expMs - nowMs >= sess.ttlMs / 2) return null;
    return issueSession({ id: sess.deviceId }, sess.ttlMs, nowMs);
  }

  return {
    addDevice: addDevice, listDevices: listDevices, revokeDevice: revokeDevice, setPin: setPin, hasPin: hasPin, checkPin: checkPin,
    pinPolicyError: pinPolicyError, signOutAll: signOutAll, login: login, reissue: reissue, verifySession: verifySession, refreshIfNeeded: refreshIfNeeded, MAX_TTL_MIN: MAX_TTL_MIN,
    randomHex: randomHex, generateToken: generateToken, constEq: constEq, MIN_PIN_LENGTH: MIN_PIN_LENGTH,
  };
})();

// ==================== server/mail.js ====================
/**
 * 提醒信：內容組成（純函式、可測試）與實際寄送（呼叫 MailApp，隔開來以便測試不必真的寄信）。
 * 收件人固定是這個 Apps Script 的擁有者（Session.getEffectiveUser()），不需要另外設定信箱。
 */
var FinMail = (function () {
  // ---------- 內容組成（純函式）----------
  function fundingReminder(items) {
    // items: [{templateName, accountName, dueDate, amount, symbol}]
    var lines = items.map(function (it) {
      return '・' + it.templateName + '　' + it.accountName + '　預計 ' + it.amount + ' ' + it.symbol + '（' + it.dueDate + ' 扣款）';
    });
    return {
      subject: '［財務系統］資金備妥提醒（' + items.length + ' 筆）',
      body: '以下定期扣款即將到期，請在扣款日前備妥款項：\n\n' + lines.join('\n') + '\n\n（此信由財務系統排程自動寄出）',
    };
  }

  function manualOrderToday(item) {
    // item: {templateName, accountName, symbol, amount}
    return {
      subject: '［財務系統］今天該買 ' + item.symbol + ' 了',
      body: '定期範本「' + item.templateName + '」今天到期，請自行到券商下單：\n\n' +
        '標的：' + item.symbol + '\n預計金額：' + item.amount + '\n帳戶：' + item.accountName + '\n\n' +
        '買完之後，請到「財務管理」App 的「待確認」把實際成交結果填進去（成交日、股數、金額、手續費），交割日會依成交日自動算出。\n\n（此信由財務系統排程自動寄出）',
    };
  }

  function settlementReminder(items) {
    // items: [{accountName, settleDate, amount, symbol, side}]  side: '買入'扣款 / '賣出'入帳
    var lines = items.map(function (it) {
      return '・' + it.accountName + '　' + it.settleDate + ' ' + (it.side === '買入' ? '將扣款' : '將入帳') + ' ' + it.amount + ' ' + it.symbol;
    });
    return {
      subject: '［財務系統］交割款提醒（' + items.length + ' 筆）',
      body: '以下交易明天辦理交割，請留意帳戶款項：\n\n' + lines.join('\n') + '\n\n（此信由財務系統排程自動寄出）',
    };
  }

  function stalePending(items) {
    // items: [{templateName, plannedDate, days}]
    var lines = items.map(function (it) {
      return '・' + it.templateName + '　預定日 ' + it.plannedDate + '　已經待確認 ' + it.days + ' 天';
    });
    return {
      subject: '［財務系統］有 ' + items.length + ' 筆待確認放了好幾天了',
      body: '以下定期交易已經產生「待確認」一段時間，請記得到 App 確認或略過：\n\n' + lines.join('\n') + '\n\n（此信由財務系統排程自動寄出）',
    };
  }

  function cardDueReminder(items) {
    // items: [{accountName, dueDate, amount, symbol}]
    var lines = items.map(function (it) {
      return '・' + it.accountName + '　' + it.dueDate + ' 到期，待繳 ' + it.amount + ' ' + it.symbol;
    });
    return {
      subject: '［財務系統］信用卡繳款日將近（' + items.length + ' 筆）',
      body: '以下信用卡帳單即將到期：\n\n' + lines.join('\n') + '\n\n（此信由財務系統排程自動寄出）',
    };
  }

  function shortfallReminder(items) {
    // items: [{accountName, shortDate, shortfall, symbol, firstItem}]
    var lines = items.map(function (it) {
      return '・' + it.accountName + '　' + it.shortDate + ' 起可能不足，還差約 ' + it.shortfall + ' ' + it.symbol + (it.firstItem ? '（' + it.firstItem + '）' : '');
    });
    return {
      subject: '［財務系統］帳戶餘額可能不夠扣款（' + items.length + ' 個帳戶）',
      body: '依未來扣款日曆試算，以下帳戶的餘額可能不夠接下來的扣款，請提早轉入款項：\n\n' + lines.join('\n') + '\n\n可以到「財務管理」App 首頁的「未來扣款日曆」看明細。\n\n（此信由財務系統排程自動寄出）',
    };
  }

  function dividendDetected(items) {
    // items: [{symbol, name, exDate, payDate, net, accountName}]
    var lines = items.map(function (it) {
      return '・' + it.symbol + (it.name ? ' ' + it.name : '') + '　除息日 ' + it.exDate + '　預估 ' + it.net + ' 元入 ' + it.accountName + '（預估 ' + it.payDate + ' 發放）';
    });
    return {
      subject: '［財務系統］偵測到股息（' + items.length + ' 筆）',
      body: '以下持股今天除息，系統已經產生「待確認」的股息：\n\n' + lines.join('\n') + '\n\n等股息實際入帳後，到「財務管理」App 的「定期 → 待確認」按確認就好；實收金額不一樣的話直接改成實際收到的。\n\n（此信由財務系統排程自動寄出）',
    };
  }

  // ---------- 實際寄送 ----------
  function send(subject, body) {
    try {
      var to = Session.getEffectiveUser().getEmail();
      if (!to) return false;
      MailApp.sendEmail(to, subject, body);
      return true;
    } catch (e) {
      try { Logger.log('寄信失敗：' + (e && e.message)); } catch (x) { /* ignore */ }
      return false;
    }
  }

  function sendIfAny(items, builder) {
    if (!items || !items.length) return false;
    var m = builder(items);
    return send(m.subject, m.body);
  }

  return {
    fundingReminder: fundingReminder, manualOrderToday: manualOrderToday, settlementReminder: settlementReminder,
    stalePending: stalePending, cardDueReminder: cardDueReminder, shortfallReminder: shortfallReminder, dividendDetected: dividendDetected, send: send, sendIfAny: sendIfAny,
  };
})();

// ==================== server/webpush.js ====================
/**
 * 網頁推播（Web Push）用的 VAPID 簽章（RFC 8292）。
 * Apps Script 沒有 WebCrypto，所以 P-256 橢圓曲線與 ECDSA 用 BigInt 自己算（V8 執行環境支援）；
 * HMAC / SHA-256 用 Utilities。簽章用 RFC 6979 的「決定性 k」，不需要亂數來源。
 * 推播本身不帶內容（省掉 RFC 8291 的加密）：手機收到推播後由 service worker 自己向後端拿當天的待辦摘要。
 * 金鑰只產生一次，存在 Script Properties（VAPID_KEYS）；換金鑰的話所有裝置都要重新訂閱。
 */
var FinWebPush = (function () {
  var P = BigInt('0xFFFFFFFF00000001000000000000000000000000FFFFFFFFFFFFFFFFFFFFFFFF');
  var A = P - BigInt(3);
  var B = BigInt('0x5AC635D8AA3A93E7B3EBBD55769886BC651D06B0CC53B0F63BCE3C3E27D2604B');
  var N = BigInt('0xFFFFFFFF00000000FFFFFFFFFFFFFFFFBCE6FAADA7179E84F3B9CAC2FC632551');
  var GX = BigInt('0x6B17D1F2E12C4247F8BCE6E563A440F277037D812DEB33A0F4A13945D898C296');
  var GY = BigInt('0x4FE342E2FE1A7F9B8EE7EB4A7C0F9E162BCE33576B315ECECBB6406837BF51F5');
  var ZERO = BigInt(0), ONE = BigInt(1), TWO = BigInt(2), THREE = BigInt(3), FOUR = BigInt(4), EIGHT = BigInt(8);
  var KEYS_PROP = 'VAPID_KEYS';

  // ---------- 位元組／編碼 ----------
  function mod(a, m) { var r = a % m; return r < ZERO ? r + m : r; }
  function modPow(b, e, m) {
    var r = ONE; b = mod(b, m);
    while (e > ZERO) { if (e & ONE) r = (r * b) % m; e >>= ONE; b = (b * b) % m; }
    return r;
  }
  function modInv(a, m) { return modPow(mod(a, m), m - TWO, m); } // m 是質數（費馬小定理）
  function bytesToBig(bytes) { var h = ''; for (var i = 0; i < bytes.length; i++) { var b = bytes[i] & 0xff; h += (b < 16 ? '0' : '') + b.toString(16); } return BigInt('0x' + (h || '0')); }
  function bigToBytes(x, len) {
    var h = x.toString(16); while (h.length < len * 2) h = '0' + h;
    var out = []; for (var i = 0; i < len; i++) out.push(parseInt(h.substr(i * 2, 2), 16));
    return out;
  }
  function signed(bytes) { return bytes.map(function (b) { b = b & 0xff; return b > 127 ? b - 256 : b; }); } // Apps Script 的 Byte[] 是有號的
  function unsigned(bytes) { var out = []; for (var i = 0; i < bytes.length; i++) out.push(bytes[i] & 0xff); return out; }
  function utf8(str) { return unsigned(Utilities.newBlob(str).getBytes()); }
  function sha256(bytes) { return unsigned(Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, signed(bytes))); }
  function hmac(key, msg) { return unsigned(Utilities.computeHmacSha256Signature(signed(msg), signed(key))); }
  function b64url(bytes) { return Utilities.base64EncodeWebSafe(signed(bytes)).replace(/=+$/, ''); }
  function b64urlDecode(str) { var s = String(str || '').replace(/-/g, '+').replace(/_/g, '/'); while (s.length % 4) s += '='; return unsigned(Utilities.base64Decode(s)); }
  function hex(bytes) { var h = ''; for (var i = 0; i < bytes.length; i++) { var b = bytes[i] & 0xff; h += (b < 16 ? '0' : '') + b.toString(16); } return h; }
  function fromHex(h) { var out = []; for (var i = 0; i < h.length; i += 2) out.push(parseInt(h.substr(i, 2), 16)); return out; }

  // ---------- P-256 點運算（Jacobian 座標，最後才做一次反元素）----------
  function jDouble(p) {
    if (p[2] === ZERO) return p;
    var X = p[0], Y = p[1], Z = p[2];
    var S = mod(FOUR * X * Y * Y, P);
    var Z2 = Z * Z, M = mod(THREE * X * X + A * Z2 * Z2, P);
    var X2 = mod(M * M - TWO * S, P);
    var Y2 = mod(M * (S - X2) - EIGHT * Y * Y * Y * Y, P);
    var Z3 = mod(TWO * Y * Z, P);
    return [X2, Y2, Z3];
  }
  function jAdd(p, q) {
    if (p[2] === ZERO) return q;
    if (q[2] === ZERO) return p;
    var Z1Z1 = p[2] * p[2], Z2Z2 = q[2] * q[2];
    var U1 = mod(p[0] * Z2Z2, P), U2 = mod(q[0] * Z1Z1, P);
    var S1 = mod(p[1] * q[2] * Z2Z2, P), S2 = mod(q[1] * p[2] * Z1Z1, P);
    if (U1 === U2) { if (S1 !== S2) return [ZERO, ONE, ZERO]; return jDouble(p); }
    var H = mod(U2 - U1, P), R = mod(S2 - S1, P);
    var HH = H * H, HHH = HH * H;
    var X3 = mod(R * R - HHH - TWO * U1 * HH, P);
    var Y3 = mod(R * (U1 * HH - X3) - S1 * HHH, P);
    var Z3 = mod(H * p[2] * q[2], P);
    return [X3, Y3, Z3];
  }
  function jMul(k, pt) {
    var r = [ZERO, ONE, ZERO], q = pt;
    while (k > ZERO) { if (k & ONE) r = jAdd(r, q); q = jDouble(q); k >>= ONE; }
    return r;
  }
  function toAffine(p) {
    if (p[2] === ZERO) return null;
    var zi = modInv(p[2], P), zi2 = zi * zi;
    return { x: mod(p[0] * zi2, P), y: mod(p[1] * zi2 * zi, P) };
  }
  function pubFromPriv(d) { return toAffine(jMul(d, [GX, GY, ONE])); }

  // ---------- ECDSA（RFC 6979 決定性 k）----------
  function deterministicK(d, h1) {
    var x = bigToBytes(d, 32);
    var V = [], K = [];
    for (var i = 0; i < 32; i++) { V.push(1); K.push(0); }
    K = hmac(K, V.concat([0], x, h1)); V = hmac(K, V);
    K = hmac(K, V.concat([1], x, h1)); V = hmac(K, V);
    for (var tries = 0; tries < 100; tries++) {
      V = hmac(K, V);
      var k = bytesToBig(V);
      if (k >= ONE && k < N) return k;
      K = hmac(K, V.concat([0])); V = hmac(K, V);
    }
    throw new Error('無法產生簽章用的 k');
  }
  /** 回傳 64 位元組 r‖s（JWT ES256 用的格式） */
  function sign(msgBytes, dHex) {
    var d = BigInt('0x' + dHex);
    var h1 = sha256(msgBytes);
    var z = bytesToBig(h1);
    for (var attempt = 0; attempt < 10; attempt++) {
      var k = deterministicK(d, attempt ? sha256(h1.concat([attempt])) : h1);
      var pt = toAffine(jMul(k, [GX, GY, ONE]));
      var r = mod(pt.x, N);
      if (r === ZERO) continue;
      var s = mod(modInv(k, N) * (z + r * d), N);
      if (s === ZERO) continue;
      if (s > N / TWO) s = N - s; // 低 s，各家驗證器都接受
      return bigToBytes(r, 32).concat(bigToBytes(s, 32));
    }
    throw new Error('簽章失敗');
  }

  // ---------- VAPID 金鑰 ----------
  function generateKeys() {
    // 熵：幾個 UUID（Java SecureRandom）＋時間，雜湊後取 256 位元；再縮到 [1, n-1]
    var seed = Utilities.getUuid() + Utilities.getUuid() + Utilities.getUuid() + Utilities.getUuid() + Date.now();
    var d = mod(bytesToBig(sha256(utf8(seed))), N - ONE) + ONE;
    var pub = pubFromPriv(d);
    return { d: hex(bigToBytes(d, 32)), x: hex(bigToBytes(pub.x, 32)), y: hex(bigToBytes(pub.y, 32)) };
  }
  function loadKeys() {
    var props = PropertiesService.getScriptProperties();
    var raw = props.getProperty(KEYS_PROP);
    if (raw) { try { var k = JSON.parse(raw); if (k && k.d && k.x && k.y) return k; } catch (e) { /* 重新產生 */ } }
    var keys = generateKeys();
    props.setProperty(KEYS_PROP, JSON.stringify(keys));
    return keys;
  }
  /** 給前端 pushManager.subscribe 用的 applicationServerKey（未壓縮公鑰 65 位元組，base64url） */
  function publicKey(keys) { keys = keys || loadKeys(); return b64url([4].concat(fromHex(keys.x), fromHex(keys.y))); }

  // ---------- VAPID 授權標頭 ----------
  function originOf(url) { var m = /^(https?:\/\/[^/]+)/.exec(String(url || '')); return m ? m[1] : ''; }
  function subject() {
    try { var email = Session.getEffectiveUser().getEmail(); if (email) return 'mailto:' + email; } catch (e) { /* 沒有權限就用網址 */ }
    return 'https://github.com/finance-web';
  }
  function jwt(audience, nowMs, keys) {
    keys = keys || loadKeys();
    var header = b64url(utf8(JSON.stringify({ typ: 'JWT', alg: 'ES256' })));
    var claims = b64url(utf8(JSON.stringify({ aud: audience, exp: Math.floor(nowMs / 1000) + 12 * 3600, sub: subject() })));
    var signingInput = header + '.' + claims;
    return signingInput + '.' + b64url(sign(utf8(signingInput), keys.d));
  }
  function authorization(endpoint, nowMs, keys) {
    keys = keys || loadKeys();
    return 'vapid t=' + jwt(originOf(endpoint), nowMs, keys) + ', k=' + publicKey(keys);
  }

  /**
   * 送一則「沒有內容」的推播（手機端會自己去拿摘要）。回傳 { code, ok, gone }：gone＝訂閱已失效（404／410），呼叫端應移除。
   * 需要 appsscript.json 的 script.external_request 權限。
   */
  function send(subscription, nowMs, opts) {
    opts = opts || {};
    var res = UrlFetchApp.fetch(subscription.endpoint, {
      method: 'post', payload: '', muteHttpExceptions: true,
      headers: { Authorization: authorization(subscription.endpoint, nowMs), TTL: String(opts.ttl || 86400), Urgency: opts.urgency || 'normal' },
    });
    var code = res.getResponseCode();
    return { code: code, ok: code >= 200 && code < 300, gone: code === 404 || code === 410, body: code >= 300 ? String(res.getContentText() || '').slice(0, 200) : '' };
  }

  return { sign: sign, pubFromPriv: pubFromPriv, generateKeys: generateKeys, loadKeys: loadKeys, publicKey: publicKey, jwt: jwt, authorization: authorization, send: send,
    b64url: b64url, b64urlDecode: b64urlDecode, sha256: sha256, utf8: utf8, hex: hex, bigToBytes: bigToBytes, KEYS_PROP: KEYS_PROP };
})();

// ==================== server/push.js ====================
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

// ==================== server/wblink.js ====================
/**
 * 工作台連結（唯讀）：讓「個人工作台」的後端讀「現在要處理」的待辦摘要（總覽的財務待辦卡、早上推播用），
 *  以及訂閱清單（訂閱的正本在財務的「定期」，工作台的訂閱頁、付款提醒都改讀這份）。
 *  - 金鑰只顯示一次（試算表選單「工作台連結：產生金鑰」），這裡只存雜湊在 Script Properties（WB_LINK_HASH）；
 *    重新產生＝舊金鑰立刻失效；「停用」＝刪掉雜湊，工作台就讀不到了。
 *  - 只開放讀待辦摘要（workbenchTodo）和訂閱清單（workbenchSubscriptions），不能寫入、也讀不到其他資料。
 */
var FinWbLink = (function () {
  var HASH_PROP = 'WB_LINK_HASH', AT_PROP = 'WB_LINK_AT';
  function props() { return PropertiesService.getScriptProperties(); }
  function toHex(bytes) { var out = ''; for (var i = 0; i < bytes.length; i++) { var b = bytes[i] & 0xff; out += (b < 16 ? '0' : '') + b.toString(16); } return out; }
  function sha256Hex(str) { return toHex(Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, str)); }
  function randomHex(n) { var out = ''; while (out.length < n) out += Utilities.getUuid().replace(/-/g, ''); return out.slice(0, n); }
  function constEq(a, b) {
    a = String(a); b = String(b);
    var diff = a.length === b.length ? 0 : 1, n = Math.max(a.length, b.length);
    for (var i = 0; i < n; i++) diff |= (a.charCodeAt(i) || 0) ^ (b.charCodeAt(i) || 0);
    return diff === 0;
  }

  /** 產生新金鑰（舊的立刻失效）；回傳金鑰本身，只有這一次看得到 */
  function generate(nowMs) {
    var key = randomHex(48);
    props().setProperty(HASH_PROP, sha256Hex(key));
    props().setProperty(AT_PROP, FinDates.timestamp(nowMs));
    return key;
  }
  function disable() { props().deleteProperty(HASH_PROP); props().deleteProperty(AT_PROP); }
  function status() { var at = props().getProperty(AT_PROP); return { enabled: !!props().getProperty(HASH_PROP), createdAt: at || '' }; }
  function check(key) {
    var h = props().getProperty(HASH_PROP);
    key = String(key || '');
    if (!h || !/^[a-f0-9]{48}$/.test(key)) return false;
    return constEq(sha256Hex(key), h);
  }
  return { generate: generate, disable: disable, status: status, check: check, HASH_PROP: HASH_PROP };
})();

// ==================== server/api.js ====================
/**
 * API：所有請求走 POST { action, params, session }；回應 { ok, data, session? } 或 { ok:false, error:{code,message,details?} }。
 * 除了 login / ping，其他操作都要有效的工作階段碼。寫入操作一律加鎖，並記錄到「異動紀錄」。
 */
var FinApi = (function () {
  var MAX_PAGE = 500;

  function ts(ms) { return FinDates.timestamp(ms); }
  function str(v) { return v === null || v === undefined ? '' : String(v).trim(); }

  function pub(row) {
    var o = {};
    Object.keys(row).forEach(function (k) { if (k.charAt(0) !== '_') o[k] = row[k]; });
    return o;
  }
  function mapBy(rows, key) {
    var m = {};
    rows.forEach(function (r) { m[r[key]] = r; });
    return m;
  }
  function bySort(a, b) {
    var sa = a.sort === null ? 1e9 : a.sort, sb = b.sort === null ? 1e9 : b.sort;
    if (sa !== sb) return sa - sb;
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  }

  // ---------- 載入主檔與交易 ----------
  function loadContext(now) {
    FinRepo.preload(); // 一趟把常用分頁都讀回來（沒有 Sheets 服務時自動逐張讀）
    var settings = FinRepo.getSettings();
    var instrumentRows = FinRepo.goodRows('instruments');
    var instruments = mapBy(instrumentRows, 'symbol');
    var accountRows = FinRepo.goodRows('accounts').sort(bySort);
    var categoryRows = FinRepo.goodRows('categories').sort(bySort);
    var txAll = FinRepo.readTable('transactions');
    var txRows = txAll.rows.filter(function (r) { return !r._bad; });
    var prices = {}, priceInfo = {};
    FinRepo.goodRows('prices').forEach(function (r) {
      var p = r.price > 0 ? r.price : (r.lastValid > 0 ? r.lastValid : null);
      if (p !== null) prices[r.symbol] = p;
      // 狀態：現價公式有值 → 正常；沒有但排程用櫃買中心收盤價更新過（狀態欄是「正常」）→ 也算正常；其餘沿用舊值／缺價格
      var status = r.price > 0 ? '正常' : (r.lastValid > 0 ? (r.status === '正常' ? '正常' : '沿用舊值') : '缺價格');
      priceInfo[r.symbol] = { price: p, status: status, updatedAt: r.updatedAt };
    });
    var base = settings['基準幣別'] || 'TWD';
    var brokerRows = FinRepo.goodRows('brokerSettings');
    var holidayRows = FinRepo.goodRows('holidays');
    var cardRows = FinRepo.goodRows('cardSettings');
    var loanRows = FinRepo.goodRows('loanSettings');
    return {
      now: now, today: FinDates.today(now), base: base, settings: settings, instruments: instruments, instrumentRows: instrumentRows,
      accountRows: accountRows, accounts: mapBy(accountRows, 'id'), categoryRows: categoryRows, categories: mapBy(categoryRows, 'id'),
      txRows: txRows, txById: mapBy(txRows, 'id'), prices: prices, priceInfo: priceInfo,
      brokerRows: brokerRows, brokerByAccount: mapBy(brokerRows, 'accountId'), holidayRows: holidayRows,
      cardRows: cardRows, cardByAccount: mapBy(cardRows, 'accountId'), loanRows: loanRows, loanByAccount: mapBy(loanRows, 'accountId'),
      bad: [].concat(FinRepo.readTable('accounts').bad, FinRepo.readTable('categories').bad, FinRepo.readTable('instruments').bad,
        txAll.bad, FinRepo.readTable('prices').bad, FinRepo.readTable('brokerSettings').bad, FinRepo.readTable('holidays').bad,
        FinRepo.readTable('cardSettings').bad, FinRepo.readTable('loanSettings').bad, FinRepo.readTable('recurring').bad),
      recurringRows: FinRepo.goodRows('recurring'),
      installmentRows: safeRows('installments'),
    };
  }

  /** 新增的資料表在「初始化／修復資料表」之前還不存在：讀不到就當作沒有資料，不讓整個系統壞掉 */
  function safeRows(tableKey) {
    try { return FinRepo.goodRows(tableKey); } catch (e) { if (e && e.finCode === 'SCHEMA') return []; throw e; }
  }

  /** 所有分期展開成每期（依各卡自己的結帳日）；同一次請求只算一次 */
  function installmentSchedules(c) {
    if (c.__instSched) return c.__instSched;
    var out = [];
    (c.installmentRows || []).forEach(function (r) {
      var t = c.txById[r.txId];
      if (!t) return;
      var cs = c.cardByAccount[t.srcAccount];
      var acct = c.accounts[t.srcAccount];
      if (!cs || !acct || acct.type !== '信用卡') return;
      var inst = c.instruments[t.srcSymbol];
      var s = FinCreditCard.expandInstallment(r, t, cs.statementDay, inst ? inst.decimals : 0, FinMoney.billingDecimals(t.srcSymbol, inst ? inst.decimals : 0));
      if (s) { s.row = r; s.tx = t; out.push(s); }
    });
    c.__instSched = out;
    return out;
  }

  /** 某張卡在某個結帳週期的消費：一般消費（排除分期原始交易）＋輪到這期的分期金額 */
  function memberSpend(c, accountId, symbol, decimals, period) {
    var sched = installmentSchedules(c).filter(function (s) { return s.accountId === accountId && s.symbol === symbol; });
    var excl = {}; sched.forEach(function (s) { excl[s.txId] = true; });
    var units = FinMoney.toUnits(FinCreditCard.periodSpend(c.txRows, accountId, symbol, decimals, period, excl), decimals);
    sched.forEach(function (s) { s.periods.forEach(function (p) { if (p.closeDate === period.end) units += p.units; }); });
    return FinMoney.fromUnits(units, decimals);
  }

  /** 分期清單（給畫面用）：每筆的期數進度、這期是第幾期、之後還有多少沒出帳 */
  function installmentList(c, asOf) {
    return installmentSchedules(c).map(function (s) {
      var cs = c.cardByAccount[s.accountId];
      var curEnd = FinCreditCard.periodContaining(cs.statementDay, asOf || c.today).end;
      var cur = s.periods.filter(function (p) { return p.closeDate === curEnd; });
      var billed = s.periods.filter(function (p) { return p.closeDate < curEnd; }).length;
      var remaining = 0; s.periods.forEach(function (p) { if (p.closeDate > curEnd) remaining += p.units; });
      var inst = c.instruments[s.symbol];
      var t = s.tx, cat = c.categories[t.categoryId];
      var done = billed >= s.terms;
      return {
        id: s.id, txId: s.txId, accountId: s.accountId, symbol: s.symbol, date: t.date,
        name: t.merchant || t.note || (cat ? cat.name : '分期消費'), total: s.total, terms: s.terms,
        perAmount: s.periods.length > 1 ? s.periods[1].amount : s.periods[0].amount, firstAmount: s.periods[0].amount,
        currentPeriods: cur.map(function (p) { return p.n; }), currentAmount: FinMoney.fromUnits(cur.reduce(function (a, p) { return a + p.units; }, 0), inst ? inst.decimals : 0),
        billedCount: billed, remaining: FinMoney.fromUnits(remaining, inst ? inst.decimals : 0),
        lastCloseDate: s.periods[s.periods.length - 1].closeDate, payoffDate: s.row.payoffDate || '', remainderOn: s.row.remainderOn || '首期',
        status: s.row.payoffDate ? (done ? '已提前清償' : '提前清償中') : (done ? '已完成' : '進行中'), updatedAt: s.row.updatedAt,
      };
    });
  }

  function validationCtx(c, existing) {
    return { accounts: c.accounts, categories: c.categories, instruments: c.instruments, transactions: c.txById, prices: c.prices, base: c.base, today: c.today, existing: existing || null };
  }

  function computeAll(c) {
    var bal = FinLedger.computeBalances(c.txRows, c.instruments, { asOf: c.today });
    var list = FinLedger.balanceList(bal.units, c.instruments);
    var nw = FinValuation.netWorth(list, { instruments: c.instruments, prices: c.prices, accounts: c.accounts, base: c.base });
    var pending = FinLedger.pendingSettlement(c.txRows, c.instruments, c.today);
    return { balances: list, netWorth: nw, ledgerIssues: bal.issues, pending: pending };
  }

  /** 價格歷史（'日期|代號' → 收盤價）；只在「用外幣現金買賣」或外幣股息時才需要，都用台幣交割就不讀，少讀一張分頁。同一次請求只讀一次 */
  function priceHistoryMap(c) {
    if (c.__priceHistory) return c.__priceHistory;
    var need = c.txRows.some(function (t) {
      return (t.type === '買入' && t.srcSymbol && t.srcSymbol !== c.base) || (t.type === '賣出' && t.dstSymbol && t.dstSymbol !== c.base) ||
        (t.type === '股息' && t.dstSymbol && t.dstSymbol !== c.base);
    });
    var map = {};
    if (need) FinRepo.goodRows('priceHistory').forEach(function (r) { map[r.date + '|' + r.symbol] = r.close; });
    c.__priceHistory = map;
    return map;
  }
  /** 持倉計算（含已實現損益、股息），價格歷史用來估外幣交割的台幣成本；跟投資頁同一套算法 */
  function holdingsWithHistory(c, asOf) {
    return FinHoldings.computeHoldings(c.txRows, c.instruments, { base: c.base, asOf: asOf || c.today, prices: c.prices, priceHistory: priceHistoryMap(c) });
  }

  /**
   * 投資收益（首頁月份卡片）：這個月與今年累計的「股息（實收）」與「已實現損益（賣出扣掉成本、手續費、稅）」，換算基準幣別。
   * 不算進一般的收入／支出（那邊只看薪資與日常花費）；未實現損益看投資頁。
   */
  /**
   * 股息專區（投資頁「股息」）：某一年收到的股息（實收，換算基準幣別）——合計、每月、依標的（含目前持股的成本殖利率與市值殖利率），
   * 加上「股息行事曆」：還沒入帳的待確認股息、已記住但還沒到除息日的公告（用目前持股估）、股息定期範本的下一次。
   * 殖利率＝那一年實收股息 ÷ 現在的持有成本（或市值）；資料從開始記帳那天起，當年度不滿一年時畫面會註明。
   */
  var INVEST_TX_TYPES = ['買入', '賣出', '股息', '股數調整'];

  /**
   * 已實現分析（投資頁「已實現」）：每一筆賣出的損益（跟持倉頁、券商一致：賣出淨收入－平均成本）、報酬率、持有天數，
   * 以及期間統計：筆數、勝率、合計、平均報酬率（成本加權）、平均持有天數、最賺／最賠、依標的、每月。
   * 持有天數用「賣出時部位的買進日加權平均」估（平均成本法不知道賣的是哪一批）；
   * 部位裡有補登／開帳的持股時，買進日只能算到補登那天，標 approx 讓畫面註明「至少」。
   */
  function realizedReport(c, from, to) {
    var h = holdingsWithHistory(c, c.today);
    var dec = c.instruments[c.base] ? c.instruments[c.base].decimals : 0;
    var ph = priceHistoryMap(c);
    var realizedById = {};
    h.realized.forEach(function (r) { realizedById[r.txId] = r; });
    var dayNum = function (d) { return Math.round(Date.UTC(+d.slice(0, 4), +d.slice(5, 7) - 1, +d.slice(8, 10)) / 86400000); };
    var isOpening = function (t) { return /補登|開帳/.test(String(t.note || '')); };
    // 走一遍所有買賣，維持每個部位的「股數加權平均買進日」
    var pos = {};
    var rows = c.txRows.filter(function (t) { return t.status === '有效' && (t.type === '買入' || t.type === '賣出' || t.type === '股數調整'); })
      .slice().sort(function (a, b) { return a.date !== b.date ? (a.date < b.date ? -1 : 1) : (a.id < b.id ? -1 : 1); });
    var trades = [];
    rows.forEach(function (t) {
      if (t.type === '買入') {
        var k = t.dstAccount + '|' + t.dstSymbol;
        var p = pos[k] || (pos[k] = { qty: 0, avgDay: 0, opening: false });
        var q = Number(t.dstQty) || 0;
        if (q > 0) { p.avgDay = (p.avgDay * p.qty + dayNum(t.date) * q) / (p.qty + q); p.qty += q; }
        if (isOpening(t)) p.opening = true;
      } else if (t.type === '股數調整' && t.dstAccount && t.dstSymbol && Number(t.dstQty) > 0) {
        var k2 = t.dstAccount + '|' + t.dstSymbol;
        var p2 = pos[k2] || (pos[k2] = { qty: 0, avgDay: 0, opening: false });
        var q2 = Number(t.dstQty);
        p2.avgDay = (p2.avgDay * p2.qty + dayNum(t.date) * q2) / (p2.qty + q2); p2.qty += q2; p2.opening = true;
      } else if (t.type === '股數調整' && t.srcAccount && t.srcSymbol && Number(t.srcQty) > 0) {
        var p3 = pos[t.srcAccount + '|' + t.srcSymbol]; if (p3) p3.qty = Math.max(0, p3.qty - Number(t.srcQty));
      } else if (t.type === '賣出') {
        var k4 = t.srcAccount + '|' + t.srcSymbol;
        var p4 = pos[k4] || (pos[k4] = { qty: 0, avgDay: 0, opening: false });
        var r = realizedById[t.id];
        var proceedsBase = (t.dstSymbol === c.base) ? (Number(t.dstQty) || 0)
          : (ph[t.date + '|' + t.dstSymbol] > 0 ? (Number(t.dstQty) || 0) * ph[t.date + '|' + t.dstSymbol]
            : (function () { var up = FinValuation.unitPrice(t.dstSymbol, c.instruments, c.prices, c.base, 0); return up === null ? null : (Number(t.dstQty) || 0) * up; })());
        var holdingDays = p4.qty > 0 ? Math.max(0, Math.round(dayNum(t.date) - p4.avgDay)) : null;
        var inst = c.instruments[t.srcSymbol];
        var realized = r && r.realizedBase !== null ? FinMoney.round(r.realizedBase, dec) : null;
        var cost = r ? FinMoney.round(r.removedBase, dec) : null;
        trades.push({
          txId: t.id, date: t.date, accountId: t.srcAccount, accountName: (c.accounts[t.srcAccount] || {}).name || t.srcAccount,
          symbol: t.srcSymbol, name: inst ? inst.name : t.srcSymbol, qty: Number(t.srcQty) || 0,
          price: Number(t.amount) > 0 && Number(t.srcQty) > 0 ? Number(t.amount) / Number(t.srcQty) : null, quote: inst ? (inst.quote || c.base) : c.base,
          proceeds: proceedsBase === null ? null : FinMoney.round(proceedsBase, dec), cost: cost, realized: realized,
          returnPct: realized !== null && cost > 0 ? realized / cost : null,
          holdingDays: holdingDays, approx: p4.opening, estimated: !!(r && r.estimated), note: t.note || '',
        });
        p4.qty = Math.max(0, p4.qty - (Number(t.srcQty) || 0));
        if (p4.qty === 0) { p4.avgDay = 0; p4.opening = false; }
      }
    });
    var all = trades.slice();
    var inRange = trades.filter(function (x) { return (!from || x.date >= from) && (!to || x.date <= to); });
    var sum = { count: 0, wins: 0, losses: 0, flat: 0, realized: 0, cost: 0, proceeds: 0, days: 0, daysCount: 0, approx: false, estimated: false };
    var bySym = {}, byMonth = {};
    var best = null, worst = null;
    inRange.forEach(function (x) {
      sum.count++;
      if (x.realized === null) { sum.estimated = true; return; }
      if (x.realized > 0) sum.wins++; else if (x.realized < 0) sum.losses++; else sum.flat++;
      sum.realized += x.realized; sum.cost += x.cost || 0; sum.proceeds += x.proceeds || 0;
      if (x.holdingDays !== null) { sum.days += x.holdingDays; sum.daysCount++; }
      if (x.approx) sum.approx = true; if (x.estimated) sum.estimated = true;
      if (!best || x.realized > best.realized) best = x;
      if (!worst || x.realized < worst.realized) worst = x;
      var s = bySym[x.symbol] || (bySym[x.symbol] = { symbol: x.symbol, name: x.name, count: 0, wins: 0, realized: 0, cost: 0, qty: 0 });
      s.count++; if (x.realized > 0) s.wins++; s.realized += x.realized; s.cost += x.cost || 0; s.qty += x.qty;
      var ym = x.date.slice(0, 7);
      var mm = byMonth[ym] || (byMonth[ym] = { ym: ym, count: 0, realized: 0 });
      mm.count++; mm.realized += x.realized;
    });
    var bySymbol = Object.keys(bySym).map(function (k) { var s = bySym[k]; s.realized = FinMoney.round(s.realized, dec); s.cost = FinMoney.round(s.cost, dec); s.returnPct = s.cost > 0 ? s.realized / s.cost : null; return s; });
    bySymbol.sort(function (a, b) { return b.realized - a.realized; });
    var months = Object.keys(byMonth).sort().map(function (k) { var m = byMonth[k]; m.realized = FinMoney.round(m.realized, dec); return m; });
    inRange.sort(function (a, b) { return a.date < b.date ? 1 : a.date > b.date ? -1 : (a.txId < b.txId ? 1 : -1); });
    var firstDate = all.length ? all.reduce(function (m, x) { return x.date < m ? x.date : m; }, all[0].date) : '';
    return {
      base: c.base, today: c.today, from: from || '', to: to || '', firstTrade: firstDate, totalTrades: all.length,
      summary: {
        count: sum.count, wins: sum.wins, losses: sum.losses, flat: sum.flat, winRate: sum.wins + sum.losses > 0 ? sum.wins / (sum.wins + sum.losses) : null,
        realized: FinMoney.round(sum.realized, dec), cost: FinMoney.round(sum.cost, dec), proceeds: FinMoney.round(sum.proceeds, dec),
        returnPct: sum.cost > 0 ? sum.realized / sum.cost : null, avgHoldingDays: sum.daysCount ? Math.round(sum.days / sum.daysCount) : null,
        approx: sum.approx, estimated: sum.estimated,
        best: best ? { txId: best.txId, symbol: best.symbol, name: best.name, date: best.date, realized: best.realized, returnPct: best.returnPct } : null,
        worst: worst && worst !== best ? { txId: worst.txId, symbol: worst.symbol, name: worst.name, date: worst.date, realized: worst.realized, returnPct: worst.returnPct } : null,
      },
      trades: inRange, bySymbol: bySymbol, months: months,
    };
  }

  function dividendReport(c, year) {
    var h = holdingsWithHistory(c, c.today);
    var ph = priceHistoryMap(c);
    var dec = c.instruments[c.base] ? c.instruments[c.base].decimals : 0;
    var estimated = false;
    function toBase(d, field) {
      var v = Number(d[field]) || 0;
      if (!v || d.symbol === c.base) return v;
      var hp = ph[d.date + '|' + d.symbol];
      if (hp && hp > 0) return v * hp;
      var up = FinValuation.unitPrice(d.symbol, c.instruments, c.prices, c.base, 0);
      estimated = true;
      return up === null ? 0 : v * up;
    }
    var yearsSet = {};
    h.dividends.forEach(function (d) { yearsSet[d.date.slice(0, 4)] = true; });
    var years = Object.keys(yearsSet).sort();
    if (!year || !/^\d{4}$/.test(year)) year = c.today.slice(0, 4);
    var months = [];
    for (var m = 1; m <= 12; m++) months.push({ ym: year + '-' + (m < 10 ? '0' : '') + m, net: 0, count: 0 });
    var total = { net: 0, gross: 0, tax: 0, fee: 0, count: 0 };
    var bySym = {};
    var firstDate = '';
    c.txRows.forEach(function (t) { if (t.status === '有效' && INVEST_TX_TYPES.indexOf(t.type) >= 0 && t.date && (!firstDate || t.date < firstDate)) firstDate = t.date; });
    h.dividends.forEach(function (d) {
      if (d.date.slice(0, 4) !== year) return;
      var net = toBase(d, 'net'), gross = toBase(d, 'gross'), tax = toBase(d, 'tax'), fee = toBase(d, 'fee');
      total.net += net; total.gross += gross; total.tax += tax; total.fee += fee; total.count++;
      var mi = Number(d.date.slice(5, 7)) - 1;
      months[mi].net += net; months[mi].count++;
      var sym = d.relatedSymbol || '';
      if (!bySym[sym]) bySym[sym] = { symbol: sym, name: (c.instruments[sym] || {}).name || sym, net: 0, gross: 0, tax: 0, fee: 0, count: 0, items: [], lastDate: '' };
      var s = bySym[sym];
      s.net += net; s.gross += gross; s.tax += tax; s.fee += fee; s.count++;
      if (d.date > s.lastDate) s.lastDate = d.date;
      s.items.push({ txId: d.txId, date: d.date, accountId: d.accountId, net: FinMoney.round(net, dec), gross: FinMoney.round(gross, dec), tax: FinMoney.round(tax, dec), fee: FinMoney.round(fee, dec), symbol: d.symbol, netNative: d.net });
    });
    // 目前持股（同標的跨帳戶加總）：成本與市值，算殖利率
    var valued = FinHoldings.valuePositions(h.positions, c.instruments, c.prices, c.base);
    var posBySym = {};
    valued.forEach(function (v) {
      if (!posBySym[v.symbol]) posBySym[v.symbol] = { qty: 0, costBase: 0, mvBase: 0, missing: false };
      var ps = posBySym[v.symbol];
      ps.qty += v.qty; ps.costBase += v.costBase || 0;
      if (v.missing) ps.missing = true; else ps.mvBase += v.mvBase || 0;
    });
    var bySymbol = Object.keys(bySym).map(function (k) {
      var s = bySym[k], ps = posBySym[k];
      s.net = FinMoney.round(s.net, dec); s.gross = FinMoney.round(s.gross, dec); s.tax = FinMoney.round(s.tax, dec); s.fee = FinMoney.round(s.fee, dec);
      s.items.sort(function (a, b) { return a.date < b.date ? 1 : a.date > b.date ? -1 : 0; });
      s.qty = ps ? ps.qty : 0;
      s.costBase = ps ? FinMoney.round(ps.costBase, dec) : 0;
      s.mvBase = ps && !ps.missing ? FinMoney.round(ps.mvBase, dec) : null;
      s.yieldOnCost = ps && ps.costBase > 0 ? s.net / ps.costBase : null;
      s.yieldOnMv = ps && !ps.missing && ps.mvBase > 0 ? s.net / ps.mvBase : null;
      s.held = !!(ps && ps.qty > 0);
      return s;
    });
    bySymbol.sort(function (a, b) { return b.net - a.net; });
    months.forEach(function (mm) { mm.net = FinMoney.round(mm.net, dec); });
    // 行事曆：待確認的股息、記住的公告、股息定期範本的下一次
    var upcoming = [];
    c.txRows.forEach(function (t) {
      if (t.status !== '待確認' || t.type !== '股息') return;
      var inst = c.instruments[t.relatedSymbol];
      upcoming.push({ kind: '待確認', txId: t.id, symbol: t.relatedSymbol || '', name: inst ? inst.name : (t.relatedSymbol || ''), exDate: t.plannedDate || '', payDate: t.date,
        net: t.dstQty, symbolCash: t.dstSymbol || c.base, accountId: t.dstAccount, accountName: (c.accounts[t.dstAccount] || {}).name || '', auto: !t.recurringId && /^自動股息/.test(t.note || ''),
        payConfirmed: String(t.note || '').indexOf('發放日已確認') >= 0 });
    });
    var pendingKeys = {};
    upcoming.forEach(function (u) { pendingKeys[u.symbol + '|' + u.exDate] = true; });
    try {
      FinDividends.upcoming(c).forEach(function (a) {
        if (pendingKeys[a.symbol + '|' + a.exDate]) return;
        upcoming.push({ kind: a.announced ? '已公告' : '預告', symbol: a.symbol, name: a.name, exDate: a.exDate, payDate: a.payDate, payConfirmed: !!a.payConfirmed, cash: a.cash, shares: a.shares, net: a.net, gross: a.gross, symbolCash: c.base });
      });
    } catch (e) { /* 讀不到公告暫存就不列 */ }
    var nextMap = recurringNext(c);
    c.recurringRows.forEach(function (tpl) {
      if (!tpl.active || tpl.type !== '股息') return;
      var nx = nextMap[tpl.id];
      if (!nx || nx.pending) return;
      var sym = tpl.srcSymbol || '';
      var est = nx.estimate || null;
      upcoming.push({ kind: '定期', recurringId: tpl.id, symbol: sym, name: (c.instruments[sym] || {}).name || tpl.name, exDate: '', payDate: nx.date, net: nx.amount, symbolCash: nx.symbol || c.base, templateName: tpl.name,
        estPerShare: est ? est.perShare : null, estShares: est ? est.shares : null, estFrom: est ? est.lastDate : '', estApprox: !!(est && est.approx) });
    });
    upcoming.sort(function (a, b) { var da = a.payDate || a.exDate, db = b.payDate || b.exDate; return da < db ? -1 : da > db ? 1 : 0; });
    return {
      year: year, years: years, base: c.base, today: c.today, dataStart: firstDate,
      total: { net: FinMoney.round(total.net, dec), gross: FinMoney.round(total.gross, dec), tax: FinMoney.round(total.tax, dec), fee: FinMoney.round(total.fee, dec), count: total.count },
      months: months, bySymbol: bySymbol, upcoming: upcoming, estimated: estimated,
    };
  }

  function investIncome(c, ym) {
    var h = holdingsWithHistory(c, c.today);
    var ph = priceHistoryMap(c);
    var dec = c.instruments[c.base] ? c.instruments[c.base].decimals : 0;
    var year = ym.slice(0, 4);
    var m = { dividends: 0, realized: 0 }, y = { dividends: 0, realized: 0 }, estimated = false;
    function divBase(d) {
      if (d.symbol === c.base) return d.net || 0;
      var hp = ph[d.date + '|' + d.symbol];
      if (hp && hp > 0) return (d.net || 0) * hp;
      var up = FinValuation.unitPrice(d.symbol, c.instruments, c.prices, c.base, 0);
      estimated = true;
      return up === null ? 0 : (d.net || 0) * up;
    }
    h.dividends.forEach(function (d) {
      if (d.date.slice(0, 4) !== year) return;
      var v = divBase(d);
      y.dividends += v; if (d.date.slice(0, 7) === ym) m.dividends += v;
    });
    h.realized.forEach(function (r) {
      if (r.date.slice(0, 4) !== year || r.realizedBase === null) return;
      if (r.estimated) estimated = true;
      y.realized += r.realizedBase; if (r.date.slice(0, 7) === ym) m.realized += r.realizedBase;
    });
    function fin(o) {
      var d = FinMoney.round(o.dividends, dec), r = FinMoney.round(o.realized, dec);
      return { dividends: d, realized: r, total: FinMoney.round(d + r, dec) };
    }
    return { ym: ym, year: year, month: fin(m), ytd: fin(y), estimated: estimated };
  }

  /**
   * 資產配置：把「正的」餘額依類別與幣別分組（負的是負債，另外依帳戶類型列出）。
   * 類別：台幣現金與存款／台股／海外股票／加密貨幣／外幣現金／應收與代墊／其他（點數等）。
   * 幣別：股票用計價幣別（VOO 算美金），加密貨幣自成一組。金額四捨五入到整數元。
   */
  var ALLOC_CLASS = [['twdCash', '台幣現金與存款'], ['twStock', '台股'], ['usStock', '海外股票'], ['crypto', '加密貨幣'], ['fxCash', '外幣現金'], ['receivable', '應收與代墊'], ['other', '其他']];
  function allocation(c, nw) {
    var cls = {}, cur = {}, liab = {}, assets = 0, liabilities = 0;
    function add(map, key, itemId, label, v, extra) {
      var g = map[key] || (map[key] = { value: 0, items: {} });
      g.value += v;
      var it = g.items[itemId] || (g.items[itemId] = Object.assign({ id: itemId, label: label, value: 0 }, extra || {}));
      it.value += v;
    }
    nw.rows.forEach(function (r) {
      if (r.value === null || r.value === undefined || !r.value) return;
      var acct = c.accounts[r.accountId], at = acct ? acct.type : '', an = acct ? acct.name : r.accountId;
      var v = r.value;
      if (v < 0) {
        liabilities += -v;
        add(liab, (at === '信用卡' || at === '貸款' || at === '應付') ? at : '其他', r.accountId, an, -v);
        return;
      }
      assets += v;
      var inst = c.instruments[r.symbol] || {}, it = inst.type || '', quote = inst.quote || c.base;
      var isShare = it === '台股' || it === '美股' || it === 'ETF';
      var instLabel = r.symbol + (inst.name && inst.name !== r.symbol ? ' ' + inst.name : '');
      // 類別
      if (at === '應收') add(cls, 'receivable', r.accountId, an, v);
      else if (it === '法幣') add(cls, r.symbol === c.base ? 'twdCash' : 'fxCash', r.accountId + '|' + r.symbol, r.symbol === c.base ? an : an + '（' + r.symbol + '）', v);
      else if (it === '加密') add(cls, 'crypto', r.symbol, instLabel, v, { symbol: r.symbol });
      else if (isShare) add(cls, quote === c.base ? 'twStock' : 'usStock', r.symbol, instLabel, v, { symbol: r.symbol });
      else add(cls, 'other', r.accountId + '|' + r.symbol, an, v);
      // 幣別
      var ck = it === '加密' ? 'CRYPTO' : it === '法幣' ? r.symbol : quote;
      var ckLabel = ck === 'CRYPTO' ? '加密貨幣' : ((c.instruments[ck] && c.instruments[ck].name) || ck);
      add(cur, ck, isShare || it === '加密' ? r.symbol : r.accountId + '|' + r.symbol, isShare || it === '加密' ? instLabel : (ck === r.symbol ? an : an + '（' + r.symbol + '）'), v);
      cur[ck].label = ckLabel;
    });
    function out(g) {
      var items = Object.keys(g.items).map(function (k) { var x = g.items[k]; x.value = Math.round(x.value); return x; })
        .filter(function (x) { return x.value; }).sort(function (a, b) { return b.value - a.value; });
      return { value: Math.round(g.value), items: items };
    }
    var byClass = ALLOC_CLASS.filter(function (k) { return cls[k[0]]; }).map(function (k) { return Object.assign({ key: k[0], label: k[1] }, out(cls[k[0]])); });
    var curOrder = Object.keys(cur).sort(function (a, b) {
      var rank = function (k) { return k === c.base ? 0 : k === 'USD' ? 1 : k === 'JPY' ? 2 : k === 'CRYPTO' ? 3 : 4; };
      return rank(a) - rank(b) || cur[b].value - cur[a].value;
    });
    var byCurrency = curOrder.map(function (k) { return Object.assign({ key: k, label: cur[k].label }, out(cur[k])); });
    var byLiability = ['信用卡', '貸款', '應付', '其他'].filter(function (k) { return liab[k]; }).map(function (k) { return Object.assign({ key: k, label: k }, out(liab[k])); });
    // 單一持股／幣最大的一檔（看集中度）
    var top = null;
    byClass.forEach(function (g) {
      if (g.key !== 'twStock' && g.key !== 'usStock' && g.key !== 'crypto') return;
      g.items.forEach(function (x) { if (!top || x.value > top.value) top = { symbol: x.symbol, label: x.label, value: x.value }; });
    });
    return { base: c.base, assets: Math.round(assets), liabilities: Math.round(liabilities), byClass: byClass, byCurrency: byCurrency, byLiability: byLiability, top: top, missing: nw.missing };
  }

  function failValidation(res) {
    var first = res.errors.length ? res.errors[0].message : '資料不正確';
    return FinFail('VALIDATION', first, { errors: res.errors, warnings: res.warnings });
  }

  function holidaySetOf(c) {
    if (!c.__holidaySet) c.__holidaySet = FinDates.buildHolidaySet(c.holidayRows);
    return c.__holidaySet;
  }
  function marketsForAccount(c, accountId) {
    var bs = c.brokerByAccount[accountId];
    return bs && bs.calendar === '台灣+美國' ? ['台灣', '美國'] : ['台灣'];
  }

  /** 這筆待確認為什麼不能「一次確認多筆」（要逐筆填）；可以就回空字串。只收金額、日期都不用再填的：收入、支出、轉帳（含貸款本金＋利息） */
  function batchBlock(c, t, tpl) {
    if (['收入', '支出', '轉帳'].indexOf(t.type) < 0) return '股息、買賣、換匯要填實際金額';
    if (!(Number(t.srcAccount ? t.srcQty : t.dstQty) > 0)) return '還沒有金額';
    if (t.date > c.today) return '日期還沒到';
    if (tpl && !tpl._bad && FinRecurring.usesMonthEstimates(tpl)) return '每個月金額不同';
    if (tpl && !tpl._bad && FinRecurring.isActualAnchored(tpl)) return '要填實際付款日';
    return '';
  }

  /** 「待確認」清單，附上範本名稱／執行方式；手動下單的買入範本另外算「建議金額」（見 core/recurring.js 的設計說明） */
  function pendingConfirmations(c) {
    var tplById = mapBy(c.recurringRows, 'id');
    var list = c.txRows.filter(function (t) { return t.status === '待確認'; }).map(function (t) {
      var tpl = tplById[t.recurringId];
      var o = pub(t);
      o.templateName = tpl ? tpl.name : '';
      o.mode = tpl ? tpl.mode : '';
      o.anchor = tpl ? (tpl.anchor || '') : '';
      if (tpl && t.type === '收入' && tpl.confirmTransferTo && c.accounts[tpl.confirmTransferTo]) o.confirmTransferTo = tpl.confirmTransferTo; // 確認時會連帶記一筆轉帳到這個帳戶
      o.batchable = !batchBlock(c, t, tpl);
      if (tpl && FinRecurring.isActualAnchored(tpl)) { o.intervalDays = FinRecurring.intervalDays(tpl); o.intervalLabel = FinRecurring.intervalLabel(tpl); }
      if (t.type === '股息') {
        var di = c.instruments[t.relatedSymbol];
        o.relatedName = di ? di.name : '';
        if (!tpl) { o.templateName = '股息　' + t.relatedSymbol + (di ? ' ' + di.name : ''); o.mode = '自動偵測'; o.autoDividend = true; }
      }
      if (tpl && tpl.mode === '手動下單' && t.type === '買入' && t.dstSymbol && t.srcQty) {
        var cur = c.prices[t.dstSymbol];
        var ref = referencePriceFor(c, t.dstAccount, t.dstSymbol);
        if (ref && cur) o.suggested = FinRecurring.suggestedAmount(t.srcQty, ref, cur);
      }
      return o;
    });
    list.sort(function (a, b) { return a.date < b.date ? -1 : a.date > b.date ? 1 : 0; });
    return list;
  }

  /** 建議金額用的基準價：有部位就用平均成本，沒有就用近 20 個交易日均價；都沒有回傳 null（畫面上就不顯示建議） */
  function referencePriceFor(c, accountId, symbol) {
    // 同一次請求內只算一次持倉（待確認清單裡每一筆手動下單都會來查）
    if (!c.__holdings) c.__holdings = FinHoldings.computeHoldings(c.txRows, c.instruments, { base: c.base, asOf: c.today, prices: c.prices });
    var h = c.__holdings;
    var pos = h.positions.filter(function (p) { return p.accountId === accountId && p.symbol === symbol; })[0];
    if (pos && pos.qty > 0 && pos.costNative) return pos.costNative / pos.qty;
    var rows = FinRepo.goodRows('priceHistory').filter(function (r) { return r.symbol === symbol; }).sort(function (a, b) { return a.date < b.date ? -1 : 1; });
    var last = rows.slice(-20);
    if (!last.length) return null;
    var sum = 0; last.forEach(function (r) { sum += r.close; });
    return sum / last.length;
  }

  function summarizeTx(t) {
    var leg = t.srcAccount ? (t.srcAccount + ' ' + t.srcQty + ' ' + t.srcSymbol) : '';
    var leg2 = t.dstAccount ? (t.dstAccount + ' ' + t.dstQty + ' ' + t.dstSymbol) : '';
    return t.date + ' ' + t.type + ' ' + [leg && ('付 ' + leg), leg2 && ('收 ' + leg2)].filter(Boolean).join('，') + (t.note ? '（' + t.note + '）' : '');
  }

  function checkExpected(row, expected) {
    if (expected === undefined || expected === null) throw FinFail('BAD_REQUEST', '缺少 expectedUpdatedAt（為避免覆蓋別台裝置的修改，更新時必須帶入）');
    if (String(expected) !== String(row.updatedAt)) {
      throw FinFail('CONFLICT', '這筆資料剛剛在別處被修改過，請重新整理後再操作', { current: pub(row) });
    }
  }

  function daysBetween(a, b) {
    var pa = FinDates.parse(a), pb = FinDates.parse(b);
    if (!pa || !pb) return null;
    return Math.round((Date.UTC(pb.y, pb.m - 1, pb.d) - Date.UTC(pa.y, pa.m - 1, pa.d)) / 86400000);
  }

  /**
   * 信用卡總覽：像 MOZE 的「主帳戶／合併帳單」與麻布記帳的「依銀行看帳單」——同一「額度群組」的卡片只出現一筆
   * （銀行本來就是合併成一張帳單寄出），其餘單卡各自一筆；每筆帶待繳金額、繳款日、剩餘天數、本期消費、目前欠款、可用額度。
   * 依「逾期 → 繳款日近 → 其他 → 尚未設定」排序，前端直接照這個順序顯示。
   */
  function cardOverview(c, asOf) {
    var cards = c.accountRows.filter(function (a) { return a.type === '信用卡' && a.active; });
    var groups = {}, order = [];
    cards.forEach(function (a) {
      var cs = c.cardByAccount[a.id];
      var key = cs && cs.limitGroup ? 'g:' + cs.limitGroup : 'a:' + a.id;
      if (!groups[key]) { groups[key] = { key: key, members: [], settings: null, groupName: cs && cs.limitGroup ? cs.limitGroup : '' }; order.push(key); }
      groups[key].members.push(a);
      if (cs && !groups[key].settings) groups[key].settings = cs;
    });
    var out = [];
    order.forEach(function (key) {
      var g = groups[key];
      var first = g.members[0];
      var symbol = first.defaultSymbol;
      var inst = c.instruments[symbol];
      var decimals = inst ? inst.decimals : 0;
      var ids = g.members.map(function (a) { return a.id; });
      var item = {
        key: key, isGroup: g.members.length > 1, name: g.members.length > 1 ? g.groupName : first.name,
        institution: first.institution || '', symbol: symbol, accountIds: ids,
        members: g.members.map(function (a) {
          var mcs = c.cardByAccount[a.id];
          var spend = g.settings ? memberSpend(c, a.id, a.defaultSymbol, decimals, FinCreditCard.periodContaining(g.settings.statementDay, asOf)) : null;
          return { accountId: a.id, name: a.name, hasSettings: !!mcs, currentSpend: spend };
        }),
        hasSettings: !!g.settings,
      };
      if (g.settings) {
        var sched = installmentSchedules(c);
        var s = FinCreditCard.summary(c.txRows, first.id, symbol, decimals, g.settings, asOf, ids.length > 1 ? ids : null, sched);
        item.installmentRemaining = s.installmentRemaining; item.installmentCount = s.installmentCount;
        item.statementAmountDue = s.statementAmountDue; item.dueDate = s.dueDate; item.overdue = s.overdue;
        item.dueLikelyNextPeriod = s.dueLikelyNextPeriod; item.nearCloseUnposted = s.nearCloseUnposted;
        item.currentSpend = s.currentSpend; item.currentlyOwed = s.currentlyOwed;
        item.limit = s.limit; item.availableCredit = s.availableCredit;
        item.currentPeriod = s.currentPeriod; item.lastClosedPeriod = s.lastClosedPeriod;
        item.statementDay = g.settings.statementDay; item.dueDay = g.settings.dueDay; item.payAccountId = g.settings.payAccountId || '';
        item.dueInDays = s.dueDate ? daysBetween(asOf, s.dueDate) : null;
        // 免息期：今天刷這張卡，會落在本期帳單，最晚繳款日＝本期結帳日對應的繳款日（MOZE 的「免息期推薦」）
        item.chargeTodayDueDate = FinCreditCard.dueDateFor(g.settings.dueDay, s.currentPeriod.end);
        item.graceDays = daysBetween(asOf, item.chargeTodayDueDate);
        // 上期帳單已經繳掉（結帳後有還款把待繳扣到 0）
        var idSetG = {}; ids.forEach(function (id) { idSetG[id] = true; });
        item.paid = s.statementAmountDue <= 0 && (FinCreditCard.balanceUnitsAsOf(c.txRows, ids, symbol, decimals, s.lastClosedPeriod.end) + FinCreditCard.unbilledUnitsAt(sched, idSetG, symbol, s.lastClosedPeriod.end)) < 0;
        if (ids.length > 1) {
          var limits = {}, sd = {}, dd = {};
          g.members.forEach(function (a) { var r = c.cardByAccount[a.id]; if (!r) return; limits[Number(r.limit) || 0] = true; sd[String(r.statementDay)] = true; dd[String(r.dueDay)] = true; });
          item.groupLimitMismatch = Object.keys(limits).length > 1;
          item.groupDateMismatch = Object.keys(sd).length > 1 || Object.keys(dd).length > 1;
        }
      }
      out.push(item);
    });
    var rank = function (x) { return !x.hasSettings ? 3 : x.overdue ? 0 : (x.statementAmountDue > 0 && !x.dueLikelyNextPeriod ? 1 : 2); };
    out.sort(function (a, b) {
      var ra = rank(a), rb = rank(b);
      if (ra !== rb) return ra - rb;
      if (a.dueDate && b.dueDate && a.dueDate !== b.dueDate) return a.dueDate < b.dueDate ? -1 : 1;
      return a.name < b.name ? -1 : a.name > b.name ? 1 : 0;
    });
    var totalDue = 0, nearest = null;
    out.forEach(function (x) {
      if (x.hasSettings && x.statementAmountDue > 0 && !x.dueLikelyNextPeriod) { // 「可能列入下期」的不算待繳
        totalDue += x.statementAmountDue;
        if (!nearest || x.dueDate < nearest.dueDate) nearest = { name: x.name, dueDate: x.dueDate, dueInDays: x.dueInDays, amount: x.statementAmountDue, symbol: x.symbol };
      }
    });
    var best = null;
    out.forEach(function (x) { if (x.hasSettings && (!best || x.graceDays > best.graceDays || (x.graceDays === best.graceDays && (x.availableCredit || 0) > (best.availableCredit || 0)))) best = x; });
    return { items: out, totalDue: FinMoney.round(totalDue, 0), nearest: nearest, asOf: asOf,
      bestToday: best ? { key: best.key, name: best.name, chargeTodayDueDate: best.chargeTodayDueDate, graceDays: best.graceDays } : null };
  }

  /**
   * 未來 N 天預計扣款／入帳（像 MOZE 通知中心的「即將到來」）：
   * 啟用中的定期範本到期日（跳過已產生過的）、信用卡繳款日（有待繳的）、貸款本期應繳日（沒有用定期範本管理的貸款）。
   * 依日期排序；total 只加總基準幣別的「支出」方向金額（外幣列出但不加總）。
   */
  /** 定期頁用：每個啟用中範本的「下一次」{ date, amount, symbol, pending }；有待確認就是那筆待確認的日期，否則找一年內還沒產生的下一次 */
  function recurringNext(c) {
    var out = {};
    var from = FinDates.addDays(c.today, -1), to = FinDates.addDays(c.today, 400);
    c.recurringRows.filter(function (t) { return t.active; }).forEach(function (tpl) {
      var pend = c.txRows.filter(function (t) { return t.recurringId === tpl.id && t.status === '待確認'; }).sort(function (a, b) { return a.date < b.date ? -1 : 1; })[0];
      var isIncome = tpl.type === '收入' || tpl.type === '股息';
      var amount = isIncome ? tpl.dstQty : tpl.srcQty, symbol = (isIncome ? tpl.dstSymbol : tpl.srcSymbol) || c.base;
      if (pend) { out[tpl.id] = { date: pend.date, amount: isIncome ? pend.dstQty : pend.srcQty, symbol: (isIncome ? pend.dstSymbol : pend.srcSymbol) || symbol, pending: true }; return; }
      try {
        var dayList = String(tpl.days || '').split(',').map(function (x) { return x.trim(); }).filter(Boolean).map(Number);
        var markets = tpl.type === '貸款還款' ? ['台灣'] : marketsForAccount(c, tpl.dstAccount || tpl.srcAccount);
        var occ = FinRecurring.isActualAnchored(tpl)
          ? FinRecurring.actualAnchoredProjection(tpl, c.txRows, from, to, markets, holidaySetOf(c))
          : FinRecurring.occurrences({ freq: tpl.freq, days: dayList, holiday: tpl.holiday, startDate: tpl.startDate, endDate: tpl.endDate }, from, to, markets, holidaySetOf(c));
        var next = occ.filter(function (o) { return !c.txRows.some(function (t) { return t.recurringId === tpl.id && t.plannedDate === o.planned; }); })[0];
        if (!next) return;
        if (tpl.type === '貸款還款') {
          var la = c.accounts[tpl.dstAccount || tpl.srcAccount], ls = la && c.loanByAccount[la.id];
          if (la && ls) { var li = c.instruments[la.defaultSymbol]; var per = FinLoan.findPeriod(FinLoan.schedule(ls, FinMoney.billingDecimals(la.defaultSymbol, li ? li.decimals : 0)), next.planned || next.due); if (per) { amount = per.payment; symbol = la.defaultSymbol; } }
        }
        if (FinRecurring.usesMonthEstimates(tpl)) amount = FinRecurring.estimateFor(tpl, next.planned).amount;
        var est = tpl.type === '股息' ? FinRecurringJob.dividendEstimate(c, tpl) : null; // 股息：每股實收 × 目前持股
        if (est) amount = est.amount;
        out[tpl.id] = { date: next.due, amount: amount === undefined ? null : amount, symbol: symbol, pending: false, estimate: est };
      } catch (e) { /* 推算失敗就不顯示下一次 */ }
    });
    return out;
  }

  function upcoming(c, days, cardOv) {
    var from = c.today, to = FinDates.addDays(c.today, days || 30);
    var items = [];
    var loanHandledByRecurring = {};
    c.recurringRows.filter(function (t) { return t.active; }).forEach(function (tpl) {
      var dayList = String(tpl.days || '').split(',').map(function (s) { return s.trim(); }).filter(Boolean).map(Number);
      var markets = tpl.type === '貸款還款' ? ['台灣'] : marketsForAccount(c, tpl.dstAccount || tpl.srcAccount);
      var occ = FinRecurring.isActualAnchored(tpl)
        ? FinRecurring.actualAnchoredProjection(tpl, c.txRows, FinDates.addDays(from, -1), to, markets, holidaySetOf(c))
        : FinRecurring.occurrences({ freq: tpl.freq, days: dayList, holiday: tpl.holiday, startDate: tpl.startDate, endDate: tpl.endDate },
          FinDates.addDays(from, -1), to, markets, holidaySetOf(c));
      if (tpl.type === '貸款還款') loanHandledByRecurring[tpl.dstAccount || tpl.srcAccount] = true;
      occ.forEach(function (o) {
        var generated = c.txRows.some(function (t) { return t.recurringId === tpl.id && t.plannedDate === o.planned; });
        if (generated) return;
        var isIncome = tpl.type === '收入' || tpl.type === '股息';
        var amount = tpl.type === '貸款還款' ? null : (isIncome ? tpl.dstQty : tpl.srcQty);
        if (FinRecurring.usesMonthEstimates(tpl)) amount = FinRecurring.estimateFor(tpl, o.planned).amount;
        if (tpl.type === '股息') { var de = FinRecurringJob.dividendEstimate(c, tpl); if (de) amount = de.amount; }
        var symbol = isIncome ? tpl.dstSymbol : tpl.srcSymbol;
        if (tpl.type === '貸款還款') {
          var la = c.accounts[tpl.dstAccount || tpl.srcAccount], ls = la && c.loanByAccount[la.id];
          if (la && ls) { var li = c.instruments[la.defaultSymbol]; var sc = FinLoan.schedule(ls, FinMoney.billingDecimals(la.defaultSymbol, li ? li.decimals : 0)); var per = FinLoan.findPeriod(sc, o.planned || o.due); if (per) { amount = per.payment; symbol = la.defaultSymbol; } }
        }
        items.push({ date: o.due, kind: '定期', name: tpl.name, type: tpl.type, mode: tpl.mode, amount: amount, symbol: symbol || c.base, direction: isIncome ? 'in' : 'out', recurringId: tpl.id, accountId: tpl.srcAccount || tpl.dstAccount });
      });
    });
    (cardOv ? cardOv.items : []).forEach(function (x) {
      if (!x.hasSettings || !(x.statementAmountDue > 0) || x.dueLikelyNextPeriod || !x.dueDate || x.dueDate > to) return;
      items.push({ date: x.dueDate, kind: '信用卡', name: x.name + (x.isGroup ? '（合併帳單）' : ''), amount: x.statementAmountDue, symbol: x.symbol, direction: 'out', overdue: x.overdue, cardKey: x.key, accountId: x.accountIds[0] });
    });
    c.loanRows.forEach(function (ls) {
      if (loanHandledByRecurring[ls.accountId]) return;
      var acct = c.accounts[ls.accountId];
      if (!acct || acct.type !== '貸款' || !acct.active) return;
      var inst = c.instruments[acct.defaultSymbol];
      var sched = FinLoan.schedule(ls, FinMoney.billingDecimals(acct.defaultSymbol, inst ? inst.decimals : 0));
      var cur = FinLoan.findPeriod(sched, from);
      if (!cur || cur.date > to) return;
      // 這期已經記過還款（同期別的轉帳進貸款帳戶）就不列
      var paid = c.txRows.some(function (t) { return t.status === '有效' && t.type === '轉帳' && t.dstAccount === acct.id && t.date >= FinDates.addDays(cur.date, -31) && t.date <= to; });
      if (paid) return;
      items.push({ date: cur.date, kind: '貸款', name: acct.name + ' 第 ' + cur.period + ' 期', amount: cur.payment, symbol: acct.defaultSymbol, direction: 'out', accountId: acct.id });
    });
    items.sort(function (a, b) { return a.date < b.date ? -1 : a.date > b.date ? 1 : (a.kind < b.kind ? -1 : 1); });
    var totalOut = 0, totalIn = 0, foreign = false;
    items.forEach(function (x) {
      if (x.amount === null || x.amount === undefined) return;
      if (x.symbol !== c.base) { foreign = true; return; }
      if (x.direction === 'in') totalIn += x.amount; else totalOut += x.amount;
    });
    return { from: from, to: to, days: days || 30, items: items, totalOut: FinMoney.round(totalOut, 0), totalIn: FinMoney.round(totalIn, 0), hasForeign: foreign };
  }

  /**
   * 未來扣款日曆：未來 days 天會從哪個帳戶扣多少（或入帳多少），並預估各帳戶餘額夠不夠。
   * 來源：upcoming() 的定期／信用卡上期待繳／貸款，再加上「信用卡本期預估」（本期到目前為止刷的金額，繳款日在範圍內才列）
   * 與「交割款」（已成交、交割日還沒到的買賣）。每一筆找出實際扣款（或入帳）的帳戶：
   *   定期＝來源帳戶（收入／賣出＝目的帳戶；貸款還款＝貸款設定的扣款帳戶）、信用卡＝信用卡設定的「預設繳款帳戶」、貸款＝貸款設定的扣款帳戶。
   * 找不到扣款帳戶的放在 unassigned。每個帳戶從今天的餘額開始依日期累計，最低點低於 0 就標示「可能不足」。
   * 信用卡／應付／貸款這類負債帳戶不需要「有錢才能扣」（刷卡只是加進下一期帳單），所以不算不足，標 liability 讓畫面改寫成「會刷多少」。
   */
  /**
   * 交割款項（跟券商 App 的「交割款項」同一個概念）：買賣成交後，現金那一端在交割日才扣／入。
   * 依「交割帳戶＋幣別＋交割日」合計，from 之後（含）的都列：交割日 < 今天＝已交割、＝今天＝今日、> 今天＝未交割。
   * 券商定期定額（定期範本的模式是「券商定期定額」）由券商另外扣款，不算進交割金額（券商的交割款項也不會列），
   * 只在同一天另外標「定期定額」合計。每個交割帳戶另外算：目前餘額、之後還要交割的淨額、交割完的餘額（只看交割款，
   * 其他定期扣款請看未來扣款日曆），不夠的話列出最早不夠的那天與差額。
   */
  function settlementsOf(c, from, calc) {
    var tplById = mapBy(c.recurringRows, 'id');
    var groups = {}, order = [];
    c.txRows.forEach(function (t) {
      if (t.status !== '有效' || (t.type !== '買入' && t.type !== '賣出') || !t.settleDate || t.settleDate < from) return;
      var isBuy = t.type === '買入';
      var acct = isBuy ? t.srcAccount : t.dstAccount, sym = isBuy ? t.srcSymbol : t.dstSymbol, cash = Number(isBuy ? t.srcQty : t.dstQty);
      var inst = c.instruments[sym];
      if (!acct || !inst || inst.type !== '法幣' || !(cash > 0)) return;
      var stockSym = isBuy ? t.dstSymbol : t.srcSymbol, qty = Number(isBuy ? t.dstQty : t.srcQty);
      var tpl = t.recurringId ? tplById[t.recurringId] : null;
      var regular = !!(tpl && tpl.mode === '券商定期定額');
      var key = acct + '|' + sym + '|' + t.settleDate;
      if (!groups[key]) {
        groups[key] = { date: t.settleDate, accountId: acct, accountName: (c.accounts[acct] || {}).name || acct, symbol: sym,
          status: t.settleDate < c.today ? '已交割' : t.settleDate === c.today ? '今日' : '未交割',
          pay: 0, receive: 0, net: 0, count: 0, regular: { count: 0, amount: 0 }, items: [] };
        order.push(key);
      }
      var g = groups[key];
      var si = c.instruments[stockSym];
      var price = Number(t.amount) > 0 && qty > 0 ? Number(t.amount) / qty : null;
      g.items.push({ txId: t.id, type: t.type, tradeDate: t.date, symbol: stockSym, name: si ? si.name : stockSym, qty: qty > 0 ? qty : null,
        price: price, cash: cash, direction: isBuy ? 'out' : 'in', regular: regular, brokerAccountId: isBuy ? t.dstAccount : t.srcAccount, note: t.note || '' });
      if (regular) { g.regular.count++; g.regular.amount += isBuy ? -cash : cash; return; }
      g.count++;
      if (isBuy) g.pay += cash; else g.receive += cash;
    });
    var list = order.map(function (k) {
      var g = groups[k];
      g.pay = FinMoney.round(g.pay, 2); g.receive = FinMoney.round(g.receive, 2); g.net = FinMoney.round(g.receive - g.pay, 2);
      g.regular.amount = FinMoney.round(g.regular.amount, 2);
      g.items.sort(function (a, b) { return a.regular !== b.regular ? (a.regular ? 1 : -1) : a.direction !== b.direction ? (a.direction === 'in' ? -1 : 1) : (a.txId < b.txId ? -1 : 1); });
      return g;
    });
    list.sort(function (a, b) { return a.date < b.date ? -1 : a.date > b.date ? 1 : (a.accountName < b.accountName ? -1 : 1); });
    // 各交割帳戶：目前餘額 → 依日期扣掉還沒交割的 → 交割完的餘額、最早不夠的那天
    var all = calc || computeAll(c);
    var balOf = {};
    all.balances.forEach(function (b) { balOf[b.accountId + '|' + b.symbol] = Number(b.qty) || 0; });
    var accts = {}, aorder = [];
    list.forEach(function (g) {
      var k = g.accountId + '|' + g.symbol;
      if (!accts[k]) { accts[k] = { accountId: g.accountId, name: g.accountName, symbol: g.symbol, balance: FinMoney.round(balOf[k] || 0, 2), pending: 0, after: 0, shortDate: '', shortfall: 0, low: null }; aorder.push(k); }
      var a = accts[k];
      if (g.date <= c.today) return; // 今天（含）以前的已經算在餘額裡
      a.pending = FinMoney.round(a.pending + g.net, 2);
      var running = FinMoney.round(a.balance + a.pending, 2);
      g.balanceAfter = running;
      if (a.low === null || running < a.low) a.low = running;
      if (running < 0 && !a.shortDate) a.shortDate = g.date;
    });
    var accounts = aorder.map(function (k) {
      var a = accts[k];
      a.after = FinMoney.round(a.balance + a.pending, 2);
      a.shortfall = a.low !== null && a.low < 0 ? FinMoney.round(-a.low, 2) : 0;
      delete a.low;
      return a;
    });
    return { today: c.today, from: from, groups: list, accounts: accounts };
  }

  /** 首頁用：7 天內（不含今天）還要交割的，依交割帳戶＋日期合計 */
  function settleSoon(c, calc) {
    var to = FinDates.addDays(c.today, 7);
    var s = settlementsOf(c, FinDates.addDays(c.today, 1), calc);
    return s.groups.filter(function (g) { return g.date <= to && g.count > 0; }).map(function (g) {
      return { date: g.date, accountId: g.accountId, accountName: g.accountName, symbol: g.symbol, net: g.net, count: g.count, balanceAfter: g.balanceAfter };
    });
  }

  /**
   * 一進一出成對的定期（例如利息：當天進帳、當天再轉到別的帳戶，淨額 0）：進帳那筆金額未定時，餘額累計不會加它，
   * 只扣轉出那筆就會誤判「不夠扣」。所以同一個帳戶同一天有「金額未定的進帳」（定期或待確認）時，
   * 把當天轉到自己其他帳戶的轉出（定期轉帳或待確認的轉帳）標成 offsetByUnknownIn，當作被那筆進帳抵銷、不算進餘額累計。
   * 一筆未定進帳只抵一筆轉出，從金額小的抵起；支出、卡費、貸款、交割款與其他日期的轉出都照算。
   */
  function markPassThrough(items) {
    var unknownIn = {};
    items.forEach(function (r) {
      if (r.direction === 'in' && (r.amount === null || r.amount === undefined) && (r.kind === '定期' || r.kind === '待確認')) unknownIn[r.date] = (unknownIn[r.date] || 0) + 1;
    });
    Object.keys(unknownIn).forEach(function (d) {
      items.filter(function (r) { return r.date === d && r.xferOut && r.direction === 'out' && r.amount !== null && r.amount !== undefined; })
        .sort(function (a, b) { return a.amount - b.amount; }).slice(0, unknownIn[d])
        .forEach(function (r) { r.offsetByUnknownIn = true; });
    });
  }

  function cashflow(c, days, cardOv, calc) {
    days = Math.max(7, Math.min(120, Math.floor(Number(days) || 60)));
    cardOv = cardOv || cardOverview(c, c.today);
    var up = upcoming(c, days, cardOv);
    var to = up.to;
    var tplById = mapBy(c.recurringRows, 'id');
    var rows = [];
    up.items.forEach(function (x) {
      var r = { date: x.date, kind: x.kind, name: x.name, amount: x.amount, symbol: x.symbol, direction: x.direction, overdue: !!x.overdue, estimated: false, fundingAccountId: '' };
      if (x.kind === '定期') {
        var tpl = tplById[x.recurringId];
        r.recurringId = x.recurringId;
        if (tpl) {
          if (tpl.type === '貸款還款') { var ls = c.loanByAccount[tpl.dstAccount || tpl.srcAccount]; r.fundingAccountId = (ls && ls.payAccountId) || tpl.srcAccount || ''; }
          else if (x.direction === 'in' || tpl.type === '賣出' || tpl.type === '股息') { r.fundingAccountId = tpl.dstAccount || ''; r.direction = 'in'; if (tpl.type === '賣出') { r.amount = null; r.symbol = tpl.dstSymbol || r.symbol; } }
          else { r.fundingAccountId = tpl.srcAccount || ''; r.symbol = tpl.srcSymbol || r.symbol; }
          if (tpl.mode === '手動下單' || tpl.mode === '提醒確認') r.estimated = true;
        }
      } else if (x.kind === '信用卡') {
        var ci = cardOv.items.filter(function (k) { return k.key === x.cardKey; })[0];
        r.cardKey = x.cardKey; r.fundingAccountId = ci && ci.payAccountId ? ci.payAccountId : '';
        r.name = x.name + ' 上期帳單';
      } else if (x.kind === '貸款') {
        var ls2 = c.loanByAccount[x.accountId]; r.fundingAccountId = (ls2 && ls2.payAccountId) || '';
      }
      rows.push(r);
      // 定期「轉帳」：轉出那邊扣（上面那一列），轉入的帳戶也要算進帳（例如每月 15 日 A 銀行→B 銀行，隔天 B 銀行再轉出去）。
      // 轉進信用卡／貸款／應付這類負債帳戶的不列（那是還款，負債帳戶不看「夠不夠扣」）
      if (x.kind === '定期') {
        var ttpl = tplById[x.recurringId];
        var tdst = ttpl && ttpl.type === '轉帳' && ttpl.dstAccount && ttpl.dstAccount !== ttpl.srcAccount ? c.accounts[ttpl.dstAccount] : null;
        if (tdst && FinSchema.LIABILITY_TYPES.indexOf(tdst.type) < 0) {
          r.xferOut = true;
          var sameSym = (ttpl.dstSymbol || r.symbol) === r.symbol;
          var inAmt = sameSym ? r.amount : (ttpl.dstQty === '' || ttpl.dstQty === null || ttpl.dstQty === undefined ? null : Number(ttpl.dstQty));
          rows.push({ date: r.date, kind: '定期', name: r.name, amount: inAmt, symbol: ttpl.dstSymbol || r.symbol, direction: 'in', overdue: false, estimated: r.estimated,
            recurringId: x.recurringId, fundingAccountId: tdst.id, transferIn: true });
        }
      }
    });
    // 信用卡本期預估：本期到目前為止刷的（含結帳日前刷、可能列入下期的那幾筆），這期帳單的繳款日落在範圍內才列
    cardOv.items.forEach(function (k) {
      if (!k.hasSettings || !k.chargeTodayDueDate || k.chargeTodayDueDate > to) return;
      var amt = Number(k.currentSpend) || 0;
      if (k.dueLikelyNextPeriod && k.nearCloseUnposted) amt += Number(k.nearCloseUnposted.amount) || 0;
      if (!(amt > 0)) return;
      rows.push({ date: k.chargeTodayDueDate, kind: '信用卡', name: k.name + (k.isGroup ? '（合併帳單）' : '') + ' 本期（預估）', amount: FinMoney.round(amt, 0), symbol: k.symbol,
        direction: 'out', overdue: false, estimated: true, cardKey: k.key, fundingAccountId: k.payAccountId || '' });
    });
    // 交割款：已成交、交割日還沒到的買賣（現金那一端在交割日才扣／入）
    c.txRows.forEach(function (t) {
      if (t.status !== '有效' || (t.type !== '買入' && t.type !== '賣出') || !t.settleDate || t.date > c.today || t.settleDate <= c.today || t.settleDate > to) return;
      var isBuy = t.type === '買入';
      var acct = isBuy ? t.srcAccount : t.dstAccount, sym = isBuy ? t.srcSymbol : t.dstSymbol, qty = isBuy ? t.srcQty : t.dstQty;
      var inst = c.instruments[sym];
      if (!inst || inst.type !== '法幣' || !(Number(qty) > 0)) return;
      rows.push({ date: t.settleDate, kind: '交割', name: (isBuy ? '買入 ' + t.dstSymbol : '賣出 ' + t.srcSymbol) + ' 交割', amount: Number(qty), symbol: sym,
        direction: isBuy ? 'out' : 'in', overdue: false, estimated: false, txId: t.id, fundingAccountId: acct || '' });
    });
    // 已產生、還沒確認的收入／支出／股息（例如自動偵測的股息、提醒確認的帳單）：日期已過的當作今天
    c.txRows.forEach(function (t) {
      if (t.status !== '待確認' || (t.type !== '收入' && t.type !== '支出' && t.type !== '股息') || t.groupId) return;
      var isIn = t.type !== '支出';
      var acct = isIn ? t.dstAccount : t.srcAccount, sym = isIn ? t.dstSymbol : t.srcSymbol, qty = isIn ? t.dstQty : t.srcQty;
      var inst = c.instruments[sym];
      if (!acct || !inst || inst.type !== '法幣') return;
      var d = t.date < c.today ? c.today : t.date;
      if (d > to) return;
      var tpl = tplById[t.recurringId];
      var name = t.type === '股息' ? '股息 ' + t.relatedSymbol + (c.instruments[t.relatedSymbol] ? ' ' + c.instruments[t.relatedSymbol].name : '') + '（待確認）'
        : (tpl ? tpl.name : (t.note || t.type)) + '（待確認）';
      rows.push({ date: d, kind: '待確認', name: name, amount: Number(qty) > 0 ? Number(qty) : null, symbol: sym, direction: isIn ? 'in' : 'out',
        overdue: false, estimated: true, txId: t.id, fundingAccountId: acct });
    });
    // 已產生、還沒確認的「轉帳」（提醒確認的定期轉帳）：自己的帳戶之間搬錢，轉出那邊扣、轉入那邊加；日期已過的當作今天。
    // 轉進負債帳戶（繳卡費、還貸款）的不列，那些已經由「信用卡帳單／貸款」那幾列算過
    c.txRows.forEach(function (t) {
      if (t.status !== '待確認' || t.type !== '轉帳' || t.groupId || !t.srcAccount || !t.dstAccount || t.srcAccount === t.dstAccount) return;
      var sa = c.accounts[t.srcAccount], da = c.accounts[t.dstAccount];
      if (!sa || !da || FinSchema.LIABILITY_TYPES.indexOf(sa.type) >= 0 || FinSchema.LIABILITY_TYPES.indexOf(da.type) >= 0) return;
      var si = c.instruments[t.srcSymbol], di = c.instruments[t.dstSymbol];
      if (!si || si.type !== '法幣' || !di || di.type !== '法幣') return;
      var d = t.date < c.today ? c.today : t.date;
      if (d > to) return;
      var tpl = tplById[t.recurringId];
      var name = (tpl ? tpl.name : (t.note || '轉帳')) + '（待確認）';
      rows.push({ date: d, kind: '待確認', name: name, amount: Number(t.srcQty) > 0 ? Number(t.srcQty) : null, symbol: t.srcSymbol, direction: 'out', overdue: false, estimated: true, txId: t.id, fundingAccountId: sa.id, xferOut: true });
      rows.push({ date: d, kind: '待確認', name: name, amount: Number(t.dstQty) > 0 ? Number(t.dstQty) : null, symbol: t.dstSymbol, direction: 'in', overdue: false, estimated: true, txId: t.id, fundingAccountId: da.id, transferIn: true });
    });
    rows.sort(function (a, b) { return a.date < b.date ? -1 : a.date > b.date ? 1 : (a.direction === b.direction ? 0 : a.direction === 'in' ? -1 : 1); });

    var all = calc || computeAll(c);
    var balOf = {};
    all.balances.forEach(function (b) { balOf[b.accountId + '|' + b.symbol] = Number(b.qty) || 0; });
    var groups = {}, order = [], unassigned = [];
    rows.forEach(function (r) {
      var a = r.fundingAccountId && c.accounts[r.fundingAccountId];
      if (!a) { r.fundingAccountId = ''; unassigned.push(r); return; }
      var key = a.id + '|' + r.symbol;
      if (!groups[key]) { groups[key] = { accountId: a.id, name: a.name, type: a.type, symbol: r.symbol, balance: FinMoney.round(balOf[key] || 0, 2), items: [], liability: FinSchema.LIABILITY_TYPES.indexOf(a.type) >= 0 }; order.push(key); }
      if (groups[key].liability) r.onLiability = true;
      groups[key].items.push(r);
    });
    var accounts = order.map(function (key) {
      var g = groups[key], run = g.balance, min = run, minDate = null, firstShort = null, outSum = 0, inSum = 0;
      markPassThrough(g.items);
      g.items.forEach(function (r) {
        if (r.amount === null || r.amount === undefined || r.offsetByUnknownIn) { r.balanceAfter = FinMoney.round(run, 2); return; }
        run += r.direction === 'in' ? r.amount : -r.amount;
        if (r.direction === 'in') inSum += r.amount; else outSum += r.amount;
        r.balanceAfter = FinMoney.round(run, 2);
        if (run < min) { min = run; minDate = r.date; }
        if (run < 0 && !firstShort) firstShort = r.date;
      });
      if (g.liability) { firstShort = null; min = Math.max(min, 0); }
      return { accountId: g.accountId, name: g.name, type: g.type, symbol: g.symbol, balance: g.balance, items: g.items, liability: g.liability,
        totalOut: FinMoney.round(outSum, 2), totalIn: FinMoney.round(inSum, 2), endBalance: FinMoney.round(run, 2),
        minBalance: FinMoney.round(min, 2), minDate: g.liability ? null : minDate, shortDate: firstShort, shortfall: min < 0 ? FinMoney.round(-min, 2) : 0 };
    });
    accounts.sort(function (a, b) { return (b.shortfall > 0) - (a.shortfall > 0) || (a.items[0].date < b.items[0].date ? -1 : 1); });
    return { from: up.from, to: to, days: days, items: rows, accounts: accounts, unassigned: unassigned,
      shortCount: accounts.filter(function (a) { return a.shortfall > 0; }).length };
  }

  /** 出現次數最多的前 n 個非空字串（商家／標籤的自動完成清單） */
  function topValues(list, n) {
    var count = {};
    list.forEach(function (v) { v = v === null || v === undefined ? '' : String(v).trim(); if (v) count[v] = (count[v] || 0) + 1; });
    return Object.keys(count).sort(function (a, b) { return count[b] - count[a] || (a < b ? -1 : 1); }).slice(0, n);
  }

  // ---------- 商家管理：記帳表單「商家」的建議清單來自過去交易；可以隱藏（存在「設定」分頁 hiddenMerchants，JSON 陣列）、改名／合併、清除 ----------
  var HIDDEN_MERCHANTS_KEY = 'hiddenMerchants';
  function hiddenMerchantList() {
    try {
      var v = FinRepo.getSettings()[HIDDEN_MERCHANTS_KEY];
      var a = v ? JSON.parse(String(v)) : [];
      return Array.isArray(a) ? a.map(function (x) { return String(x); }).filter(Boolean) : [];
    } catch (e) { return []; }
  }
  function hiddenMerchantSet() { var o = {}; hiddenMerchantList().forEach(function (m) { o[m] = true; }); return o; }
  function saveHiddenMerchants(list) {
    var uniq = [];
    list.forEach(function (m) { if (m && uniq.indexOf(m) < 0) uniq.push(m); });
    var value = JSON.stringify(uniq);
    var row = FinRepo.findById('settings', HIDDEN_MERCHANTS_KEY);
    if (row) FinRepo.updateRow('settings', row._row, { value: value });
    else FinRepo.append('settings', [{ key: HIDDEN_MERCHANTS_KEY, value: value, note: '記帳時「商家」建議清單裡不顯示的名稱（App：設定 › 商家管理）' }]);
    return uniq;
  }

  // ---------- 對帳紀錄：每個帳戶「上次對帳」的日子 ----------
  // 有兩個來源取比較晚的：①「餘額調整（對帳）」交易的日期 ②餘額本來就對、按「餘額相符，記為已對帳」存在「設定」分頁 reconciledAt（JSON 物件 {帳戶ID: 日期}）
  var RECONCILED_KEY = 'reconciledAt';
  function reconciledMarks(settings) {
    try {
      var v = (settings || FinRepo.getSettings())[RECONCILED_KEY];
      var o = v ? JSON.parse(String(v)) : {};
      return o && typeof o === 'object' && !Array.isArray(o) ? o : {};
    } catch (e) { return {}; }
  }
  function reconciledMap(c) {
    var out = {};
    var marks = reconciledMarks(c.settings);
    Object.keys(marks).forEach(function (id) { if (FinDates.isValid(String(marks[id]))) out[id] = String(marks[id]); });
    c.txRows.forEach(function (t) {
      if (t.status !== '有效' || t.type !== '調整' || t.date > c.today) return;
      var id = t.dstAccount || t.srcAccount;
      if (id && (!out[id] || t.date > out[id])) out[id] = t.date;
    });
    return out;
  }

  // ---------- 常用交易範本：記帳時按一下就帶好類型、帳戶、分類、商家（存在「設定」分頁 quickTx，JSON 陣列） ----------
  var QUICK_KEY = 'quickTx', QUICK_MAX = 30, QUICK_TYPES = ['支出', '收入', '轉帳'];
  function quickList(settings) {
    try {
      var v = (settings || FinRepo.getSettings())[QUICK_KEY];
      var a = v ? JSON.parse(String(v)) : [];
      return Array.isArray(a) ? a.filter(function (x) { return x && x.id && x.name && QUICK_TYPES.indexOf(x.type) >= 0; }) : [];
    } catch (e) { return []; }
  }
  function saveQuickList(list) {
    var value = JSON.stringify(list);
    var row = FinRepo.findById('settings', QUICK_KEY);
    if (row) FinRepo.updateRow('settings', row._row, { value: value });
    else FinRepo.append('settings', [{ key: QUICK_KEY, value: value, note: '記帳表單上方的「常用」按鈕（App：記一筆 › 存成常用；設定 › 常用交易）' }]);
    return list;
  }
  function validateQuick(a, c) {
    var errors = [];
    function err(field, message) { errors.push({ field: field, message: message }); }
    var name = FinValidate.safeText(str(a.name)).slice(0, 20);
    if (!name) err('name', '請輸入名稱');
    var type = str(a.type);
    if (QUICK_TYPES.indexOf(type) < 0) err('type', '常用交易只支援支出、收入、轉帳');
    var acct = str(a.acct), acct2 = type === '轉帳' ? str(a.acct2) : '';
    if (acct && !c.accounts[acct]) err('acct', '找不到帳戶');
    if (acct2 && !c.accounts[acct2]) err('acct2', '找不到轉入帳戶');
    if (acct && acct2 && acct === acct2) err('acct2', '轉出和轉入不能是同一個帳戶');
    var categoryId = type === '轉帳' ? '' : str(a.categoryId);
    if (categoryId) {
      var cat = c.categories[categoryId];
      if (!cat) err('categoryId', '找不到分類');
      else if (cat.type !== type) err('categoryId', type + '請選「' + type + '」分類');
    }
    var amount = a.amount === '' || a.amount === null || a.amount === undefined ? null : Number(a.amount);
    if (amount !== null && (!isFinite(amount) || amount <= 0)) err('amount', '金額必須大於 0');
    var value = { name: name, type: type, acct: acct, acct2: acct2, categoryId: categoryId, amount: amount,
      merchant: FinValidate.safeText(str(a.merchant)).slice(0, 40), note: FinValidate.safeText(str(a.note)).slice(0, 200), tags: FinValidate.safeText(str(a.tags)).slice(0, 200) };
    return { errors: errors, value: value };
  }

  /** 記帳表單「常用帳戶」：最近 120 天每個帳戶出現在幾筆有效交易（來源或目的） */
  function accountUsage(c) {
    var since = FinDates.addDays(c.today, -120), out = {};
    c.txRows.forEach(function (t) {
      if (t.status !== '有效' || t.date < since) return;
      [t.srcAccount, t.dstAccount].forEach(function (a) { if (a) out[a] = (out[a] || 0) + 1; });
    });
    return out;
  }
  /** 記帳時填了商家就自動帶出「上次在這個商家付款用的帳戶」：每個商家最近一筆有效支出的付款帳戶（拆帳／混合付款只看主要那筆） */
  function merchantAccounts(c) {
    var best = {};
    c.txRows.forEach(function (t) {
      if (t.status !== '有效' || t.type !== '支出' || !t.merchant || !t.srcAccount || (t.groupId && t.groupId !== t.id)) return;
      var m = String(t.merchant).trim(), b = best[m];
      if (!b || t.date > b.date || (t.date === b.date && t.id > b.id)) best[m] = { date: t.date, id: t.id, account: t.srcAccount };
    });
    var out = {};
    Object.keys(best).forEach(function (m) { out[m] = best[m].account; });
    return out;
  }

  var cacheGet = function (k) { return CacheService.getScriptCache().get(k); };
  var cachePut = function (k, v, sec) { CacheService.getScriptCache().put(k, v, sec); };

  // ---------- handlers ----------
  var H = {};

  H.ping = { auth: false, fn: function () { return { name: 'finance-web', version: FinSchema.APP_VERSION }; } };

  /** p.ttlMinutes（選填）：這台裝置在設定頁選的「閒置多久要重新登入」；沒給就用試算表「設定」的「閒置登出分鐘」（後端限制 5 分鐘～30 天） */
  H.login = {
    auth: false,
    fn: function (p) {
      var settings = {};
      try { settings = FinRepo.getSettings(); } catch (e) { settings = {}; }
      var r = FinAuth.login(p.token, p.pin, settings, Number(p.ttlMinutes) || 0);
      return r;
    },
  };
  /** 已登入的裝置改「閒置多久要重新登入」：換發新效期的工作階段碼（回應的 session 會由前端存起來） */
  H.setSessionTtl = {
    fn: function (p, env) {
      var settings = {};
      try { settings = FinRepo.getSettings(); } catch (e) { settings = {}; }
      var r = FinAuth.reissue(env.session, Number(p.ttlMinutes) || 0, env.now, settings); // 0＝跟隨試算表「設定」
      return { session: r.session, ttlMinutes: r.ttlMinutes };
    },
  };

  /** 收支統計（FinReport、FinFlow）要用的對照資料 */
  function reportCtx(c) { return { instruments: c.instruments, prices: c.prices, base: c.base, categories: c.categories, accounts: c.accounts }; }

  H.bootstrap = {
    fn: function (p, env) {
      var c = loadContext(env.now);
      var calc = computeAll(c);
      var cardOv = cardOverview(c, c.today);
      var month = FinReport.monthSummary(c.txRows, reportCtx(c), FinDates.ymOf(c.today));
      var recent = FinLedger.filterTransactions(c.txRows, {}, { accounts: c.accounts, categories: c.categories }).slice(0, 8).map(pub);
      var nw = calc.netWorth;
      return {
        version: FinSchema.APP_VERSION, today: c.today, base: c.base, sheetUrl: FinRepo.sheetUrl(), device: env.device,
        options: FinRepo.readOptions(),
        accounts: c.accountRows.map(pub), categories: c.categoryRows.map(pub),
        instruments: Object.keys(c.instruments).map(function (k) { return pub(c.instruments[k]); }),
        brokerSettings: c.brokerRows.map(pub), holidays: c.holidayRows.map(pub),
        cardSettings: c.cardRows.map(pub), loanSettings: c.loanRows.map(pub), cardOverview: cardOv, upcoming: upcoming(c, 30, cardOv),
        cashAlert: cashAlert(cashflow(c, 30, cardOv, calc)), settleSoon: settleSoon(c, calc), reconciled: reconciledMap(c), quickTx: quickList(c.settings),
        installments: installmentList(c),
        recurring: c.recurringRows.map(pub), recurringNext: recurringNext(c), pendingConfirmations: pendingConfirmations(c),
        categoryChecks: categoryChecks(c),
        prices: c.priceInfo,
        balances: calc.balances.map(function (b) { return { accountId: b.accountId, symbol: b.symbol, qty: b.qty }; }),
        pending: calc.pending,
        netWorth: { base: nw.base, total: nw.total, assets: nw.assets, liabilities: nw.liabilities, byAccount: nw.byAccount, byType: nw.byType, missing: nw.missing },
        allocation: allocation(c, nw),
        invest: investIncome(c, FinDates.ymOf(c.today)),
        month: month, recent: recent,
        issues: { count: c.bad.length + calc.ledgerIssues.length, items: c.bad.slice(0, 20), ledger: calc.ledgerIssues.slice(0, 20) },
        enabledTxTypes: FinSchema.ENABLED_TX_TYPES,
        merchants: (function () { var hid = hiddenMerchantSet(); return topValues(c.txRows.map(function (t) { return t.merchant; }), 200).filter(function (m) { return !hid[m]; }).slice(0, 60); })(),
        tagList: topValues([].concat.apply([], c.txRows.map(function (t) { return t.tags ? String(t.tags).split(',') : []; })), 60),
        accountUsage: accountUsage(c),
        merchantAccounts: merchantAccounts(c),
      };
    },
  };

  /** 所有商家：名稱、幾筆（不含作廢）、最近一次日期、最常用的分類、是否隱藏 */
  H.listMerchants = {
    fn: function (p, env) {
      var c = loadContext(env.now);
      var hid = hiddenMerchantSet();
      var map = {};
      c.txRows.forEach(function (t) {
        var m = t.merchant ? String(t.merchant).trim() : '';
        if (!m) return;
        var x = map[m] || (map[m] = { name: m, count: 0, voided: 0, lastDate: '', cats: {} });
        if (t.status === '作廢') { x.voided++; return; }
        x.count++;
        if (t.date > x.lastDate) x.lastDate = t.date;
        if (t.categoryId) x.cats[t.categoryId] = (x.cats[t.categoryId] || 0) + 1;
      });
      var items = Object.keys(map).map(function (k) {
        var x = map[k];
        var top = Object.keys(x.cats).sort(function (a, b) { return x.cats[b] - x.cats[a]; })[0] || '';
        return { name: x.name, count: x.count, voided: x.voided, lastDate: x.lastDate, categoryId: top, hidden: !!hid[x.name] };
      }).sort(function (a, b) { return b.count - a.count || (a.lastDate < b.lastDate ? 1 : a.lastDate > b.lastDate ? -1 : 0) || (a.name < b.name ? -1 : 1); });
      return { items: items };
    },
  };

  /**
   * 商家管理：action = 'hide'（不在建議顯示，交易不動）／'show'（恢復顯示）／'rename'（所有用這個名稱的交易改成 newName；newName 已存在就等於合併）
   * ／'clear'（所有用這個名稱的交易清空商家欄位；moveToNote 時把名稱加到備註前面）
   */
  /** 新增或修改一個常用交易（有 id 就是修改） */
  H.saveQuickTx = {
    fn: function (p, env) {
      var a = p.item;
      if (!a || typeof a !== 'object') throw FinFail('BAD_REQUEST', '缺少常用交易資料');
      return FinRepo.withLock(function () {
        var c = loadContext(env.now);
        var v = validateQuick(a, c);
        if (v.errors.length) throw FinFail('VALIDATION', v.errors[0].message, { errors: v.errors, warnings: [] });
        var list = quickList(c.settings), id = str(a.id), item;
        if (id) {
          var i = list.map(function (x) { return x.id; }).indexOf(id);
          if (i < 0) throw FinFail('NOT_FOUND', '找不到這個常用交易');
          item = Object.assign({ id: id }, v.value); list[i] = item;
        } else {
          if (list.length >= QUICK_MAX) throw FinFail('VALIDATION', '常用交易最多 ' + QUICK_MAX + ' 個，請先刪掉不用的', { errors: [{ field: 'name', message: '最多 ' + QUICK_MAX + ' 個' }], warnings: [] });
          var n = 1; list.forEach(function (x) { var m = /^Q(\d+)$/.exec(x.id); if (m && +m[1] >= n) n = +m[1] + 1; });
          item = Object.assign({ id: 'Q' + n }, v.value); list.push(item);
        }
        saveQuickList(list);
        FinRepo.audit(id ? '修改' : '新增', 'settings', QUICK_KEY, '常用交易：' + item.name, env.device);
        return { item: item, items: list };
      });
    },
  };

  /** 刪除常用交易 */
  H.deleteQuickTx = {
    fn: function (p, env) {
      var id = str(p.id);
      return FinRepo.withLock(function () {
        var list = quickList();
        var gone = list.filter(function (x) { return x.id === id; })[0];
        if (!gone) throw FinFail('NOT_FOUND', '找不到這個常用交易');
        list = list.filter(function (x) { return x.id !== id; });
        saveQuickList(list);
        FinRepo.audit('刪除', 'settings', QUICK_KEY, '常用交易：' + gone.name, env.device);
        return { items: list };
      });
    },
  };

  /** 餘額本來就和實際一樣（不需要調整）時，記下「這天對過帳」 */
  H.markReconciled = {
    fn: function (p, env) {
      var id = str(p.accountId);
      return FinRepo.withLock(function () {
        var c = loadContext(env.now);
        var a = c.accounts[id];
        if (!a) throw FinFail('NOT_FOUND', '找不到帳戶 ' + id);
        var date = str(p.date) || c.today;
        if (!FinDates.isValid(date)) throw FinFail('VALIDATION', '日期格式不正確', { errors: [{ field: 'date', message: '日期格式不正確' }], warnings: [] });
        if (date > c.today) throw FinFail('VALIDATION', '對帳日不能是未來的日子', { errors: [{ field: 'date', message: '對帳日不能是未來的日子' }], warnings: [] });
        var marks = reconciledMarks(c.settings);
        if (!marks[id] || String(marks[id]) < date) marks[id] = date;
        var value = JSON.stringify(marks);
        var row = FinRepo.findById('settings', RECONCILED_KEY);
        if (row) FinRepo.updateRow('settings', row._row, { value: value });
        else FinRepo.append('settings', [{ key: RECONCILED_KEY, value: value, note: '各帳戶「餘額相符、已對帳」的日子（App：帳戶 › 對帳）' }]);
        FinRepo.audit('修改', 'settings', RECONCILED_KEY, '對帳（餘額相符）：' + a.name + ' ' + date, env.device);
        return { accountId: id, date: reconciledMap(loadContext(env.now))[id] || date };
      });
    },
  };

  H.updateMerchant = {
    fn: function (p, env) {
      var name = str(p.name), action = str(p.action);
      if (!name) throw FinFail('BAD_REQUEST', '缺少商家名稱');
      if (['hide', 'show', 'rename', 'clear'].indexOf(action) < 0) throw FinFail('BAD_REQUEST', '不支援的操作');
      return FinRepo.withLock(function () {
        var hidden = hiddenMerchantList();
        if (action === 'hide' || action === 'show') {
          hidden = saveHiddenMerchants(action === 'hide' ? hidden.concat([name]) : hidden.filter(function (m) { return m !== name; }));
          FinRepo.audit('修改', 'settings', HIDDEN_MERCHANTS_KEY, (action === 'hide' ? '隱藏商家建議：' : '恢復商家建議：') + name, env.device);
          return { name: name, hidden: action === 'hide', changed: 0 };
        }
        var newName = '';
        if (action === 'rename') {
          newName = FinValidate.safeText(str(p.newName)).slice(0, 40);
          if (!newName) throw FinFail('VALIDATION', '請輸入新的商家名稱', { errors: [{ field: 'newName', message: '請輸入新的商家名稱' }], warnings: [] });
          if (newName === name) throw FinFail('VALIDATION', '名稱沒有改變', { errors: [{ field: 'newName', message: '名稱沒有改變' }], warnings: [] });
        }
        var c = loadContext(env.now);
        var rows = c.txRows.filter(function (t) { return t.merchant && String(t.merchant).trim() === name; });
        var now = ts(env.now), moveToNote = action === 'clear' && !!p.moveToNote;
        rows.forEach(function (t) {
          var patch = { merchant: newName, updatedAt: now };
          if (moveToNote && String(t.note || '').indexOf(name) < 0) patch.note = (name + (t.note ? '；' + t.note : '')).slice(0, 500);
          FinRepo.updateRow('transactions', t._row, patch);
        });
        // 舊名稱不再用了：從隱藏清單拿掉（改名後的新名稱維持原本是否隱藏）
        if (hidden.indexOf(name) >= 0) saveHiddenMerchants(hidden.filter(function (m) { return m !== name; }));
        FinRepo.audit('修改', 'transactions', '', (action === 'rename' ? '商家改名：' + name + ' → ' + newName : '清除商家：' + name + (moveToNote ? '（移到備註）' : '')) + '，' + rows.length + ' 筆', env.device);
        return { name: name, newName: newName, changed: rows.length };
      });
    },
  };

  H.listTransactions = {
    fn: function (p, env) {
      var c = loadContext(env.now);
      var f = p.filters || {};
      var filters = {
        from: FinDates.isValid(f.from) ? f.from : '', to: FinDates.isValid(f.to) ? f.to : '', type: str(f.type), accountId: str(f.accountId),
        categoryId: str(f.categoryId), q: str(f.q).slice(0, 60), status: str(f.status), includeVoid: !!f.includeVoid,
        tag: str(f.tag).slice(0, 20), merchant: str(f.merchant).slice(0, 40), groupId: str(f.groupId).slice(0, 20),
      };
      var all = FinLedger.filterTransactions(c.txRows, filters, { accounts: c.accounts, categories: c.categories, instruments: c.instruments });
      var limit = Math.min(MAX_PAGE, Math.max(1, Number(p.limit) || 50));
      var offset = Math.max(0, Number(p.offset) || 0);
      var out = { items: all.slice(offset, offset + limit).map(pub), total: all.length };
      // p.totals：連同篩選結果的合計一起回傳（算全部符合的交易，不受 limit 影響）
      if (p.totals) out.totals = FinReport.listTotals(all, reportCtx(c));
      return out;
    },
  };

  H.monthSummary = {
    fn: function (p, env) {
      var ym = str(p.ym);
      if (!/^\d{4}-\d{2}$/.test(ym)) throw FinFail('BAD_REQUEST', '月份格式應為 yyyy-MM');
      var c = loadContext(env.now);
      var out = FinReport.monthSummary(c.txRows, reportCtx(c), ym);
      // 投資（交易頁月份統計第二行）：這個月的買入、賣出、股息、已實現、未實現變化；未來的月份不算
      var r = FinDates.monthRange(ym);
      if (r.from <= c.today) {
        var rep = investReportOf(c, r.from, r.to, true);
        if (!rep.empty && rep.summary.to >= r.from) out.invest = rep.summary;
      }
      return out;
    },
  };

  /** 全部價格歷史（投資報表一定要讀；同一次請求只讀一次） */
  function allPriceHistory(c) {
    if (c.__phAll) return c.__phAll;
    var map = {};
    FinRepo.goodRows('priceHistory').forEach(function (r) { if (r.date && r.symbol && r.close > 0) map[r.date + '|' + r.symbol] = r.close; });
    c.__phAll = map; c.__priceHistory = map;
    return map;
  }
  function investReportOf(c, from, to, noMonths) {
    return FinInvestReport.build(c.txRows, c.instruments, { base: c.base, today: c.today, prices: c.prices, priceHistory: allPriceHistory(c), from: from, to: to, noMonths: !!noMonths });
  }

  /** 投資報表（投資頁「報表」分頁）：p.from / p.to（yyyy-MM-dd，選填；沒給就是從第一筆投資紀錄到今天） */
  H.investReport = {
    fn: function (p, env) {
      var c = loadContext(env.now);
      var from = FinDates.isValid(str(p.from)) ? str(p.from) : '', to = FinDates.isValid(str(p.to)) ? str(p.to) : '';
      return investReportOf(c, from, to, false);
    },
  };

  /** 補抓歷史收盤價（報表缺歷史價格時按）：從第一筆投資紀錄前 10 天到昨天，持有過的標的與它們的計價幣別 */
  H.backfillPriceHistory = {
    fn: function (p, env) {
      var last = Number(cacheGet('backfillPrices:last') || 0);
      if (last && env.now - last < 60000) throw FinFail('BUSY', '剛剛才補抓過，請 1 分鐘後再試');
      cachePut('backfillPrices:last', String(env.now), 300);
      return FinRepo.withLock(function () {
        var c = loadContext(env.now);
        // 每檔從它第一筆交易的前 10 天開始補（計價幣別跟著用它的標的裡最早的那筆）
        var syms = {}, first = '';
        function mark(sym, date) { if (!sym || sym === c.base || !c.instruments[sym]) return; if (!syms[sym] || date < syms[sym]) syms[sym] = date; }
        c.txRows.forEach(function (t) {
          if (t.status !== '有效' || FinInvestReport.INVEST_TYPES.indexOf(t.type) < 0) return;
          if (!first || t.date < first) first = t.date;
          [t.dstSymbol, t.srcSymbol, t.relatedSymbol].forEach(function (s) { mark(s, t.date); });
        });
        Object.keys(syms).forEach(function (s) { var q = c.instruments[s].quote; if (q && q !== c.base) mark(q, syms[s]); });
        if (!first) return { added: 0, symbols: [], failed: [] };
        var firstDate = {};
        Object.keys(syms).forEach(function (s) { firstDate[s] = FinDates.addDays(syms[s], -10); });
        var res = FinJobs.backfillHistory({ from: FinDates.addDays(first, -10), to: FinDates.addDays(c.today, -1), symbols: Object.keys(syms).sort(), firstDate: firstDate, instruments: c.instruments, base: c.base });
        FinRepo.audit('補抓歷史價格', 'priceHistory', '', '新增 ' + res.added + ' 筆' + (res.failed.length ? '；查不到：' + res.failed.join('、') : ''), env.device);
        return res;
      });
    },
  };

  /**
   * 每月支出（給「每月支出」圖表）：最近 months 個月（含 endYm，預設本月）每個月的支出合計與各分類金額。
   * 規則同 monthSummary（FinFlow）：支出交易加總、退款抵銷同分類、回饋列成負的「回饋」（分類 FinFlow.REBATE_ID）；轉帳、買賣、調整、股息都不算。只回傳「支出」分類的金額（收入分類不列）。
   * 分期付款：不用購買當月的全額，改成每期金額算在該期出帳（結帳日）的月份，比較接近每個月實際要付的錢（帳本身不變）。
   * startYm：開始記帳的月份＝最早一筆「非分期」支出的月份，前端只顯示這個月以後。
   */
  /**
   * 每個月的支出（支出扣掉退款和回饋，分期依每期金額算在出帳月份）與收入；getMonthlyExpenses 和 getYearSummary 共用。
   * 回傳 { startYm, months: [{ym, expense, income, installment, byCategory, missing, items}] }
   */
  function expenseMonths(c, yms) {
    var ctx = reportCtx(c);
    var sched = installmentSchedules(c);
    var instTx = {};
    sched.forEach(function (sc) { instTx[sc.txId] = true; });
    var plainTx = c.txRows.filter(function (t) { return !instTx[t.id]; });
    var dec = c.instruments[c.base] ? c.instruments[c.base].decimals : 0;
    // 分期每期：{ ym: { categoryId: 基準幣別金額 } }；明細 instItemsByYm：{ ym: [這個月算進去的那一期] }
    var instByYm = {}, instItemsByYm = {};
    var note30 = function (t) { return String(t.note || '').slice(0, 30); };
    sched.forEach(function (sc) {
      var up = FinValuation.unitPrice(sc.symbol, c.instruments, c.prices, c.base, 0);
      if (up === null) return;
      sc.periods.forEach(function (pr) {
        var ym = FinDates.ymOf(pr.closeDate);
        if (!instByYm[ym]) instByYm[ym] = {};
        instByYm[ym][sc.tx.categoryId] = (instByYm[ym][sc.tx.categoryId] || 0) + pr.amount * up;
        (instItemsByYm[ym] || (instItemsByYm[ym] = [])).push({ id: sc.txId, date: sc.tx.date, closeDate: pr.closeDate, categoryId: sc.tx.categoryId, amount: FinMoney.round(pr.amount * up, dec),
          merchant: sc.tx.merchant || '', note: note30(sc.tx), account: sc.tx.srcAccount, kind: '分期', n: pr.n, terms: sc.terms, total: sc.total, symbol: sc.symbol });
      });
    });
    var startYm = '';
    plainTx.forEach(function (t) { if (t.status === '有效' && t.type === '支出' && (!startYm || t.date.slice(0, 7) < startYm)) startYm = t.date.slice(0, 7); });
    var want = {};
    yms.forEach(function (ym) { want[ym] = []; });
    plainTx.forEach(function (t) {
      if (t.status !== '有效') return;
      var x = FinFlow.classify(t, ctx);
      if (!x || !x.expense) return;
      var bucket = want[t.date.slice(0, 7)];
      if (!bucket) return;
      var up1 = FinValuation.unitPrice(x.symbol, c.instruments, c.prices, c.base, 0);
      if (up1 === null || x.qty === null) return;
      bucket.push({ id: t.id, date: t.date, categoryId: x.categoryId, amount: FinMoney.round(x.expense * x.qty * up1, dec), merchant: t.merchant || '', note: note30(t),
        account: x.account, kind: x.kind === 'spent' ? '支出' : x.kind === 'rebate' ? '回饋' : '退款', symbol: x.symbol, qty: x.qty });
    });
    var months = yms.map(function (ym) {
      var m = FinReport.monthSummary(plainTx, ctx, ym);
      var byCat = {};
      m.byCategory.forEach(function (x) { if (x.type === '支出') byCat[x.categoryId] = (byCat[x.categoryId] || 0) + x.amount; });
      var incomeByCat = {};
      m.byCategory.forEach(function (x) { if (x.type === '收入') incomeByCat[x.categoryId] = (incomeByCat[x.categoryId] || 0) + x.amount; });
      var instAmt = 0;
      Object.keys(instByYm[ym] || {}).forEach(function (cid) { byCat[cid] = (byCat[cid] || 0) + instByYm[ym][cid]; instAmt += instByYm[ym][cid]; });
      var cats = Object.keys(byCat).map(function (cid) { return { categoryId: cid, amount: FinMoney.round(byCat[cid], dec) }; })
        .filter(function (x) { return x.amount !== 0; });
      var incCats = Object.keys(incomeByCat).map(function (cid) { return { categoryId: cid, amount: FinMoney.round(incomeByCat[cid], dec) }; })
        .filter(function (x) { return x.amount !== 0; });
      return { ym: ym, expense: FinMoney.round(m.expense + instAmt, dec), income: m.income, installment: FinMoney.round(instAmt, dec), byCategory: cats, incomeByCategory: incCats,
        missing: m.missing, items: want[ym].concat(instItemsByYm[ym] || []) };
    });
    return { startYm: startYm || FinDates.ymOf(c.today), months: months };
  }

  H.getMonthlyExpenses = {
    fn: function (p, env) {
      var c = loadContext(env.now);
      var months = Math.max(1, Math.min(24, Math.floor(Number(p.months) || 6)));
      var endYm = /^\d{4}-\d{2}$/.test(str(p.endYm)) ? str(p.endYm) : FinDates.ymOf(c.today);
      var yms = [];
      for (var i = months - 1; i >= 0; i--) yms.push(FinDates.addMonths(endYm, -i));
      var r = expenseMonths(c, yms);
      var out = r.months.map(function (m) { return { ym: m.ym, expense: m.expense, installment: m.installment, byCategory: m.byCategory, missing: m.missing, items: m.items }; });
      return { base: c.base, today: c.today, startYm: r.startYm, months: out };
    },
  };

  /**
   * 年度總覽：這一年和前一年每個月的支出（含分類）與收入，加上這一年最大筆的 12 筆支出（房租、保險、年費這種）。
   * 今年的話 cutoffMonth＝這個月，畫面用來比「去年同期」（1 月到這個月）。
   */
  H.getYearSummary = {
    fn: function (p, env) {
      var c = loadContext(env.now);
      var thisYear = Number(c.today.slice(0, 4));
      var year = Math.floor(Number(p.year) || thisYear);
      if (year < 2000 || year > thisYear) throw FinFail('VALIDATION', '年份不正確', { errors: [{ field: 'year', message: '年份不正確' }], warnings: [] });
      var yms = [];
      for (var y = year - 1; y <= year; y++) for (var m = 1; m <= 12; m++) yms.push(y + '-' + (m < 10 ? '0' : '') + m);
      var r = expenseMonths(c, yms);
      var slim = function (mm) { return { ym: mm.ym, expense: mm.expense, income: mm.income, installment: mm.installment, byCategory: mm.byCategory, incomeByCategory: mm.incomeByCategory, missing: mm.missing }; };
      var cur = r.months.slice(12), prev = r.months.slice(0, 12);
      var cutoff = year === thisYear ? Number(c.today.slice(5, 7)) : 12;
      var top = [];
      cur.slice(0, cutoff).forEach(function (mm) { mm.items.forEach(function (x) { if (x.kind !== '退款' && x.kind !== '回饋') top.push(x); }); });
      top.sort(function (a, b) { return b.amount - a.amount || (a.date < b.date ? 1 : -1); });
      return { base: c.base, today: c.today, year: year, startYm: r.startYm, cutoffMonth: cutoff,
        months: cur.map(slim), prevMonths: prev.map(slim), topItems: top.slice(0, 12) };
    },
  };

  H.addTransaction = {
    fn: function (p, env) {
      if (!p.tx || typeof p.tx !== 'object') throw FinFail('BAD_REQUEST', '缺少交易資料');
      var requestId = str(p.requestId).slice(0, 64);
      return FinRepo.withLock(function () {
        if (requestId) {
          var prev = cacheGet('req:' + requestId);
          if (prev) return JSON.parse(prev); // 網路重送：回傳第一次的結果，不重複新增
        }
        var c = loadContext(env.now);
        var res = FinValidate.validateTransaction(p.tx, validationCtx(c, null));
        if (!res.ok) throw failValidation(res);
        var t = res.tx;
        // 轉帳／換匯的手續費：另外產生一筆同群組的「支出」（分類：手續費），從轉出帳戶扣，跟主交易一起寫入
        var feeAmount = Number(p.tx.feeAmount) || 0;
        var feeTx = null;
        if (feeAmount > 0 && (t.type === '轉帳' || t.type === '換匯')) {
          var feeCat = c.categoryRows.filter(function (x) { return x.type === '支出' && x.name === '手續費' && x.active !== false; })[0]
            || c.categoryRows.filter(function (x) { return x.type === '支出' && x.name === '金融費用'; })[0];
          if (!feeCat) throw FinFail('VALIDATION', '找不到「手續費」支出分類，請先到分類新增', { errors: [{ field: 'feeAmount', message: '找不到「手續費」分類' }], warnings: [] });
          var feeRes = FinValidate.validateTransaction({ type: '支出', date: t.date, srcAccount: t.srcAccount, srcSymbol: t.srcSymbol, srcQty: feeAmount, categoryId: feeCat.id, note: '手續費', tags: t.tags }, validationCtx(c, null));
          if (!feeRes.ok) throw FinFail('VALIDATION', '手續費：' + (feeRes.errors[0] || {}).message, { errors: feeRes.errors.map(function (e) { return { field: 'feeAmount', message: e.message }; }), warnings: [] });
          feeTx = feeRes.tx;
        }
        // 拆帳：一次刷卡（同帳戶、同日期）拆成好幾個分類，各記一筆「支出」、同一個群組；各行金額加起來要剛好等於總額。
        // 某一行是「幫別人代墊」（kind: '代墊'）時，那一行記成「轉帳」到應收帳戶（例如「代墊款」），之後對方還錢再從應收帳戶轉出。
        // dstAccount 是 '__new__' 時用 newAccountName（預設「代墊款」）找同名的應收帳戶，沒有就新建
        // 混合付款（payments）：同一筆消費有一部分用其他帳戶付（例如信用卡 229＋pandapay 餘額 4），其他帳戶各付多少、主要付款帳戶付剩下的；
        // 跟拆帳可以一起用：其他帳戶付的錢先分給自己的消費（照行的順序），再分給代墊，每一段各記一筆、同一個群組
        var createdAccount = null, newAccts = {};
        var hasSplits = Array.isArray(p.splits) && p.splits.length > 0;
        var pays = Array.isArray(p.payments) ? p.payments : [];
        if (hasSplits || pays.length) {
          var vfail = function (field, msg) { return FinFail('VALIDATION', msg, { errors: [{ field: field, message: msg }], warnings: [] }); };
          if (t.type !== '支出') throw vfail(hasSplits ? 'splits' : 'payments', '只有「支出」可以拆帳或混合付款');
          if (hasSplits && (p.splits.length < 2 || p.splits.length > 10)) throw vfail('splits', '拆帳請分成 2～10 個分類');
          if (pays.length > 3) throw vfail('payments', '混合付款最多再加 3 個付款帳戶');
          var sInst = c.instruments[t.srcSymbol], sDec = sInst ? sInst.decimals : 0;
          var totalUnits = FinMoney.toUnits(t.srcQty, sDec);
          var payQ = [], payUnitsSum = 0, seenAcct = {};
          seenAcct[t.srcAccount] = true;
          pays.forEach(function (pp, i) {
            var pid = str(pp && pp.account), pa = c.accounts[pid];
            var pre = '其他付款第 ' + (i + 1) + ' 個：';
            if (!pa) throw vfail('pay' + i + 'Acct', pre + '請選擇付款帳戶');
            if (!pa.active) throw vfail('pay' + i + 'Acct', pre + '帳戶「' + pa.name + '」已停用');
            if (['貸款', '應收', '應付'].indexOf(pa.type) >= 0) throw vfail('pay' + i + 'Acct', pre + '不能用「' + pa.type + '」帳戶付款');
            if (seenAcct[pid]) throw vfail('pay' + i + 'Acct', pre + (pid === t.srcAccount ? '跟主要付款帳戶一樣' : '付款帳戶重複了'));
            seenAcct[pid] = true;
            var amt = Number(pp.amount);
            if (!(amt > 0)) throw vfail('pay' + i + 'Amt', pre + '金額要大於 0');
            if (!FinMoney.fitsDecimals(amt, sDec)) throw vfail('pay' + i + 'Amt', pre + t.srcSymbol + ' 最多 ' + sDec + ' 位小數');
            var pu = FinMoney.toUnits(amt, sDec);
            payUnitsSum += pu; payQ.push({ account: pid, units: pu });
          });
          if (payQ.length && payUnitsSum >= totalUnits) throw vfail('payments', '其他付款加起來要少於總額（全部用同一個帳戶付的話，直接選那個帳戶就好）');
          var lines = hasSplits ? p.splits : [{ categoryId: p.tx.categoryId, amount: p.tx.srcQty }];
          var legs = [], sumUnits = 0;
          var hasExpense = lines.some(function (sp) { return !(sp && sp.kind === '代墊'); });
          if (!hasExpense) throw vfail('splits', '全部都是代墊的話，請直接記一筆「轉帳」到代墊帳戶');
          lines.forEach(function (sp, i) {
            var legIn = {};
            Object.keys(p.tx).forEach(function (k) { legIn[k] = p.tx[k]; });
            legIn.srcQty = sp && sp.amount; legIn.categoryId = sp && sp.categoryId;
            if (sp && str(sp.note)) legIn.note = str(sp.note);
            if (sp && sp.kind === '代墊') {
              var dstId = str(sp.dstAccount);
              if (!dstId || dstId === '__new__') {
                var nm = FinValidate.safeText(str(sp.newAccountName)).slice(0, 30) || '代墊款';
                var aa = advanceAccount(c, env, nm, newAccts);
                if (aa.__new) createdAccount = aa;
                dstId = aa.id;
              }
              var da = c.accounts[dstId];
              if (!da || da.type !== '應收') throw FinFail('VALIDATION', '第 ' + (i + 1) + ' 行：代墊要選「應收」類型的帳戶', { errors: [{ field: 'split' + i + 'Cat', message: '代墊要選應收帳戶' }], warnings: [] });
              legIn.type = '轉帳'; legIn.categoryId = ''; legIn.dstAccount = dstId; legIn.dstSymbol = legIn.srcSymbol; legIn.dstQty = legIn.srcQty;
            }
            var lr = FinValidate.validateTransaction(legIn, validationCtx(c, null));
            if (!lr.ok) throw FinFail('VALIDATION', (hasSplits ? '第 ' + (i + 1) + ' 行：' : '') + (lr.errors[0] || {}).message, { errors: lr.errors.map(function (e) { return { field: hasSplits ? 'split' + i + (e.field === 'categoryId' || e.field === 'dstAccount' ? 'Cat' : 'Amt') : e.field, message: e.message }; }), warnings: [] });
            if (lr.tx.type === '轉帳' && p.tx.settleDate) lr.tx.settleDate = str(p.tx.settleDate); // 信用卡入帳日跟同一次刷卡一致
            sumUnits += FinMoney.toUnits(lr.tx.srcQty, sDec);
            legs.push(lr.tx);
          });
          if (sumUnits !== totalUnits) throw FinFail('VALIDATION', '各分類金額加起來（' + FinMoney.fromUnits(sumUnits, sDec) + '）要等於總額 ' + t.srcQty, { errors: [{ field: 'splits', message: '各分類金額加起來要等於總額' }], warnings: [] });
          if (payQ.length) {
            // 其他帳戶付的錢：先分給自己的消費，再分給代墊
            var alloc = legs.map(function () { return { rem: 0, pieces: [] }; });
            var qi = 0;
            legs.map(function (lg, i) { return i; }).sort(function (x, y) { return (legs[x].type === '支出' ? 0 : 1) - (legs[y].type === '支出' ? 0 : 1) || x - y; }).forEach(function (i) {
              var rem = FinMoney.toUnits(legs[i].srcQty, sDec);
              while (rem > 0 && qi < payQ.length) {
                var take = Math.min(rem, payQ[qi].units);
                alloc[i].pieces.push({ account: payQ[qi].account, units: take });
                rem -= take; payQ[qi].units -= take;
                if (payQ[qi].units === 0) qi++;
              }
              alloc[i].rem = rem;
            });
            var mixed = [];
            legs.forEach(function (lg, i) {
              if (alloc[i].rem > 0) {
                lg.srcQty = FinMoney.fromUnits(alloc[i].rem, sDec);
                if (lg.type === '轉帳') lg.dstQty = lg.srcQty;
                mixed.push(lg);
              }
              alloc[i].pieces.forEach(function (pc) {
                var cp = {};
                Object.keys(lg).forEach(function (k) { cp[k] = lg[k]; });
                cp.srcAccount = pc.account; cp.srcQty = FinMoney.fromUnits(pc.units, sDec); cp.settleDate = '';
                if (cp.type === '轉帳') cp.dstQty = cp.srcQty;
                var pr = FinValidate.validateTransaction(cp, validationCtx(c, null));
                if (!pr.ok) throw vfail('payments', '其他付款：' + (pr.errors[0] || {}).message);
                mixed.push(pr.tx);
              });
            });
            legs = mixed;
          }
          if (createdAccount) {
            delete createdAccount.__new;
            FinRepo.append('accounts', [createdAccount]);
            FinRepo.audit('新增', 'accounts', createdAccount.id, createdAccount.name + '（代墊時自動建立）', env.device);
          }
          var sIds = FinRepo.nextIds('transactions', legs.length);
          var sNow = ts(env.now);
          legs.forEach(function (lg, i) { lg.id = sIds[i]; lg.groupId = sIds[0]; lg.createdAt = sNow; lg.updatedAt = sNow; });
          FinRepo.append('transactions', legs);
          FinRepo.audit('新增', 'transactions', sIds[0], (hasSplits ? '拆帳' : '') + (payQ.length ? '混合付款' : '') + ' ' + legs.length + ' 筆：' + summarizeTx(t), env.device);
          var sOut = { tx: pub(legs[0]), split: legs.map(pub), fee: null, warnings: res.warnings, createdAccount: createdAccount ? pub(createdAccount) : null };
          if (requestId) cachePut('req:' + requestId, JSON.stringify(sOut), 600);
          return sOut;
        }
        var ids = FinRepo.nextIds('transactions', feeTx ? 2 : 1);
        t.id = ids[0];
        t.createdAt = ts(env.now); t.updatedAt = t.createdAt;
        if (feeTx) { t.groupId = t.id; feeTx.id = ids[1]; feeTx.groupId = t.id; feeTx.relatedTxId = t.id; feeTx.createdAt = t.createdAt; feeTx.updatedAt = t.createdAt; }
        FinRepo.append('transactions', feeTx ? [t, feeTx] : [t]);
        FinRepo.audit('新增', 'transactions', t.id, summarizeTx(t) + (feeTx ? '（含手續費 ' + feeAmount + '）' : ''), env.device);
        var out = { tx: pub(t), fee: feeTx ? pub(feeTx) : null, warnings: res.warnings };
        if (requestId) cachePut('req:' + requestId, JSON.stringify(out), 600);
        return out;
      });
    },
  };

  /** 代墊用的應收帳戶：找這個名稱的應收帳戶（啟用中），沒有就準備一個新的（同一次拆帳同名只建一次；一次拆帳最多新建一個） */
  function advanceAccount(c, env, name, made) {
    if (made[name]) return made[name];
    var found = c.accountRows.filter(function (a) { return a.type === '應收' && a.active !== false && a.name === name; })[0];
    if (found) return found;
    if (Object.keys(made).length) throw FinFail('VALIDATION', '一次拆帳只能新增一個代墊帳戶', { errors: [{ field: 'splits', message: '一次拆帳只能新增一個代墊帳戶' }], warnings: [] });
    if (c.accountRows.some(function (a) { return a.name.toLowerCase() === name.toLowerCase(); })) throw FinFail('VALIDATION', '已經有叫「' + name + '」的帳戶（不是應收類型或已停用），請換個名稱', { errors: [{ field: 'splits', message: '帳戶名稱重複' }], warnings: [] });
    var maxSort = 0;
    c.accountRows.forEach(function (x) { if (x.sort !== null && x.sort > maxSort) maxSort = x.sort; });
    var now = ts(env.now);
    var a = { id: FinRepo.nextIds('accounts', 1)[0], name: name, institution: '', type: '應收', defaultSymbol: c.base || 'TWD',
      sort: maxSort + 10, active: true, note: '幫別人先付的錢，對方還錢時從這裡「收回」', createdAt: now, updatedAt: now };
    // 先放在記憶體裡給驗證用，整筆拆帳都檢查通過後才真的寫進試算表（見 addTransaction）
    c.accountRows.push(a); c.accounts[a.id] = a;
    a.__new = true; made[name] = a;
    return a;
  }

  function loadTxForWrite(c, id) {
    var row = FinRepo.findById('transactions', id);
    if (!row) throw FinFail('NOT_FOUND', '找不到交易 ' + id);
    if (row._bad) throw FinFail('DATA_BAD', '這筆交易的資料有問題（' + row._bad.join('；') + '），請直接在試算表修正');
    return row;
  }

  H.updateTransaction = {
    fn: function (p, env) {
      if (!p.tx || typeof p.tx !== 'object') throw FinFail('BAD_REQUEST', '缺少交易資料');
      return FinRepo.withLock(function () {
        var c = loadContext(env.now);
        var row = loadTxForWrite(c, str(p.id));
        if (row.status === '作廢') throw FinFail('VOIDED', '已作廢的交易不能編輯，請先還原');
        checkExpected(row, p.expectedUpdatedAt);
        var existing = pub(row);
        var res = FinValidate.validateTransaction(p.tx, validationCtx(c, existing));
        if (!res.ok) throw failValidation(res);
        var t = res.tx;
        t.updatedAt = ts(env.now);
        var patch = {};
        FinSchema.TABLES.transactions.cols.forEach(function (col) {
          if (col.key === 'id' || col.key === 'createdAt' || col.key === 'status' || col.key === 'plannedDate' || col.key === 'recurringId') return;
          patch[col.key] = t[col.key];
        });
        FinRepo.updateRow('transactions', row._row, patch);
        t.id = existing.id; t.createdAt = existing.createdAt; t.status = existing.status;
        FinRepo.audit('修改', 'transactions', t.id, '改為：' + summarizeTx(t), env.device);
        return { tx: pub(t), warnings: res.warnings };
      });
    },
  };

  /**
   * 整組改日期：拆帳／混合付款這類「新增時一起建立」的交易，同一筆消費的每一行一起改日期。
   * 每一行都先檢查過（跟單筆編輯同一套檢查）才開始寫入，不會只改到一半；沒有群組的交易就只改那一筆。
   */
  H.setGroupDate = {
    fn: function (p, env) {
      var date = str(p.date);
      return FinRepo.withLock(function () {
        var c = loadContext(env.now);
        var row = loadTxForWrite(c, str(p.id));
        if (row.status === '作廢') throw FinFail('VOIDED', '已作廢的交易不能編輯，請先還原');
        checkExpected(row, p.expectedUpdatedAt);
        var targets = row.groupId ? c.txRows.filter(function (t) { return t.groupId === row.groupId && t.status !== '作廢'; }) : [row];
        if (!targets.some(function (t) { return t.id === row.id; })) targets.push(row);
        var now = ts(env.now), warnings = [];
        var plans = targets.map(function (t) {
          var r2 = t.id === row.id ? row : loadTxForWrite(c, t.id);
          var existing = pub(r2);
          var input = Object.assign({}, existing, { date: date });
          var res = FinValidate.validateTransaction(input, validationCtx(c, existing));
          if (!res.ok) {
            var first = res.errors.length ? res.errors[0] : { field: 'date', message: '資料不正確' };
            // 入帳日比新的日期早：請使用者先處理那一行（自動清掉入帳日會讓它跑到別期帳單）
            var msg = first.field === 'settleDate' ? '其中一行（' + summarizeTx(existing) + '）記了入帳日 ' + existing.settleDate + '，比新的日期早；請先點那一行把入帳日改掉或清掉' : first.message;
            throw FinFail('VALIDATION', msg, { errors: [{ field: 'date', message: msg }], warnings: [] });
          }
          (res.warnings || []).forEach(function (w) { if (warnings.indexOf(w) < 0) warnings.push(w); });
          return { row: r2, existing: existing, date: res.tx.date, settleDate: res.tx.settleDate };
        });
        var outs = plans.map(function (pl) {
          FinRepo.updateRow('transactions', pl.row._row, { date: pl.date, settleDate: pl.settleDate, updatedAt: now });
          var o = Object.assign({}, pl.existing, { date: pl.date, settleDate: pl.settleDate, updatedAt: now });
          FinRepo.audit('修改', 'transactions', o.id, '改日期 ' + pl.existing.date + ' → ' + pl.date + '：' + summarizeTx(o), env.device);
          return o;
        });
        return { tx: outs.filter(function (o) { return o.id === row.id; })[0], txs: outs, warnings: warnings };
      });
    },
  };

  function setStatus(from, to, action) {
    return {
      fn: function (p, env) {
        return FinRepo.withLock(function () {
          var c = loadContext(env.now);
          var row = loadTxForWrite(c, str(p.id));
          if (from.indexOf(row.status) < 0) throw FinFail('BAD_STATE', '這筆交易目前的狀態是「' + row.status + '」，不能' + action);
          checkExpected(row, p.expectedUpdatedAt);
          var now = ts(env.now);
          // wholeGroup：拆帳的一整組一起作廢／還原
          var targets = p.wholeGroup && row.groupId ? c.txRows.filter(function (t) { return t.groupId === row.groupId && from.indexOf(t.status) >= 0; }) : [row];
          if (!targets.some(function (t) { return t.id === row.id; })) targets.push(row);
          // 「確認後轉到」連帶產生的轉帳（關聯交易ID＝這筆收入）跟著一起處理，不留下孤兒轉帳：
          // 作廢收入 → 連帶的轉帳一起作廢；還原收入 → 只還原「當初跟它同一次一起作廢」的轉帳（更新時間相同），你另外單獨作廢的不動
          targets.slice().forEach(function (src) {
            if (src.type !== '收入') return;
            c.txRows.forEach(function (t) {
              if (t.type !== '轉帳' || t.relatedTxId !== src.id || from.indexOf(t.status) < 0) return;
              if (to === '有效' && String(t.updatedAt) !== String(src.updatedAt)) return;
              if (!targets.some(function (x) { return x.id === t.id; })) targets.push(t);
            });
          });
          var outs = targets.map(function (t) {
            var r2 = t.id === row.id ? row : FinRepo.findById('transactions', t.id);
            FinRepo.updateRow('transactions', r2._row, { status: to, updatedAt: now });
            FinRepo.audit(action, 'transactions', r2.id, summarizeTx(r2), env.device);
            var o = pub(r2); o.status = to; o.updatedAt = now; return o;
          });
          var out = outs.filter(function (o) { return o.id === row.id; })[0];
          return targets.length > 1 ? { tx: out, txs: outs } : { tx: out };
        });
      },
    };
  }
  H.voidTransaction = setStatus(['有效', '待確認'], '作廢', '作廢');
  H.restoreTransaction = setStatus(['作廢'], '有效', '還原');

  // ---------- 帳戶 ----------
  function validateAccountInput(a, c, isNew, existing) {
    var errors = [];
    var name = str(a.name);
    if (!name) errors.push({ field: 'name', message: '請輸入帳戶名稱' });
    else if (name.length > 40) errors.push({ field: 'name', message: '帳戶名稱最多 40 字' });
    else {
      var dup = c.accountRows.some(function (x) { return x.id !== (existing ? existing.id : '') && x.name.toLowerCase() === name.toLowerCase(); });
      if (dup) errors.push({ field: 'name', message: '已經有同名的帳戶「' + name + '」' });
    }
    var type = str(a.type);
    if (FinSchema.ENUMS.accountTypes.indexOf(type) < 0) errors.push({ field: 'type', message: '請選擇帳戶類型' });
    var sym = str(a.defaultSymbol) || 'TWD';
    var inst = c.instruments[sym];
    if (!inst || (!inst.active && !(existing && existing.defaultSymbol === sym))) errors.push({ field: 'defaultSymbol', message: '找不到預設幣別「' + sym + '」' });
    var institution = str(a.institution), note = str(a.note);
    if (institution.length > 40) errors.push({ field: 'institution', message: '機構最多 40 字' });
    if (note.length > 200) errors.push({ field: 'note', message: '備註最多 200 字' });
    var sort = a.sort === undefined || a.sort === null || a.sort === '' ? null : Number(a.sort);
    if (sort !== null && !isFinite(sort)) errors.push({ field: 'sort', message: '排序必須是數字' });
    return { errors: errors, value: { name: name, type: type, defaultSymbol: sym, institution: FinValidate.safeText(institution), note: FinValidate.safeText(note), sort: sort } };
  }

  H.upsertAccount = {
    fn: function (p, env) {
      var a = p.account;
      if (!a || typeof a !== 'object') throw FinFail('BAD_REQUEST', '缺少帳戶資料');
      return FinRepo.withLock(function () {
        var c = loadContext(env.now);
        var existing = a.id ? FinRepo.findById('accounts', str(a.id)) : null;
        if (a.id && !existing) throw FinFail('NOT_FOUND', '找不到帳戶 ' + a.id);
        if (existing && existing._bad) throw FinFail('DATA_BAD', '這個帳戶的資料有問題，請直接在試算表修正');
        if (existing) checkExpected(existing, p.expectedUpdatedAt);
        var r = validateAccountInput(a, c, !existing, existing);
        if (r.errors.length) throw FinFail('VALIDATION', r.errors[0].message, { errors: r.errors, warnings: [] });
        var now = ts(env.now), v = r.value, out;
        if (existing) {
          var patch = { name: v.name, type: v.type, defaultSymbol: v.defaultSymbol, institution: v.institution, note: v.note, updatedAt: now };
          if (v.sort !== null) patch.sort = v.sort;
          FinRepo.updateRow('accounts', existing._row, patch);
          out = pub(existing); Object.keys(patch).forEach(function (k) { out[k] = patch[k]; });
          FinRepo.audit('修改', 'accounts', out.id, out.name, env.device);
        } else {
          var maxSort = 0;
          c.accountRows.forEach(function (x) { if (x.sort !== null && x.sort > maxSort) maxSort = x.sort; });
          out = { id: FinRepo.nextIds('accounts', 1)[0], name: v.name, institution: v.institution, type: v.type, defaultSymbol: v.defaultSymbol,
            sort: v.sort !== null ? v.sort : maxSort + 10, active: true, note: v.note, createdAt: now, updatedAt: now };
          FinRepo.append('accounts', [out]);
          FinRepo.audit('新增', 'accounts', out.id, out.name, env.device);
        }
        return { account: out };
      });
    },
  };

  H.setAccountActive = {
    fn: function (p, env) {
      return FinRepo.withLock(function () {
        var c = loadContext(env.now);
        var row = FinRepo.findById('accounts', str(p.id));
        if (!row) throw FinFail('NOT_FOUND', '找不到帳戶');
        var active = !!p.active, warnings = [];
        if (!active) {
          var nonzero = computeAll(c).balances.filter(function (b) { return b.accountId === row.id; });
          if (nonzero.length) warnings.push('這個帳戶還有餘額，停用後仍會計入淨值；建議先把餘額轉出或調整為 0');
        }
        var now = ts(env.now);
        FinRepo.updateRow('accounts', row._row, { active: active, updatedAt: now });
        FinRepo.audit(active ? '啟用' : '停用', 'accounts', row.id, row.name, env.device);
        var out = pub(row); out.active = active; out.updatedAt = now;
        return { account: out, warnings: warnings };
      });
    },
  };

  // ---------- 分類 ----------
  H.upsertCategory = {
    fn: function (p, env) {
      var g = p.category;
      if (!g || typeof g !== 'object') throw FinFail('BAD_REQUEST', '缺少分類資料');
      return FinRepo.withLock(function () {
        var c = loadContext(env.now);
        var existing = g.id ? FinRepo.findById('categories', str(g.id)) : null;
        if (g.id && !existing) throw FinFail('NOT_FOUND', '找不到分類 ' + g.id);
        if (existing && existing._bad) throw FinFail('DATA_BAD', '這個分類的資料有問題，請直接在試算表修正');
        if (existing) checkExpected(existing, p.expectedUpdatedAt);
        var errors = [];
        var name = str(g.name), type = existing ? existing.type : str(g.type), parentId = str(g.parentId), icon = str(g.icon), color = str(g.color);
        if (existing && existing.type === '系統') errors.push({ field: 'name', message: '系統分類不能修改' });
        if (existing && g.type && str(g.type) !== existing.type) errors.push({ field: 'type', message: '分類建立後不能改「收入／支出」類型，請新增一個分類' });
        if (type !== '收入' && type !== '支出' && !(existing && existing.type === '系統')) errors.push({ field: 'type', message: '請選擇「收入」或「支出」' });
        if (!name) errors.push({ field: 'name', message: '請輸入分類名稱' });
        else if (name.length > 30) errors.push({ field: 'name', message: '分類名稱最多 30 字' });
        if (icon.length > 8) errors.push({ field: 'icon', message: '圖示請用 1 個 emoji' });
        if (color && !/^#[0-9a-fA-F]{6}$/.test(color)) errors.push({ field: 'color', message: '顏色格式應為 #RRGGBB' });
        if (parentId) {
          var parent = c.categories[parentId];
          if (!parent) errors.push({ field: 'parentId', message: '找不到上層分類' });
          else if (parent.parentId) errors.push({ field: 'parentId', message: '分類最多兩層' });
          else if (parent.type !== type) errors.push({ field: 'parentId', message: '上層分類的類型必須相同' });
          else if (existing && existing.id === parentId) errors.push({ field: 'parentId', message: '不能把自己當上層' });
          if (existing && c.categoryRows.some(function (x) { return x.parentId === existing.id; })) errors.push({ field: 'parentId', message: '這個分類底下還有子分類，不能再放到別的分類底下' });
        }
        if (name && !errors.length) {
          var dup = c.categoryRows.filter(function (x) { return x.id !== (existing ? existing.id : '') && x.type === type && x.parentId === parentId && x.name === name; })[0];
          if (dup) errors.push({ field: 'name', message: '同一層已經有「' + name + '」' + (dup.active ? '' : '，只是停用中；到「設定 → 分類管理」點它按「重新啟用」就可以用') });
        }
        var sort = g.sort === undefined || g.sort === null || g.sort === '' ? null : Number(g.sort);
        if (sort !== null && !isFinite(sort)) errors.push({ field: 'sort', message: '排序必須是數字' });
        if (errors.length) throw FinFail('VALIDATION', errors[0].message, { errors: errors, warnings: [] });

        var now = ts(env.now), out;
        if (existing) {
          var patch = { name: FinValidate.safeText(name), parentId: parentId, icon: icon, color: color || existing.color, updatedAt: now };
          if (sort !== null) patch.sort = sort;
          FinRepo.updateRow('categories', existing._row, patch);
          out = pub(existing); Object.keys(patch).forEach(function (k) { out[k] = patch[k]; });
          FinRepo.audit('修改', 'categories', out.id, out.name, env.device);
        } else {
          var maxSort = 0;
          c.categoryRows.forEach(function (x) { if (x.type === type && x.parentId === parentId && x.sort !== null && x.sort < 900 && x.sort > maxSort) maxSort = x.sort; });
          out = { id: FinRepo.nextIds('categories', 1)[0], type: type, parentId: parentId, name: FinValidate.safeText(name), icon: icon, color: color || '#b3a58c',
            sort: sort !== null ? sort : maxSort + 10, active: true, createdAt: now, updatedAt: now };
          FinRepo.append('categories', [out]);
          FinRepo.audit('新增', 'categories', out.id, out.name, env.device);
        }
        return { category: out };
      });
    },
  };

  H.setCategoryActive = {
    fn: function (p, env) {
      return FinRepo.withLock(function () {
        loadContext(env.now);
        var row = FinRepo.findById('categories', str(p.id));
        if (!row) throw FinFail('NOT_FOUND', '找不到分類');
        if (row.type === '系統') throw FinFail('VALIDATION', '系統分類不能停用');
        var active = !!p.active, now = ts(env.now);
        FinRepo.updateRow('categories', row._row, { active: active, updatedAt: now });
        FinRepo.audit(active ? '啟用' : '停用', 'categories', row.id, row.name, env.device);
        var out = pub(row); out.active = active; out.updatedAt = now;
        return { category: out };
      });
    },
  };

  // ---------- 標的（股票／ETF／加密貨幣／貨幣） ----------
  function validateInstrumentInput(a, c, existing) {
    var errors = [];
    var symbol = str(a.symbol).toUpperCase();
    if (!symbol) errors.push({ field: 'symbol', message: '請輸入標的代號' });
    else if (symbol.length > 20) errors.push({ field: 'symbol', message: '標的代號最多 20 字' });
    else if (!existing && c.instruments[symbol]) errors.push({ field: 'symbol', message: '已經有這個標的代號' });
    else if (existing && existing.symbol !== symbol) errors.push({ field: 'symbol', message: '標的代號建立後不能修改' });
    var name = str(a.name);
    if (!name) errors.push({ field: 'name', message: '請輸入標的名稱' });
    else if (name.length > 60) errors.push({ field: 'name', message: '標的名稱最多 60 字' });
    var type = str(a.type);
    if (FinSchema.ENUMS.instrumentTypes.indexOf(type) < 0) errors.push({ field: 'type', message: '請選擇標的類型' });
    var quote = str(a.quote) || 'TWD';
    var quoteInst = c.instruments[quote];
    if (type !== '法幣') {
      if (!quoteInst || quoteInst.type !== '法幣') errors.push({ field: 'quote', message: '計價幣別必須是已存在的法幣標的' });
    } else if (quote !== symbol) {
      errors.push({ field: 'quote', message: '法幣的計價幣別必須是自己' });
    }
    var decimals = a.decimals === undefined || a.decimals === null || a.decimals === '' ? 0 : Number(a.decimals);
    if (!isFinite(decimals) || decimals < 0 || decimals > 8 || Math.floor(decimals) !== decimals) errors.push({ field: 'decimals', message: '小數位數必須是 0～8 的整數' });
    var priceSource = str(a.priceSource) || '手動';
    if (FinSchema.ENUMS.priceSources.indexOf(priceSource) < 0) errors.push({ field: 'priceSource', message: '請選擇價格來源' });
    var quoteCode = str(a.quoteCode), note = str(a.note);
    if (quoteCode.length > 60) errors.push({ field: 'quoteCode', message: '行情代碼最多 60 字' });
    if (note.length > 200) errors.push({ field: 'note', message: '備註最多 200 字' });
    return { errors: errors, value: { symbol: symbol, name: FinValidate.safeText(name), type: type, quote: quote, decimals: decimals, priceSource: priceSource, quoteCode: quoteCode, note: FinValidate.safeText(note) } };
  }

  H.upsertInstrument = {
    fn: function (p, env) {
      var a = p.instrument;
      if (!a || typeof a !== 'object') throw FinFail('BAD_REQUEST', '缺少標的資料');
      var isNew = a.isNew !== false; // 標的以代號本身當主鍵，不是自動編號，一律靠前端明確標示是新增還是編輯
      return FinRepo.withLock(function () {
        var c = loadContext(env.now);
        var symbolIn = str(a.symbol).toUpperCase();
        var existing = symbolIn ? FinRepo.findById('instruments', symbolIn) : null;
        if (!isNew) {
          if (!existing) throw FinFail('NOT_FOUND', '找不到標的 ' + symbolIn);
          if (existing._bad) throw FinFail('DATA_BAD', '這個標的的資料有問題，請直接在試算表修正');
          checkExpected(existing, p.expectedUpdatedAt);
        }
        var r = validateInstrumentInput(a, c, isNew ? null : existing);
        if (r.errors.length) throw FinFail('VALIDATION', r.errors[0].message, { errors: r.errors, warnings: [] });
        var now = ts(env.now), v = r.value, out;
        if (!isNew) {
          var patch = { name: v.name, type: v.type, quote: v.quote, decimals: v.decimals, priceSource: v.priceSource, quoteCode: v.quoteCode, note: v.note, updatedAt: now };
          FinRepo.updateRow('instruments', existing._row, patch);
          out = pub(existing); Object.keys(patch).forEach(function (k) { out[k] = patch[k]; });
          FinRepo.audit('修改', 'instruments', out.symbol, out.name, env.device);
          // 改了價格來源或行情代碼：同步「價格」分頁的現價公式（GOOGLEFINANCE 才有公式；改成其他來源就清掉公式，上次有效價保留）
          if (v.priceSource !== existing.priceSource || v.quoteCode !== existing.quoteCode) {
            try {
              var pr = FinRepo.findById('prices', out.symbol);
              if (pr) FinRepo.setCells('prices', pr._row, { price: priceFormulaFor(out), quote: out.quote }, { allowFormulas: true });
              else FinRepo.append('prices', [{ symbol: out.symbol, price: priceFormulaFor(out), lastValid: '', quote: out.quote, updatedAt: '', status: '尚未更新' }], { allowFormulas: true });
            } catch (e) { /* 價格表若不存在不影響標的修改 */ }
          }
        } else {
          out = { symbol: v.symbol, name: v.name, type: v.type, quote: v.quote, decimals: v.decimals, priceSource: v.priceSource, quoteCode: v.quoteCode, active: true, note: v.note, createdAt: now, updatedAt: now };
          FinRepo.append('instruments', [out]);
          FinRepo.audit('新增', 'instruments', out.symbol, out.name, env.device);
          // 新標的先補一列「價格」：價格來源是 GOOGLEFINANCE 就直接放現價公式（例如 =GOOGLEFINANCE("TPE:0050")），其他來源留空等排程更新
          try {
            if (!FinRepo.findById('prices', out.symbol)) {
              FinRepo.append('prices', [{ symbol: out.symbol, price: priceFormulaFor(out), lastValid: '', quote: out.quote, updatedAt: '', status: '尚未更新' }], { allowFormulas: true });
            }
          } catch (e) { /* 價格表若不存在不影響標的新增 */ }
        }
        return { instrument: out };
      });
    },
  };

  /** 「價格」分頁的現價公式：只有 GOOGLEFINANCE 且行情代碼是安全的格式（英數、冒號、點、底線、減號）才產生，避免把任意文字寫成公式 */
  function priceFormulaFor(inst) {
    var code = String(inst.quoteCode || '').trim();
    if (inst.priceSource !== 'GOOGLEFINANCE' || !/^[A-Za-z0-9:._\-]{1,30}$/.test(code)) return '';
    return '=GOOGLEFINANCE("' + code + '")';
  }

  H.setInstrumentActive = {
    fn: function (p, env) {
      return FinRepo.withLock(function () {
        loadContext(env.now);
        var row = FinRepo.findById('instruments', str(p.symbol).toUpperCase());
        if (!row) throw FinFail('NOT_FOUND', '找不到標的');
        var active = !!p.active, now = ts(env.now);
        FinRepo.updateRow('instruments', row._row, { active: active, updatedAt: now });
        FinRepo.audit(active ? '啟用' : '停用', 'instruments', row.symbol, row.name, env.device);
        var out = pub(row); out.active = active; out.updatedAt = now;
        return { instrument: out };
      });
    },
  };

  // ---------- 證券帳戶設定 ----------
  function validateBrokerInput(a, c) {
    var errors = [];
    var accountId = str(a.accountId);
    var acct = c.accounts[accountId];
    if (!acct) errors.push({ field: 'accountId', message: '找不到帳戶' });
    else if (acct.type !== '證券' && acct.type !== '加密交易所') errors.push({ field: 'accountId', message: '只有「證券」或「加密交易所」類型的帳戶能設定券商資料' });
    var market = str(a.market);
    if (market && ['台股', '複委託'].indexOf(market) < 0) errors.push({ field: 'market', message: '市場請選擇「台股」或「複委託」' });
    var calendar = str(a.calendar) || (market === '複委託' ? '台灣+美國' : '台灣');
    if (['台灣', '台灣+美國'].indexOf(calendar) < 0) errors.push({ field: 'calendar', message: '交割日曆請選擇「台灣」或「台灣+美國」' });
    function num(field, label, def) {
      var v = a[field];
      if (v === undefined || v === null || v === '') return def;
      var n = Number(v);
      if (!isFinite(n) || n < 0) { errors.push({ field: field, message: label + '必須是不小於 0 的數字' }); return def; }
      return n;
    }
    var value = {
      accountId: accountId, market: market, feeRate: num('feeRate', '手續費率', 0), feeDiscount: num('feeDiscount', '手續費折扣', 1),
      feeCurrency: str(a.feeCurrency) || (market === '複委託' ? 'USD' : 'TWD'), minFee: num('minFee', '最低手續費', 0), oddLotMinFee: num('oddLotMinFee', '零股最低手續費', 0),
      sipFixedFee: num('sipFixedFee', '定期定額固定手續費', 0), sipFeeRate: num('sipFeeRate', '定期定額手續費率', 0), sipFeeCap: num('sipFeeCap', '定期定額每筆上限', 0),
      sipMinAmount: num('sipMinAmount', '定期定額最低單筆投入', 0), taxRateStock: num('taxRateStock', '證交稅率(股票)', market === '複委託' ? 0 : 0.003),
      taxRateEtf: num('taxRateEtf', '證交稅率(ETF)', market === '複委託' ? 0 : 0.001), buySettleDays: num('buySettleDays', '買入交割天數', market === '複委託' ? 1 : 2),
      sellSettleDays: num('sellSettleDays', '賣出交割天數', 2), calendar: calendar, settleAccountId: str(a.settleAccountId), note: FinValidate.safeText(str(a.note)),
      dividendAccountId: str(a.dividendAccountId),
    };
    if (value.settleAccountId && !c.accounts[value.settleAccountId]) errors.push({ field: 'settleAccountId', message: '找不到預設交割帳戶' });
    if (value.dividendAccountId && !c.accounts[value.dividendAccountId]) errors.push({ field: 'dividendAccountId', message: '找不到股息入帳帳戶' });
    return { errors: errors, value: value };
  }

  H.upsertBrokerSettings = {
    fn: function (p, env) {
      var a = p.broker;
      if (!a || typeof a !== 'object') throw FinFail('BAD_REQUEST', '缺少證券帳戶設定資料');
      return FinRepo.withLock(function () {
        var c = loadContext(env.now);
        var r = validateBrokerInput(a, c);
        if (r.errors.length) throw FinFail('VALIDATION', r.errors[0].message, { errors: r.errors, warnings: [] });
        var v = r.value, existing = FinRepo.findById('brokerSettings', v.accountId), out;
        if (existing) {
          FinRepo.updateRow('brokerSettings', existing._row, v);
          out = v;
        } else {
          FinRepo.append('brokerSettings', [v]);
          out = v;
        }
        FinRepo.audit(existing ? '修改' : '新增', 'brokerSettings', v.accountId, (c.accounts[v.accountId] || {}).name || v.accountId, env.device);
        return { broker: out };
      });
    },
  };

  // ---------- 信用卡設定與帳單 ----------
  function validateCardSettingsInput(a, c) {
    var errors = [];
    var accountId = str(a.accountId);
    var acct = c.accounts[accountId];
    if (!acct) errors.push({ field: 'accountId', message: '找不到帳戶' });
    else if (acct.type !== '信用卡') errors.push({ field: 'accountId', message: '只有「信用卡」類型的帳戶能設定信用卡資料' });
    function dayField(field, label) {
      var v = a[field];
      var n = v === undefined || v === null || v === '' ? NaN : Number(v);
      if (!isFinite(n) || n < 1 || n > 31 || Math.floor(n) !== n) { errors.push({ field: field, message: label + '請輸入 1～31 的整數' }); return 1; }
      return n;
    }
    var statementDay = dayField('statementDay', '結帳日');
    var dueDay = dayField('dueDay', '繳款日');
    var limitVal = a.limit === undefined || a.limit === null || a.limit === '' ? 0 : Number(a.limit);
    if (!isFinite(limitVal) || limitVal < 0) { errors.push({ field: 'limit', message: '額度必須是不小於 0 的數字' }); limitVal = 0; }
    var payAccountId = str(a.payAccountId);
    if (payAccountId && !c.accounts[payAccountId]) errors.push({ field: 'payAccountId', message: '找不到預設繳款帳戶' });
    var limitGroup = FinValidate.safeText(str(a.limitGroup));
    // 通常幾天後請款（選填）：結帳日前刷的消費，記帳表單會依這個天數預估入帳日、判斷會不會列入下一期
    var pdRaw = a.postDelayDays, postDelayDays = pdRaw === undefined || pdRaw === null || pdRaw === '' ? null : Number(pdRaw);
    if (postDelayDays !== null && (!isFinite(postDelayDays) || postDelayDays < 0 || postDelayDays > 10 || Math.floor(postDelayDays) !== postDelayDays)) { errors.push({ field: 'postDelayDays', message: '請款天數請填 0～10 的整數（不知道可以留空）' }); postDelayDays = null; }
    var value = { accountId: accountId, limit: limitVal, statementDay: statementDay, dueDay: dueDay, expiry: str(a.expiry), payAccountId: payAccountId, note: FinValidate.safeText(str(a.note)), limitGroup: limitGroup, postDelayDays: postDelayDays };
    return { errors: errors, value: value };
  }

  H.upsertCardSettings = {
    fn: function (p, env) {
      var a = p.card;
      if (!a || typeof a !== 'object') throw FinFail('BAD_REQUEST', '缺少信用卡設定資料');
      return FinRepo.withLock(function () {
        var c = loadContext(env.now);
        var r = validateCardSettingsInput(a, c);
        if (r.errors.length) throw FinFail('VALIDATION', r.errors[0].message, { errors: r.errors, warnings: [] });
        var v = r.value, existing = FinRepo.findById('cardSettings', v.accountId), out;
        if (existing) { FinRepo.updateRow('cardSettings', existing._row, v); out = v; } else { FinRepo.append('cardSettings', [v]); out = v; }
        FinRepo.audit(existing ? '修改' : '新增', 'cardSettings', v.accountId, (c.accounts[v.accountId] || {}).name || v.accountId, env.device);
        return { card: out };
      });
    },
  };

  /**
   * 信用卡繳款（合併帳單）：一筆繳款依各卡目前欠款分攤成多筆同群組的「轉帳」，讓每張卡的餘額各自歸零
   * （MOZE 繳到主帳戶時也是自動分配到各子卡）。欠多的先分，繳超過總欠款的部分放在第一張卡。
   */
  H.addCardPayment = {
    fn: function (p, env) {
      var requestId = str(p.requestId).slice(0, 64);
      return FinRepo.withLock(function () {
        if (requestId) { var prev = cacheGet('req:' + requestId); if (prev) return JSON.parse(prev); }
        var c = loadContext(env.now);
        var ids = Array.isArray(p.accountIds) ? p.accountIds.map(str).filter(Boolean) : [];
        if (!ids.length) throw FinFail('BAD_REQUEST', '缺少信用卡帳戶');
        ids.forEach(function (id) { var a = c.accounts[id]; if (!a || a.type !== '信用卡') throw FinFail('NOT_FOUND', '找不到信用卡帳戶 ' + id); });
        var from = c.accounts[str(p.fromAccount)];
        if (!from) throw FinFail('VALIDATION', '請選擇繳款來源帳戶', { errors: [{ field: 'acct', message: '請選擇繳款來源帳戶' }], warnings: [] });
        var amount = Number(p.amount);
        if (!(amount > 0)) throw FinFail('VALIDATION', '繳款金額必須大於 0', { errors: [{ field: 'amount', message: '繳款金額必須大於 0' }], warnings: [] });
        var date = FinDates.isValid(str(p.date)) ? str(p.date) : c.today;
        var symbol = c.accounts[ids[0]].defaultSymbol;
        var inst = c.instruments[symbol];
        var decimals = inst ? inst.decimals : 0;
        // 各卡目前欠款（截至繳款日），欠多的排前面
        var owed = ids.map(function (id) {
          var u = FinCreditCard.balanceUnitsAsOf(c.txRows, [id], symbol, decimals, date);
          return { id: id, owed: u < 0 ? FinMoney.fromUnits(-u, decimals) : 0 };
        }).sort(function (a, b) { return b.owed - a.owed; });
        var remaining = amount, parts = [];
        owed.forEach(function (o) { if (remaining <= 0 || o.owed <= 0) return; var take = Math.min(remaining, o.owed); take = FinMoney.round(take, decimals); parts.push({ id: o.id, amount: take }); remaining = FinMoney.round(remaining - take, decimals); });
        if (remaining > 0) { var first = parts.filter(function (x) { return x.id === ids[0]; })[0]; if (first) first.amount = FinMoney.round(first.amount + remaining, decimals); else parts.unshift({ id: ids[0], amount: remaining }); }
        var warnings = [];
        var txs = parts.map(function (x) {
          var r = FinValidate.validateTransaction({ type: '轉帳', date: date, srcAccount: from.id, srcSymbol: symbol, srcQty: x.amount, dstAccount: x.id, dstSymbol: symbol, dstQty: x.amount, note: str(p.note) || '信用卡繳款', tags: str(p.tags) }, validationCtx(c, null));
          if (!r.ok) throw failValidation(r);
          warnings = warnings.concat(r.warnings || []);
          return r.tx;
        });
        var newIds = FinRepo.nextIds('transactions', txs.length);
        var now = ts(env.now);
        txs.forEach(function (t, i) { t.id = newIds[i]; t.groupId = txs.length > 1 ? newIds[0] : ''; t.createdAt = now; t.updatedAt = now; });
        FinRepo.append('transactions', txs);
        FinRepo.audit('新增', 'transactions', newIds[0], '信用卡繳款 ' + amount + ' ' + symbol + '（' + txs.length + ' 張卡）', env.device);
        var out = { txs: txs.map(pub), warnings: warnings };
        if (requestId) cachePut('req:' + requestId, JSON.stringify(out), 600);
        return out;
      });
    },
  };

  /**
   * 信用卡分期（零利率）：購買當下以一筆「支出」記全額，另外記一筆分期（期數、零頭放首期或末期）。
   * 可以帶 tx（新增一筆消費並設為分期）或 txId（把已經記過的信用卡消費設為分期）。
   */
  H.addInstallment = {
    fn: function (p, env) {
      var requestId = str(p.requestId).slice(0, 64);
      var terms = Number(p.terms);
      var remainderOn = str(p.remainderOn) || '末期'; // 銀行多半把零頭放最後一期
      var bad = function (field, msg) { return FinFail('VALIDATION', msg, { errors: [{ field: field, message: msg }], warnings: [] }); };
      if (!(terms >= 2 && terms <= 60 && Math.floor(terms) === terms)) throw bad('terms', '分期期數請填 2～60 的整數');
      if (remainderOn !== '首期' && remainderOn !== '末期') throw bad('remainderOn', '零頭只能放首期或末期');
      return FinRepo.withLock(function () {
        if (requestId) { var prev = cacheGet('req:' + requestId); if (prev) return JSON.parse(prev); }
        var c = loadContext(env.now);
        var now = ts(env.now), t = null, created = false, warnings = [];
        if (p.txId) {
          t = c.txById[str(p.txId)];
          if (!t) throw FinFail('NOT_FOUND', '找不到交易 ' + str(p.txId));
        } else {
          if (!p.tx || typeof p.tx !== 'object') throw FinFail('BAD_REQUEST', '缺少交易資料');
          var res = FinValidate.validateTransaction(p.tx, validationCtx(c, null));
          if (!res.ok) throw failValidation(res);
          t = res.tx; warnings = res.warnings || []; created = true;
        }
        var acct = c.accounts[t.srcAccount];
        if (t.type !== '支出' || !acct || acct.type !== '信用卡') throw bad('acct', '只有「信用卡」付款的支出可以分期');
        if (t.status !== '有效') throw bad('acct', '這筆交易不是有效狀態，不能設為分期');
        if (!c.cardByAccount[t.srcAccount]) throw bad('acct', '這張信用卡還沒設定結帳日／繳款日，請先到「信用卡設定」設定');
        if (!created && (c.installmentRows || []).some(function (r) { return r.txId === t.id; })) throw bad('terms', '這筆消費已經是分期了');
        if (created) {
          t.id = FinRepo.nextIds('transactions', 1)[0];
          t.createdAt = now; t.updatedAt = now;
          FinRepo.append('transactions', [t]);
        }
        var row = { id: FinRepo.nextIds('installments', 1)[0], txId: t.id, terms: terms, remainderOn: remainderOn, payoffDate: '', createdAt: now, updatedAt: now };
        FinRepo.append('installments', [row]);
        FinRepo.audit('新增', 'installments', row.id, '分期 ' + terms + ' 期：' + summarizeTx(t), env.device);
        var out = { tx: pub(t), installment: pub(row), created: created, warnings: warnings };
        if (requestId) cachePut('req:' + requestId, JSON.stringify(out), 600);
        return out;
      });
    },
  };

  /** 提前清償：date 之後的各期全部改到 date 所在的那期帳單；date 空白＝取消提前清償 */
  /** 改分期的零頭放哪一期（p.remainderOn：首期／末期）；購買金額、期數不變，只影響各期帳單金額 */
  H.updateInstallment = {
    fn: function (p, env) {
      var remainderOn = str(p.remainderOn);
      if (remainderOn !== '首期' && remainderOn !== '末期') throw FinFail('VALIDATION', '零頭只能放首期或末期', { errors: [{ field: 'remainderOn', message: '零頭只能放首期或末期' }], warnings: [] });
      return FinRepo.withLock(function () {
        var row = FinRepo.findById('installments', str(p.id));
        if (!row) throw FinFail('NOT_FOUND', '找不到分期 ' + str(p.id));
        if ((row.remainderOn || '首期') !== remainderOn) {
          FinRepo.updateRow('installments', row._row, { remainderOn: remainderOn, updatedAt: ts(env.now) });
          FinRepo.audit('修改', 'installments', row.id, '零頭改放' + remainderOn, env.device);
        }
        return { installment: pub(FinRepo.findById('installments', row.id)) };
      });
    },
  };

  H.setInstallmentPayoff = {
    fn: function (p, env) {
      return FinRepo.withLock(function () {
        var c = loadContext(env.now);
        var row = FinRepo.findById('installments', str(p.id));
        if (!row) throw FinFail('NOT_FOUND', '找不到分期 ' + str(p.id));
        var t = c.txById[row.txId];
        if (!t) throw FinFail('NOT_FOUND', '找不到分期對應的交易');
        var date = str(p.date);
        if (date && !FinDates.isValid(date)) throw FinFail('VALIDATION', '日期格式不正確', { errors: [{ field: 'date', message: '日期格式不正確' }], warnings: [] });
        if (date && date < t.date) date = t.date;
        FinRepo.updateRow('installments', row._row, { payoffDate: date, updatedAt: ts(env.now) });
        FinRepo.audit('修改', 'installments', row.id, date ? '提前清償：' + date : '取消提前清償', env.device);
        return { installment: pub(FinRepo.findById('installments', row.id)) };
      });
    },
  };

  /** 首頁提醒用的摘要：未來 30 天可能不足的帳戶、還沒指定扣款帳戶的筆數 */
  function cashAlert(cf) {
    return { days: cf.days, unassigned: cf.unassigned.length,
      short: cf.accounts.filter(function (a) { return a.shortfall > 0; }).map(function (a) {
        // reason：第一次不夠的那天要扣的是什麼（例如「A 銀行（合併帳單） 上期帳單」），待辦頁顯示用
        var first = a.items.filter(function (r) { return r.date === a.shortDate && r.direction !== 'in'; })[0];
        return { accountId: a.accountId, name: a.name, type: a.type, symbol: a.symbol, shortDate: a.shortDate, shortfall: a.shortfall, reason: first ? first.name : '' };
      }) };
  }

  // ---------- 推播通知 ----------
  // 通知一行放不下多少字（手機約 18～20 個全形字），所以金額用「$」、卡名去掉末四碼
  function fmtAmt(n, symbol) {
    var v = Math.round(Number(n) || 0);
    var str = String(Math.abs(v)).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
    return (v < 0 ? '-' : '') + (symbol && symbol !== 'TWD' ? symbol + ' ' : '$') + str;
  }
  function mdOf(d) { return d ? Number(d.slice(5, 7)) + '/' + Number(d.slice(8, 10)) : ''; }
  function shortName(name) { return String(name || '').replace(/\s*[（(]\d{4}[)）]\s*$/, '').trim(); }
  /**
   * 推播用的待辦摘要（跟待辦頁「現在要處理」同一套判斷）：7 天內可能不夠扣款的帳戶、已逾期或 7 天內到期的信用卡帳單、
   * 今天（或已過期）的待確認、明天要交割的款項，最後是分類待確認（不管幾筆算 1 件）。信用卡還沒對帳、帳戶很久沒對帳不列（到信用卡頁、帳戶頁看）。count＝件數（0 就不推播）；title／body 是通知的標題與內文（最多 4 行）。
   */
  function pushSummary(c) {
    var calc = computeAll(c);
    var cardOv = cardOverview(c, c.today);
    var soonEnd = FinDates.addDays(c.today, 7);
    var lines = [], count = 0;
    var alert = cashAlert(cashflow(c, 30, cardOv, calc));
    alert.short.filter(function (a) { return a.shortDate <= soonEnd; }).sort(function (a, b) { return a.shortDate < b.shortDate ? -1 : 1; }).forEach(function (a) {
      count++; lines.push('⚠ ' + mdOf(a.shortDate) + ' ' + shortName(a.name) + ' 不夠扣，差 ' + fmtAmt(a.shortfall, a.symbol));
    });
    cardOv.items.filter(function (x) { return x.hasSettings && x.statementAmountDue > 0 && !x.dueLikelyNextPeriod && (x.overdue || (x.dueInDays !== null && x.dueInDays !== undefined && x.dueInDays <= 7)); })
      .sort(function (a, b) { return a.dueDate < b.dueDate ? -1 : 1; }).forEach(function (x) {
        count++; lines.push(x.overdue ? '⚠ ' + shortName(x.name) + ' 卡費逾期 ' + fmtAmt(x.statementAmountDue, x.symbol) : '• ' + mdOf(x.dueDate) + ' ' + shortName(x.name) + ' 卡費 ' + fmtAmt(x.statementAmountDue, x.symbol));
      });
    var pend = c.txRows.filter(function (t) { return t.status === '待確認' && t.date <= c.today; });
    if (pend.length) {
      var tplById = mapBy(c.recurringRows, 'id');
      count += pend.length;
      lines.push('• 待確認 ' + pend.length + ' 筆' + (pend.length <= 2 ? '：' + pend.map(function (t) { var tpl = tplById[t.recurringId]; return tpl ? tpl.name : (t.type === '股息' ? '股息 ' + t.relatedSymbol : t.type); }).join('、') : ''));
    }
    var tomorrow = FinDates.addDays(c.today, 1);
    settleSoon(c, calc).filter(function (g) { return g.date <= tomorrow && g.net < 0; }).forEach(function (g) {
      count++; lines.push('• ' + (g.date === c.today ? '今天' : '明天') + ' ' + shortName(g.accountName) + ' 交割 ' + fmtAmt(-g.net, g.symbol));
    });
    // 分類待確認放最後（不急，但會每天提醒到處理完）
    var catN = c.txRows.filter(isCategoryCheck).length;
    if (catN) { count++; lines.push('• 分類待確認 ' + catN + ' 筆'); }
    var title = count ? '待辦提醒：' + count + ' 件' : '今天沒有待辦';
    var body = lines.slice(0, 4).join('\n') + (lines.length > 4 ? '\n…還有 ' + (lines.length - 4) + ' 項' : '');
    return { count: count, title: title, body: body, lines: lines, today: c.today, categoryChecks: catN };
  }

  /** 推播：前端 pushManager.subscribe 需要的公鑰，和這個帳號目前訂閱的裝置 */
  H.pushInfo = { fn: function () { return { publicKey: FinWebPush.publicKey(), subscriptions: FinPush.listAll(), defaultHour: FinPush.DEFAULT_HOUR }; } };
  H.pushSubscribe = { fn: function (p, env) { var r = FinPush.subscribe(p, env); FinRepo.audit('新增', 'push', r.id, '推播訂閱：' + (p.label || env.device || ''), env.device); return r; } };
  H.pushUpdate = { fn: function (p) { return FinPush.update(p); } };
  H.pushRotateToken = { fn: function (p) { return FinPush.rotateToken(p); } };
  H.pushUnsubscribe = { fn: function (p, env) { var r = FinPush.unsubscribe(p); if (r.removed) FinRepo.audit('刪除', 'push', String(p.id || ''), '取消推播訂閱', env.device); return r; } };
  /** 立刻推一則（測試用）：不管時間、也不管有沒有待辦 */
  H.pushTest = {
    fn: function (p, env) {
      var list = FinPush.load();
      var sub = list.filter(function (s) { return s.id === String(p.id || ''); })[0];
      if (!sub) throw FinFail('NOT_FOUND', '找不到這個推播訂閱（請重新開啟通知）');
      var r = FinPush.sendTo(sub, env.now, list);
      if (!r.ok) throw FinFail('PUSH_FAILED', '推播送出失敗（' + (r.code || '連線錯誤') + '）' + (r.gone ? '：這支手機的訂閱已失效，請關閉後重新開啟通知' : r.body ? '：' + r.body : ''));
      return { code: r.code, summary: pushSummary(loadContext(env.now)) };
    },
  };
  /** 手機的 service worker 收到推播後來拿摘要：用訂閱時發給它的裝置摘要碼，不用登入 */
  H.pushSummary = {
    auth: false,
    fn: function (p, env) {
      var sub = FinPush.byToken(p.token);
      if (!sub || sub.active === false) throw FinFail('AUTH_FAILED', '推播裝置碼無效，請重新開啟通知');
      var s = pushSummary(loadContext(env.now));
      return { title: s.title, body: s.body, count: s.count, today: s.today };
    },
  };

  /**
   * 工作台連結（唯讀）：「個人工作台」的後端用金鑰來拿待辦摘要（跟推播同一套「現在要處理」），顯示在工作台總覽和早上推播。
   * 不用登入，但要有效的工作台連結金鑰（試算表選單產生；只存雜湊）。只回件數、各行文字、今天日期，和分類待確認的筆數（工作台只在有分類待確認時才顯示財務待辦卡）。
   */
  H.workbenchTodo = {
    auth: false,
    fn: function (p, env) {
      if (!FinWbLink.check(p.key)) throw FinFail('AUTH_FAILED', '工作台連結金鑰無效（請在財務試算表重新產生）');
      var s = pushSummary(loadContext(env.now));
      return { count: s.count, lines: s.lines, today: s.today, categoryChecks: s.categoryChecks };
    },
  };

  /**
   * 工作台用的訂閱清單（唯讀，跟 workbenchTodo 同一把金鑰）：訂閱的正本在財務的「定期」，工作台只讀來顯示和提醒。
   *  - 哪些算訂閱：類型是「支出」、分類（或它的上層分類）名稱有「訂閱」兩個字的定期範本。
   *  - 停用、或結束日已過的範本也列出來（canceled＝true），工作台當「已取消」顯示。
   *  - 每月金額：依頻率換算成每月，外幣用目前匯率換成基準幣別（monthlyBase；換不到就是 null）。
   *  - 已付總額：這個範本產生、而且已經入帳（有效）的交易加總，換成基準幣別（paidBase）。
   *  - untemplated：最近 400 天分類是訂閱、但不是從定期範本產生的交易，依商家（沒有就用備註）合併，給搬資料時比對用。
   * 只回訂閱需要的欄位；扣款帳戶只給名稱。
   */
  function subscriptionCategoryIds(c) {
    var ids = {};
    c.categoryRows.forEach(function (cat) {
      var parent = cat.parentId ? c.categories[cat.parentId] : null;
      if (/訂閱/.test(String(cat.name || '')) || (parent && /訂閱/.test(String(parent.name || '')))) ids[cat.id] = true;
    });
    return ids;
  }
  function categoryPath(c, id) {
    var cat = c.categories[id];
    if (!cat) return '';
    var parent = cat.parentId ? c.categories[cat.parentId] : null;
    return parent ? parent.name + '>' + cat.name : cat.name;
  }
  function perMonthFactor(tpl) {
    var n = String(tpl.days || '').split(',').map(function (s) { return s.trim(); }).filter(Boolean).length || 1;
    switch (tpl.freq) {
      case '每週': return n * 52 / 12;
      case '每月': return n;
      case '每季': return n / 3;
      case '每年': return n / 12;
      case '每N個月': { var m = FinRecurring.intervalMonths(tpl); return m ? 1 / m : 0; }
      case '每N天': { var d = FinRecurring.intervalDays(tpl); return d ? 365.25 / 12 / d : 0; }
      default: return 0;
    }
  }
  function freqLabel(tpl) {
    if (tpl.freq === '每N個月' || tpl.freq === '每N天') { var l = FinRecurring.intervalLabel(tpl); return l ? '每 ' + l : tpl.freq; }
    return tpl.freq || '';
  }
  function workbenchSubscriptions(c) {
    var subCats = subscriptionCategoryIds(c);
    var next = recurringNext(c);
    var dec = c.instruments[c.base] ? c.instruments[c.base].decimals : 0;
    function toBase(v, symbol) {
      v = Number(v) || 0;
      if (!v) return 0;
      if (!symbol || symbol === c.base) return v;
      var up = FinValuation.unitPrice(symbol, c.instruments, c.prices, c.base, 0);
      return up === null ? null : v * up;
    }
    function round(v) { return v === null ? null : FinMoney.round(v, dec); }
    var items = c.recurringRows.filter(function (t) { return t.type === '支出' && subCats[t.categoryId]; }).map(function (tpl) {
      var symbol = tpl.srcSymbol || c.base;
      var amount = Number(tpl.srcQty) || 0;
      var n = next[tpl.id];
      var ended = !!(tpl.endDate && tpl.endDate < c.today);
      var canceled = tpl.active === false || ended;
      var mb = toBase(amount * perMonthFactor(tpl), symbol);
      var paid = 0, paidCount = 0, paidOk = true, lastPaid = '';
      c.txRows.forEach(function (t) {
        if (t.recurringId !== tpl.id || t.status !== '有效') return;
        var b = toBase(t.srcQty, t.srcSymbol || c.base);
        if (b === null) paidOk = false; else paid += b;
        paidCount++;
        if (t.date > lastPaid) lastPaid = t.date;
      });
      var acct = c.accounts[tpl.srcAccount];
      return {
        id: tpl.id, name: tpl.name, amount: amount, symbol: symbol, freq: freqLabel(tpl), mode: tpl.mode,
        category: categoryPath(c, tpl.categoryId), account: acct ? acct.name : '',
        startDate: tpl.startDate || '', endDate: tpl.endDate || '', canceled: canceled,
        nextDate: !canceled && n ? n.date : '', nextAmount: !canceled && n ? n.amount : null, nextSymbol: !canceled && n ? n.symbol : '', pending: !canceled && n ? !!n.pending : false,
        monthlyBase: canceled ? 0 : round(mb), paidBase: paidOk ? round(paid) : null, paidCount: paidCount, lastPaid: lastPaid,
        note: String(tpl.note || '').slice(0, 200),
      };
    });
    var since = FinDates.addDays(c.today, -400);
    var loose = {};
    c.txRows.forEach(function (t) {
      if (t.status !== '有效' || t.type !== '支出' || t.recurringId || !subCats[t.categoryId] || t.date < since || t.date > c.today) return;
      var key = String(t.merchant || t.note || categoryPath(c, t.categoryId)).trim().slice(0, 60);
      var g = loose[key] || (loose[key] = { name: key, category: categoryPath(c, t.categoryId), count: 0, lastDate: '', amount: 0, symbol: t.srcSymbol || c.base });
      g.count++;
      if (t.date >= g.lastDate) { g.lastDate = t.date; g.amount = Number(t.srcQty) || 0; g.symbol = t.srcSymbol || c.base; }
    });
    var untemplated = Object.keys(loose).map(function (k) { return loose[k]; }).sort(function (a, b) { return a.lastDate < b.lastDate ? 1 : -1; });
    return { today: c.today, base: c.base, items: items, untemplated: untemplated };
  }

  /** 工作台連結（唯讀）：訂閱清單。跟 workbenchTodo 一樣不用登入，但要有效的工作台連結金鑰。 */
  H.workbenchSubscriptions = {
    auth: false,
    fn: function (p, env) {
      if (!FinWbLink.check(p.key)) throw FinFail('AUTH_FAILED', '工作台連結金鑰無效（請在財務試算表重新產生）');
      return workbenchSubscriptions(loadContext(env.now));
    },
  };

  /** 已實現分析：from／to 不填＝全部 */
  H.realizedReport = {
    fn: function (p, env) {
      var c = loadContext(env.now);
      var from = FinDates.isValid(str(p.from)) ? str(p.from) : '', to = FinDates.isValid(str(p.to)) ? str(p.to) : '';
      return realizedReport(c, from, to);
    },
  };

  /** 股息專區：year 不填＝今年 */
  H.dividendReport = {
    fn: function (p, env) {
      var c = loadContext(env.now);
      return dividendReport(c, str(p.year));
    },
  };

  /** 交割款項：days＝往回看幾天（0＝只看今天和之後，最多 90） */
  H.getSettlements = {
    fn: function (p, env) {
      var c = loadContext(env.now);
      var days = Math.max(0, Math.min(90, Math.floor(Number(p.days) || 0)));
      return settlementsOf(c, FinDates.addDays(c.today, -days));
    },
  };

  H.getCashflow = {
    fn: function (p, env) {
      var c = loadContext(env.now);
      return cashflow(c, p.days);
    },
  };

  H.getCardOverview = {
    fn: function (p, env) {
      var c = loadContext(env.now);
      var asOf = FinDates.isValid(str(p.asOf)) ? str(p.asOf) : c.today;
      return cardOverview(c, asOf);
    },
  };

  H.getCardStatement = {
    fn: function (p, env) {
      var c = loadContext(env.now);
      var accountId = str(p.accountId);
      var acct = c.accounts[accountId];
      if (!acct || acct.type !== '信用卡') throw FinFail('NOT_FOUND', '找不到信用卡帳戶');
      var cs = c.cardByAccount[accountId];
      if (!cs) throw FinFail('NOT_FOUND', '這個帳戶還沒有信用卡設定，請先設定結帳日與繳款日');
      var symbol = acct.defaultSymbol;
      var inst = c.instruments[symbol];
      if (!inst) throw FinFail('DATA_BAD', '找不到幣別 ' + symbol);
      var asOf = FinDates.isValid(str(p.asOf)) ? str(p.asOf) : c.today;

      // 額度群組：同一「額度群組」名稱（完全比對、去除前後空白）的信用卡不只共用額度，
      // 台灣的信用卡實務上這種情況通常是銀行把這幾張卡合併成一張帳單寄出（同一結帳日／繳款日、一個總金額）。
      // 所以本期消費／上期帳單待繳／目前總欠款／可用額度都要用整個群組加總計算，不是只看這張卡自己的交易；
      // groupMembers 只用來顯示「這期各自刷了多少」給使用者參考，不影響上面那些整組加總的數字。
      var groupIds = null, groupMembers = null, groupLimitMismatch = false, groupDateMismatch = false;
      if (cs.limitGroup) {
        var siblings = c.cardRows.filter(function (r) { return r.limitGroup === cs.limitGroup; });
        if (siblings.length > 1) {
          groupIds = siblings.map(function (r) { return r.accountId; });
          var limits = {}, statementDays = {}, dueDays = {};
          siblings.forEach(function (r) {
            limits[Number(r.limit) || 0] = true;
            statementDays[String(r.statementDay)] = true;
            dueDays[String(r.dueDay)] = true;
          });
          groupLimitMismatch = Object.keys(limits).length > 1;
          groupDateMismatch = Object.keys(statementDays).length > 1 || Object.keys(dueDays).length > 1;
          groupMembers = siblings.map(function (r) {
            var mAcct = c.accounts[r.accountId];
            var mSymbol = mAcct ? mAcct.defaultSymbol : symbol;
            var mInst = c.instruments[mSymbol] || inst;
            var mSpend = memberSpend(c, r.accountId, mSymbol, mInst.decimals, FinCreditCard.periodContaining(cs.statementDay, asOf));
            return { accountId: r.accountId, name: mAcct ? mAcct.name : r.accountId, currentSpend: mSpend, symbol: mSymbol };
          });
        }
      }

      var s = FinCreditCard.summary(c.txRows, accountId, symbol, inst.decimals, cs, asOf, groupIds, installmentSchedules(c));
      var out = { accountId: accountId, symbol: symbol, cardSettings: pub(cs) };
      var gSet = {}; (groupIds || [accountId]).forEach(function (id) { gSet[id] = true; });
      out.installments = installmentList(c, asOf).filter(function (x) { return gSet[x.accountId] && x.status !== '已完成' && x.status !== '已提前清償'; });
      Object.keys(s).forEach(function (k) { out[k] = s[k]; });
      if (groupIds) { out.groupMembers = groupMembers; out.groupLimitMismatch = groupLimitMismatch; out.groupDateMismatch = groupDateMismatch; }
      return out;
    },
  };

  // ---------- 信用卡對帳模式 ----------
  // 對著銀行帳單一筆一筆打勾：勾選狀態與「銀行帳單金額」存在「設定」分頁 cardRecon（JSON {c: {明細鍵: 勾選日}, b: {帳單鍵: 金額}}）。
  // 明細鍵：一般交易＝交易ID；分期的某一期＝「分期ID#期數」。帳單鍵＝「群組名或帳戶ID|結帳日」。
  var CARD_RECON_KEY = 'cardRecon';
  function cardReconData(settings) {
    try {
      var v = (settings || FinRepo.getSettings())[CARD_RECON_KEY];
      var o = v ? JSON.parse(String(v)) : {};
      return { c: (o && o.c && typeof o.c === 'object') ? o.c : {}, b: (o && o.b && typeof o.b === 'object') ? o.b : {} };
    } catch (e) { return { c: {}, b: {} }; }
  }
  /** 這張卡所在的合併帳單（同額度群組）：{ ids, cs, key, name, isGroup } */
  function cardBill(c, accountId) {
    var acct = c.accounts[accountId];
    if (!acct || acct.type !== '信用卡') throw FinFail('NOT_FOUND', '找不到信用卡帳戶');
    var cs = c.cardByAccount[accountId];
    if (!cs) throw FinFail('NOT_FOUND', '這個帳戶還沒有信用卡設定，請先設定結帳日與繳款日');
    var ids = [accountId];
    if (cs.limitGroup) {
      var sib = c.cardRows.filter(function (r) { return r.limitGroup === cs.limitGroup && c.accounts[r.accountId]; }).map(function (r) { return r.accountId; });
      if (sib.length > 1) ids = sib;
    }
    var isGroup = ids.length > 1;
    return { ids: ids, cs: cs, key: isGroup ? cs.limitGroup : accountId, name: isGroup ? cs.limitGroup : acct.name, isGroup: isGroup, symbol: acct.defaultSymbol };
  }
  function cardReconOf(c, accountId, closeDate) {
    var bill = cardBill(c, accountId), cs = bill.cs, symbol = bill.symbol;
    var inst = c.instruments[symbol];
    if (!inst) throw FinFail('DATA_BAD', '找不到幣別 ' + symbol);
    var dec = inst.decimals;
    var cur = FinCreditCard.periodContaining(cs.statementDay, c.today);
    var end = FinDates.isValid(str(closeDate)) ? FinCreditCard.periodContaining(cs.statementDay, str(closeDate)).end : FinCreditCard.prevStatementEnd(cs.statementDay, cur.end);
    if (end > cur.end) end = cur.end;
    var start = FinDates.addDays(FinCreditCard.prevStatementEnd(cs.statementDay, end), 1);
    var periods = [], e = cur.end;
    for (var i = 0; i < 7; i++) { periods.push({ end: e, start: FinDates.addDays(FinCreditCard.prevStatementEnd(cs.statementDay, e), 1), current: e === cur.end }); e = FinCreditCard.prevStatementEnd(cs.statementDay, e); }
    var idSet = {}; bill.ids.forEach(function (id) { idSet[id] = true; });
    var rec = cardReconData(c.settings);
    var sched = installmentSchedules(c).filter(function (x) { return idSet[x.accountId] && x.symbol === symbol; });
    var instTx = {}; sched.forEach(function (x) { instTx[x.txId] = true; });
    var lines = [], payments = [];
    var labelOf = function (t) { var cat = c.categories[t.categoryId]; return t.merchant || t.note || (cat ? cat.name : t.type); };
    var catOf = function (t) { var cat = c.categories[t.categoryId]; if (!cat) return ''; var par = cat.parentId ? c.categories[cat.parentId] : null; return par ? par.name + ' › ' + cat.name : cat.name; };
    c.txRows.forEach(function (t) {
      if (t.status !== '有效') return;
      var bd = FinCreditCard.billDate(t);
      if (bd < start || bd > end) return;
      var out = (t.type === '支出' || t.type === '轉帳') && idSet[t.srcAccount] && t.srcSymbol === symbol && t.srcQty !== null && t.srcQty !== '';
      var refund = t.type === '退款' && idSet[t.dstAccount] && t.dstSymbol === symbol;
      if (out || refund) {
        if (instTx[t.id]) return; // 分期：只列這期輪到的那一期（下面另外加）
        var acc = c.accounts[out ? t.srcAccount : t.dstAccount];
        lines.push({ key: t.id, txId: t.id, kind: refund ? 'refund' : (t.type === '轉帳' ? 'transfer' : 'spend'), date: t.date, settleDate: t.settleDate || '', billDate: bd,
          accountId: acc.id, cardName: acc.name, label: labelOf(t), category: catOf(t), note: t.merchant && t.note ? t.note : '',
          amount: refund ? -Number(t.dstQty) : Number(t.srcQty), checked: !!rec.c[t.id], movable: t.type !== '轉帳', updatedAt: t.updatedAt });
      } else if (t.type === '收入' && idSet[t.dstAccount] && t.dstSymbol === symbol) {
        // 刷卡回饋、現金回饋折抵：銀行帳單會列在本期明細裡（負數），所以也算進對帳合計
        var cacc = c.accounts[t.dstAccount];
        lines.push({ key: t.id, txId: t.id, kind: 'credit', date: t.date, settleDate: '', billDate: bd, accountId: cacc.id, cardName: cacc.name, label: labelOf(t) === t.type ? '回饋' : labelOf(t), category: catOf(t), note: '',
          amount: -Number(t.dstQty), checked: !!rec.c[t.id], movable: false, updatedAt: t.updatedAt });
      } else if (idSet[t.dstAccount] && t.dstSymbol === symbol) {
        payments.push({ txId: t.id, date: bd, type: t.type, label: t.type === '調整' ? '餘額調整' : (c.accounts[t.srcAccount] ? '從 ' + c.accounts[t.srcAccount].name : t.type), amount: Number(t.dstQty), cardName: (c.accounts[t.dstAccount] || {}).name || '' });
      }
    });
    sched.forEach(function (x) {
      x.periods.forEach(function (pp) {
        if (pp.closeDate !== end) return;
        var t = x.tx, key = x.id + '#' + pp.n, acc = c.accounts[x.accountId];
        lines.push({ key: key, txId: x.txId, kind: 'installment', date: t.date, settleDate: t.settleDate || '', billDate: end, accountId: x.accountId, cardName: acc ? acc.name : '',
          label: labelOf(t), category: catOf(t), note: '分期第 ' + pp.n + '/' + x.terms + ' 期（總額 ' + x.total + '）', amount: pp.amount, checked: !!rec.c[key], movable: false });
      });
    });
    lines.sort(function (a, b) { return a.billDate < b.billDate ? -1 : a.billDate > b.billDate ? 1 : (a.date < b.date ? -1 : a.date > b.date ? 1 : 0); });
    var tot = 0, chk = 0, chkN = 0;
    lines.forEach(function (l) { var u = FinMoney.toUnits(l.amount, dec); tot += u; if (l.checked) { chk += u; chkN++; } });
    var bankKey = bill.key + '|' + end;
    var bank = rec.b[bankKey] === undefined || rec.b[bankKey] === null || rec.b[bankKey] === '' ? null : Number(rec.b[bankKey]);
    var total = FinMoney.fromUnits(tot, dec);
    return {
      accountId: accountId, accountIds: bill.ids, name: bill.name, isGroup: bill.isGroup, symbol: symbol,
      period: { start: start, end: end }, current: end === cur.end, dueDate: FinCreditCard.dueDateFor(cs.dueDay, end), periods: periods,
      lines: lines, payments: payments, total: total, checkedTotal: FinMoney.fromUnits(chk, dec), checkedCount: chkN,
      bankAmount: bank, diff: bank === null ? null : FinMoney.round(bank - total, dec),
    };
  }
  // ---------- 分類待確認 ----------
  // 補登時看不出分類的，先記最接近的分類、備註開頭寫「分類待確認；」。待辦頁列出來，確認或改好分類後把這幾個字拿掉。
  var CAT_CHECK_RE = /^\s*分類待確認\s*[；;，,:：]?\s*/;
  function isCategoryCheck(t) { return !!t && t.status === '有效' && CAT_CHECK_RE.test(String(t.note || '')); }
  function stripCategoryCheck(note) { return String(note || '').replace(CAT_CHECK_RE, ''); }
  function categoryChecks(c) {
    return c.txRows.filter(isCategoryCheck).sort(function (a, b) {
      if (a.date !== b.date) return a.date < b.date ? 1 : -1;
      return a.id < b.id ? 1 : a.id > b.id ? -1 : 0;
    }).map(pub);
  }
  /** 分類沒問題：只把備註開頭的「分類待確認」拿掉，其他都不動（要改分類就用一般的編輯交易） */
  H.clearCategoryCheck = {
    fn: function (p, env) {
      return FinRepo.withLock(function () {
        var c = loadContext(env.now);
        var row = loadTxForWrite(c, str(p.id));
        if (row.status === '作廢') throw FinFail('VOIDED', '已作廢的交易不能編輯，請先還原');
        checkExpected(row, p.expectedUpdatedAt);
        if (!isCategoryCheck(row)) return { tx: pub(row), unchanged: true };
        var note = stripCategoryCheck(row.note), now = ts(env.now);
        FinRepo.updateRow('transactions', row._row, { note: note, updatedAt: now });
        FinRepo.audit('修改', 'transactions', row.id, '分類確認沒問題（拿掉「分類待確認」）', env.device);
        var t = pub(row); t.note = note; t.updatedAt = now;
        return { tx: t };
      });
    },
  };

  H.getCardRecon = {
    fn: function (p, env) { return cardReconOf(loadContext(env.now), str(p.accountId), p.closeDate); },
  };
  H.setCardRecon = {
    fn: function (p, env) {
      var accountId = str(p.accountId);
      return FinRepo.withLock(function () {
        var c = loadContext(env.now);
        var bill = cardBill(c, accountId);
        var rec = cardReconData(c.settings);
        var keyOk = function (k) { return typeof k === 'string' && k.length > 0 && k.length <= 40; };
        (Array.isArray(p.check) ? p.check : []).forEach(function (k) { if (keyOk(k)) rec.c[k] = c.today; });
        (Array.isArray(p.uncheck) ? p.uncheck : []).forEach(function (k) { if (keyOk(k)) delete rec.c[k]; });
        if (p.bankAmount !== undefined) {
          var end = FinDates.isValid(str(p.closeDate)) ? FinCreditCard.periodContaining(bill.cs.statementDay, str(p.closeDate)).end : '';
          if (!end) throw FinFail('VALIDATION', '缺少結帳日', { errors: [{ field: 'closeDate', message: '缺少結帳日' }], warnings: [] });
          var bk = bill.key + '|' + end;
          if (p.bankAmount === null || p.bankAmount === '') delete rec.b[bk];
          else {
            var n = Number(p.bankAmount);
            if (!isFinite(n)) throw FinFail('VALIDATION', '銀行帳單金額請輸入數字', { errors: [{ field: 'bankAmount', message: '銀行帳單金額請輸入數字' }], warnings: [] });
            rec.b[bk] = n;
          }
        }
        // 清掉已經不存在／作廢的交易，和兩年前的帳單金額，避免越存越多
        Object.keys(rec.c).forEach(function (k) {
          if (k.indexOf('#') >= 0) return;
          var t = c.txById[k]; if (!t || t.status === '作廢') delete rec.c[k];
        });
        var old = FinDates.addDays(c.today, -730);
        Object.keys(rec.b).forEach(function (k) { var d = k.split('|').pop(); if (d < old) delete rec.b[k]; });
        var value = JSON.stringify(rec);
        var row = FinRepo.findById('settings', CARD_RECON_KEY);
        if (row) FinRepo.updateRow('settings', row._row, { value: value });
        else FinRepo.append('settings', [{ key: CARD_RECON_KEY, value: value, note: '信用卡對帳：已勾選的明細與銀行帳單金額（App：信用卡 › 對帳）' }]);
        c.settings[CARD_RECON_KEY] = value; // 直接用剛寫入的值回傳（重新讀可能拿到同一次執行預載的舊設定）
        return cardReconOf(c, accountId, p.closeDate);
      });
    },
  };
  /** 對帳時把一筆消費移到下一期（或移回來）：改這筆支出／退款的「信用卡入帳日」 */
  H.moveCardTx = {
    fn: function (p, env) {
      return FinRepo.withLock(function () {
        var c = loadContext(env.now);
        var row = loadTxForWrite(c, str(p.txId));
        if (row.status !== '有效') throw FinFail('BAD_STATE', '只有有效的交易可以調整入帳日');
        if (row.type !== '支出' && row.type !== '退款') throw FinFail('BAD_STATE', '只有支出和退款可以調整信用卡入帳日');
        var cardAcct = c.accounts[row.type === '支出' ? row.srcAccount : row.dstAccount];
        if (!cardAcct || cardAcct.type !== '信用卡') throw FinFail('BAD_STATE', '這筆不是信用卡的交易');
        checkExpected(row, p.expectedUpdatedAt);
        var sd = str(p.settleDate);
        if (sd && !FinDates.isValid(sd)) throw FinFail('VALIDATION', '入帳日格式不正確', { errors: [{ field: 'settleDate', message: '入帳日格式不正確' }], warnings: [] });
        if (sd && sd < row.date) throw FinFail('VALIDATION', '入帳日不能早於消費日', { errors: [{ field: 'settleDate', message: '入帳日不能早於消費日' }], warnings: [] });
        if (sd === row.date) sd = '';
        var now = ts(env.now);
        FinRepo.updateRow('transactions', row._row, { settleDate: sd, updatedAt: now });
        FinRepo.audit('修改', 'transactions', row.id, '信用卡入帳日改為 ' + (sd || '（同消費日）'), env.device);
        return { txId: row.id, settleDate: sd, updatedAt: now };
      });
    },
  };

  // ---------- 貸款設定與還款 ----------
  function validateLoanSettingsInput(a, c) {
    var errors = [];
    var accountId = str(a.accountId);
    var acct = c.accounts[accountId];
    if (!acct) errors.push({ field: 'accountId', message: '找不到帳戶' });
    else if (acct.type !== '貸款') errors.push({ field: 'accountId', message: '只有「貸款」類型的帳戶能設定貸款資料' });
    var principal = Number(a.principal);
    if (!isFinite(principal) || principal <= 0) errors.push({ field: 'principal', message: '貸款金額必須大於 0' });
    var rate = a.rate === undefined || a.rate === null || a.rate === '' ? 0 : Number(a.rate);
    if (!isFinite(rate) || rate < 0) errors.push({ field: 'rate', message: '年利率必須是不小於 0 的數字' });
    var terms = Number(a.terms);
    if (!isFinite(terms) || terms < 1 || Math.floor(terms) !== terms) errors.push({ field: 'terms', message: '期數必須是大於 0 的整數' });
    var startDate = str(a.startDate);
    if (!FinDates.isValid(startDate)) errors.push({ field: 'startDate', message: '起貸日格式不正確' });
    var payDay = Number(a.payDay);
    if (!isFinite(payDay) || payDay < 1 || payDay > 31 || Math.floor(payDay) !== payDay) errors.push({ field: 'payDay', message: '每月還款日請輸入 1～31 的整數' });
    var method = str(a.method);
    if (FinLoan.METHODS.indexOf(method) < 0) errors.push({ field: 'method', message: '還款方式請選擇：' + FinLoan.METHODS.join('、') });
    var payAccountId = str(a.payAccountId);
    if (payAccountId && !c.accounts[payAccountId]) errors.push({ field: 'payAccountId', message: '找不到預設扣款帳戶' });
    var payment = a.payment === undefined || a.payment === null || a.payment === '' ? null : Number(a.payment);
    if (payment !== null && (!isFinite(payment) || payment <= 0)) errors.push({ field: 'payment', message: '每期還款金額必須大於 0（不填就依利率自動計算）' });
    else if (payment !== null && method && method !== '本息平均攤還') errors.push({ field: 'payment', message: '固定每期還款金額只適用「本息平均攤還」' });
    var optNum = function (v) { return v === undefined || v === null || v === '' ? null : Number(v); };
    var openTerm = optNum(a.openTerm), openBalance = optNum(a.openBalance);
    if ((openTerm === null) !== (openBalance === null)) errors.push({ field: openTerm === null ? 'openTerm' : 'openBalance', message: '「開帳前已繳期數」和「開帳時剩餘本金」要一起填（或都不填）' });
    else if (openTerm !== null) {
      if (!isFinite(openTerm) || openTerm < 1 || Math.floor(openTerm) !== openTerm || (isFinite(terms) && openTerm >= terms)) errors.push({ field: 'openTerm', message: '開帳前已繳期數請填 1 到「期數−1」的整數' });
      if (!isFinite(openBalance) || openBalance <= 0 || (isFinite(principal) && openBalance > principal)) errors.push({ field: 'openBalance', message: '開帳時剩餘本金必須大於 0、且不超過貸款金額' });
    }
    var basePrincipal = openBalance !== null && isFinite(openBalance) ? openBalance : principal;
    if (payment !== null && isFinite(payment) && payment > 0 && isFinite(basePrincipal) && isFinite(rate) && payment <= basePrincipal * rate / 100 * (str(a.interestBasis) === '按日' ? 31 / 365 : 1 / 12)) errors.push({ field: 'payment', message: '每期還款金額太低，連利息都不夠付' });
    var interestBasis = str(a.interestBasis) || '按月';
    if (FinLoan.INTEREST_BASIS.indexOf(interestBasis) < 0) errors.push({ field: 'interestBasis', message: '計息方式請選擇：' + FinLoan.INTEREST_BASIS.join('、') });
    var value = { accountId: accountId, principal: principal, rate: rate, terms: terms, startDate: startDate, payDay: payDay, method: method, payAccountId: payAccountId, payment: payment, openTerm: openTerm, openBalance: openBalance, interestBasis: interestBasis };
    return { errors: errors, value: value };
  }

  H.upsertLoanSettings = {
    fn: function (p, env) {
      var a = p.loan;
      if (!a || typeof a !== 'object') throw FinFail('BAD_REQUEST', '缺少貸款設定資料');
      return FinRepo.withLock(function () {
        var c = loadContext(env.now);
        var r = validateLoanSettingsInput(a, c);
        if (r.errors.length) throw FinFail('VALIDATION', r.errors[0].message, { errors: r.errors, warnings: [] });
        var v = r.value, existing = FinRepo.findById('loanSettings', v.accountId), out;
        if (existing) { FinRepo.updateRow('loanSettings', existing._row, v); out = v; } else { FinRepo.append('loanSettings', [v]); out = v; }
        FinRepo.audit(existing ? '修改' : '新增', 'loanSettings', v.accountId, (c.accounts[v.accountId] || {}).name || v.accountId, env.device);
        return { loan: out };
      });
    },
  };

  H.getLoanSchedule = {
    fn: function (p, env) {
      var c = loadContext(env.now);
      var accountId = str(p.accountId);
      var acct = c.accounts[accountId];
      if (!acct || acct.type !== '貸款') throw FinFail('NOT_FOUND', '找不到貸款帳戶');
      var ls = c.loanByAccount[accountId];
      if (!ls) throw FinFail('NOT_FOUND', '這個帳戶還沒有貸款設定');
      var symbol = acct.defaultSymbol;
      var inst = c.instruments[symbol];
      if (!inst) throw FinFail('DATA_BAD', '找不到幣別 ' + symbol);
      var sched = FinLoan.schedule(ls, FinMoney.billingDecimals(symbol, inst.decimals));
      var asOf = FinDates.isValid(str(p.asOf)) ? str(p.asOf) : c.today;
      var sum = FinLoan.summarize(sched, asOf);
      return { accountId: accountId, symbol: symbol, loanSettings: pub(ls), schedule: sched, summary: sum };
    },
  };

  /** 記一筆貸款還款：依攤還表算出這一期的本金／利息，寫成同一個群組 ID 的「轉帳」（本金）＋「支出」（利息，分類=利息）兩筆交易，一次鎖定寫入 */
  H.addLoanPayment = {
    fn: function (p, env) {
      var accountId = str(p.accountId), fromAccount = str(p.fromAccount);
      if (!accountId || !fromAccount) throw FinFail('BAD_REQUEST', '缺少貸款帳戶或扣款帳戶');
      var requestId = str(p.requestId).slice(0, 64);
      return FinRepo.withLock(function () {
        if (requestId) { var prevR = cacheGet('req:' + requestId); if (prevR) return JSON.parse(prevR); }
        var c = loadContext(env.now);
        var acct = c.accounts[accountId];
        if (!acct || acct.type !== '貸款') throw FinFail('NOT_FOUND', '找不到貸款帳戶');
        var ls = c.loanByAccount[accountId];
        if (!ls) throw FinFail('NOT_FOUND', '這個帳戶還沒有貸款設定');
        if (!c.accounts[fromAccount]) throw FinFail('VALIDATION', '找不到扣款帳戶');
        var symbol = acct.defaultSymbol;
        var inst = c.instruments[symbol];
        if (!inst) throw FinFail('DATA_BAD', '找不到幣別 ' + symbol);
        var sched = FinLoan.schedule(ls, FinMoney.billingDecimals(symbol, inst.decimals));
        var row = p.period ? sched.filter(function (x) { return x.period === Number(p.period); })[0] : FinLoan.findPeriod(sched, c.today);
        if (!row) throw FinFail('VALIDATION', '找不到這一期的還款資料（貸款可能已繳清，或期別超出範圍）');
        var date = FinDates.isValid(str(p.date)) ? str(p.date) : row.date;
        var legs = [];
        if (row.principal > 0) {
          var r1 = FinValidate.validateTransaction({ type: '轉帳', date: date, srcAccount: fromAccount, srcSymbol: symbol, srcQty: row.principal, dstAccount: accountId, dstSymbol: symbol, dstQty: row.principal, note: '貸款還款：第 ' + row.period + ' 期本金' }, validationCtx(c, null));
          if (!r1.ok) throw failValidation(r1);
          legs.push(r1.tx);
        }
        if (row.interest > 0) {
          var interestCat = c.categoryRows.filter(function (x) { return x.type === '支出' && x.name === '利息'; })[0];
          if (!interestCat) throw FinFail('VALIDATION', '找不到「利息」分類，請先在分類設定新增名為「利息」的支出分類');
          var r2 = FinValidate.validateTransaction({ type: '支出', date: date, srcAccount: fromAccount, srcSymbol: symbol, srcQty: row.interest, categoryId: interestCat.id, note: '貸款還款：第 ' + row.period + ' 期利息' }, validationCtx(c, null));
          if (!r2.ok) throw failValidation(r2);
          legs.push(r2.tx);
        }
        if (!legs.length) throw FinFail('VALIDATION', '這一期本金與利息都是 0，不需要記錄');
        var ids = FinRepo.nextIds('transactions', legs.length);
        var groupId = ids[0];
        var now = ts(env.now);
        legs.forEach(function (t, i) { t.id = ids[i]; t.groupId = groupId; t.createdAt = now; t.updatedAt = now; });
        FinRepo.append('transactions', legs);
        legs.forEach(function (t) { FinRepo.audit('新增', 'transactions', t.id, summarizeTx(t), env.device); });
        var out = { groupId: groupId, period: row.period, transactions: legs.map(pub) };
        if (requestId) cachePut('req:' + requestId, JSON.stringify(out), 600);
        return out;
      });
    },
  };

  // ---------- 定期交易範本 ----------
  function parseDays(v) {
    if (Array.isArray(v)) return v.map(Number).filter(function (n) { return isFinite(n); });
    return String(v === null || v === undefined ? '' : v).split(',').map(function (s) { return Number(s.trim()); }).filter(function (n) { return isFinite(n); });
  }

  function validateRecurringInput(a, c) {
    var errors = [];
    function err(field, message) { errors.push({ field: field, message: message }); }
    var name = str(a.name);
    if (!name) err('name', '請輸入名稱');
    else if (name.length > 40) err('name', '名稱最多 40 字');
    var freq = str(a.freq) || '每月';
    if (FinSchema.ENUMS.recurFreq.indexOf(freq) < 0) err('freq', '請選擇頻率');
    var daysArr = parseDays(a.days);
    if (!daysArr.length) err('days', '請至少填一個執行日');
    else if (freq === '每週' && daysArr.some(function (d) { return d < 0 || d > 6; })) err('days', '每週頻率的執行日請填 0～6（0＝週日）');
    else if (freq === '每N天' && (daysArr.length !== 1 || daysArr[0] < 1 || daysArr[0] > 366 || Math.floor(daysArr[0]) !== daysArr[0])) err('days', '每幾天請填一個 1～366 的整數（例如 31）');
    else if (freq === '每N個月' && (daysArr.length !== 1 || daysArr[0] < 1 || daysArr[0] > 24 || Math.floor(daysArr[0]) !== daysArr[0])) err('days', '每幾個月請填一個 1～24 的整數（例如 2）');
    else if (freq !== '每週' && freq !== '每N天' && freq !== '每N個月' && daysArr.some(function (d) { return d < 1 || d > 31; })) err('days', '執行日請填 1～31');
    var holiday = str(a.holiday) || '順延';
    if (FinSchema.ENUMS.recurHoliday.indexOf(holiday) < 0) err('holiday', '假日處理請選擇：' + FinSchema.ENUMS.recurHoliday.join('、'));
    var startDate = str(a.startDate);
    if (!FinDates.isValid(startDate)) err('startDate', '請輸入起始日');
    var endDate = str(a.endDate);
    if (endDate && !FinDates.isValid(endDate)) err('endDate', '結束日格式不正確');
    else if (endDate && startDate && endDate < startDate) err('endDate', '結束日不能早於起始日');
    var type = str(a.type);
    if (FinSchema.ENUMS.recurTypes.indexOf(type) < 0) err('type', '請選擇類型');
    var mode = str(a.mode);
    if (FinSchema.ENUMS.recurMode.indexOf(mode) < 0) err('mode', '請選擇執行方式');
    if (type === '貸款還款' && (mode === '券商定期定額' || mode === '手動下單')) err('mode', '貸款還款只能用「自動入帳」或「提醒確認」');
    if ((mode === '券商定期定額' || mode === '手動下單') && type !== '買入' && type !== '賣出') err('mode', '「' + mode + '」只能用在「買入」或「賣出」');

    var srcAccount = str(a.srcAccount), srcSymbol = str(a.srcSymbol), srcQty = a.srcQty === '' || a.srcQty === undefined || a.srcQty === null ? null : Number(a.srcQty);
    var dstAccount = str(a.dstAccount), dstSymbol = str(a.dstSymbol), dstQty = a.dstQty === '' || a.dstQty === undefined || a.dstQty === null ? null : Number(a.dstQty);
    function checkAccount(field, id, label) { if (id && !c.accounts[id]) err(field, '找不到' + label + '帳戶'); }
    function checkSymbol(field, sym, label) { if (sym && !c.instruments[sym]) err(field, '找不到' + label + '標的'); }
    checkAccount('srcAccount', srcAccount, '來源'); checkAccount('dstAccount', dstAccount, '目的');
    checkSymbol('srcSymbol', srcSymbol, '來源'); checkSymbol('dstSymbol', dstSymbol, '目的');

    if (type === '收入' || type === '股息') { if (!dstAccount || !dstSymbol) err('dstAccount', '請填目的帳戶與標的'); }
    if (type === '股息') {
      // 股息範本：「來源標的」用來記這筆股息屬於哪個標的（例如 VOO），沒有來源帳戶與數量
      srcAccount = ''; srcQty = null;
      if (!srcSymbol) err('srcSymbol', '請選擇這筆股息屬於哪個標的');
      else if (c.instruments[srcSymbol] && c.instruments[srcSymbol].type === '法幣') err('srcSymbol', '請選擇股票／ETF 等投資標的');
    }
    else if (type === '支出') { if (!srcAccount || !srcSymbol) err('srcAccount', '請填來源帳戶與標的'); }
    else if (type === '轉帳') {
      // 轉帳：轉出多少就轉入多少、幣別相同，只要填一次（轉入那邊跟著轉出）
      if (!srcAccount || !srcSymbol) err('srcAccount', '請填轉出帳戶與幣別');
      if (!dstAccount) err('dstAccount', '請填轉入帳戶');
      dstSymbol = srcSymbol; dstQty = srcQty;
    } else if (type === '換匯') {
      if (!srcAccount || !srcSymbol) err('srcAccount', '請填來源帳戶與標的');
      if (!dstAccount || !dstSymbol) err('dstAccount', '請填目的帳戶與標的');
    } else if (type === '買入') {
      if (!srcAccount || !srcSymbol) err('srcAccount', '請填付款帳戶與幣別');
      if (!dstAccount || !dstSymbol) err('dstAccount', '請填證券帳戶與標的');
      if (c.instruments[dstSymbol] && c.instruments[dstSymbol].type === '法幣') err('dstSymbol', '目的標的請選股票／ETF／加密貨幣等投資標的');
    } else if (type === '賣出') {
      if (!srcAccount || !srcSymbol) err('srcAccount', '請填證券帳戶與標的');
      if (!dstAccount || !dstSymbol) err('dstAccount', '請填收款帳戶與幣別');
    } else if (type === '貸款還款') {
      var loanAcct = c.accounts[dstAccount];
      if (!loanAcct || loanAcct.type !== '貸款') err('dstAccount', '目的請選擇「貸款」類型的帳戶');
    }
    if (srcQty !== null && (!isFinite(srcQty) || srcQty <= 0)) err('srcQty', '來源數量必須大於 0');
    if (dstQty !== null && (!isFinite(dstQty) || dstQty <= 0)) err('dstQty', '目的數量必須大於 0');

    var categoryId = str(a.categoryId);
    if (type === '收入' || type === '支出') {
      var cat = c.categories[categoryId];
      var wantType = type === '收入' ? '收入' : '支出';
      if (!categoryId) err('categoryId', '請選擇分類');
      else if (!cat) err('categoryId', '找不到分類');
      else if (cat.type !== wantType) err('categoryId', type + '請選擇「' + wantType + '」分類');
    } else categoryId = '';

    var remindDays = a.remindDays === '' || a.remindDays === undefined || a.remindDays === null ? 1 : Number(a.remindDays);
    if (!isFinite(remindDays) || remindDays < 0) err('remindDays', '資金備妥提醒天數必須是不小於 0 的數字');
    var settleDaysRaw = a.settleDays;
    var settleDays = settleDaysRaw === '' || settleDaysRaw === undefined || settleDaysRaw === null ? null : Number(settleDaysRaw);
    if (settleDays !== null && (!isFinite(settleDays) || settleDays < 0)) err('settleDays', '交割天數必須是不小於 0 的數字');
    var note = str(a.note);
    if (note.length > 200) err('note', '備註最多 200 字');
    var anchor = freq === '每N天' || freq === '每N個月' ? (str(a.anchor) || '固定') : '';
    var meRaw = str(a.monthEstimates);
    var monthEstimates = '';
    if (meRaw && ['收入', '支出', '轉帳'].indexOf(type) >= 0) {
      var meObj = FinRecurring.parseMonthEstimates(meRaw);
      monthEstimates = FinRecurring.formatMonthEstimates(meObj);
      var badPart = meRaw.split(/[,，、;；]/).filter(function (x) { return x.trim(); }).length !== Object.keys(meObj).length;
      if (badPart) err('monthEstimates', '各月預估的格式是「月:金額」，例如 1月:2500、3月:670（金額要大於 0）');
    }
    // 確認後轉到：確認金額時連帶記一筆同金額的轉帳（入帳帳戶 → 這個帳戶）。只有「收入＋提醒確認」才有確認金額這一步
    var confirmTransferTo = str(a.confirmTransferTo);
    if (confirmTransferTo) {
      var cta = c.accounts[confirmTransferTo];
      if (type !== '收入' || mode !== '提醒確認') err('confirmTransferTo', '「確認後轉到」只能用在「收入」＋「提醒確認」的定期（例如利息）');
      else if (!cta) err('confirmTransferTo', '找不到「確認後轉到」的帳戶');
      else if (cta.defaultSymbol && dstSymbol && cta.defaultSymbol !== dstSymbol) err('confirmTransferTo', '「' + cta.name + '」的幣別是 ' + cta.defaultSymbol + '，跟這筆收入的 ' + dstSymbol + ' 不同');
    }
    if (anchor && FinSchema.ENUMS.recurAnchor.indexOf(anchor) < 0) err('anchor', '起算方式請選擇：' + FinSchema.ENUMS.recurAnchor.join('、'));
    if (anchor === '實際日期') {
      if (mode !== '提醒確認') err('anchor', '「從實際付款日起算」要搭配「提醒確認」（才知道你實際哪天付款）');
      if (['收入', '支出', '轉帳'].indexOf(type) < 0) err('anchor', '「從實際付款日起算」只能用在收入、支出、轉帳');
    }

    var value = {
      name: FinValidate.safeText(name), freq: freq, days: daysArr.slice().sort(function (x, y) { return x - y; }).join(','), holiday: holiday,
      startDate: startDate, endDate: endDate, type: type, srcAccount: srcAccount, srcSymbol: srcSymbol, srcQty: srcQty,
      dstAccount: dstAccount, dstSymbol: dstSymbol, dstQty: dstQty, categoryId: categoryId, mode: mode,
      remindDays: remindDays, settleDays: settleDays, note: FinValidate.safeText(note), anchor: anchor, monthEstimates: monthEstimates, confirmTransferTo: confirmTransferTo,
    };
    return { errors: errors, value: value };
  }

  H.upsertRecurring = {
    fn: function (p, env) {
      var a = p.recurring;
      if (!a || typeof a !== 'object') throw FinFail('BAD_REQUEST', '缺少定期範本資料');
      return FinRepo.withLock(function () {
        var c = loadContext(env.now);
        var existing = a.id ? FinRepo.findById('recurring', str(a.id)) : null;
        if (a.id && !existing) throw FinFail('NOT_FOUND', '找不到定期範本 ' + a.id);
        if (existing && existing._bad) throw FinFail('DATA_BAD', '這筆定期範本的資料有問題，請直接在試算表修正');
        if (existing) checkExpected(existing, p.expectedUpdatedAt);
        var r = validateRecurringInput(a, c);
        if (r.errors.length) throw FinFail('VALIDATION', r.errors[0].message, { errors: r.errors, warnings: [] });
        var now = ts(env.now), v = r.value, out;
        if (existing) {
          var patch = { name: v.name, freq: v.freq, days: v.days, holiday: v.holiday, startDate: v.startDate, endDate: v.endDate,
            type: v.type, srcAccount: v.srcAccount, srcSymbol: v.srcSymbol, srcQty: v.srcQty, dstAccount: v.dstAccount, dstSymbol: v.dstSymbol,
            dstQty: v.dstQty, categoryId: v.categoryId, mode: v.mode, remindDays: v.remindDays, settleDays: v.settleDays, note: v.note, anchor: v.anchor, monthEstimates: v.monthEstimates, confirmTransferTo: v.confirmTransferTo, updatedAt: now };
          FinRepo.updateRow('recurring', existing._row, patch);
          out = pub(existing); Object.keys(patch).forEach(function (k) { out[k] = patch[k]; });
          FinRepo.audit('修改', 'recurring', out.id, out.name, env.device);
        } else {
          out = { id: FinRepo.nextIds('recurring', 1)[0], name: v.name, freq: v.freq, days: v.days, holiday: v.holiday,
            startDate: v.startDate, endDate: v.endDate, type: v.type, srcAccount: v.srcAccount, srcSymbol: v.srcSymbol, srcQty: v.srcQty,
            dstAccount: v.dstAccount, dstSymbol: v.dstSymbol, dstQty: v.dstQty, categoryId: v.categoryId, mode: v.mode,
            remindDays: v.remindDays, settleDays: v.settleDays, active: true, lastRun: '', note: v.note, anchor: v.anchor, monthEstimates: v.monthEstimates, confirmTransferTo: v.confirmTransferTo, createdAt: now, updatedAt: now };
          FinRepo.append('recurring', [out]);
          FinRepo.audit('新增', 'recurring', out.id, out.name, env.device);
        }
        // 存檔當下就把這個範本「已經到期」的那幾期產生出來（例如到期當天才新增的規則），不用等隔天早上 7 點的排程。
        // 跟排程用同一段程式（FinRecurringJob.generateDue），排程明天會產生什麼，這裡就產生什麼；停用中的範本不產生。
        var generated = [];
        if (out.active) {
          generated = FinRecurringJob.generateDue(loadContext(env.now), env, { onlyId: out.id }).created.map(pub);
          var fresh = FinRepo.findById('recurring', out.id); // 「上次執行日」「更新時間」可能被改了，回傳最新的（不然下次編輯會被當成衝突）
          if (fresh && !fresh._bad) out = pub(fresh);
        }
        return { recurring: out, generated: generated };
      });
    },
  };

  H.setRecurringActive = {
    fn: function (p, env) {
      return FinRepo.withLock(function () {
        loadContext(env.now);
        var row = FinRepo.findById('recurring', str(p.id));
        if (!row) throw FinFail('NOT_FOUND', '找不到定期範本');
        var active = !!p.active, now = ts(env.now);
        FinRepo.updateRow('recurring', row._row, { active: active, updatedAt: now });
        FinRepo.audit(active ? '啟用' : '停用', 'recurring', row.id, row.name, env.device);
        var out = pub(row); out.active = active; out.updatedAt = now;
        return { recurring: out };
      });
    },
  };

  /** 刪除定期範本：只能刪「已停用」而且從來沒有產生過交易（含待確認、作廢）的範本，避免交易找不到來源 */
  H.deleteRecurring = {
    fn: function (p, env) {
      return FinRepo.withLock(function () {
        var c = loadContext(env.now);
        var row = FinRepo.findById('recurring', str(p.id));
        if (!row) throw FinFail('NOT_FOUND', '找不到定期範本');
        if (row._bad) throw FinFail('DATA_BAD', '這筆定期範本的資料有問題，請直接在試算表修正');
        checkExpected(row, p.expectedUpdatedAt);
        if (row.active) throw FinFail('BAD_STATE', '請先停用這個範本，再刪除');
        var used = c.txRows.filter(function (t) { return t.recurringId === row.id; }).length;
        if (used) throw FinFail('BAD_STATE', '這個範本已經產生過 ' + used + ' 筆交易，刪掉會讓那些交易找不到來源，只能停用');
        FinRepo.deleteRow('recurring', row._row);
        FinRepo.audit('刪除', 'recurring', row.id, row.name, env.device);
        return { id: row.id, deleted: true };
      });
    },
  };

  /** 手動立即執行一次排程（正常由每日觸發器自動執行；這裡提供給畫面上的「立即檢查」按鈕與測試使用） */
  H.runRecurringScheduler = {
    fn: function (p, env) { return FinRecurringJob.runDaily(env.now); },
  };

  /** 立即檢查股息公告（正常由每日排程自動執行） */
  H.checkDividends = {
    fn: function (p, env) {
      return FinRepo.withLock(function () {
        var c = loadContext(env.now);
        var r = FinDividends.run(c, env);
        return { created: r.created.map(pub), waiting: r.waiting, skipped: r.skipped, errors: r.errors, refreshed: r.refreshed || [] };
      });
    },
  };

  /** 立即查股息的實際發放日（正常由每日排程自動執行）：ETF 查證交所、一般股票查公開資訊觀測站 */
  H.resolveDividendPayDates = {
    fn: function (p, env) {
      return FinRepo.withLock(function () {
        var c = loadContext(env.now);
        return FinDividends.resolvePayDates(c, env);
      });
    },
  };

  /** 網頁端查到的股息發放日（證交所 ETF 分配收益允許瀏覽器直接讀）：p.items=[{symbol, exDate, payDate}] */
  H.setDividendPayDates = {
    fn: function (p, env) {
      return FinRepo.withLock(function () {
        var c = loadContext(env.now);
        return FinDividends.applyPayDates(c, env, Array.isArray(p.items) ? p.items : [], '證交所');
      });
    },
  };

  function numOrThrow(v, label) {
    var n = Number(v);
    if (v === undefined || v === null || v === '' || !isFinite(n)) throw FinFail('VALIDATION', '請輸入' + label);
    return n;
  }
  /** 必填、要大於 0 的股數和金額（訊息跟編輯表單一樣）；zeroHint：填 0 時多說一句 */
  function positiveOrThrow(v, field, label, zeroHint) {
    var n = Number(v), empty = v === undefined || v === null || String(v).trim() === '';
    var msg = empty ? '請輸入' + label : !isFinite(n) ? label + '不是有效的數字' : n <= 0 ? label + '必須大於 0' + (n === 0 && zeroHint ? zeroHint : '') : '';
    if (msg) throw FinFail('VALIDATION', msg, { errors: [{ field: field, message: msg }], warnings: [] });
    return n;
  }
  /** 確認待辦（收入、支出、轉帳、換匯、股息）：t＝確認後的內容，有帳戶的那一邊金額都要大於 0。寫入任何一筆之前先檢查 */
  function checkConfirmAmounts(t) {
    var fx = t.type === '換匯', hint = '；這一期真的是 0 元的話，請按「略過」';
    if (t.srcAccount) positiveOrThrow(t.srcQty, 'srcQty', fx ? '賣出金額' : '金額', hint);
    if (t.dstAccount) positiveOrThrow(t.dstQty, 'dstQty', fx ? '買入金額' : t.type === '股息' ? '實收金額' : '金額', hint);
  }
  /** 選填的手續費、稅款：空白＝0；負數和不是數字的擋下來（訊息跟編輯表單一樣） */
  function optMoneyOrThrow(v, field, label) {
    if (v === undefined || v === null || String(v).trim() === '') return 0;
    var n = Number(v), msg = !isFinite(n) ? label + '不是有效的數字' : n < 0 ? label + '不能是負數' : '';
    if (msg) throw FinFail('VALIDATION', msg, { errors: [{ field: field, message: msg }], warnings: [] });
    return n;
  }

  /**
   * 「確認後轉到」：確認一筆收入（例如利息）的同時，連帶記一筆同金額的轉帳，從實際入帳的帳戶轉到另一個帳戶。
   * 定期範本的「確認後轉到」是預設值，確認那一刻可以改：
   *  - trade.transfer＝false：這次不轉；true：這次要轉（範本沒設也可以，帳戶用 trade.transferTo）；沒帶：照範本（有設就轉）
   *  - trade.transferTo：這次轉到哪個帳戶（沒帶就用範本設定的）；trade.transferDate：轉帳日期（沒帶就跟入帳同一天）
   * 回傳還沒寫入的轉帳（寫入前先檢查完），不用轉就回 null：這次不轉、沒有設定帳戶、入帳帳戶就是那個帳戶（例如利息存戶自己的利息）、沒有金額。
   * fin＝確認後這筆收入的 {date, dstAccount, dstSymbol, dstQty}。
   * 轉帳的「關聯交易ID」記這筆收入的交易ID：作廢／還原那筆收入時一起處理（見 setStatus），不會留下孤兒轉帳。
   */
  function confirmTransferFor(c, row, tpl, fin, trade) {
    if (row.type !== '收入') return null;
    trade = trade || {};
    if (tpl && tpl._bad) tpl = null;
    var tfail = function (field, msg) { return FinFail('VALIDATION', msg, { errors: [{ field: field, message: msg }], warnings: [] }); };
    var asked = trade.transfer === true || trade.transfer === 'true';
    if (trade.transfer === false || trade.transfer === 'false') return null;
    var picked = str(trade.transferTo);
    var to = picked || (tpl ? str(tpl.confirmTransferTo) : '');
    if (!to) { if (asked) throw tfail('transferTo', '請選擇這次要轉到哪個帳戶'); return null; }
    if (to === fin.dstAccount) return null;
    var ta = c.accounts[to];
    if (!ta) throw tfail('transferTo', picked ? '找不到要轉到的帳戶' : '找不到這條定期設定的「確認後轉到」帳戶，請改選別的帳戶，或到「定期」修改這條規則');
    if (!(Number(fin.dstQty) > 0)) { if (asked) throw tfail('dstQty', '要轉帳的話請先填金額'); return null; }
    if (ta.defaultSymbol && ta.defaultSymbol !== fin.dstSymbol) throw tfail('transferTo', '「' + ta.name + '」的幣別是 ' + ta.defaultSymbol + '，跟這筆收入的 ' + fin.dstSymbol + ' 不同');
    var date = fin.date;
    var td = str(trade.transferDate);
    if (td) { if (!FinDates.isValid(td)) throw tfail('transferDate', '轉帳日期格式不正確'); date = td; }
    var res = FinValidate.validateTransaction({ type: '轉帳', date: date, srcAccount: fin.dstAccount, srcSymbol: fin.dstSymbol, srcQty: fin.dstQty,
      dstAccount: to, dstSymbol: fin.dstSymbol, dstQty: fin.dstQty, note: (tpl ? '定期：' + tpl.name : '收入') + '（確認後轉到 ' + ta.name + '）' }, validationCtx(c, null));
    if (!res.ok) throw tfail('transferTo', '連帶的轉帳（轉到「' + ta.name + '」）記不了：' + ((res.errors[0] || {}).message || '資料不正確'));
    res.tx.relatedTxId = row.id;
    return res.tx;
  }
  /** 把 confirmTransferFor 準備好的轉帳寫進去 */
  function appendConfirmTransfer(tx, now, env) {
    tx.id = FinRepo.nextIds('transactions', 1)[0]; tx.status = '有效'; tx.createdAt = now; tx.updatedAt = now;
    FinRepo.append('transactions', [tx]);
    FinRepo.audit('新增', 'transactions', tx.id, '確認後轉到：' + summarizeTx(tx), env.device);
    return pub(tx);
  }

  /** 照原本的金額和日期確認（不改內容），連同準備好的「確認後轉到」轉帳；回傳寫入後的交易 */
  function confirmAsIs(legs, xfer, now, env) {
    var out = legs.map(function (t) {
      FinRepo.updateRow('transactions', t._row, { status: '有效', updatedAt: now });
      FinRepo.audit('確認', 'transactions', t.id, summarizeTx(t), env.device);
      var o = pub(t); o.status = '有效'; o.updatedAt = now; return o;
    });
    if (xfer) out.push(appendConfirmTransfer(xfer, now, env));
    return out;
  }

  /**
   * 一次確認多筆：p.items＝[{ id, updatedAt }]（一組多筆的只帶第一筆）。全部先檢查過才寫入，有一筆不行就都不確認，
   * 不會只確認到一半；別台裝置已經處理過或改過的（updatedAt 不同）也會擋下來。
   */
  H.confirmPendingBatch = {
    fn: function (p, env) {
      var items = Array.isArray(p.items) ? p.items : [];
      if (!items.length) throw FinFail('BAD_REQUEST', '沒有選要確認的交易');
      if (items.length > 50) throw FinFail('BAD_REQUEST', '一次最多確認 50 筆');
      var requestId = str(p.requestId).slice(0, 64);
      return FinRepo.withLock(function () {
        if (requestId) { var prev = cacheGet('req:' + requestId); if (prev) return JSON.parse(prev); }
        var c = loadContext(env.now), now = ts(env.now), byId = mapBy(c.txRows, 'id'), tplById = mapBy(c.recurringRows, 'id'), used = {};
        var plans = [];
        items.forEach(function (it) {
          var row = byId[str(it && it.id)], tpl = row ? tplById[row.recurringId] : null;
          var no = function (code, why) { return FinFail(code, (row ? '「' + (tpl ? tpl.name : row.type) + '」' : '有一筆') + why + '，所以這次都沒有確認'); };
          if (!row) throw no('NOT_FOUND', '找不到了');
          if (used[row.id]) return;
          if (row.status !== '待確認') throw no('BAD_STATE', '已經處理過了');
          if (it.updatedAt && String(it.updatedAt) !== String(row.updatedAt)) throw no('CONFLICT', '剛剛被改過');
          var legs = row.groupId ? c.txRows.filter(function (t) { return t.groupId === row.groupId && t.status === '待確認'; }) : [row];
          legs.forEach(function (t) { used[t.id] = true; var why = batchBlock(c, t, tplById[t.recurringId]); if (why) throw no('BAD_STATE', why + '，要逐筆確認'); });
          var xfer = null;
          try { xfer = legs.length === 1 ? confirmTransferFor(c, row, tpl || null, row, null) : null; } catch (e) { throw no('VALIDATION', '的「確認後轉到」有問題（' + e.message + '）'); }
          plans.push({ legs: legs, xfer: xfer });
        });
        var out = [];
        plans.forEach(function (x) { out = out.concat(confirmAsIs(x.legs, x.xfer, now, env)); });
        var res = { count: plans.length, transfers: plans.filter(function (x) { return x.xfer; }).length, transactions: out };
        if (requestId) cachePut('req:' + requestId, JSON.stringify(res), 600);
        return res;
      });
    },
  };

  /** 確認一筆（或一組，例如貸款還款的本金＋利息）待確認交易；非投資類型可同時修改日期與兩端金額 */
  H.confirmPending = {
    fn: function (p, env) {
      var id = str(p.id);
      if (!id) throw FinFail('BAD_REQUEST', '缺少交易ID');
      var requestId = str(p.requestId).slice(0, 64);
      return FinRepo.withLock(function () {
        if (requestId) { var prev = cacheGet('req:' + requestId); if (prev) return JSON.parse(prev); }
        var c = loadContext(env.now);
        var row = loadTxForWrite(c, id);
        if (row.status !== '待確認') throw FinFail('BAD_STATE', '這筆交易目前不是待確認狀態');
        var now = ts(env.now);
        var legs = row.groupId ? c.txRows.filter(function (t) { return t.groupId === row.groupId && t.status === '待確認'; }) : [row];
        if (legs.length === 1 && (row.type === '買入' || row.type === '賣出') && !p.trade) {
          throw FinFail('VALIDATION', '買入／賣出的定期待確認需要填實際成交結果', { errors: [{ field: 'trade', message: '請填實際成交結果' }], warnings: [] });
        }
        var out = [];
        if (legs.length > 1 || !p.trade) {
          legs.forEach(checkConfirmAmounts); // 金額還沒定的不能直接確認
          // 一組交易（例如貸款還款的本金＋利息）或沒有帶修改資料：金額已由排程算好，直接確認、不改金額
          var plainXfer = legs.length === 1 ? confirmTransferFor(c, row, row.recurringId ? FinRepo.findById('recurring', row.recurringId) : null, row, null) : null;
          out = confirmAsIs(legs, plainXfer, now, env);
        } else {
          var trade = p.trade || {};
          var patch = { status: '有效', updatedAt: now };
          if (row.type === '買入' || row.type === '賣出') {
            var newTradeDate = FinDates.isValid(str(trade.date)) ? str(trade.date) : row.date;
            patch.date = newTradeDate;
            var qty = positiveOrThrow(trade.qty, 'qty', '股數');
            var cashQty = positiveOrThrow(trade.cashQty, 'cashQty', row.type === '買入' ? '實付金額' : '實收金額');
            if (row.type === '買入') { patch.dstQty = qty; patch.srcQty = cashQty; } else { patch.srcQty = qty; patch.dstQty = cashQty; }
            patch.amount = positiveOrThrow(trade.amount, 'amount', '成交金額');
            patch.fee = optMoneyOrThrow(trade.fee, 'fee', '手續費');
            patch.tax = optMoneyOrThrow(trade.tax, 'tax', '稅款');
            var tpl = row.recurringId ? FinRepo.findById('recurring', row.recurringId) : null;
            var acctForCalendar = row.type === '買入' ? row.dstAccount : row.srcAccount;
            var markets = marketsForAccount(c, acctForCalendar);
            var settleDays = FinRecurring.defaultSettleDays(tpl || { settleDays: null, mode: '手動下單' }, buySettleDaysForAccount(c, acctForCalendar));
            if (str(trade.settleDate) && FinDates.isValid(str(trade.settleDate))) {
              patch.settleDate = str(trade.settleDate); // 使用者明確指定：視為手動覆寫
            } else if (row.date && row.date !== newTradeDate) {
              patch.settleDate = FinRecurring.recalcSettleDateOnTradeChange({
                currentSettleDate: row.settleDate || row.date, oldTradeDate: row.date, newTradeDate: newTradeDate,
                settleDays: settleDays, markets: markets, holidaySet: holidaySetOf(c),
              });
            } else {
              patch.settleDate = row.settleDate || FinRecurring.computeSettleDate(newTradeDate, settleDays, markets, holidaySetOf(c));
            }
          } else {
            if (row.type === '股息') {
              // 股息：實收金額必填；稅前股息／匯費／二代健保（或預扣稅）可一起改，沒帶就維持原本的預估
              patch.dstQty = numOrThrow(trade.dstQty, '實收金額');
              if (!(patch.dstQty > 0)) throw FinFail('VALIDATION', '實收金額必須大於 0', { errors: [{ field: 'dstQty', message: '實收金額必須大於 0' }], warnings: [] });
              ['amount', 'fee', 'tax'].forEach(function (k) {
                if (!Object.prototype.hasOwnProperty.call(trade, k)) return;
                var v = trade[k];
                if (v === null || v === '' || v === undefined) { patch[k] = k === 'amount' ? null : 0; return; }
                var n = Number(v);
                if (!isFinite(n) || n < 0) throw FinFail('VALIDATION', '金額格式不正確', { errors: [{ field: k, message: '請輸入不小於 0 的數字' }], warnings: [] });
                patch[k] = n;
              });
              if (!row.relatedSymbol && str(trade.relatedSymbol) && c.instruments[str(trade.relatedSymbol)]) patch.relatedSymbol = str(trade.relatedSymbol);
            }
            if (trade.date && FinDates.isValid(str(trade.date))) patch.date = str(trade.date);
            // 收入／支出：確認時可以換成實際付款（入帳）的帳戶（例如捷運月票這次用別張卡付）
            if (row.type === '收入' || row.type === '支出') {
              var acctKey = row.type === '支出' ? 'srcAccount' : 'dstAccount', symKey = row.type === '支出' ? 'srcSymbol' : 'dstSymbol';
              var newAcct = str(trade[acctKey]);
              if (newAcct && newAcct !== row[acctKey]) {
                var na = c.accounts[newAcct];
                if (!na || na.active === false) throw FinFail('VALIDATION', '找不到這個帳戶', { errors: [{ field: acctKey, message: '找不到這個帳戶或已停用' }], warnings: [] });
                if (FinSchema.LIABILITY_TYPES.indexOf(na.type) >= 0 && na.type !== '信用卡') throw FinFail('VALIDATION', '請選擇銀行、電子錢包、現金或信用卡', { errors: [{ field: acctKey, message: '不能選貸款或應付帳戶' }], warnings: [] });
                if (na.defaultSymbol && na.defaultSymbol !== row[symKey]) throw FinFail('VALIDATION', '這個帳戶的幣別是 ' + na.defaultSymbol + '，跟這筆交易的 ' + row[symKey] + ' 不同', { errors: [{ field: acctKey, message: '幣別不同' }], warnings: [] });
                patch[acctKey] = newAcct;
              }
            }
            if (trade.srcQty !== undefined && trade.srcQty !== null && trade.srcQty !== '' && row.srcAccount) patch.srcQty = Number(trade.srcQty);
            if (row.type !== '股息' && trade.dstQty !== undefined && trade.dstQty !== null && trade.dstQty !== '' && row.dstAccount) patch.dstQty = Number(trade.dstQty);
            if (row.type === '轉帳' && patch.srcQty !== undefined) patch.dstQty = patch.srcQty; // 轉帳：轉入金額一定跟轉出一樣
            // 沒帶金額就用原本的；混合付款時這裡檢查的是總額
            checkConfirmAmounts({ type: row.type, srcAccount: row.srcAccount, dstAccount: row.dstAccount,
              srcQty: patch.srcQty !== undefined ? patch.srcQty : row.srcQty, dstQty: patch.dstQty !== undefined ? patch.dstQty : row.dstQty });
          }
          // 確認時可以順便改備註（例如持股信託每月確認時寫上分配股數、剩餘現金）；一組多筆的確認沒有 trade，不受影響
          if (p.trade && str(p.trade.note)) patch.note = FinValidate.safeText(str(p.trade.note));
          // 混合付款：這次有一部分用其他帳戶付（例如電子錢包餘額、點數折抵）。金額填的是這次的總額，
          // 其他帳戶各付多少另外記成同一組的「支出」，原本這筆（主要付款帳戶）付剩下的；清單上合成一列「混合付款」。
          // 全部檢查過才寫入，不會只確認到一半
          var extraLegs = [], paidTotal = null;
          var cpays = row.type === '支出' && p.trade && Array.isArray(p.trade.payments) ? p.trade.payments.filter(function (pp) { return pp && (str(pp.account) || str(pp.amount)); }) : [];
          if (cpays.length) {
            var pfail = function (field, msg) { return FinFail('VALIDATION', msg, { errors: [{ field: field, message: msg }], warnings: [] }); };
            if (cpays.length > 3) throw pfail('payments', '混合付款最多再加 3 個付款帳戶');
            var mainAcct = patch.srcAccount || row.srcAccount, psym = row.srcSymbol;
            var pInst = c.instruments[psym], pDec = pInst ? pInst.decimals : 0;
            var totalQty = patch.srcQty !== undefined ? patch.srcQty : row.srcQty;
            if (!(totalQty > 0)) throw pfail('srcQty', '混合付款要先填這次的總金額');
            var tUnits = FinMoney.toUnits(totalQty, pDec), pSum = 0, seenP = {};
            seenP[mainAcct] = true;
            var payDate = patch.date || row.date, payNote = patch.note !== undefined ? patch.note : row.note;
            cpays.forEach(function (pp, i) {
              var pid = str(pp.account), pa = c.accounts[pid], pre = '其他付款第 ' + (i + 1) + ' 個：';
              if (!pa) throw pfail('pay' + i + 'Acct', pre + '請選擇付款帳戶');
              if (pa.active === false) throw pfail('pay' + i + 'Acct', pre + '帳戶「' + pa.name + '」已停用');
              if (['貸款', '應收', '應付'].indexOf(pa.type) >= 0) throw pfail('pay' + i + 'Acct', pre + '不能用「' + pa.type + '」帳戶付款');
              if (pa.defaultSymbol && pa.defaultSymbol !== psym) throw pfail('pay' + i + 'Acct', pre + '帳戶「' + pa.name + '」的幣別是 ' + pa.defaultSymbol + '，跟這筆的 ' + psym + ' 不同');
              if (seenP[pid]) throw pfail('pay' + i + 'Acct', pre + (pid === mainAcct ? '跟主要付款帳戶一樣' : '付款帳戶重複了'));
              seenP[pid] = true;
              var amt = Number(pp.amount);
              if (!(amt > 0)) throw pfail('pay' + i + 'Amt', pre + '金額要大於 0');
              if (!FinMoney.fitsDecimals(amt, pDec)) throw pfail('pay' + i + 'Amt', pre + psym + ' 最多 ' + pDec + ' 位小數');
              pSum += FinMoney.toUnits(amt, pDec);
              var pr = FinValidate.validateTransaction({ type: '支出', date: payDate, srcAccount: pid, srcSymbol: psym, srcQty: amt, categoryId: row.categoryId, merchant: row.merchant, note: payNote, tags: row.tags }, validationCtx(c, null));
              if (!pr.ok) throw pfail('pay' + i + 'Acct', pre + ((pr.errors[0] || {}).message || '資料不正確'));
              extraLegs.push(pr.tx);
            });
            if (pSum >= tUnits) throw pfail('payments', '其他付款加起來要少於總額（全部用同一個帳戶付的話，直接選那個帳戶就好）');
            paidTotal = totalQty;
            patch.srcQty = FinMoney.fromUnits(tUnits - pSum, pDec);
            patch.groupId = row.groupId || row.id;
          }
          // 確認後轉到：連帶的轉帳先準備好（檢查不過就整筆不確認），等這筆收入寫入後一起寫
          var etpl = row.recurringId ? FinRepo.findById('recurring', row.recurringId) : null;
          var fin = {}; ['date', 'dstAccount', 'dstSymbol', 'dstQty'].forEach(function (k) { fin[k] = patch[k] !== undefined ? patch[k] : row[k]; });
          var xfer = confirmTransferFor(c, row, etpl, fin, trade);
          FinRepo.updateRow('transactions', row._row, patch);
          FinRepo.audit('確認', 'transactions', row.id, (row.recurringId ? '定期確認入帳：' : '確認入帳：') + summarizeTx(row), env.device);
          if (extraLegs.length) {
            var xIds = FinRepo.nextIds('transactions', extraLegs.length);
            extraLegs.forEach(function (lg, i) { lg.id = xIds[i]; lg.groupId = patch.groupId; lg.status = '有效'; lg.createdAt = now; lg.updatedAt = now; });
            FinRepo.append('transactions', extraLegs);
            FinRepo.audit('新增', 'transactions', xIds[0], '確認時混合付款，其他帳戶 ' + extraLegs.length + ' 筆：' + extraLegs.map(summarizeTx).join('；'), env.device);
          }
          // 各月預估：實際付了多少就記到那個月，明年同一期就用這個金額
          if (etpl && !etpl._bad) {
            var paid = row.type === '收入' ? (patch.dstQty !== undefined ? patch.dstQty : row.dstQty) : (patch.srcQty !== undefined ? patch.srcQty : row.srcQty);
            if (paidTotal !== null) paid = paidTotal; // 混合付款：帳單金額是總額，不是主要帳戶付的那一部分
            var learned = FinRecurring.learnMonthEstimate(etpl, patch.date || row.date, paid);
            if (learned !== null && learned !== String(etpl.monthEstimates || '')) {
              FinRepo.updateRow('recurring', etpl._row, { monthEstimates: learned, updatedAt: now });
              FinRepo.audit('修改', 'recurring', etpl.id, '各月預估更新：' + etpl.name + ' ' + learned, env.device);
            }
          }
          var oo = pub(row); Object.keys(patch).forEach(function (k) { oo[k] = patch[k]; }); out.push(oo);
          extraLegs.forEach(function (lg) { out.push(pub(lg)); });
          if (xfer) out.push(appendConfirmTransfer(xfer, now, env));
        }
        var res = { transactions: out };
        if (requestId) cachePut('req:' + requestId, JSON.stringify(res), 600);
        return res;
      });
    },
  };

  function buySettleDaysForAccount(c, accountId) {
    var bs = c.brokerByAccount[accountId];
    return bs && bs.buySettleDays !== null && bs.buySettleDays !== undefined ? bs.buySettleDays : 2;
  }

  H.skipPending = {
    fn: function (p, env) {
      var id = str(p.id);
      if (!id) throw FinFail('BAD_REQUEST', '缺少交易ID');
      return FinRepo.withLock(function () {
        var c = loadContext(env.now);
        var row = loadTxForWrite(c, id);
        if (row.status !== '待確認') throw FinFail('BAD_STATE', '這筆交易目前不是待確認狀態');
        var legs = row.groupId ? c.txRows.filter(function (t) { return t.groupId === row.groupId && t.status === '待確認'; }) : [row];
        var now = ts(env.now);
        legs.forEach(function (t) {
          FinRepo.updateRow('transactions', t._row, { status: '已略過', updatedAt: now });
          FinRepo.audit('略過', 'transactions', t.id, summarizeTx(t), env.device);
        });
        return { count: legs.length, updatedAt: now };
      });
    },
  };

  /** 略過的還原成待確認（同一組、同一次略過的一起） */
  H.unskipPending = {
    fn: function (p, env) {
      return FinRepo.withLock(function () {
        var c = loadContext(env.now), row = loadTxForWrite(c, str(p.id));
        if (row.status !== '已略過') throw FinFail('BAD_STATE', '這筆交易目前的狀態是「' + row.status + '」，不是略過');
        checkExpected(row, p.expectedUpdatedAt);
        var legs = row.groupId ? c.txRows.filter(function (t) { return t.groupId === row.groupId && t.status === '已略過' && String(t.updatedAt) === String(row.updatedAt); }) : [];
        if (!legs.some(function (t) { return t.id === row.id; })) legs.push(row);
        var tpl = row.recurringId ? mapBy(c.recurringRows, 'id')[row.recurringId] : null;
        // 從實際付款日起算的一次只會有一筆：略過之後下一期已經產生的話，還原會變成兩筆
        if (tpl && FinRecurring.isActualAnchored(tpl)) {
          var next = c.txRows.filter(function (t) { return t.recurringId === tpl.id && t.status !== '作廢' && t.plannedDate > row.plannedDate; })[0];
          if (next) throw FinFail('BAD_STATE', '略過之後，下一期（' + next.date + '）已經產生了，不能再還原這一期；這期如果真的有付，請直接記一筆');
        }
        var warnings = [];
        if (row.type === '股息' && c.txRows.some(function (t) {
          return t.type === '股息' && t.status === '有效' && t.relatedSymbol === row.relatedSymbol && t.date >= FinDates.addDays(row.date, -45) && t.date <= FinDates.addDays(row.date, 45);
        })) warnings.push('前後 45 天內已經有一筆 ' + row.relatedSymbol + ' 的股息，確認前請看一下是不是同一筆');
        var now = ts(env.now);
        legs.forEach(function (t) {
          FinRepo.updateRow('transactions', t._row, { status: '待確認', updatedAt: now });
          FinRepo.audit('還原略過', 'transactions', t.id, summarizeTx(t), env.device);
        });
        return { count: legs.length, warnings: warnings };
      });
    },
  };

  H.postponePending = {
    fn: function (p, env) {
      var id = str(p.id), newDate = str(p.date);
      if (!id || !FinDates.isValid(newDate)) throw FinFail('BAD_REQUEST', '缺少交易ID或新的日期');
      return FinRepo.withLock(function () {
        var c = loadContext(env.now);
        var row = loadTxForWrite(c, id);
        if (row.status !== '待確認') throw FinFail('BAD_STATE', '這筆交易目前不是待確認狀態');
        var tpl = row.recurringId ? FinRepo.findById('recurring', row.recurringId) : null;
        // 可以延後：提醒確認（例如保險費晚幾天才扣、加班費還沒入帳）、手動下單、從實際付款日起算；自動入帳的不會有待確認
        if (!tpl || (tpl.mode !== '手動下單' && tpl.mode !== '提醒確認' && !FinRecurring.isActualAnchored(tpl))) throw FinFail('BAD_STATE', '只有「提醒確認」「手動下單」或「從實際付款日起算」的定期待確認可以延後');
        if (newDate < c.today) throw FinFail('VALIDATION', '延後的日期不能早於今天', { errors: [{ field: 'date', message: '延後的日期不能早於今天' }], warnings: [] });
        var now = ts(env.now);
        // 同一組（例如還款的本金＋利息）一起延後
        var rows = row.groupId ? c.txRows.filter(function (t) { return t.groupId === row.groupId && t.status === '待確認'; }) : [row];
        if (!rows.some(function (t) { return t.id === row.id; })) rows.push(row);
        var outs = rows.map(function (t) {
          var r2 = t.id === row.id ? row : FinRepo.findById('transactions', t.id);
          FinRepo.updateRow('transactions', r2._row, { date: newDate, updatedAt: now });
          FinRepo.audit('延後', 'transactions', r2.id, '定期待確認延後至 ' + newDate, env.device);
          var o = pub(r2); o.date = newDate; o.updatedAt = now; return o;
        });
        var main = outs.filter(function (o) { return o.id === row.id; })[0];
        return outs.length > 1 ? { tx: main, txs: outs } : { tx: main };
      });
    },
  };

  // ---------- 持倉／投資損益 ----------
  function roundHalfEven(x) {
    var f = Math.floor(x), d = x - f;
    if (Math.abs(d - 0.5) < 1e-9) return f % 2 === 0 ? f : f + 1;
    return Math.round(x);
  }

  H.getHoldings = {
    fn: function (p, env) {
      var c = loadContext(env.now);
      var asOf = FinDates.isValid(str(p.asOf)) ? str(p.asOf) : c.today;
      // 價格歷史只在「用外幣現金買賣」時才需要（估算台幣成本）；都用台幣交割就不讀，少讀一張分頁
      var h = holdingsWithHistory(c, asOf);
      var valued = FinHoldings.valuePositions(h.positions, c.instruments, c.prices, c.base);
      // 跟券商 app 一致：台股損益先扣掉預估賣出手續費＋證交稅（netPl）；totalBase 保留「帳面損益（未扣費用）」
      valued.forEach(function (v) {
        var sc = FinHoldings.estimateSellCost(v, c.instruments[v.symbol], c.brokerByAccount[v.accountId], c.base);
        v.sellFee = sc.fee; v.sellTax = sc.tax; v.sellCost = sc.total; v.sellFeeRate = sc.feeRate; v.sellTaxRate = sc.taxRate;
        // 券商 app 的損益取整數用「四捨六入五成雙」（剛好 .5 時取偶數，例如 1,234.5 → 1,234、1,235.5 → 1,236）；
        // 先四捨五入到分，避免浮點誤差（例如 5747.9999999）
        var raw = v.missing ? null : Math.round((v.totalBase - sc.total) * 100) / 100;
        v.netPl = raw === null ? null : (sc.total > 0 ? roundHalfEven(raw) : v.totalBase);
      });
      return { asOf: asOf, positions: valued, realized: h.realized, dividends: h.dividends, issues: h.issues };
    },
  };

  // 手動更新價格（投資頁「更新價格」按鈕）：跟排程一樣讀試算表的 GOOGLEFINANCE 現價、上櫃股票查櫃買中心收盤價。
  // 1 分鐘內只能按一次，避免連按一直打外部 API。
  H.refreshPrices = {
    fn: function (p, env) {
      var nowMs = env.now;
      var last = Number(cacheGet('refreshPrices:last') || 0);
      if (last && nowMs - last < 60000) return { skipped: true, waitSeconds: Math.ceil((60000 - (nowMs - last)) / 1000) };
      var changed = FinRepo.withLock(function () { return FinJobs.refreshPrices(); });
      cachePut('refreshPrices:last', String(nowMs), 300);
      FinRepo.audit('更新價格', 'prices', '', '手動更新價格（' + changed + ' 檔）', env.device);
      return { changed: changed, at: FinDates.timestamp(nowMs) };
    },
  };

  // ---------- 備份與淨資產走勢（見 server/maintenance.js） ----------
  H.getBackupStatus = {
    fn: function () { return { last: FinMaint.lastBackup(), keep: FinMaint.KEEP, folderName: FinMaint.BACKUP_FOLDER, schedule: '每週日清晨 4 點' }; },
  };
  H.backupNow = {
    fn: function (p, env) {
      var last = Number(cacheGet('backupNow:last') || 0);
      if (last && env.now - last < 10 * 60000) throw FinFail('BUSY', '剛剛才備份過，請 ' + Math.ceil((10 * 60000 - (env.now - last)) / 60000) + ' 分鐘後再試');
      var info;
      try { info = FinMaint.backup(env.now, '手動（' + (env.device || '網頁') + '）'); }
      catch (e) {
        if (e && e.code) throw e;
        var msg = String(e && e.message || e);
        if (/permission|權限|authoriz|授權/i.test(msg)) throw FinFail('NOT_AUTHORIZED', '備份需要雲端硬碟的授權：請到 Apps Script 編輯器執行一次「menuBackupNow」並按「允許」');
        throw FinFail('BACKUP_FAILED', '備份失敗：' + msg);
      }
      cachePut('backupNow:last', String(env.now), 900);
      FinRepo.audit('備份', 'backup', '', info.name, env.device);
      return { backup: info };
    },
  };
  H.getNetWorthHistory = {
    fn: function (p, env) {
      var c = loadContext(env.now);
      return { base: c.base, rows: FinMaint.history(c) };
    },
  };

  H.changePin = {
    fn: function (p, env) {
      if (!FinAuth.checkPin(p.oldPin)) throw FinFail('AUTH_FAILED', '目前的 PIN 不正確');
      FinAuth.setPin(p.newPin);
      FinRepo.audit('修改', 'settings', '', '變更 PIN', env.device);
      return { changed: true };
    },
  };

  // ---------- 進入點 ----------
  function errorResponse(e) {
    if (e && e.finCode) {
      var err = { code: e.finCode, message: e.message };
      if (e.extra) err.details = e.extra;
      return { ok: false, error: err };
    }
    try { Logger.log('INTERNAL ERROR: ' + (e && e.stack ? e.stack : e)); } catch (x) { /* ignore */ }
    return { ok: false, error: { code: 'INTERNAL', message: '系統發生錯誤，請稍後再試' } };
  }

  function handle(body) {
    FinRepo.reset();
    var now = FinClock.now();
    try {
      if (!body || typeof body !== 'object' || Array.isArray(body)) throw FinFail('BAD_REQUEST', '請求格式錯誤');
      var h = Object.prototype.hasOwnProperty.call(H, body.action) ? H[body.action] : null;
      if (!h) throw FinFail('BAD_ACTION', '不支援的操作');
      var sess = null;
      if (h.auth !== false) sess = FinAuth.verifySession(body.session, now);
      var env = { device: sess ? sess.deviceName : '', session: sess, now: now };
      var data = h.fn(body.params && typeof body.params === 'object' ? body.params : {}, env);
      var out = { ok: true, action: body.action, data: data }; // 回傳 action：前端用來確認這是「這次操作」的結果，而不是被轉址成 GET 的 doGet 訊息
      if (sess) { var ns = FinAuth.refreshIfNeeded(sess, now); if (ns) out.session = ns; }
      return out;
    } catch (e) {
      return errorResponse(e);
    }
  }

  return { handle: handle, actions: Object.keys(H), loadContext: loadContext, computeAll: computeAll, installmentSchedules: installmentSchedules, cashflow: cashflow, pushSummary: pushSummary, workbenchSubscriptions: workbenchSubscriptions };
})();

// ==================== server/dividends.js ====================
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

// ==================== server/recurring.js ====================
/**
 * 定期交易排程：每天執行一次（與既有的每日排程共用同一個時間觸發器，見 server/main.js 的 dailyJob）。
 *  1. generateDue：把到期（含漏跑補跑）的定期交易，依執行方式寫成「有效」或「待確認」交易；同一（定期ID、預定日）只會產生一次。
 *  2. sendReminders：資金備妥提醒（券商定期定額／手動下單）、手動下單當天提醒、交割前備妥款項提醒、
 *     待確認放太久提醒、信用卡繳款日將近提醒。寄信失敗（例如還沒授權 script.send_mail）不會讓排程整個失敗。
 * 這裡直接沿用 FinApi.loadContext 讀主檔，避免重複一份載入邏輯。
 */
var FinRecurringJob = (function () {
  var STALE_PENDING_DAYS = 3; // 待確認放超過幾天寄信提醒一次（db-design 7.5「超過設定天數會寄信提醒」，天數未特別指定，取一個合理預設值）
  var CARD_REMIND_DAYS = 3; // 信用卡繳款日前幾天寄信提醒（db-design 沒有指定天數，取一個合理預設值）
  var EARLY_DAYS = 14; // 遇假日提前最多可能提前幾天（春節連假也夠）：預定日在這範圍內、實際日期已到的就先產生
  var LOOKAHEAD_DAYS = 14;// 往前看幾天找「即將到來」的到期日，用來判斷今天是不是資金備妥提醒日

  function ts(ms) { return FinDates.timestamp(ms); }
  function pub(row) { var o = {}; Object.keys(row).forEach(function (k) { if (k.charAt(0) !== '_') o[k] = row[k]; }); return o; }

  function marketsFor(c, accountId) {
    var bs = c.brokerByAccount[accountId];
    return bs && bs.calendar === '台灣+美國' ? ['台灣', '美國'] : ['台灣'];
  }
  function buySettleDaysFor(c, accountId) {
    var bs = c.brokerByAccount[accountId];
    return bs && bs.buySettleDays !== null && bs.buySettleDays !== undefined ? bs.buySettleDays : 2;
  }
  function holidaySetOf(c) {
    if (!c.__holidaySet) c.__holidaySet = FinDates.buildHolidaySet(c.holidayRows);
    return c.__holidaySet;
  }
  function accountName(c, id) { var a = c.accounts[id]; return a ? a.name : id; }

  function alreadyGenerated(txRows, recurringId, plannedDate) {
    for (var i = 0; i < txRows.length; i++) {
      if (txRows[i].recurringId === recurringId && txRows[i].plannedDate === plannedDate) return true;
    }
    return false;
  }

  /**
   * 股息定期範本的預估金額：上一次實收 ÷ 那時候的持股 ＝「每股實收」，再乘上目前持股。
   * 定期定額的持股每個月都在增加，範本填的固定金額會越來越不準；沒有入帳紀錄（或算不出持股）就回 null，改用範本填的金額。
   * 回傳 { amount, perShare, shares, basedOn（上次那筆交易 ID）, lastDate }
   */
  function dividendEstimate(c, tpl) {
    var sym = tpl.srcSymbol, cash = tpl.dstSymbol || c.base;
    if (tpl.type !== '股息' || !sym) return null;
    if (!c.__divEst) c.__divEst = {};
    var key = sym + '|' + cash;
    if (Object.prototype.hasOwnProperty.call(c.__divEst, key)) return c.__divEst[key];
    var last = c.txRows.filter(function (t) {
      return t.status === '有效' && t.type === '股息' && t.relatedSymbol === sym && Number(t.dstQty) > 0 && (t.dstSymbol || c.base) === cash && t.date <= c.today;
    }).sort(function (a, b) { return a.date < b.date ? 1 : a.date > b.date ? -1 : 0; })[0];
    var res = null;
    if (last) {
      var qtyAt = function (asOf) {
        var q = 0;
        FinHoldings.computeHoldings(c.txRows, c.instruments, { base: c.base, asOf: asOf, prices: c.prices }).positions.forEach(function (p) { if (p.symbol === sym) q += Number(p.qty) || 0; });
        return q;
      };
      var before = qtyAt(FinDates.addDays(last.date, -1)); // 入帳前一天的持股（除息日前買的才配得到）
      var approx = false;
      if (!(before > 0)) {
        // 持股是在配息之後才補登（例如期初持股整筆記在較晚的日期）：用配息後第一筆持股紀錄當天的股數當作當時持股
        var first = c.txRows.filter(function (t) { return t.status === '有效' && t.dstSymbol === sym && t.date >= last.date && t.date <= c.today; })
          .sort(function (a, b) { return a.date < b.date ? -1 : a.date > b.date ? 1 : 0; })[0];
        if (first) { before = qtyAt(first.date); approx = true; }
      }
      var now = qtyAt(c.today);
      if (before > 0 && now > 0) {
        var inst = c.instruments[cash], dec = inst ? FinMoney.billingDecimals(cash, inst.decimals) : 0;
        res = { amount: FinMoney.round(Number(last.dstQty) * now / before, dec), perShare: Number(last.dstQty) / before, shares: now, basedOn: last.id, lastDate: last.date, approx: approx };
      }
    }
    c.__divEst[key] = res;
    return res;
  }

  /** 一般（非貸款還款）範本：依到期日與執行方式產生一或多筆交易列（尚未寫入） */
  function buildOccurrenceRows(tpl, occ, c, env) {
    var now = ts(env.now);
    var isInvest = tpl.type === '買入' || tpl.type === '賣出';
    var status = tpl.mode === '自動入帳' ? '有效' : '待確認';
    var row = {
      date: occ.due, settleDate: '', type: tpl.type,
      srcAccount: tpl.srcAccount, srcSymbol: tpl.srcSymbol, srcQty: tpl.srcQty,
      dstAccount: tpl.dstAccount, dstSymbol: tpl.dstSymbol, dstQty: tpl.dstQty,
      categoryId: tpl.categoryId, amount: null, fee: null, tax: null,
      relatedSymbol: '', groupId: '', relatedTxId: '', recurringId: tpl.id, plannedDate: occ.planned,
      note: '定期：' + tpl.name, status: status, createdAt: now, updatedAt: now,
    };
    if (FinRecurring.usesMonthEstimates(tpl)) {
      // 各月預估：這個月大約多少（例如夏天的電費比較高）
      var est = FinRecurring.estimateFor(tpl, occ.planned).amount;
      if (tpl.type === '收入') row.dstQty = est;
      else { row.srcQty = est; if (tpl.type === '轉帳') row.dstQty = est; }
    }
    if (tpl.type === '股息') {
      // 股息範本：來源標的＝這筆股息屬於哪個標的；金額（目的數量）沒填代表等入帳再填
      var divCat = c.categoryRows.filter(function (x) { return x.type === '系統' && x.name === '股息'; })[0];
      row.relatedSymbol = tpl.srcSymbol || ''; row.srcAccount = ''; row.srcSymbol = ''; row.srcQty = null;
      row.categoryId = divCat ? divCat.id : '';
      if (status === '待確認') { var de = dividendEstimate(c, tpl); if (de) row.dstQty = de.amount; } // 待確認的先放「每股實收 × 目前持股」的預估，入帳後再改實收
      if (status === '有效' && !(Number(row.dstQty) > 0)) status = row.status = '待確認'; // 沒有金額不能自動入帳
    }
    if (isInvest) {
      // 到期時股數／成交金額都還不知道（要等券商成交或你自己下單），只有「來源」的預計投入金額是已知的
      row.dstQty = tpl.type === '買入' ? null : tpl.dstQty; // 買入：股數未知；賣出模式較少見，維持範本預設股數
      if (tpl.mode === '券商定期定額') {
        row.settleDate = occ.due; // 交割天數 0：當天扣款
      } else {
        row.settleDate = ''; // 手動下單：交割日等實際成交日確定後才算
      }
      if (status === '有效') { // 自動入帳且是買入/賣出的極少見情境：沒有實際成交資料可用，直接用範本預設值
        row.amount = tpl.srcQty || 0;
        var markets = marketsFor(c, tpl.dstAccount || tpl.srcAccount);
        row.settleDate = FinRecurring.computeSettleDate(occ.due, FinRecurring.defaultSettleDays(tpl, buySettleDaysFor(c, tpl.dstAccount)), markets, holidaySetOf(c));
      }
    } else if (status === '有效') {
      row.settleDate = occ.due;
    }
    return [row];
  }

  /** 貸款還款範本：依攤還表算出這一期的本金／利息，產生同群組的「轉帳」（本金）＋「支出」（利息）——沿用批次 3 的邏輯 */
  function buildLoanRows(tpl, occ, c, env) {
    var loanAccountId = tpl.dstAccount || tpl.srcAccount;
    var acct = c.accounts[loanAccountId];
    var ls = c.loanByAccount[loanAccountId];
    if (!acct || acct.type !== '貸款' || !ls) return { rows: [], skipped: '找不到貸款帳戶或貸款設定（' + loanAccountId + '）' };
    var inst = c.instruments[acct.defaultSymbol];
    var decimals = inst ? inst.decimals : 0;
    var sched = FinLoan.schedule(ls, FinMoney.billingDecimals(acct.defaultSymbol, decimals));
    // 用「原訂還款日」找期別：遇假日順延後的實際日期會晚於那一期的日期，用它找會跳到下一期（本金／利息拆錯）
    var period = FinLoan.findPeriod(sched, occ.planned || occ.due) || sched[sched.length - 1];
    if (!period) return { rows: [], skipped: '貸款已繳清' };
    var fromAccount = ls.payAccountId || tpl.srcAccount;
    var status = tpl.mode === '自動入帳' ? '有效' : '待確認';
    var now = ts(env.now);
    var rows = [];
    if (period.principal > 0) {
      rows.push({
        date: occ.due, settleDate: occ.due, type: '轉帳',
        srcAccount: fromAccount, srcSymbol: acct.defaultSymbol, srcQty: period.principal,
        dstAccount: loanAccountId, dstSymbol: acct.defaultSymbol, dstQty: period.principal,
        categoryId: '', amount: null, fee: null, tax: null, relatedSymbol: '', groupId: '', relatedTxId: '',
        recurringId: tpl.id, plannedDate: occ.planned, note: '定期：' + tpl.name + '（第 ' + period.period + ' 期本金）',
        status: status, createdAt: now, updatedAt: now,
      });
    }
    if (period.interest > 0) {
      var interestCat = c.categoryRows.filter(function (x) { return x.type === '支出' && x.name === '利息'; })[0];
      rows.push({
        date: occ.due, settleDate: occ.due, type: '支出',
        srcAccount: fromAccount, srcSymbol: acct.defaultSymbol, srcQty: period.interest,
        dstAccount: '', dstSymbol: '', dstQty: null,
        categoryId: interestCat ? interestCat.id : '', amount: null, fee: null, tax: null, relatedSymbol: '', groupId: '', relatedTxId: '',
        recurringId: tpl.id, plannedDate: occ.planned, note: '定期：' + tpl.name + '（第 ' + period.period + ' 期利息）',
        status: status, createdAt: now, updatedAt: now,
      });
    }
    return { rows: rows };
  }

  /**
   * 產生所有到期（含漏跑補跑）的定期交易；回傳 {created:[...], skipped:[...]}
   * opts.onlyId：只處理這一個範本——新增／修改範本當下就把已經到期的那幾期產生出來，不用等隔天早上的排程
   * （跟排程走同一段程式：一樣用「上次執行日」和（定期ID、預定日）去重，所以不會跟排程重複，也不會把確認過、略過、作廢的那幾期再產生一次）。
   */
  function generateDue(c, env, opts) {
    var created = [], skipped = [];
    var onlyId = opts && opts.onlyId ? String(opts.onlyId) : '';
    var templates = FinRepo.goodRows('recurring').filter(function (t) { return t.active && (!onlyId || t.id === onlyId); });
    templates.forEach(function (tpl) {
      var markets = tpl.type === '貸款還款' ? ['台灣'] : marketsFor(c, tpl.dstAccount || tpl.srcAccount);
      var days = String(tpl.days || '').split(',').map(function (s) { return s.trim(); }).filter(Boolean).map(Number);
      var occ;
      if (FinRecurring.isActualAnchored(tpl)) {
        // 從實際日期起算：一次只會有一筆，上一筆確認（或略過）之後才從那天再算 N 天
        var nx = FinRecurring.actualAnchoredNext(tpl, c.txRows);
        occ = [];
        if (nx && nx.planned && !(tpl.endDate && nx.planned > tpl.endDate)) {
          var due = FinRecurring.adjustForHoliday(nx.planned, tpl.holiday, markets, holidaySetOf(c));
          if (due <= c.today) occ.push({ planned: nx.planned, due: due });
        }
      } else {
        var fromExclusive = tpl.lastRun || FinDates.addDays(tpl.startDate, -1);
        // 遇假日「提前」的話，實際日期會早於預定日（例如 15 號是週日 → 13 號週五）：往後多看幾天，
        // 預定日或實際日期其中一個到了就產生（順延的照舊在預定日產生）。照預定日排序，遇到第一筆兩個都還沒到的就停，
        // 確保 lastRun 不會跳過還沒產生的那一次。
        occ = FinRecurring.occurrences({ freq: tpl.freq, days: days, holiday: tpl.holiday, startDate: tpl.startDate, endDate: tpl.endDate },
          fromExclusive, FinDates.addDays(c.today, EARLY_DAYS), markets, holidaySetOf(c));
        occ.sort(function (a, b) { return a.planned < b.planned ? -1 : a.planned > b.planned ? 1 : 0; });
        var ready = [];
        for (var oi = 0; oi < occ.length; oi++) { if (occ[oi].planned > c.today && occ[oi].due > c.today) break; ready.push(occ[oi]); }
        occ = ready;
      }
      if (!occ.length) return;
      var maxPlanned = tpl.lastRun || '';
      occ.forEach(function (o) {
        if (o.planned > maxPlanned) maxPlanned = o.planned;
        if (alreadyGenerated(c.txRows, tpl.id, o.planned)) return; // 去重：同一（定期ID、預定日）不重複產生
        var built = tpl.type === '貸款還款' ? buildLoanRows(tpl, o, c, env) : { rows: buildOccurrenceRows(tpl, o, c, env) };
        if (built.skipped) { skipped.push({ recurringId: tpl.id, planned: o.planned, reason: built.skipped }); return; }
        if (!built.rows.length) return;
        var ids = FinRepo.nextIds('transactions', built.rows.length);
        var groupId = built.rows.length > 1 ? ids[0] : '';
        built.rows.forEach(function (r, i) { r.id = ids[i]; if (groupId) r.groupId = groupId; });
        FinRepo.append('transactions', built.rows);
        built.rows.forEach(function (r) {
          c.txRows.push(r); // 讓同一次排程執行內，後續的到期日去重判斷看得到剛剛產生的列
          FinRepo.audit('新增', 'transactions', r.id, '定期產生：' + tpl.name + '（' + r.date + '，' + r.status + '）', 'scheduler');
          created.push(r);
        });
        if (tpl.mode === '手動下單') {
          FinMail.sendIfAny([{ templateName: tpl.name, accountName: accountName(c, tpl.dstAccount || tpl.srcAccount), symbol: tpl.dstSymbol || tpl.srcSymbol, amount: tpl.srcQty }], FinMail.manualOrderToday);
        }
      });
      if (maxPlanned && maxPlanned !== tpl.lastRun) {
        var row = FinRepo.findById('recurring', tpl.id);
        if (row) FinRepo.updateRow('recurring', row._row, { lastRun: maxPlanned, updatedAt: ts(env.now) });
      }
    });
    return { created: created, skipped: skipped };
  }

  /** 資金備妥提醒（券商定期定額／手動下單）：往前看 LOOKAHEAD_DAYS 天內的到期日，今天剛好是提醒日就寄信 */
  function sendFundingReminders(c, env) {
    var items = [];
    var templates = FinRepo.goodRows('recurring').filter(function (t) { return t.active && (t.mode === '券商定期定額' || t.mode === '手動下單'); });
    templates.forEach(function (tpl) {
      var markets = marketsFor(c, tpl.dstAccount || tpl.srcAccount);
      var days = String(tpl.days || '').split(',').map(function (s) { return s.trim(); }).filter(Boolean).map(Number);
      var occ = FinRecurring.occurrences({ freq: tpl.freq, days: days, holiday: tpl.holiday, startDate: tpl.startDate, endDate: tpl.endDate },
        c.today, FinDates.addDays(c.today, LOOKAHEAD_DAYS), markets, holidaySetOf(c));
      occ.forEach(function (o) {
        var remindOn = FinRecurring.fundingReminderDate(o.due, tpl.remindDays, markets, holidaySetOf(c));
        if (remindOn === c.today) {
          items.push({ templateName: tpl.name, accountName: accountName(c, tpl.srcAccount), dueDate: o.due, amount: tpl.srcQty, symbol: tpl.srcSymbol });
        }
      });
    });
    FinMail.sendIfAny(items, FinMail.fundingReminder);
    return items.length;
  }

  /** 交割前備妥款項提醒：所有「有效」買入／賣出交易，交割日的前一個營業日剛好是今天 */
  function sendSettlementReminders(c, env) {
    var items = [];
    c.txRows.forEach(function (t) {
      if (t.status !== '有效' || (t.type !== '買入' && t.type !== '賣出') || !t.settleDate || t.settleDate <= c.today) return;
      var acctId = t.type === '買入' ? t.srcAccount : t.dstAccount;
      var markets = marketsFor(c, t.type === '買入' ? t.dstAccount : t.srcAccount);
      var remindOn = FinRecurring.fundingReminderDate(t.settleDate, 1, markets, holidaySetOf(c));
      if (remindOn === c.today) {
        var qty = t.type === '買入' ? t.srcQty : t.dstQty;
        var sym = t.type === '買入' ? t.srcSymbol : t.dstSymbol;
        items.push({ accountName: accountName(c, acctId), settleDate: t.settleDate, amount: qty, symbol: sym, side: t.type });
      }
    });
    FinMail.sendIfAny(items, FinMail.settlementReminder);
    return items.length;
  }

  /** 待確認放太久提醒 */
  function sendStalePendingReminders(c, env) {
    var tplById = {};
    FinRepo.goodRows('recurring').forEach(function (t) { tplById[t.id] = t; });
    var items = [];
    c.txRows.forEach(function (t) {
      if (t.status !== '待確認' || !t.recurringId) return;
      var createdDate = String(t.createdAt || '').slice(0, 10);
      if (!createdDate) return;
      var tplS = tplById[t.recurringId];
      // 按過「延後」的（日期比產生日晚）：從延後後的日期起算，不從產生日算
      void tplS;
      if (t.date > createdDate) createdDate = t.date;
      var age = daysBetween(createdDate, c.today);
      if (age >= STALE_PENDING_DAYS) {
        var tpl = tplById[t.recurringId];
        items.push({ templateName: tpl ? tpl.name : t.recurringId, plannedDate: t.plannedDate || t.date, days: age });
      }
    });
    FinMail.sendIfAny(items, FinMail.stalePending);
    return items.length;
  }

  function daysBetween(a, b) {
    var pa = FinDates.parse(a), pb = FinDates.parse(b);
    if (!pa || !pb) return 0;
    var ta = Date.UTC(pa.y, pa.m - 1, pa.d), tb = Date.UTC(pb.y, pb.m - 1, pb.d);
    return Math.round((tb - ta) / 86400000);
  }

  /** 信用卡繳款日將近提醒。同一「額度群組」的卡片視為一張合併帳單，同一組只寄一封（合併帳號名稱、金額用整組加總），不會重複寄好幾封 */
  function sendCardDueReminders(c, env) {
    var items = [];
    var seenGroups = {};
    c.cardRows.forEach(function (cs) {
      var acct = c.accounts[cs.accountId];
      if (!acct || acct.type !== '信用卡') return;
      var siblings = cs.limitGroup ? c.cardRows.filter(function (r) {
        var a = c.accounts[r.accountId];
        return r.limitGroup === cs.limitGroup && a && a.type === '信用卡';
      }) : [cs];
      var ids = siblings.length > 1 ? siblings.map(function (r) { return r.accountId; }) : null;
      if (ids) {
        if (seenGroups[cs.limitGroup]) return; // 這個群組已經算過一次，避免同一張合併帳單被重複寄好幾封信
        seenGroups[cs.limitGroup] = true;
      }
      var inst = c.instruments[acct.defaultSymbol];
      var s = FinCreditCard.summary(c.txRows, cs.accountId, acct.defaultSymbol, inst ? inst.decimals : 0, cs, c.today, ids, FinApi.installmentSchedules(c));
      if (!s.dueDate || s.statementAmountDue <= 0 || s.dueLikelyNextPeriod) return; // 待繳全是結帳日前、還沒入帳的消費：多半會列入下期，不寄提醒
      if (daysBetween(c.today, s.dueDate) === CARD_REMIND_DAYS) {
        var name = ids ? siblings.map(function (r) { return (c.accounts[r.accountId] || {}).name || r.accountId; }).join('、') : acct.name;
        items.push({ accountName: name, dueDate: s.dueDate, amount: s.statementAmountDue, symbol: acct.defaultSymbol });
      }
    });
    FinMail.sendIfAny(items, FinMail.cardDueReminder);
    return items.length;
  }

  /**
   * 餘額不足提醒：依未來扣款日曆，帳戶餘額「第一次變成負數」的日子剛好是 3 天後或明天時寄信（同一件事最多提醒兩次）。
   * 用 7 天的範圍算就夠（只關心最近的不足），金額未定的扣款不計入。
   */
  var SHORT_REMIND_DAYS = [3, 1];
  function sendShortfallReminders(c, env) {
    var cf = FinApi.cashflow(c, 7);
    var items = [];
    cf.accounts.forEach(function (a) {
      if (!(a.shortfall > 0) || !a.shortDate) return;
      if (SHORT_REMIND_DAYS.indexOf(daysBetween(c.today, a.shortDate)) < 0) return;
      var first = a.items.filter(function (r) { return r.date === a.shortDate; })[0];
      items.push({ accountName: a.name, shortDate: a.shortDate, shortfall: a.shortfall, symbol: a.symbol, firstItem: first ? first.name : '' });
    });
    FinMail.sendIfAny(items, FinMail.shortfallReminder);
    return items.length;
  }

  /** 每天排程的進入點：先產生到期交易，再寄各種提醒信。任何一種提醒信失敗都不影響其他步驟。 */
  function runDaily(now) {
    FinRepo.reset();
    var env = { now: now, device: 'scheduler' };
    var c = FinApi.loadContext(now);
    var gen = generateDue(c, env);
    var summary = { created: gen.created.length, skipped: gen.skipped.length };
    try { var dv = FinDividends.run(c, env); summary.dividends = dv.created.length; summary.dividendsRefreshed = (dv.refreshed || []).length; if (dv.errors.length) summary.dividendErrors = dv.errors; } catch (e) { summary.dividendsError = e.message; }
    try { var pdr = FinDividends.resolvePayDates(c, env); summary.payDatesUpdated = pdr.updated.length; if (pdr.errors.length) summary.payDateErrors = pdr.errors; } catch (e) { summary.payDatesError = e.message; }
    try { summary.fundingReminders = sendFundingReminders(c, env); } catch (e) { summary.fundingRemindersError = e.message; }
    try { summary.settlementReminders = sendSettlementReminders(c, env); } catch (e) { summary.settlementRemindersError = e.message; }
    try { summary.staleReminders = sendStalePendingReminders(c, env); } catch (e) { summary.staleRemindersError = e.message; }
    try { summary.cardReminders = sendCardDueReminders(c, env); } catch (e) { summary.cardRemindersError = e.message; }
    try { FinRepo.reset(); summary.shortfallReminders = sendShortfallReminders(FinApi.loadContext(now), env); } catch (e) { summary.shortfallRemindersError = e.message; }
    return summary;
  }

  return { runDaily: runDaily, generateDue: generateDue, dividendEstimate: dividendEstimate, sendFundingReminders: sendFundingReminders, sendSettlementReminders: sendSettlementReminders, sendStalePendingReminders: sendStalePendingReminders, sendCardDueReminders: sendCardDueReminders, sendShortfallReminders: sendShortfallReminders };
})();

// ==================== server/setup.js ====================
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
  // 上櫃／興櫃股票 GOOGLEFINANCE 常常抓不到（例如乙股、戊股、丙股），改用櫃買中心的收盤價當備援。免費、不用金鑰。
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

// ==================== server/maintenance.js ====================
/**
 * 資料保全與趨勢：
 *  1. 備份：把整份試算表複製一份到雲端硬碟「財務管理系統備份」資料夾，只保留最近 8 份（較舊的移到垃圾桶，30 天內還救得回來）。
 *     每週日清晨排程自動執行，也可以從網頁「設定」或試算表選單手動執行。需要 appsscript.json 的 drive 授權範圍。
 *  2. 淨資產快照：每天記一筆（資產、負債、淨值與各類別），寫在「快照」分頁，給首頁的淨資產走勢圖用。
 *     同一天重複執行只會更新當天那一列（早上排程記一次、傍晚收盤後價格更新再覆寫一次）。
 */
var FinMaint = (function () {
  var BACKUP_FOLDER = '財務管理系統備份';
  var BACKUP_PREFIX = '財務管理系統備份 ';
  var KEEP = 8;
  var PROP_LAST = 'BACKUP_LAST';
  var PROP_FOLDER = 'BACKUP_FOLDER_ID';

  function props() { return PropertiesService.getScriptProperties(); }

  function folder_() {
    var p = props(), id = p.getProperty(PROP_FOLDER);
    if (id) {
      try { var f = DriveApp.getFolderById(id); if (!f.isTrashed()) return f; } catch (e) { /* 資料夾被刪掉了：重新找或建立 */ }
    }
    var it = DriveApp.getFoldersByName(BACKUP_FOLDER);
    var folder = it.hasNext() ? it.next() : DriveApp.createFolder(BACKUP_FOLDER);
    p.setProperty(PROP_FOLDER, folder.getId());
    return folder;
  }

  /** 立即備份一份；回傳 {at, name, url, folderUrl, kept, trashed, reason} */
  function backup(nowMs, reason) {
    var id = props().getProperty('SHEET_ID');
    if (!id) throw FinFail('NOT_READY', '系統尚未初始化');
    var folder = folder_();
    var stamp = Utilities.formatDate(new Date(nowMs), 'Asia/Taipei', 'yyyy-MM-dd HHmm');
    var copy = DriveApp.getFileById(id).makeCopy(BACKUP_PREFIX + stamp, folder);
    // 只保留最近 KEEP 份（檔名的日期時間可以直接排序，新的在前）
    var files = [], it = folder.getFiles();
    while (it.hasNext()) {
      var f = it.next();
      if (String(f.getName()).indexOf(BACKUP_PREFIX) === 0 && !f.isTrashed()) files.push(f);
    }
    files.sort(function (a, b) { return a.getName() < b.getName() ? 1 : a.getName() > b.getName() ? -1 : 0; });
    var trashed = 0;
    files.slice(KEEP).forEach(function (f) { f.setTrashed(true); trashed++; });
    var info = { at: FinDates.timestamp(nowMs), name: copy.getName(), url: copy.getUrl(), folderUrl: folder.getUrl(),
      kept: Math.min(files.length, KEEP), trashed: trashed, reason: reason || '' };
    props().setProperty(PROP_LAST, JSON.stringify(info));
    return info;
  }

  function lastBackup() {
    try { return JSON.parse(props().getProperty(PROP_LAST) || 'null'); } catch (e) { return null; }
  }

  // ---------- 淨資產快照 ----------
  var SNAP_KEYS = ['cash', 'fxCash', 'stocks', 'crypto', 'receivable', 'cardDebt', 'loanDebt', 'payable', 'assets', 'liabilities', 'netWorth'];

  /** 依目前的餘額與價格算出一列快照（金額四捨五入到整數元） */
  function snapshotOf(c) {
    var nw = FinApi.computeAll(c).netWorth;
    var s = { cash: 0, fxCash: 0, stocks: 0, crypto: 0, receivable: 0, cardDebt: 0, loanDebt: 0, payable: 0 };
    nw.rows.forEach(function (r) {
      if (r.value === null || r.value === undefined) return;
      var acct = c.accounts[r.accountId], at = acct ? acct.type : '', v = r.value;
      if (at === '信用卡') { if (v < 0) s.cardDebt += -v; else s.cash += v; return; }
      if (at === '貸款') { if (v < 0) s.loanDebt += -v; else s.cash += v; return; }
      if (at === '應收' || at === '應付') { if (v < 0) s.payable += -v; else s.receivable += v; return; }
      var inst = c.instruments[r.symbol], it = inst ? inst.type : '';
      if (it === '法幣') { if (r.symbol === c.base) s.cash += v; else s.fxCash += v; }
      else if (it === '加密') s.crypto += v;
      else s.stocks += v;
    });
    s.assets = nw.assets; s.liabilities = nw.liabilities; s.netWorth = nw.total;
    var out = { date: c.today };
    SNAP_KEYS.forEach(function (k) { out[k] = Math.round(Number(s[k]) || 0); });
    return out;
  }

  /** 記下（或更新）今天的快照 */
  function snapshot(nowMs) {
    FinRepo.reset();
    var c = FinApi.loadContext(nowMs);
    var row = snapshotOf(c);
    var existing = FinRepo.goodRows('snapshots').filter(function (r) { return r.date === row.date; })[0];
    if (existing) FinRepo.updateRow('snapshots', existing._row, row);
    else FinRepo.append('snapshots', [row]);
    return row;
  }

  /** 走勢資料：已記錄的每日快照（不含今天）＋今天的即時數字 */
  function history(c) {
    var rows = FinRepo.goodRows('snapshots').filter(function (r) { return r.date && r.date < c.today; })
      .map(function (r) { var o = { date: r.date }; SNAP_KEYS.forEach(function (k) { o[k] = Number(r[k]) || 0; }); return o; });
    // 同一天如果有重複列（手動改試算表造成），以最後一列為準
    var byDate = {};
    rows.forEach(function (r) { byDate[r.date] = r; });
    var list = Object.keys(byDate).sort().map(function (d) { return byDate[d]; });
    list.push(Object.assign(snapshotOf(c), { live: true }));
    return list;
  }

  return { backup: backup, lastBackup: lastBackup, snapshot: snapshot, snapshotOf: snapshotOf, history: history, KEEP: KEEP, BACKUP_FOLDER: BACKUP_FOLDER };
})();

// ==================== server/main.js ====================
/**
 * Apps Script 進入點：網頁應用程式（doGet / doPost）、試算表選單、排程。
 * 選單函式必須是全域函式，所以放在這裡；實際邏輯在 FinSetup / FinAuth / FinApi。
 */
var MAX_BODY_BYTES = 200000;

function jsonOut_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}

function doGet() {
  // via: 'GET'：前端的 POST 如果被 Google 轉址成 GET 就會收到這個回應，前端看到它就知道操作沒有被執行、會自動重送
  return jsonOut_({ ok: true, via: 'GET', data: { name: 'finance-web', version: FinSchema.APP_VERSION, message: '後端運作中。請用網頁版登入使用。' } });
}

function doPost(e) {
  var body = null;
  try {
    var raw = e && e.postData ? e.postData.contents : '';
    if (raw && raw.length > MAX_BODY_BYTES) return jsonOut_({ ok: false, error: { code: 'BAD_REQUEST', message: '請求太大' } });
    body = JSON.parse(raw || '{}');
  } catch (err) {
    return jsonOut_({ ok: false, error: { code: 'BAD_REQUEST', message: '請求格式錯誤' } });
  }
  return jsonOut_(FinApi.handle(body));
}

function dailyJob() {
  FinJobs.refreshPrices();
  try { FinRecurringJob.runDaily(FinClock.now()); } catch (e) { try { Logger.log('定期排程失敗：' + (e && e.stack ? e.stack : e)); } catch (x) { /* ignore */ } }
  try { FinMaint.snapshot(FinClock.now()); } catch (e) { try { Logger.log('淨資產快照失敗：' + (e && e.stack ? e.stack : e)); } catch (x) { /* ignore */ } }
}

/** 下午收盤後的價格更新（只更新價格，不跑定期交易、不寄信）；再把今天的淨資產快照更新成收盤後的數字 */
function afternoonPriceJob() {
  FinJobs.refreshPrices();
  try { FinMaint.snapshot(FinClock.now()); } catch (e) { try { Logger.log('淨資產快照失敗：' + (e && e.stack ? e.stack : e)); } catch (x) { /* ignore */ } }
}

/** 每小時：到了各支手機設定的時間，有待辦就推播通知（詳見 FinPush） */
function pushJob() {
  try { FinPush.runHourly(FinClock.now()); } catch (e) { try { Logger.log('推播排程失敗：' + (e && e.stack ? e.stack : e)); } catch (x) { /* ignore */ } }
}

/** 每週日清晨：備份整份試算表到雲端硬碟 */
function weeklyBackupJob() {
  try { FinMaint.backup(FinClock.now(), '每週自動'); } catch (e) { try { Logger.log('備份失敗：' + (e && e.stack ? e.stack : e)); } catch (x) { /* ignore */ } }
}

/** 試算表選單／Apps Script 編輯器：立即備份（第一次執行會跳出雲端硬碟授權畫面） */
function menuBackupNow() {
  var info = FinMaint.backup(FinClock.now(), '手動（試算表選單）');
  try { alert_('備份完成', '已備份為「' + info.name + '」，放在雲端硬碟的「' + FinMaint.BACKUP_FOLDER + '」資料夾（保留最近 ' + FinMaint.KEEP + ' 份）。'); } catch (e) { Logger.log('備份完成：' + info.name); }
}

// ---------- 試算表選單 ----------
function onOpen() {
  SpreadsheetApp.getUi().createMenu('財務系統')
    .addItem('第一次設定（建議從這裡開始）', 'menuFirstTimeSetup')
    .addSeparator()
    .addItem('初始化／修復資料表', 'menuInitialize')
    .addItem('設定或變更 PIN', 'menuSetPin')
    .addItem('新增裝置授權碼', 'menuAddDevice')
    .addItem('查看或撤銷裝置', 'menuManageDevices')
    .addItem('登出所有裝置', 'menuSignOutAll')
    .addItem('安裝排程（匯率、定期交易、提醒信、每週備份）', 'menuInstallTriggers')
    .addItem('立即備份到雲端硬碟', 'menuBackupNow')
    .addItem('工作台連結：產生金鑰／停用', 'menuWorkbenchLink')
    .addItem('檢查目前狀態', 'menuStatus')
    .addToUi();
}

/**
 * 工作台連結：產生給「個人工作台」用的唯讀金鑰（只顯示一次），或停用。
 * 拿到金鑰後，到工作台試算表選單「財務系統連結：設定／測試」貼上這邊的後端網址和金鑰。
 */
function menuWorkbenchLink() {
  var u = ui_();
  var st = FinWbLink.status();
  if (st.enabled) {
    var act = u.alert('工作台連結', '目前已啟用（金鑰產生於 ' + st.createdAt + '）。\n\n按「是」重新產生金鑰（舊的立刻失效，要到工作台換新的）；按「否」停用連結；按「取消」離開。', u.ButtonSet.YES_NO_CANCEL);
    if (act === u.Button.NO) { FinWbLink.disable(); alert_('已停用', '工作台已經讀不到財務待辦了。要再連結就重新產生金鑰。'); return; }
    if (act !== u.Button.YES) return;
  } else if (u.alert('工作台連結', '產生一組金鑰給「個人工作台」，讓工作台總覽和早上推播顯示財務的待辦摘要，訂閱頁讀財務的訂閱清單（只能讀，不能改任何資料）。要產生嗎？', u.ButtonSet.OK_CANCEL) !== u.Button.OK) return;
  var key = FinWbLink.generate(FinClock.now());
  alert_('工作台連結金鑰（只會顯示這一次）', '金鑰：\n' + key + '\n\n請到工作台試算表選單「財務系統連結：設定／測試」，貼上這邊的後端網址（財務網站登入畫面「連線設定」裡的 /exec 網址）和這組金鑰。關掉這個視窗後就看不到了；忘記的話重新產生一組即可。');
}

function ui_() { return SpreadsheetApp.getUi(); }
function alert_(title, msg) { var u = ui_(); u.alert(title, msg, u.ButtonSet.OK); }

/** 顯示輸入框；按取消回傳 null */
function ask_(title, msg) {
  var u = ui_();
  var res = u.prompt(title, msg, u.ButtonSet.OK_CANCEL);
  if (res.getSelectedButton() !== u.Button.OK) return null;
  return String(res.getResponseText());
}

function menuInitialize() {
  var r = FinSetup.initialize();
  var lines = [];
  if (r.created.length) lines.push('新建分頁：' + r.created.join('、'));
  if (r.repaired.length) lines.push('修復：' + r.repaired.join('；'));
  if (r.seeded.length) lines.push('寫入預設資料：' + r.seeded.join('；'));
  if (!lines.length) lines.push('所有資料表都已就緒，沒有需要修改的地方。');
  alert_('初始化完成', lines.join('\n'));
}

function askNewPin_() {
  for (var tries = 0; tries < 3; tries++) {
    var pin = ask_('設定 PIN', '請輸入新的 PIN（至少 ' + FinAuth.MIN_PIN_LENGTH + ' 碼，建議用數字；輸入時畫面看得到，請留意旁邊有沒有人）：');
    if (pin === null) return false;
    var bad = FinAuth.pinPolicyError(pin);
    if (bad) { alert_('PIN 不符合規則', bad); continue; }
    var again = ask_('確認 PIN', '請再輸入一次：');
    if (again === null) return false;
    if (again !== pin) { alert_('兩次輸入不一致', '請重新設定。'); continue; }
    FinAuth.setPin(pin);
    return true;
  }
  return false;
}

function menuSetPin() {
  if (!PropertiesService.getScriptProperties().getProperty('SHEET_ID')) { alert_('尚未初始化', '請先執行「第一次設定」。'); return; }
  if (askNewPin_()) alert_('完成', 'PIN 已設定。');
}

function addDeviceFlow_() {
  var name = ask_('新增裝置授權碼', '幫這台裝置取個名字（例如：我的手機、家裡電腦）：');
  if (name === null) return null;
  var d = FinAuth.addDevice(name);
  alert_('裝置授權碼（只會顯示這一次）',
    '裝置：' + d.name + '\n\n授權碼：\n' + d.token + '\n\n請立刻抄下或貼到那台裝置的登入畫面。關掉這個視窗後就看不到了；' +
    '如果忘記，可以在選單「查看或撤銷裝置」撤銷後重新新增。');
  return d;
}
function menuAddDevice() {
  if (!PropertiesService.getScriptProperties().getProperty('SHEET_ID')) { alert_('尚未初始化', '請先執行「第一次設定」。'); return; }
  addDeviceFlow_();
}

function menuManageDevices() {
  var list = FinAuth.listDevices();
  if (!list.length) { alert_('裝置', '目前沒有任何裝置授權碼。'); return; }
  var text = list.map(function (d) { return d.id + '：' + d.name + '（' + d.createdAt + '）'; }).join('\n');
  var id = ask_('查看或撤銷裝置', text + '\n\n要撤銷哪一台？請輸入代號（例如 D1）；不撤銷請按取消：');
  if (id === null || !String(id).trim()) return;
  if (FinAuth.revokeDevice(String(id).trim().toUpperCase())) alert_('已撤銷', '該裝置的授權碼與登入狀態已失效。');
  else alert_('找不到', '沒有代號為「' + id + '」的裝置。');
}

function menuSignOutAll() {
  FinAuth.signOutAll();
  alert_('已登出所有裝置', '所有裝置都需要重新輸入 PIN。');
}

function menuInstallTriggers() {
  FinSetup.installDailyTrigger();
  alert_('已安裝', '每天早上 7 點會自動更新匯率、執行到期的定期交易（自動入帳／產生待確認）、並視情況寄出提醒信；傍晚 6 點會再更新一次股價（上櫃股票用當天收盤價）；每天記一筆淨資產；每週日清晨 4 點備份整份試算表到雲端硬碟。' +
    '第一次安裝、或第一次寄信時 Google 可能會要求你另外授權（寄信需要的 script.send_mail 權限），請按允許。');
}

function menuStatus() {
  var s = FinSetup.status();
  var lines = [
    '已初始化：' + (s.initialized ? '是' : '否'),
    'PIN：' + (s.pin ? '已設定' : '尚未設定'),
    '裝置：' + (s.devices.length ? s.devices.map(function (d) { return d.name; }).join('、') : '無'),
    '每日排程：' + (s.triggers ? '已安裝' : '尚未安裝') + '；傍晚價格更新：' + (s.afternoonTriggers ? '已安裝' : '尚未安裝（請按「安裝排程」）') + '；每週備份：' + (s.backupTriggers ? '已安裝' : '尚未安裝（請按「安裝排程」）'),
  ];
  lines.push(s.problems.length ? '資料問題（' + s.problems.length + '）：\n' + s.problems.slice(0, 15).join('\n') : '資料檢查：沒有發現問題');
  alert_('目前狀態', lines.join('\n'));
}

function menuFirstTimeSetup() {
  var u = ui_();
  var go = u.alert('第一次設定', '接下來會依序：\n1. 建立所有資料表並放入預設分類與匯率\n2. 設定 PIN\n3. 產生第一組裝置授權碼\n4. 安裝每日更新匯率的排程\n\n要開始嗎？', u.ButtonSet.OK_CANCEL);
  if (go !== u.Button.OK) return;
  var report = FinSetup.initialize();
  if (!FinAuth.hasPin() && !askNewPin_()) { alert_('尚未完成', '資料表已建立，但 PIN 還沒設定。之後可從選單「設定或變更 PIN」繼續。'); return; }
  var device = FinAuth.listDevices().length ? null : addDeviceFlow_();
  try { FinSetup.installDailyTrigger(); } catch (e) { alert_('排程未安裝', '需要授權才能安裝排程，之後可從選單「安裝每日排程」再試一次。'); }
  alert_('設定完成',
    '資料表已就緒' + (report.created.length ? '（新建 ' + report.created.length + ' 個分頁）' : '') + '。\n\n' +
    '最後一步：在 Apps Script 編輯器按「部署」→「新增部署作業」→ 類型選「網頁應用程式」→ 執行身分「我」、存取權「所有人」，' +
    '把產生的網址貼到網站的登入畫面。' + (device ? '\n\n授權碼你已經看過了；如果沒抄到，請用選單重新新增。' : ''));
}
