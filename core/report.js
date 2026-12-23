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
    var n = { income: 0, spent: 0, refund: 0, rebate: 0, transfer: 0, other: 0, excluded: 0 };
    txs.forEach(function (t) {
      if (t.status !== '有效') { n.excluded++; return; }
      var x = FinFlow.classify(t, lookups);
      if (!x) { n.other++; return; }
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
    return { bySym: bySym, byCat: byCat, counts: n };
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

  /** 交易清單篩選結果的合計（txs＝已經篩選好的全部交易，不是只有畫面上那一頁）。各幣別分開、不換算；轉帳另外列 */
  function listTotals(txs, lookups) {
    var base = lookups.base || 'TWD', sum = tally(txs, lookups), n = sum.counts;
    return {
      count: txs.length, incomeCount: n.income, expenseCount: n.spent, offsetCount: n.refund + n.rebate, transferCount: n.transfer, other: n.other, excluded: n.excluded,
      currencies: Object.keys(sum.bySym).sort(function (a, b) { return a === base ? -1 : b === base ? 1 : a < b ? -1 : a > b ? 1 : 0; }).map(function (sym) {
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
