import { h, mount } from './dom.js';
import { icon } from './icons.js';
import { prefs, state, subscribe, applyTheme } from './store.js';
import { refresh, loadCache, dayChanged } from './data.js';
import * as api from './api.js';
import { closeAllSheets } from './ui.js';
import { renderLogin } from './views/login.js';
import { renderLockScreen } from './views/lockscreen.js';
import * as bio from './biometric.js';
import * as push from './push.js';
import { syncPayDates } from './paydates.js';
import { renderHome } from './views/home.js';
import { renderTransactions } from './views/transactions.js';
import { renderAccounts } from './views/accounts.js';
import { renderInvest } from './views/invest.js';
import { renderRecurring } from './views/recurring.js';
import { renderTodo, todoCount } from './views/todo.js';
import { renderSettings } from './views/settings.js';
import { openTxForm } from './views/txform.js';

const app = document.getElementById('app');
const TABS = [
  { id: 'home', label: '首頁', icon: 'home', render: renderHome },
  { id: 'todo', label: '待辦', icon: 'check', render: renderTodo, badge: todoCount },
  { id: 'tx', label: '交易', icon: 'list', render: renderTransactions },
  { id: 'accounts', label: '帳戶', icon: 'wallet', render: renderAccounts },
  { id: 'invest', label: '投資', icon: 'graphUp', render: renderInvest },
  { id: 'recurring', label: '定期', icon: 'refresh', render: renderRecurring },
  { id: 'settings', label: '設定', icon: 'sliders', render: renderSettings },
];

let viewRoot = null;
let lastActive = Date.now();
let syncPill = null;

export function parseRoute() {
  const raw = (location.hash || '#/home').replace(/^#\/?/, '');
  const [path, query = ''] = raw.split('?');
  const parts = path.split('/');
  return { tab: TABS.some((t) => t.id === parts[0]) ? parts[0] : 'home', sub: parts[1] || '', params: Object.fromEntries(new URLSearchParams(query)) };
}

function updateBadges() {
  TABS.forEach((t) => {
    if (!t.badge) return;
    const n = t.badge();
    document.querySelectorAll('.nav-badge[data-badge-tab="' + t.id + '"]').forEach((el) => {
      el.textContent = n ? String(n) : '';
      el.style.display = n ? '' : 'none';
    });
  });
}

/** entered：剛點連結或分頁進來（不是資料更新後的重畫），網址上的條件只在這時候套用一次 */
function renderView(entered = false) {
  if (!viewRoot || !state.data) return;
  const r = Object.assign(parseRoute(), { entered });
  const tab = TABS.find((t) => t.id === r.tab);
  document.querySelectorAll('[data-tab]').forEach((el) => el.classList.toggle('active', el.dataset.tab === r.tab));
  try {
    tab.render(viewRoot, r);
  } catch (e) {
    console.error(e);
    mount(viewRoot, h('div', { class: 'notice bad' }, '畫面發生錯誤：' + e.message));
  }
  updateBadges();
}

function showShell() {
  const nav = (cls) => TABS.map((t) =>
    h('a', { href: '#/' + t.id, 'data-tab': t.id, class: cls }, icon(t.icon), h('span', null, t.label),
      t.badge ? h('span', { class: 'badge nav-badge', 'data-badge-tab': t.id, style: { marginLeft: '4px', display: 'none' } }) : null));
  viewRoot = h('main', { class: 'main', id: 'view' });
  syncPill = h('div', { class: 'sync-pill', 'data-testid': 'sync-pill', 'aria-live': 'polite' });
  const shell = h('div', { class: 'shell' },
    syncPill,
    h('aside', { class: 'sidebar' },
      h('div', { class: 'brand' }, icon('coin'), '財務管理'),
      nav(''),
      h('div', { class: 'spacer' }),
      h('button', { class: 'navlike', onclick: () => lock('已鎖定') }, icon('lock'), '鎖定')),
    viewRoot,
    h('nav', { class: 'tabbar', 'aria-label': '主選單' }, nav('')),
    h('button', { class: 'fab', 'aria-label': '記一筆', onclick: () => openTxForm({ onDone: refresh }) }, icon('plus')));
  mount(app, shell);
  updateSyncPill();
  renderView(true);
}

// 同步狀態小標示：有寫入在路上＝「同步中」，背景更新＝「更新中」，沒網路＝「離線」
function updateSyncPill() {
  if (!syncPill) return;
  const text = navigator.onLine === false ? '離線中，修改可能無法儲存' : state.pendingWrites > 0 ? '同步中…' : state.refreshing ? '更新中…' : '';
  syncPill.textContent = text;
  syncPill.classList.toggle('show', !!text);
  syncPill.classList.toggle('bad', navigator.onLine === false);
}
window.addEventListener('online', updateSyncPill);
window.addEventListener('offline', updateSyncPill);

// 背景更新完如果正在畫面上的輸入框打字（搜尋、金額…），先不要整頁重畫（會失焦、鍵盤收起來），離開輸入框再畫
// 離開輸入框多半是因為去按別的按鈕：等手指／滑鼠放開再重畫，不然按鈕在按下和放開之間被換掉，那一下會沒反應
let pressing = false;
window.addEventListener('pointerdown', () => { pressing = true; }, true);
['pointerup', 'pointercancel'].forEach((ev) => window.addEventListener(ev, () => { setTimeout(() => { pressing = false; }, 0); }, true));
function renderWhenReleased() { setTimeout(() => (pressing ? renderWhenReleased() : renderView()), 20); }
let waitingEl = null; // 正在等哪個輸入框離開焦點（記元素而不是 true／false：那個輸入框被換頁拿掉時不會有 blur，才不會從此都不重畫）
function onDataChange() {
  updateSyncPill();
  const a = document.activeElement;
  if (viewRoot && a && viewRoot.contains(a) && a.matches('input:not([type=checkbox]):not([type=radio]), textarea, select')) {
    if (waitingEl !== a) {
      waitingEl = a;
      a.addEventListener('blur', () => { if (waitingEl === a) waitingEl = null; renderWhenReleased(); }, { once: true });
    }
    return;
  }
  renderView();
}
/** 過了午夜（或從背景切回來時已經換日）：今日交割、到期待辦都要重算，自動重新整理 */
function refreshIfDayChanged() { if (viewRoot && !state.refreshing && dayChanged()) refresh().catch(() => {}); }

export function lock(message, opts = {}) {
  api.clearSession();
  state.data = null;
  closeAllSheets();
  viewRoot = null;
  removeLockScreen();
  renderLogin(app, { message, onSuccess: start, autoBio: opts.autoBio !== false });
}

// ---------- 離開 App 太久的輕鎖定（登入狀態還在，只是畫面蓋住；指紋通過就直接解開，改用 PIN 則重新登入） ----------
const LS_HIDDEN_AT = 'fin.hiddenAt';
let lockEl = null;
function removeLockScreen() { if (lockEl) { lockEl.remove(); lockEl = null; } }
function markHidden() { try { localStorage.setItem(LS_HIDDEN_AT, String(Date.now())); } catch (e) { /* 忽略 */ } }
/** 回到前景（或重新打開）時：離開超過設定的分鐘數就鎖；沒啟用指紋的裝置改走正常登入 */
function maybeRelock() {
  if (!viewRoot || lockEl) return;
  let hiddenAt = 0;
  try { hiddenAt = Number(localStorage.getItem(LS_HIDDEN_AT)) || 0; localStorage.removeItem(LS_HIDDEN_AT); } catch (e) { /* 忽略 */ }
  const mins = bio.relockMinutes();
  if (!hiddenAt || mins === null || Date.now() - hiddenAt < mins * 60000) return;
  if (!bio.isEnabled() || !bio.isSupported()) { lock('離開太久，請重新輸入 PIN', { autoBio: false }); return; }
  closeAllSheets();
  lockEl = renderLockScreen({
    onUnlock: () => { removeLockScreen(); lastActive = Date.now(); },
    onUsePin: () => lock('請輸入 PIN', { autoBio: false }),
  });
  document.body.appendChild(lockEl);
}

async function start() {
  applyTheme();
  if (!api.hasValidSession()) { renderLogin(app, { onSuccess: start }); return; }
  // 這台裝置選過「閒置多久要重新登入」，但目前的工作階段效期不是那個（例如舊版登入的）：換發一張新的
  if (prefs.ttlMinutes && (prefs.session.ttl || 0) !== prefs.ttlMinutes) {
    api.call('setSessionTtl', { ttlMinutes: prefs.ttlMinutes }).then((r) => api.setSession(r.session, r.ttlMinutes)).catch(() => {});
  }
  // 推播有開但裝置摘要碼被清掉（例如清快取）：背景補回來，不擋畫面
  if (push.isSupported() && push.local()) push.status().catch(() => {});
  // 股息的實際發放日：後端查不到時由瀏覽器補查證交所（一天一次，背景進行）
  setTimeout(() => { if (state.data) syncPayDates(() => refresh().catch(() => {})).catch(() => {}); }, 8000);
  // 有上次的快取就先畫出來（秒開），背景再抓最新資料；背景更新失敗就維持舊資料並提示，不擋畫面
  const cached = loadCache();
  if (cached) {
    state.data = cached.data;
    state.loadedAt = cached.loadedAt;
    showShell();
    maybeRelock(); // 手機把 App 整個關掉再開：比對上次離開的時間
    refresh().catch((e) => {
      if (e.code === 'AUTH_REQUIRED') return; // 已由 authLost 處理
      console.error(e);
    });
    return;
  }
  mount(app, h('div', { class: 'boot' }, '載入中…'));
  try {
    await refresh();
    showShell();
    maybeRelock();
  } catch (e) {
    if (e.code === 'AUTH_REQUIRED') return; // 已由 authLost 處理
    mount(app, h('div', { class: 'login' }, h('div', { class: 'panel card center' },
      h('h2', null, '無法載入資料'), h('p', { class: 'muted' }, e.message),
      h('button', { class: 'btn btn-primary btn-block', onclick: start }, '重試'),
      h('button', { class: 'btn btn-ghost btn-block', style: { marginTop: '8px' }, onclick: () => lock() }, '重新登入'))));
  }
}

api.setAuthLostHandler(() => { if (state.data || viewRoot) lock('登入已過期，請重新輸入 PIN'); });
subscribe(onDataChange);
window.addEventListener('hashchange', () => { closeAllSheets(); renderView(true); window.scrollTo(0, 0); });

// 閒置太久自動鎖定（時間取自後端的「閒置登出分鐘」）
['pointerdown', 'keydown', 'touchstart'].forEach((ev) => window.addEventListener(ev, () => { lastActive = Date.now(); }, { passive: true }));
setInterval(() => {
  const s = prefs.session;
  if (!s || !viewRoot) return;
  if (Date.now() - lastActive > (s.ttl || 60) * 60000) lock('閒置太久，已自動鎖定');
  else refreshIfDayChanged();
}, 30000);
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'hidden') { if (viewRoot) markHidden(); return; }
  if (document.visibilityState !== 'visible' || !viewRoot) return;
  if (!api.hasValidSession()) { lock('登入已過期，請重新輸入 PIN'); return; }
  maybeRelock();
  // 從背景切回來超過 5 分鐘（可能在別台裝置改過資料）或已經換日：自動在背景重新整理一次
  if (!state.refreshing && (dayChanged() || (state.loadedAt && Date.now() - state.loadedAt > 5 * 60000))) refresh().catch(() => {});
});
window.addEventListener('pagehide', () => { if (viewRoot) markHidden(); });

if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost')) {
  // 已經有舊版在控制頁面時，新版接手（controllerchange）就自動重新整理一次，手機不用自己清快取；有視窗開著就先不打斷
  const hadController = !!navigator.serviceWorker.controller;
  let reloaded = false;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (!hadController || reloaded) return;
    if (document.querySelector('.sheet')) return;
    reloaded = true;
    location.reload();
  });
  navigator.serviceWorker.register('sw.js').then((reg) => {
    // App 從背景切回來時檢查有沒有新版（手機上的 PWA 常常好幾天不會真的重開）
    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && reg) reg.update().catch(() => {}); });
  }).catch(() => {});
}
window.addEventListener('unhandledrejection', (e) => { console.error(e.reason); });

start();
