/**
 * 報酬率文字（純函式，方便測試）：損益 ÷ 成本，兩位小數、正的帶「+」（跟券商 app 庫存畫面的「損益 %」同一種算法）。
 * 成本不是正數（沒有成本可比）或數字不合理時回空字串，畫面就不顯示。
 */
export function retPct(pl, cost) {
  const p = Number(pl), c = Number(cost);
  if (!Number.isFinite(p) || !Number.isFinite(c) || !(c > 0)) return '';
  const v = Math.round(p / c * 10000) / 100;
  return `${v > 0 ? '+' : ''}${v.toFixed(2)}%`;
}
