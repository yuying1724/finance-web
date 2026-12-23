import { h, mount, clear } from '../dom.js';
import { icon } from '../icons.js';
import { state, accountById, instrumentBySymbol } from '../store.js';
import * as api from '../api.js';
import { money, dateLabel, monthLabel, categoryInfo, amountClass, catIconStyle, shares } from '../fmt.js';
import { openSheet, confirmDialog, toast, errorText, loading } from '../ui.js';
import { openTxForm } from './txform.js';
import { write, applyTxLocal } from '../data.js';
import { installmentOf, installmentText, openSetInstallment, togglePayoff, toggleRemainder } from './installments.js';
import { mountSpending } from './spending.js';

// ---------- 共用：把一筆交易轉成畫面上的資訊 ----------
export function describe(t) {
  const src = accountById(t.srcAccount), dst = accountById(t.dstAccount);
  const an = (a, id) => (a ? a.name : id || '');
  const fx = t.fxSymbol && t.fxQty ? ' · ' + money(t.fxQty, t.fxSymbol, { noMask: true }) : '';
  const inst = t.type === '支出' ? installmentOf(t.id) : null;
  const note = (inst ? ' · 分 ' + inst.terms + ' 期' : '') + (t.merchant ? ' · ' + t.merchant : '') + fx + (t.note ? ' · ' + t.note : '');
  switch (t.type) {
    case '支出': {
      const c = categoryInfo(t.categoryId);
      return { icon: c.icon, color: c.color, title: c.name, sub: an(src, t.srcAccount) + note, text: '-' + money(t.srcQty, t.srcSymbol, { plain: false }), kind: '' };
    }
    case '收入': {
      const c = categoryInfo(t.categoryId);
      return { icon: c.icon, color: c.color, title: c.name, sub: an(dst, t.dstAccount) + note, text: '+' + money(t.dstQty, t.dstSymbol), kind: 'pos' };
    }
    case '退款': {
      const c = categoryInfo(t.categoryId);
      return { icon: 'undo', color: c.color, title: '退款 · ' + c.short, sub: an(dst, t.dstAccount) + note, text: '+' + money(t.dstQty, t.dstSymbol), kind: '' };
    }
    case '轉帳':
      return { icon: 'transfer', title: '轉帳', sub: `${an(src, t.srcAccount)} → ${an(dst, t.dstAccount)}` + note, text: money(t.srcQty, t.srcSymbol), kind: 'mute' };
    case '換匯': {
      const rate = t.srcQty && t.dstQty ? rateText(t) : '';
      return { icon: 'exchange', title: `換匯 ${t.srcSymbol} → ${t.dstSymbol}`, sub: `${an(src, t.srcAccount)} → ${an(dst, t.dstAccount)}${rate ? ' · ' + rate : ''}` + note, text: money(t.dstQty, t.dstSymbol), kind: 'mute' };
    }
    case '調整': {
      const up = !!t.dstAccount;
      return { icon: 'sliders', title: '餘額調整', sub: an(up ? dst : src, up ? t.dstAccount : t.srcAccount) + note,
        text: (up ? '+' : '-') + money(up ? t.dstQty : t.srcQty, up ? t.dstSymbol : t.srcSymbol), kind: 'mute' };
    }
    // 投資：標題帶標的名稱與股數，金額是實際進出的錢（股數跟著「隱藏金額」遮住）
    case '買入':
      return { icon: 'arrowDownCircle', title: `買入 ${symName(t.dstSymbol)}`, sub: `${shares(t.dstQty, { symbol: t.dstSymbol, mask: true })} · ${an(src, t.srcAccount)} → ${an(dst, t.dstAccount)}` + note,
        text: '-' + money(t.srcQty, t.srcSymbol), kind: '' };
    case '賣出':
      return { icon: 'arrowUpCircle', title: `賣出 ${symName(t.srcSymbol)}`, sub: `${shares(t.srcQty, { symbol: t.srcSymbol, mask: true })} · ${an(src, t.srcAccount)} → ${an(dst, t.dstAccount)}` + note,
        text: '+' + money(t.dstQty, t.dstSymbol), kind: 'mute' };
    case '股息': {
      const stock = t.dstSymbol && instrumentBySymbol(t.dstSymbol) && instrumentBySymbol(t.dstSymbol).type !== '法幣';
      return { icon: 'coin', title: `股息 · ${symName(t.relatedSymbol || t.dstSymbol)}`, sub: an(dst, t.dstAccount) + note,
        text: stock ? '+' + shares(t.dstQty, { symbol: t.dstSymbol, mask: true }) : '+' + money(t.dstQty, t.dstSymbol), kind: 'pos' };
    }
    case '股數調整': {
      const up = !!t.dstAccount;
      return { icon: 'sliders', title: `股數調整 ${symName(up ? t.dstSymbol : t.srcSymbol)}`, sub: an(up ? dst : src, up ? t.dstAccount : t.srcAccount) + note,
        text: (up ? '+' : '-') + shares(up ? t.dstQty : t.srcQty, { symbol: up ? t.dstSymbol : t.srcSymbol, mask: true }), kind: 'mute' };
    }
    default:
      return { icon: 'dots', title: t.type, sub: note.slice(3), text: '', kind: 'mute' };
  }
}

function symName(sym) { const i = sym && instrumentBySymbol(sym); return i && i.name && i.name !== sym ? `${i.name}（${sym}）` : sym || ''; }

function rateText(t) {
  // 匯率 = 以台幣（或較大單位）表示的價格；只在其中一邊是 TWD 時顯示「1 外幣 = x TWD」
  const twdSide = t.srcSymbol === 'TWD' ? 'src' : t.dstSymbol === 'TWD' ? 'dst' : '';
  if (!twdSide) return '';
  const twd = twdSide === 'src' ? t.srcQty : t.dstQty, fx = twdSide === 'src' ? t.dstQty : t.srcQty, fxSym = twdSide === 'src' ? t.dstSymbol : t.srcSymbol;
  return `1 ${fxSym} ≈ ${FinMoney.format(twd / fx, 3, { trim: true })} TWD`;
}

/**
 * 拆帳（一次付款拆成好幾個分類）、混合付款（一次消費用好幾個帳戶付）：同一個 groupId、同一天、狀態與幣別一樣的 2 筆以上，在清單上合成一列。
 * 每一筆是「支出」，或是「幫別人代墊」（從同一個帳戶轉帳到應收帳戶），而且至少要有一筆支出。
 * 轉帳手續費（手續費那筆有 relatedTxId）、貸款還款這類群組不會被合併。
 */
export const isAdvanceLeg = (x) => x.type === '轉帳' && (accountById(x.dstAccount) || {}).type === '應收';
function collapseSplits(items) {
  const byGroup = new Map();
  items.forEach((t) => { if (t.groupId) { if (!byGroup.has(t.groupId)) byGroup.set(t.groupId, []); byGroup.get(t.groupId).push(t); } });
  const isSplit = (legs) => legs.length >= 2 && legs.some((x) => x.type === '支出')
    && legs.every((x) => (x.type === '支出' || isAdvanceLeg(x)) && !x.relatedTxId && x.date === legs[0].date && x.status === legs[0].status && x.srcSymbol === legs[0].srcSymbol);
  const done = new Set();
  const out = [];
  items.forEach((t) => {
    const legs = t.groupId ? byGroup.get(t.groupId) : null;
    if (!legs || !isSplit(legs)) { out.push(t); return; }
    if (done.has(t.groupId)) return;
    done.add(t.groupId);
    legs.sort((x, y) => (x.id < y.id ? -1 : x.id > y.id ? 1 : 0)); // 照建立順序：第一筆（groupId）是主要付款帳戶
    const total = legs.reduce((sum, x) => sum + (Number(x.srcQty) || 0), 0);
    const advance = legs.filter(isAdvanceLeg).reduce((sum, x) => sum + (Number(x.srcQty) || 0), 0);
    // 各付款帳戶付了多少（第一筆的帳戶是主要付款帳戶）
    const pays = [];
    legs.forEach((x) => { let p = pays.find((y) => y.account === x.srcAccount); if (!p) pays.push(p = { account: x.srcAccount, amount: 0 }); p.amount += Number(x.srcQty) || 0; });
    // 分類（自己的消費）有幾種
    const catN = new Set(legs.filter((x) => x.type === '支出').map((x) => x.categoryId)).size;
    out.push({ __split: true, id: t.groupId, groupId: t.groupId, date: t.date, status: t.status, srcAccount: legs[0].srcAccount, srcSymbol: t.srcSymbol, merchant: legs.find((x) => x.merchant)?.merchant || '', total, advance, legs, pays, catN });
  });
  return out;
}

const acctName = (id) => (accountById(id) || {}).name || id;
function splitBadge(g) {
  const parts = [];
  if (g.advance) parts.push('含代墊'); else if (g.catN > 1) parts.push(`拆 ${g.catN} 類`);
  if (g.pays.length > 1) parts.push('混合付款');
  return parts.join('・') || '拆帳';
}
function splitRow(g) {
  // 自己的分類在前、代墊在後（同一個分類、不同付款帳戶的只列一次）
  const seen = new Set(), names = [];
  g.legs.filter((x) => !isAdvanceLeg(x)).forEach((x) => { if (!seen.has(x.categoryId)) { seen.add(x.categoryId); names.push(categoryInfo(x.categoryId).short); } });
  if (g.advance) names.push('代墊 ' + money(g.advance, g.srcSymbol));
  const accts = g.pays.map((p) => acctName(p.account)).join('＋');
  const badge = splitBadge(g);
  return h('button', { class: 'item' + (g.status === '作廢' ? ' voided' : ''), 'data-testid': 'split-row', onclick: () => openSplitDetail(g) },
    h('div', { class: 'ico' }, icon('list')),
    h('div', { class: 'grow' }, h('div', { class: 't' }, g.merchant || '拆帳', h('span', { class: 'badge', style: { marginLeft: '6px' } }, badge), g.status !== '有效' ? h('span', { class: 'badge warn', style: { marginLeft: '6px' } }, g.status) : null),
      h('div', { class: 's' }, `${accts} · ${names.join('、')}`)),
    h('div', { class: amountClass('') }, '-' + money(g.total, g.srcSymbol)));
}

/** 拆帳詳情：列出各分類（點進去可以單筆編輯），可以整筆作廢／還原 */
function openSplitDetail(g) {
  const multi = g.pays.length > 1;
  const list = h('ul', { class: 'list' }, g.legs.filter((x) => !isAdvanceLeg(x)).concat(g.legs.filter(isAdvanceLeg)).map((x) => {
    const adv = isAdvanceLeg(x), c = categoryInfo(x.categoryId);
    return h('li', null, h('button', { class: 'item', 'data-testid': adv ? 'split-leg-adv' : 'split-leg', onclick: () => { sheet.close(); setTimeout(() => openTxDetail(x), 0); } },
      h('div', { class: 'ico', style: adv ? null : catIconStyle(c.color) }, icon(adv ? 'arrowDownCircle' : c.icon)),
      h('div', { class: 'grow' }, h('div', { class: 't' }, adv ? `幫別人代墊 → ${acctName(x.dstAccount)}` : c.name),
        multi || x.note ? h('div', { class: 's' }, [multi ? acctName(x.srcAccount) + ' 付' : '', x.note].filter(Boolean).join(' · ')) : null),
      h('div', { class: amountClass(adv ? 'mute' : '') }, (adv ? '' : '-') + money(x.srcQty, x.srcSymbol, { noMask: true }))));
  }));
  const rows = [['日期', dateLabel(g.date, state.data.today)], ['付款帳戶', multi ? g.pays.map((p) => `${acctName(p.account)} ${money(p.amount, g.srcSymbol, { noMask: true })}`).join('、') : acctName(g.srcAccount)]];
  if (g.merchant) rows.push(['商家', g.merchant]);
  if (g.advance) rows.push(['自己的消費', money(g.total - g.advance, g.srcSymbol, { noMask: true })], ['幫別人代墊', money(g.advance, g.srcSymbol, { noMask: true }) + '（不算支出，對方還錢時到代墊帳戶按「收回」）']);
  const dl = h('dl', { class: 'kv' }, rows.map(([k, v]) => [h('dt', null, k), h('dd', null, v)]));
  const actions = h('div', { class: 'row-flex wrap', style: { marginTop: '16px' } });
  const sheet = openSheet({ title: (g.merchant || '拆帳') + `（${splitBadge(g)}）`, body: h('div', { 'data-testid': 'split-detail' },
    h('div', { class: 'center', style: { margin: '-4px 0 12px' } }, h('div', { class: amountClass(''), style: { fontSize: '26px' } }, '-' + money(g.total, g.srcSymbol, { noMask: true }))),
    dl, h('div', { class: 'muted small', style: { margin: '10px 0 2px' } }, '點一行可以單獨修改金額或分類（改了總額會跟著變）；要改日期請按下面的「改日期」，每一行會一起改'), list, actions) });
  const toVoid = g.status === '有效' || g.status === '待確認';
  // 改日期：同一筆消費的每一行一起改（一行一行改會變成不同天、在清單上拆開）
  if (toVoid) actions.appendChild(h('button', { class: 'btn btn-sm', type: 'button', 'data-testid': 'split-date', onclick: () => { sheet.close(); setTimeout(() => openSplitDate(g), 0); } }, '改日期'));
  actions.appendChild(h('button', { class: 'btn btn-sm ' + (toVoid ? 'btn-danger' : 'btn-primary'), 'data-testid': 'split-void', onclick: async () => {
    if (toVoid && !(await confirmDialog({ title: '整筆作廢？', message: `${g.legs.length} 行會一起作廢${g.advance ? '（包含代墊）' : ''}，之後可以在交易清單「顯示已作廢」中還原。`, confirmText: '作廢', danger: true }))) return;
    sheet.close();
    const first = g.legs[0];
    const r = await write(toVoid ? 'voidTransaction' : 'restoreTransaction', { id: first.id, expectedUpdatedAt: first.updatedAt, wholeGroup: true }, {
      optimistic: () => { // 每一行各自套用（代墊那行是轉帳，不能當成支出算）
        const undos = g.legs.map((x) => applyTxLocal(Object.assign({}, x, { status: toVoid ? '作廢' : '有效' }), x));
        return () => undos.reverse().forEach((u) => { if (u) u(); });
      }, failPrefix: '操作失敗，已還原：' });
    if (r) toast(toVoid ? '已整筆作廢' : '已整筆還原');
  } }, toVoid ? '整筆作廢' : '整筆還原'));
}

/** 拆帳／混合付款整筆改日期 */
function openSplitDate(g) {
  const input = h('input', { type: 'date', value: g.date, 'aria-label': '新的日期', 'data-testid': 'split-date-input' });
  const save = h('button', { class: 'btn btn-primary', type: 'button', 'data-testid': 'split-date-save', onclick: async () => {
    const date = input.value;
    if (!date) { toast('請選日期', { kind: 'bad' }); return; }
    if (date === g.date) { sheet.close(); return; }
    sheet.close();
    const first = g.legs[0];
    const r = await write('setGroupDate', { id: first.id, expectedUpdatedAt: first.updatedAt, date }, {
      optimistic: () => {
        const undos = g.legs.map((x) => applyTxLocal(Object.assign({}, x, { date }), x));
        return () => undos.reverse().forEach((u) => { if (u) u(); });
      }, failPrefix: '改日期失敗，已還原：' });
    if (r) toast(`已改成 ${date}（${g.legs.length} 行一起改）` + (r.warnings && r.warnings.length ? '；' + r.warnings[0] : ''));
  } }, '儲存');
  const sheet = openSheet({
    title: '改日期',
    body: h('div', { 'data-testid': 'split-date-sheet' },
      h('div', { class: 'notice', style: { marginBottom: '12px' } }, `${g.merchant || '拆帳'}　${money(g.total, g.srcSymbol, { noMask: true })}：${g.legs.length} 行會一起改成同一天`),
      h('label', { class: 'field' }, h('span', { class: 'lbl' }, '日期'), input)),
    footer: [h('button', { class: 'btn', type: 'button', onclick: () => sheet.close() }, '取消'), save],
  });
}

export function txRow(t) {
  if (t.__split) return splitRow(t);
  const d = describe(t);
  return h('button', { class: 'item' + (t.status === '作廢' ? ' voided' : ''), onclick: () => openTxDetail(t) },
    h('div', { class: 'ico', style: d.color ? catIconStyle(d.color) : null }, icon(d.icon)),
    h('div', { class: 'grow' }, h('div', { class: 't' }, d.title, t.status !== '有效' ? h('span', { class: 'badge warn', style: { marginLeft: '6px' } }, t.status) : null), h('div', { class: 's' }, d.sub)),
    h('div', { class: amountClass(d.kind) }, d.text));
}

export function groupRows(items) {
  const groups = [];
  for (const t of collapseSplits(items)) {
    let g = groups[groups.length - 1];
    if (!g || g.date !== t.date) { g = { date: t.date, label: dateLabel(t.date, state.data.today), items: [] }; groups.push(g); }
    g.items.push(t);
  }
  return groups;
}

// ---------- 交易詳情 ----------
export function openTxDetail(t) {
  const d = describe(t);
  const src = accountById(t.srcAccount), dst = accountById(t.dstAccount);
  const rows = [['日期', dateLabel(t.date, state.data.today)], ['類型', t.type + (t.status !== '有效' ? `（${t.status}）` : '')]];
  if (t.srcAccount) rows.push([t.type === '調整' ? '調少' : '轉出／付款', `${src ? src.name : t.srcAccount}　${money(t.srcQty, t.srcSymbol, { noMask: true })}`]);
  if (t.dstAccount) rows.push([t.type === '調整' ? '調多' : '轉入／入帳', `${dst ? dst.name : t.dstAccount}　${money(t.dstQty, t.dstSymbol, { noMask: true })}`]);
  if (t.categoryId && t.type !== '調整') rows.push(['分類', categoryInfo(t.categoryId).name]);
  if (t.merchant) rows.push(['商家', t.merchant]);
  if ((t.type === '支出' || t.type === '退款') && t.settleDate && t.settleDate !== t.date) rows.push(['信用卡入帳日', dateLabel(t.settleDate, state.data.today) + '（帳單依入帳日分期）']);
  if (t.fxSymbol && t.fxQty) rows.push(['原幣金額', money(t.fxQty, t.fxSymbol, { noMask: true })]);
  if (t.tags) rows.push(['標籤', h('span', null, String(t.tags).split(',').map((x) => h('span', { class: 'badge', style: { marginRight: '4px' } }, x)))]);
  if (t.note) rows.push(['備註', t.note]);
  const inst = t.type === '支出' ? installmentOf(t.id) : null;
  if (inst) rows.push(['分期', installmentText(inst)]);
  rows.push(['編號', t.id], ['更新時間', t.updatedAt]);
  const dl = h('dl', { class: 'kv' }, rows.map(([k, v]) => [h('dt', null, k), h('dd', null, v)]));

  const sheet = openSheet({ title: d.title, body: h('div', null, h('div', { class: 'center', style: { margin: '-4px 0 12px' } }, h('div', { class: amountClass(d.kind), style: { fontSize: '26px' } }, d.text)), dl) });
  const btn = (label, cls, fn) => h('button', { class: 'btn btn-sm ' + cls, onclick: fn }, label);
  const actions = h('div', { class: 'row-flex wrap', style: { marginTop: '16px' } });
  if (t.status === '有效' || t.status === '待確認') {
    actions.appendChild(btn('編輯', '', () => { sheet.close(); setTimeout(() => openTxForm({ tx: t }), 0); }));
    if (t.type === '支出') actions.appendChild(btn('退款', '', () => { sheet.close(); setTimeout(() => openTxForm({ preset: { type: '退款', related: t } }), 0); }));
    if (t.type === '支出' && t.status === '有效' && src && src.type === '信用卡') {
      if (!inst) actions.appendChild(btn('設為分期', '', () => { sheet.close(); setTimeout(() => openSetInstallment(t), 0); }));
      else if (inst.status !== '已完成') {
        actions.appendChild(btn(inst.payoffDate ? '取消提前清償' : '提前清償', '', () => { sheet.close(); setTimeout(() => togglePayoff(inst), 0); }));
        if (inst.total % inst.terms) actions.appendChild(btn(`零頭改放${(inst.remainderOn || '首期') === '首期' ? '末期' : '首期'}`, '', () => { sheet.close(); setTimeout(() => toggleRemainder(inst), 0); }));
      }
    }
    actions.appendChild(btn('作廢', 'btn-danger', async (e) => {
      const button = e.currentTarget; // 事件結束後 currentTarget 會變成 null，要先存起來
      if (!(await confirmDialog({ title: '作廢這筆交易？', message: '作廢後不會計入餘額與報表，之後可以在交易清單「顯示已作廢」中還原。', confirmText: '作廢', danger: true }))) return;
      await mutate(button, 'voidTransaction', t, sheet, '已作廢');
    }));
  } else if (t.status === '作廢') {
    actions.appendChild(btn('還原', 'btn-primary', (e) => mutate(e.currentTarget, 'restoreTransaction', t, sheet, '已還原')));
  }
  sheet.el.appendChild(actions);
}

// 作廢／還原：關視窗、先在本機把這筆的影響加回或扣掉（樂觀更新），背景送出；失敗自動還原並提示
async function mutate(button, action, t, sheet, doneText) {
  sheet.close();
  const next = Object.assign({}, t, { status: action === 'voidTransaction' ? '作廢' : '有效' });
  const r = await write(action, { id: t.id, expectedUpdatedAt: t.updatedAt }, {
    optimistic: () => applyTxLocal(next, t),
    retry: () => mutate(button, action, t, { close() {} }, doneText),
    failPrefix: '操作失敗，已還原：',
  });
  // 「確認後轉到」連帶的轉帳會跟著那筆收入一起作廢／還原（後端回傳 txs），提示一下；清單等背景重新整理就會更新
  if (r) toast(doneText + (r.txs && r.txs.length > 1 ? '（連帶的轉帳也一起' + (action === 'voidTransaction' ? '作廢' : '還原') + '）' : ''));
}

// ---------- 篩選結果的合計 ----------
/** 後端 listTransactions 的 totals → 畫面；各幣別一塊、不換算成台幣 */
function totalsBox(t) {
  const cell = (k, v, id, cls) => h('div', { class: 'stat' }, h('div', { class: 'k' }, k), h('div', { class: 'v ' + (cls || ''), 'data-testid': id }, v));
  const flow = t.incomeCount + t.expenseCount + t.offsetCount > 0;
  const blocks = t.currencies.map((c) => {
    const hasFlow = c.income !== 0 || c.expense !== 0 || c.offset !== 0;
    return h('div', { class: 'ft-cur', 'data-testid': 'ft-cur', 'data-symbol': c.symbol },
      t.currencies.length > 1 ? h('div', { class: 'ft-sym muted small' }, c.symbol) : null,
      hasFlow ? h('div', { class: 'stats' }, cell('收入合計', money(c.income, c.symbol), 'ft-income', c.income > 0 ? 'amt-pos' : ''), cell('支出合計', money(c.expense, c.symbol), 'ft-expense'),
        cell('淨額', money(c.net, c.symbol, { sign: true }), 'ft-net', c.net > 0 ? 'amt-pos' : '')) : null,
      c.offset ? h('div', { class: 'muted small', 'data-testid': 'ft-offset' }, `支出已扣掉退款／回饋 ${money(c.offset, c.symbol)}`) : null,
      c.transfer ? h('div', { class: 'muted small', 'data-testid': 'ft-transfer' }, `轉帳 ${money(c.transfer, c.symbol)}（不算收支）`) : null);
  });
  const parts = [];
  if (flow) parts.push(`收入 ${t.incomeCount} 筆`, `支出 ${t.expenseCount} 筆`);
  if (t.offsetCount) parts.push(`退款／回饋 ${t.offsetCount} 筆`);
  if (t.transferCount) parts.push(`轉帳 ${t.transferCount} 筆`);
  if (t.other) parts.push(`其他 ${t.other} 筆（換匯、投資、調整，不算收支）`);
  if (t.excluded) parts.push(`未計入 ${t.excluded} 筆（待確認、作廢等）`);
  return h('div', { class: 'ft', 'data-testid': 'filter-totals' },
    h('div', { class: 'ft-head' }, h('b', null, '篩選合計'), h('span', { 'data-testid': 'ft-count' }, `共 ${t.count} 筆`)),
    blocks, h('div', { class: 'muted small', 'data-testid': 'ft-counts' }, parts.join('・')));
}

// ---------- 交易清單 ----------
const S = { view: 'list', ym: null, filters: { type: '', accountId: '', categoryId: '', q: '', includeVoid: false }, seq: 0, timer: null, load: () => {} /* 目前畫面的查詢 */, acctParam: null, sum: null /* 月份統計 { ym, sum, v }：v＝查的時候的資料版本 */, cache: null /* 上一次的查詢結果 { key, list, sum }：重畫時先顯示，避免每次都閃「載入中…」 */ };

// 交易分頁上方切換「明細｜圖表」（#/tx 與 #/tx?view=chart），兩邊共用月份
function viewSeg() {
  return h('div', { class: 'seg', style: { maxWidth: '240px', marginLeft: 'auto' }, 'data-testid': 'tx-view' },
    [['list', '明細'], ['chart', '圖表']].map(([v, t]) => h('button', { type: 'button', class: S.view === v ? 'on' : '', 'data-view': v,
      onclick: () => { if (S.view !== v) location.hash = v === 'chart' ? '#/tx?view=chart' : '#/tx'; } }, t)));
}

export function renderTransactions(root, route) {
  const d = state.data;
  if (!S.ym) S.ym = d.today.slice(0, 7);
  if (route.params.acct !== undefined && route.params.acct !== S.acctParam) { S.acctParam = route.params.acct; S.filters.accountId = route.params.acct || ''; }
  S.view = route.params.view === 'chart' ? 'chart' : 'list';
  if (S.view === 'chart') {
    const box = h('div', { class: 'card' });
    mount(root, h('div', { class: 'page-head' }, h('h1', null, '交易'), viewSeg()), box);
    mountSpending(box, {
      ym: S.ym,
      onMonth: (ym) => { S.ym = ym; },
      onShowList: (ym, categoryId) => { S.ym = ym; S.filters = { type: '', accountId: '', categoryId: categoryId || '', q: '', includeVoid: false }; location.hash = '#/tx'; },
    });
    return;
  }

  const summaryBox = h('div', { class: 'stats', style: { marginTop: '8px' } });
  const investBox = h('a', { class: 'iv-line', href: '#/invest/report', 'data-testid': 'tx-invest', style: { display: 'none' } });
  const listBox = h('div', null);
  const monthLabelEl = h('div', { class: 'm' }, monthLabel(S.ym));

  const shiftMonth = (n) => { S.ym = FinDates.addMonths(S.ym, n); monthLabelEl.textContent = monthLabel(S.ym); load(); };

  const typeSel = h('select', { 'aria-label': '類型', onchange: (e) => { S.filters.type = e.target.value; fillCats(); load(); } },
    h('option', { value: '' }, '全部類型'), h('option', { value: '投資', selected: S.filters.type === '投資' }, '投資'),
    d.enabledTxTypes.map((t) => h('option', { value: t, selected: S.filters.type === t }, t)));
  const acctSel = h('select', { 'aria-label': '帳戶', onchange: (e) => { S.filters.accountId = e.target.value; load(); } },
    h('option', { value: '' }, '全部帳戶'), d.accounts.map((a) => h('option', { value: a.id, selected: S.filters.accountId === a.id }, a.name + (a.active ? '' : '（停用）'))));
  // 分類選單跟著「類型」走：支出／退款只列支出分類、收入只列收入分類、全部類型就分兩組；轉帳、投資這些沒有分類的類型不能選
  const catSel = h('select', { 'aria-label': '分類', 'data-testid': 'tx-cat-filter', onchange: (e) => { S.filters.categoryId = e.target.value; load(); } });
  const catOpts = (kind) => {
    const out = [];
    d.categories.filter((c) => !c.parentId && c.type === kind).forEach((p) => {
      out.push(h('option', { value: p.id }, p.name));
      d.categories.filter((c) => c.parentId === p.id).forEach((c) => out.push(h('option', { value: c.id }, `　${c.name}`)));
    });
    return out;
  };
  /** 這個類型用哪一種分類：'支出'／'收入'；'' ＝全部類型（兩種都列）；null ＝這個類型沒有分類 */
  const catKindOf = (type) => (!type ? '' : type === '支出' || type === '退款' ? '支出' : type === '收入' ? '收入' : null);
  function fillCats() {
    const kind = catKindOf(S.filters.type);
    const cur = d.categories.find((c) => c.id === S.filters.categoryId);
    if (S.filters.categoryId && (kind === null || !cur || (kind && cur.type !== kind))) S.filters.categoryId = ''; // 原本選的分類不屬於這個類型：回到全部
    catSel.disabled = kind === null;
    if (kind === null) mount(catSel, h('option', { value: '' }, '（這個類型沒有分類）'));
    else if (kind) mount(catSel, h('option', { value: '' }, `全部${kind}分類`), catOpts(kind));
    else mount(catSel, h('option', { value: '' }, '全部分類'), h('optgroup', { label: '支出' }, catOpts('支出')), h('optgroup', { label: '收入' }, catOpts('收入')));
    catSel.value = S.filters.categoryId;
  }
  fillCats();
  const search = h('input', { type: 'search', placeholder: '搜尋', value: S.filters.q, 'aria-label': '搜尋',
    // 關鍵字馬上記下來，只有查詢延後；延後的查詢用「目前畫面」的 load（中間重畫過的話，舊畫面的 load 會把結果畫到看不到的地方）
    oninput: (e) => { S.filters.q = e.target.value; clearTimeout(S.timer); S.timer = setTimeout(() => S.load(), 250); } });
  const voidToggle = h('label', { class: 'check small muted full' }, h('input', { type: 'checkbox', checked: S.filters.includeVoid, onchange: (e) => { S.filters.includeVoid = e.target.checked; load(); } }), '顯示已作廢的交易');

  mount(root,
    h('div', { class: 'page-head' }, h('h1', null, '交易'), viewSeg()),
    h('div', { class: 'card' },
      h('div', { class: 'month-nav' },
        h('button', { class: 'icon-btn', 'aria-label': '上個月', onclick: () => shiftMonth(-1) }, icon('left')), monthLabelEl,
        h('button', { class: 'icon-btn', 'aria-label': '下個月', onclick: () => shiftMonth(1) }, icon('right'))),
      summaryBox, investBox,
      h('div', { class: 'filters' }, typeSel, acctSel, catSel, search, voidToggle)),
    h('div', { class: 'card', style: { marginTop: '12px' } }, listBox));

  // 月份統計：還沒有這個月的數字就先顯示「…」，不能把別的月份的數字掛在這個月底下
  function renderSum() {
      const has = S.sum && S.sum.ym === S.ym, sum = has ? S.sum.sum : null;
      summaryBox.classList.toggle('is-stale', !has || S.sum.v !== api.writes.version || state.pendingWrites > 0);
      if (!has) {
        investBox.style.display = 'none';
        mount(summaryBox, ['收入', '支出', '結餘'].map((k) => h('div', { class: 'stat' }, h('div', { class: 'k' }, k), h('div', { class: 'v' }, '…'))));
        return;
      }
      const m = (k, v, kind) => h('div', { class: 'stat' }, h('div', { class: 'k' }, k), h('div', { class: 'v ' + (kind === 'pos' ? 'amt-pos' : '') }, v));
      mount(summaryBox, m('收入', money(sum.income, sum.base), 'pos'), m('支出', money(sum.expense, sum.base)), m('結餘', money(sum.net, sum.base, { sign: true }), sum.net > 0 ? 'pos' : ''));
      // 投資另一行：不算進上面的收入／結餘；點了到投資報表
      investBox.style.display = sum.invest ? '' : 'none';
      if (sum.invest) {
        const iv = sum.invest, w = (n) => money(n, sum.base, { sign: n !== 0, whole: true });
        const c = (n) => (n > 0 ? 'amt-pos' : n < 0 ? 'amt-neg' : '');
        mount(investBox,
          h('div', { class: 'iv-row' }, h('span', { class: 'iv-k' }, '投資損益'), h('b', { class: 'iv-total ' + c(iv.total), 'data-testid': 'tx-invest-total' }, w(iv.total))),
          h('div', { class: 'iv-sub muted small' }, `未實現 ${w(iv.unrealizedChange)}　已實現 ${w(iv.realized)}　股息 ${money(iv.dividends, sum.base, { whole: true })}`),
          h('div', { class: 'iv-sub muted small', 'data-testid': 'tx-invest-flow' }, `買入 ${money(iv.buys, sum.base, { whole: true })}　賣出入帳 ${money(iv.sells, sum.base, { whole: true })}`));
      }
  }

  function render(list) {
      renderSum();
      listBox.classList.toggle('is-stale', S.cache.v !== api.writes.version || state.pendingWrites > 0);
      clear(listBox);
      if (S.filters.q.trim()) listBox.appendChild(h('div', { class: 'muted small', style: { padding: '8px 2px 2px' }, 'data-testid': 'search-scope' }, `搜尋「${S.filters.q.trim()}」：全部期間共 ${list.total} 筆`));
      if (!list.items.length) {
        listBox.appendChild(h('div', { class: 'empty' }, h('div', { class: 'big' }, icon('list')), S.filters.q || S.filters.type || S.filters.accountId || S.filters.categoryId ? '沒有符合條件的交易' : '這個月還沒有交易'));
        return;
      }
      // 有篩選時才顯示合計（沒篩選時上面已經有整個月的統計）；舊版後端沒有 totals 就不顯示
      const f = S.filters;
      if (list.totals && (f.type || f.accountId || f.categoryId || f.q.trim())) listBox.appendChild(totalsBox(list.totals));
      for (const g of groupRows(list.items)) {
        listBox.appendChild(h('div', { class: 'day-head' }, h('span', null, g.label)));
        listBox.appendChild(h('ul', { class: 'list' }, g.items.map((t) => h('li', null, txRow(t)))));
      }
      if (list.total > list.items.length) listBox.appendChild(h('div', { class: 'muted small center', style: { padding: '10px' } }, `只顯示最新 ${list.items.length} 筆（共 ${list.total} 筆），請縮小篩選範圍`));
  }

  async function load() {
    const my = ++S.seq, ym = S.ym;
    const range = FinDates.monthRange(S.ym);
    const key = S.ym + '|' + JSON.stringify(S.filters);
    // 同一組條件剛查過：先畫上次的結果（畫面不會閃），背景再重查
    if (S.cache && S.cache.key === key) {
      render(S.cache.list);
      if (state.pendingWrites > 0) return; // 正在存檔：現在查只會查到舊的，存完會再畫一次、那時再查
    } else { renderSum(); listBox.classList.remove('is-stale'); mount(listBox, loading()); }
    try {
      // 有關鍵字時搜尋全部期間（不限當月），像其他記帳軟體的全域搜尋；沒有關鍵字才照月份列
      const allTime = !!S.filters.q.trim();
      let v = 0;
      const [list, sum] = await api.readFresh(() => { v = api.writes.version; return Promise.all([
        api.call('listTransactions', { filters: { ...(allTime ? {} : { from: range.from, to: range.to }), ...S.filters }, limit: 500, totals: true }),
        api.call('monthSummary', { ym }),
      ]); }, () => my !== S.seq);
      if (my !== S.seq) return;
      S.sum = { ym, sum, v };
      S.cache = { key, list, v };
      render(list);
    } catch (e) {
      if (my !== S.seq) return;
      mount(listBox, h('div', { class: 'notice bad' }, errorText(e)));
    }
  }
  S.load = load;
  load();
}
