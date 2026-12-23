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
//#ifnode
module.exports = FinFlow;
//#endif
