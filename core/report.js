/**
 * 收支報表規則（設計文件 7.2）：
 *  - 收入 = 「收入」交易；支出 = 「支出」交易；退款抵銷同分類的支出
 *  - 轉帳、換匯、買入、賣出、股數調整、調整 都不算收入或支出
 * 第 1 批以「目前價格」換算外幣；歷史匯率會在報表批次加入。
 */
var FinReport = (function () {
  //#ifnode
  var FinMoney = require('./money.js');
  var FinValuation = require('./valuation.js');
  //#endif

  /** 交易金額（收入用目的端、支出用來源端）換算成基準幣別；查不到價格回傳 null */
  function baseAmount(sym, qty, ctx) {
    var up = FinValuation.unitPrice(sym, ctx.instruments, ctx.prices, ctx.base || 'TWD', 0);
    return up === null ? null : qty * up;
  }

  function monthSummary(txs, ctx, ym) {
    var base = ctx.base || 'TWD';
    var dec = ctx.instruments[base] ? ctx.instruments[base].decimals : 0;
    var income = 0, expense = 0, refund = 0, byCat = {}, missing = [];
    function miss(sym) { if (missing.indexOf(sym) < 0) missing.push(sym); }
    for (var i = 0; i < txs.length; i++) {
      var t = txs[i];
      if (t.status !== '有效' || t.date.slice(0, 7) !== ym) continue;
      if (t.type === '收入') {
        var a = baseAmount(t.dstSymbol, t.dstQty, ctx);
        if (a === null) { miss(t.dstSymbol); continue; }
        income += a; byCat[t.categoryId] = (byCat[t.categoryId] || 0) + a;
      } else if (t.type === '支出') {
        var b = baseAmount(t.srcSymbol, t.srcQty, ctx);
        if (b === null) { miss(t.srcSymbol); continue; }
        expense += b; byCat[t.categoryId] = (byCat[t.categoryId] || 0) + b;
      } else if (t.type === '退款') {
        var c = baseAmount(t.dstSymbol, t.dstQty, ctx);
        if (c === null) { miss(t.dstSymbol); continue; }
        refund += c; byCat[t.categoryId] = (byCat[t.categoryId] || 0) - c;
      }
    }
    var netExpense = expense - refund;
    var cats = Object.keys(byCat).map(function (id) {
      var cat = ctx.categories[id];
      return { categoryId: id, type: cat ? cat.type : '', amount: FinMoney.round(byCat[id], dec) };
    });
    return {
      ym: ym, base: base,
      income: FinMoney.round(income, dec), expense: FinMoney.round(netExpense, dec),
      net: FinMoney.round(income - netExpense, dec), byCategory: cats, missing: missing,
    };
  }

  /** 這筆「收入」是不是回饋：入帳到信用卡（跟信用卡對帳同一個規則），或分類／上層分類的名稱有「回饋」 */
  function isRebate(t, lookups) {
    if (t.type !== '收入') return false;
    var acct = (lookups.accounts || {})[t.dstAccount];
    if (acct && acct.type === '信用卡') return true;
    var cats = lookups.categories || {}, cat = cats[t.categoryId], parent = cat && cat.parentId ? cats[cat.parentId] : null;
    return [cat, parent].some(function (x) { return !!x && String(x.name || '').indexOf('回饋') >= 0; });
  }

  /**
   * 交易清單篩選結果的合計（txs＝已經篩選好的全部交易，不是只有畫面上那一頁）。各幣別分開、不換算：
   *  - 支出 = 「支出」－退款－回饋；收入不含回饋；轉帳另外列，不算收支
   *  - 換匯、買賣、股息、股數調整、調整不算收支，只回傳筆數 other；待確認、作廢、已略過的不計入金額，只回傳筆數 excluded
   */
  function listTotals(txs, lookups) {
    var instruments = lookups.instruments || {}, base = lookups.base || 'TWD';
    var bySym = {}, out = { count: txs.length, incomeCount: 0, expenseCount: 0, offsetCount: 0, transferCount: 0, other: 0, excluded: 0 };
    function add(sym, key, qty) {
      var dec = instruments[sym] ? instruments[sym].decimals : 8, units;
      try { units = FinMoney.toUnits(qty, dec); } catch (e) { return false; } // 試算表手動改壞的金額：不計入
      var r = bySym[sym] || (bySym[sym] = { dec: dec, income: 0, spent: 0, offset: 0, transfer: 0 });
      r[key] += units;
      return true;
    }
    txs.forEach(function (t) {
      if (t.status !== '有效') { out.excluded++; return; }
      var ok;
      if (t.type === '支出') { ok = add(t.srcSymbol, 'spent', t.srcQty); if (ok) out.expenseCount++; }
      else if (t.type === '退款' || isRebate(t, lookups)) { ok = add(t.dstSymbol, 'offset', t.dstQty); if (ok) out.offsetCount++; }
      else if (t.type === '收入') { ok = add(t.dstSymbol, 'income', t.dstQty); if (ok) out.incomeCount++; }
      else if (t.type === '轉帳') { ok = add(t.srcSymbol, 'transfer', t.srcQty); if (ok) out.transferCount++; }
      else { out.other++; return; }
      if (!ok) out.excluded++;
    });
    out.currencies = Object.keys(bySym).sort(function (a, b) { return a === base ? -1 : b === base ? 1 : a < b ? -1 : a > b ? 1 : 0; }).map(function (sym) {
      var r = bySym[sym], n = function (u) { return FinMoney.fromUnits(u, r.dec); };
      return { symbol: sym, income: n(r.income), expense: n(r.spent - r.offset), offset: n(r.offset), net: n(r.income - r.spent + r.offset), transfer: n(r.transfer) };
    });
    return out;
  }

  return { monthSummary: monthSummary, listTotals: listTotals };
})();
//#ifnode
module.exports = FinReport;
//#endif
