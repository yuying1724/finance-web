/**
 * 推播通知（Web Push）：每支手機自己開啟，每天在設定的時間收到一則「今天有什麼要處理」的通知（沒事就不推）。
 *  - 開啟：要求通知權限 → 向瀏覽器登記推播（用後端的 VAPID 公鑰）→ 把訂閱交給後端（pushSubscribe）
 *  - 後端回的「裝置摘要碼」和後端網址放進 Cache Storage（service worker 收到推播時用它拿摘要）；訂閱編號與時間存 localStorage（fin.push）
 *  - 推播本身由後端每小時排程發出；時間（幾點）每台裝置各自設定
 */
import * as api from './api.js';
import { prefs, state } from './store.js';

const LS = 'fin.push';
export const PUSH_CACHE = 'fin-push';
export const DEFAULT_HOUR = 8;
export const HOURS = [6, 7, 8, 9, 10, 12, 18, 20, 21, 22];

export function isSupported() {
  return typeof navigator !== 'undefined' && 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window && typeof caches !== 'undefined';
}
export function local() { try { return JSON.parse(localStorage.getItem(LS) || 'null'); } catch (e) { return null; } }
function saveLocal(v) { try { if (v) localStorage.setItem(LS, JSON.stringify(v)); else localStorage.removeItem(LS); } catch (e) { /* 忽略 */ } }
export function permission() { try { return Notification.permission; } catch (e) { return 'default'; } }

function b64ToBytes(s) {
  const pad = '='.repeat((4 - (s.length % 4)) % 4);
  const raw = atob((s + pad).replace(/-/g, '+').replace(/_/g, '/'));
  const out = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
}
async function registration() {
  const reg = await navigator.serviceWorker.getRegistration();
  if (reg) return reg;
  return navigator.serviceWorker.ready;
}
async function putMeta(token) {
  const c = await caches.open(PUSH_CACHE);
  await c.put('./push-token', new Response(token, { headers: { 'Content-Type': 'text/plain' } }));
  await c.put('./push-api', new Response(new URL(prefs.apiUrl, location.href).href, { headers: { 'Content-Type': 'text/plain' } })); // 存絕對網址（service worker 裡沒有頁面網址可以相對）
}
async function clearMeta() { try { await caches.delete(PUSH_CACHE); } catch (e) { /* 忽略 */ } }
async function hasMeta() {
  try { const c = await caches.open(PUSH_CACHE); const t = await c.match('./push-token'); const a = await c.match('./push-api'); return !!(t && a); } catch (e) { return false; }
}
let repairing = null;
/** 摘要碼不見了（例如瀏覽器清了快取）：向後端換一個新的放回去，推播才拿得到內容 */
async function repairMeta(id) {
  if (repairing) return repairing;
  repairing = (async () => {
    try { const r = await api.call('pushRotateToken', { id }); await putMeta(r.token); return true; }
    catch (e) { return false; }
    finally { repairing = null; }
  })();
  return repairing;
}

/** 這台裝置目前的狀態：{ supported, permission, enabled, hour, id } */
export async function status() {
  if (!isSupported()) return { supported: false, enabled: false, permission: permission(), hour: DEFAULT_HOUR };
  const l = local();
  let sub = null;
  try { const reg = await registration(); sub = reg ? await reg.pushManager.getSubscription() : null; } catch (e) { sub = null; }
  const enabled = !!(l && l.id && sub);
  if (enabled && !(await hasMeta())) await repairMeta(l.id);
  return { supported: true, permission: permission(), enabled, hour: l && l.hour ? l.hour : DEFAULT_HOUR, id: l ? l.id : '' };
}

/** 開啟：回傳 { id, hour, trigger }；trigger=false 代表後端沒辦法自己裝排程（要到試算表選單安裝） */
export async function enable(hour) {
  if (!isSupported()) throw new Error('這個瀏覽器不支援推播通知');
  const perm = await Notification.requestPermission();
  if (perm !== 'granted') throw new Error(perm === 'denied' ? '通知權限被拒絕了，請到瀏覽器或手機的網站設定裡允許通知' : '沒有允許通知');
  const info = await api.call('pushInfo');
  const reg = await registration();
  if (!reg) throw new Error('App 還沒安裝完成（service worker 未就緒），請重新整理後再試');
  let sub = await reg.pushManager.getSubscription();
  if (!sub) sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64ToBytes(info.publicKey) });
  const j = sub.toJSON();
  const r = await api.call('pushSubscribe', { endpoint: j.endpoint, keys: j.keys, hour: hour || DEFAULT_HOUR, label: (state.data && state.data.device) || '' });
  await putMeta(r.token);
  saveLocal({ id: r.id, hour: r.hour, at: new Date().toISOString().slice(0, 10) });
  return r;
}

export async function disable() {
  const l = local();
  let endpoint = '';
  try { const reg = await registration(); const sub = reg ? await reg.pushManager.getSubscription() : null; if (sub) { endpoint = sub.endpoint; await sub.unsubscribe(); } } catch (e) { /* 忽略 */ }
  try { await api.call('pushUnsubscribe', { id: l ? l.id : '', endpoint }); } catch (e) { /* 後端那筆留著也沒關係：推不到會自動停用 */ }
  await clearMeta();
  saveLocal(null);
}

export async function setHour(hour) {
  const l = local();
  if (!l || !l.id) throw new Error('還沒開啟通知');
  const r = await api.call('pushUpdate', { id: l.id, hour });
  saveLocal(Object.assign({}, l, { hour: r.hour }));
  return r.hour;
}

/** 立刻推一則測試通知（後端送出；幾秒內手機應該會跳） */
export async function sendTest() {
  const l = local();
  if (!l || !l.id) throw new Error('還沒開啟通知');
  return api.call('pushTest', { id: l.id });
}
