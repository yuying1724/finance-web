import { h, mount } from '../dom.js';
import { icon } from '../icons.js';
import { state, instrumentBySymbol, accountById, balanceOf } from '../store.js';
import { isTrustAccount, monthlyBuy } from '../trustcalc.js';
import * as api from '../api.js';
import { money, dateLabel, categoryInfo, sortCategories } from '../fmt.js';
import { openCategoryForm } from './categories.js';
import { openSheet, toast, errorText, withBusy, confirmDialog } from '../ui.js';
import { write, mergeRow, refreshInBackground, patchRow } from '../data.js';

const FREQS = ['每週', '每月', '每N個月', '每季', '每年', '每N天'];
const ANCHORS = { 固定: '固定：從起始日起算', 實際日期: '從實際付款日起算（晚付也沒關係）' };
const isInterval = (fr) => fr === '每N天' || fr === '每N個月';
const HOLIDAYS = ['順延', '提前', '不調整'];
const MODES = ['自動入帳', '提醒確認', '券商定期定額', '手動下單'];
const TYPES = ['收入', '支出', '轉帳', '換匯', '買入', '賣出', '股息', '貸款還款'];
const MODE_HINT = {
  自動入帳: '金額固定，到期直接入帳，不用你確認（例如房租、固定轉帳）。',
  提醒確認: '金額每次可能不同，到期產生「待確認」，你確認或修改金額後才入帳（例如電話費、水電費）。',
  券商定期定額: '券商在約定日直接扣款並成交，到期產生「待確認」，等券商成交後你回來填實際結果。交割日＝成交日（當天扣款）。',
  手動下單: '到期當天提醒你自己去下單，回來填實際成交結果；交割日依實際成交日＋證券帳戶設定自動算出，可手動改。',
};

function fieldHelpers() {
  const msgs = {};
  const banner = h('div', { class: 'notice bad', role: 'alert', style: { display: 'none', marginBottom: '10px' } });
  const fld = (key, label, control, hint) => {
    const msg = h('div', { class: 'msg', style: { display: 'none' } });
    msgs[key] = { msg, wrap: null };
    const wrap = h('label', { class: 'field' }, h('span', { class: 'lbl' }, label), control, hint ? h('div', { class: 'muted small', style: { marginTop: '3px' } }, hint) : null, msg);
    msgs[key].wrap = wrap;
    return wrap;
  };
  const showErr = (key, text) => {
    const m = msgs[key];
    if (!m) { banner.style.display = ''; mount(banner, text); return; }
    m.wrap.classList.add('err'); m.msg.style.display = ''; m.msg.textContent = text;
  };
  const clearErr = () => { banner.style.display = 'none'; Object.values(msgs).forEach((m) => { m.wrap.classList.remove('err'); m.msg.style.display = 'none'; }); };
  return { banner, fld, showErr, clearErr };
}

/** 選填金額（手續費、稅款…）：空白＝0；負數和不是數字的回傳 error，訊息跟編輯表單一樣 */
function optMoney(raw, label) {
  const n = Number(String(raw).replace(/[,\s]/g, ''));
  return !Number.isFinite(n) ? { error: `${label}不是有效的數字` } : n < 0 ? { error: `${label}不能是負數` } : { n };
}

const ZERO_HINT = '；這一期真的是 0 元的話，請按「略過」';
/** 必填、要大於 0 的股數和金額：訊息跟編輯表單一樣；zeroHint：填 0 時多說一句 */
function positiveNum(raw, label, zeroHint = '') {
  if (String(raw).trim() === '') return { error: `請輸入${label}` };
  const n = Number(String(raw).replace(/[,\s]/g, ''));
  return !Number.isFinite(n) ? { error: `${label}不是有效的數字` } : n <= 0 ? { error: `${label}必須大於 0${n === 0 ? zeroHint : ''}` } : { n };
}

// ==================== 首頁「N 筆待確認」====================
export function pendingCount() {
  const d = state.data;
  return d && d.pendingConfirmations ? d.pendingConfirmations.length : 0;
}

// ==================== 主畫面：定期範本（待確認移到「待辦」頁） ====================
export function renderRecurring(root) {
  const d = state.data;
  const pending = (d.pendingConfirmations || []).length;
  const pendingLink = pending
    ? h('a', { class: 'notice', href: '#/todo', 'data-testid': 'recurring-todo-link', style: { display: 'block', marginBottom: '12px', textDecoration: 'none' } }, `有 ${pending} 筆待確認，到「待辦」處理 →`)
    : null;

  const templates = d.recurring || [];
  const draw = () => mount(root, h('div', { class: 'page-head' }, h('h1', null, '定期'),
    h('button', { class: 'btn btn-sm btn-primary', 'data-testid': 'add-recurring', onclick: () => openRecurringForm({}) }, icon('plus'), '新增')),
  pendingLink,
  templates.length ? [overviewCard(templates), viewSeg(draw), ...(UI.view === 'date' ? dateCards(templates) : groupCards(templates, draw))] : h('div', { class: 'card muted' }, '還沒有定期範本'));
  draw();
}

// ---------- 分組：第一層依類型，支出再依大分類；每組標題寫筆數和「每月約多少」（每年的除以 12） ----------
const GROUPS = [
  { key: 'income', label: '收入', types: ['收入', '股息'] },
  { key: 'expense', label: '支出', types: ['支出'] },
  { key: 'transfer', label: '轉帳', types: ['轉帳', '換匯'] },
  { key: 'invest', label: '投資', types: ['買入', '賣出'] },
  { key: 'loan', label: '貸款', types: ['貸款還款'] },
];
// 畫面狀態：檢視方式（依分類／依日期）、哪些組收合；記在這台裝置（瀏覽器存不了也沒關係，就用預設）
const UI_KEY = 'fin.recurring.ui';
const UI = (() => {
  const def = { view: 'cat', collapsed: ['inactive'], subClosed: [] };
  try { const v = JSON.parse(localStorage.getItem(UI_KEY) || 'null'); return v && typeof v === 'object' ? Object.assign(def, v) : def; } catch (e) { return def; }
})();
const collapsed = new Set(UI.collapsed); // 收合的大組（預設只有「已停用」）
const subClosed = new Set(UI.subClosed); // 收合的支出小組（預設全部展開）
function saveUI() {
  UI.collapsed = [...collapsed]; UI.subClosed = [...subClosed];
  try { localStorage.setItem(UI_KEY, JSON.stringify(UI)); } catch (e) { /* 無痕模式等存不了就算了 */ }
}
let revealId = ''; // 剛新增／修改的範本：自動展開它所在的組

function viewSeg(redraw) {
  return h('div', { class: 'seg', style: { marginTop: '12px' }, 'data-testid': 'rec-view' },
    [['cat', '依分類'], ['date', '依日期']].map(([v, t]) => h('button', { type: 'button', class: UI.view === v ? 'on' : '', 'data-view': v, onclick: () => { UI.view = v; saveUI(); redraw(); } }, t)));
}

/** 依日期：每個範本依「下一次」放進本月／下個月／之後…，快到的在前 */
function dateCards(templates) {
  const d = state.data, today = d.today, ym = today.slice(0, 7);
  const act = templates.filter((t) => t.active).sort(byNext);
  const monthsAhead = (date) => { const y = Number(date.slice(0, 4)) - Number(ym.slice(0, 4)); return y * 12 + Number(date.slice(5, 7)) - Number(ym.slice(5, 7)); };
  const label = (n) => (n <= 0 ? `本月（${Number(ym.slice(5))} 月）` : n === 1 ? `下個月（${Number(FinDates.addMonths(ym, 1).slice(5))} 月）` : n <= 3 ? '2～3 個月內' : n <= 6 ? '半年內' : n <= 12 ? '一年內' : '一年以後');
  const buckets = new Map();
  act.forEach((t) => {
    const n = nextOf(t);
    const key = n ? label(monthsAhead(n.date)) : '沒有下一次（已結束或日期推算不到）';
    if (!buckets.has(key)) buckets.set(key, []);
    buckets.get(key).push(t);
  });
  const cards = [...buckets.entries()].map(([k, list]) => h('div', { class: 'card', style: { marginTop: '12px' }, 'data-testid': 'rec-date-group', 'data-bucket': k },
    h('div', { class: 'rec-group-head', style: { cursor: 'default' } }, h('span', { class: 'grow' }, h('span', { style: { fontWeight: 650 } }, k), h('span', { class: 'muted small', style: { marginLeft: '6px' } }, `${list.length} 筆`))),
    h('ul', { class: 'list' }, list.map((t) => h('li', null, templateRow(t))))));
  const off = templates.filter((t) => !t.active);
  if (off.length) cards.push(h('div', { class: 'muted small', style: { margin: '10px 4px' } }, `另有 ${off.length} 個已停用的範本，在「依分類」最下面`));
  return cards;
}

function nextOf(t) { return (state.data.recurringNext || {})[t.id] || null; }
function amountOf(t) {
  const n = nextOf(t);
  const isIncome = t.type === '收入' || t.type === '股息';
  const amt = n && n.amount !== null && n.amount !== undefined ? n.amount : (isIncome ? t.dstQty : t.srcQty);
  const sym = (n && n.symbol) || (isIncome ? t.dstSymbol : t.srcSymbol) || state.data.base;
  return { amount: amt === null || amt === undefined || amt === '' ? null : Number(amt), symbol: sym };
}
/** 一年發生幾次（換算每月用） */
function timesPerYear(t) {
  const n = String(t.days || '').split(',').map((x) => x.trim()).filter(Boolean).length || 1;
  if (t.freq === '每週') return 52 * n;
  if (t.freq === '每月') return 12 * n;
  if (t.freq === '每季') return 4 * n;
  if (t.freq === '每年') return n;
  if (t.freq === '每N天') return 365 / (Number(t.days) || 30);
  if (t.freq === '每N個月') return 12 / (Number(t.days) || 1);
  return 12;
}
/** 每月約多少（基準幣別）；金額未定或外幣就回 null */
function monthlyOf(t) {
  const a = amountOf(t);
  if (a.amount === null || a.symbol !== state.data.base) return null;
  return (a.amount * timesPerYear(t)) / 12;
}
function sumMonthly(list) {
  let sum = 0, unknown = 0;
  list.forEach((t) => { const m = monthlyOf(t); if (m === null) unknown++; else sum += m; });
  return { sum, unknown };
}
const byNext = (a, b) => { const x = (nextOf(a) || {}).date || '9999', y = (nextOf(b) || {}).date || '9999'; return x < y ? -1 : x > y ? 1 : (a.name < b.name ? -1 : 1); };
function monthlyText(list, base) {
  const m = sumMonthly(list);
  return `每月約 ${money(m.sum, base, { whole: true })}${m.unknown ? `（另有 ${m.unknown} 筆金額未定）` : ''}`;
}

function overviewCard(templates) {
  const d = state.data, base = d.base;
  const act = templates.filter((t) => t.active);
  const of = (key) => act.filter((t) => GROUPS.find((g) => g.key === key).types.includes(t.type));
  const inc = sumMonthly(of('income')).sum, out = sumMonthly(of('expense')).sum + sumMonthly(of('loan')).sum;
  const tr = sumMonthly(of('transfer')).sum, inv = sumMonthly(of('invest')).sum;
  const next = act.filter((t) => nextOf(t)).sort(byNext)[0];
  const stat = (k, v, cls) => h('div', { class: 'stat' }, h('div', { class: 'k' }, k), h('div', { class: 'v ' + (cls || '') }, v));
  const n = next ? nextOf(next) : null;
  return h('div', { class: 'card', 'data-testid': 'recurring-overview' },
    h('div', { class: 'card-title' }, h('h2', null, '每月固定收支'), h('span', { class: 'muted small' }, `${act.length} 個啟用中`)),
    h('div', { class: 'stats' }, stat('固定收入', money(inc, base, { whole: true }), 'amt-pos'), stat('固定支出', money(out, base, { whole: true })),
      stat('差額', money(inc - out, base, { whole: true, sign: true }), inc - out > 0 ? 'amt-pos' : '')),
    h('div', { class: 'muted small', style: { marginTop: '6px' } }, [tr ? `另外每月轉帳約 ${money(tr, base, { whole: true })}` : '', inv ? `投資約 ${money(inv, base, { whole: true })}` : '', '每年一次的已除以 12 換算'].filter(Boolean).join('；')),
    next ? h('div', { class: 'small', style: { marginTop: '6px' }, 'data-testid': 'recurring-next' }, `下一筆：${next.name}　${dateLabel(n.date, d.today)}${n.pending ? '（待確認）' : ''}${n.amount !== null && n.amount !== undefined ? '　' + money(n.amount, n.symbol) : ''}`) : null);
}

function groupHead(key, title, count, sub, isOpen, onToggle, level) {
  return h('button', { type: 'button', class: 'rec-group-head' + (level ? ' sub' : ''), 'data-testid': 'rec-group', 'data-group': key, 'aria-expanded': String(isOpen), onclick: onToggle },
    h('span', { class: 'muted small' }, isOpen ? '▾' : '▸'),
    h('span', { class: 'grow', style: { textAlign: 'left' } }, h('span', { style: { fontWeight: level ? 550 : 650 } }, title), h('span', { class: 'muted small', style: { marginLeft: '6px' } }, `${count} 筆`)),
    sub ? h('span', { class: 'muted small' }, sub) : null);
}

function groupCards(templates, redraw) {
  const d = state.data, base = d.base;
  const act = templates.filter((t) => t.active), off = templates.filter((t) => !t.active);
  const toggle = (set, key) => () => { if (set.has(key)) set.delete(key); else set.add(key); saveUI(); redraw(); };
  const cards = [];
  GROUPS.forEach((g) => {
    const list = act.filter((t) => g.types.includes(t.type)).sort(byNext);
    if (!list.length) return;
    const isOpen = !collapsed.has(g.key);
    let body = null;
    if (isOpen && g.key === 'expense') {
      // 支出依大分類分小組，金額大的在前
      const byParent = new Map();
      list.forEach((t) => { const c = categoryInfo(t.categoryId); const pid = String(c.name || '未分類').split(' › ')[0]; if (!byParent.has(pid)) byParent.set(pid, []); byParent.get(pid).push(t); });
      const subs = [...byParent.entries()].map(([name, items]) => ({ name, items, m: sumMonthly(items).sum })).sort((a, b) => b.m - a.m);
      if (revealId) { const hit = subs.find((sg) => sg.items.some((t) => t.id === revealId)); if (hit) { subClosed.delete('expense:' + hit.name); saveUI(); } revealId = ''; }
      const keys = subs.map((sg) => 'expense:' + sg.name);
      const allClosed = keys.every((k) => subClosed.has(k));
      const tools = subs.length > 1 ? h('div', { style: { textAlign: 'right', marginTop: '2px' } }, h('button', { type: 'button', class: 'link-btn small', 'data-testid': 'rec-sub-all',
        onclick: () => { keys.forEach((k) => { if (allClosed) subClosed.delete(k); else subClosed.add(k); }); saveUI(); redraw(); } }, allClosed ? '全部展開' : '全部收合')) : null;
      body = h('div', null, tools, subs.map((sg) => {
        const k = 'expense:' + sg.name, so = !subClosed.has(k);
        return h('div', { class: 'rec-sub' }, groupHead(k, sg.name, sg.items.length, monthlyText(sg.items, base), so, toggle(subClosed, k), 1),
          so ? h('ul', { class: 'list' }, sg.items.map((t) => h('li', null, templateRow(t)))) : null);
      }));
    } else if (isOpen) body = h('ul', { class: 'list' }, list.map((t) => h('li', null, templateRow(t))));
    cards.push(h('div', { class: 'card', style: { marginTop: '12px' } }, groupHead(g.key, g.label, list.length, monthlyText(list, base), isOpen, toggle(collapsed, g.key)), body));
  });
  if (off.length) {
    const isOpen = !collapsed.has('inactive');
    cards.push(h('div', { class: 'card', style: { marginTop: '12px' } }, groupHead('inactive', '已停用', off.length, '', isOpen, toggle(collapsed, 'inactive')),
      isOpen ? h('ul', { class: 'list' }, off.map((t) => h('li', null, templateRow(t)))) : null));
  }
  return cards;
}

/** 立即檢查股息公告（平常每天早上 7 點自動檢查） */
export async function checkDividendsNow(btn) {
  await withBusy(btn, async () => {
    try {
      const r = await api.call('checkDividends', {});
      const coming = (r.waiting || []).filter((w) => w.exDate >= state.data.today);
      const parts = [];
      parts.push(r.created.length ? `新增 ${r.created.length} 筆待確認股息` : '沒有新的股息');
      if (coming.length) parts.push('即將除息：' + coming.map((w) => `${w.symbol}（${w.exDate.slice(5).replace('-', '/')}${w.cash ? '，每股 ' + w.cash : ''}）`).join('、'));
      if (r.errors && r.errors.length) parts.push('部分資料抓不到，明天會再試');
      toast(parts.join('；'));
      if (r.created.length) refreshInBackground();
    } catch (err) { toast(errorText(err), { kind: 'bad' }); }
  });
}

export function groupPending(list) {
  const byGroup = new Map();
  const out = [];
  list.forEach((t) => {
    if (t.groupId) {
      if (!byGroup.has(t.groupId)) { const arr = []; byGroup.set(t.groupId, arr); out.push(arr); }
      byGroup.get(t.groupId).push(t);
    } else out.push([t]);
  });
  return out;
}

function legLabel(t) {
  if (t.type === '買入' || t.type === '賣出') {
    const sym = t.type === '買入' ? t.dstSymbol : t.srcSymbol;
    return `${t.type}　${sym}　預計 ${money(t.srcQty ?? t.dstQty, t.srcSymbol || t.dstSymbol)}`;
  }
  if (t.type === '股息') return t.dstQty === null || t.dstQty === undefined || t.dstQty === '' ? `股息　${t.relatedSymbol || ''}　金額待填` : `股息　${t.relatedSymbol || ''}　預估實收 ${money(t.dstQty, t.dstSymbol)}`;
  if (t.type === '轉帳') return `轉帳　${money(t.srcQty, t.srcSymbol)}`;
  if (t.type === '換匯') return `${t.type}　${money(t.srcQty, t.srcSymbol)} → ${money(t.dstQty, t.dstSymbol)}`;
  if (t.dstAccount) return `${t.type}　${money(t.dstQty, t.dstSymbol)}`;
  return `${t.type}　${money(t.srcQty, t.srcSymbol)}`;
}

export function pendingRow(group) {
  const first = group[0];
  const d = state.data;
  return h('div', { class: 'item pending-item', 'data-testid': 'pending-item' },
    h('div', { class: 'ico' }, icon('refresh')),
    h('div', { class: 'grow' },
      h('div', { class: 't' }, first.templateName || '定期交易', h('span', { class: 'badge', style: { marginLeft: '6px' } }, first.mode || '')),
      h('div', { class: 's' }, (first.type === '股息' ? (String(first.note || '').indexOf('發放日已確認') >= 0 ? '發放日 ' : '預估發放 ') : '') + dateLabel(first.date, d.today) + '　' + group.map(legLabel).join('；')),
      first.autoDividend && first.plannedDate ? h('div', { class: 's' }, `除息日 ${first.plannedDate}　稅前 ${money(first.amount, first.dstSymbol)}${first.fee ? '－匯費 ' + money(first.fee, first.dstSymbol) : ''}${first.tax ? '－二代健保 ' + money(first.tax, first.dstSymbol) : ''}`) : null,
      first.suggested && first.suggested.reason ? h('div', { class: 's', style: { color: 'var(--accent, #b3852c)' } }, `建議金額 ${money(first.suggested.amount, first.srcSymbol)}　${first.suggested.reason}`) : null),
    h('div', { class: 'row-flex', style: { gap: '6px' } },
      canPostpone(first) ? h('button', { class: 'btn btn-sm', 'data-testid': 'postpone-pending', onclick: () => openPostponeDialog(first) }, '延後') : null,
      h('button', { class: 'btn btn-sm', onclick: () => skipGroup(group) }, '略過'),
      h('button', { class: 'btn btn-sm btn-primary', 'data-testid': 'confirm-pending', onclick: () => openConfirmDialog(group) }, '確認')));
}

function isManualOrder(t) { return t.mode === '手動下單'; }
/** 可以按「延後」：提醒確認（例如保險費晚幾天才扣）、手動下單、從實際付款日起算 */
function canPostpone(t) { return !t.autoDividend && (t.mode === '提醒確認' || isManualOrder(t) || t.anchor === '實際日期'); }

async function skipGroup(group) {
  const ok = await confirmDialog({ title: '略過', message: `確定要略過「${group[0].templateName || '這筆定期交易'}」嗎？這期就不會入帳，也不會再重新產生。`, danger: true });
  if (!ok) return;
  // 樂觀更新：先從本機的待確認清單拿掉這一組，背景送出，失敗自動還原
  const r = await write('skipPending', { id: group[0].id }, { optimistic: () => removePendingLocal(group), failPrefix: '略過失敗，已還原：' });
  if (r) toast('已略過', { ms: 8000, action: { label: '復原', fn: () => unskip(group[0].id, () => {
    const d = state.data; // 先放回清單（照日期排），背景再換成正式資料
    d.pendingConfirmations = (d.pendingConfirmations || []).concat(group).sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
    return () => { removePendingLocal(group); };
  }, r.updatedAt) } });
}

/** 略過的還原成待確認（略過後的「復原」、交易詳情都用這個） */
export async function unskip(id, optimistic, expectedUpdatedAt) {
  const r = await write('unskipPending', { id, expectedUpdatedAt }, { optimistic, failPrefix: '沒有還原：' });
  if (r) toast(['已還原，在「待辦」等你確認'].concat(r.warnings || []).join('；'), r.warnings && r.warnings.length ? { ms: 8000 } : {});
}

/** 可以一次確認的（後端判斷：金額、日期都不用再填） */
export function batchable(groups) { return groups.filter((g) => g.every((t) => t.batchable)); }

/** 一次確認多筆：列出金額、日期、帳戶，勾選後一起照原本的金額入帳。預設都不勾，看過金額再勾 */
export function openBatchConfirm(groups) {
  const list = batchable(groups), rest = groups.length - list.length, picked = new Set();
  let requestId = api.newRequestId();
  const banner = h('div', { class: 'notice bad', role: 'alert', style: { display: 'none', marginBottom: '10px' } });
  const name = (id) => (accountById(id) || {}).name || '';
  const amt = (t) => (t.srcAccount ? (t.type === '支出' ? '-' : '') + money(t.srcQty, t.srcSymbol, { noMask: true }) : '+' + money(t.dstQty, t.dstSymbol, { noMask: true }));
  const checks = list.map((g) => h('input', { type: 'checkbox', 'data-testid': 'batch-check', onchange: (e) => { if (e.target.checked) picked.add(g); else picked.delete(g); paint(); } }));
  const rows = list.map((g, i) => {
    const t = g[0], to = t.type === '收入' && t.confirmTransferTo && t.confirmTransferTo !== t.dstAccount ? name(t.confirmTransferTo) : '';
    return h('li', null, h('label', { class: 'item batch-row', 'data-testid': 'batch-row' }, checks[i],
      h('div', { class: 'grow', style: { minWidth: 0 } }, h('div', { class: 't' }, t.templateName || t.type),
        h('div', { class: 's' }, dateLabel(t.date, state.data.today) + '　' + [name(t.srcAccount), name(t.dstAccount)].filter(Boolean).join(' → ') + (to ? `　確認後轉到 ${to}` : ''))),
      h('div', { style: { textAlign: 'right' } }, g.map((x) => h('div', { class: 'amt' }, amt(x))))));
  });
  const all = h('button', { type: 'button', class: 'chip chip-sm', style: { flex: 'none' }, 'data-testid': 'batch-all', onclick: () => {
    const on = picked.size < list.length;
    list.forEach((g, i) => { checks[i].checked = on; if (on) picked.add(g); else picked.delete(g); });
    paint();
  } });
  const save = h('button', { class: 'btn btn-primary', type: 'button', 'data-testid': 'batch-save', onclick: async (e) => {
    banner.style.display = 'none';
    const sel = list.filter((g) => picked.has(g));
    await withBusy(e.currentTarget, async () => {
      try {
        const r = await api.call('confirmPendingBatch', { items: sel.map((g) => ({ id: g[0].id, updatedAt: g[0].updatedAt })), requestId });
        sheet.close(); sel.forEach(removePendingLocal); refreshInBackground();
        toast(`已確認 ${r.count} 筆` + (r.transfers ? `，連帶轉帳 ${r.transfers} 筆` : ''));
      } catch (err) {
        if (['CONFLICT', 'BAD_STATE', 'NOT_FOUND'].includes(err.code)) { sheet.close(); refreshInBackground(); toast(errorText(err) + '。已更新清單，請再選一次', { kind: 'bad', ms: 8000 }); return; }
        banner.style.display = ''; mount(banner, errorText(err));
      }
    });
  } }, '確認');
  /** 勾選有變：換一個 requestId；勾選沒變（例如連線逾時再按一次）就沿用，後端不會重複入帳 */
  function paint() {
    requestId = api.newRequestId();
    save.textContent = picked.size ? `確認 ${picked.size} 筆` : '確認';
    save.disabled = !picked.size;
    all.textContent = picked.size < list.length ? '全選' : '全部取消';
  }
  const sheet = openSheet({ title: '一次確認多筆', dismissable: false,
    body: h('div', { 'data-testid': 'batch-sheet' }, banner,
      h('div', { class: 'row-flex', style: { justifyContent: 'space-between', gap: '8px' } }, h('div', { class: 'muted small' }, '會照這裡的金額和日期入帳。金額跟實際不一樣的不要勾，回去按那一筆的「確認」修改。'), all),
      h('ul', { class: 'list' }, rows),
      rest ? h('div', { class: 'muted small', style: { marginTop: '8px' } }, `另外 ${rest} 筆要逐筆確認（股息、買賣、還沒有金額、各月金額不同，或要填實際付款日）。`) : null),
    footer: [h('button', { class: 'btn', type: 'button', onclick: () => sheet.close() }, '取消'), save] });
  paint();
}

/** 把一組待確認交易從本機清單移除，回傳還原函式 */
function removePendingLocal(group) {
  const d = state.data;
  const ids = group.map((t) => t.id);
  const snap = d.pendingConfirmations.slice();
  d.pendingConfirmations = d.pendingConfirmations.filter((t) => !ids.includes(t.id));
  return () => { d.pendingConfirmations = snap; };
}

function openPostponeDialog(item) {
  const today = state.data.today;
  const start = item.date > today ? item.date : today;
  const input = h('input', { type: 'date', value: FinDates.addDays(start, 3), min: today, 'data-testid': 'postpone-date' });
  const quick = h('div', { class: 'chips', style: { marginTop: '8px' } }, [[3, '3 天後'], [7, '1 週後'], [14, '2 週後'], [30, '1 個月後']].map(([n, t]) =>
    h('button', { type: 'button', class: 'chip chip-sm', onclick: () => { input.value = FinDates.addDays(today, n); } }, t)));
  const save = h('button', { class: 'btn btn-primary', type: 'button', onclick: async (e) => {
    await withBusy(e.currentTarget, async () => {
      try {
        const r = await api.call('postponePending', { id: item.id, date: input.value });
        sheet.close();
        if (r && r.tx) { // 先把新日期套到本機（同一組一起），背景再重新整理
          const byId = Object.fromEntries((r.txs || [r.tx]).map((t) => [t.id, t]));
          (state.data.pendingConfirmations || []).forEach((t) => { if (byId[t.id]) Object.assign(t, byId[t.id]); });
          Object.assign(item, r.tx);
        }
        refreshInBackground(); toast('已延後');
      } catch (err) { toast(errorText(err), { kind: 'bad' }); }
    });
  } }, '儲存');
  const sheet = openSheet({
    title: '延後到哪一天',
    body: h('div', null, h('p', { class: 'muted small', style: { marginTop: 0 } }, item.anchor === '實際日期' ? '仍是同一筆待確認，只是改成預計哪天付款；實際付款後按確認，下一次會從那天起算。'
        : isManualOrder(item) ? '仍是同一筆待確認，只是改成別天再下單，不會多產生一筆。'
          : '還沒扣款或入帳的話，改到之後再提醒：到那天會再出現在「待辦」，不會多產生一筆，也不會影響下一期的日期。'),
      h('label', { class: 'field' }, h('span', { class: 'lbl' }, item.anchor === '實際日期' ? '預計哪天付款' : '新的預計日期'), input), quick),
    footer: [h('button', { class: 'btn', type: 'button', onclick: () => sheet.close() }, '取消'), save],
  });
}

// ---------- 確認 ----------
function openConfirmDialog(group) {
  const first = group[0];
  if (group.length === 1 && first.type === '買入' && first.srcAccount && first.srcAccount === first.dstAccount && isTrustAccount(accountById(first.srcAccount))) return openTrustConfirm(first);
  if (group.length === 1 && (first.type === '買入' || first.type === '賣出')) return openTradeConfirm(first);
  if (group.length === 1 && first.type === '股息') return openDividendConfirm(first);
  return openSimpleConfirm(group); // 一組多筆（貸款還款）或非投資類型：用簡單確認
}

/** 貸款還款這類「一組多筆、金額已由排程算好」：或非投資類型的簡單確認（可調整日期與金額） */
function openSimpleConfirm(group) {
  const first = group[0];
  const isGroup = group.length > 1;
  const f = { date: first.date, srcQty: first.srcQty !== null && first.srcQty !== undefined ? String(first.srcQty) : '', dstQty: first.dstQty !== null && first.dstQty !== undefined ? String(first.dstQty) : '' };
  const { banner, fld, showErr, clearErr } = fieldHelpers();
  const body = h('div');
  if (isGroup) {
    mount(body, banner, h('div', { class: 'notice', style: { marginBottom: '12px' } }, '這是一組交易（例如貸款還款的本金＋利息），金額已由攤還表算好，確認即可。'),
      h('ul', { class: 'list' }, group.map((t) => h('li', null, h('div', { class: 'item' }, h('div', { class: 'grow' }, legLabel(t)))))));
  } else {
    // 確認後轉到：確認收入時可以連帶記一筆同金額的轉帳（入帳帳戶 → 另一個帳戶）。定期設定的帳戶是預設值，
    // 這次不轉就取消勾選、這次要轉到別的帳戶就改選；定期沒設的也可以這次臨時勾起來
    const xfer = first.type === '收入';
    let xferBox = null, xferSel = null, xferDate = null, xferHint = null, xferToggle = null;
    const xferOptions = () => (state.data.accounts || []).filter((a) => a.active !== false && a.id !== f.dstAccount && (!a.defaultSymbol || a.defaultSymbol === first.dstSymbol) && !['貸款', '應收', '應付'].includes(a.type));
    const paintXfer = () => {
      if (!xfer) return;
      const list = xferOptions();
      if (f.xferTo && !list.some((a) => a.id === f.xferTo)) f.xferTo = ''; // 入帳帳戶改成跟轉入帳戶同一個（或帳戶停用了）：清掉重選
      mount(xferSel, [h('option', { value: '' }, '請選擇')].concat(list.map((a) => h('option', { value: a.id, selected: a.id === f.xferTo }, a.name))));
      xferBox.style.display = f.xferOn ? '' : 'none';
      const from = accountById(f.dstAccount), to = accountById(f.xferTo), ruleTo = accountById(first.confirmTransferTo);
      xferHint.textContent = !f.xferOn ? (ruleTo && ruleTo.id === f.dstAccount ? `入帳帳戶就是「${ruleTo.name}」，不用轉。` : '')
        : to ? `確認後會同時記一筆同金額的轉帳：${from ? from.name : '入帳帳戶'} → ${to.name}` : '選一個要轉到的帳戶';
    };
    if (xfer) {
      const ruleTo = accountById(first.confirmTransferTo);
      f.xferTo = ruleTo && ruleTo.active !== false && ruleTo.id !== first.dstAccount ? ruleTo.id : '';
      f.xferOn = !!f.xferTo; // 預設照定期設定：有設「確認後轉到」就勾著
      xferSel = h('select', { 'data-testid': 'confirm-transfer-to', onchange: (e) => { f.xferTo = e.target.value; paintXfer(); } });
      xferDate = h('input', { type: 'date', value: f.date, 'data-testid': 'confirm-transfer-date', onchange: (e) => { f.transferDate = e.target.value; f.transferTouched = true; } });
      xferHint = h('div', { class: 'muted small', style: { marginTop: '4px' }, 'data-testid': 'confirm-transfer-note' });
      xferToggle = h('input', { type: 'checkbox', checked: f.xferOn, 'data-testid': 'confirm-transfer-toggle', onchange: (e) => { f.xferOn = e.target.checked; paintXfer(); } });
    }
    const dateInput = h('input', { type: 'date', value: f.date, onchange: (e) => { f.date = e.target.value; if (xferDate && !f.transferTouched) xferDate.value = f.date; } });
    const parts = [fld('date', first.anchor === '實際日期' ? '實際付款日' : '日期', dateInput,
      first.anchor === '實際日期' ? `下一次會從這天起算 ${first.intervalLabel || (first.intervalDays ? first.intervalDays + ' 天' : 'N 天')}` : null)];
    if (first.type === '收入' || first.type === '支出') {
      // 可以換成這次實際付款（入帳）的帳戶，預設是範本設定的帳戶
      const key = first.type === '支出' ? 'srcAccount' : 'dstAccount';
      const sym = first.type === '支出' ? first.srcSymbol : first.dstSymbol;
      f[key] = first[key];
      const opts = (state.data.accounts || []).filter((a) => a.active !== false && (a.id === first[key] || (['銀行', '數位錢包', '現金', '信用卡', '點數'].includes(a.type) && (!a.defaultSymbol || a.defaultSymbol === sym))));
      parts.push(fld(key, first.type === '支出' ? '付款帳戶' : '入帳帳戶', h('select', { 'data-testid': 'confirm-account', onchange: (e) => { f[key] = e.target.value; if (f.repaintPays) f.repaintPays(); paintXfer(); } },
        opts.map((a) => h('option', { value: a.id, selected: a.id === first[key] }, a.name)))));
    }
    let paintPays = () => {};
    if (first.srcAccount) parts.push(fld('srcQty', `金額（${first.srcSymbol}）`, h('input', { type: 'text', inputmode: 'decimal', value: f.srcQty, 'data-testid': 'confirm-amount', oninput: (e) => { f.srcQty = e.target.value; paintPays(); } })));
    if (first.dstAccount && first.type !== '轉帳') parts.push(fld('dstQty', `金額（${first.dstSymbol}）`, h('input', { type: 'text', inputmode: 'decimal', value: f.dstQty, oninput: (e) => { f.dstQty = e.target.value; } })));
    // 混合付款：這次有一部分用其他帳戶付（電子錢包餘額、點數折抵…）。上面的金額填總額，這裡填其他帳戶各付多少，主要付款帳戶付剩下的
    if (first.type === '支出') {
      const sym = first.srcSymbol;
      f.payOn = false; f.pays = [{ acct: '', amt: '' }];
      const num = (v) => { const n = Number(String(v === undefined || v === null ? '' : v).replace(/,/g, '').trim()); return Number.isFinite(n) ? n : 0; };
      const box = h('div', { style: { display: 'none', marginTop: '8px' }, 'data-testid': 'confirm-pay-box' });
      const summary = h('div', { class: 'small', style: { marginTop: '6px' }, 'data-testid': 'confirm-pay-summary' });
      const eligible = () => (state.data.accounts || []).filter((a) => a.active !== false && a.id !== f.srcAccount && (!a.defaultSymbol || a.defaultSymbol === sym) && !['貸款', '應收', '應付'].includes(a.type));
      const paintSummary = () => {
        const total = num(f.srcQty), others = f.pays.reduce((sum, x) => sum + (x.acct ? num(x.amt) : 0), 0);
        const left = Math.round((total - others) * 100) / 100;
        const main = accountById(f.srcAccount);
        summary.textContent = !(total > 0) ? '先在上面填這次的總金額' : left > 0 ? `「${main ? main.name : ''}」付剩下的 ${money(left, sym, { noMask: true })}` : '其他帳戶加起來要少於總金額';
        summary.style.color = total > 0 && left <= 0 ? 'var(--bad)' : '';
      };
      const paintRows = () => {
        const list = eligible();
        mount(box, f.pays.map((ln, i) => {
          if (ln.acct && !list.some((a) => a.id === ln.acct)) ln.acct = '';
          const amt = h('input', { type: 'text', inputmode: 'decimal', value: ln.amt, placeholder: '金額', 'aria-label': `其他付款第 ${i + 1} 個金額`, 'data-testid': 'confirm-pay-amt', style: { maxWidth: '100px' }, oninput: (e) => { ln.amt = e.target.value; paintSummary(); } });
          const sel = h('select', { 'aria-label': `其他付款第 ${i + 1} 個帳戶`, 'data-testid': 'confirm-pay-acct', onchange: (e) => { ln.acct = e.target.value; paintSummary(); } },
            [h('option', { value: '' }, '選帳戶')].concat(list.map((a) => h('option', { value: a.id, selected: a.id === ln.acct }, `${a.name}（${money(balanceOf(a.id, sym), sym, { noMask: true })}）`))));
          const all = h('button', { type: 'button', class: 'chip chip-sm', title: '填入這個帳戶的全部餘額（不超過還沒付的金額）', 'data-testid': 'confirm-pay-all', onclick: () => {
            if (!ln.acct) return;
            const others = f.pays.reduce((sum, x, j) => sum + (j === i || !x.acct ? 0 : num(x.amt)), 0);
            const v = Math.min(num(balanceOf(ln.acct, sym)), num(f.srcQty) - others - 1);
            if (v > 0) { ln.amt = String(Math.round(v * 100) / 100); amt.value = ln.amt; paintSummary(); }
          } }, '用完餘額');
          const del = f.pays.length > 1 ? h('button', { type: 'button', class: 'icon-btn', 'aria-label': `刪除其他付款第 ${i + 1} 個`, onclick: () => { f.pays.splice(i, 1); paintRows(); } }, icon('x')) : null;
          return h('div', { class: 'row-flex', style: { gap: '6px', alignItems: 'center', marginBottom: '6px' } }, h('div', { class: 'grow', style: { minWidth: 0 } }, sel), amt, all, del);
        }), f.pays.length < 3 ? h('button', { type: 'button', class: 'chip', 'data-testid': 'confirm-pay-add', onclick: () => { f.pays.push({ acct: '', amt: '' }); paintRows(); } }, icon('plus'), '再加一個付款方式') : null, summary);
        paintSummary();
      };
      paintPays = () => { if (f.payOn) paintRows(); };
      const toggle = h('label', { class: 'check' }, h('input', { type: 'checkbox', 'data-testid': 'confirm-pay-toggle', onchange: (e) => { f.payOn = e.target.checked; box.style.display = f.payOn ? '' : 'none'; if (f.payOn) paintRows(); } }),
        '混合付款（還有用其他帳戶付一部分，例如電子錢包餘額、點數折抵）');
      parts.push(h('div', { class: 'field' }, toggle, box)); // 不用 fld（它外層是 label，裡面再放勾選框和按鈕會互相干擾）；錯誤訊息顯示在最上面的紅色提示
      f.repaintPays = paintPays;
    }
    if (xfer) {
      xferBox = h('div', { style: { marginTop: '8px' }, 'data-testid': 'confirm-transfer-box' },
        fld('transferTo', '轉到哪個帳戶', xferSel, first.confirmTransferTo ? '預設是定期設定的帳戶，這次要轉到別的可以改（不會改到定期的設定）' : '只有這次；每次都要轉的話，到「定期」設定「確認後轉到」'),
        fld('transferDate', '轉帳日期', xferDate, '預設跟入帳同一天'));
      // 不用 fld（外層是 label，裡面再放勾選框會互相干擾）
      parts.push(h('div', { class: 'field' }, h('label', { class: 'check' }, xferToggle, '這次要轉帳（入帳後同金額轉到另一個帳戶）'), xferHint, xferBox));
      paintXfer();
    }
    mount(body, banner, ...parts);
  }
  const save = h('button', { class: 'btn btn-primary', type: 'button', 'data-testid': 'confirm-save', onclick: async (e) => {
    clearErr();
    const v = {};
    if (!isGroup) {
      const fx = first.type === '換匯';
      if (first.srcAccount) v.srcQty = positiveNum(f.srcQty, fx ? '賣出金額' : '金額', ZERO_HINT);
      if (first.dstAccount && first.type !== '轉帳') v.dstQty = positiveNum(f.dstQty, fx ? '買入金額' : '金額', ZERO_HINT);
      const bad = Object.keys(v).filter((k) => v[k].error);
      bad.forEach((k) => showErr(k, v[k].error));
      const noXferTo = first.type === '收入' && f.xferOn && !f.xferTo; // 跟金額的錯誤一次標出來
      if (noXferTo) showErr('transferTo', '請選擇要轉到哪個帳戶，或取消勾選「這次要轉帳」');
      if (bad.length || noXferTo) return;
    }
    await withBusy(e.currentTarget, async () => {
      try {
        const params = { id: first.id, requestId: api.newRequestId() };
        if (!isGroup) params.trade = { date: f.date, srcQty: v.srcQty && v.srcQty.n, dstQty: v.dstQty && v.dstQty.n, srcAccount: f.srcAccount, dstAccount: f.dstAccount };
        if (!isGroup && f.payOn) {
          const used = f.pays.filter((x) => x.acct || String(x.amt).trim() !== '');
          if (!used.length) { showErr('payments', '請選其他付款的帳戶並填金額，或取消勾選「混合付款」'); return; }
          params.trade.payments = used.map((x) => ({ account: x.acct, amount: String(x.amt).replace(/,/g, '').trim() }));
        }
        if (!isGroup && first.type === '轉帳') params.trade.dstQty = params.trade.srcQty; // 轉帳：轉入金額跟轉出一樣
        if (!isGroup && first.type === '收入') {
          // 這次要不要轉、轉到哪裡都明講（不靠後端照定期設定猜），畫面上看到什麼就記什麼
          params.trade.transfer = !!f.xferOn;
          if (f.xferOn) { params.trade.transferTo = f.xferTo; if (f.transferTouched && f.transferDate) params.trade.transferDate = f.transferDate; } // 日期沒改過就不帶，後端用入帳那天
        }
        await api.call('confirmPending', params);
        sheet.close(); removePendingLocal(group); refreshInBackground(); toast('已確認入帳');
      } catch (err) {
        if (err.code === 'VALIDATION' && err.details && err.details.errors) err.details.errors.forEach((x) => showErr(/^pay\d/.test(x.field) ? 'payments' : x.field, x.message));
        else { banner.style.display = ''; mount(banner, errorText(err)); }
      }
    });
  } }, '確認入帳');
  const sheet = openSheet({ title: '確認' + (first.templateName || ''), dismissable: false, body, footer: [h('button', { class: 'btn', type: 'button', onclick: () => sheet.close() }, '取消'), save] });
}

/** 股息：預估的稅前／匯費／二代健保都可以改；改了前三個會自動重算實收，也可以直接改實收（以實收為準入帳） */
function openDividendConfirm(item) {
  const sym = item.dstSymbol || 'TWD';
  const str = (v) => (v === null || v === undefined ? '' : String(v));
  const f = { date: item.date, amount: str(item.amount), fee: str(item.fee || (item.amount ? 0 : '')), tax: str(item.tax || (item.amount ? 0 : '')), dstQty: str(item.dstQty) };
  const { banner, fld, showErr, clearErr } = fieldHelpers();
  const netInput = h('input', { type: 'text', inputmode: 'decimal', value: f.dstQty, 'data-testid': 'div-net', oninput: (e) => { f.dstQty = e.target.value; } });
  const recalc = () => {
    const g = Number(f.amount), fe = Number(f.fee || 0), tx = Number(f.tax || 0);
    if (f.amount !== '' && isFinite(g) && isFinite(fe) && isFinite(tx)) { f.dstQty = String(Math.round((g - fe - tx) * 100) / 100); netInput.value = f.dstQty; }
  };
  const num = (key) => h('input', { type: 'text', inputmode: 'decimal', value: f[key], oninput: (e) => { f[key] = e.target.value; recalc(); } });
  const intro = item.autoDividend
    ? `系統依除息日（${item.plannedDate}）前一天的持股估算。等股息實際入帳後，把金額改成存摺／App 上實際收到的就好。`
    : '把實際收到的股息金額填進來。稅前股息、手續費、預扣稅不知道可以留空。';
  const body = h('div', null, banner,
    h('div', { class: 'notice', style: { marginBottom: '12px' } }, intro),
    fld('date', '入帳日', h('input', { type: 'date', value: f.date, onchange: (e) => { f.date = e.target.value; } })),
    fld('amount', `稅前股息（${sym}，選填）`, num('amount')),
    fld('fee', `匯費／手續費（${sym}，選填）`, num('fee')),
    fld('tax', `二代健保／預扣稅（${sym}，選填）`, num('tax')),
    fld('dstQty', `實收金額（${sym}）`, netInput, '入帳金額以這個為準'));
  const save = h('button', { class: 'btn btn-primary', type: 'button', 'data-testid': 'confirm-save', onclick: async (e) => {
    clearErr();
    if (f.dstQty === '' || !(Number(f.dstQty) > 0)) { showErr('dstQty', '請輸入實際收到的金額'); return; }
    await withBusy(e.currentTarget, async () => {
      try {
        const trade = { date: f.date, dstQty: f.dstQty, amount: f.amount, fee: f.fee, tax: f.tax };
        await api.call('confirmPending', { id: item.id, trade, requestId: api.newRequestId() });
        sheet.close(); removePendingLocal([item]); refreshInBackground(); toast('已確認入帳');
      } catch (err) {
        if (err.code === 'VALIDATION' && err.details && err.details.errors) err.details.errors.forEach((x) => showErr(x.field, x.message));
        else { banner.style.display = ''; mount(banner, errorText(err)); }
      }
    });
  } }, '確認入帳');
  const sheet = openSheet({ title: '確認' + (item.templateName || '股息'), dismissable: false, body, footer: [h('button', { class: 'btn', type: 'button', onclick: () => sheet.close() }, '取消'), save] });
}

/** 員工持股信託每月買入：只填網銀上的「分配單位數」「作業處理費與保管費」「剩餘現金合計」，成交金額自動算（可用現金－剩餘現金－手續費） */
function openTrustConfirm(item) {
  const sym = item.dstSymbol;
  const cashSym = item.srcSymbol || state.data.base;
  const balance = balanceOf(item.srcAccount, cashSym);
  const catOf = (name) => ((state.data.categories || []).find((c) => c.name === name) || {}).id || '';
  const intCat = catOf('利息收入'), divCat = catOf('股息');
  const held = balanceOf(item.dstAccount, sym);
  const f = { date: item.date, qty: '', fee: '', leftover: '', bankQty: '', div: '', int: '' };
  const reqDiv = api.newRequestId(), reqInt = api.newRequestId(); // 重試時用同一組，後端不會重複入帳
  const extra = () => Math.max(0, Number(f.div || 0)) + Math.max(0, Number(f.int || 0));
  const availableNow = () => Math.round((balance + (isFinite(extra()) ? extra() : 0)) * 100) / 100;
  const { banner, fld, showErr, clearErr } = fieldHelpers();
  const calc = h('div', { class: 'notice', 'data-testid': 'trust-calc', style: { marginBottom: '12px' } });
  const compute = () => monthlyBuy({ available: availableNow(), qty: f.qty, fee: f.fee === '' ? 0 : f.fee, leftover: f.leftover === '' ? 0 : f.leftover });
  const redraw = () => {
    const r = compute();
    const available = availableNow();
    const lines = [h('div', null, `可用現金 ${money(available, cashSym)}（上個月剩餘＋這個月公提、自提${extra() > 0 ? '＋股利、利息' : ''}）`)];
    if (!(available > 0)) lines.push(h('div', { class: 'muted small' }, '帳戶裡還沒有這個月的公提、自提入帳，請先確認那兩筆已經入帳。'));
    if (f.qty !== '' && f.leftover !== '' && !r.error) {
      lines.push(h('div', { 'data-testid': 'trust-amount' }, `成交金額 ${money(r.amount, cashSym)}　實付 ${money(r.cashQty, cashSym)}　均價約 ${money(r.avg, cashSym)}`));
      const after = Math.round((held + Number(f.qty)) * 10000) / 10000;
      lines.push(h('div', { 'data-testid': 'trust-after' }, `確認後系統合計 ${after} 股`));
      if (f.bankQty !== '') {
        const d = Math.round((after - Number(f.bankQty)) * 10000) / 10000;
        lines.push(h('div', { class: d === 0 ? '' : 'amt amt-neg', 'data-testid': 'trust-bankcmp' }, d === 0 ? `跟網銀的 ${f.bankQty} 股一致 ✓` : `跟網銀的 ${f.bankQty} 股差 ${d > 0 ? '+' : ''}${d} 股，請再核對`));
      }
    } else if (r.error && (f.qty !== '' || f.leftover !== '')) lines.push(h('div', { class: 'amt amt-neg', 'data-testid': 'trust-err' }, r.error));
    mount(calc, ...lines);
  };
  const num = (key, extra = {}) => h('input', { type: 'text', inputmode: 'decimal', value: f[key], oninput: (e) => { f[key] = e.target.value.replace(/,/g, '').trim(); redraw(); }, ...extra });
  const body = h('div', null, banner,
    h('div', { class: 'notice', style: { marginBottom: '12px' } }, '到網銀：薪資/信託 → 持股信託，查這個月的明細和「剩餘現金合計」，把三個數字填進來，成交金額系統幫你算。'),
    fld('date', '買入日', h('input', { type: 'date', value: f.date, onchange: (e) => { f.date = e.target.value; } })),
    fld('qty', `分配單位數（${sym}，股）`, num('qty', { 'data-testid': 'trust-in-qty' })),
    fld('fee', '作業處理費與保管費', num('fee', { 'data-testid': 'trust-in-fee' })),
    fld('leftover', '剩餘現金合計（網銀「尚未購股現金」合計）', num('leftover', { 'data-testid': 'trust-in-leftover' })),
    fld('div', '這個月的現金股利（網銀明細有的話才填）', num('div', { 'data-testid': 'trust-in-div' })),
    fld('int', '這個月的存款利息（網銀明細有的話才填）', num('int', { 'data-testid': 'trust-in-int' })),
    fld('bankQty', '網銀的合計累計單位數（選填，用來對帳）', num('bankQty', { 'data-testid': 'trust-in-bankqty' })),
    calc);
  redraw();
  const save = h('button', { class: 'btn btn-primary', type: 'button', 'data-testid': 'confirm-save', onclick: async (e) => {
    clearErr();
    if (f.qty === '' || !(Number(f.qty) > 0)) { showErr('qty', '請輸入分配單位數'); return; }
    if (f.leftover === '') { showErr('leftover', '請輸入剩餘現金合計，沒有的話填 0'); return; }
    // 要在股利、利息入帳之前檢查，不然會只記到一半
    const fee = optMoney(f.fee, '手續費'), left = optMoney(f.leftover, '剩餘現金');
    if (fee.error) showErr('fee', fee.error);
    if (left.error) showErr('leftover', left.error);
    if (fee.error || left.error) return;
    const r = compute();
    if (!isFinite(extra())) { banner.style.display = ''; mount(banner, '股利、利息請輸入數字'); return; }
    if (r.error) { banner.style.display = ''; mount(banner, r.error); return; }
    await withBusy(e.currentTarget, async () => {
      try {
        const ym = f.date.slice(0, 7).replace('-', '/');
        // 股利、利息先入帳（它們會變成這個月可買股票的現金），再確認買入
        if (Number(f.div) > 0) await api.call('addTransaction', { requestId: reqDiv, tx: { type: '股息', date: f.date, dstAccount: item.dstAccount, dstSymbol: cashSym, dstQty: Number(f.div), amount: Number(f.div), fee: 0, tax: 0, relatedSymbol: sym, categoryId: divCat, note: `${ym} 持股信託現金股利` } });
        if (Number(f.int) > 0) await api.call('addTransaction', { requestId: reqInt, tx: { type: '收入', date: f.date, dstAccount: item.dstAccount, dstSymbol: cashSym, dstQty: Number(f.int), categoryId: intCat, note: `${ym} 持股信託存款利息` } });
        const note = `${ym} 員工持股信託：作業處理費與保管費 ${f.fee === '' ? 0 : f.fee}，分配 ${f.qty} 股；剩餘現金 ${f.leftover}，累計 ${Math.round((held + Number(f.qty)) * 10000) / 10000} 股`;
        const trade = { date: f.date, qty: f.qty, amount: r.amount, fee: f.fee === '' ? 0 : f.fee, tax: 0, cashQty: r.cashQty, settleDate: f.date, note };
        await api.call('confirmPending', { id: item.id, trade, requestId: api.newRequestId() });
        sheet.close(); removePendingLocal([item]); refreshInBackground(); toast('已確認入帳');
      } catch (err) {
        if (err.code === 'VALIDATION' && err.details && err.details.errors) err.details.errors.forEach((x) => showErr(x.field, x.message));
        else { banner.style.display = ''; mount(banner, errorText(err)); }
      }
    });
  } }, '確認入帳');
  const sheet = openSheet({ title: '確認' + (item.templateName || '持股信託買入'), dismissable: false, body, footer: [h('button', { class: 'btn', type: 'button', onclick: () => sheet.close() }, '取消'), save] });
}

/** 買入／賣出：填實際成交結果（成交日、股數、成交金額、手續費、稅款、實付／實收金額），交割日自動算出可覆寫 */
function openTradeConfirm(item) {
  const isBuy = item.type === '買入';
  const quote = (instrumentBySymbol(isBuy ? item.dstSymbol : item.srcSymbol) || {}).quote || 'TWD';
  const cashSym = isBuy ? item.srcSymbol : item.dstSymbol;
  const f = {
    date: item.date, qty: '', amount: '', fee: '', tax: '',
    cashQty: item.suggested ? String(item.suggested.amount) : (item.srcQty !== null && item.srcQty !== undefined ? String(item.srcQty) : ''),
    settleDate: '', settleTouched: false,
  };
  const { banner, fld, showErr, clearErr } = fieldHelpers();
  const num = (key) => h('input', { type: 'text', inputmode: 'decimal', value: f[key], oninput: (e) => { f[key] = e.target.value; } });
  const dateInput = h('input', { type: 'date', value: f.date, onchange: (e) => { f.date = e.target.value; } });
  const settleInput = h('input', { type: 'date', value: f.settleDate, onchange: (e) => { f.settleDate = e.target.value; f.settleTouched = true; } });

  const body = h('div', null, banner,
    item.suggested && item.suggested.reason ? h('div', { class: 'notice', style: { marginBottom: '12px' } }, `建議金額：${money(item.suggested.amount, item.srcSymbol)}（${item.suggested.reason}，你仍可以自行輸入其他金額）`) : null,
    fld('date', '實際成交日', dateInput),
    fld('qty', isBuy ? '成交股數' : '賣出股數', num('qty')),
    fld('amount', `成交金額（${quote}）`, num('amount')),
    fld('fee', `手續費（${quote}，選填）`, num('fee')),
    fld('tax', `稅款（${quote}，選填）`, num('tax')),
    fld('cashQty', isBuy ? `實付金額（${cashSym}）` : `實收金額（${cashSym}）`, num('cashQty')),
    fld('settleDate', '交割日（選填，留空自動算）', settleInput, '留空會依實際成交日＋證券帳戶設定自動算出'));

  const save = h('button', { class: 'btn btn-primary', type: 'button', 'data-testid': 'confirm-save', onclick: async (e) => {
    clearErr();
    const v = {
      qty: positiveNum(f.qty, '股數'), amount: positiveNum(f.amount, '成交金額'), fee: optMoney(f.fee, '手續費'), tax: optMoney(f.tax, '稅款'),
      cashQty: positiveNum(f.cashQty, isBuy ? '實付金額' : '實收金額'),
    };
    const bad = Object.keys(v).filter((k) => v[k].error);
    bad.forEach((k) => showErr(k, v[k].error));
    if (bad.length) return;
    await withBusy(e.currentTarget, async () => {
      try {
        const trade = { date: f.date, qty: v.qty.n, amount: v.amount.n, fee: v.fee.n, tax: v.tax.n, cashQty: v.cashQty.n };
        if (f.settleTouched && f.settleDate) trade.settleDate = f.settleDate;
        await api.call('confirmPending', { id: item.id, trade, requestId: api.newRequestId() });
        sheet.close(); removePendingLocal([item]); refreshInBackground(); toast('已確認入帳');
      } catch (err) {
        if (err.code === 'VALIDATION' && err.details && err.details.errors) err.details.errors.forEach((x) => showErr(x.field, x.message));
        else { banner.style.display = ''; mount(banner, errorText(err)); }
      }
    });
  } }, '確認入帳');
  const sheet = openSheet({ title: '確認' + (item.templateName || ''), dismissable: false, body, footer: [h('button', { class: 'btn', type: 'button', onclick: () => sheet.close() }, '取消'), save] });
}

/** 從起始月份開始每 step 個月，一年裡會落在哪幾個月（由小到大） */
function monthsOf(startDate, step) {
  const m0 = Number(String(startDate || '').slice(5, 7)) || 1;
  const out = [];
  for (let m = m0, i = 0; i < 12 / step; i++, m += step) out.push(((m - 1) % 12) + 1);
  return out.sort((a, b) => a - b);
}
function freqLabel(t) {
  const dayList = String(t.days || '').split(',').map((x) => x.trim()).filter(Boolean);
  const startDay = Number(String(t.startDate || '').slice(8, 10)) || '';
  if (t.freq === '每N天') return `每 ${t.days} 天${t.anchor === '實際日期' ? '（從實際付款日起算）' : ''}`;
  if (t.freq === '每N個月') {
    const n = Number(t.days) || 1;
    if (t.anchor === '實際日期') return `每 ${n} 個月（從實際付款日起算）`;
    // 一年整除的（2、3、4、6、12 個月）就把是哪幾個月寫出來，例如「每 6 個月（1、7 月）26號」
    return 12 % n === 0 ? `每 ${n} 個月（${monthsOf(t.startDate, n).join('、')} 月）${startDay}號` : `每 ${n} 個月・${startDay}號`;
  }
  if (t.freq === '每季') return `每季（${monthsOf(t.startDate, 3).join('、')} 月）${(dayList.length ? dayList : [startDay]).join('、')}號`;
  if (t.freq === '每年') {
    const m = Number(String(t.startDate || '').slice(5, 7)) || '';
    const ds = dayList.length ? dayList : [startDay];
    return ds.length === 1 ? `每年 ${m}/${ds[0]}` : `每年 ${m} 月 ${ds.join('、')}號`;
  }
  return `${t.freq}・${dayList.join('、')}號`;
}

// ---------- 各月預估（電費這種有季節的帳單）：「1月:2500、3月:670」 ----------
function parseME(s) {
  const out = {};
  String(s || '').split(/[,，、;；]/).forEach((part) => {
    const m = /^\s*(\d{1,2})\s*月?\s*[:：=]?\s*([\d.]+)\s*$/.exec(part);
    if (m && +m[1] >= 1 && +m[1] <= 12 && +m[2] > 0) out[+m[1]] = +m[2];
  });
  return out;
}
function formatME(obj) {
  return Object.keys(obj).map(Number).filter((m) => obj[m] > 0).sort((a, b) => a - b).map((m) => `${m}月:${obj[m]}`).join('、');
}

// ==================== 範本列表 ====================
function templateRow(t) {
  const n = t.active ? nextOf(t) : null;
  const a = amountOf(t);
  const seasonal = !!(t.monthEstimates && Object.keys(parseME(t.monthEstimates)).length);
  const nextTxt = n ? `下次 ${dateLabel(n.date, state.data.today)}${n.pending ? '（待確認）' : ''}${seasonal && !n.pending && n.amount !== null && n.amount !== undefined ? ` 約 ${money(n.amount, n.symbol)}` : ''}` : '';
  // 點整列＝編輯；右邊只留停用／啟用
  return h('div', { class: 'item', 'data-testid': 'recurring-item', 'data-name': t.name },
    h('div', { class: 'ico' }, icon('refresh')),
    h('button', { type: 'button', class: 'grow rec-row-main', 'aria-label': `編輯 ${t.name}`, 'data-testid': 'recurring-edit', onclick: () => openRecurringForm({ recurring: t }) },
      h('div', { class: 't' }, t.name, t.active ? '' : h('span', { class: 'badge warn', style: { marginLeft: '6px' } }, '已停用')),
      h('div', { class: 's' }, [freqLabel(t), t.mode, t.confirmTransferTo && accountById(t.confirmTransferTo) ? `確認後轉到 ${accountById(t.confirmTransferTo).name}` : ''].filter(Boolean).join(' · ')),
      h('div', { class: 's' }, [a.amount === null ? '金額每次不同' : ((t.type === '收入' || t.type === '股息') ? '+' : '') + money(a.amount, a.symbol) + (seasonal ? '（平均，各月不同）' : ''), nextTxt].filter(Boolean).join(' · '))),
    h('button', { class: 'btn btn-sm ' + (t.active ? 'btn-danger' : ''), onclick: () => {
      // 樂觀更新：先在本機切換，背景送出，失敗自動還原
      patchRow('setRecurringActive', { id: t.id, active: !t.active }, { list: 'recurring', idField: 'id', id: t.id, patch: { active: !t.active }, toast: t.active ? '已停用' : '已啟用' });
    } }, t.active ? '停用' : '啟用'),
    t.active ? null : h('button', { class: 'btn btn-sm btn-danger', 'data-testid': 'recurring-delete', style: { marginLeft: '6px' }, onclick: () => deleteTemplate(t) }, '刪除'));
}

/** 刪除停用中的範本（後端會擋已經產生過交易的範本） */
async function deleteTemplate(t) {
  const ok = await confirmDialog({ title: '刪除定期範本', message: `確定要刪除「${t.name}」嗎？刪除後無法復原。（產生過交易的範本不能刪，只能停用）`, confirmText: '刪除', danger: true });
  if (!ok) return;
  const list = state.data.recurring;
  const i = list.findIndex((x) => x.id === t.id);
  await write('deleteRecurring', { id: t.id, expectedUpdatedAt: t.updatedAt }, {
    toast: '已刪除',
    optimistic: () => { if (i < 0) return null; const [row] = list.splice(i, 1); return () => list.splice(i, 0, row); },
    failPrefix: '沒有刪除：',
  });
}

// ==================== 新增／編輯範本 ====================
/** 「確認後轉到」只給「收入＋提醒確認」用（要有「確認金額」這一步） */
function canTransferAfter(f) { return f.type === '收入' && f.mode === '提醒確認'; }

export function openRecurringForm({ recurring = null, onDone } = {}) {
  const d = state.data;
  const editing = !!recurring;
  const f = recurring ? {
    name: recurring.name, freq: recurring.freq, days: recurring.days, holiday: recurring.holiday || '順延',
    startDate: recurring.startDate, endDate: recurring.endDate || '', type: recurring.type, mode: recurring.mode,
    srcAccount: recurring.srcAccount || '', srcSymbol: recurring.srcSymbol || '', srcQty: recurring.srcQty !== null && recurring.srcQty !== undefined ? String(recurring.srcQty) : '',
    dstAccount: recurring.dstAccount || '', dstSymbol: recurring.dstSymbol || '', dstQty: recurring.dstQty !== null && recurring.dstQty !== undefined ? String(recurring.dstQty) : '',
    categoryId: recurring.categoryId || '', remindDays: String(recurring.remindDays ?? 1), settleDays: recurring.settleDays !== null && recurring.settleDays !== undefined ? String(recurring.settleDays) : '',
    note: recurring.note || '', anchor: recurring.anchor || '固定', confirmTransferTo: recurring.confirmTransferTo || '',
    me: parseME(recurring.monthEstimates), meOn: Object.keys(parseME(recurring.monthEstimates)).length > 0,
  } : {
    name: '', freq: '每月', days: '', holiday: '順延', startDate: d.today, endDate: '', type: '支出', mode: '自動入帳',
    srcAccount: '', srcSymbol: 'TWD', srcQty: '', dstAccount: '', dstSymbol: 'TWD', dstQty: '',
    categoryId: '', remindDays: '1', settleDays: '', note: '', anchor: '固定', confirmTransferTo: '', me: {}, meOn: false,
  };
  const { banner, fld, showErr, clearErr } = fieldHelpers();
  const accounts = d.accounts.filter((a) => a.active);
  const currencies = d.instruments.filter((i) => i.type === '法幣' && i.active);
  const investSymbols = d.instruments.filter((i) => i.type !== '法幣' && i.active);
  const loanAccounts = accounts.filter((a) => a.type === '貸款');

  const body = h('div');
  function accountSel(key, list, placeholder) {
    return h('select', { onchange: (e) => { f[key] = e.target.value; } },
      [placeholder ? h('option', { value: '' }, placeholder) : null].concat((list || accounts).map((a) => h('option', { value: a.id, selected: a.id === f[key] }, a.name))));
  }
  function symbolSel(key, list) {
    return h('select', { onchange: (e) => { f[key] = e.target.value; } }, (list || currencies).map((i) => h('option', { value: i.symbol, selected: i.symbol === f[key] }, i.symbol)));
  }
  function categorySel() {
    const wantType = f.type === '收入' ? '收入' : '支出';
    // 父分類在前、子分類跟在自己的父分類後面，「其他」一律最後
    const all = state.data.categories; // 每次都讀最新的：中途新增的分類也要選得到
    const parents = sortCategories(all.filter((c) => c.type === wantType && !c.parentId));
    const cats = [].concat(...parents.map((p) => [p].concat(sortCategories(all.filter((c) => c.parentId === p.id)))));
    return h('select', { onchange: (e) => {
      if (e.target.value !== '__newcat__') { f.categoryId = e.target.value; return; }
      e.target.value = f.categoryId || '';
      openCategoryForm({ type: wantType, onDone: (c) => { if (c) f.categoryId = c.id; draw(); } });
    } },
      [h('option', { value: '' }, '請選擇')].concat(cats.map((c) => h('option', { value: c.id, selected: c.id === f.categoryId }, categoryInfo(c.id).name)), h('option', { value: '__newcat__' }, '＋ 新增分類…')));
  }

  function draw() {
    const parts = [
      fld('name', '名稱', h('input', { type: 'text', maxlength: 40, value: f.name, oninput: (e) => { f.name = e.target.value; } })),
      fld('type', '類型', h('select', { onchange: (e) => { f.type = e.target.value; draw(); } }, TYPES.map((t) => h('option', { value: t, selected: t === f.type }, t)))),
      fld('mode', '執行方式', h('select', { onchange: (e) => { f.mode = e.target.value; draw(); } }, MODES.map((m) => h('option', { value: m, selected: m === f.mode }, m))), MODE_HINT[f.mode]),
      fld('freq', '頻率', h('select', { 'data-testid': 'recurring-freq', onchange: (e) => { f.freq = e.target.value; draw(); } }, FREQS.map((fr) => h('option', { value: fr, selected: fr === f.freq }, fr)))),
      fld('days', f.freq === '每週' ? '星期幾（0＝週日，可填多個，用逗號分隔）' : f.freq === '每N天' ? '每幾天一次（例如 31）' : f.freq === '每N個月' ? '每幾個月一次（例如 2＝兩個月一次、6＝半年一次）' : '執行日（可填多個，用逗號分隔，例如 6,16,26）', h('input', { type: 'text', inputmode: isInterval(f.freq) ? 'numeric' : 'text', value: f.days, 'data-testid': 'recurring-days', oninput: (e) => { f.days = e.target.value; } }),
        f.freq === '每N天' ? '第一次是「起始日」，之後每隔這麼多天一次，不管大小月'
          : f.freq === '每N個月' ? '第一次是「起始日」，之後每隔這麼多個月的同一天（例如起始日 1/29、每 6 個月 → 1/29、7/29）；遇到小月取月底' : null),
      isInterval(f.freq) ? fld('anchor', '下一次怎麼算', h('select', { 'data-testid': 'recurring-anchor', onchange: (e) => { f.anchor = e.target.value; if (f.anchor === '實際日期') f.mode = '提醒確認'; draw(); } },
        Object.keys(ANCHORS).map((k) => h('option', { value: k, selected: k === (f.anchor || '固定') }, ANCHORS[k]))),
        (f.anchor || '固定') === '實際日期' ? '到期產生「待確認」；還沒付就按「延後」，付了按確認並填實際日期，下一次從那天再算；這次不買就按「略過」，從略過那天再算。' : f.freq === '每N個月' ? '例如房租每半年 1/29 繳' : '例如 App 每 31 天扣款一次') : null,
      fld('holiday', '假日處理', h('select', { onchange: (e) => { f.holiday = e.target.value; } }, HOLIDAYS.map((hh) => h('option', { value: hh, selected: hh === f.holiday }, hh)))),
      fld('startDate', '起始日', h('input', { type: 'date', value: f.startDate, onchange: (e) => { f.startDate = e.target.value; } })),
      fld('endDate', '結束日（選填）', h('input', { type: 'date', value: f.endDate, onchange: (e) => { f.endDate = e.target.value; } })),
    ];

    if (f.type === '貸款還款') {
      parts.push(
        fld('dstAccount', '貸款帳戶', accountSel('dstAccount', loanAccounts, '請選擇')),
        fld('srcAccount', '扣款帳戶（選填，沒填就用貸款設定裡的預設扣款帳戶）', accountSel('srcAccount', accounts.filter((a) => ['銀行', '數位錢包', '現金'].includes(a.type)), '（不指定）')));
    } else if (f.type === '收入' || f.type === '支出' || f.type === '股息') {
      const isIncome = f.type === '收入' || f.type === '股息';
      parts.push(fld(isIncome ? 'dstAccount' : 'srcAccount', isIncome ? '入帳帳戶' : '付款帳戶', accountSel(isIncome ? 'dstAccount' : 'srcAccount', accounts, '請選擇')));
      parts.push(fld(isIncome ? 'dstSymbol' : 'srcSymbol', '幣別', symbolSel(isIncome ? 'dstSymbol' : 'srcSymbol')));
      if (f.type === '股息') {
        if (!investSymbols.some((i) => i.symbol === f.srcSymbol)) f.srcSymbol = '';
        parts.push(fld('srcSymbol', '這筆股息屬於哪個標的', h('select', { onchange: (e) => { f.srcSymbol = e.target.value; } },
          [h('option', { value: '' }, '請選擇')].concat(investSymbols.map((i) => h('option', { value: i.symbol, selected: i.symbol === f.srcSymbol }, `${i.symbol} ${i.name || ''}`)))),
          '台股／ETF 的現金股息系統會在除息日自動產生，不用設定範本；美股（複委託）這類沒有公開資料的才需要'));
      }
      parts.push(fld(isIncome ? 'dstQty' : 'srcQty', f.type === '股息' ? '預計金額（選填，留空等入帳時再填）' : '預計金額', h('input', { type: 'text', inputmode: 'decimal', value: isIncome ? f.dstQty : f.srcQty, oninput: (e) => { f[isIncome ? 'dstQty' : 'srcQty'] = e.target.value; } })));
      if (f.type === '收入' || f.type === '支出') parts.push(fld('categoryId', '分類', categorySel()));
      if (canTransferAfter(f)) {
        // 確認後轉到：利息這類「進帳後馬上轉到別的帳戶」的收入，確認金額時連帶記一筆同金額的轉帳
        const list = accounts.filter((a) => a.id === f.confirmTransferTo || ((!a.defaultSymbol || a.defaultSymbol === f.dstSymbol) && !['貸款', '應收', '應付'].includes(a.type)));
        parts.push(fld('confirmTransferTo', '確認後轉到（選填）', h('select', { 'data-testid': 'recurring-transfer-to', onchange: (e) => { f.confirmTransferTo = e.target.value; } },
          [h('option', { value: '' }, '（不轉）')].concat(list.map((a) => h('option', { value: a.id, selected: a.id === f.confirmTransferTo }, a.name)))),
        '例如利息：在待辦確認金額時，預設同時記一筆同金額的轉帳，從入帳帳戶轉到這個帳戶。確認當下可以取消「這次要轉帳」、改轉到別的帳戶或改日期。入帳帳戶就是這個帳戶的話不會轉。'));
      }
    } else if (f.type === '轉帳') {
      // 轉帳：轉出多少就轉入多少，金額和幣別只填一次
      parts.push(
        fld('srcAccount', '轉出帳戶', accountSel('srcAccount', accounts, '請選擇')),
        fld('dstAccount', '轉入帳戶', accountSel('dstAccount', accounts.filter((a) => a.id !== f.srcAccount), '請選擇')),
        fld('srcSymbol', '幣別', symbolSel('srcSymbol')),
        fld('srcQty', '金額', h('input', { type: 'text', inputmode: 'decimal', value: f.srcQty, 'data-testid': 'rec-transfer-amount', oninput: (e) => { f.srcQty = e.target.value; } })));
    } else if (f.type === '換匯') {
      parts.push(
        fld('srcAccount', '轉出／付款帳戶', accountSel('srcAccount', accounts, '請選擇')),
        fld('srcSymbol', '幣別', symbolSel('srcSymbol')),
        fld('srcQty', '金額', h('input', { type: 'text', inputmode: 'decimal', value: f.srcQty, oninput: (e) => { f.srcQty = e.target.value; } })),
        fld('dstAccount', '轉入／收款帳戶', accountSel('dstAccount', accounts.filter((a) => a.id !== f.srcAccount), '請選擇')),
        fld('dstSymbol', '幣別', symbolSel('dstSymbol')),
        fld('dstQty', '金額', h('input', { type: 'text', inputmode: 'decimal', value: f.dstQty, oninput: (e) => { f.dstQty = e.target.value; } })));
    } else if (f.type === '買入' || f.type === '賣出') {
      const isBuy = f.type === '買入';
      parts.push(
        fld(isBuy ? 'srcAccount' : 'dstAccount', isBuy ? '付款帳戶' : '收款帳戶', accountSel(isBuy ? 'srcAccount' : 'dstAccount', accounts, '請選擇')),
        fld(isBuy ? 'srcSymbol' : 'dstSymbol', '幣別', symbolSel(isBuy ? 'srcSymbol' : 'dstSymbol')),
        fld(isBuy ? 'dstAccount' : 'srcAccount', '證券帳戶', accountSel(isBuy ? 'dstAccount' : 'srcAccount', accounts.filter((a) => a.type === '證券' || a.type === '加密交易所'), '請選擇')),
        fld(isBuy ? 'dstSymbol' : 'srcSymbol', '標的', symbolSel(isBuy ? 'dstSymbol' : 'srcSymbol', investSymbols)),
        fld(isBuy ? 'srcQty' : 'dstQty', '預計投入金額', h('input', { type: 'text', inputmode: 'decimal', value: isBuy ? f.srcQty : f.dstQty, oninput: (e) => { f[isBuy ? 'srcQty' : 'dstQty'] = e.target.value; } })));
      if (f.mode === '券商定期定額' || f.mode === '手動下單') {
        parts.push(fld('remindDays', '資金備妥提醒（到期日前幾個營業日寄信）', h('input', { type: 'text', inputmode: 'numeric', value: f.remindDays, oninput: (e) => { f.remindDays = e.target.value; } })));
      }
      parts.push(fld('settleDays', '交割天數（選填，留空用預設值：券商定期定額＝0、手動下單＝證券帳戶設定）', h('input', { type: 'text', inputmode: 'numeric', value: f.settleDays, oninput: (e) => { f.settleDays = e.target.value; } })));
    }
    if (['收入', '支出', '轉帳'].includes(f.type)) {
      // 各月預估：電費這種夏天高、冬天低的帳單，每個月填大約多少；確認入帳時會自動改成實際金額（明年就是去年同期）
      const grid = f.meOn ? h('div', { class: 'rec-me-grid', 'data-testid': 'rec-me-grid' }, Array.from({ length: 12 }, (_, i) => i + 1).map((m) =>
        h('label', { class: 'rec-me-cell' }, h('span', { class: 'muted small' }, `${m} 月`),
          h('input', { type: 'text', inputmode: 'decimal', value: f.me[m] ? String(f.me[m]) : '', placeholder: '—', 'aria-label': `${m} 月預估`, 'data-month': m,
            oninput: (e) => { const v = Number(e.target.value.replace(/,/g, '')); if (e.target.value.trim() && v > 0) f.me[m] = v; else delete f.me[m]; } })))) : null;
      // 不用 fld()：fld 外層是 <label>，裡面再放勾選框和 12 個輸入框會變成巢狀 label
      parts.push(h('div', { class: 'field', 'data-testid': 'rec-me' }, h('span', { class: 'lbl' }, '每個月的金額不一樣嗎？'),
        h('label', { class: 'check' },
          h('input', { type: 'checkbox', checked: f.meOn, 'data-testid': 'rec-me-toggle', onchange: (e) => { f.meOn = e.target.checked; draw(); } }), '依月份填預估金額（例如電費夏天比較高）'),
        grid,
        f.meOn ? h('div', { class: 'muted small', style: { marginTop: '3px' } }, '只填會付款的月份就好（兩個月一期就填單月或雙月）。確認入帳時，那個月會自動改成實際付的金額，明年同一期就用它；沒填的月份用上面的「預計金額」。') : null));
    }
    parts.push(fld('note', '備註（選填）', h('input', { type: 'text', maxlength: 200, value: f.note, oninput: (e) => { f.note = e.target.value; } })));
    mount(body, banner, ...parts);
  }
  draw();

  const save = h('button', { class: 'btn btn-primary', type: 'button', 'data-testid': 'recurring-save', onclick: async (e) => {
    clearErr();
    await withBusy(e.currentTarget, async () => {
      try {
        const payload = { ...f, days: f.days.split(',').map((s) => s.trim()).filter(Boolean).map(Number), monthEstimates: f.meOn && ['收入', '支出', '轉帳'].includes(f.type) ? formatME(f.me) : '' };
        delete payload.me; delete payload.meOn;
        if (!canTransferAfter(payload)) payload.confirmTransferTo = ''; // 改了類型或執行方式：這個設定用不到，清掉
        if (payload.type === '轉帳') { payload.dstSymbol = payload.srcSymbol; payload.dstQty = payload.srcQty; }
        if (recurring) payload.id = recurring.id;
        const r = await api.call('upsertRecurring', { recurring: payload, expectedUpdatedAt: recurring ? recurring.updatedAt : undefined });
        sheet.close();
        revealId = r.recurring.id; collapsed.delete(GROUPS.find((g) => g.types.includes(r.recurring.type))?.key || ''); saveUI();
        mergeRow('recurring', 'id', r.recurring); refreshInBackground();
        if (onDone) await onDone();
        // 已經到期的那幾期存檔當下就產生了（不用等隔天早上的排程）：說一聲有幾筆、在哪裡
        const gen = r.generated || [], nPend = gen.filter((t) => t.status === '待確認').length, nDone = gen.length - nPend;
        const genText = [nPend ? `${nPend} 筆待確認（到「待辦」處理）` : '', nDone ? `${nDone} 筆已直接入帳` : ''].filter(Boolean).join('、');
        toast((editing ? '已儲存修改' : '已新增定期範本') + (genText ? `；已到期的部分產生了 ${genText}` : ''), gen.length > 1 ? { ms: 8000 } : {});
      } catch (err) {
        if (err.code === 'VALIDATION' && err.details && err.details.errors) err.details.errors.forEach((x) => showErr(x.field, x.message));
        else { banner.style.display = ''; mount(banner, errorText(err)); }
      }
    });
  } }, editing ? '儲存修改' : '新增');

  const sheet = openSheet({
    title: editing ? '編輯定期範本' : '新增定期範本', dismissable: false,
    body, footer: [h('button', { class: 'btn', type: 'button', onclick: () => sheet.close() }, '取消'), save],
  });
  return sheet;
}
