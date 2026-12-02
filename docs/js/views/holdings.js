import { h, mount, clear } from '../dom.js';
import { icon } from '../icons.js';
import { state, prefs, instrumentBySymbol, accountById } from '../store.js';
import * as api from '../api.js';
import { money as rawMoney, amountClass, shares } from '../fmt.js';
import { retPct } from '../retcalc.js';

// 持股的成本、市值、損益都是換算或估算出來的數字，台幣一律顯示到整數元（跟券商 app 一致）
const money = (n, symbol, opts = {}) => rawMoney(n, symbol, { ...opts, whole: true });
import { openSheet, errorText, toast, loading } from '../ui.js';
import { refreshInBackground } from '../data.js';

const S = { seq: 0 };
const COLLAPSE_KEY = 'fin.holdings.collapsed';
function loadCollapsed() { try { return JSON.parse(localStorage.getItem(COLLAPSE_KEY) || '{}') || {}; } catch (e) { return {}; } }
function saveCollapsed(accountId, closed) { const c = loadCollapsed(); if (closed) c[accountId] = 1; else delete c[accountId]; try { localStorage.setItem(COLLAPSE_KEY, JSON.stringify(c)); } catch (e) { /* 忽略 */ } }

function qty(n, symbol) { return shares(n, { symbol, mask: true }); } // 股數也跟著「隱藏金額」遮住（跟帳戶頁一致）
// 損益、成本、市值都跟著「隱藏金額」一起遮住；現價是公開資訊，不遮
function plMoney(n, symbol) { return money(n, symbol, { sign: true }); }
function plClass(n) { return amountClass(n > 0 ? 'pos' : n < 0 ? 'neg' : 'mute'); }
// 主要損益：扣掉預估賣出手續費＋證交稅（跟券商 app 一致）；舊版後端沒有 netPl 時退回帳面損益
const netOf = (p) => (p.netPl === undefined || p.netPl === null ? p.totalBase : p.netPl);
const pct = (r) => String(Number((r * 100).toFixed(4))) + '%';
// 報酬率＝損益 ÷ 成本（跟券商 app 的「損益 %」同一種算法）；成本是 0 或開了「隱藏金額」就不顯示
const retText = (pl, cost) => (prefs.mask ? '' : retPct(pl, cost));

function positionItem(p) {
  const inst = instrumentBySymbol(p.symbol);
  const acct = accountById(p.accountId);
  const title = `${p.symbol}　${inst ? inst.name : ''}`;
  const sub = `${acct ? acct.name : p.accountId} · 持有 ${qty(p.qty, p.symbol)}`;
  if (p.missing) {
    return h('button', { class: 'item', onclick: () => openDetail(p) },
      h('div', { class: 'grow' }, h('div', { class: 't' }, title), h('div', { class: 's' }, sub + ' · 成本 ' + money(p.costBase, state.data.base))),
      h('span', { class: 'badge warn' }, '缺價格'));
  }
  return h('button', { class: 'item', onclick: () => openDetail(p) },
    h('div', { class: 'grow' }, h('div', { class: 't' }, title), h('div', { class: 's' }, sub + ` · 市值 ${money(p.mvBase, state.data.base)}`)),
    h('div', { style: { textAlign: 'right' } },
      h('div', { class: plClass(netOf(p)), 'data-testid': 'pos-pl' }, plMoney(netOf(p), state.data.base)),
      // 第二行是報酬率（跟券商 app 的庫存畫面一樣：上面損益金額、下面 %）；未扣費用的金額點進去看
      retText(netOf(p), p.costBase) ? h('div', { class: 'small ' + plClass(netOf(p)), 'data-testid': 'pos-pct' }, retText(netOf(p), p.costBase)) : null));
}

function positionDetail(p) {
  const inst = instrumentBySymbol(p.symbol);
  const acct = accountById(p.accountId);
  const quoteSym = p.quote || (inst && inst.quote) || state.data.base;
  const rows = [['帳戶', acct ? acct.name : p.accountId], [inst && inst.type === '加密' ? '持有數量' : '持有股數', qty(p.qty, p.symbol)],
    ['平均成本', money(p.costNative, quoteSym) + (p.estimated ? '（部分估算）' : '')]];
  if (!p.missing) {
    rows.push(['現價', money(p.priceNative, quoteSym, { noMask: true })]);
    rows.push(['市值', `${money(p.mvNative, quoteSym)}　≈ ${money(p.mvBase, state.data.base)}`]);
    // 台幣計價的標的「股價損益」就等於帳面損益，不重複列
    if (quoteSym !== state.data.base) {
      rows.push(['損益（股價）', plMoney(p.pricePl, state.data.base)]);
      rows.push(['損益（匯率）', plMoney(p.fxPl, state.data.base)]);
    }
    if (p.sellCost > 0) {
      rows.push(['帳面損益（未扣費用）', plMoney(p.totalBase, state.data.base)]);
      rows.push(['預估賣出費用', `${money(-p.sellCost, state.data.base, { sign: true })}（手續費 ${pct(p.sellFeeRate)} ${money(p.sellFee, state.data.base)}＋證交稅 ${pct(p.sellTaxRate)} ${money(p.sellTax, state.data.base)}）`]);
      rows.push(['損益（扣除賣出費用）', plMoney(netOf(p), state.data.base)]);
    } else {
      rows.push(['總損益', plMoney(p.totalBase, state.data.base)]);
    }
    if (retText(netOf(p), p.costBase)) rows.push(['報酬率', retText(netOf(p), p.costBase)]);
  } else {
    rows.push(['市值', '缺價格，無法估算']);
  }
  return h('dl', { class: 'kv' }, rows.map(([k, v]) => [h('dt', null, k), h('dd', null, v)]));
}

function openDetail(p) {
  const inst = instrumentBySymbol(p.symbol);
  openSheet({ title: `${p.symbol}　${inst ? inst.name : ''}`, body: positionDetail(p) });
}

/** 「代號　名稱」（跟持倉列表一樣） */
function nameOf(sym) { const inst = instrumentBySymbol(sym); return inst && inst.name && inst.name !== sym ? `${sym}　${inst.name}` : sym; }

function realizedRow(r) {
  const acct = accountById(r.accountId);
  return h('li', null, h('div', { class: 'item' },
    h('div', { class: 'grow' }, h('div', { class: 't' }, nameOf(r.symbol)), h('div', { class: 's' }, `${r.date} · 賣出 ${qty(r.qty, r.symbol)} · ${acct ? acct.name : r.accountId}`)),
    h('div', { class: plClass(r.realizedBase === null ? r.realizedNative : r.realizedBase) },
      r.realizedBase === null ? plMoney(r.realizedNative, r.quote) + '（估算）' : plMoney(r.realizedBase, state.data.base))));
}

function dividendRow(dv) {
  const acct = accountById(dv.accountId);
  return h('li', null, h('div', { class: 'item' },
    h('div', { class: 'grow' }, h('div', { class: 't' }, nameOf(dv.relatedSymbol || dv.symbol)), h('div', { class: 's' }, `${dv.date} · 股息 · ${acct ? acct.name : dv.accountId}`)),
    h('div', { class: amountClass('pos') }, '+' + money(dv.net, dv.symbol))));
}

// ---------- 持倉資料快取（開頁先畫上次的結果，背景再更新；避免每次重畫都重新等後端） ----------
// 記憶體快取＋ localStorage（fin.holdings，綁定裝置身分，換授權碼就不沿用）。
// 首頁資料重新整理過（state.loadedAt 變了，例如剛記一筆交易）或超過 5 分鐘才重新抓；同時間只會有一個請求。
const HCACHE_KEY = 'fin.holdings';
const STALE_MS = 5 * 60 * 1000;
const C = { res: null, stamp: null, at: 0, inflight: null };
function deviceId() { const s = prefs.session; return s && s.session ? String(s.session).split('.')[0] : ''; }
function dataStamp() { return state.loadedAt ? new Date(state.loadedAt).getTime() : 0; }
function loadHoldingsCache() {
  if (C.res) return;
  try {
    const c = JSON.parse(localStorage.getItem(HCACHE_KEY) || 'null');
    if (c && c.device === deviceId() && c.res && Array.isArray(c.res.positions)) { C.res = c.res; C.at = c.at || 0; C.stamp = null; }
  } catch (e) { /* 忽略 */ }
}
function saveHoldingsCache() {
  try { localStorage.setItem(HCACHE_KEY, JSON.stringify({ device: deviceId(), at: C.at, res: C.res })); } catch (e) { /* 空間不足就算了 */ }
}
export function clearHoldingsCache() { C.res = null; C.stamp = null; C.at = 0; try { localStorage.removeItem(HCACHE_KEY); } catch (e) { /* 忽略 */ } }
function isStale() { return !C.res || C.stamp !== dataStamp() || Date.now() - C.at > STALE_MS; }
function fetchHoldings() {
  if (C.inflight) return C.inflight;
  const stamp = dataStamp();
  C.inflight = api.call('getHoldings', {}).then((res) => {
    C.res = res; C.stamp = stamp; C.at = Date.now(); saveHoldingsCache();
    return res;
  }).finally(() => { C.inflight = null; });
  return C.inflight;
}

function drawHoldings(listBox, res) {
  clear(listBox);
  if (!res.positions.length) {
    listBox.appendChild(h('div', { class: 'empty' }, h('div', { class: 'big' }, icon('graphUp')), '目前沒有投資部位。用右下角「＋」記一筆「買入」開始。'));
  } else {
    const totalBase = res.positions.reduce((s, p) => s + (p.missing ? 0 : p.totalBase), 0);
    const netTotal = res.positions.reduce((s, p) => s + (p.missing ? 0 : netOf(p)), 0);
    const mvBase = res.positions.reduce((s, p) => s + (p.missing ? 0 : p.mvBase), 0);
    const hasCost = res.positions.some((p) => p.sellCost > 0);
    const costTotal = res.positions.reduce((s, p) => s + (p.missing ? 0 : p.costBase), 0);
    const retTotal = retText(netTotal, costTotal);
    listBox.appendChild(h('div', { class: 'stats' },
      h('div', { class: 'stat' }, h('div', { class: 'k' }, '總市值'), h('div', { class: 'v' }, money(mvBase, state.data.base))),
      h('div', { class: 'stat' }, h('div', { class: 'k' }, '未實現損益'), h('div', { class: 'v ' + (netTotal >= 0 ? 'amt-pos' : 'amt-neg'), 'data-testid': 'pl-total' }, plMoney(netTotal, state.data.base)),
        retTotal ? h('div', { class: 'small ' + plClass(netTotal), 'data-testid': 'pl-total-pct' }, '報酬率 ' + retTotal) : null,
        hasCost ? h('div', { class: 'muted small' }, '未扣賣出費用 ' + plMoney(totalBase, state.data.base)) : null)));
    if (hasCost) listBox.appendChild(h('p', { class: 'muted small', style: { margin: '4px 2px 0' } }, '台股損益已先扣掉預估賣出手續費 0.1425% 與證交稅（股票 0.3%、ETF 0.1%），跟券商 app 一致；美股（複委託）不扣。'));
    // 依帳戶分組（元大-證券／元大-複委託／BitoPro／持股信託…），每組標題有市值與損益小計，可收合（記在 localStorage）
    const groups = new Map();
    res.positions.forEach((p) => { if (!groups.has(p.accountId)) groups.set(p.accountId, []); groups.get(p.accountId).push(p); });
    const collapsed = loadCollapsed();
    for (const [accountId, list] of groups) {
      const acct = accountById(accountId);
      const mv = list.reduce((s, p) => s + (p.missing ? 0 : p.mvBase), 0);
      const pl = list.reduce((s, p) => s + (p.missing ? 0 : netOf(p)), 0);
      const cost = list.reduce((s, p) => s + (p.missing ? 0 : p.costBase), 0);
      const missing = list.some((p) => p.missing);
      const isClosed = !!collapsed[accountId];
      const content = h('ul', { class: 'list', style: { display: isClosed ? 'none' : '' } }, list.map((p) => h('li', null, positionItem(p))));
      const chevron = h('span', { class: 'sec-chevron' + (isClosed ? ' closed' : '') }, icon('right'));
      const head = h('button', { class: 'sec-head hg-head', 'data-testid': 'holding-group', 'data-account': accountId, 'aria-expanded': String(!isClosed), onclick: () => {
        const open = content.style.display !== 'none';
        content.style.display = open ? 'none' : '';
        chevron.classList.toggle('closed', open);
        head.setAttribute('aria-expanded', String(!open));
        saveCollapsed(accountId, open);
      } },
        chevron,
        h('h2', null, acct ? acct.name : accountId, h('span', { class: 'muted small', style: { marginLeft: '6px', fontWeight: 400 } }, `${list.length} 檔`)),
        h('div', { class: 'hg-sum' },
          h('div', { class: 'amt', 'data-testid': 'hg-mv' }, money(mv, state.data.base)),
          h('div', { class: 'small ' + plClass(pl), 'data-testid': 'hg-pl' }, plMoney(pl, state.data.base) + (retText(pl, cost) ? `（${retText(pl, cost)}）` : '') + (missing ? '・有缺價格' : ''))));
      listBox.appendChild(h('div', { class: 'hg' }, head, content));
    }
  }
  if (res.realized.length) {
    listBox.appendChild(h('div', { class: 'day-head', style: { marginTop: '14px' } }, h('span', null, '已實現損益（最近）')));
    listBox.appendChild(h('ul', { class: 'list' }, res.realized.slice().reverse().slice(0, 20).map((r) => realizedRow(r))));
  }
  if (res.dividends.length) {
    listBox.appendChild(h('div', { class: 'day-head', style: { marginTop: '14px' } }, h('span', null, '股息（最近）')));
    listBox.appendChild(h('ul', { class: 'list' }, res.dividends.slice().reverse().slice(0, 20).map((dv) => dividendRow(dv))));
  }
  if (res.issues.length) {
    listBox.appendChild(h('div', { class: 'notice bad', style: { marginTop: '14px' } }, res.issues.map((i) => i.message).join('；')));
  }
}

/** 只畫「持倉」分頁的內容（不含頁首與分頁切換，那些由 invest.js 統一處理） */
export function renderHoldingsBody(root) {
  const listBox = h('div', { class: 'card' });
  const status = h('span', { class: 'muted small', 'data-testid': 'holdings-status' });
  // 手動更新價格：不用等早上 7 點／傍晚 6 點的排程
  const btn = h('button', { class: 'btn btn-sm', 'data-testid': 'refresh-prices', onclick: async () => {
    btn.disabled = true; btn.textContent = '更新中…';
    try {
      const r = await api.call('refreshPrices', {}, { timeoutMs: 90000 });
      if (r.skipped) toast(`剛更新過，請 ${r.waitSeconds} 秒後再試`);
      else { toast(`價格已更新（${r.changed} 檔）`); C.at = 0; refreshInBackground(); renderHoldingsBody(root); return; }
    } catch (e) { toast(errorText(e), { kind: 'bad' }); }
    btn.disabled = false; btn.textContent = '更新價格';
  } }, '更新價格');
  mount(root, h('div', { style: { display: 'flex', justifyContent: 'flex-end', alignItems: 'center', gap: '10px', margin: '0 0 8px' } }, status, btn), listBox);

  const my = ++S.seq;
  loadHoldingsCache();
  if (C.res) drawHoldings(listBox, C.res);
  else mount(listBox, loading());
  if (!isStale()) return;
  if (C.res) status.textContent = '更新中…';
  fetchHoldings().then((res) => {
    if (my !== S.seq) return;
    status.textContent = '';
    drawHoldings(listBox, res);
  }).catch((e) => {
    if (my !== S.seq) return;
    status.textContent = '';
    if (C.res) toast('持倉更新失敗：' + errorText(e), { kind: 'bad' });
    else mount(listBox, h('div', { class: 'notice bad' }, errorText(e)));
  });
}
