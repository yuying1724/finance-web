/* Service Worker（由 tools/build-web.js 自動產生，請勿直接編輯；要改請改 tools/build-web.js 再 npm run build）
 * 讓網站可以安裝成 App，離線時也能開啟。
 * 策略：同網域的檔案「快取優先」——安裝時整批存好這一版（VERSION＝所有檔案內容的雜湊，改版就整批換新），
 * 所以訊號差、離線都能秒開；改版時瀏覽器抓到新的 sw.js 會先把新的一批裝好，新版接手後畫面自動重新載入一次。
 * 呼叫後端 API 的請求（跨網域 POST）完全不經過快取。 */
const VERSION = 'fin-fe799484a3';
const SHELL = [
  "./",
  "config.js",
  "css/app.css",
  "icons/icon-192.png",
  "icons/icon.svg",
  "index.html",
  "js/api.js",
  "js/app.js",
  "js/biometric.js",
  "js/core/dates.js",
  "js/core/flow.js",
  "js/core/money.js",
  "js/data.js",
  "js/dom.js",
  "js/fmt.js",
  "js/icons.js",
  "js/paydates.js",
  "js/push.js",
  "js/readcache.js",
  "js/retcalc.js",
  "js/store.js",
  "js/trustcalc.js",
  "js/ui.js",
  "js/views/accountform.js",
  "js/views/accounts.js",
  "js/views/allocation.js",
  "js/views/brokerform.js",
  "js/views/brokers.js",
  "js/views/cardrecon.js",
  "js/views/cards.js",
  "js/views/cashflow.js",
  "js/views/categories.js",
  "js/views/dividends.js",
  "js/views/holdings.js",
  "js/views/home.js",
  "js/views/installments.js",
  "js/views/instrumentform.js",
  "js/views/instruments.js",
  "js/views/invest.js",
  "js/views/investreport.js",
  "js/views/liability.js",
  "js/views/lockscreen.js",
  "js/views/login.js",
  "js/views/merchants.js",
  "js/views/nwchart.js",
  "js/views/quicktx.js",
  "js/views/realized.js",
  "js/views/recurring.js",
  "js/views/settings.js",
  "js/views/settlements.js",
  "js/views/spending.js",
  "js/views/todo.js",
  "js/views/transactions.js",
  "js/views/trust.js",
  "js/views/txform.js",
  "js/views/yearview.js",
  "manifest.webmanifest"
];
// 推播通知用的小倉庫（跟版本無關、改版不清掉）：頁面在開啟通知時把「後端網址」和「裝置摘要碼」放進來，收到推播時用它去拿摘要
const PUSH_CACHE = 'fin-push';

self.addEventListener('install', (e) => {
  // cache: 'reload'：略過瀏覽器的 HTTP 快取（GitHub Pages 會叫瀏覽器把檔案記 10 分鐘），確保存進來的是這一版的檔案
  e.waitUntil(caches.open(VERSION).then((c) => c.addAll(SHELL.map((u) => new Request(u, { cache: 'reload' })))).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== VERSION && k !== PUSH_CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  e.respondWith(caches.open(VERSION).then((c) => c.match(req, { ignoreSearch: true }).then((hit) => {
    if (hit) return hit;
    return fetch(req).then((res) => {
      if (res.ok) c.put(req, res.clone());
      return res;
    }).catch((err) => (req.mode === 'navigate' ? c.match('./').then((x) => x || c.match('index.html')) : Promise.reject(err)));
  })));
});

// ---------- 推播通知 ----------
// 後端送來的推播沒有內容（省掉加密），收到後用裝置摘要碼向後端拿當天的待辦摘要再顯示；拿不到就顯示一般提醒。
async function pushSummary() {
  const c = await caches.open(PUSH_CACHE);
  const [tok, api] = await Promise.all([c.match('./push-token'), c.match('./push-api')]);
  if (!tok || !api) return null;
  const token = await tok.text(), apiUrl = await api.text();
  for (let attempt = 0; attempt < 2; attempt++) {
    const res = await fetch(apiUrl, { method: 'POST', redirect: 'follow', headers: { 'Content-Type': 'text/plain;charset=utf-8' }, body: JSON.stringify({ action: 'pushSummary', params: { token } }) });
    const body = await res.json();
    if (body && body.via === 'GET') continue; // 被 Google 轉址成 GET，再試一次
    return body && body.ok ? body.data : null;
  }
  return null;
}
self.addEventListener('push', (e) => {
  e.waitUntil((async () => {
    let title = '財務管理', body = '有待辦事項，點開查看';
    try { const s = await pushSummary(); if (s && s.title) { title = s.title; body = s.body || ''; } } catch (err) { /* 顯示一般提醒 */ }
    await self.registration.showNotification(title, { body, icon: './icons/icon-192.png', badge: './icons/icon-192.png', tag: 'fin-todo', renotify: true, data: { url: self.registration.scope + '#/todo' } });
  })());
});
self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  const url = (e.notification.data && e.notification.data.url) || self.registration.scope;
  e.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((list) => {
    const open = list.find((c) => c.url.indexOf(self.registration.scope) === 0);
    if (open) { try { open.navigate(url); } catch (err) { /* 舊瀏覽器沒有 navigate */ } return open.focus(); }
    return self.clients.openWindow(url);
  }));
});
