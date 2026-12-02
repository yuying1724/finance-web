/**
 * 股息實際發放日（網頁端補查）：後端排程從 Google 的主機查證交所有時會被擋，
 * 而證交所的「ETF 分配收益」允許瀏覽器直接讀，所以 App 開啟時順便幫忙查：
 * 待確認的自動股息（ETF、還沒確認過發放日）→ 查證交所 → 查到就交給後端（setDividendPayDates）改日期。
 * 每台裝置一天最多查一次、一次最多 4 檔、每檔間隔 1.5 秒；查不到或被擋就算了，隔天再試。
 */
import * as api from './api.js';
import { state } from './store.js';

const LS = 'fin.payDateSync';
const MARK = '發放日已確認';

/** 115年11月12日、115/11/12 → 2026-11-12 */
export function rocToIso(v) {
  const m = String(v || '').trim().replace(/年|月/g, '/').replace(/日$/, '').match(/^(\d{2,3})\/(\d{1,2})\/(\d{1,2})$/);
  if (!m) return '';
  return `${Number(m[1]) + 1911}-${String(m[2]).padStart(2, '0')}-${String(m[3]).padStart(2, '0')}`;
}

export function candidates(data) {
  const out = [], seen = new Set();
  ((data && data.pendingConfirmations) || []).forEach((t) => {
    if (t.type !== '股息' || t.recurringId || !t.relatedSymbol || !t.plannedDate) return;
    const note = String(t.note || '');
    if (!/^自動股息/.test(note) || note.indexOf(MARK) >= 0 || !/^00/.test(t.relatedSymbol)) return;
    const key = t.relatedSymbol + '|' + t.plannedDate;
    if (seen.has(key)) return;
    seen.add(key);
    out.push({ symbol: t.relatedSymbol, exDate: t.plannedDate });
  });
  return out.slice(0, 4);
}

async function lookup(symbol, exDate) {
  const y = exDate.slice(0, 4);
  const url = `https://www.twse.com.tw/rwd/zh/ETF/etfDiv?stkNo=${encodeURIComponent(symbol)}&startDate=${y}0101&endDate=${y}1231&response=json`;
  const r = await fetch(url, { credentials: 'omit' });
  if (!r.ok) return '';
  const j = await r.json();
  const row = ((j && j.data) || []).find((x) => rocToIso(x[2]) === exDate);
  const pd = row ? rocToIso(row[4]) : '';
  return pd && pd >= exDate ? pd : '';
}

/** 回傳套用了幾筆；onChange 有改到就呼叫（讓畫面重新整理） */
export async function syncPayDates(onChange) {
  const today = (state.data && state.data.today) || '';
  try { if (localStorage.getItem(LS) === today) return 0; } catch (e) { /* 忽略 */ }
  const list = candidates(state.data);
  try { localStorage.setItem(LS, today); } catch (e) { /* 忽略 */ }
  if (!list.length) return 0;
  const found = [];
  for (let i = 0; i < list.length; i++) {
    if (i) await new Promise((res) => setTimeout(res, 1500));
    try { const pd = await lookup(list[i].symbol, list[i].exDate); if (pd) found.push(Object.assign({ payDate: pd }, list[i])); } catch (e) { /* 被擋或網路問題：隔天再試 */ }
  }
  if (!found.length) return 0;
  const r = await api.call('setDividendPayDates', { items: found });
  const n = (r && r.updated && r.updated.length) || 0;
  if (n && onChange) onChange();
  return n;
}
