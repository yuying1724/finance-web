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
