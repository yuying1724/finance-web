/**
 * 員工持股信託的計算（純函式，不碰畫面和網路，方便測試）。
 *
 * 信託帳戶（名稱含「持股信託」）每個月的流程：公司提撥（收入）＋自提（薪資扣款轉入）進帳戶，
 * 扣掉「作業處理費與保管費」後買進公司股票（買入，來源與目的是同一個帳戶），買不滿一股的錢留在帳戶當「剩餘現金」，下個月一起買。
 * 網銀（薪資/信託 → 持股信託）的「累計自提金提存金額」是扣掉作業處理費與保管費後的金額，公提則不扣。
 */

const OPENING = /^開帳/;

export function isTrustAccount(a) { return !!a && a.active !== false && /持股信託/.test(a.name || ''); }

const num = (v) => { const n = Number(String(v === undefined || v === null ? '' : v).replace(/,/g, '')); return Number.isFinite(n) ? n : 0; };

/** 開帳調整的備註寫「公提 50,000＋自提 48,800」；讀不到就回 null，總額照算、公自提拆不開 */
export function parseOpening(txs) {
  for (const t of txs) {
    if (t.status !== '有效' || t.type !== '調整' || !OPENING.test(t.note || '')) continue;
    const m = /公提\s*([\d,]+)\s*[＋+]\s*自提\s*([\d,]+)/.exec(t.note);
    if (m) return { pub: num(m[1]), self: num(m[2]), id: t.id };
  }
  return null;
}

/**
 * txs：這個帳戶的交易（含各種類型，函式內只取有效的）
 * opts：{ accountId, symbol（預設從買入交易判斷）, interestCategoryIds（利息收入的分類 id）, qty（目前股數）, cash（目前剩餘現金）, year（今年） }
 */
export function summarize(txs, opts) {
  const acct = opts.accountId;
  const interestCats = new Set(opts.interestCategoryIds || []);
  const valid = (txs || []).filter((t) => t.status === '有效');
  const opening = parseOpening(valid);
  let pubIn = opening ? opening.pub : 0, selfIn = opening ? opening.self : 0, unsplit = 0;
  let interestTotal = 0, dividendTotal = 0, ytdInterest = 0, ytdDividend = 0;
  const buys = [];
  let symbol = opts.symbol || '';
  for (const t of valid) {
    const isOpeningTx = OPENING.test(t.note || '');
    if (t.type === '調整' && t.dstAccount === acct) { if (!opening || t.id !== opening.id) unsplit += num(t.dstQty); continue; }
    if (t.type === '轉帳' && t.dstAccount === acct && t.srcAccount !== acct) { selfIn += num(t.dstQty); continue; }
    if (t.type === '收入' && t.dstAccount === acct) {
      if (interestCats.has(t.categoryId)) { interestTotal += num(t.dstQty); if (opts.year && t.date.startsWith(opts.year)) ytdInterest += num(t.dstQty); } else pubIn += num(t.dstQty);
      continue;
    }
    if (t.type === '股息' && t.dstAccount === acct) { dividendTotal += num(t.dstQty); if (opts.year && t.date.startsWith(opts.year)) ytdDividend += num(t.dstQty); continue; }
    if (t.type === '買入' && t.srcAccount === acct && t.dstAccount === acct) {
      if (!symbol) symbol = t.dstSymbol;
      buys.push({ id: t.id, date: t.date, ym: t.date.slice(0, 7), qty: num(t.dstQty), amount: num(t.amount), fee: num(t.fee), cash: num(t.srcQty), opening: isOpeningTx, note: t.note || '' });
    }
  }
  const fees = buys.filter((b) => !b.opening).reduce((s, b) => s + b.fee, 0);
  const openingFees = buys.filter((b) => b.opening).reduce((s, b) => s + b.fee, 0);
  const cumSelf = selfIn - fees;
  const months = buys.filter((b) => !b.opening).sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0))
    .map((b) => ({ ...b, avg: b.qty > 0 ? b.amount / b.qty : null }));
  return {
    accountId: acct, symbol,
    pub: pubIn, self: cumSelf, selfIn, fees, openingFees, unsplit,
    total: pubIn + cumSelf + unsplit,
    splitKnown: !!opening,
    qty: opts.qty === undefined ? null : opts.qty,
    cash: opts.cash === undefined ? null : opts.cash,
    dividendTotal, interestTotal, ytdDividend, ytdInterest,
    months,
  };
}

/**
 * 網銀對帳：expected 是自己輸入的網銀數字（沒填的欄位 null），mine 是 summarize 的結果。
 * 回傳每個欄位 { key, label, bank, mine, diff, ok }
 */
export function reconcile(mine, bank) {
  const rows = [
    ['pub', '累計公提提存金額', mine.pub],
    ['self', '累計自提提存金額（扣手續費後）', mine.self],
    ['qty', '合計累計單位數（股）', mine.qty],
    ['cash', '剩餘現金合計', mine.cash],
  ];
  return rows.map(([key, label, m]) => {
    const raw = bank ? bank[key] : null;
    const has = raw !== null && raw !== undefined && raw !== '' && Number.isFinite(Number(raw));
    const b = has ? Number(raw) : null;
    const diff = has && m !== null ? Math.round((m - b) * 100) / 100 : null;
    return { key, label, bank: b, mine: m, diff, ok: diff === null ? null : Math.abs(diff) < 0.005 };
  });
}

/**
 * 每月確認：可用現金（帳戶目前的台幣）扣掉手續費、剩餘現金，剩下的就是成交金額。
 * 回傳 { amount, cashQty, avg, error }；數字不合理時 error 是要給使用者看的說明
 */
export function monthlyBuy({ available, qty, fee, leftover }) {
  const av = num(available), q = num(qty), f = num(fee), l = num(leftover);
  const out = { amount: null, cashQty: null, avg: null, error: '' };
  if (!(q > 0)) { out.error = '請輸入分配單位數'; return out; }
  const bad = (v) => !Number.isFinite(Number(String(v === undefined || v === null ? '' : v).replace(/,/g, ''))); // num() 會把不是數字的當 0，這裡要擋
  if (bad(fee) || bad(leftover)) { out.error = (bad(fee) ? '手續費' : '剩餘現金') + '不是有效的數字'; return out; }
  if (f < 0 || l < 0) { out.error = '手續費和剩餘現金不能是負的'; return out; }
  out.cashQty = Math.round((av - l) * 100) / 100;
  out.amount = Math.round((av - l - f) * 100) / 100;
  if (!(out.amount > 0)) { out.error = `可用現金 ${av} 扣掉剩餘現金 ${l} 和手續費 ${f} 之後沒有剩下可買股票的錢，請再核對網銀數字`; return out; }
  out.avg = out.amount / q;
  return out;
}
