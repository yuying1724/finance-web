import { prefs, instrumentBySymbol, categoryById } from './store.js';

const SYMBOLS = { TWD: 'NT$', USD: 'US$', JPY: '¥', EUR: '€', CNY: 'CN¥', HKD: 'HK$', KRW: '₩', GBP: '£', AUD: 'A$' };
export const MASK = '****';

export function decimalsOf(symbol) {
  const i = instrumentBySymbol(symbol);
  return i ? i.decimals : 0;
}

/** 是否為股票／ETF 等「數量是股數」的標的（不是法幣） */
export function isShareSymbol(symbol) {
  const i = instrumentBySymbol(symbol);
  return !!i && i.type !== '法幣';
}
/** 是否為加密貨幣（數量單位用代號，例如 0.02309561 BTC，而不是「股」） */
function isCrypto(symbol) { const i = instrumentBySymbol(symbol); return !!i && i.type === '加密'; }
/**
 * 持有數量顯示：股票 300 股、2.12345 股（整數不顯示小數，零股最多 5 位小數）；
 * 加密貨幣用代號當單位、依標的小數位數顯示（0.02309561 BTC）。opts.symbol 標的代號；opts.mask 為 true 時受隱私遮蔽影響
 */
export function shares(n, opts = {}) {
  if (opts.mask && prefs.mask) return MASK;
  if (n === null || n === undefined || n === '') return '—';
  if (opts.symbol && isCrypto(opts.symbol)) {
    return Number(n).toLocaleString('en-US', { maximumFractionDigits: Math.max(decimalsOf(opts.symbol), 0) || 8 }) + ' ' + opts.symbol;
  }
  return Number(n).toLocaleString('en-US', { maximumFractionDigits: 5 }) + ' 股';
}
/** 帳戶餘額的一筆：法幣顯示金額（NT$1,234），股票顯示「代號 股數」（0050 300 股），加密貨幣顯示「0.02309561 BTC」 */
export function holdingText(qty, symbol) {
  if (!isShareSymbol(symbol)) return money(qty, symbol);
  return isCrypto(symbol) ? shares(qty, { mask: true, symbol }) : `${symbol} ${shares(qty, { mask: true })}`;
}

/**
 * 金額顯示：NT$1,234／NT$537.75／US$100.25／0.3 BTC。opts.sign 顯示正負號；opts.plain 不加幣別符號；opts.noMask 不受隱私遮蔽影響。
 * 台幣可以記到角分（電子支付餘額），但整數金額不顯示 .00；opts.whole 用在估值、市值、總額等換算出來的數字，一律顯示到整數元。
 */
export function money(amount, symbol, opts = {}) {
  if (prefs.mask && !opts.noMask) return MASK;
  if (amount === null || amount === undefined || amount === '') return '—';
  const dec = decimalsOf(symbol);
  const bill = FinMoney.billingDecimals(symbol, dec);
  const showDec = opts.whole && bill < dec ? bill : dec;
  const body = FinMoney.format(amount, showDec, { sign: opts.sign, trim: showDec > 2, trimWhole: bill < showDec });
  if (opts.plain) return body;
  const sym = SYMBOLS[symbol];
  if (sym) return body.startsWith('-') || body.startsWith('+') ? body[0] + sym + body.slice(1) : sym + body;
  return body + ' ' + symbol;
}

const WEEK = ['日', '一', '二', '三', '四', '五', '六'];
export function dateLabel(d, today) {
  const p = FinDates.parse(d);
  if (!p) return d || '';
  const base = `${p.m}/${p.d}（${WEEK[FinDates.weekday(d)]}）`;
  if (today && d === today) return '今天 ' + base;
  if (today && d === FinDates.addDays(today, -1)) return '昨天 ' + base;
  return today && d.slice(0, 4) !== today.slice(0, 4) ? `${p.y}/${base}` : base; // 不是今年的要寫年份，看整年、全部期間才分得出來
}
export function monthLabel(ym) { return `${ym.slice(0, 4)} 年 ${Number(ym.slice(5, 7))} 月`; }

/** 分類的顯示資訊：圖示取自本身或上層；名稱顯示「上層 › 子分類」 */
export function categoryInfo(id) {
  const c = categoryById(id);
  if (!c) return { icon: 'dots', name: '未分類', short: '未分類', color: '' };
  const parent = c.parentId ? categoryById(c.parentId) : null;
  return { icon: c.icon || (parent && parent.icon) || 'dots', name: parent ? `${parent.name} › ${c.name}` : c.name, short: c.name, color: c.color || (parent && parent.color) || '' };
}

/** 圖表用的分類：回饋沒有真的分類，用虛擬分類「回饋」表示（見 core/flow.js） */
const REBATE_CATEGORY = { id: FinFlow.REBATE_ID, name: '回饋', type: '支出', parentId: '', icon: 'undo', color: '#8fac97' };
export function reportCategory(id) { return id === REBATE_CATEGORY.id ? REBATE_CATEGORY : categoryById(id) || null; }

/** 分類圖示的顏色樣式（跟「分類」頁一致）：淡底＋分類色；沒有顏色就用預設 */
export function catIconStyle(color) {
  const c = /^#[0-9a-fA-F]{6}$/.test(color || '') ? color : '#b3a58c';
  return { background: 'color-mix(in srgb, ' + c + ' 22%, var(--card))', color: c };
}

/** 分類排序：依原本排序，但名稱以「其他」開頭的一律排最後（通常是不知道選什麼才選它） */
export function sortCategories(list) {
  const isOther = (c) => /^其他/.test(String(c.name || ''));
  return list.map((c, i) => ({ c, i })).sort((a, b) => (isOther(a.c) - isOther(b.c)) || (a.i - b.i)).map((x) => x.c);
}

export function amountClass(kind) { return kind === 'pos' ? 'amt amt-pos' : kind === 'neg' ? 'amt amt-neg' : kind === 'mute' ? 'amt amt-mute' : 'amt'; }

export const ACCOUNT_ICON = { 銀行: 'bank', 數位錢包: 'wallet', 現金: 'cash', 證券: 'graphUp', 加密交易所: 'btc', 信用卡: 'card', 貸款: 'percent', 應收: 'arrowDownCircle', 應付: 'arrowUpCircle', 點數: 'ticket' };
