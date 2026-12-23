/**
 * 收支統計（設計文件 7.2）：每筆交易怎麼算由 FinFlow.classify 決定，加總只有 tally 這一段；
 * 月份統計（換算成基準幣別）與篩選合計（各幣別分開）都從 tally 的結果來，不要另外再加一次。
 * 外幣以「目前價格」換算；歷史匯率會在報表批次加入。
 */
var FinReport = (function () {
  //#ifnode
  var FinMoney = require('./money.js');
  var FinValuation = require('./valuation.js');
  var FinFlow = require('./flow.js');
  //#endif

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
//#ifnode
module.exports = FinReport;
//#endif
