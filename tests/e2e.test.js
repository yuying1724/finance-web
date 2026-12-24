'use strict';
/**
 * 端到端測試：真的開瀏覽器（手機尺寸）操作網頁，後端是「打包後的 Code.gs + 記憶體版 Google 服務」。
 * 需要 Playwright；沒有安裝時整份測試會自動略過（不影響其他測試）。
 */
const test = require('node:test');
const assert = require('node:assert/strict');

let playwright = null;
try { playwright = require('playwright'); } catch (e) {
  try { playwright = require(require('node:child_process').execSync('npm root -g').toString().trim() + '/playwright'); } catch (e2) { /* 沒有 Playwright */ }
}
const skip = playwright ? false : '未安裝 Playwright，略過瀏覽器測試（npm i -D playwright 後可執行）';
const { startDevServer } = require('../tools/dev-server.js');

let browser;
// Windows 上 Playwright 自己下載的 Chromium 可能不存在或被系統的應用程式控制原則擋住：啟動失敗時改用系統內建的 Edge。
// 兩個都開不起來就照樣失敗（不會悄悄略過）。
async function launchBrowser() {
  try { return await playwright.chromium.launch(); } catch (e) {
    if (process.platform !== 'win32') throw e;
    try { return await playwright.chromium.launch({ channel: 'msedge' }); } catch (e2) {
      throw new Error('瀏覽器開不起來。內建 Chromium：' + e.message.split('\n')[0] + '；系統 Edge：' + e2.message.split('\n')[0]);
    }
  }
}
test.before(async () => { if (playwright) browser = await launchBrowser(); });
test.after(async () => { if (browser) await browser.close(); });

async function open(opts = {}) {
  const s = await startDevServer({ demo: opts.demo !== false });
  const ctx = await browser.newContext({ viewport: opts.viewport || { width: 390, height: 844 }, locale: 'zh-TW', hasTouch: true, isMobile: !opts.desktop, serviceWorkers: 'block' });
  if (opts.initScript) await ctx.addInitScript(opts.initScript); // 每個頁面載入前先跑（例如模擬推播 API）
  const page = await ctx.newPage();
  page.setDefaultTimeout(15000);
  const errors = [];
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
  await page.goto(s.url);
  const api = {
    s, ctx, page, errors,
    async login(pin = s.pin, token = s.token) {
      await page.waitForSelector('input[aria-label="PIN"]');
      // 登入畫面出現 50 毫秒後會自動把游標放到輸入欄；等它放好再填，不然剛好在填 PIN 時游標被移走，字會打進授權碼欄位
      await page.waitForFunction(() => document.activeElement && document.activeElement.tagName === 'INPUT', null, { timeout: 2000 }).catch(() => {});
      if (await page.locator('input[placeholder^="XXXXX"]').isVisible()) await page.fill('input[placeholder^="XXXXX"]', token);
      await page.fill('input[aria-label="PIN"]', pin);
      await page.click('button[type=submit]');
    },
        async networth() { return (await page.locator('[data-testid=networth]').innerText()).replace(/[^\d-]/g, ''); },
    bootstrap() { return s.backend.call('bootstrap').data; },
    async close() { await ctx.close(); await s.close(); },
    async tab(id) { await page.click(`.tabbar a[data-tab=${id}]`); await page.waitForTimeout(150); },
    async fab() { await page.click('.fab'); await page.waitForSelector('.sheet'); },
    async pickCategory(...names) { for (const n of names) await page.click(`.sheet button[data-cat="${n}"]`); },
    async save() { await page.click('[data-testid=tx-save]'); },
    toast() { return page.locator('.toast').last(); },
  };
  return api;
}
async function withApp(opts, fn) { const a = await open(opts); try { await fn(a); assert.deepEqual(a.errors, [], '瀏覽器主控台不該有錯誤'); } finally { await a.close(); } }
const digits = (s) => Number(String(s).replace(/[^\d.-]/g, ''));

test('登入：授權碼錯誤、PIN 錯誤顯示訊息；正確後進入首頁；重新整理仍保持登入', { skip }, async () => {
  await withApp({}, async (a) => {
    const { page } = a;
    await page.fill('input[placeholder^="XXXXX"]', 'AAAAA-BBBBB-CCCCC-DDDDD');
    await page.fill('input[aria-label="PIN"]', a.s.pin);
    await page.click('button[type=submit]');
    await page.waitForSelector('.notice.bad[role=alert]:not([style*="none"])');
    assert.match(await page.locator('.notice.bad').innerText(), /授權碼或 PIN 錯誤/);
    await page.fill('input[placeholder^="XXXXX"]', a.s.token);
    await page.fill('input[aria-label="PIN"]', '000000');
    await page.click('button[type=submit]');
    await page.waitForFunction(() => /還可以再試 4 次/.test(document.body.innerText));
    await page.fill('input[aria-label="PIN"]', a.s.pin);
    await page.click('button[type=submit]');
    await page.waitForSelector('[data-testid=networth]');
    assert.equal(digits(await a.networth()), 276095);
    await page.reload();
    await page.waitForSelector('[data-testid=networth]'); // 沒有再要求登入
    assert.ok(await page.evaluate(() => localStorage.getItem('fin.token')));
  });
});

test('已授權的裝置重新登入時只需要 PIN', { skip }, async () => {
  await withApp({}, async (a) => {
    const { page } = a;
    await a.login(); await page.waitForSelector('[data-testid=networth]');
    await page.evaluate(() => localStorage.removeItem('fin.session'));
    await page.reload();
    await page.waitForSelector('input[aria-label="PIN"]');
    assert.equal(await page.locator('input[placeholder^="XXXXX"]').isVisible(), false);
    await page.fill('input[aria-label="PIN"]', a.s.pin);
    await page.click('button[type=submit]');
    await page.waitForSelector('[data-testid=networth]');
  });
});

test('記一筆支出：選帳戶、分類，儲存後淨值與帳戶餘額立即更新；可復原', { skip }, async () => {
  await withApp({}, async (a) => {
    const { page } = a;
    await a.login(); await page.waitForSelector('[data-testid=networth]');
    const before = digits(await a.networth());
    await a.fab();
    await page.fill('input[aria-label="金額"]', '350');
    await page.selectOption('select[aria-label="付款帳戶"]', { label: '錢包現金' });
    await a.pickCategory('飲食', '午餐');
    await page.fill('input[placeholder^="例如"]', '<b>牛肉麵</b>');
    await a.save();
    await page.waitForSelector('.sheet', { state: 'detached' });
    await page.waitForFunction((b) => Number(document.querySelector('[data-testid=networth]').innerText.replace(/[^\d-]/g, '')) === b - 350, before);
    const boot = a.bootstrap();
    assert.equal(boot.balances.find((x) => x.symbol === 'TWD' && boot.accounts.find((ac) => ac.id === x.accountId).name === '錢包現金').qty, 2615);
    // 備註是純文字顯示，不會被當成 HTML
    assert.equal(await page.locator('.list b').count(), 0);
    assert.ok(await page.locator('.list').getByText('<b>牛肉麵</b>').count() > 0);
    // 復原
    await page.click('.toast button');
    await page.waitForFunction((b) => Number(document.querySelector('[data-testid=networth]').innerText.replace(/[^\d-]/g, '')) === b, before);
  });
});

test('表單驗證：缺分類、台幣帶小數會就地顯示錯誤，且不會送出', { skip }, async () => {
  await withApp({}, async (a) => {
    const { page } = a;
    await a.login(); await page.waitForSelector('[data-testid=networth]');
    const count = a.bootstrap().recent.length;
    await a.fab();
    await a.save();
    assert.match(await page.locator('.field.err .msg').first().innerText(), /請輸入金額/);
    await page.fill('input[aria-label="金額"]', '10.5');
    await a.save();
    assert.match(await page.locator('.field.err .msg').first().innerText(), /最多 0 位小數/);
    await page.fill('input[aria-label="金額"]', '10');
    await a.save();
    assert.match(await page.locator('.field.err .msg').first().innerText(), /請選擇分類/);
    assert.equal(a.s.backend.call('listTransactions').data.total, 11);
    assert.equal(count, 8);
    // 關閉後沒有新增
    await page.click('.sheet button[aria-label=關閉]');
    await page.waitForSelector('.sheet', { state: 'detached' });
  });
});

test('轉帳與換匯：畫面顯示匯率，儲存後餘額正確', { skip }, async () => {
  await withApp({}, async (a) => {
    const { page } = a;
    await a.login(); await page.waitForSelector('[data-testid=networth]');
    const before = digits(await a.networth());
    await a.fab();
    await page.click('.sheet button[data-type="轉帳"]');
    await page.fill('input[aria-label="金額"]', '5000');
    await page.selectOption('select[aria-label="轉出帳戶"]', { label: '乙銀活存' });
    await page.selectOption('select[aria-label="轉入帳戶"]', { label: '錢包現金' });
    await a.save();
    await page.waitForSelector('.sheet', { state: 'detached' });
    await page.waitForTimeout(200);
    assert.equal(digits(await a.networth()), before, '轉帳不改變淨值');
    // 換匯 TWD → USD
    await a.fab();
    await page.click('.sheet button[data-type="換匯"]');
    await page.fill('input[aria-label="賣出（付出）"]', '6400');
    await page.selectOption('select[aria-label="付款帳戶"]', { label: '乙銀活存' });
    await page.fill('input[aria-label="買入（收到）"]', '200');
    await page.selectOption('select[aria-label="入帳帳戶"]', { label: '美元活存' });
    await page.waitForFunction(() => /1 USD ≈ 32 TWD/.test(document.querySelector('.sheet').innerText));
    await a.save();
    await page.waitForSelector('.sheet', { state: 'detached' });
    const boot = a.bootstrap();
    const bal = (name, sym) => boot.balances.find((x) => x.symbol === sym && boot.accounts.find((ac) => ac.id === x.accountId).name === name).qty;
    assert.equal(bal('美元活存', 'USD'), 2700);
    assert.equal(bal('錢包現金', 'TWD'), 2965 + 5000);
    assert.equal(bal('乙銀活存', 'TWD'), 194410 - 5000 - 6400);
  });
});

test('餘額調整（對帳）：輸入實際餘額，自動算出差額', { skip }, async () => {
  await withApp({}, async (a) => {
    const { page } = a;
    await a.login(); await page.waitForSelector('[data-testid=networth]');
    const expenseBefore = a.bootstrap().month.expense;
    await a.fab();
    // 其他類型收在「更多」裡：預設隱藏，按了才展開
    assert.ok(await page.locator('[data-testid=type-extra]').isHidden(), '其他類型預設收起');
    await page.click('.sheet button[data-type="更多"]');
    await page.waitForSelector('[data-testid=type-extra]:visible');
    await page.click('.sheet button[data-type="調整"]');
    assert.match(await page.locator('.sheet button[data-type="更多"]').innerText(), /餘額調整/, '選了其他類型後，頁籤顯示目前的類型');
    await page.selectOption('select[aria-label="帳戶"]', { label: '錢包現金' });
    await page.fill('input[aria-label="實際餘額"]', '3000');
    await page.waitForFunction(() => /將調整 \+35 TWD/.test(document.querySelector('.sheet').innerText));
    await a.save();
    await page.waitForSelector('.sheet', { state: 'detached' });
    const boot = a.bootstrap();
    assert.equal(boot.balances.find((x) => boot.accounts.find((ac) => ac.id === x.accountId).name === '錢包現金').qty, 3000);
    assert.equal(boot.month.expense, expenseBefore, '調整不算收入或支出');
  });
});

test('投資頁：新增標的、設定券商帳戶，持倉正確顯示', { skip }, async () => {
  await withApp({}, async (a) => {
    const { page } = a;
    const b = a.s.backend;
    const brokerAcct = b.call('upsertAccount', { account: { name: '丁銀證券', type: '證券', defaultSymbol: 'TWD', institution: '丁銀' } }).data.account.id;

    await a.login(); await page.waitForSelector('[data-testid=networth]');
    await a.tab('invest');
    await page.waitForSelector('.subtabs');

    // 新增標的
    await page.click('[data-testid=subtab-instruments]');
    await page.click('[data-testid=add-instrument]');
    await page.waitForSelector('.sheet');
    await page.fill('.sheet input[maxlength="20"]', '2330');
    await page.fill('.sheet input[maxlength="60"]', '台積電');
    await page.click('[data-testid=instrument-save]');
    await page.waitForSelector('.sheet', { state: 'detached' });
    await page.waitForFunction(() => /2330/.test(document.body.innerText));
    assert.ok(a.bootstrap().instruments.some((i) => i.symbol === '2330' && i.name === '台積電'), '新標的已建立');

    // 設定券商（用預設值直接儲存）
    await page.click('[data-testid=subtab-brokers]');
    await page.waitForSelector('.card .item');
    await page.click('.card .item:has-text("丁銀證券")');
    await page.waitForSelector('.sheet');
    await page.click('[data-testid=broker-save]');
    await page.waitForSelector('.sheet', { state: 'detached' });
    assert.ok(b.call('bootstrap').data.brokerSettings.some((x) => x.accountId === brokerAcct && x.market === '台股'), '券商設定已建立');

    // 買入 2330，確認持倉頁顯示正確
    await a.fab();
    // 支出表單選到證券帳戶：自動露出買入／賣出／股息
    assert.ok(await page.locator('[data-testid=type-extra]').isHidden());
    await page.selectOption('select[aria-label="付款帳戶"]', { label: '丁銀證券' });
    await page.waitForSelector('[data-testid=type-extra]:visible');
    await page.click('.sheet button[data-type="買入"]');
    await page.selectOption('select[aria-label="標的"]', { label: '2330　台積電' });
    await page.selectOption('select[aria-label="證券帳戶（存入股票）"]', { label: '丁銀證券' });
    await page.fill('input[aria-label="成交股數"]', '100');
    await page.fill('input[aria-label="成交金額（TWD）"]', '100000');
    await page.selectOption('select[aria-label="付款帳戶"]', { label: '乙銀活存' });
    await page.fill('input[aria-label="實付金額"]', '100000');
    await a.save();
    await page.waitForSelector('.sheet', { state: 'detached' });

    await page.click('.subtabs button:has-text("持倉")');
    await page.waitForFunction(() => /台積電/.test(document.body.innerText) && /缺價格/.test(document.body.innerText));
    const holdings = b.call('getHoldings', {}).data;
    const pos = holdings.positions.find((p) => p.symbol === '2330');
    assert.equal(pos.qty, 100);
    assert.equal(pos.costNative, 100000);
    // 持倉依帳戶分組：標題有帳戶名、檔數、市值小計；可收合並記住
    const group = page.locator('[data-testid=holding-group]');
    assert.equal(await group.count(), 1);
    assert.match(await group.innerText(), /1 檔/);
    await group.click();
    await page.waitForFunction(() => document.querySelector('[data-testid=holding-group]').getAttribute('aria-expanded') === 'false');
    assert.equal(await page.locator('[data-testid=holding-group] + ul').isVisible(), false);
    await page.reload(); await page.waitForSelector('[data-testid=holding-group]');
    assert.equal(await page.locator('[data-testid=holding-group]').getAttribute('aria-expanded'), 'false');
  });
});

test('交易清單：篩選、開啟詳情、編輯、作廢、顯示已作廢並還原', { skip }, async () => {
  await withApp({}, async (a) => {
    const { page } = a;
    await a.login(); await page.waitForSelector('[data-testid=networth]');
    await a.tab('tx');
    await page.waitForSelector('.list .item');
    await page.fill('input[type=search]', '房租');
    await page.waitForFunction(() => document.querySelectorAll('.list .item').length === 1);
    await page.click('.list .item');
    await page.waitForSelector('.sheet');
    assert.match(await page.locator('.sheet').innerText(), /房租/);
    await page.click('.sheet button:has-text("編輯")');
    await page.waitForSelector('.sheet input[aria-label="金額"]');
    await page.fill('.sheet input[aria-label="金額"]', '12500');
    await a.save();
    await page.waitForSelector('.sheet', { state: 'detached' });
    await page.waitForFunction(() => /12,500/.test((document.querySelector('.list') || { innerText: '' }).innerText));
    // 作廢
    await page.click('.list .item');
    await page.click('.sheet button:has-text("作廢")');
    await page.click('.sheet button:has-text("作廢") >> nth=-1');
    await page.waitForFunction(() => /沒有符合條件/.test(document.body.innerText));
    await page.check('text=顯示已作廢、略過的交易');
    await page.waitForSelector('.list .item.voided');
    await page.click('.list .item.voided');
    await page.click('.sheet button:has-text("還原")');
    await page.waitForFunction(() => !document.querySelector('.list .item.voided'));
    assert.equal(a.s.backend.call('listTransactions', { filters: { q: '房租' } }).data.items[0].srcQty, 12500);
  });
});

test('樂觀更新：儲存後視窗立刻關閉、淨值立刻更新；後端失敗會自動還原並提示', { skip }, async () => {
  await withApp({}, async (a) => {
    const { page } = a;
    await a.login(); await page.waitForSelector('[data-testid=networth]');
    const before = digits(await a.networth());
    // 讓 addTransaction 這一筆請求回「系統忙碌」（其他請求照常）
    await page.route('**/api', async (route) => {
      const body = JSON.parse(route.request().postData() || '{}');
      if (body.action === 'addTransaction') await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: false, error: { code: 'BUSY', message: '系統忙碌中，請稍後再試' } }) });
      else await route.continue();
    });
    await a.fab();
    await page.fill('input[aria-label="金額"]', '500');
    await page.selectOption('select[aria-label="付款帳戶"]', { label: '錢包現金' });
    await a.pickCategory('飲食', '午餐');
    await a.save();
    await page.waitForSelector('.sheet', { state: 'detached' });
    // 先看到樂觀更新後的淨值，再被還原
    await page.waitForFunction((b) => Number(document.querySelector('[data-testid=networth]').innerText.replace(/[^\d-]/g, '')) === b, before);
    await page.waitForSelector('.toast.bad');
    assert.match(await page.locator('.toast.bad').innerText(), /儲存失敗，已還原/);
    assert.equal(await page.locator('.toast.bad button').innerText(), '重試');
    const boot = a.bootstrap();
    assert.equal(boot.recent.length, (a.s.backend.call('bootstrap').data.recent || []).length);
    await page.unroute('**/api');
    // 按「重試」會把剛才的內容帶回表單，再儲存一次就成功
    await page.click('.toast.bad button');
    await page.waitForSelector('.sheet');
    assert.equal(await page.inputValue('input[aria-label="金額"]'), '500');
    await a.save();
    await page.waitForSelector('.sheet', { state: 'detached' });
    await page.waitForFunction((b) => Number(document.querySelector('[data-testid=networth]').innerText.replace(/[^\d-]/g, '')) === b - 500, before);
  });
});

test('本機快取秒開：重新整理時先顯示上次的資料，不用等後端；背景更新完成後顯示更新時間', { skip }, async () => {
  await withApp({}, async (a) => {
    const { page } = a;
    await a.login(); await page.waitForSelector('[data-testid=networth]');
    await page.waitForFunction(() => /更新於/.test(document.body.innerText));
    assert.ok(await page.evaluate(() => !!localStorage.getItem('fin.cache')));
    // 讓 bootstrap 慢 3 秒：畫面仍應立刻出現（用快取），而且顯示「更新中…」
    await page.route('**/api', async (route) => {
      const body = JSON.parse(route.request().postData() || '{}');
      if (body.action === 'bootstrap') await new Promise((r) => setTimeout(r, 3000));
      await route.continue();
    });
    const t0 = Date.now();
    await page.reload();
    await page.waitForSelector('[data-testid=networth]');
    assert.ok(Date.now() - t0 < 2500, '有快取時應該不用等 bootstrap 就顯示畫面');
    assert.match(await page.locator('body').innerText(), /更新中…/);
    assert.equal(await page.locator('[data-testid=sync-pill]').innerText(), '更新中…', '右上角同步小標示');
    await page.waitForFunction(() => !/更新中…/.test(document.body.innerText), null, { timeout: 8000 });
    await page.unroute('**/api');
    assert.ok(!(await page.locator('[data-testid=sync-pill]').evaluate((el) => el.classList.contains('show'))), '沒事時小標示隱藏');
    // 過了午夜（畫面上的 today 不是今天）：30 秒檢查或切回前景時自動重新整理
    let boots = 0;
    await page.route('**/api', async (route) => { const b = JSON.parse(route.request().postData() || '{}'); if (b.action === 'bootstrap') boots++; await route.continue(); });
    await page.evaluate(async () => { const m = await import('./js/store.js'); m.state.data.today = '2000-01-01'; document.dispatchEvent(new Event('visibilitychange')); });
    await page.waitForFunction(async () => { const m = await import('./js/store.js'); return m.state.data.today !== '2000-01-01' && !m.state.refreshing; });
    assert.equal(boots, 1, '換日後自動抓一次');
    // 從背景切回來不到 5 分鐘、也沒換日：不重抓
    await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
    await page.waitForTimeout(300);
    assert.equal(boots, 1);
    // 正在輸入框打字時背景更新完不重畫（保留焦點）；離開輸入框才重畫
    await a.tab('tx');
    await page.waitForSelector('input[aria-label="搜尋"]');
    await page.fill('input[aria-label="搜尋"]', '午餐');
    await page.evaluate(async () => { const m = await import('./js/data.js'); await m.refresh(); });
    assert.equal(await page.evaluate(() => document.activeElement && document.activeElement.getAttribute('aria-label')), '搜尋', '打字中不被背景更新打斷');
    assert.equal(await page.locator('input[aria-label="搜尋"]').inputValue(), '午餐');
    await page.unroute('**/api');
  });
});

test('帳戶頁：同一家銀行兩個以上帳戶時，標題顯示各幣別合計（不同幣別不混加）', { skip }, async () => {
  await withApp({}, async (a) => {
    const { page } = a;
    await a.login(); await page.waitForSelector('[data-testid=networth]');
    await a.tab('accounts');
    const head = page.locator('[data-testid=inst-total][data-inst="乙銀銀行"]');
    await head.waitFor();
    const boot = a.bootstrap();
    const ids = boot.accounts.filter((x) => x.institution === '乙銀銀行' && ['銀行', '數位錢包', '現金'].includes(x.type)).map((x) => x.id);
    const twd = boot.balances.filter((b) => ids.includes(b.accountId) && b.symbol === 'TWD').reduce((s, b) => s + b.qty, 0);
    const text = await head.innerText();
    assert.match(text, /^合計 NT\$/);
    assert.ok(text.includes('NT$' + twd.toLocaleString('en-US')), text);
    assert.match(text, /US\$2,500\.00/);
    // 只有一個帳戶的機構不顯示合計
    assert.equal(await page.locator('[data-testid=inst-total][data-inst="其他"]').count(), 0);
  });
});

test('投資頁：按「更新價格」會立即更新價格並提示；1 分鐘內再按會提示稍後再試', { skip }, async () => {
  await withApp({}, async (a) => {
    const { page } = a;
    await a.login(); await page.waitForSelector('[data-testid=networth]');
    await a.tab('invest');
    await page.click('[data-testid=refresh-prices]');
    await page.waitForFunction(() => /價格已更新（\d+ 檔）/.test(document.body.innerText));
    await page.waitForSelector('[data-testid=refresh-prices]:not([disabled])');
    await page.click('[data-testid=refresh-prices]');
    await page.waitForFunction(() => /剛更新過，請 \d+ 秒後再試/.test(document.body.innerText));
  });
});

test('投資頁持倉：第二次進來先顯示上次的結果（不再「載入中…」），背景更新；重新整理後也用快取', { skip }, async () => {
  await withApp({}, async (a) => {
    const { page } = a;
    await a.login(); await page.waitForSelector('[data-testid=networth]');
    await a.tab('invest');
    await page.waitForFunction(() => !/載入中…/.test(document.querySelector('main').innerText));
    let calls = 0;
    await page.route('**/api', async (route) => {
      const body = JSON.parse(route.request().postData() || '{}');
      if (body.action === 'getHoldings') { calls++; await new Promise((r) => setTimeout(r, 1500)); }
      await route.continue();
    });
    await a.tab('home'); await a.tab('invest');
    assert.doesNotMatch(await page.locator('main').innerText(), /載入中…/, '有快取時直接顯示');
    await page.waitForTimeout(300);
    assert.equal(calls, 0, '資料沒變、5 分鐘內不重抓');
    await page.reload(); // 網址還在 #/invest：有快取的話不用等後端（後端被故意延遲 1.5 秒）就會畫出持倉
    await page.waitForFunction(() => /目前沒有投資部位|未實現損益/.test(document.querySelector('main') ? document.querySelector('main').innerText : ''), null, { timeout: 8000 });
    assert.equal(await page.locator('[data-testid=holdings-status]').innerText(), '更新中…', '先畫快取，背景才在抓新資料');
    await page.waitForFunction(() => !/更新中…/.test(document.querySelector('main').innerText), null, { timeout: 10000 });
    assert.ok(calls >= 1 && calls <= 2, `背景更新次數 ${calls}`);
    await page.unroute('**/api');
  });
});

test('後端回應被轉址成 GET（回「後端運作中」）時自動重送；不完整的舊快取不會畫出來；連續失敗會還原並提示沒有寫入', { skip }, async () => {
  await withApp({}, async (a) => {
    const { page } = a;
    await a.login(); await page.waitForSelector('[data-testid=networth]');
    await page.waitForFunction(() => /更新於/.test(document.body.innerText));
    const before = digits(await a.networth());
    // 1) 快取被寫成不完整的資料（沒有 accounts）：重新整理後不能出現「畫面發生錯誤」
    await page.evaluate(() => { const c = JSON.parse(localStorage.getItem('fin.cache')); c.data = { name: 'finance-web', version: '0.9.0', message: '後端運作中。請用網頁版登入使用。' }; localStorage.setItem('fin.cache', JSON.stringify(c)); });
    // 2) 第一次 bootstrap 回舊版 doGet 訊息（沒有 via）、第二次回新版（via:'GET'）、第一次記帳也回 via:'GET'：都代表後端沒有執行
    const oldStyle = JSON.stringify({ ok: true, data: { name: 'finance-web', version: '0.9.0', message: '後端運作中。請用網頁版登入使用。' } });
    const newStyle = JSON.stringify({ ok: true, via: 'GET', data: { name: 'finance-web', version: '0.9.15', message: '後端運作中。請用網頁版登入使用。' } });
    const queue = { bootstrap: [oldStyle, newStyle], addTransaction: [newStyle] };
    await page.route('**/api', async (route) => {
      const body = JSON.parse(route.request().postData() || '{}');
      const q = queue[body.action];
      if (q && q.length) return route.fulfill({ status: 200, contentType: 'application/json', body: q.shift() });
      return route.continue();
    });
    await page.reload();
    await page.waitForSelector('[data-testid=networth]');
    assert.doesNotMatch(await page.locator('body').innerText(), /畫面發生錯誤/);
    assert.equal(digits(await a.networth()), before);
    assert.equal(queue.bootstrap.length, 0, '被轉址的 bootstrap 有自動重送');
    await a.fab();
    await page.fill('input[aria-label="金額"]', '120');
    await page.selectOption('select[aria-label="付款帳戶"]', { label: '錢包現金' });
    await a.pickCategory('飲食', '午餐');
    await a.save();
    await page.waitForFunction((b) => Number(document.querySelector('[data-testid=networth]').innerText.replace(/[^\d-]/g, '')) === b - 120, before);
    const countOf = (n) => a.s.backend.call('listTransactions', { filters: {}, limit: 200 }).data.items.filter((t) => Number(t.srcQty) === n).length;
    for (let i = 0; i < 50 && countOf(120) === 0; i++) await page.waitForTimeout(100);
    await page.waitForTimeout(1500); // 等重送與背景重新整理都結束
    assert.equal(queue.addTransaction.length, 0);
    assert.equal(countOf(120), 1, '重送後只記了一筆');
    assert.doesNotMatch(await page.locator('body').innerText(), /儲存失敗/);
    assert.ok(await page.evaluate(() => Array.isArray(JSON.parse(localStorage.getItem('fin.cache')).data.accounts)), '快取已換成完整資料');

    // 3) 連續 3 次都被轉址：不能假裝成功，要還原並提示「沒有寫入」，可以按重試
    queue.addTransaction = [newStyle, newStyle, newStyle];
    const mid = digits(await a.networth());
    await a.fab();
    await page.fill('input[aria-label="金額"]', '77');
    await page.selectOption('select[aria-label="付款帳戶"]', { label: '錢包現金' });
    await a.pickCategory('飲食', '午餐');
    await a.save();
    await page.waitForFunction(() => /儲存失敗，已還原.*沒有寫入/.test(document.body.innerText), null, { timeout: 15000 });
    await page.waitForFunction((b) => Number(document.querySelector('[data-testid=networth]').innerText.replace(/[^\d-]/g, '')) === b, mid);
    assert.equal(countOf(77), 0, '後端沒有這筆');
    await page.unroute('**/api');
  });
});

test('信用卡總覽：帳戶頁依類型分區可收合；同銀行合併帳單只顯示一列；總覽頁看待繳與繳款日；一鍵記繳款', { skip }, async () => {
  await withApp({}, async (a) => {
    const { page, s } = a;
    const be = s.backend;
    const acct = (name, inst) => be.call('upsertAccount', { account: { name, type: '信用卡', defaultSymbol: 'TWD', institution: inst } }).data.account.id;
    const fA = acct('丙銀-子卡一', '丙銀'), fB = acct('丙銀-子卡二', '丙銀');
    const today = be.ctx.FinDates.today(Date.now());
    const day = (n) => be.ctx.FinDates.addDays(today, n);
    const dom = (d) => Number(d.slice(8, 10));
    // 結帳日＝5 天前的那個日子、繳款日＝7 天後的那個日子：上期帳單已結、還沒到繳款日
    const statementDay = dom(day(-5)), dueDay = dom(day(7));
    for (const id of [fA, fB]) assert.ok(be.call('upsertCardSettings', { card: { accountId: id, statementDay, dueDay, limit: 300000, limitGroup: '丙銀' } }).ok);
    const cats = be.call('bootstrap').data.categories;
    const food = cats.find((c) => c.name === '午餐' && c.type === '支出').id;
    assert.ok(be.call('addTransaction', { tx: { type: '支出', date: day(-20), srcAccount: fA, srcSymbol: 'TWD', srcQty: 4000, categoryId: food } }).ok);
    assert.ok(be.call('addTransaction', { tx: { type: '支出', date: day(-15), srcAccount: fB, srcSymbol: 'TWD', srcQty: 6000, categoryId: food } }).ok);
    const ov = be.call('getCardOverview', {}).data;
    const bankC = ov.items.find((x) => x.name === '丙銀');
    assert.equal(bankC.statementAmountDue, 10000);

    await a.login(); await page.waitForSelector('[data-testid=networth]');
    const before = digits(await a.networth());
    // 首頁提醒卡
    await page.waitForSelector('[data-testid=card-due-notice]');
    assert.match(await page.locator('[data-testid=card-due-notice]').innerText(), /信用卡待繳/);

    // 帳戶頁：分區＋信用卡區只有「丙銀」一列（2 張卡）與未設定的丁銀卡一列
    await a.tab('accounts');
    await page.waitForSelector('[data-section=cards]');
    const cardRows = page.locator('[data-card-group]');
    assert.equal(await cardRows.count(), 2);
    assert.match(await page.locator('[data-card-group="丙銀"]').innerText(), /2 張卡/);
    assert.equal(await page.locator('[data-account="丙銀-子卡一"]').count(), 0, '個別卡片不再各自攤在清單裡');
    // 收合「現金與銀行」並重新整理後仍保持收合
    await page.click('[data-section=cash]');
    assert.equal(await page.locator('[data-section=cash]').getAttribute('aria-expanded'), 'false');
    await page.reload(); await page.waitForSelector('[data-section=cash]');
    assert.equal(await page.locator('[data-section=cash]').getAttribute('aria-expanded'), 'false');
    await page.click('[data-section=cash]');

    // 信用卡總覽子分頁
    await page.click('[data-testid=subtab-cards]');
    await page.waitForSelector('[data-testid=card-total-due]');
    assert.equal(digits(await page.locator('[data-testid=card-total-due]').innerText()), 10000);
    await page.click('[data-card-group="丙銀"]');
    await page.waitForSelector('.sheet');
    const sheetText = await page.locator('.sheet').innerText();
    assert.match(sheetText, /合併帳單（2 張卡）/);
    assert.match(sheetText, /丙銀-子卡一/); assert.match(sheetText, /丙銀-子卡二/);
    // 一鍵記繳款：轉帳表單預帶目的帳戶與金額
    await page.click('[data-testid=card-pay]');
    await page.waitForSelector('[data-testid=tx-save]');
    assert.equal(await page.inputValue('input[aria-label="金額"]'), '10000');
    assert.equal(await page.locator('select[aria-label="轉入帳戶"] option:checked').innerText(), '丙銀-子卡一', '轉入帳戶預帶合併帳單的第一張卡');
    await page.selectOption('select[aria-label="轉出帳戶"]', { label: '乙銀活存' });
    await a.save();
    await page.waitForSelector('.sheet', { state: 'detached' });
    await page.waitForFunction(() => Number(document.querySelector('[data-testid=card-total-due]').innerText.replace(/[^\d-]/g, '')) === 0, null, { timeout: 15000 });
    const ov2 = be.call('getCardOverview', {}).data;
    assert.equal(ov2.items.find((x) => x.name === '丙銀').statementAmountDue, 0);
    assert.equal(ov2.items.find((x) => x.name === '丙銀').paid, true);
    await a.tab('home'); await page.waitForSelector('[data-testid=networth]');
    assert.equal(digits(await a.networth()), before, '轉帳繳卡費不影響淨值');
    assert.equal(await page.locator('[data-testid=card-due-notice]').count(), 0, '繳清後首頁不再提醒');
  });
});

test('A 組：商家／標籤／外幣欄位、轉帳手續費、跨月搜尋、首頁待辦卡', { skip }, async () => {
  await withApp({}, async (a) => {
    const { page, s } = a;
    const be = s.backend;
    await a.login(); await page.waitForSelector('[data-testid=networth]');
    const before = digits(await a.networth());
    // 支出：商家＋標籤＋外幣金額
    await a.fab();
    await page.fill('input[aria-label="金額"]', '2500');
    await page.selectOption('select[aria-label="付款帳戶"]', { label: '錢包現金' });
    await a.pickCategory('飲食', '午餐');
    await page.fill('input[aria-label="商家"]', '一蘭拉麵');
    await page.click('[data-testid=tx-more]');
    await page.fill('input[aria-label="標籤"]', '日本旅遊, 美食');
    await page.fill('input[aria-label="原幣金額"]', '11800');
    await page.selectOption('select[aria-label="原幣"]', 'JPY');
    await a.save();
    await page.waitForSelector('.sheet', { state: 'detached' });
    await page.waitForFunction((b) => Number(document.querySelector('[data-testid=networth]').innerText.replace(/[^\d-]/g, '')) === b - 2500, before);
    await page.waitForFunction(() => /一蘭拉麵/.test(document.body.innerText));
    const tx = be.call('listTransactions', { filters: { q: '一蘭' } }).data.items[0];
    assert.equal(tx.merchant, '一蘭拉麵'); assert.equal(tx.tags, '日本旅遊,美食'); assert.equal(tx.fxSymbol, 'JPY'); assert.equal(tx.fxQty, 11800);
    // 詳情顯示商家／原幣／標籤
    await page.locator('.list').getByText('一蘭拉麵').first().click();
    await page.waitForSelector('.sheet');
    const detail = await page.locator('.sheet').innerText();
    assert.match(detail, /商家/); assert.match(detail, /¥11,800|JPY/); assert.match(detail, /日本旅遊/);
    await page.click('.sheet [aria-label="關閉"]');
    await page.waitForSelector('.sheet', { state: 'detached' });

    // 轉帳＋手續費 → 兩筆同群組
    await a.fab();
    await page.click('.sheet button[data-type="轉帳"]');
    await page.fill('input[aria-label="金額"]', '3000');
    await page.selectOption('select[aria-label="轉出帳戶"]', { label: '乙銀活存' });
    await page.selectOption('select[aria-label="轉入帳戶"]', { label: '錢包現金' });
    await page.fill('input[aria-label="手續費"]', '15');
    await a.save();
    await page.waitForSelector('.sheet', { state: 'detached' });
    await page.waitForFunction((b) => Number(document.querySelector('[data-testid=networth]').innerText.replace(/[^\d-]/g, '')) === b - 2500 - 15, before);
    const fee = be.call('listTransactions', { filters: { q: '手續費' } }).data.items[0];
    assert.equal(fee.srcQty, 15); assert.ok(fee.groupId);
    // 編輯那筆轉帳：說明另外記了手續費，並列出手續費那筆
    const main = be.call('listTransactions', { filters: { groupId: fee.groupId } }).data.items.find((x) => x.type === '轉帳');
    await page.evaluate(async (t) => { const m = await import('./js/views/txform.js'); m.openTxForm({ tx: t }); }, main);
    await page.waitForFunction(() => /新增時另外記了一筆手續費[\s\S]*支出 NT\$15/.test(document.querySelector('[data-testid=group-editing]')?.innerText || ''));
    await page.click('.sheet button[aria-label="關閉"]');
    await page.waitForSelector('.sheet', { state: 'detached' });

    // 跨月搜尋：把一筆交易改到上個月，關鍵字仍找得到
    const boot = be.call('bootstrap').data;
    const old = boot.recent.find((t) => t.merchant === '一蘭拉麵');
    const lastMonth = be.ctx.FinDates.addDays(boot.today, -40);
    assert.ok(be.call('updateTransaction', { id: old.id, expectedUpdatedAt: old.updatedAt, tx: { ...old, date: lastMonth } }).ok);
    await a.tab('tx');
    await page.fill('input[aria-label="搜尋"]', '一蘭');
    await page.waitForSelector('[data-testid=search-scope]');
    assert.match(await page.locator('[data-testid=search-scope]').innerText(), /全部期間共 1 筆/);
    assert.ok(await page.locator('.list').getByText('一蘭拉麵').count() > 0, '上個月的交易也搜得到');

    // 首頁待辦卡：加一個下週到期的定期範本後出現在「未來 30 天」
    const inDays = (n) => be.ctx.FinDates.addDays(boot.today, n);
    const bank = boot.accounts.find((x) => x.name === '乙銀活存').id;
    const cat = boot.categories.find((c) => c.name === '房租房貸' && c.type === '支出').id;
    assert.ok(be.call('upsertRecurring', { recurring: { name: '房租', freq: '每月', days: [Number(inDays(7).slice(8, 10))], holiday: '不調整', startDate: inDays(7), type: '支出', srcAccount: bank, srcSymbol: 'TWD', srcQty: 20000, categoryId: cat, mode: '自動入帳' } }).ok);
    await a.tab('home');
    await page.reload(); await page.waitForSelector('[data-testid=todo-card]');
    const todo = await page.locator('[data-testid=todo-card]').innerText();
    assert.match(todo, /待辦與未來 30 天/); assert.match(todo, /房租/); assert.match(todo, /預計支出/);
  });
});

test('分期付款：記一筆勾選分期 → 淨值扣全額、帳單只算當期、清單顯示分 N 期；交易詳情可提前清償', { skip }, async () => {
  await withApp({}, async (a) => {
    const { page, s } = a;
    const be = s.backend;
    const boot0 = be.call('bootstrap').data;
    const card = boot0.accounts.find((x) => x.name === '丁銀信用卡').id;
    const today = boot0.today;
    const dom = (d) => Number(d.slice(8, 10));
    // 結帳日＝昨天那個日子（今天刷落在下一期）、繳款日＝結帳後 15 天
    const stDay = dom(be.ctx.FinDates.addDays(today, -1)), dueDay = dom(be.ctx.FinDates.addDays(today, 14));
    assert.ok(be.call('upsertCardSettings', { card: { accountId: card, statementDay: stDay, dueDay, limit: 100000 } }).ok);
    await a.login(); await page.waitForSelector('[data-testid=networth]');
    const before = digits(await a.networth());
    await a.fab();
    await page.fill('input[aria-label="金額"]', '30001');
    await page.selectOption('select[aria-label="付款帳戶"]', { label: '丁銀信用卡' });
    await page.check('[data-testid=inst-toggle]');
    await page.fill('input[aria-label="分期期數"]', '6');
    assert.match(await page.locator('[data-testid=inst-preview]').innerText(), /每期 NT\$5,000.*最後一期 NT\$5,001/, '預設零頭放末期（銀行多半這樣）');
    await a.pickCategory('購物');
    await page.fill('input[aria-label="商家"]', 'Apple');
    await a.save();
    await page.waitForSelector('.sheet', { state: 'detached' });
    await page.waitForFunction((b) => Number(document.querySelector('[data-testid=networth]').innerText.replace(/[^\d-]/g, '')) === b - 30001, before);
    await page.waitForFunction(() => /分 6 期/.test(document.body.innerText));
    const d = be.call('bootstrap').data;
    assert.equal(d.installments.length, 1);
    const ov = d.cardOverview.items.find((x) => x.name === '丁銀信用卡');
    assert.equal(ov.installmentRemaining, 25001, '本期第 1 期 5,000，之後第 2～6 期 25,001（含零頭）未出帳');
    assert.equal(ov.currentSpend, 5000 + 0, '本期消費只算第 1 期（demo 裡這張卡其他消費都在更早的週期）');
    // 信用卡總覽點進去看到分期中
    await a.tab('accounts');
    await page.click('[data-testid=subtab-cards]');
    await page.click('[data-card-group="丁銀信用卡"]');
    await page.waitForSelector('[data-testid=inst-list]');
    assert.match(await page.locator('[data-testid=inst-list]').innerText(), /Apple[\s\S]*分 6 期/);
    await page.click('.sheet [aria-label="關閉"]'); await page.waitForSelector('.sheet', { state: 'detached' });
    // 編輯：表單顯示目前的分期設定（不能在這裡改），存檔後分期還在
    await a.tab('tx');
    await page.locator('.list').getByText('分 6 期').first().click();
    await page.waitForSelector('.sheet');
    await page.getByRole('button', { name: '編輯' }).click();
    await page.waitForSelector('[data-testid=inst-editing]');
    assert.match(await page.locator('[data-testid=inst-editing]').innerText(), /分 6 期[\s\S]*零頭放末期/);
    await page.click('.sheet [aria-label="關閉"]'); await page.waitForSelector('.sheet', { state: 'detached' });
    // 交易詳情 → 零頭改放首期
    await page.locator('.list').getByText('分 6 期').first().click();
    await page.waitForSelector('.sheet');
    await page.getByRole('button', { name: '零頭改放首期' }).click();
    await page.waitForFunction(() => /零頭改放首期/.test(document.body.innerText));
    await page.waitForFunction(() => !document.querySelector('.sheet'));
    assert.equal(be.call('bootstrap').data.installments[0].firstAmount, 5001);
    // 交易詳情 → 提前清償
    await page.locator('.list').getByText('分 6 期').first().click();
    await page.waitForSelector('.sheet');
    await page.getByRole('button', { name: '提前清償' }).click();
    await page.getByRole('button', { name: '提前清償' }).last().click();
    await page.waitForFunction(() => /已提前清償/.test(document.body.innerText));
    const d2 = be.call('bootstrap').data;
    assert.equal(d2.installments[0].payoffDate, d2.today);
    assert.equal(d2.cardOverview.items.find((x) => x.name === '丁銀信用卡').installmentRemaining, 0, '提前清償後全部進本期');
  });
});

test('信用卡入帳日：結帳日前刷、還沒填入帳日 → 顯示「可能列入下期」與提醒；填上入帳日後帳單期別跟銀行一致', { skip }, async () => {
  await withApp({}, async (a) => {
    const { page, s } = a;
    const be = s.backend;
    const card = be.call('upsertAccount', { account: { name: 'E2E卡', type: '信用卡', defaultSymbol: 'TWD', institution: 'E2E銀行' } }).data.account.id;
    const today = be.ctx.FinDates.today(Date.now());
    const day = (n) => be.ctx.FinDates.addDays(today, n);
    const dom = (d) => Number(d.slice(8, 10));
    // 上期結帳日＝15 天前、繳款日＝3 天前（已過繳款日）；結帳日前一天刷了一筆 137，還沒填入帳日
    assert.ok(be.call('upsertCardSettings', { card: { accountId: card, statementDay: dom(day(-15)), dueDay: dom(day(-3)), limit: 50000 } }).ok);
    const food = be.call('bootstrap').data.categories.find((c) => c.name === '午餐' && c.type === '支出').id;
    assert.ok(be.call('addTransaction', { tx: { type: '支出', date: day(-16), srcAccount: card, srcSymbol: 'TWD', srcQty: 137, categoryId: food, merchant: '結帳前小吃' } }).ok);
    const item = be.call('getCardOverview', {}).data.items.find((x) => x.name === 'E2E卡');
    assert.equal(item.statementAmountDue, 137);
    assert.equal(item.dueLikelyNextPeriod, true);
    assert.equal(item.overdue, false, '待繳全是結帳日前未入帳的消費：不當成逾期');

    await a.login(); await page.waitForSelector('[data-testid=networth]');
    await a.tab('accounts');
    await page.click('[data-testid=subtab-cards]');
    await page.waitForSelector('[data-card-group="E2E卡"]');
    assert.match(await page.locator('[data-card-group="E2E卡"]').innerText(), /可能列入下期/);
    await page.click('[data-card-group="E2E卡"]');
    await page.waitForSelector('[data-testid=near-close-notice]');
    assert.match(await page.locator('[data-testid=near-close-notice]').innerText(), /還沒填入帳日[\s\S]*不用理會/);
    await page.click('.sheet [aria-label="關閉"]'); await page.waitForSelector('.sheet', { state: 'detached' });

    // 編輯那筆消費：在「更多」填上入帳日（結帳後 2 天）
    await a.tab('tx');
    await page.fill('input[aria-label="搜尋"]', '結帳前小吃');
    await page.locator('.list').getByText('結帳前小吃').first().click();
    await page.waitForSelector('.sheet');
    await page.getByRole('button', { name: '編輯' }).click();
    await page.waitForSelector('[data-testid=tx-save]');
    await page.click('[data-testid=tx-more]');
    assert.match(await page.locator('[data-testid=tx-more]').innerText(), /收起/);
    await page.fill('input[aria-label="信用卡入帳日"]', day(-13));
    await a.save();
    await page.waitForSelector('.sheet', { state: 'detached' });
    let tx = null;
    for (let i = 0; i < 50 && !(tx && tx.settleDate); i++) { await page.waitForTimeout(100); tx = be.call('listTransactions', { filters: { q: '結帳前小吃' } }).data.items[0]; }
    assert.equal(tx.settleDate, day(-13));
    const item2 = be.call('getCardOverview', {}).data.items.find((x) => x.name === 'E2E卡');
    assert.equal(item2.statementAmountDue, 0, '填了入帳日：列入下一期，上期不再有待繳');
    assert.equal(item2.currentSpend, 137);
    // 詳情顯示入帳日；入帳日早於消費日會被擋
    await a.tab('home'); await a.tab('tx');
    await page.fill('input[aria-label="搜尋"]', '結帳前小吃');
    await page.locator('.list').getByText('結帳前小吃').first().click();
    await page.waitForSelector('.sheet');
    assert.match(await page.locator('.sheet').innerText(), /信用卡入帳日/);
    await page.getByRole('button', { name: '編輯' }).click();
    await page.waitForSelector('[data-testid=tx-save]');
    await page.fill('input[aria-label="信用卡入帳日"]', day(-20));
    await page.click('[data-testid=tx-save]');
    await page.waitForFunction(() => /入帳日不能早於消費日/.test(document.body.innerText));
  });
});

test('首頁淨資產走勢：只有今天時顯示說明；有過去的快照後畫出走勢與變化；設定頁可以立即備份', { skip }, async () => {
  await withApp({}, async (a) => {
    const { page, s } = a;
    const be = s.backend;
    await a.login(); await page.waitForSelector('[data-testid=networth]');
    await page.waitForSelector('[data-testid=nw-trend]');
    await page.waitForFunction(() => /明天起就能看到走勢/.test(document.querySelector('[data-testid=nw-trend]').innerText));
    // 補 3 天前、1 天前的快照（模擬每天排程記錄），重新整理首頁後畫出走勢
    const now = be.state.clock.now;
    const today = be.ctx.FinDates.today(now);
    const nwToday = Math.round(be.call('bootstrap').data.netWorth.total);
    be.ctx.FinRepo.reset();
    be.ctx.FinRepo.append('snapshots', [
      { date: be.ctx.FinDates.addDays(today, -3), netWorth: nwToday - 5000, assets: nwToday, liabilities: 5000 },
      { date: be.ctx.FinDates.addDays(today, -1), netWorth: nwToday - 2000, assets: nwToday, liabilities: 2000 },
    ]);
    await page.click('button[aria-label="重新整理"]');
    await page.waitForSelector('[data-testid=nw-trend] svg.nw-chart');
    assert.match(await page.locator('[data-testid=nw-trend-diff]').innerText(), /\+NT\$5,000/);
    await page.click('[data-testid=nw-trend] .chip >> text=全部');
    await page.waitForSelector('[data-testid=nw-trend] .chip.on >> text=全部');
    const box = await page.locator('[data-testid=nw-trend] svg').boundingBox();
    await page.mouse.move(box.x + 5, box.y + box.height / 2);
    await page.waitForFunction(() => /淨資產 NT\$/.test(document.querySelector('.nw-tip').innerText));
    // 設定頁：立即備份
    await a.tab('settings');
    await page.waitForSelector('[data-testid=backup-block]');
    await page.waitForFunction(() => /還沒有備份過/.test(document.querySelector('[data-testid=backup-block]').innerText));
    await page.click('[data-testid=backup-now]');
    await page.waitForFunction(() => /已備份：財務管理系統備份/.test(document.body.innerText));
    await page.waitForFunction(() => /上次備份/.test(document.querySelector('[data-testid=backup-block]').innerText));
    assert.equal(be.state.drive.files.filter((f) => !f.trashed).length, 1);
  });
});

test('未來扣款日曆：首頁提醒餘額不足的帳戶；打開日曆依帳戶看累計餘額、切換依日期；沒指定扣款帳戶的另外列出', { skip }, async () => {
  await withApp({}, async (a) => {
    const { page, s } = a;
    const be = s.backend;
    const today = be.ctx.FinDates.today(Date.now());
    const day = (n) => be.ctx.FinDates.addDays(today, n);
    const dom = (d) => Number(d.slice(8, 10));
    const bank = be.call('upsertAccount', { account: { name: '扣款小帳戶', type: '銀行', defaultSymbol: 'TWD' } }).data.account.id;
    const card = be.call('upsertAccount', { account: { name: '日曆測試卡', type: '信用卡', defaultSymbol: 'TWD' } }).data.account.id;
    const card2 = be.call('upsertAccount', { account: { name: '沒設繳款帳戶卡', type: '信用卡', defaultSymbol: 'TWD' } }).data.account.id;
    assert.ok(be.call('addTransaction', { tx: { type: '調整', date: day(-10), dstAccount: bank, dstSymbol: 'TWD', dstQty: 1000, categoryId: '' } }).ok);
    // 結帳日＝5 天前、繳款日＝10 天後：上期帳單已出、還沒到繳款日
    for (const id of [card, card2]) assert.ok(be.call('upsertCardSettings', { card: { accountId: id, statementDay: dom(day(-5)), dueDay: dom(day(10)), limit: 50000, payAccountId: id === card ? bank : '' } }).ok);
    const food = be.call('bootstrap').data.categories.find((c) => c.name === '午餐' && c.type === '支出').id;
    assert.ok(be.call('addTransaction', { tx: { type: '支出', date: day(-12), srcAccount: card, srcSymbol: 'TWD', srcQty: 3000, categoryId: food } }).ok);
    assert.ok(be.call('addTransaction', { tx: { type: '支出', date: day(-12), srcAccount: card2, srcSymbol: 'TWD', srcQty: 400, categoryId: food } }).ok);

    await a.login(); await page.waitForSelector('[data-testid=networth]');
    await page.waitForSelector('[data-testid=cash-alert]');
    assert.match(await page.locator('[data-testid=cash-alert]').innerText(), /帳戶餘額可能不夠扣款[\s\S]*扣款小帳戶[\s\S]*還差 NT\$2,000/);
    await page.click('[data-testid=cash-alert]');
    await page.waitForSelector('[data-testid=cf-account][data-account="扣款小帳戶"]');
    const blk = await page.locator('[data-testid=cf-account][data-account="扣款小帳戶"]').innerText();
    assert.match(blk, /不足/); assert.match(blk, /目前 NT\$1,000/); assert.match(blk, /日曆測試卡 上期帳單/); assert.match(blk, /餘額 -NT\$2,000/);
    assert.match(await page.locator('[data-testid=cf-short]').first().innerText(), /最多還差 NT\$2,000/);
    assert.match(await page.locator('[data-testid=cf-unassigned]').innerText(), /1 筆不知道從哪個帳戶扣款/);
    assert.match(await page.locator('.sheet').innerText(), /未指定扣款帳戶[\s\S]*沒設繳款帳戶卡/);
    await page.click('.sheet .chip >> text=依日期');
    await page.waitForSelector('.sheet .chip.on >> text=依日期');
    assert.ok(await page.locator('.sheet [data-testid=cf-item]').count() >= 2);
    assert.match(await page.locator('.sheet').innerText(), /扣款小帳戶/);
    await page.click('.sheet [aria-label="關閉"]'); await page.waitForSelector('.sheet', { state: 'detached' });
    // 待辦卡底下的連結也能打開
    await page.click('[data-testid=open-cashflow]');
    await page.waitForSelector('.sheet [data-testid=cf-item]'); // 記得上次選的「依日期」
    assert.equal(await page.locator('.sheet .chip.on').first().innerText(), '30 天', '每次打開都是 30 天');
    await page.click('.sheet [aria-label="關閉"]'); await page.waitForSelector('.sheet', { state: 'detached' });
    // 待辦頁：10 天後才不夠扣款 → 「還沒到日子」標提前準備，不算進底部徽章
    await a.tab('todo');
    await page.waitForSelector('[data-testid=todo-later] [data-testid=todo-short-later]');
    assert.match(await page.locator('[data-testid=todo-later] [data-testid=todo-short-later]').innerText(), /扣款小帳戶 可能不夠扣款[\s\S]*提前準備[\s\S]*日曆測試卡[\s\S]*差 NT\$2,000/);
    assert.equal(await page.locator('[data-testid=todo-now] [data-testid=todo-short]').count(), 0);
    await page.click('[data-testid=todo-open-cashflow]');
    await page.waitForSelector('.sheet [data-testid=cf-item]');
  });
});

test('未來扣款日曆：不足時「轉帳補足」帶好轉出（剩最多的帳戶）、轉入與金額，存好後提醒消失；很久沒對帳的提醒先對帳，餘額相符可記為已對帳', { skip }, async () => {
  await withApp({}, async (a) => {
    const { page, s } = a;
    const be = s.backend;
    const today = be.ctx.FinDates.today(Date.now());
    const day = (n) => be.ctx.FinDates.addDays(today, n);
    const dom = (d) => Number(d.slice(8, 10));
    const bank = be.call('upsertAccount', { account: { name: '繳卡費小帳戶', type: '銀行', defaultSymbol: 'TWD' } }).data.account.id;
    const rich = be.call('upsertAccount', { account: { name: '薪轉大帳戶', type: '銀行', defaultSymbol: 'TWD' } }).data.account.id;
    const poor = be.call('upsertAccount', { account: { name: '零錢帳戶', type: '銀行', defaultSymbol: 'TWD' } }).data.account.id;
    const card = be.call('upsertAccount', { account: { name: '補足測試卡', type: '信用卡', defaultSymbol: 'TWD' } }).data.account.id;
    const cats = be.call('bootstrap').data.categories;
    const inc = cats.find((c) => c.type === '收入').id;
    const food = cats.find((c) => c.name === '午餐' && c.type === '支出').id;
    // 用收入（不是調整）放錢進去：繳卡費小帳戶從沒對帳過
    for (const [id, q] of [[bank, 500], [rich, 900000], [poor, 3000]]) assert.ok(be.call('addTransaction', { tx: { type: '收入', date: day(-20), dstAccount: id, dstSymbol: 'TWD', dstQty: q, categoryId: inc } }).ok);
    assert.ok(be.call('upsertCardSettings', { card: { accountId: card, statementDay: dom(day(-5)), dueDay: dom(day(10)), limit: 50000, payAccountId: bank } }).ok);
    assert.ok(be.call('addTransaction', { tx: { type: '支出', date: day(-12), srcAccount: card, srcSymbol: 'TWD', srcQty: 3000, categoryId: food } }).ok);

    await a.login(); await page.waitForSelector('[data-testid=networth]');
    await page.click('[data-testid=open-cashflow]');
    await page.waitForSelector('.sheet [data-testid=cf-short]');
    assert.equal(await page.locator('.sheet .chip.on').first().innerText(), '30 天', '預設 30 天');
    const notice = await page.locator('[data-testid=cf-short]').innerText();
    assert.match(notice, /建議從「薪轉大帳戶」轉/);
    assert.match(notice, /還沒對帳過/);
    assert.equal(await page.locator('[data-testid=cf-reconcile]').count(), 1);
    // 先對帳：餘額本來就對，按儲存記為已對帳（不新增調整交易）
    await page.click('[data-testid=cf-reconcile]');
    await page.waitForSelector('.sheet [data-testid=tx-save]');
    await page.fill('.sheet input[aria-label="實際餘額"]', '500');
    assert.match(await page.locator('.sheet').innerText(), /按儲存會記為「已對帳」/);
    await page.click('.sheet [data-testid=tx-save]');
    await page.waitForFunction(() => /餘額相符，已記為對帳/.test(document.body.innerText));
    for (let i = 0; i < 30 && !be.call('bootstrap').data.reconciled[bank]; i++) await page.waitForTimeout(100);
    assert.equal(be.call('bootstrap').data.reconciled[bank], today);
    assert.ok(!be.call('listTransactions', { filters: {}, limit: 50 }).data.items.some((t) => t.type === '調整' && (t.dstAccount === bank || t.srcAccount === bank)));
    // 對帳後重新打開日曆：不再提醒對帳，但還是不足 → 轉帳補足
    await page.waitForSelector('.sheet [data-testid=cf-short]');
    assert.equal(await page.locator('[data-testid=cf-reconcile]').count(), 0);
    assert.match(await page.locator('[data-testid=cf-topup]').innerText(), /轉帳補足 NT\$2,500/);
    await page.click('[data-testid=cf-topup]');
    await page.waitForSelector('.sheet [data-testid=tx-save]');
    await page.click('.sheet [data-testid=tx-save]');
    let t = null;
    for (let i = 0; i < 30 && !t; i++) { await page.waitForTimeout(100); t = be.call('listTransactions', { filters: {}, limit: 50 }).data.items.find((x) => x.type === '轉帳' && x.dstAccount === bank); }
    assert.ok(t, '有轉帳');
    assert.deepEqual([t.srcAccount, t.dstAccount, t.srcQty, t.date], [rich, bank, 2500, today]);
    assert.match(t.note, /補足扣款/);
    await page.waitForSelector('.sheet [data-testid=cf-account][data-account="繳卡費小帳戶"]');
    assert.equal(await page.locator('[data-testid=cf-short]').count(), 0, '補足後不再不足');
    assert.match(await page.locator('[data-testid=cf-account][data-account="繳卡費小帳戶"]').innerText(), /上次對帳/);
    await page.click('.sheet [aria-label="關閉"]'); await page.waitForSelector('.sheet', { state: 'detached' });
    // 帳戶詳情也看得到對帳狀態
    await a.tab('accounts');
    await page.click('text=零錢帳戶');
    await page.waitForSelector('.sheet [data-testid=reconcile-status]');
    assert.match(await page.locator('.sheet [data-testid=reconcile-status]').innerText(), /還沒對帳過/);
  });
});

test('股息：除息日自動產生待確認，定期頁顯示預估明細；確認時改稅前／匯費自動重算實收，入帳後餘額更新；可手動檢查股息', { skip }, async () => {
  await withApp({}, async (a) => {
    const { page, s } = a;
    const be = s.backend;
    const today = be.ctx.FinDates.today(Date.now());
    const day = (n) => be.ctx.FinDates.addDays(today, n);
    const roc = (d) => String(Number(d.slice(0, 4)) - 1911) + d.slice(5, 7) + d.slice(8, 10);
    const broker = be.call('upsertAccount', { account: { name: '股息證券', type: '證券', defaultSymbol: 'TWD' } }).data.account.id;
    const cma = be.call('upsertAccount', { account: { name: '股息入帳戶', type: '銀行', defaultSymbol: 'TWD' } }).data.account.id;
    assert.ok(be.call('upsertBrokerSettings', { broker: { accountId: broker, market: '台股', feeCurrency: 'TWD', calendar: '台灣', dividendAccountId: cma } }).ok);
    assert.ok(be.call('upsertInstrument', { instrument: { symbol: '00919', name: '群益台灣精選高息', type: 'ETF', quote: 'TWD', decimals: 0, priceSource: '手動', isNew: true } }).ok);
    assert.ok(be.call('addTransaction', { tx: { type: '調整', date: day(-30), dstAccount: broker, dstSymbol: '00919', dstQty: 2000, categoryId: '' } }).ok);
    be.state.urlFetch.handler = (url) => (/TWT48U_ALL/.test(url) ? { body: [{ Date: roc(today), Code: '00919', Name: '群益台灣精選高息', Exdividend: '息', CashDividend: '0.72' }] } : { body: [] });
    await a.login(); await page.waitForSelector('[data-testid=networth]');
    await a.tab('todo');
    await page.click('[data-testid=check-dividends]');
    await page.waitForSelector('[data-testid=pending-item]');
    await page.waitForSelector('[data-testid=todo-later] [data-testid=pending-item]'); // 預估發放日在一個月後：放在「還沒到日子」
    const row = await page.locator('[data-testid=pending-item]').first().innerText();
    assert.match(row, /股息　00919 群益台灣精選高息/);
    assert.match(row, /預估實收 NT\$1,430/); // 2,000 × 0.72 = 1,440 − 匯費 10
    assert.match(row, new RegExp(`除息日 ${today}　稅前 NT\\$1,440－匯費 NT\\$10`));
    await page.click('[data-testid=confirm-pending]');
    await page.waitForSelector('.sheet [data-testid=div-net]');
    assert.equal(await page.locator('.sheet [data-testid=div-net]').inputValue(), '1430');
    // 實際沒扣匯費：把匯費改成 0 → 實收自動變 1,440
    const feeInput = page.locator('.sheet label.field:has-text("匯費") input');
    await feeInput.fill('0');
    assert.equal(await page.locator('.sheet [data-testid=div-net]').inputValue(), '1440');
    await page.click('.sheet [data-testid=confirm-save]');
    await page.waitForSelector('.sheet', { state: 'detached' });
    await page.waitForSelector('[data-testid=pending-item]', { state: 'detached' });
    const t = be.call('listTransactions', { filters: { type: '股息' } }).data.items[0];
    assert.deepEqual([t.status, t.dstQty, t.fee, t.relatedSymbol], ['有效', 1440, 0, '00919']);
  });
});

test('編輯預扣稅、手續費是 0 的股息和買入：只改備註就能存、金額不變；0 和空白都可以，負數和不是數字的會擋，主要金額要大於 0', { skip }, async () => {
  await withApp({ demo: false }, async (a) => {
    const { page } = a, be = a.s.backend;
    const ok = (r) => { assert.ok(r.ok, JSON.stringify(r)); return r.data; };
    const today = be.ctx.FinDates.today(Date.now());
    const bank = ok(be.call('upsertAccount', { account: { name: '甲銀', type: '銀行', defaultSymbol: 'TWD' } })).account.id;
    const sec = ok(be.call('upsertAccount', { account: { name: '證券', type: '證券', defaultSymbol: 'TWD' } })).account.id;
    ok(be.call('upsertInstrument', { instrument: { symbol: '00905', name: 'FT臺灣Smart', type: 'ETF', market: '台股', quote: 'TWD', decimals: 0 } }));
    ok(be.call('addTransaction', { tx: { type: '股息', date: today, dstAccount: bank, dstSymbol: 'TWD', dstQty: 27082, amount: 27092, fee: 10, tax: 0, relatedSymbol: '00905', note: '股息舊' } }));
    ok(be.call('addTransaction', { tx: { type: '買入', date: today, settleDate: today, srcAccount: bank, srcSymbol: 'TWD', srcQty: 1000, dstAccount: sec, dstSymbol: '00905', dstQty: 100, amount: 1000, fee: 0, tax: 0, note: '買入舊' } }));
    await a.login(); await page.waitForSelector('[data-testid=networth]'); await a.tab('tx');
    const get = (type) => be.call('listTransactions', { filters: { type } }).data.items[0];
    const nums = (t) => [t.dstQty, t.amount, t.fee, t.tax];
    const input = (label) => page.locator(`.sheet div.field:has-text("${label}") input`);
    const edit = async (note) => { await page.click(`.item:has-text("${note}")`); await page.click('.sheet button:has-text("編輯")'); await page.waitForSelector('[data-testid=tx-save]'); };
    const saved = async (type, note) => {
      await a.save(); await page.waitForSelector('.sheet', { state: 'detached' });
      for (let i = 0; i < 50 && get(type).note !== note; i++) await page.waitForTimeout(100);
      assert.equal(get(type).note, note); await page.waitForSelector(`.item:has-text("${note}")`);
    };
    const blocked = async (label, value, message) => { await input(label).fill(value); await a.save(); await page.locator('.sheet').getByText(message).first().waitFor(); };

    // 只改備註
    await edit('股息舊'); assert.equal(await input('預扣稅').inputValue(), '0');
    await input('備註').fill('股息新'); await saved('股息', '股息新'); assert.deepEqual(nums(get('股息')), [27082, 27092, 10, 0]);
    // 負數、不是數字、主要金額 0 都擋；清空可以存，跟 0 一樣
    await edit('股息新');
    await blocked('預扣稅', '-5', '預扣稅不能是負數'); await blocked('預扣稅', 'abc', '預扣稅不是有效的數字'); await input('預扣稅').fill('');
    await blocked('手續費', '-1', '手續費不能是負數'); await input('手續費').fill('10');
    await blocked('實收金額', '0', '實收金額必須大於 0'); await input('實收金額').fill('27082');
    assert.deepEqual([get('股息').note, ...nums(get('股息'))], ['股息新', 27082, 27092, 10, 0], '擋下來的沒有存');
    await input('備註').fill('股息空白'); await saved('股息', '股息空白'); assert.deepEqual(nums(get('股息')), [27082, 27092, 10, 0]);
    // 買入的手續費、稅款也一樣
    await edit('買入舊'); await blocked('成交金額', '0', '成交金額必須大於 0'); await input('成交金額').fill('1000');
    await input('備註').fill('買入新'); await saved('買入', '買入新'); assert.deepEqual([get('買入').srcQty, ...nums(get('買入'))], [1000, 100, 1000, 0, 0]);
  });
});

test('待辦確認買入：手續費、稅款填負數或不是數字，股數、金額不是大於 0，會擋下、不入帳；手續費、稅款空白和 0 可以', { skip }, async () => {
  await withApp({ demo: false }, async (a) => {
    const { page } = a, be = a.s.backend;
    const ok = (r) => { assert.ok(r.ok, JSON.stringify(r)); return r.data; };
    const today = be.ctx.FinDates.today(Date.now());
    const bank = ok(be.call('upsertAccount', { account: { name: '甲銀', type: '銀行', defaultSymbol: 'TWD' } })).account.id;
    const sec = ok(be.call('upsertAccount', { account: { name: '證券', type: '證券', defaultSymbol: 'TWD' } })).account.id;
    ok(be.call('upsertInstrument', { instrument: { symbol: '0056', name: '元大高股息', type: 'ETF', market: '台股', quote: 'TWD', decimals: 0 } }));
    ok(be.call('upsertRecurring', { recurring: { name: '買高股息', freq: '每月', days: [Number(today.slice(8))], holiday: '不調整', startDate: today, type: '買入', srcAccount: bank, srcSymbol: 'TWD', srcQty: 1000, dstAccount: sec, dstSymbol: '0056', mode: '手動下單' } }));
    await a.login(); await page.waitForSelector('[data-testid=networth]'); await a.tab('todo');
    await page.click('[data-testid=pending-item]:has-text("買高股息") [data-testid=confirm-pending]');
    const input = (label) => page.locator(`.sheet label.field:has-text("${label}") input`);
    await input('成交股數').fill('10'); await input('成交金額').fill('1000'); await input('實付金額').fill('1000');
    for (const label of ['手續費', '稅款']) {
      for (const [v, msg] of [['-5', '不能是負數'], ['abc', '不是有效的數字']]) {
        await input(label).fill(v); await page.click('.sheet [data-testid=confirm-save]');
        await page.locator('.sheet label.field.err .msg').getByText(label + msg).waitFor();
      }
      await input(label).fill(label === '稅款' ? '0' : '');
    }
    for (const [label, name, good] of [['成交股數', '股數', '10'], ['成交金額', '成交金額', '1,000'], ['實付金額', '實付金額', '1000']]) {
      for (const [v, msg] of [['0', name + '必須大於 0'], ['-5', name + '必須大於 0'], ['abc', name + '不是有效的數字'], ['', '請輸入' + name]]) {
        await input(label).fill(v); await page.click('.sheet [data-testid=confirm-save]');
        await page.locator('.sheet label.field.err .msg').getByText(msg).waitFor();
      }
      await input(label).fill(good);
    }
    await page.waitForTimeout(300);
    const get = () => be.call('listTransactions', { filters: { type: '買入' } }).data.items[0];
    assert.equal(get().status, '待確認', '擋下來的沒有入帳');
    await page.click('.sheet [data-testid=confirm-save]'); await page.waitForSelector('.sheet', { state: 'detached' });
    const t = get(); assert.deepEqual([t.status, t.dstQty, t.srcQty, t.amount, t.fee, t.tax], ['有效', 10, 1000, 1000, 0, 0]);
  });
});

test('待辦確認支出、收入、轉帳：金額填 0、負數、文字或空白會擋下、還是待確認；千分位可以；這次要轉帳也一起擋', { skip }, async () => {
  await withApp({ demo: false }, async (a) => {
    const { page } = a, be = a.s.backend;
    const ok = (r) => { assert.ok(r.ok, JSON.stringify(r)); return r.data; };
    const today = be.ctx.FinDates.today(Date.now()), cats = be.call('bootstrap').data.categories;
    const acct = (name) => ok(be.call('upsertAccount', { account: { name, type: '銀行', defaultSymbol: 'TWD' } })).account.id;
    const bank = acct('甲銀'), bank2 = acct('乙銀');
    const rule = (name, type, o) => ok(be.call('upsertRecurring', { recurring: { name, type, freq: '每月', days: [Number(today.slice(8))], holiday: '不調整', startDate: today, mode: '提醒確認', ...o } }));
    rule('電費', '支出', { srcAccount: bank, srcSymbol: 'TWD', categoryId: cats.find((c) => c.name === '早餐').id }); // 金額未定
    rule('利息', '收入', { dstAccount: bank, dstSymbol: 'TWD', dstQty: 50, categoryId: cats.find((c) => c.name === '利息收入').id, confirmTransferTo: bank2 });
    rule('存錢', '轉帳', { srcAccount: bank, srcSymbol: 'TWD', srcQty: 100, dstAccount: bank2, dstSymbol: 'TWD', dstQty: 100 });
    await a.login(); await page.waitForSelector('[data-testid=networth]'); await a.tab('todo');
    const list = (type) => be.call('listTransactions', { filters: { type, status: '有效' } }).data.items;
    const amount = page.locator('.sheet label.field:has-text("金額（TWD）") input'), save = page.locator('.sheet [data-testid=confirm-save]');
    const open = async (name) => { await page.click(`[data-testid=pending-item]:has-text("${name}") [data-testid=confirm-pending]`); await save.waitFor(); };
    for (const [name, type] of [['電費', '支出'], ['利息', '收入'], ['存錢', '轉帳']]) {
      await open(name);
      for (const [v, msg] of [['0', '金額必須大於 0；這一期真的是 0 元的話，請按「略過」'], ['-5', '金額必須大於 0'], ['abc', '金額不是有效的數字'], ['', '請輸入金額']]) {
        await amount.fill(v); await save.click(); await page.locator('.sheet label.field.err .msg').getByText(msg, { exact: true }).waitFor();
      }
      await page.waitForTimeout(200); assert.equal(list(type).length + list('轉帳').filter((t) => t.relatedTxId).length, type === '轉帳' ? 2 : 0, name + '：擋下來的沒有入帳');
      await amount.fill('1,000'); await save.click(); await page.waitForSelector('.sheet', { state: 'detached' });
      await page.waitForSelector(`[data-testid=pending-item]:has-text("${name}")`, { state: 'detached' });
      assert.ok(list(type).some((t) => (type === '收入' ? t.dstQty : t.srcQty) === 1000), name);
      if (type === '收入') assert.equal(list('轉帳').filter((t) => t.relatedTxId && t.srcQty === 1000).length, 1, '連帶轉帳同金額');
    }
  });
});

test('首頁投資收益：本月股息＋已實現損益另列一行（不算進收入），顯示今年累計；點了到投資頁', { skip }, async () => {
  await withApp({}, async (a) => {
    const { page, s } = a;
    const be = s.backend;
    const today = be.ctx.FinDates.today(Date.now());
    const bank = be.call('upsertAccount', { account: { name: '收益銀行', type: '銀行', defaultSymbol: 'TWD' } }).data.account.id;
    assert.ok(be.call('upsertInstrument', { instrument: { symbol: '00713', name: '元大台灣高息低波', type: 'ETF', quote: 'TWD', decimals: 0, priceSource: '手動', isNew: true } }).ok);
    assert.ok(be.call('addTransaction', { tx: { type: '股息', date: today, dstAccount: bank, dstSymbol: 'TWD', dstQty: 12000, relatedSymbol: '00713' } }).ok);
    await a.login(); await page.waitForSelector('[data-testid=invest-income]');
    assert.equal(await page.locator('[data-testid=invest-month-total]').innerText(), '+NT$12,000');
    assert.equal(await page.locator('[data-testid=invest-month-div]').innerText(), '+NT$12,000');
    assert.equal(await page.locator('[data-testid=invest-month-real]').innerText(), 'NT$0');
    assert.match(await page.locator('[data-testid=invest-income]').innerText(), new RegExp(today.slice(0, 4) + ' 年累計 \\+NT\\$12,000'));
    await page.click('[data-testid=invest-income]');
    await page.waitForFunction(() => location.hash.startsWith('#/invest'));
  });
});

test('投資報表：投資頁「報表」看期間損益（未實現變化＋已實現＋股息）、每月長條、依標的；交易頁月份統計多一行投資、可篩選「投資」', { skip }, async () => {
  await withApp({}, async (a) => {
    const { page, s } = a;
    const be = s.backend;
    const today = be.ctx.FinDates.today(Date.now());
    const d0 = be.ctx.FinDates.addDays(today, -40);
    const bank = be.call('upsertAccount', { account: { name: '報表銀行', type: '銀行', defaultSymbol: 'TWD' } }).data.account.id;
    const tw = be.call('upsertAccount', { account: { name: '報表證券', type: '證券', defaultSymbol: 'TWD' } }).data.account.id;
    assert.ok(be.call('upsertInstrument', { instrument: { symbol: '0050', name: '元大台灣50', type: 'ETF', quote: 'TWD', decimals: 0, priceSource: '手動', isNew: true } }).ok);
    assert.ok(be.call('addTransaction', { tx: { type: '調整', date: d0, dstAccount: bank, dstSymbol: 'TWD', dstQty: 50000 } }).ok);
    assert.ok(be.call('addTransaction', { tx: { type: '買入', date: d0, settleDate: d0, srcAccount: bank, srcSymbol: 'TWD', srcQty: 10000, dstAccount: tw, dstSymbol: '0050', dstQty: 100, amount: 10000 } }).ok);
    assert.ok(be.call('addTransaction', { tx: { type: '股息', date: today, dstAccount: bank, dstSymbol: 'TWD', dstQty: 300, relatedSymbol: '0050' } }).ok);
    be.ctx.FinJobs.recordCloses('', [{ date: d0, symbol: '0050', close: 120 }]);
    const sh = be.ss.sheet('價格');
    const header = sh.dump()[0];
    const row = sh.dump().findIndex((r) => r[header.indexOf('標的代號')] === '0050') + 1;
    sh.poke(row, header.indexOf('上次有效價') + 1, 140);

    await a.login(); await page.waitForSelector('[data-testid=networth]');
    await page.evaluate(() => { location.hash = '#/invest/report'; });
    await page.waitForSelector('[data-testid=ir-total]');
    await page.click('[data-testid=ir-modes] [data-mode=all]');
    await page.waitForFunction(() => (document.querySelector('[data-testid=ir-total]') || {}).textContent === '+NT$2,300');
    assert.equal(await page.locator('[data-testid=ir-unrealizedChange]').innerText(), '+NT$2,000');
    assert.equal(await page.locator('[data-testid=ir-dividends]').innerText(), '+NT$300');
    assert.equal(await page.locator('[data-testid=ir-start]').innerText(), 'NT$12,000');
    assert.equal(await page.locator('[data-testid=ir-end]').innerText(), 'NT$14,000');
    assert.equal(await page.locator('[data-testid=ir-pct]').innerText(), '報酬率 +19.17%');
    // 年化（期間 40 天，會提醒期間太短）
    assert.match(await page.locator('[data-testid=ir-annual]').innerText(), /年化報酬率 \+\d+\.\d\d%（期間 40 天）[\s\S]*不到 3 個月/);
    assert.ok(await page.locator('[data-testid=ir-chart] .ir-seg').count() >= 1);
    // 長條下面的標籤：每根寫「幾月」，第一根底下另有一行年份
    const ticks = await page.evaluate(() => Array.from(document.querySelectorAll('[data-testid=ir-chart] text.nw-tick')).map((t) => t.textContent));
    assert.ok(ticks.includes(`${Number(today.slice(5, 7))}月`), JSON.stringify(ticks));
    assert.ok(ticks.some((t) => /^\d{4}$/.test(t)), JSON.stringify(ticks));
    assert.equal(await page.locator('[data-testid=ir-sym][data-symbol="0050"] [data-testid=ir-sym-total]').innerText(), '+NT$2,300');
    // 唯讀查詢的結果會存在本機（fin.rc），下次開頁先畫上次的
    const rc = await page.evaluate(() => Object.keys(JSON.parse(localStorage.getItem('fin.rc') || '{"entries":{}}').entries));
    assert.ok(rc.some((k) => k.startsWith('investReport|')), JSON.stringify(rc));
    // 點這個月的長條 → 期間切到本月
    await page.locator(`[data-testid=ir-chart] .sp-hit[data-ym="${today.slice(0, 7)}"]`).click();
    await page.waitForSelector('[data-testid=ir-modes] [data-mode=month].on');
    // 交易頁：月份統計第二行是投資；篩選「投資」只剩投資類交易
    await page.evaluate(() => { location.hash = '#/tx'; });
    await page.waitForSelector('[data-testid=tx-invest-total]');
    assert.match(await page.locator('[data-testid=tx-invest]').innerText(), /股息 NT\$300/);
    await page.selectOption('select[aria-label=類型]', '投資');
    await page.waitForFunction(() => !/載入中/.test(document.body.innerText) && document.querySelectorAll('.list li').length > 0);
    const text = await page.locator('main').innerText();
    assert.ok(!/報表銀行.*調整|餘額調整/.test(text), '調整不在投資篩選裡');
  });
});

test('定期「每N天」：表單選每 N 天＋從實際付款日起算，列表顯示「每 30 天（從實際付款日起算）」；到期的待確認可以延後', { skip }, async () => {
  await withApp({}, async (a) => {
    const { page, s } = a;
    const be = s.backend;
    const today = be.ctx.FinDates.today(Date.now());
    const bank = be.call('upsertAccount', { account: { name: '月票付款帳戶', type: '銀行', defaultSymbol: 'TWD' } }).data.account.id;
    await a.login(); await page.waitForSelector('[data-testid=networth]');
    await a.tab('recurring');
    await page.click('[data-testid=add-recurring]');
    await page.waitForSelector('.sheet [data-testid=recurring-freq]');
    const field = (label) => page.locator(`.sheet label.field:has(span.lbl:text-is("${label}"))`);
    await field('名稱').locator('input').fill('捷運月票');
    await page.selectOption('.sheet [data-testid=recurring-freq]', '每N天');
    await page.waitForSelector('.sheet [data-testid=recurring-anchor]');
    await field('每幾天一次（例如 31）').locator('input').fill('30');
    await page.selectOption('.sheet [data-testid=recurring-anchor]', '實際日期');
    await field('假日處理').locator('select').selectOption('不調整');
    assert.match(await page.locator('.sheet').innerText(), /還沒付就按「延後」/);
    await field('付款帳戶').locator('select').selectOption(bank);
    await field('預計金額').locator('input').fill('1200');
    const catSel = field('分類').locator('select');
    const firstCat = await catSel.locator('option').nth(1).getAttribute('value');
    await catSel.selectOption(firstCat);
    await page.click('.sheet [data-testid=recurring-save]');
    await page.waitForSelector('.sheet', { state: 'detached' });
    await page.waitForSelector('[data-testid=recurring-item]:has-text("捷運月票")');
    await page.waitForFunction(() => /已到期的部分產生了 1 筆待確認/.test(document.body.innerText)); // 今天到期：存檔的提示會說已經進待辦
    assert.match(await page.locator('[data-testid=recurring-item]:has-text("捷運月票")').innerText(), /每 30 天（從實際付款日起算） · 提醒確認/);
    const tpl = be.call('bootstrap').data.recurring.find((t) => t.name === '捷運月票');
    assert.deepEqual([tpl.freq, String(tpl.days), tpl.anchor, tpl.mode, tpl.startDate], ['每N天', '30', '實際日期', '提醒確認', today]);
    // 今天就到期：存檔當下就產生待確認了，排程不會再產生一次
    const sum = be.ctx.FinRecurringJob.runDaily(be.state.clock.now);
    assert.equal(sum.created, 0, JSON.stringify(sum));
    await page.reload(); await page.waitForSelector('.tabbar a[data-tab=home]');
    await a.tab('home'); await a.tab('todo');
    await page.waitForSelector('[data-testid=todo-now] [data-testid=pending-item]:has-text("捷運月票")');
    await page.click('[data-testid=pending-item]:has-text("捷運月票") [data-testid=postpone-pending]');
    await page.waitForSelector('.sheet');
    assert.match(await page.locator('.sheet').innerText(), /預計哪天付款/);
    await page.click('.sheet button:text-is("取消")'); await page.waitForSelector('.sheet', { state: 'detached' });
    // 確認時可以換付款帳戶
    const other = be.call('upsertAccount', { account: { name: '這次用的卡', type: '信用卡', defaultSymbol: 'TWD' } }).data.account.id;
    await page.waitForTimeout(500); // 關閉視窗會用 history.back()，等它跑完再重新整理
    await page.reload(); await page.waitForSelector('.tabbar a[data-tab=home]'); await a.tab('home'); await a.tab('todo');
    await page.click('[data-testid=pending-item]:has-text("捷運月票") [data-testid=confirm-pending]');
    await page.waitForSelector('.sheet [data-testid=confirm-account]');
    assert.match(await page.locator('.sheet').innerText(), /實際付款日[\s\S]*下一次會從這天起算 30 天/);
    await page.selectOption('.sheet [data-testid=confirm-account]', other);
    await page.click('.sheet [data-testid=confirm-save]');
    await page.waitForSelector('.sheet', { state: 'detached' });
    const t = be.call('listTransactions', { filters: { includeVoid: true }, limit: 200 }).data.items.find((x) => x.recurringId === tpl.id);
    assert.deepEqual([t.status, t.srcAccount], ['有效', other]);
  });
});

test('確認入帳：可以混合付款（街口幣折抵一部分、信用卡付剩下的），存檔後清單合成一列', { skip }, async () => {
  await withApp({}, async (a) => {
    const { page, s } = a;
    const be = s.backend;
    const today = be.ctx.FinDates.today(Date.now());
    const card = be.call('upsertAccount', { account: { name: '商務卡', type: '信用卡', defaultSymbol: 'TWD' } }).data.account.id;
    const coin = be.call('upsertAccount', { account: { name: '街口幣', type: '點數', defaultSymbol: 'TWD' } }).data.account.id;
    assert.ok(be.call('addTransaction', { tx: { type: '調整', date: today, dstAccount: coin, dstSymbol: 'TWD', dstQty: 132, note: '開帳' } }).ok);
    const cat = be.call('bootstrap').data.categories.find((c) => c.name === '水電瓦斯' && c.type === '支出').id;
    const r = be.call('upsertRecurring', { recurring: { name: '租屋處-電費', freq: '每N個月', days: [2], holiday: '不調整', startDate: today, type: '支出', srcAccount: card, srcSymbol: 'TWD', srcQty: 4232, categoryId: cat, mode: '提醒確認', anchor: '實際日期' } });
    assert.ok(r.ok, JSON.stringify(r));
    const rid = r.data.recurring.id;
    assert.equal(r.data.generated.length, 1, '今天到期：存檔當下就產生待確認');
    await a.login(); await page.waitForSelector('[data-testid=networth]');
    await a.tab('todo');
    await page.click('[data-testid=pending-item]:has-text("租屋處-電費") [data-testid=confirm-pending]');
    await page.waitForSelector('.sheet [data-testid=confirm-pay-toggle]');
    assert.equal(await page.locator('.sheet [data-testid=confirm-pay-box]').isVisible(), false, '沒勾之前不顯示');
    await page.check('.sheet [data-testid=confirm-pay-toggle]');
    await page.waitForSelector('.sheet [data-testid=confirm-pay-acct]:visible');
    // 沒選帳戶就按確認：擋下來
    await page.click('.sheet [data-testid=confirm-save]');
    await page.waitForFunction(() => /請選其他付款的帳戶並填金額/.test(document.querySelector('.sheet')?.innerText || ''));
    // 主要付款帳戶不會出現在其他付款的選單裡
    const optTexts = await page.locator('.sheet [data-testid=confirm-pay-acct] option').allInnerTexts();
    assert.ok(optTexts.some((x) => /街口幣（NT\$132）/.test(x)), optTexts.join('|'));
    assert.ok(!optTexts.some((x) => /商務卡/.test(x)));
    await page.selectOption('.sheet [data-testid=confirm-pay-acct]', coin);
    await page.click('.sheet [data-testid=confirm-pay-all]'); // 用完餘額
    assert.equal(await page.inputValue('.sheet [data-testid=confirm-pay-amt]'), '132');
    assert.match(await page.locator('.sheet [data-testid=confirm-pay-summary]').innerText(), /「商務卡」付剩下的 NT\$4,100/);
    // 改總額，摘要跟著變
    await page.fill('.sheet [data-testid=confirm-amount]', '4300');
    assert.match(await page.locator('.sheet [data-testid=confirm-pay-summary]').innerText(), /付剩下的 NT\$4,168/);
    await page.fill('.sheet [data-testid=confirm-amount]', '4232');
    await page.click('.sheet [data-testid=confirm-save]');
    await page.waitForSelector('.sheet', { state: 'detached' });
    let legs = [];
    for (let i = 0; i < 50 && legs.length < 2; i++) { await page.waitForTimeout(100); legs = be.call('listTransactions', { filters: { categoryId: cat }, limit: 20 }).data.items.filter((x) => x.status === '有效'); }
    legs.sort((x, y) => (x.id < y.id ? -1 : 1));
    assert.deepEqual(legs.map((x) => [x.srcAccount, x.srcQty, x.recurringId]), [[card, 4100, rid], [coin, 132, '']]);
    assert.equal(new Set(legs.map((x) => x.groupId)).size, 1);
    assert.equal(be.call('bootstrap').data.balances.find((x) => x.accountId === coin), undefined, '街口幣用完歸零');
    // 交易清單：合成一列「混合付款」
    await a.tab('tx');
    await page.waitForSelector('[data-testid=split-row]');
    assert.match(await page.locator('[data-testid=split-row]').first().innerText(), /混合付款[\s\S]*商務卡＋街口幣[\s\S]*NT\$4,232/);
    // 待辦不再有這筆
    await a.tab('todo');
    assert.equal(await page.locator('[data-testid=pending-item]:has-text("租屋處-電費")').count(), 0);
  });
});

test('待辦頁「要核對」：只列分類待確認（沒問題就拿掉、改分類開編輯），首頁有提示；還沒對帳的卡、很久沒對帳的帳戶不列在待辦', { skip }, async () => {
  await withApp({}, async (a) => {
    const { page, s } = a;
    const be = s.backend;
    const today = be.ctx.FinDates.today(Date.now());
    const day = (n) => be.ctx.FinDates.addDays(today, n);
    const dom = (d) => Number(d.slice(8, 10));
    const before = be.call('bootstrap').data;
    const bank = be.call('upsertAccount', { account: { name: '核對測試銀行', type: '銀行', defaultSymbol: 'TWD' } }).data.account.id;
    const card = be.call('upsertAccount', { account: { name: '核對測試卡', type: '信用卡', defaultSymbol: 'TWD' } }).data.account.id;
    // 結帳日是 5 天前、繳款日 20 天後（不會進「現在要處理」），上一期有一筆消費、還沒填銀行金額 → 以前會列在待辦，現在不列
    assert.ok(be.call('upsertCardSettings', { card: { accountId: card, statementDay: dom(day(-5)), dueDay: dom(day(20)), limit: 50000, payAccountId: bank } }).ok);
    const food = before.categories.find((c) => c.name === '午餐' && c.type === '支出').id;
    assert.ok(be.call('addTransaction', { tx: { type: '調整', date: day(-40), dstAccount: bank, dstSymbol: 'TWD', dstQty: 100000 } }).ok);
    assert.ok(be.call('addTransaction', { tx: { type: '支出', date: day(-12), srcAccount: card, srcSymbol: 'TWD', srcQty: 456, categoryId: food } }).ok);
    const c1 = be.call('addTransaction', { tx: { type: '支出', date: day(-2), srcAccount: bank, srcSymbol: 'TWD', srcQty: 77, categoryId: food, merchant: '核對超商', note: '分類待確認；補登原文' } }).data.tx;
    const c2 = be.call('addTransaction', { tx: { type: '支出', date: day(-1), srcAccount: bank, srcSymbol: 'TWD', srcQty: 88, categoryId: food, merchant: '核對寶雅', note: '分類待確認' } }).data.tx;
    await a.login(); await page.waitForSelector('[data-testid=networth]');
    // 首頁提示
    await page.waitForSelector('[data-testid=check-notice]');
    assert.match(await page.locator('[data-testid=check-notice]').innerText(), /要核對：2 筆分類待確認/);
    assert.doesNotMatch(await page.locator('[data-testid=check-notice]').innerText(), /還沒對帳/);
    assert.equal(await page.locator('[data-testid=check-notice]').getAttribute('href'), '#/todo');
    await a.tab('todo');
    await page.waitForSelector('[data-testid=todo-check]');
    assert.match(await page.locator('[data-testid=todo-check]').innerText(), /要核對（2）/);
    assert.equal(await page.locator('[data-testid=todo-recon]').count(), 0, '還沒對帳的卡不列在待辦');
    assert.equal(await page.locator('[data-testid=todo-stale]').count(), 0, '很久沒對帳的帳戶不列在待辦');
    assert.doesNotMatch(await page.locator('main').innerText(), /這期還沒對帳|很久沒對帳/);
    assert.equal(await page.locator('[data-testid=todo-catcheck]').count(), 2);
    assert.equal(await page.locator('[data-testid=todo-catcheck]').first().getAttribute('data-tx'), c2.id, '新到舊');
    // 沒問題：這筆消失，後端備註拿掉「分類待確認」，分類不變
    await page.locator(`[data-testid=todo-catcheck][data-tx="${c1.id}"] [data-testid=todo-catcheck-ok]`).click();
    await page.waitForFunction((id) => !document.querySelector(`[data-testid=todo-catcheck][data-tx="${id}"]`), c1.id);
    for (let i = 0; i < 50 && (be.call('bootstrap').data.categoryChecks || []).some((t) => t.id === c1.id); i++) await page.waitForTimeout(100);
    const list = be.call('listTransactions', {}).data;
    const rows = list.items || list.transactions || list;
    const saved = rows.find((t) => t.id === c1.id);
    assert.equal(saved.note, '補登原文'); assert.equal(saved.categoryId, food);
    // 改分類：開編輯畫面，備註已經拿掉那幾個字
    await page.locator(`[data-testid=todo-catcheck][data-tx="${c2.id}"] [data-testid=todo-catcheck-edit]`).click();
    await page.waitForSelector('.sheet');
    assert.equal(await page.locator('.sheet input[placeholder="例如：和同事聚餐"]').inputValue(), '', '備註的「分類待確認」已先拿掉');
    await page.click('.sheet [aria-label="關閉"]'); await page.waitForSelector('.sheet', { state: 'detached' });
  });
});

test('待辦頁：到期的待確認與 7 天內的信用卡帳單在「現在要處理」、底部分頁顯示件數；還沒到日子的另外列；定期頁只留範本', { skip }, async () => {
  await withApp({}, async (a) => {
    const { page, s } = a;
    const be = s.backend;
    const today = be.ctx.FinDates.today(Date.now());
    const day = (n) => be.ctx.FinDates.addDays(today, n);
    const dom = (d) => Number(d.slice(8, 10));
    const bank = be.call('upsertAccount', { account: { name: '待辦測試銀行', type: '銀行', defaultSymbol: 'TWD' } }).data.account.id;
    const card = be.call('upsertAccount', { account: { name: '待辦測試卡', type: '信用卡', defaultSymbol: 'TWD' } }).data.account.id;
    assert.ok(be.call('upsertCardSettings', { card: { accountId: card, statementDay: dom(day(-5)), dueDay: dom(day(3)), limit: 50000, payAccountId: bank } }).ok);
    const food = be.call('bootstrap').data.categories.find((c) => c.name === '午餐' && c.type === '支出').id;
    assert.ok(be.call('addTransaction', { tx: { type: '支出', date: day(-12), srcAccount: card, srcSymbol: 'TWD', srcQty: 1234, categoryId: food } }).ok);
    assert.ok(be.call('setCardRecon', { accountId: card, closeDate: day(-5), bankAmount: 1234 }).ok); // 已對帳（「要核對」另外測）
    // 今天到期的提醒確認（現在要處理）、10 天後到期的（還沒到日子：先產生再把日期延後模擬）
    const r1 = be.call('upsertRecurring', { recurring: { name: '待辦-今天', freq: '每月', days: [dom(today)], holiday: '不調整', startDate: today, type: '支出', srcAccount: bank, srcSymbol: 'TWD', srcQty: 100, categoryId: food, mode: '提醒確認' } });
    assert.ok(r1.ok, JSON.stringify(r1));
    be.ctx.FinRecurringJob.runDaily(be.state.clock.now);
    const later = be.call('addTransaction', { tx: { type: '股息', date: day(20), dstAccount: bank, dstSymbol: 'TWD', dstQty: 50, relatedSymbol: 'USD', categoryId: '' } });
    await a.login(); await page.waitForSelector('[data-testid=networth]');
    await page.waitForSelector('.tabbar .nav-badge[data-badge-tab=todo]:not([style*="none"])');
    assert.equal((await page.locator('.tabbar .nav-badge[data-badge-tab=todo]').innerText()).trim(), '3', '1 筆到期待確認＋1 張 7 天內到期的卡＋1 個 7 天內不夠扣款的帳戶');
    await a.tab('todo');
    const now = await page.locator('[data-testid=todo-now]').innerText();
    assert.match(now, /現在要處理（3）/); assert.match(now, /待辦測試卡/); assert.match(now, /待辦-今天/);
    assert.ok(await page.locator('[data-testid=todo-now] [data-testid=todo-pay]').count() === 1);
    // 繳卡費的銀行沒錢：7 天內不夠扣款，排在最上面，有「轉帳補足」
    const shortRow = page.locator('[data-testid=todo-now] [data-testid=todo-short]').first();
    assert.equal(await shortRow.getAttribute('data-account'), '待辦測試銀行');
    // 1,234（卡費）＋ 100（今天的待確認）；30 天內再碰到下個月同一天時會再多 100（月份只有 30 天時）
    assert.match(await shortRow.innerText(), /待辦測試銀行 可能不夠扣款[\s\S]*差 NT\$1,[34]34/);
    assert.equal(await page.locator('[data-testid=todo-now] li').first().getAttribute('data-testid'), 'todo-short');
    await shortRow.locator('[data-testid=todo-topup]').click();
    await page.waitForSelector('.sheet');
    assert.match(await page.locator('.sheet').innerText(), /轉帳/);
    assert.match(await page.locator('.sheet .amount-input').first().inputValue(), /^1[34]34$/);
    await page.click('.sheet [aria-label="關閉"]'); await page.waitForSelector('.sheet', { state: 'detached' });
    assert.match(await page.locator('[data-testid=todo-later]').innerText(), /還沒到日子（0）/);
    // 繳款按鈕開「記一筆」轉帳，金額帶待繳
    await page.click('[data-testid=todo-now] [data-testid=todo-pay]');
    await page.waitForSelector('.sheet');
    assert.match(await page.locator('.sheet').innerText(), /轉帳/);
    await page.click('.sheet [aria-label="關閉"]'); await page.waitForSelector('.sheet', { state: 'detached' });
    // 定期頁只留範本，有連結到待辦
    await a.tab('recurring');
    await page.waitForSelector('[data-testid=recurring-todo-link]');
    assert.equal(await page.locator('[data-testid=pending-item]').count(), 0);
    // 首頁待確認提示連到待辦
    await a.tab('home');
    assert.equal(await page.locator('[data-testid=pending-notice]').getAttribute('href'), '#/todo');
    void later;
  });
});

test('每月支出圖表：首頁開啟，顯示本月合計與大分類排行；點分類展開細項並只看這個分類；點長條換月份', { skip }, async () => {
  await withApp({}, async (a) => {
    const { page, s } = a;
    const be = s.backend;
    const today = be.ctx.FinDates.today(Date.now());
    const ym = today.slice(0, 7), prevYm = be.ctx.FinDates.addMonths(ym, -1);
    const bank = be.call('upsertAccount', { account: { name: '圖表銀行', type: '銀行', defaultSymbol: 'TWD' } }).data.account.id;
    const cats = be.call('bootstrap').data.categories;
    const id = (n) => cats.find((c) => c.name === n && c.type === '支出').id;
    assert.ok(be.call('addTransaction', { tx: { type: '調整', date: prevYm + '-01', dstAccount: bank, dstSymbol: 'TWD', dstQty: 100000, categoryId: '' } }).ok);
    const add = (date, n, amt) => assert.ok(be.call('addTransaction', { tx: { type: '支出', date, srcAccount: bank, srcSymbol: 'TWD', srcQty: amt, categoryId: id(n) } }).ok);
    add(prevYm + '-05', '早餐', 1000); add(ym + '-01', '早餐', 3000); add(ym + '-01', '午餐', 700);
    await a.login(); await page.waitForSelector('[data-testid=networth]');
    const before = be.call('getMonthlyExpenses', { months: 6 }).data.months;
    const curTotal = before[before.length - 1].expense, prevTotal = before[before.length - 2].expense;
    await page.click('[data-testid=open-spending]');
    await page.waitForSelector('[data-testid=sp-total]');
    assert.equal(digits(await page.locator('[data-testid=sp-total]').innerText()), curTotal);
    assert.ok(await page.locator('.sp-chart .sp-bar').count() >= 1);
    // 圓餅圖：有片、最多 6 片（前 5 類＋其他），分類清單有同色圓點
    const segs = await page.locator('[data-testid=sp-donut] [data-seg]').count();
    assert.ok(segs >= 1 && segs <= 6, '圓餅片數 ' + segs);
    assert.ok(await page.locator('[data-testid=sp-cat] .sp-dot').count() >= 1);
    // 點「飲食」：展開早餐／午餐，圖改成只看飲食
    await page.click('[data-testid=sp-cat][data-cat="飲食"]');
    await page.waitForSelector('[data-testid=sp-filter]');
    assert.match(await page.locator('[data-testid=sp-filter]').innerText(), /只看：飲食/);
    const food = await page.locator('[data-testid=spending]').innerText();
    assert.match(food, /飲食▾[\s\S]*早餐/); assert.match(food, /飲食▾[\s\S]*午餐/); // 展示資料本身也有飲食消費，只檢查細項有展開
    assert.ok(digits(await page.locator('[data-testid=sp-total]').innerText()) >= 3700);
    // 圖下有每個月合計；點上個月的長條
    assert.ok(await page.locator(`[data-testid=sp-months] .sp-month[data-ym="${ym}"]`).count() === 1);
    await page.click(`.sp-chart .sp-hit[data-ym="${prevYm}"]`);
    await page.waitForFunction((t) => document.querySelector('[data-testid=sp-total]') && document.querySelector('[data-testid=spending]').innerText.includes(t), `${Number(prevYm.slice(5))} 月`);
    // 取消只看
    await page.click('[data-testid=sp-filter]');
    await page.waitForSelector('[data-testid=sp-filter]', { state: 'detached' });
    assert.equal(digits(await page.locator('[data-testid=sp-total]').innerText()), prevTotal);
  });
});

test('快結帳提醒：信用卡結帳日前 3 天內記帳會問這期或下期請款；選下期自動填入帳日；卡片設定「幾天後請款」時自動預估', { skip }, async () => {
  await withApp({}, async (a) => {
    const { page, s } = a;
    const be = s.backend;
    const today = be.ctx.FinDates.today(Date.now());
    const day = (n) => be.ctx.FinDates.addDays(today, n);
    const dom = (d) => Number(d.slice(8, 10));
    // 結帳日＝後天（月底附近會被調整，所以用實際算出的日期）
    const closeDay = dom(day(2));
    const cardA = be.call('upsertAccount', { account: { name: '快結帳卡', type: '信用卡', defaultSymbol: 'TWD' } }).data.account.id;
    const cardB = be.call('upsertAccount', { account: { name: '設定延遲卡', type: '信用卡', defaultSymbol: 'TWD' } }).data.account.id;
    const far = be.call('upsertAccount', { account: { name: '還很久卡', type: '信用卡', defaultSymbol: 'TWD' } }).data.account.id;
    assert.ok(be.call('upsertCardSettings', { card: { accountId: cardA, statementDay: closeDay, dueDay: 25, limit: 50000 } }).ok);
    assert.ok(be.call('upsertCardSettings', { card: { accountId: cardB, statementDay: closeDay, dueDay: 25, limit: 50000, postDelayDays: 3 } }).ok);
    assert.ok(be.call('upsertCardSettings', { card: { accountId: far, statementDay: dom(day(10)), dueDay: 25, limit: 50000 } }).ok);
    assert.equal(be.call('upsertCardSettings', { card: { accountId: far, statementDay: 5, dueDay: 25, postDelayDays: 99 } }).error.code, 'VALIDATION');
    await a.login(); await page.waitForSelector('[data-testid=networth]');
    await a.fab();
    await page.fill('input[aria-label="金額"]', '120');
    await page.selectOption('select[aria-label="付款帳戶"]', { label: '還很久卡' });
    assert.equal(await page.locator('[data-testid=close-prompt]').isVisible(), false, '離結帳日還很久：不問');
    await page.selectOption('select[aria-label="付款帳戶"]', { label: '快結帳卡' });
    await page.waitForSelector('[data-testid=close-prompt] .notice');
    assert.match(await page.locator('[data-testid=close-prompt]').innerText(), /結帳（還有 2 天）[\s\S]*這筆是/);
    await page.click('[data-testid=close-next]');
    assert.match(await page.locator('[data-testid=close-status]').innerText(), /會列入下一期帳單/);
    await a.pickCategory('飲食', '午餐');
    await page.fill('input[placeholder^="例如：和同事"]', '快結帳測試A');
    await a.save();
    await page.waitForSelector('.sheet', { state: 'detached' });
    let tx = null;
    for (let i = 0; i < 50 && !tx; i++) { await page.waitForTimeout(100); tx = be.call('listTransactions', { filters: { q: '快結帳測試A' } }).data.items[0]; }
    assert.equal(tx.settleDate, day(3), '入帳日＝結帳日隔天');
    // 卡片設定 3 天後請款：自動預估，不用選
    await a.fab();
    await page.fill('input[aria-label="金額"]', '80');
    await page.selectOption('select[aria-label="付款帳戶"]', { label: '設定延遲卡' });
    await page.waitForSelector('[data-testid=close-status]');
    assert.match(await page.locator('[data-testid=close-status]').innerText(), /依卡片設定（刷卡後 3 天請款）[\s\S]*會列入下一期帳單/);
    // 改成這期請款
    await page.click('[data-testid=close-this]');
    assert.match(await page.locator('[data-testid=close-status]').innerText(), /列入這一期帳單/);
    await a.pickCategory('飲食', '午餐');
    await page.fill('input[placeholder^="例如：和同事"]', '快結帳測試B');
    await a.save();
    await page.waitForSelector('.sheet', { state: 'detached' });
    tx = null;
    for (let i = 0; i < 50 && !tx; i++) { await page.waitForTimeout(100); tx = be.call('listTransactions', { filters: { q: '快結帳測試B' } }).data.items[0]; }
    assert.equal(tx.settleDate || '', '', '選了這期：不填入帳日');
  });
});

test('拆帳：一次刷卡拆成食材＋日用品，加總不對會擋；存成一組，清單合成一列，可整筆作廢', { skip }, async () => {
  await withApp({}, async (a) => {
    const { page, s } = a;
    const be = s.backend;
    const card = be.call('upsertAccount', { account: { name: '拆帳卡', type: '信用卡', defaultSymbol: 'TWD' } }).data.account.id;
    void card;
    await a.login(); await page.waitForSelector('[data-testid=networth]');
    await a.fab();
    await page.fill('input[aria-label="金額"]', '3500');
    await page.selectOption('select[aria-label="付款帳戶"]', { label: '拆帳卡' });
    await page.check('[data-testid=split-toggle]');
    await page.waitForSelector('[data-testid=split-box] [data-testid=split-cat]');
    assert.equal(await page.locator('.sheet .cat-grid').count(), 0, '拆帳時不顯示單一分類');
    const cats = page.locator('[data-testid=split-cat]');
    const optVal = async (label) => page.evaluate((l) => [...document.querySelector('[data-testid=split-cat]').options].find((o) => o.textContent === l).value, label);
    await cats.nth(0).selectOption(await optVal('飲食 › 生鮮雜貨'));
    await page.locator('[data-testid=split-amt]').nth(0).fill('2300');
    await cats.nth(1).selectOption(await optVal('購物 › 日用品'));
    await page.locator('[data-testid=split-amt]').nth(1).fill('1000');
    assert.match(await page.locator('[data-testid=split-summary]').innerText(), /還沒分配 NT\$200/);
    await page.fill('input[placeholder^="例如：全聯"]', '好市多');
    await a.save();
    await page.waitForSelector('.sheet [data-field=splits].err');
    assert.match(await page.locator('.sheet [data-field=splits]').innerText(), /加起來要等於/);
    await page.locator('[data-testid=split-rest]').nth(1).click();
    assert.equal(await page.locator('[data-testid=split-amt]').nth(1).inputValue(), '1200');
    assert.match(await page.locator('[data-testid=split-summary]').innerText(), /已分完/);
    await a.save();
    await page.waitForSelector('.sheet', { state: 'detached' });
    let legs = [];
    for (let i = 0; i < 50 && legs.length < 2; i++) { await page.waitForTimeout(100); legs = be.call('listTransactions', { filters: { q: '好市多' } }).data.items; }
    assert.equal(legs.length, 2);
    assert.equal(legs[0].groupId, legs[1].groupId);
    assert.deepEqual(legs.map((x) => x.srcQty).sort(), [1200, 2300]);
    // 交易清單：合成一列
    await a.tab('tx');
    await page.waitForSelector('[data-testid=split-row]');
    assert.match(await page.locator('[data-testid=split-row]').first().innerText(), /好市多[\s\S]*拆 2 類[\s\S]*生鮮雜貨、日用品|好市多[\s\S]*拆 2 類[\s\S]*日用品、生鮮雜貨/);
    assert.match(await page.locator('[data-testid=split-row]').first().innerText(), /NT\$3,500/);
    await page.click('[data-testid=split-row]');
    await page.waitForSelector('[data-testid=split-detail]');
    await page.click('[data-testid=split-void]');
    await page.click('.dialog button:text-is("作廢"), .sheet button:text-is("作廢")');
    for (let i = 0; i < 50; i++) { await page.waitForTimeout(100); const items = be.call('listTransactions', { filters: { q: '好市多', includeVoid: true } }).data.items; if (items.every((x) => x.status === '作廢')) break; }
    const after = be.call('listTransactions', { filters: { q: '好市多', includeVoid: true } }).data.items;
    assert.deepEqual(after.map((x) => x.status), ['作廢', '作廢']);
  });
});

test('拆帳＋代墊：幫朋友／同事訂飲料，自己的算支出、其他的代墊到自動建立的「代墊款」；清單一列顯示含代墊；待辦可以收回', { skip }, async () => {
  await withApp({}, async (a) => {
    const { page, s } = a;
    const be = s.backend;
    be.call('upsertAccount', { account: { name: '外送卡', type: '信用卡', defaultSymbol: 'TWD' } });
    const lp = be.call('upsertAccount', { account: { name: '我的LINE Pay', type: '數位錢包', defaultSymbol: 'TWD' } }).data.account.id;
    await a.login(); await page.waitForSelector('[data-testid=networth]');
    await a.fab();
    await page.fill('input[aria-label="金額"]', '400');
    await page.selectOption('select[aria-label="付款帳戶"]', { label: '外送卡' });
    await page.check('[data-testid=split-toggle]');
    await page.waitForSelector('[data-testid=split-box] [data-testid=split-cat]');
    const cats = page.locator('[data-testid=split-cat]');
    const optVal = async (label) => page.evaluate((l) => [...document.querySelector('[data-testid=split-cat]').options].find((o) => o.textContent === l).value, label);
    // 全部選代墊會被擋
    await cats.nth(0).selectOption('adv:__new__');
    await cats.nth(1).selectOption('adv:__new__');
    await page.locator('[data-testid=split-amt]').nth(0).fill('200');
    await page.locator('[data-testid=split-rest]').nth(1).click();
    await a.save();
    await page.waitForSelector('.sheet [data-field=splits].err');
    assert.match(await page.locator('.sheet [data-field=splits]').innerText(), /至少要有一行是自己的消費/);
    await cats.nth(0).selectOption(await optVal('飲食 › 飲料點心'));
    await page.locator('[data-testid=split-amt]').nth(0).fill('80');
    await page.locator('[data-testid=split-rest]').nth(1).click();
    assert.equal(await page.locator('[data-testid=split-who]').count(), 1, '只有代墊那行有「幫誰付」');
    assert.equal(await page.locator('[data-testid=split-newacct]').inputValue(), '代墊款', '新代墊帳戶名稱預設「代墊款」，可以改');
    await page.fill('[data-testid=split-who]', '小王 80、小李 120、阿明 120');
    assert.match(await page.locator('[data-testid=split-summary]').innerText(), /已分完[\s\S]*自己 NT\$80[\s\S]*代墊 NT\$320/);
    await page.fill('input[placeholder^="例如：全聯"]', 'foodpanda');
    await a.save();
    await page.waitForSelector('.sheet', { state: 'detached' });
    let legs = [];
    for (let i = 0; i < 50 && legs.length < 2; i++) { await page.waitForTimeout(100); legs = be.call('listTransactions', { filters: { q: 'foodpanda' } }).data.items; }
    assert.equal(legs.length, 2);
    const adv = be.call('bootstrap').data.accounts.find((x) => x.name === '代墊款');
    assert.ok(adv && adv.type === '應收');
    const lent = legs.find((x) => x.type === '轉帳');
    assert.deepEqual([lent.dstAccount, lent.srcQty, lent.note], [adv.id, 320, '小王 80、小李 120、阿明 120']);
    // 交易清單：一列，含代墊
    await a.tab('tx');
    await page.waitForSelector('[data-testid=split-row]');
    const rowText = await page.locator('[data-testid=split-row]').first().innerText();
    assert.match(rowText, /foodpanda[\s\S]*含代墊[\s\S]*飲料點心、代墊 NT\$320/);
    assert.match(rowText, /NT\$400/);
    await page.click('[data-testid=split-row]');
    await page.waitForSelector('[data-testid=split-detail]');
    assert.match(await page.locator('[data-testid=split-leg-adv]').innerText(), /幫別人代墊 → 代墊款[\s\S]*小王/);
    assert.match(await page.locator('[data-testid=split-detail]').innerText(), /自己的消費[\s\S]*NT\$80/);
    await page.click('.sheet button[aria-label="關閉"]');
    await page.waitForSelector('.sheet', { state: 'detached' });
    // 待辦：代墊還沒收回 → 收回 120 到 LINE Pay
    await a.tab('todo');
    await page.waitForSelector('[data-testid=todo-receivable]');
    assert.match(await page.locator('[data-testid=todo-receivable]').innerText(), /代墊款[\s\S]*NT\$320/);
    await page.click('[data-testid=todo-collect]');
    await page.waitForSelector('.sheet select[aria-label="轉出帳戶"]');
    assert.equal(await page.locator('.sheet select[aria-label="轉出帳戶"]').inputValue(), adv.id);
    await page.selectOption('.sheet select[aria-label="轉入帳戶"]', lp);
    await page.fill('input[aria-label="金額"]', '120');
    await a.save();
    await page.waitForSelector('.sheet', { state: 'detached' });
    let bal = null;
    for (let i = 0; i < 50; i++) { await page.waitForTimeout(100); bal = be.call('bootstrap').data.balances.find((x) => x.accountId === adv.id); if (bal && bal.qty === 200) break; }
    assert.equal(bal.qty, 200);
    assert.equal(be.call('bootstrap').data.balances.find((x) => x.accountId === lp).qty, 120);
  });
});

test('混合付款：信用卡＋pandapay 餘額，「用完餘額」自動填，主要帳戶付剩下的；清單一列；也能跟拆帳一起用', { skip }, async () => {
  await withApp({}, async (a) => {
    const { page, s } = a;
    const be = s.backend;
    const card = be.call('upsertAccount', { account: { name: '餐飲卡', type: '信用卡', defaultSymbol: 'TWD' } }).data.account.id;
    const panda = be.call('upsertAccount', { account: { name: 'pandapay', type: '數位錢包', defaultSymbol: 'TWD' } }).data.account.id;
    assert.ok(be.call('addTransaction', { tx: { type: '調整', date: '2026-01-01', dstAccount: panda, dstSymbol: 'TWD', dstQty: 4, note: '開帳' } }).ok);
    await a.login(); await page.waitForSelector('[data-testid=networth]');
    await a.fab();
    await page.fill('input[aria-label="金額"]', '233');
    await page.selectOption('select[aria-label="付款帳戶"]', { label: '餐飲卡' });
    await page.check('[data-testid=pay-toggle]');
    await page.waitForSelector('[data-testid=pay-acct]');
    assert.equal(await page.locator('[data-testid=inst-toggle]').count(), 0, '混合付款時不顯示分期');
    assert.ok(!(await page.evaluate(() => [...document.querySelector('[data-testid=pay-acct]').options].some((o) => o.textContent.startsWith('餐飲卡')))), '不能選主要付款帳戶');
    await page.selectOption('[data-testid=pay-acct]', panda);
    await page.click('[data-testid=pay-all]');
    assert.equal(await page.locator('[data-testid=pay-amt]').inputValue(), '4');
    assert.match(await page.locator('[data-testid=pay-summary]').innerText(), /餐飲卡」付剩下的 NT\$229/);
    await a.pickCategory('飲食', '飲料點心');
    await page.fill('input[placeholder^="例如：全聯"]', 'foodpanda');
    await a.save();
    await page.waitForSelector('.sheet', { state: 'detached' });
    let legs = [];
    for (let i = 0; i < 50 && legs.length < 2; i++) { await page.waitForTimeout(100); legs = be.call('listTransactions', { filters: { q: 'foodpanda' } }).data.items; }
    assert.deepEqual(legs.map((x) => [x.srcAccount, x.srcQty]).sort((x, y) => y[1] - x[1]), [[card, 229], [panda, 4]]);
    assert.equal(be.call('bootstrap').data.balances.find((x) => x.accountId === panda), undefined, 'pandapay 用完歸零');
    await a.tab('tx');
    await page.waitForSelector('[data-testid=split-row]');
    const rowText = await page.locator('[data-testid=split-row]').first().innerText();
    assert.match(rowText, /foodpanda[\s\S]*混合付款[\s\S]*餐飲卡＋pandapay · 飲料點心[\s\S]*NT\$233/);
    await page.click('[data-testid=split-row]');
    await page.waitForSelector('[data-testid=split-detail]');
    assert.match(await page.locator('[data-testid=split-detail]').innerText(), /付款帳戶[\s\S]*餐飲卡 NT\$229、pandapay NT\$4/);
    // 改日期：兩行（信用卡、pandapay）一起改成同一天
    const todayS = be.ctx.FinDates.today(Date.now()), ydayS = be.ctx.FinDates.addDays(todayS, -1);
    await page.click('[data-testid=split-date]');
    await page.waitForSelector('[data-testid=split-date-sheet]');
    assert.match(await page.locator('[data-testid=split-date-sheet]').innerText(), /foodpanda[\s\S]*NT\$233：2 行會一起改成同一天/);
    assert.equal(await page.inputValue('[data-testid=split-date-input]'), todayS);
    await page.fill('[data-testid=split-date-input]', ydayS);
    await page.click('[data-testid=split-date-save]');
    await page.waitForSelector('.sheet', { state: 'detached' });
    let moved = [];
    for (let i = 0; i < 50 && !(moved.length === 2 && moved.every((x) => x.date === ydayS)); i++) { await page.waitForTimeout(100); moved = be.call('listTransactions', { filters: { q: 'foodpanda' } }).data.items; }
    assert.deepEqual(moved.map((x) => x.date), [ydayS, ydayS], '兩行都改成昨天');
    assert.equal(new Set(moved.map((x) => x.groupId)).size, 1, '還是同一組');
    // 改回今天（後面的檢查照原本的日期），畫面重新整理
    assert.ok(be.call('setGroupDate', { id: moved[0].id, expectedUpdatedAt: moved[0].updatedAt, date: todayS }).ok);
    await page.reload(); await page.waitForSelector('[data-testid=split-row]');
    // 編輯其中一筆：表單上方說明這是哪一種組合、列出同組的其他筆（這裡只改這一筆）
    await page.evaluate(async () => { const m = await import('./js/views/txform.js'); const api = await import('./js/api.js'); const r = await api.call('listTransactions', { filters: { q: 'foodpanda' } }); m.openTxForm({ tx: r.items.find((x) => x.srcQty === 4) }); });
    await page.waitForFunction(() => /「混合付款」的其中一筆，新增時一起建立了 2 筆[\s\S]*支出 NT\$229（飲食 › 飲料點心・餐飲卡/.test(document.querySelector('[data-testid=group-editing]')?.innerText || ''));
    await page.click('.sheet button[aria-label="關閉"]');
    await page.waitForSelector('.sheet', { state: 'detached' });
    // 一般單筆交易編輯時沒有這個說明
    await page.evaluate(async () => { const m = await import('./js/views/txform.js'); const api = await import('./js/api.js'); const r = await api.call('listTransactions', { filters: { q: '開帳' } }); m.openTxForm({ tx: r.items[0] }); });
    await page.waitForSelector('.sheet');
    await page.waitForTimeout(300);
    assert.equal(await page.locator('[data-testid=group-editing]').count(), 0);
    await page.click('.sheet button[aria-label="關閉"]');
    await page.waitForSelector('.sheet', { state: 'detached' });
    // 拆帳＋混合付款＋其他帳戶金額太多會擋
    await page.waitForTimeout(400);
    await a.fab();
    await page.fill('input[aria-label="金額"]', '100');
    await page.selectOption('select[aria-label="付款帳戶"]', { label: '餐飲卡' });
    await page.check('[data-testid=pay-toggle]');
    await page.waitForSelector('[data-testid=pay-acct]');
    await page.selectOption('[data-testid=pay-acct]', panda);
    await page.fill('[data-testid=pay-amt]', '100');
    await page.check('[data-testid=split-toggle]');
    await page.waitForSelector('[data-testid=split-cat]');
    const optVal = async (label) => page.evaluate((l) => [...document.querySelector('[data-testid=split-cat]').options].find((o) => o.textContent === l).value, label);
    await page.locator('[data-testid=split-cat]').nth(0).selectOption(await optVal('飲食 › 飲料點心'));
    await page.locator('[data-testid=split-amt]').nth(0).fill('40');
    await page.locator('[data-testid=split-cat]').nth(1).selectOption('adv:__new__');
    await page.locator('[data-testid=split-rest]').nth(1).click();
    await a.save();
    await page.waitForSelector('.sheet [data-field=pays].err');
    assert.match(await page.locator('.sheet [data-field=pays]').innerText(), /要少於總金額/);
    await page.fill('[data-testid=pay-amt]', '10');
    await a.save();
    await page.waitForSelector('.sheet', { state: 'detached' });
    let g2 = [];
    for (let i = 0; i < 50 && g2.length < 3; i++) { await page.waitForTimeout(100); g2 = be.call('listTransactions', { filters: { accountId: panda } }).data.items.concat(be.call('listTransactions', { filters: { accountId: card } }).data.items).filter((x) => x.date === be.call('bootstrap').data.today && !x.merchant); }
    const legs2 = be.call('listTransactions', { limit: 50 }).data.items.filter((x) => x.groupId && x.groupId === g2[0].groupId);
    assert.deepEqual(legs2.map((x) => [x.type, x.srcAccount === panda ? 'panda' : 'card', x.srcQty]).sort(), [['支出', 'card', 30], ['支出', 'panda', 10], ['轉帳', 'card', 60]].sort());
  });
});

test('商家管理：設定裡列出商家，可以隱藏建議、改名合併；記帳時建議清單跟著變', { skip }, async () => {
  await withApp({}, async (a) => {
    const { page, s } = a;
    const be = s.backend;
    const card = be.call('upsertAccount', { account: { name: '商家卡', type: '信用卡', defaultSymbol: 'TWD' } }).data.account.id;
    const cat = be.call('bootstrap').data.categories.find((c) => c.name === '日用品').id;
    for (const [m, d] of [['好市多', '2026-09-01'], ['COSTCO 好市多', '2026-09-02'], ['統康生活', '2026-09-03']]) assert.ok(be.call('addTransaction', { tx: { type: '支出', date: d, srcAccount: card, srcSymbol: 'TWD', srcQty: 10, categoryId: cat, merchant: m } }).ok);
    await a.login(); await page.waitForSelector('[data-testid=networth]');
    await a.tab('settings');
    await page.click('[data-testid=open-merchants]');
    await page.waitForSelector('[data-testid=merchant-item]');
    assert.equal(await page.locator('[data-testid=merchant-item]').count(), 3);
    // 隱藏統康生活
    await page.click('[data-testid=merchant-item][data-name="統康生活"]');
    await page.waitForSelector('[data-testid=merchant-detail]');
    await page.click('[data-testid=merchant-hide]');
    await page.waitForSelector('[data-testid=merchant-detail]', { state: 'detached' });
    await page.waitForSelector('[data-testid=merchant-item][data-name="統康生活"] .badge');
    assert.ok(!be.call('bootstrap').data.merchants.includes('統康生活'));
    // COSTCO 好市多 合併到 好市多
    await page.click('[data-testid=merchant-item][data-name="COSTCO 好市多"]');
    await page.waitForSelector('[data-testid=merchant-detail]');
    await page.fill('[data-testid=merchant-newname]', '好市多');
    await page.click('[data-testid=merchant-rename]');
    await page.click('.dialog button:text-is("合併"), .sheet button:text-is("合併")');
    await page.waitForSelector('[data-testid=merchant-detail]', { state: 'detached' });
    for (let i = 0; i < 30; i++) { await page.waitForTimeout(100); if ((await page.locator('[data-testid=merchant-item]').count()) === 2) break; }
    assert.equal(await page.locator('[data-testid=merchant-item]').count(), 2);
    assert.match(await page.locator('[data-testid=merchant-item][data-name="好市多"]').innerText(), /2 筆/);
    await page.click('.sheet button[aria-label="關閉"]');
    await page.waitForSelector('.sheet', { state: 'detached' });
    // 記帳：建議清單只剩好市多
    await page.waitForTimeout(800);
    await a.fab();
    const opts = await page.evaluate(() => [...document.querySelectorAll('.sheet datalist option')].map((o) => o.value));
    assert.ok(opts.includes('好市多'));
    assert.ok(!opts.includes('統康生活'));
    assert.ok(!opts.includes('COSTCO 好市多'));
  });
});

test('付款帳戶：帳戶多時依類型分組、常用快捷、類型篩選；填商家自動帶出上次的付款帳戶（手動選過就不改）', { skip }, async () => {
  await withApp({}, async (a) => {
    const { page, s } = a;
    const be = s.backend;
    const acct = (name, type) => be.call('upsertAccount', { account: { name, type, defaultSymbol: 'TWD' } }).data.account.id;
    const fp = acct('餐飲卡', '信用卡'), costco = acct('賣場卡', '信用卡'), card1 = acct('子卡一', '信用卡');
    acct('LINE POINTS', '點數'); acct('pandapay', '數位錢包'); acct('綜存', '銀行'); acct('零錢', '現金');
    const cat = be.call('bootstrap').data.categories.find((c) => c.name === '飲料點心').id;
    const add = (src, merchant, n) => { for (let i = 0; i < n; i++) assert.ok(be.call('addTransaction', { tx: { type: '支出', date: be.call('bootstrap').data.today, srcAccount: src, srcSymbol: 'TWD', srcQty: 10, categoryId: cat, merchant } }).ok); };
    add(card1, '早餐店', 3); add(fp, 'foodpanda', 2); add(costco, '好市多', 1);
    await a.login(); await page.waitForSelector('[data-testid=networth]');
    await a.fab();
    await page.waitForSelector('[data-testid=acct-select-acct]');
    assert.ok(await page.locator('[data-testid=acct-select-acct] optgroup[label="信用卡"]').count() === 1, '依類型分組');
    const quick = await page.locator('[data-testid=acct-quick-acct]').innerText();
    assert.match(quick, /常用[\s\S]*子卡一/);
    assert.equal(await page.locator("[data-testid=acct-quick-acct] button").count(), 4);
    // 類型篩選：點「點數」→ 只列點數帳戶並自動選 LINE POINTS
    await page.click('[data-testid=acct-types-acct] button[data-type="點數"]');
    assert.match(await page.locator('[data-testid=acct-select-acct] option:checked').innerText(), /LINE POINTS/);
    assert.equal(await page.locator('[data-testid=acct-select-acct] option').count(), 1);
    await page.click('[data-testid=acct-types-acct] button[data-type="all"]');
    await page.click('.sheet button[aria-label="關閉"]');
    await page.waitForSelector('.sheet', { state: 'detached' });
    // 商家自動帶出：還沒手動選帳戶 → 填 foodpanda 換成 餐飲卡
    await page.waitForTimeout(300);
    await a.fab();
    await page.waitForSelector('input[aria-label="商家"]');
    await page.fill('input[aria-label="商家"]', 'foodpanda');
    await page.locator('input[aria-label="商家"]').blur();
    await page.waitForTimeout(200);
    assert.equal(await page.locator('[data-testid=acct-select-acct]').inputValue(), fp);
    assert.match(await page.locator('.sheet [data-field=acct]').innerText(), /已依「foodpanda」上次的付款帳戶自動帶入/);
    // 手動選過帳戶就不再自動換
    await page.locator('[data-testid=acct-quick-acct] button', { hasText: '子卡一' }).click();
    await page.fill('input[aria-label="商家"]', '好市多');
    await page.locator('input[aria-label="商家"]').blur();
    await page.waitForTimeout(200);
    assert.equal(await page.locator('[data-testid=acct-select-acct]').inputValue(), card1);
  });
});

test('每月支出圖表明細：點細項分類列出這個月算進去的每一筆，分期標第幾期，加起來等於細項金額', { skip }, async () => {
  await withApp({}, async (a) => {
    const { page, s } = a;
    const be = s.backend;
    const today = be.ctx.FinDates.today(Date.now());
    const ym = today.slice(0, 7);
    const bank = be.call('upsertAccount', { account: { name: '明細銀行', type: '銀行', defaultSymbol: 'TWD' } }).data.account.id;
    const card = be.call('upsertAccount', { account: { name: '明細卡', type: '信用卡', defaultSymbol: 'TWD' } }).data.account.id;
    assert.ok(be.call('upsertCardSettings', { card: { accountId: card, statementDay: 25, dueDay: 10, limit: 300000, payAccountId: bank } }).ok);
    const cat = be.call('bootstrap').data.categories.find((c) => c.name === '3C 電子').id;
    const buy = be.ctx.FinDates.addMonths(ym, -5) + '-08';
    assert.ok(be.call('addInstallment', { tx: { type: '支出', date: buy, srcAccount: card, srcSymbol: 'TWD', srcQty: 96000, categoryId: cat, merchant: '甲店官方購物' }, terms: 12 }).ok);
    assert.ok(be.call('addTransaction', { tx: { type: '支出', date: ym + '-01', srcAccount: card, srcSymbol: 'TWD', srcQty: 8400, categoryId: cat, merchant: '乙店資料救援' } }).ok);
    const m = be.call('getMonthlyExpenses', { months: 1 }).data.months[0];
    const c3 = m.byCategory.find((x) => x.categoryId === cat).amount;
    await a.login(); await page.waitForSelector('[data-testid=networth]');
    await page.click('[data-testid=open-spending]');
    await page.waitForSelector('[data-testid=sp-total]');
    await page.click('[data-testid=sp-cat][data-cat="購物"]');
    await page.waitForSelector('[data-testid=sp-kid][data-cat="3C 電子"]');
    await page.click('[data-testid=sp-kid][data-cat="3C 電子"]');
    await page.waitForSelector('[data-testid=sp-items]');
    const items = page.locator('[data-testid=sp-items] [data-testid=sp-item]');
    assert.ok(await items.count() >= 2, '展示資料本身可能也有 3C 消費');
    const txt = await page.locator('[data-testid=sp-items]').innerText();
    assert.match(txt, /乙店資料救援[\s\S]*NT\$8,400/);
    assert.match(txt, /甲店官方購物[\s\S]*分期 第 \d+\/12 期[\s\S]*總額 NT\$96,000/);
    const sum = (await items.allInnerTexts()).reduce((acc, t) => acc + Number((t.match(/NT\$([\d,]+)\s*$/) || [0, '0'])[1].replace(/,/g, '')), 0);
    assert.equal(sum, c3);
  });
});

test('年度總覽：圖表切到「年度」看今年支出／收入／結餘、各分類、最大筆；可以換年份，點長條回到那個月', { skip }, async () => {
  await withApp({}, async (a) => {
    const { page, s } = a;
    const be = s.backend;
    const today = be.ctx.FinDates.today(Date.now());
    const y = Number(today.slice(0, 4));
    const bank = be.call('upsertAccount', { account: { name: '年度銀行', type: '銀行', defaultSymbol: 'TWD' } }).data.account.id;
    const cat = be.call('bootstrap').data.categories.find((c) => c.name === '早餐').id;
    assert.ok(be.call('addTransaction', { tx: { type: '支出', date: `${y}-01-15`, srcAccount: bank, srcSymbol: 'TWD', srcQty: 987654, categoryId: cat, merchant: '年度大筆測試' } }).ok);
    assert.ok(be.call('addTransaction', { tx: { type: '支出', date: `${y - 1}-01-15`, srcAccount: bank, srcSymbol: 'TWD', srcQty: 1234, categoryId: cat, merchant: '去年早餐' } }).ok);
    const ys = be.call('getYearSummary', {}).data;
    const exp = ys.months.slice(0, ys.cutoffMonth).reduce((t, m) => t + m.expense, 0);
    await a.login(); await page.waitForSelector('[data-testid=networth]');
    await page.click('[data-testid=open-spending]');
    await page.waitForSelector('[data-testid=sp-total]');
    await page.click('[data-testid=sp-year]');
    await page.waitForSelector('[data-testid=yr-expense]');
    assert.equal(await page.locator('[data-testid=yr-title]').innerText(), `${y} 年`);
    assert.equal(digits(await page.locator('[data-testid=yr-expense] .yr-num').innerText()), Math.round(exp));
    assert.match(await page.locator('[data-testid=yr-expense]').innerText(), /去年同期|沒有資料/);
    assert.match(await page.locator('[data-testid=yr-top]').innerText(), /年度大筆測試[\s\S]*NT\$987,654/);
    assert.ok(await page.locator('[data-testid=yr-cat]').count() >= 1);
    await page.click('[data-testid=yr-cat][data-cat="飲食"]');
    await page.waitForSelector('[data-testid=yr-kid]');
    // 換到去年
    await page.click('[data-testid=yr-prev]');
    await page.waitForFunction((t) => document.querySelector('[data-testid=yr-title]') && document.querySelector('[data-testid=yr-title]').innerText === t, `${y - 1} 年`);
    await page.waitForSelector('[data-testid=yr-top]');
    assert.match(await page.locator('[data-testid=yr-top]').innerText(), /去年早餐/);
    await page.click('[data-testid=yr-next]');
    await page.waitForFunction((t) => document.querySelector('[data-testid=yr-title]').innerText === t, `${y} 年`);
    // 點 1 月的長條 → 回到月圖表、看 1 月（12 個月範圍內才看得到）
    await page.click(`.sp-chart .sp-hit[data-ym="${y}-01"]`);
    await page.waitForSelector('[data-testid=sp-total]');
    assert.equal(await page.locator('[data-testid=sp-year].on').count(), 0);
    // 窄螢幕不會橫向溢出
    await page.click('[data-testid=sp-year]');
    await page.waitForSelector('[data-testid=yr-expense]');
    const over = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    assert.ok(over <= 0, `年度總覽橫向溢出 ${over}px`);
  });
});

test('交易分頁「明細｜圖表」：首頁按鈕開圖表、共用月份、圖表分類可跳到同月同分類的明細', { skip }, async () => {
  await withApp({}, async (a) => {
    const { page, s } = a;
    const be = s.backend;
    const today = be.ctx.FinDates.today(Date.now());
    const ym = today.slice(0, 7), prevYm = be.ctx.FinDates.addMonths(ym, -1);
    const bank = be.call('upsertAccount', { account: { name: '切換銀行', type: '銀行', defaultSymbol: 'TWD' } }).data.account.id;
    const cat = be.call('bootstrap').data.categories.find((c) => c.name === '早餐').id;
    assert.ok(be.call('addTransaction', { tx: { type: '支出', date: prevYm + '-03', srcAccount: bank, srcSymbol: 'TWD', srcQty: 321, categoryId: cat, merchant: '上月早餐店' } }).ok);
    await a.login(); await page.waitForSelector('[data-testid=networth]');
    await page.click('[data-testid=open-spending]');
    await page.waitForSelector('[data-testid=sp-total]');
    assert.match(await page.evaluate(() => location.hash), /#\/tx\?view=chart/);
    assert.equal(await page.locator('.sheet').count(), 0, '整頁顯示，不是彈出視窗');
    assert.equal(await page.locator('[data-testid=tx-view] button.on').innerText(), '圖表');
    // 圖表換到上個月 → 切到明細也是上個月
    await page.click(`[data-testid=sp-months] [data-ym="${prevYm}"]`);
    await page.click('[data-testid=tx-view] button[data-view=list]');
    await page.waitForSelector('.month-nav');
    assert.match(await page.locator('.month-nav').innerText(), new RegExp(`${Number(prevYm.slice(5))} 月`));
    // 回到圖表：展開飲食 → 早餐 → 看這個月的交易明細
    await page.click('[data-testid=tx-view] button[data-view=chart]');
    await page.waitForSelector('[data-testid=sp-cat][data-cat="飲食"]');
    await page.click('[data-testid=sp-cat][data-cat="飲食"]');
    await page.click('[data-testid=sp-kid][data-cat="早餐"]');
    await page.click('[data-testid=sp-to-list]');
    await page.waitForSelector('.month-nav');
    for (let i = 0; i < 30; i++) { await page.waitForTimeout(100); if ((await page.locator('.main').innerText()).includes('上月早餐店')) break; }
    assert.equal(await page.locator('select[aria-label="分類"]').inputValue(), cat);
    assert.match(await page.locator('.main').innerText(), /上月早餐店/);
  });
});

test('提醒確認也能延後：保險費還沒扣就按延後，選 1 週後，待辦改到還沒到日子', { skip }, async () => {
  await withApp({}, async (a) => {
    const { page, s } = a;
    const be = s.backend;
    const today = be.ctx.FinDates.today(Date.now());
    const card = be.call('upsertAccount', { account: { name: '保險卡', type: '信用卡', defaultSymbol: 'TWD' } }).data.account.id;
    const cat = be.call('bootstrap').data.categories.find((c) => c.name === '保險費').id;
    const r = be.call('upsertRecurring', { recurring: { name: '保險-醫療險', freq: '每年', days: [Number(today.slice(8, 10))], holiday: '不調整', startDate: today, type: '支出', srcAccount: card, srcSymbol: 'TWD', srcQty: 12000, categoryId: cat, mode: '提醒確認' } });
    assert.ok(r.ok, JSON.stringify(r));
    be.ctx.FinRecurringJob.runDaily(Date.now());
    const p = be.call('bootstrap').data.pendingConfirmations.find((t) => t.recurringId === r.data.recurring.id);
    assert.ok(p, '今天產生待確認');
    await a.login(); await page.waitForSelector('[data-testid=networth]');
    await a.tab('todo');
    await page.waitForSelector('[data-testid=todo-now] [data-testid=postpone-pending]');
    await page.click('[data-testid=todo-now] [data-testid=postpone-pending]');
    await page.waitForSelector('[data-testid=postpone-date]');
    await page.click('.sheet button:text-is("1 週後")');
    const want = be.ctx.FinDates.addDays(today, 7);
    assert.equal(await page.locator('[data-testid=postpone-date]').inputValue(), want);
    await page.click('.sheet .btn-primary');
    await page.waitForSelector('.sheet', { state: 'detached' });
    for (let i = 0; i < 30; i++) { await page.waitForTimeout(100); if (be.call('bootstrap').data.pendingConfirmations.find((t) => t.id === p.id).date === want) break; }
    assert.equal(be.call('bootstrap').data.pendingConfirmations.find((t) => t.id === p.id).date, want);
    await page.waitForSelector('[data-testid=todo-later] [data-testid=pending-item]');
    assert.match(await page.locator('[data-testid=todo-later]').innerText(), /保險-醫療險/);
  });
});

test('定期轉帳表單：金額只填一次（沒有第二個金額欄），存起來轉入金額跟轉出一樣', { skip }, async () => {
  await withApp({}, async (a) => {
    const { page, s } = a;
    const be = s.backend;
    const from = be.call('upsertAccount', { account: { name: '轉出銀行', type: '銀行', defaultSymbol: 'TWD' } }).data.account.id;
    const to = be.call('upsertAccount', { account: { name: '還款銀行', type: '銀行', defaultSymbol: 'TWD' } }).data.account.id;
    await a.login(); await page.waitForSelector('[data-testid=networth]');
    await a.tab('recurring');
    await page.click('[data-testid=add-recurring]');
    await page.waitForSelector('.sheet [data-testid=recurring-freq]');
    const field = (label) => page.locator(`.sheet label.field:has(span.lbl:text-is("${label}"))`);
    await field('名稱').locator('input').fill('己銀-還款');
    await field('類型').locator('select').selectOption('轉帳');
    await page.waitForSelector('[data-testid=rec-transfer-amount]');
    assert.equal(await page.locator('.sheet span.lbl:text-is("金額")').count(), 1, '只有一個金額欄');
    await field('轉出帳戶').locator('select').selectOption(from);
    await field('轉入帳戶').locator('select').selectOption(to);
    await page.fill('[data-testid=rec-transfer-amount]', '10606');
    await field('執行日（可填多個，用逗號分隔，例如 6,16,26）').locator('input').fill('15');
    await page.click('[data-testid=recurring-save]');
    await page.waitForSelector('.sheet', { state: 'detached' });
    const t = be.call('bootstrap').data.recurring.find((x) => x.name === '己銀-還款');
    assert.ok(t);
    assert.deepEqual([t.srcAccount, t.dstAccount, t.srcQty, t.dstQty, t.dstSymbol], [from, to, 10606, 10606, 'TWD']);
  });
});

test('定期表單「每N個月」：每 6 個月的房租一個範本就好，列表寫「每 6 個月（1、7 月）29號」', { skip }, async () => {
  await withApp({}, async (a) => {
    const { page, s } = a;
    const be = s.backend;
    const bank = be.call('upsertAccount', { account: { name: '房租銀行', type: '銀行', defaultSymbol: 'TWD' } }).data.account.id;
    await a.login(); await page.waitForSelector('[data-testid=networth]');
    await a.tab('recurring');
    await page.click('[data-testid=add-recurring]');
    await page.waitForSelector('.sheet [data-testid=recurring-freq]');
    const field = (label) => page.locator(`.sheet label.field:has(span.lbl:text-is("${label}"))`);
    await field('名稱').locator('input').fill('房租');
    await page.selectOption('.sheet [data-testid=recurring-freq]', '每N個月');
    await page.waitForSelector('.sheet [data-testid=recurring-anchor]');
    assert.match(await page.locator('.sheet').innerText(), /每 6 個月 → 1\/29、7\/29/);
    await page.fill('.sheet [data-testid=recurring-days]', '6');
    await field('假日處理').locator('select').selectOption('不調整');
    await field('起始日').locator('input').fill('2027-01-29');
    await field('付款帳戶').locator('select').selectOption(bank);
    await field('預計金額').locator('input').fill('36000');
    const catSel = field('分類').locator('select');
    await catSel.selectOption(await catSel.locator('option').nth(1).getAttribute('value'));
    await page.click('.sheet [data-testid=recurring-save]');
    await page.waitForSelector('.sheet', { state: 'detached' });
    const t = be.call('bootstrap').data.recurring.find((x) => x.name === '房租');
    assert.deepEqual([t.freq, t.days, t.startDate, t.anchor], ['每N個月', '6', '2027-01-29', '固定']);
    await page.waitForSelector('[data-testid=recurring-item][data-name="房租"]');
    assert.match(await page.locator('[data-testid=recurring-item][data-name="房租"]').innerText(), /每 6 個月（1、7 月）29號/);
  });
});

test('常用交易：記一筆時「存成常用交易」，下次按一下就帶好類型、帳戶、分類、商家；設定裡可以刪除', { skip }, async () => {
  await withApp({}, async (a) => {
    const { page, s } = a;
    const be = s.backend;
    await a.login(); await page.waitForSelector('[data-testid=networth]');
    await a.fab();
    assert.equal(await page.locator('[data-testid=quick-chip]').count(), 0, '還沒有常用交易');
    await page.fill('input[aria-label="金額"]', '85');
    await page.selectOption('select[aria-label="付款帳戶"]', { label: '錢包現金' });
    await a.pickCategory('飲食', '午餐');
    await page.fill('input[placeholder^="例如"]', '池上便當');
    await page.click('[data-testid=save-quick]');
    await page.waitForSelector('[data-testid=quick-name]');
    assert.equal(await page.inputValue('[data-testid=quick-name]'), '池上便當');
    await page.fill('[data-testid=quick-name]', '便當');
    await page.click('[data-testid=quick-save]');
    await page.waitForSelector('[data-testid=quick-chip][data-name="便當"]');
    const q = be.call('bootstrap').data.quickTx[0];
    assert.deepEqual([q.name, q.type, q.merchant, q.amount], ['便當', '支出', '池上便當', 85]);
    await a.save();
    await page.waitForSelector('.sheet', { state: 'detached' });
    // 下一次：先切到收入，再按常用 → 回到支出並帶好
    await a.fab();
    await page.click('.sheet button[data-type="收入"]');
    await page.click('[data-testid=quick-chip][data-name="便當"]');
    assert.equal(await page.locator('.sheet .seg button.on').innerText(), '支出');
    assert.equal(await page.inputValue('input[aria-label="金額"]'), '85');
    assert.equal(await page.inputValue('input[placeholder^="例如"]'), '池上便當');
    await page.fill('input[aria-label="金額"]', '95');
    await a.save();
    await page.waitForSelector('.sheet', { state: 'detached' });
    let t = null;
    for (let i = 0; i < 30 && !t; i++) { await page.waitForTimeout(100); t = be.call('listTransactions', { filters: {}, limit: 50 }).data.items.find((x) => x.merchant === '池上便當' && x.srcQty === 95); }
    assert.ok(t);
    assert.equal(t.categoryId, q.categoryId);
    assert.equal(t.srcAccount, q.acct);
    // 設定 › 常用交易 → 刪除
    await a.tab('settings');
    await page.click('[data-testid=open-quick]');
    await page.waitForSelector('[data-testid=quick-item][data-name="便當"]');
    await page.click('[data-testid=quick-delete]');
    await page.locator('.sheet-foot .btn-danger').last().click();
    await page.waitForFunction(() => !document.querySelector('[data-testid=quick-item]'));
    assert.equal(be.call('bootstrap').data.quickTx.length, 0);
  });
});

test('定期：每年／每季寫出月份；支出可以依月份填預估金額，列表顯示下次約多少', { skip }, async () => {
  await withApp({}, async (a) => {
    const { page, s } = a;
    const be = s.backend;
    const today = be.ctx.FinDates.today(Date.now());
    const card = be.call('upsertAccount', { account: { name: '電費卡', type: '信用卡', defaultSymbol: 'TWD' } }).data.account.id;
    const cat = be.call('bootstrap').data.categories.find((c) => c.type === '支出' && !c.parentId).id;
    const y = Number(today.slice(0, 4)) + 1;
    assert.ok(be.call('upsertRecurring', { recurring: { name: '保險年繳', freq: '每年', days: [24], holiday: '不調整', startDate: `${y}-12-24`, type: '支出', srcAccount: card, srcSymbol: 'TWD', srcQty: 24000, categoryId: cat, mode: '提醒確認' } }).ok);
    assert.ok(be.call('upsertRecurring', { recurring: { name: '季繳', freq: '每季', days: [15], holiday: '不調整', startDate: `${y}-02-15`, type: '支出', srcAccount: card, srcSymbol: 'TWD', srcQty: 100, categoryId: cat, mode: '自動入帳' } }).ok);
    assert.ok(be.call('upsertRecurring', { recurring: { name: '半年', freq: '每N個月', days: [6], holiday: '不調整', startDate: `${y}-01-26`, type: '支出', srcAccount: card, srcSymbol: 'TWD', srcQty: 100, categoryId: cat, mode: '自動入帳' } }).ok);
    await a.login(); await page.waitForSelector('[data-testid=networth]');
    await a.tab('recurring');
    await page.waitForSelector('[data-testid=recurring-item][data-name="保險年繳"]');
    assert.match(await page.locator('[data-testid=recurring-item][data-name="保險年繳"]').innerText(), /每年 12\/24/);
    assert.match(await page.locator('[data-testid=recurring-item][data-name="季繳"]').innerText(), /每季（2、5、8、11 月）15號/);
    assert.match(await page.locator('[data-testid=recurring-item][data-name="半年"]').innerText(), /每 6 個月（1、7 月）26號/);
    // 新增一個依月份預估的電費
    await page.click('[data-testid=add-recurring]');
    await page.waitForSelector('.sheet [data-testid=recurring-freq]');
    const field = (label) => page.locator(`.sheet label.field:has(span.lbl:text-is("${label}"))`);
    await field('名稱').locator('input').fill('電費');
    await page.selectOption('.sheet [data-testid=recurring-freq]', '每N個月');
    await page.fill('.sheet [data-testid=recurring-days]', '2');
    await field('起始日').locator('input').fill(`${y}-01-09`);
    await field('付款帳戶').locator('select').selectOption(card);
    await field('預計金額').locator('input').fill('4300');
    const catSel = field('分類').locator('select');
    await catSel.selectOption(await catSel.locator('option').nth(1).getAttribute('value'));
    await page.check('[data-testid=rec-me-toggle]');
    await page.waitForSelector('[data-testid=rec-me-grid]');
    await page.fill('[data-testid=rec-me-grid] input[data-month="1"]', '2500');
    await page.fill('[data-testid=rec-me-grid] input[data-month="7"]', '5,730');
    await page.click('.sheet [data-testid=recurring-save]');
    await page.waitForSelector('.sheet', { state: 'detached' });
    const t = be.call('bootstrap').data.recurring.find((x) => x.name === '電費');
    assert.equal(t.monthEstimates, '1月:2500、7月:5730');
    await page.waitForSelector('[data-testid=recurring-item][data-name="電費"]');
    assert.match(await page.locator('[data-testid=recurring-item][data-name="電費"]').innerText(), /平均，各月不同[\s\S]*約 NT\$2,500/);
    // 編輯時帶回各月預估
    await page.click('[data-testid=recurring-item][data-name="電費"] [data-testid=recurring-edit]');
    await page.waitForSelector('[data-testid=rec-me-grid]');
    assert.equal(await page.inputValue('[data-testid=rec-me-grid] input[data-month="7"]'), '5730');
  });
});

test('定期頁分組：收入／支出／轉帳分組並寫每月約多少（每年除以 12）；支出依大分類分小組可展開；上方總覽與下一筆；停用的在最後', { skip }, async () => {
  await withApp({}, async (a) => {
    const { page, s } = a;
    const be = s.backend;
    const today = be.ctx.FinDates.today(Date.now());
    const bank = be.call('upsertAccount', { account: { name: '分組銀行', type: '銀行', defaultSymbol: 'TWD' } }).data.account.id;
    const card = be.call('upsertAccount', { account: { name: '分組卡', type: '信用卡', defaultSymbol: 'TWD' } }).data.account.id;
    const cats = be.call('bootstrap').data.categories;
    const cat = (n, type) => cats.find((c) => c.name === n && c.type === (type || '支出')).id;
    const start = be.ctx.FinDates.addDays(today, 3);
    const day = Number(start.slice(8, 10));
    const add = (rec) => { const r = be.call('upsertRecurring', { recurring: Object.assign({ holiday: '不調整', startDate: start, mode: '自動入帳', days: [day], freq: '每月' }, rec) }); assert.ok(r.ok, JSON.stringify(r)); return r.data.recurring; };
    add({ name: '分組-本薪', type: '收入', dstAccount: bank, dstSymbol: 'TWD', dstQty: 50000, categoryId: cats.find((c) => c.type === '收入' && c.parentId).id });
    add({ name: '分組-保險', type: '支出', freq: '每年', srcAccount: card, srcSymbol: 'TWD', srcQty: 12000, categoryId: cat('保險費'), mode: '提醒確認' });
    add({ name: '分組-手機', type: '支出', srcAccount: card, srcSymbol: 'TWD', srcQty: 499, categoryId: cat('網路電話') });
    add({ name: '分組-自提', type: '轉帳', srcAccount: bank, srcSymbol: 'TWD', srcQty: 3000, dstAccount: card });
    const off = add({ name: '分組-停用的', type: '支出', srcAccount: card, srcSymbol: 'TWD', srcQty: 1, categoryId: cat('網路電話') });
    assert.ok(be.call('setRecurringActive', { id: off.id, active: false }).ok);
    await a.login(); await page.waitForSelector('[data-testid=networth]');
    await a.tab('recurring');
    await page.waitForSelector('[data-testid=recurring-overview]');
    assert.match(await page.locator('[data-testid=recurring-overview]').innerText(), /每月固定收支[\s\S]*固定收入[\s\S]*固定支出[\s\S]*差額/);
    assert.match(await page.locator('[data-testid=recurring-next]').innerText(), /下一筆：/);
    for (const g of ['income', 'expense', 'transfer', 'inactive']) assert.equal(await page.locator(`[data-testid=rec-group][data-group="${g}"]`).count(), 1, g);
    // 支出小組：醫療保健（保險 12,000/年 → 每月約 1,000），預設展開；點標題收合；「全部收合／全部展開」
    const med = page.locator('[data-testid=rec-group][data-group="expense:醫療保健"]');
    assert.match(await med.innerText(), /醫療保健[\s\S]*1 筆[\s\S]*每月約 NT\$1,000/);
    await page.waitForSelector('[data-testid=recurring-item][data-name="分組-保險"]');
    await med.click();
    assert.equal(await page.locator('[data-testid=recurring-item][data-name="分組-保險"]').count(), 0, '點標題收合');
    await page.click('[data-testid=rec-sub-all]'); // 有一組收合 → 全部收合
    assert.equal(await page.locator('[data-testid=recurring-item][data-name="分組-手機"]').count(), 0);
    assert.equal(await page.locator('[data-testid=rec-sub-all]').innerText(), '全部展開');
    await page.click('[data-testid=rec-sub-all]');
    await page.waitForSelector('[data-testid=recurring-item][data-name="分組-保險"]');
    assert.match(await page.locator('[data-testid=recurring-item][data-name="分組-保險"]').innerText(), /每年 \d+\/\d+ · 提醒確認[\s\S]*NT\$12,000 · 下次/);
    // 停用的在最後、預設收合
    assert.equal(await page.locator('[data-testid=recurring-item][data-name="分組-停用的"]').count(), 0);
    await page.click('[data-testid=rec-group][data-group="inactive"]');
    await page.waitForSelector('[data-testid=recurring-item][data-name="分組-停用的"]');
    // 收合收入；重新整理後還記得
    await page.click('[data-testid=rec-group][data-group="income"]');
    assert.equal(await page.locator('[data-testid=recurring-item][data-name="分組-本薪"]').count(), 0);
    await page.reload(); await page.waitForSelector('.tabbar'); await a.tab('recurring');
    await page.waitForSelector('[data-testid=recurring-overview]');
    assert.equal(await page.locator('[data-testid=recurring-item][data-name="分組-本薪"]').count(), 0, '收合狀態有記住');
    // 依日期：本月（3 天後的）／一年內（保險每年，起始 3 天後所以也在本月或下個月）
    await page.click('[data-testid=rec-view] button[data-view=date]');
    await page.waitForSelector('[data-testid=rec-date-group]');
    const firstBucket = await page.locator('[data-testid=rec-date-group]').first().innerText();
    assert.match(firstBucket, /(本月|下個月)[\s\S]*分組-/);
    assert.match(await page.locator('.main').innerText(), /分組-本薪[\s\S]*\+NT\$50,000/);
    assert.match(await page.locator('.main').innerText(), /另有 1 個已停用的範本/);
  });
});

test('新增帳戶與分類', { skip }, async () => {
  await withApp({ demo: false }, async (a) => {
    const { page } = a;
    await a.login(); await page.waitForSelector('[data-testid=networth]');
    assert.match(await page.locator('.card.empty').innerText(), /歡迎使用/);
    await page.click('text=新增第一個帳戶');
    await page.fill('.sheet input[maxlength="40"] >> nth=0', '測試銀行活存');
    await page.click('[data-testid=account-save]');
    await page.waitForSelector('.sheet', { state: 'detached' });
    await page.waitForFunction(() => /測試銀行活存/.test(document.body.innerText));
    await a.tab('accounts');
    await page.click('[data-testid=subtab-categories]');
    await page.waitForSelector('.card .item');
    await page.click('button[aria-label="在 飲食 底下新增子分類"]');
    await page.fill('.sheet input[maxlength="30"]', '零食');
    await page.click('.sheet .btn-primary');
    await page.waitForSelector('.sheet', { state: 'detached' });
    await page.waitForFunction(() => /零食/.test(document.body.innerText));
    assert.ok(a.bootstrap().categories.some((c) => c.name === '零食'));
  });
});

test('隱私遮蔽：金額顯示 ****，重新整理後仍保持', { skip }, async () => {
  await withApp({}, async (a) => {
    const { page } = a;
    await a.login(); await page.waitForSelector('[data-testid=networth]');
    await page.click('button[aria-label=隱藏金額]');
    assert.equal(await page.locator('[data-testid=networth]').innerText(), '****');
    await page.reload();
    await page.waitForSelector('[data-testid=networth]');
    assert.equal(await page.locator('[data-testid=networth]').innerText(), '****');
    assert.ok(!/\d{3}/.test(await page.locator('.main').innerText().then((t) => t.replace(/20\d\d/g, '').replace(/\d+\/\d+/g, ''))), '整頁不該出現金額數字');
  });
});

test('手機「上一頁」會先關閉視窗，而不是離開頁面', { skip }, async () => {
  await withApp({}, async (a) => {
    const { page } = a;
    await a.login(); await page.waitForSelector('[data-testid=networth]');
    await a.tab('accounts');
    await a.fab();
    await page.goBack();
    await page.waitForSelector('.sheet', { state: 'detached' });
    assert.match(page.url(), /#\/accounts/);
    // 視窗接著關閉、再開新視窗，也不會亂掉
    await a.fab();
    await page.click('.sheet button[aria-label=關閉]');
    await page.waitForSelector('.sheet', { state: 'detached' });
    await page.waitForTimeout(50);
    assert.match(page.url(), /#\/accounts/);
  });
});

test('鎖定：回到登入畫面，資料清除；設定頁可切換外觀與漲跌顏色', { skip }, async () => {
  await withApp({}, async (a) => {
    const { page } = a;
    await a.login(); await page.waitForSelector('[data-testid=networth]');
    await a.tab('settings');
    await page.click('.seg button:has-text("深色")');
    assert.equal(await page.evaluate(() => document.documentElement.getAttribute('data-theme')), 'dark');
    await page.click('.seg button:has-text("綠漲紅跌")');
    assert.equal(await page.evaluate(() => document.documentElement.getAttribute('data-updown')), 'us');
    await page.click('button:has-text("鎖定並登出")');
    await page.waitForSelector('input[aria-label="PIN"]');
    assert.equal(await page.evaluate(() => localStorage.getItem('fin.session')), null);
    assert.equal(await page.evaluate(() => document.documentElement.getAttribute('data-theme')), 'dark', '外觀設定保留');
  });
});

test('版面：各頁在 360px 寬度不會左右捲動；電腦寬度顯示側邊欄', { skip }, async () => {
  await withApp({ viewport: { width: 360, height: 740 } }, async (a) => {
    const { page } = a;
    await a.login(); await page.waitForSelector('[data-testid=networth]');
    for (const id of ['home', 'tx', 'accounts', 'invest', 'settings']) {
      await a.tab(id); await page.waitForTimeout(400);
      const over = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      assert.ok(over <= 0, `${id} 頁橫向溢出 ${over}px`);
    }
    await a.fab();
    const over = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    assert.ok(over <= 0, '表單橫向溢出');
  });
  await withApp({ viewport: { width: 1280, height: 800 }, desktop: true }, async (a) => {
    const { page } = a;
    await a.login(); await page.waitForSelector('[data-testid=networth]');
    assert.equal(await page.locator('.sidebar').isVisible(), true);
    assert.equal(await page.locator('.tabbar').isVisible(), false);
    await page.click('.sidebar a[data-tab=accounts]');
    await page.waitForSelector('[data-testid=add-account]');
  });
});

test('首頁資產配置：類別占比加起來 100%，點一列展開明細；切到幣別會記住；負債比與最大一檔', { skip }, async () => {
  await withApp({}, async (a) => {
    const { page } = a;
    await a.login(); await page.waitForSelector('[data-testid=allocation]');
    const al = a.bootstrap().allocation;
    assert.ok(al.assets > 0);
    const pcts = await page.locator('[data-testid=allocation] [data-testid=alloc-pct]').allInnerTexts();
    assert.equal(pcts.length, al.byClass.length);
    const sum = pcts.reduce((s, t) => s + Number(t.replace('%', '')), 0);
    assert.ok(Math.abs(sum - 100) < 0.6, '百分比加起來約 100%：' + sum);
    assert.equal(await page.locator('[data-testid=alloc-bar] .al-seg').count(), al.byClass.length);
    // 點最大的一列展開明細
    await page.locator('[data-testid=alloc-row]').first().click();
    await page.waitForSelector('[data-testid=alloc-items] li');
    const biggest = al.byClass.slice().sort((x, y) => y.value - x.value)[0];
    assert.equal(await page.locator('[data-testid=alloc-items] li').count(), biggest.items.length);
    // 切到幣別，重新整理後還是幣別
    await page.click('[data-testid=alloc-mode-currency]');
    await page.waitForFunction(() => document.querySelector('[data-testid=alloc-mode-currency]').classList.contains('on'));
    assert.equal(await page.locator('[data-testid=alloc-row]').count(), al.byCurrency.length);
    await page.reload(); await page.waitForSelector('[data-testid=allocation]');
    assert.ok(await page.locator('[data-testid=alloc-mode-currency].on').count());
    if (al.liabilities > 0) assert.match(await page.locator('[data-testid=alloc-debt]').innerText(), /負債比/);
    if (al.top) assert.match(await page.locator('[data-testid=alloc-top]').innerText(), new RegExp(al.top.symbol));
  });
});

test('信用卡對帳：從信用卡總覽打開合併帳單的對帳，填銀行金額看差額、全部勾選、把一筆移到下期後對上；重開還記得勾選', { skip }, async () => {
  await withApp({}, async (a) => {
    const { page, s } = a;
    const be = s.backend;
    const acct = (name) => be.call('upsertAccount', { account: { name, type: '信用卡', defaultSymbol: 'TWD', institution: '丙銀' } }).data.account.id;
    const fA = acct('丙銀-子卡一'), fB = acct('丙銀-子卡二');
    const today = be.ctx.FinDates.today(Date.now());
    const day = (n) => be.ctx.FinDates.addDays(today, n);
    const dom = (d) => Number(d.slice(8, 10));
    const statementDay = dom(day(-5)), dueDay = dom(day(7));
    for (const id of [fA, fB]) assert.ok(be.call('upsertCardSettings', { card: { accountId: id, statementDay, dueDay, limit: 300000, limitGroup: '丙銀' } }).ok);
    const food = be.call('bootstrap').data.categories.find((c) => c.name === '午餐' && c.type === '支出').id;
    const spend = (acc, d, amt, merchant) => be.call('addTransaction', { tx: { type: '支出', date: d, srcAccount: acc, srcSymbol: 'TWD', srcQty: amt, categoryId: food, merchant } }).data.tx.id;
    spend(fA, day(-20), 4000, 'Costco'); spend(fB, day(-15), 6000, 'IKEA');
    const near = spend(fA, day(-5), 300, '全家');

    await a.login(); await page.waitForSelector('[data-testid=networth]');
    await a.tab('accounts');
    await page.click('[data-card-group="丙銀"]');
    await page.click('[data-testid=card-recon]');
    await page.waitForSelector('[data-testid=recon-lines] li');
    assert.equal(await page.locator('[data-testid=recon-lines] li').count(), 3);
    assert.match(await page.locator('[data-testid=recon-total]').innerText(), /10,300/);
    await page.fill('[data-testid=recon-bank]', '10,000');
    await page.locator('[data-testid=recon-bank]').press('Tab');
    await page.waitForFunction(() => /300/.test(document.querySelector('[data-testid=recon-diff]')?.innerText || ''));
    await page.click('[data-testid=recon-all]');
    await page.waitForFunction(() => /3\/3/.test(document.querySelector('[data-testid=recon-checked]').innerText));
    // 銀行把結帳日那天的全家列到下期
    await page.click(`[data-key="${near}"] [data-testid=recon-move]`);
    await page.waitForFunction(() => /對上了/.test(document.querySelector('[data-testid=recon-diff]')?.innerText || ''));
    assert.equal(await page.locator('[data-testid=recon-lines] li').count(), 2);
    assert.equal(be.call('bootstrap').data.recent.find((t) => t.id === near).settleDate, day(-4));
    // 勾選和銀行金額存在後端
    const r = be.call('getCardRecon', { accountId: fB }).data;
    assert.equal(r.checkedCount, 2); assert.equal(r.bankAmount, 10000); assert.equal(r.diff, 0);
    await page.reload(); await page.waitForSelector('[data-card-group="丙銀"]'); // 重新整理後還在帳戶頁
    await page.click('[data-card-group="丙銀"]');
    await page.click('[data-testid=card-recon]');
    await page.waitForFunction(() => /2\/2/.test(document.querySelector('[data-testid=recon-checked]')?.innerText || ''));
    assert.equal(await page.locator('[data-testid=recon-bank]').inputValue(), '10000');
  });
});

test('定期頁：停用的範本有「刪除」，確認後從列表消失；啟用中的沒有刪除按鈕', { skip }, async () => {
  await withApp({}, async (a) => {
    const { page, s } = a;
    const be = s.backend;
    const boot = be.call('bootstrap').data;
    const bank = boot.accounts.find((x) => x.type === '銀行').id;
    const rent = boot.categories.find((c) => c.name === '房租房貸').id;
    const mk = (name) => be.call('upsertRecurring', { recurring: { name, freq: '每年', days: [26], holiday: '不調整', startDate: '2027-07-26', type: '支出', srcAccount: bank, srcSymbol: 'TWD', srcQty: 36000, categoryId: rent, mode: '提醒確認' } }).data.recurring;
    const old = mk('房租-7月'); mk('房租');
    assert.ok(be.call('setRecurringActive', { id: old.id, active: false }).ok);
    await a.login(); await page.waitForSelector('[data-testid=networth]');
    await a.tab('recurring');
    await page.click('[data-testid=rec-group][data-group=inactive]'); // 「已停用」預設收合
    const row = page.locator('[data-testid=recurring-item][data-name="房租-7月"]');
    await row.waitFor();
    assert.equal(await page.locator('[data-testid=recurring-item][data-name="房租"] [data-testid=recurring-delete]').count(), 0);
    await row.locator('[data-testid=recurring-delete]').click();
    await page.click('.sheet-foot .btn-danger');
    await page.waitForFunction(() => !document.querySelector('[data-testid=recurring-item][data-name="房租-7月"]'));
    await page.waitForFunction(() => /已刪除/.test(document.body.innerText));
    assert.ok(!be.call('bootstrap').data.recurring.find((r) => r.id === old.id));
    assert.ok(be.call('bootstrap').data.recurring.find((r) => r.name === '房租'));
  });
});

test('指紋／臉部登入：設定裡啟用（先驗 PIN 再跳指紋）、重開自動用指紋登入、鎖定後按按鈕登入、變更 PIN 後仍可用、停用後回到 PIN', { skip }, async () => {
  await withApp({}, async (a) => {
    const { page, ctx, s } = a;
    // WebAuthn 要有合法網域（127.0.0.1 不行），改走 localhost；用 Chrome 的虛擬驗證器模擬「有指紋、驗證都通過、支援 PRF」的手機
    await page.goto(s.url.replace('127.0.0.1', 'localhost'));
    const cdp = await ctx.newCDPSession(page);
    await cdp.send('WebAuthn.enable', { enableUI: false });
    await cdp.send('WebAuthn.addVirtualAuthenticator', { options: { protocol: 'ctap2', ctap2Version: 'ctap2_1', transport: 'internal', hasResidentKey: true, hasUserVerification: true, isUserVerified: true, hasPrf: true, automaticPresenceSimulation: true } });
    await a.login(); await page.waitForSelector('[data-testid=networth]');
    assert.equal(await page.locator('[data-testid=bio-login]').count(), 0);
    await a.tab('settings');
    await page.waitForSelector('[data-testid=bio-enable]');
    await page.click('[data-testid=bio-enable]');
    await page.fill('.sheet input[aria-label="目前的 PIN"]', '000000');
    await page.click('[data-testid=bio-enroll]');
    await page.waitForFunction(() => /PIN 不正確/.test(document.querySelector('.sheet .notice.bad')?.innerText || ''));
    await page.fill('.sheet input[aria-label="目前的 PIN"]', s.pin);
    await page.click('[data-testid=bio-enroll]');
    await page.waitForFunction(() => /已啟用，下次登入可以用指紋/.test(document.body.innerText));
    await page.waitForFunction(() => /已啟用/.test(document.querySelector('[data-testid=bio-status]')?.innerText || ''));
    const rec = await page.evaluate(() => localStorage.getItem('fin.bio'));
    assert.ok(rec && JSON.parse(rec).ct && !rec.includes(s.pin), '加密後的 PIN 存在裝置裡，不能是明文');
    // 這台裝置「閒置多久要重新登入」：選 7 天 → 存在本機、工作階段碼換成 7 天效期；重新整理後仍是 7 天
    assert.equal(await page.locator('[data-testid=ttl-select]').inputValue(), '0');
    await page.selectOption('[data-testid=ttl-select]', '10080');
    await page.waitForFunction(() => (JSON.parse(localStorage.getItem('fin.session') || '{}').ttl === 10080));
    assert.equal(await page.evaluate(() => localStorage.getItem('fin.ttlMinutes')), '10080');
    await page.reload();
    await page.waitForSelector('.tabbar a[data-tab=home]');
    assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem('fin.session') || '{}').ttl), 10080);
    await a.tab('settings');
    await page.waitForSelector('[data-testid=relock-select]');
    // 離開 App 太久的輕鎖定：啟用指紋後預設 3 分鐘；設定頁可改；離開不到時間回來不鎖
    assert.equal(await page.locator('[data-testid=relock-select]').inputValue(), '3');
    await page.evaluate(() => { localStorage.setItem('fin.hiddenAt', String(Date.now() - 2 * 60000)); document.dispatchEvent(new Event('visibilitychange')); });
    await page.waitForTimeout(300);
    assert.equal(await page.locator('[data-testid=lockscreen]').count(), 0, '離開 2 分鐘不到 3 分鐘：不鎖');
    // 離開 4 分鐘回來：蓋上鎖定畫面，指紋自動驗證通過就解開，登入狀態不變（沒有再呼叫 login）
    await page.evaluate(() => { localStorage.setItem('fin.hiddenAt', String(Date.now() - 4 * 60000)); document.dispatchEvent(new Event('visibilitychange')); });
    await page.waitForSelector('[data-testid=lockscreen]');
    await page.waitForFunction(() => !document.querySelector('[data-testid=lockscreen]'));
    assert.ok(await page.locator('.tabbar a[data-tab=home]').count() > 0, '解鎖後還在原本的畫面');
    // 改成「立即」，用「改用 PIN 登入」→ 走正常登入頁
    await page.selectOption('[data-testid=relock-select]', '0');
    await page.waitForTimeout(100);
    assert.equal(await page.evaluate(() => localStorage.getItem('fin.relock')), '0');
    await page.evaluate(() => { localStorage.setItem('fin.hiddenAt', String(Date.now() - 1000)); document.dispatchEvent(new Event('visibilitychange')); });
    await page.waitForSelector('[data-testid=lockscreen]');
    await page.click('[data-testid=relock-pin]');
    await page.waitForSelector('input[aria-label="PIN"]');
    assert.equal(await page.locator('[data-testid=lockscreen]').count(), 0);
    await page.fill('input[aria-label="PIN"]', s.pin);
    await page.click('button[type=submit]');
    await page.waitForSelector('.tabbar a[data-tab=home]');
    await a.tab('settings');
    await page.selectOption('[data-testid=relock-select]', 'off');
    // 重新整理（App 整個關掉再開）也會比對上次離開時間：設「不用」就不鎖
    await page.evaluate(() => localStorage.setItem('fin.hiddenAt', String(Date.now() - 60 * 60000)));
    await page.reload();
    await page.waitForSelector('.tabbar a[data-tab=home]');
    await page.waitForTimeout(300);
    assert.equal(await page.locator('[data-testid=lockscreen]').count(), 0);
    await page.selectOption('[data-testid=relock-select]', '3');
    // session 失效後重開：登入頁有指紋按鈕，而且自動跳驗證、不用輸入 PIN 就進首頁
    await page.evaluate(() => localStorage.removeItem('fin.session'));
    await page.reload();
    await page.waitForSelector('[data-testid=bio-login]');
    await page.waitForSelector('.tabbar a[data-tab=home]'); // 不用輸入 PIN 就登入了（停在原本的設定頁）
    await a.tab('home'); await page.waitForSelector('[data-testid=networth]');
    // 從設定「鎖定並登出」：不自動跳，按按鈕才驗
    await a.tab('settings');
    await page.click('text=鎖定並登出');
    await page.waitForSelector('[data-testid=bio-login]');
    await page.waitForTimeout(400);
    assert.equal(await page.locator('.tabbar').count(), 0, '主動登出後不該自動用指紋登入');
    await page.click('[data-testid=bio-login]');
    await page.waitForSelector('.tabbar a[data-tab=home]');
    // 變更 PIN：指紋登入跟著更新（用新 PIN 重新加密），登出再用指紋登入成功
    await a.tab('settings');
    await page.click('text=變更 PIN');
    const inputs = page.locator('.sheet input[type=password]');
    await inputs.nth(0).fill(s.pin); await inputs.nth(1).fill('975310'); await inputs.nth(2).fill('975310');
    await page.click('.sheet-foot .btn-primary');
    await page.waitForFunction(() => /指紋登入已更新/.test(document.body.innerText));
    await page.evaluate(() => localStorage.removeItem('fin.session'));
    await page.reload();
    await page.waitForSelector('.tabbar a[data-tab=home]');
    // 存起來的密文被動過：顯示錯誤，還是可以輸入 PIN 登入
    await page.evaluate(() => { const r = JSON.parse(localStorage.getItem('fin.bio')); r.ct = r.ct.slice(0, -3) + (r.ct.endsWith('AAA') ? 'BBB' : 'AAA'); localStorage.setItem('fin.bio', JSON.stringify(r)); });
    await a.tab('settings');
    await page.click('text=鎖定並登出');
    await page.waitForSelector('[data-testid=bio-login]');
    await page.click('[data-testid=bio-login]');
    await page.waitForFunction(() => /解不開存起來的 PIN/.test(document.querySelector('.login .notice.bad')?.innerText || ''));
    await page.fill('input[aria-label="PIN"]', '975310');
    await page.click('button[type=submit]');
    await page.waitForSelector('.tabbar a[data-tab=home]');
    // 停用：登入頁沒有指紋按鈕
    await a.tab('settings');
    await page.click('[data-testid=bio-disable]');
    await page.click('.sheet-foot .btn-danger');
    await page.waitForFunction(() => !localStorage.getItem('fin.bio'));
    await page.waitForSelector('[data-testid=bio-enable]');
    await page.click('text=鎖定並登出');
    await page.waitForSelector('input[aria-label="PIN"]');
    assert.equal(await page.locator('[data-testid=bio-login]').count(), 0);
  });
});

test('交割款項：投資頁「交割」依交割日列出應收付、點開看明細、不足時可轉帳補足；首頁待辦卡片列出 7 天內的交割款', { skip }, async () => {
  await withApp({}, async (a) => {
    const { page, s } = a;
    const be = s.backend;
    const F = be.ctx.FinDates;
    const today = F.today(Date.now());
    const d2 = F.addDays(today, 2);
    const bank = be.call('upsertAccount', { account: { name: '交割銀行', type: '銀行', defaultSymbol: 'TWD' } }).data.account.id;
    const tw = be.call('upsertAccount', { account: { name: '交割證券', type: '證券', defaultSymbol: 'TWD' } }).data.account.id;
    assert.ok(be.call('upsertInstrument', { instrument: { symbol: '0050', name: '元大台灣50', type: 'ETF', quote: 'TWD', decimals: 0, priceSource: '手動', isNew: true } }).ok);
    assert.ok(be.call('upsertInstrument', { instrument: { symbol: '9902', name: '乙股', type: '台股', quote: 'TWD', decimals: 0, priceSource: '手動', isNew: true } }).ok);
    assert.ok(be.call('addTransaction', { tx: { type: '調整', date: F.addDays(today, -5), dstAccount: bank, dstSymbol: 'TWD', dstQty: 10000 } }).ok);
    assert.ok(be.call('addTransaction', { tx: { type: '調整', date: F.addDays(today, -5), dstAccount: tw, dstSymbol: '9902', dstQty: 1000 } }).ok);
    assert.ok(be.call('addTransaction', { tx: { type: '賣出', date: today, settleDate: d2, srcAccount: tw, srcSymbol: '9902', srcQty: 100, dstAccount: bank, dstSymbol: 'TWD', dstQty: 7680, amount: 7710, fee: 7, tax: 23 } }).ok);
    assert.ok(be.call('addTransaction', { tx: { type: '買入', date: today, settleDate: d2, srcAccount: bank, srcSymbol: 'TWD', srcQty: 21830, dstAccount: tw, dstSymbol: '0050', dstQty: 200, amount: 21800, fee: 30 } }).ok);

    await a.login(); await page.waitForSelector('[data-testid=networth]');
    // 首頁待辦卡片：一行交割款合計，點了到投資頁「交割」
    const soon = page.locator('[data-testid=settle-soon]');
    await soon.waitFor();
    assert.match(await soon.innerText(), /交割款（交割銀行）[\s\S]*2 筆買賣・餘額不足[\s\S]*-NT\$14,150/);
    await soon.click();
    await page.waitForSelector('[data-testid=st-list]');
    assert.equal(await page.locator('[data-testid=subtab-settle]').getAttribute('class'), 'on');
    const acct = page.locator('[data-testid=st-account][data-account="交割銀行"]');
    assert.equal(await acct.locator('[data-testid=st-pending]').innerText(), '-NT$14,150');
    assert.equal(await acct.locator('[data-testid=st-after]').innerText(), '-NT$4,150');
    assert.match(await acct.locator('[data-testid=st-short]').innerText(), /還差 NT\$4,150/);
    const grp = page.locator(`[data-testid=st-group][data-date="${d2}"]`);
    assert.equal(await grp.locator('[data-testid=st-net]').innerText(), '-NT$14,150');
    assert.equal(await page.locator('[data-testid=st-item]').first().isVisible(), false);
    await grp.click();
    const items = page.locator('[data-testid=st-item]');
    await items.first().waitFor();
    assert.equal(await items.count(), 2);
    assert.match(await items.nth(0).innerText(), /賣出 乙股[\s\S]*100 股 @ 77\.1[\s\S]*\+NT\$7,680/);
    assert.match(await items.nth(1).innerText(), /買進 元大台灣50[\s\S]*200 股 @ 109[\s\S]*-NT\$21,830/);
    // 轉帳補足：轉入帳戶與金額已帶好
    await acct.locator('[data-testid=st-topup]').click();
    await page.waitForSelector('.sheet');
    assert.match(await page.locator('.sheet').innerText(), /交割銀行/);
    assert.equal(await page.locator('.sheet input[aria-label="金額"]').first().inputValue(), '4150');
  });
});

test('股息專區：投資頁「股息」看年度合計、每月長條、依標的（殖利率、點開明細）、行事曆（待確認連到待辦）；切換年份', { skip }, async () => {
  await withApp({}, async (a) => {
    const { page, s } = a;
    const be = s.backend;
    const F = be.ctx.FinDates;
    const today = F.today(Date.now());
    const year = today.slice(0, 4);
    const bank = be.call('upsertAccount', { account: { name: '股息銀行', type: '銀行', defaultSymbol: 'TWD' } }).data.account.id;
    const tw = be.call('upsertAccount', { account: { name: '股息證券', type: '證券', defaultSymbol: 'TWD' } }).data.account.id;
    assert.ok(be.call('upsertInstrument', { instrument: { symbol: '0056', name: '元大高股息', type: 'ETF', quote: 'TWD', decimals: 0, priceSource: '手動', isNew: true } }).ok);
    assert.ok(be.call('addTransaction', { tx: { type: '調整', date: `${Number(year) - 1}-12-01`, dstAccount: bank, dstSymbol: 'TWD', dstQty: 500000 } }).ok);
    assert.ok(be.call('addTransaction', { tx: { type: '買入', date: `${Number(year) - 1}-12-02`, settleDate: `${Number(year) - 1}-12-04`, srcAccount: bank, srcSymbol: 'TWD', srcQty: 100000, dstAccount: tw, dstSymbol: '0056', dstQty: 3000, amount: 100000 } }).ok);
    assert.ok(be.call('addTransaction', { tx: { type: '股息', date: `${Number(year) - 1}-12-20`, dstAccount: bank, dstSymbol: 'TWD', dstQty: 800, amount: 810, fee: 10, relatedSymbol: '0056' } }).ok);
    const d1 = year + '-' + today.slice(5, 7) + '-01';
    assert.ok(be.call('addTransaction', { tx: { type: '股息', date: d1 <= today ? d1 : today, dstAccount: bank, dstSymbol: 'TWD', dstQty: 2490, amount: 2500, fee: 10, relatedSymbol: '0056' } }).ok);
    // 一筆待確認的自動股息
    assert.ok(be.call('addTransaction', { tx: { type: '股息', date: F.addDays(today, 20), dstAccount: bank, dstSymbol: 'TWD', dstQty: 1500, amount: 1510, fee: 10, relatedSymbol: '0056', note: '自動股息：測試' } }).ok);
    const pend = be.call('listTransactions', { filters: { type: '股息' } }).data.items.find((t) => /自動股息/.test(t.note));
    const trRow = be.ss.sheet('交易').dump();
    const hdr = trRow[0];
    const r = trRow.findIndex((x) => x[hdr.indexOf('交易ID')] === pend.id) + 1;
    be.ss.sheet('交易').poke(r, hdr.indexOf('狀態') + 1, '待確認');
    be.ss.sheet('交易').poke(r, hdr.indexOf('計畫日期') + 1, F.addDays(today, -10));

    await a.login(); await page.waitForSelector('[data-testid=networth]');
    await page.evaluate(() => { location.hash = '#/invest/dividends'; });
    await page.waitForSelector('[data-testid=dv-total]');
    assert.equal(await page.locator('[data-testid=subtab-dividends]').getAttribute('class'), 'on');
    assert.equal(await page.locator('[data-testid=dv-total]').innerText(), 'NT$2,490');
    assert.match(await page.locator('[data-testid=dv-count]').innerText(), /1 筆　稅前 NT\$2,500・匯費 NT\$10/);
    assert.ok(await page.locator('[data-testid=dv-chart] .dv-bar').count() >= 1);
    // 依標的：殖利率 2,490 ÷ 100,000 = 2.49%；點開看明細
    const sym = page.locator('[data-testid=dv-sym][data-symbol="0056"]');
    assert.match(await sym.innerText(), /0056 元大高股息[\s\S]*1 筆・成本殖利率 2\.49%[\s\S]*NT\$2,490/);
    await sym.click();
    await page.waitForFunction(() => document.querySelector('[data-testid=dv-sym][data-symbol="0056"]').getAttribute('aria-expanded') === 'true');
    // 行事曆：待確認那筆，點了到待辦
    const cal = page.locator('[data-testid=dv-cal][data-kind=待確認]');
    assert.equal(await cal.count(), 1);
    assert.equal(await cal.locator('[data-testid=dv-cal-amt]').innerText(), 'NT$1,500');
    await cal.locator('a').click();
    await page.waitForFunction(() => location.hash === '#/todo');
    // 切到去年
    await page.evaluate(() => { location.hash = '#/invest/dividends'; });
    await page.waitForSelector('[data-testid=dv-years]');
    await page.click(`[data-testid=dv-years] [data-year="${Number(year) - 1}"]`);
    await page.waitForFunction(() => (document.querySelector('[data-testid=dv-total]') || {}).textContent === 'NT$800');
  });
});

test('已實現分析：投資頁「已實現」看勝率、合計、平均持有天數、最賺最賠、依標的與每一筆賣出；切換期間', { skip }, async () => {
  await withApp({}, async (a) => {
    const { page, s } = a;
    const be = s.backend;
    const F = be.ctx.FinDates;
    const today = F.today(Date.now());
    const bank = be.call('upsertAccount', { account: { name: '已實現銀行', type: '銀行', defaultSymbol: 'TWD' } }).data.account.id;
    const tw = be.call('upsertAccount', { account: { name: '已實現證券', type: '證券', defaultSymbol: 'TWD' } }).data.account.id;
    for (const [symbol, name] of [['9902', '乙股'], ['00757', '統一FANG+']]) assert.ok(be.call('upsertInstrument', { instrument: { symbol, name, type: 'ETF', quote: 'TWD', decimals: 0, priceSource: '手動', isNew: true } }).ok);
    const d = (n) => F.addDays(today, n);
    assert.ok(be.call('addTransaction', { tx: { type: '調整', date: d(-400), dstAccount: bank, dstSymbol: 'TWD', dstQty: 500000 } }).ok);
    // 去年賣的一筆（賺）＋今年賣的一筆（賠）
    assert.ok(be.call('addTransaction', { tx: { type: '買入', date: d(-400), settleDate: d(-400), srcAccount: bank, srcSymbol: 'TWD', srcQty: 100000, dstAccount: tw, dstSymbol: '9902', dstQty: 1000, amount: 100000 } }).ok);
    assert.ok(be.call('addTransaction', { tx: { type: '賣出', date: d(-370), settleDate: d(-370), srcAccount: tw, srcSymbol: '9902', srcQty: 1000, dstAccount: bank, dstSymbol: 'TWD', dstQty: 119000, amount: 120000, fee: 600, tax: 400 } }).ok);
    assert.ok(be.call('addTransaction', { tx: { type: '買入', date: d(-30), settleDate: d(-30), srcAccount: bank, srcSymbol: 'TWD', srcQty: 50000, dstAccount: tw, dstSymbol: '00757', dstQty: 500, amount: 50000 } }).ok);
    assert.ok(be.call('addTransaction', { tx: { type: '賣出', date: d(-5), settleDate: d(-3), srcAccount: tw, srcSymbol: '00757', srcQty: 500, dstAccount: bank, dstSymbol: 'TWD', dstQty: 45000, amount: 45000 } }).ok);

    await a.login(); await page.waitForSelector('[data-testid=networth]');
    await page.evaluate(() => { localStorage.removeItem('fin.rz.mode'); location.hash = '#/invest/realized'; });
    await page.waitForSelector('[data-testid=rz-total]');
    assert.equal(await page.locator('[data-testid=subtab-realized]').getAttribute('class'), 'on');
    // 全部：+19,000 − 5,000
    assert.equal(await page.locator('[data-testid=rz-total]').innerText(), '+NT$14,000');
    assert.equal(await page.locator('[data-testid=rz-pct]').innerText(), '報酬率 +9.33%');
    assert.equal(await page.locator('[data-testid=rz-winrate]').innerText(), '50%');
    assert.equal(await page.locator('[data-testid=rz-wl]').innerText(), '1 勝 1 敗');
    assert.equal(await page.locator('[data-testid=rz-days]').innerText(), `${Math.round((30 + 25) / 2)} 天`);
    assert.match(await page.locator('[data-testid=rz-best]').innerText(), /\+NT\$19,000[\s\S]*\+19\.00%/);
    assert.match(await page.locator('[data-testid=rz-worst]').innerText(), /-NT\$5,000[\s\S]*-10\.00%/);
    assert.equal(await page.locator('[data-testid=rz-sym-total][data-symbol="9902"]').innerText(), '+NT$19,000');
    assert.equal(await page.locator('[data-testid=rz-trade]').count(), 2);
    assert.match(await page.locator('[data-testid=rz-trade]').first().innerText(), /00757 統一FANG\+[\s\S]*500 股 @ 90[\s\S]*持有 25 天[\s\S]*-NT\$5,000/);
    // 近 12 個月：只剩今年那筆
    await page.click('[data-testid=rz-modes] [data-mode="12m"]');
    await page.waitForFunction(() => (document.querySelector('[data-testid=rz-total]') || {}).textContent === '-NT$5,000');
    assert.equal(await page.locator('[data-testid=rz-trade]').count(), 1);
  });
});

/** 模擬手機上的推播環境：假的 service worker 登錄、PushManager、Notification（測試用 context 擋掉了真的 service worker） */
const PUSH_INIT = () => {
  // 登記狀態放 localStorage，重新載入頁面後還在（跟真的瀏覽器一樣）
  const sub = { endpoint: 'https://fcm.googleapis.com/fcm/send/e2e-sub-1', toJSON() { return { endpoint: this.endpoint, keys: { p256dh: 'BKxE2E', auth: 'auE2E' } }; }, unsubscribe: async () => { reg.__sub = null; localStorage.removeItem('__e2e_sub'); window.__pushUnsub = true; return true; } };
  const reg = { __sub: null, scope: location.origin + '/', update: async () => {}, pushManager: { getSubscription: async () => reg.__sub, subscribe: async (o) => { window.__pushOpts = { userVisibleOnly: o.userVisibleOnly, keyLen: o.applicationServerKey.length, firstByte: o.applicationServerKey[0] }; reg.__sub = sub; localStorage.setItem('__e2e_sub', '1'); return sub; } } };
  try { if (localStorage.getItem('__e2e_sub')) reg.__sub = sub; } catch (e) { /* 忽略 */ }
  Object.defineProperty(navigator, 'serviceWorker', { value: { getRegistration: async () => reg, ready: Promise.resolve(reg), register: async () => reg, addEventListener() {}, controller: null }, configurable: true });
  window.PushManager = function PushManager() {};
  window.__notifPerm = 'granted';
  window.Notification = { get permission() { return window.__notifPerm; }, requestPermission: async () => window.__notifPerm };
};

test('推播通知：設定頁開啟（要求權限、向瀏覽器登記、交給後端）、改時間、測試推播、關閉；權限被拒時不能開', { skip }, async () => {
  await withApp({ initScript: PUSH_INIT }, async (a) => {
    const { page, s } = a;
    const be = s.backend;
    await a.login(); await page.waitForSelector('[data-testid=networth]');
    await a.tab('settings');
    await page.waitForFunction(() => /未開啟/.test(document.querySelector('[data-testid=push-status]')?.innerText || ''));
    await page.selectOption('[data-testid=push-hour]', '20');
    await page.click('[data-testid=push-enable]');
    await page.waitForFunction(() => /已開啟/.test(document.querySelector('[data-testid=push-status]')?.innerText || ''));
    assert.match(await a.toast().innerText(), /每天 20 點左右/);
    // 向瀏覽器登記時用了後端的 VAPID 公鑰（65 位元組、0x04 開頭）
    const opts = await page.evaluate(() => window.__pushOpts);
    assert.deepEqual(opts, { userVisibleOnly: true, keyLen: 65, firstByte: 4 });
    // 後端存了訂閱（含裝置名稱、時間），裝了每小時排程
    const subs = be.call('pushInfo').data.subscriptions;
    assert.equal(subs.length, 1); assert.equal(subs[0].hour, 20); assert.equal(subs[0].label, '測試手機');
    assert.ok(be.state.triggers.some((t) => t.getHandlerFunction() === 'pushJob'));
    // 裝置摘要碼與後端網址放進 Cache Storage 給 service worker 用
    const meta = await page.evaluate(async () => { const c = await caches.open('fin-push'); const t = await c.match('./push-token'); const u = await c.match('./push-api'); return { token: t ? (await t.text()).length : 0, api: u ? await u.text() : '' }; });
    assert.equal(meta.token, 48); assert.ok(meta.api.startsWith('http'));
    assert.equal(await page.locator('[data-testid=push-hour]').inputValue(), '20', '重新整理畫面後仍顯示 20 點');
    // 「清除快取並重新載入」不會清掉推播的摘要碼；就算被清掉（模擬），下次打開設定頁會自動向後端換一個放回去
    const hashBefore = JSON.parse(be.state.props.PUSH_SUBS)[0].tokenHash;
    await Promise.all([page.waitForNavigation({ waitUntil: 'load' }), page.click('text=清除快取並重新載入')]);
    await page.waitForSelector('[data-testid=app-versions]'); // 重新載入後仍在設定頁
    assert.equal(await page.evaluate(() => caches.has('fin-push')), true, '清快取保留推播資料');
    assert.equal(JSON.parse(be.state.props.PUSH_SUBS)[0].tokenHash, hashBefore, '沒被清掉就不用換碼');
    await page.waitForFunction(() => /已開啟/.test(document.querySelector('[data-testid=push-status]')?.innerText || ''));
    await page.evaluate(() => caches.delete('fin-push'));
    await a.tab('home'); await a.tab('settings');
    await page.waitForFunction(async () => { const c = await caches.open('fin-push'); return !!(await c.match('./push-token')); });
    assert.notEqual(JSON.parse(be.state.props.PUSH_SUBS)[0].tokenHash, hashBefore, '換了新的摘要碼');
    // 改時間
    await page.selectOption('[data-testid=push-hour]', '7');
    await page.waitForFunction(() => /每天 7 點/.test(document.querySelector('.toast')?.innerText || ''));
    assert.equal(be.call('pushInfo').data.subscriptions[0].hour, 7);
    // 測試推播：後端真的對推播網址送出（模擬推播服務回 201）
    const sent = [];
    be.state.urlFetch.handler = (url, o) => { sent.push({ url, o }); return { code: 201, body: '' }; };
    await page.click('[data-testid=push-test]');
    await page.waitForFunction(() => /已送出測試通知/.test(document.querySelector('.toast')?.innerText || ''));
    assert.equal(sent.length, 1); assert.equal(sent[0].url, 'https://fcm.googleapis.com/fcm/send/e2e-sub-1');
    assert.match(sent[0].o.headers.Authorization, /^vapid t=/);
    // 關閉：瀏覽器取消登記、後端移除、快取清掉
    await page.click('[data-testid=push-disable]');
    await page.waitForFunction(() => /未開啟/.test(document.querySelector('[data-testid=push-status]')?.innerText || ''));
    assert.equal(be.call('pushInfo').data.subscriptions.length, 0);
    assert.equal(await page.evaluate(() => window.__pushUnsub), true);
    assert.equal(await page.evaluate(() => caches.has('fin-push')), false);
    // 權限被拒：按鈕停用、說明怎麼解
    await page.evaluate(() => { window.__notifPerm = 'denied'; });
    await a.tab('home'); await a.tab('settings');
    await page.waitForFunction(() => /被封鎖/.test(document.querySelector('[data-testid=push-status]')?.innerText || ''));
    assert.equal(await page.locator('[data-testid=push-enable]').isDisabled(), true);
  });
});

test('交易頁篩選：分類選單跟著類型走（收入只列收入分類、支出只列支出分類、全部分兩組、轉帳不能選），切換類型時不合的分類自動清掉', { skip }, async () => {
  await withApp({}, async (a) => {
    const { page } = a;
    await a.login();
    await page.waitForSelector('[data-testid=networth]');
    await page.evaluate(() => { location.hash = '#/tx'; });
    await page.waitForSelector('[data-testid=tx-cat-filter]');
    const cat = page.locator('[data-testid=tx-cat-filter]');
    const info = () => page.evaluate(async () => {
      const { state } = await import('/js/store.js');
      const sel = document.querySelector('[data-testid=tx-cat-filter]');
      const byId = Object.fromEntries(state.data.categories.map((c) => [c.id, c]));
      const kinds = [...new Set([...sel.options].filter((o) => o.value).map((o) => byId[o.value].type))].sort();
      return { kinds, groups: [...sel.querySelectorAll('optgroup')].map((g) => g.label), disabled: sel.disabled, first: sel.options[0].textContent, value: sel.value };
    });
    let i = await info();
    assert.deepEqual([i.kinds, i.groups, i.disabled, i.first], [['支出', '收入'], ['支出', '收入'], false, '全部分類']);
    await page.selectOption('select[aria-label=類型]', '收入');
    i = await info();
    assert.deepEqual([i.kinds, i.groups, i.first], [['收入'], [], '全部收入分類']);
    await page.selectOption('select[aria-label=類型]', '支出');
    i = await info();
    assert.deepEqual([i.kinds, i.first], [['支出'], '全部支出分類']);
    // 選一個支出分類後切到收入：自動回到全部
    const firstExpense = await cat.locator('option').nth(1).getAttribute('value');
    await cat.selectOption(firstExpense);
    assert.equal((await info()).value, firstExpense);
    await page.selectOption('select[aria-label=類型]', '收入');
    assert.equal((await info()).value, '');
    // 轉帳沒有分類：不能選
    await page.selectOption('select[aria-label=類型]', '轉帳');
    i = await info();
    assert.deepEqual([i.disabled, i.kinds], [true, []]);
    await page.selectOption('select[aria-label=類型]', '');
    assert.equal((await info()).disabled, false);
  });
});

test('交易頁篩選合計：有篩選才顯示；大分類連子分類、退款扣支出、外幣分開、轉帳另列；換月份與搜尋跟著變', { skip }, async () => {
  await withApp({ demo: false }, async (a) => {
    const { page } = a, be = a.s.backend;
    const today = be.ctx.FinDates.today(Date.now());
    const ok = (r) => { assert.ok(r.ok, JSON.stringify(r)); return r.data; };
    const acct = (name, sym) => ok(be.call('upsertAccount', { account: { name, type: '銀行', defaultSymbol: sym } })).account.id;
    const bank = acct('甲銀', 'TWD'), bank2 = acct('乙銀', 'TWD'), usd = acct('美元戶', 'USD');
    const cats = be.call('bootstrap').data.categories;
    const cat = (n) => cats.find((c) => c.name === n && c.type === '支出').id;
    const add = (tx) => ok(be.call('addTransaction', { tx: { date: today, ...tx } }));
    add({ type: '支出', srcAccount: bank, srcSymbol: 'TWD', srcQty: 1300, categoryId: cat('早餐'), merchant: '早餐店' });
    add({ type: '退款', dstAccount: bank, dstSymbol: 'TWD', dstQty: 100, categoryId: cat('午餐') });
    add({ type: '支出', srcAccount: usd, srcSymbol: 'USD', srcQty: 12.5, categoryId: cat('晚餐') });
    add({ type: '支出', srcAccount: bank, srcSymbol: 'TWD', srcQty: 40, categoryId: cat('大眾運輸') });
    add({ type: '轉帳', srcAccount: bank, srcSymbol: 'TWD', srcQty: 5000, dstAccount: bank2, dstSymbol: 'TWD', dstQty: 5000 });
    await a.login(); await page.waitForSelector('[data-testid=networth]');
    await page.evaluate(() => { location.hash = '#/tx'; });
    await page.waitForSelector('.day-head');
    const box = page.locator('[data-testid=filter-totals]');
    assert.equal(await box.count(), 0, '沒篩選時不顯示');
    const count = (n) => page.waitForFunction((x) => (document.querySelector('[data-testid=ft-count]') || {}).textContent === `共 ${x} 筆`, n);
    const val = (sym, id) => page.locator(`[data-testid=ft-cur][data-symbol=${sym}] [data-testid=${id}]`).innerText();

    await page.selectOption('[data-testid=tx-cat-filter]', cat('飲食')); await count(3);
    assert.deepEqual([await val('TWD', 'ft-income'), await val('TWD', 'ft-expense'), await val('TWD', 'ft-net')], ['NT$0', 'NT$1,200', '-NT$1,200']);
    assert.match(await val('TWD', 'ft-offset'), /退款／回饋 NT\$100/);
    assert.equal(await val('USD', 'ft-expense'), 'US$12.50');
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), '手機寬度不會橫向捲動');

    await page.selectOption('[data-testid=tx-cat-filter]', '');
    await page.selectOption('select[aria-label=帳戶]', bank); await count(4);
    assert.match(await val('TWD', 'ft-transfer'), /轉帳 NT\$5,000（不算收支）/);
    assert.equal(await val('TWD', 'ft-expense'), 'NT$1,240');

    await page.click('[aria-label=上個月]');
    await page.waitForSelector('.empty');
    assert.equal(await box.count(), 0, '上個月沒有符合的交易');
    await page.fill('input[aria-label=搜尋]', '早餐店'); await count(1);
    assert.equal(await val('TWD', 'ft-expense'), 'NT$1,300', '搜尋是全部期間');
  });
});

test('回饋從支出扣：首頁月份卡片（存檔當下的估算也一樣）、交易頁月份統計、支出圖表、年度總覽', { skip }, async () => {
  await withApp({ demo: false }, async (a) => {
    const { page } = a, be = a.s.backend;
    const today = be.ctx.FinDates.today(Date.now());
    const ok = (r) => { assert.ok(r.ok, JSON.stringify(r)); return r.data; };
    const card = ok(be.call('upsertAccount', { account: { name: '甲卡', type: '信用卡', defaultSymbol: 'TWD' } })).account.id;
    const cats = be.call('bootstrap').data.categories;
    const food = cats.find((c) => c.name === '早餐').id, other = cats.find((c) => c.name === '其他收入').id;
    ok(be.call('addTransaction', { tx: { type: '支出', date: today, srcAccount: card, srcSymbol: 'TWD', srcQty: 1000, categoryId: food } }));
    const rebate = { type: '收入', date: today, dstAccount: card, dstSymbol: 'TWD', dstQty: 50, categoryId: other, note: '刷卡回饋' };
    await a.login(); await page.waitForSelector('[data-testid=networth]');
    // 還沒送後端、只在本機先估算的那一版
    const local = await page.evaluate(async (t) => {
      const { applyTxLocal } = await import('/js/data.js'); const { state } = await import('/js/store.js');
      const undo = applyTxLocal({ id: 'tmp', status: '有效', ...t }); const m = { ...state.data.month }; undo();
      return [m.income, m.expense, m.net, state.data.month.expense];
    }, rebate);
    assert.deepEqual(local, [0, 950, -950, 1000]);
    ok(be.call('addTransaction', { tx: rebate }));
    await page.reload(); await page.waitForSelector('[data-testid=networth]');
    const stats = (t) => page.waitForFunction((x) => [...document.querySelectorAll('.stats')].some((e) => e.innerText.replace(/\s+/g, ' ').includes(x)), t);
    await stats('收入 NT$0 支出 NT$950 結餘 -NT$950');
    await page.evaluate(() => { location.hash = '#/tx'; });
    await page.waitForSelector('[data-testid=tx-cat-filter]');
    await stats('收入 NT$0 支出 NT$950 結餘 -NT$950');
    await page.evaluate(() => { location.hash = '#/tx?view=chart'; });
    await page.waitForSelector('[data-testid=sp-cat][data-cat="回饋"]');
    assert.equal(digits(await page.locator('[data-testid=sp-total]').innerText()), 950);
    assert.match(await page.locator('[data-testid=sp-cat][data-cat="回饋"]').innerText(), /-NT\$50/);
    await page.click('[data-testid=sp-cat][data-cat="回饋"]');
    await page.waitForSelector('[data-testid=sp-item][data-kind="回饋"]');
    assert.equal(await page.locator('[data-testid=sp-to-list]').count(), 0, '回饋不是真的分類，沒有「看明細」連結');
    await page.click('[data-testid=sp-year]');
    await page.waitForSelector('[data-testid=yr-cat][data-cat="回饋"]');
    assert.equal(digits(await page.locator('[data-testid=yr-expense] .yr-num').innerText()), 950);
    assert.equal(digits(await page.locator('[data-testid=yr-income] .yr-num').innerText()), 0);
  });
});

test('持股信託：投資頁「持股信託」顯示股數／累計提存／剩餘現金並可對帳；每月買入的確認畫面自動算成交金額，備註寫進交易', { skip }, async () => {
  await withApp({}, async (a) => {
    const { page, s } = a;
    const be = s.backend;
    const today = be.ctx.FinDates.today(Date.now());
    const d = (n) => be.ctx.FinDates.addDays(today, n);
    const salary = be.call('upsertAccount', { account: { name: '薪轉戶', type: '銀行', defaultSymbol: 'TWD' } }).data.account.id;
    const trust = be.call('upsertAccount', { account: { name: '假金控持股信託', type: '證券', defaultSymbol: 'TWD' } }).data.account.id;
    assert.ok(be.call('upsertBrokerSettings', { broker: { accountId: trust, market: '台股', feeCurrency: 'TWD', calendar: '台灣' } }).ok);
    assert.ok(be.call('upsertInstrument', { instrument: { symbol: '8888', name: '假金控', type: '台股', quote: 'TWD', decimals: 0, priceSource: '手動', isNew: true } }).ok);
    // 開帳：累計提存 98,800（公提 50,000＋自提 48,800）、1,000 股、剩餘現金 300
    assert.ok(be.call('addTransaction', { tx: { type: '調整', date: d(-60), dstAccount: trust, dstSymbol: 'TWD', dstQty: 98800, note: '開帳：持股信託累計提存（公提 50,000＋自提 48,800，截至網銀）' } }).ok);
    assert.ok(be.call('addTransaction', { tx: { type: '買入', date: d(-60), settleDate: d(-60), srcAccount: trust, srcSymbol: 'TWD', srcQty: 98500, dstAccount: trust, dstSymbol: '8888', dstQty: 1000, amount: 98500, fee: 0, note: '開帳：持股信託累計 1,000 股' } }).ok);
    // 這個月：公提 2,000＋自提 2,000 已入帳，等網銀的分配結果
    assert.ok(be.call('addTransaction', { tx: { type: '收入', date: today, dstAccount: trust, dstSymbol: 'TWD', dstQty: 2000, categoryId: be.call('bootstrap').data.categories.find((c) => c.type === '收入').id } }).ok);
    assert.ok(be.call('addTransaction', { tx: { type: '轉帳', date: today, srcAccount: salary, srcSymbol: 'TWD', srcQty: 2000, dstAccount: trust, dstSymbol: 'TWD', dstQty: 2000 } }).ok);
    const tpl = be.call('upsertRecurring', { recurring: { name: '持股信託-買入假金控', freq: '每月', days: String(Number(today.slice(8))), holiday: '不調整', startDate: today, type: '買入',
      srcAccount: trust, srcSymbol: 'TWD', dstAccount: trust, dstSymbol: '8888', mode: '提醒確認', remindDays: 0 } });
    assert.ok(tpl.ok, JSON.stringify(tpl));
    assert.ok(tpl.data.generated.length >= 1, '今天到期：存檔當下就產生待確認');
    await a.login(); await page.waitForSelector('[data-testid=networth]');

    // 每月確認：可用現金 4,300（剩餘 300＋4,000）
    await a.tab('todo');
    await page.click('[data-testid=pending-item]:has-text("持股信託") [data-testid=confirm-pending]');
    await page.waitForSelector('.sheet [data-testid=trust-in-qty]');
    assert.match(await page.locator('.sheet [data-testid=trust-calc]').innerText(), /可用現金 NT\$4,300/);
    await page.fill('.sheet [data-testid=trust-in-qty]', '21');
    await page.fill('.sheet [data-testid=trust-in-fee]', '40');
    await page.fill('.sheet [data-testid=trust-in-leftover]', '112');
    await page.fill('.sheet [data-testid=trust-in-div]', '100');
    await page.fill('.sheet [data-testid=trust-in-int]', '5');
    assert.match(await page.locator('.sheet [data-testid=trust-calc]').innerText(), /可用現金 NT\$4,405/); // 4,300＋股利 100＋利息 5
    await page.fill('.sheet [data-testid=trust-in-bankqty]', '1020');
    assert.match(await page.locator('.sheet [data-testid=trust-amount]').innerText(), /成交金額 NT\$4,253　實付 NT\$4,293/);
    assert.match(await page.locator('.sheet [data-testid=trust-after]').innerText(), /1021 股/);
    assert.match(await page.locator('.sheet [data-testid=trust-bankcmp]').innerText(), /差 \+1 股/); // 故意填錯一股，看得到差異
    await page.fill('.sheet [data-testid=trust-in-bankqty]', '1021');
    assert.match(await page.locator('.sheet [data-testid=trust-bankcmp]').innerText(), /一致/);
    // 手續費、剩餘現金填負數或不是數字：擋下來，股利、利息也不會先記進去
    const before = be.call('listTransactions', { filters: { accountId: trust } }).data.total;
    for (const [id, label, good] of [['fee', '手續費', '40'], ['leftover', '剩餘現金', '112']]) {
      for (const [v, msg] of [['-1', '不能是負數'], ['abc', '不是有效的數字']]) {
        await page.fill(`.sheet [data-testid=trust-in-${id}]`, v); await page.click('.sheet [data-testid=confirm-save]');
        await page.locator('.sheet label.field.err .msg').getByText(label + msg).waitFor();
      }
      await page.fill(`.sheet [data-testid=trust-in-${id}]`, good);
    }
    await page.waitForTimeout(300); assert.equal(be.call('listTransactions', { filters: { accountId: trust } }).data.total, before, '擋下來的什麼都沒記');
    await page.click('.sheet [data-testid=confirm-save]');
    await page.waitForSelector('.sheet', { state: 'detached' });
    let buy = null;
    for (let i = 0; i < 30 && !buy; i++) { await page.waitForTimeout(100); buy = be.call('listTransactions', { filters: { accountId: trust }, limit: 50 }).data.items.find((x) => x.type === '買入' && x.status === '有效' && x.dstQty === 21); }
    assert.ok(buy, '確認後有一筆買入 21 股');
    assert.deepEqual([buy.amount, buy.fee, buy.srcQty, buy.dstQty, buy.settleDate], [4253, 40, 4293, 21, today]);
    assert.match(buy.note, /分配 21 股；剩餘現金 112，累計 1021 股/);
    const all = be.call('listTransactions', { filters: { accountId: trust }, limit: 50 }).data.items;
    assert.ok(all.some((x) => x.type === '股息' && x.dstQty === 100 && x.relatedSymbol === '8888' && x.status === '有效'), '股利 100 入帳');
    assert.ok(all.some((x) => x.type === '收入' && x.dstQty === 5 && /存款利息/.test(x.note)), '利息 5 入帳');

    // 投資頁「持股信託」
    await page.goto(s.url + '#/invest/trust'); await page.reload();
    await page.waitForSelector('[data-testid=trust-qty]');
    assert.match(await page.locator('[data-testid=trust-qty]').innerText(), /1,021/);
    assert.equal(await page.locator('[data-testid=trust-cash]').innerText(), 'NT$112');
    assert.equal(await page.locator('[data-testid=trust-pub]').innerText(), 'NT$52,000'); // 50,000＋2,000
    assert.equal(await page.locator('[data-testid=trust-self]').innerText(), 'NT$50,760'); // 48,800＋2,000－40
    assert.equal(await page.locator('[data-testid=trust-total]').innerText(), 'NT$102,760'); // 股利、利息不算提存
    assert.equal(await page.locator('[data-testid=trust-ydiv]').innerText(), '+NT$100');
    assert.equal(await page.locator('[data-testid=trust-yint]').innerText(), '+NT$5');
    assert.match(await page.locator('[data-testid=trust-months]').innerText(), /買入 21/);
    // 網銀對帳：填對的一致、填錯的顯示差異
    await page.fill('[data-testid=trust-bank-pub]', '52000');
    await page.fill('[data-testid=trust-bank-qty]', '1018');
    assert.match(await page.locator('[data-testid=trust-recon-pub]').innerText(), /一致/);
    assert.match(await page.locator('[data-testid=trust-recon-qty]').innerText(), /差 \+3/);
    assert.match(await page.locator('[data-testid=trust-recon-status]').innerText(), /對不上/);
  });
});

test('定期「確認後轉到」：在範本選帳戶；待辦確認利息時顯示會轉到哪裡、轉帳日期可改，確認後多一筆同金額的轉帳；作廢利息時轉帳一起作廢', { skip }, async () => {
  await withApp({}, async (a) => {
    const { page, s } = a;
    const be = s.backend;
    const today = be.ctx.FinDates.today(Date.now());
    const main = be.call('upsertAccount', { account: { name: '甲銀-活存', type: '銀行', defaultSymbol: 'TWD' } }).data.account.id;
    const save = be.call('upsertAccount', { account: { name: '甲銀-利息存戶', type: '銀行', defaultSymbol: 'TWD' } }).data.account.id;
    const cat = be.call('bootstrap').data.categories.find((c) => c.name === '利息收入' && c.type === '收入').id;
    const r = be.call('upsertRecurring', { recurring: { name: '甲銀-利息', freq: '每月', days: [Number(today.slice(8, 10))], holiday: '不調整', startDate: today, type: '收入', dstAccount: main, dstSymbol: 'TWD', categoryId: cat, mode: '提醒確認' } });
    assert.ok(r.ok, JSON.stringify(r));
    const rid = r.data.recurring.id;
    await a.login(); await page.waitForSelector('[data-testid=networth]');
    // 在範本上設定「確認後轉到」
    await a.tab('recurring');
    await page.click('[data-testid=recurring-item]:has-text("甲銀-利息") [data-testid=recurring-edit]');
    await page.waitForSelector('.sheet [data-testid=recurring-transfer-to]');
    assert.equal(await page.inputValue('.sheet [data-testid=recurring-transfer-to]'), '', '現有規則預設不轉');
    await page.selectOption('.sheet [data-testid=recurring-transfer-to]', save);
    await page.click('.sheet [data-testid=recurring-save]');
    await page.waitForSelector('.sheet', { state: 'detached' });
    await page.waitForSelector('[data-testid=recurring-item]:has-text("確認後轉到 甲銀-利息存戶")');
    assert.equal(be.call('bootstrap').data.recurring.find((t) => t.id === rid).confirmTransferTo, save);
    // 改成自動入帳就沒有這個欄位（沒有確認這一步）
    await page.click('[data-testid=recurring-item]:has-text("甲銀-利息") [data-testid=recurring-edit]');
    await page.waitForSelector('.sheet [data-testid=recurring-transfer-to]');
    await page.selectOption('.sheet .field:has-text("執行方式") select', '自動入帳');
    assert.equal(await page.locator('.sheet [data-testid=recurring-transfer-to]').count(), 0);
    await page.click('.sheet button:has-text("取消")');
    await page.waitForSelector('.sheet', { state: 'detached' });

    // 這條規則今天到期，建立當下就產生待確認了（排程不會再產生一次）→ 到待辦確認
    assert.equal(r.data.generated.length, 1);
    assert.equal(be.ctx.FinRecurringJob.runDaily(be.state.clock.now).created, 0);
    await page.reload(); await page.waitForSelector('.tabbar a[data-tab=home]');
    await a.tab('home'); await a.tab('todo');
    await page.waitForSelector('[data-testid=todo-now] [data-testid=pending-item]:has-text("甲銀-利息")');
    await page.click('[data-testid=pending-item]:has-text("甲銀-利息") [data-testid=confirm-pending]');
    await page.waitForSelector('.sheet [data-testid=confirm-transfer-toggle]');
    assert.equal(await page.isChecked('.sheet [data-testid=confirm-transfer-toggle]'), true, '定期有設：預設勾著');
    assert.equal(await page.inputValue('.sheet [data-testid=confirm-transfer-to]'), save, '預設轉到定期設定的帳戶');
    assert.match(await page.locator('.sheet [data-testid=confirm-transfer-note]').innerText(), /同金額的轉帳：甲銀-活存 → 甲銀-利息存戶/);
    assert.equal(await page.inputValue('.sheet [data-testid=confirm-transfer-date]'), today, '轉帳日期預設同一天');
    // 取消勾選：帳戶和日期收起來；再勾回來
    await page.uncheck('.sheet [data-testid=confirm-transfer-toggle]');
    assert.equal(await page.locator('.sheet [data-testid=confirm-transfer-box]').isVisible(), false);
    await page.check('.sheet [data-testid=confirm-transfer-toggle]');
    assert.equal(await page.locator('.sheet [data-testid=confirm-transfer-box]').isVisible(), true);
    // 入帳帳戶改成跟轉入帳戶同一個：轉入帳戶清掉要重選，沒選就按確認會擋下來
    await page.selectOption('.sheet [data-testid=confirm-account]', save);
    assert.equal(await page.inputValue('.sheet [data-testid=confirm-transfer-to]'), '');
    await page.click('.sheet [data-testid=confirm-save]');
    await page.waitForFunction(() => /請選擇要轉到哪個帳戶/.test(document.querySelector('.sheet')?.innerText || ''));
    await page.selectOption('.sheet [data-testid=confirm-account]', main);
    await page.selectOption('.sheet [data-testid=confirm-transfer-to]', save);
    await page.fill('.sheet .field:has-text("金額（TWD）") input', '123');
    await page.click('.sheet [data-testid=confirm-save]');
    await page.waitForSelector('.sheet', { state: 'detached' });
    const all = () => be.call('listTransactions', { filters: { includeVoid: true }, limit: 50 }).data.items;
    let inc = null, xfer = null;
    for (let i = 0; i < 50 && !xfer; i++) {
      await page.waitForTimeout(100);
      inc = all().find((x) => x.recurringId === rid && x.status === '有效');
      xfer = inc ? all().find((x) => x.type === '轉帳' && x.relatedTxId === inc.id) : null;
    }
    assert.ok(inc && xfer, '確認後有利息和連帶的轉帳');
    assert.deepEqual([inc.dstAccount, inc.dstQty, inc.recurringId], [main, 123, rid]);
    assert.deepEqual([xfer.srcAccount, xfer.dstAccount, xfer.srcQty, xfer.dstQty, xfer.date, xfer.relatedTxId], [main, save, 123, 123, today, inc.id]);
    const bal = (id) => (be.call('bootstrap').data.balances.find((x) => x.accountId === id) || { qty: 0 }).qty;
    assert.equal(bal(main), 0); assert.equal(bal(save), 123);

    // 交易頁作廢那筆利息：轉帳一起作廢
    await a.tab('tx');
    await page.waitForSelector('.list .item');
    await page.click('.list .item:has-text("利息收入")');
    await page.click('.sheet button:has-text("作廢")');
    await page.click('.sheet button:has-text("作廢") >> nth=-1');
    await page.waitForFunction(() => /連帶的轉帳也一起作廢/.test(document.body.innerText));
    assert.deepEqual(all().filter((x) => x.id === inc.id || x.id === xfer.id).map((x) => x.status), ['作廢', '作廢']);
    assert.equal(bal(save), 0, '沒有留下孤兒轉帳');

    // 定期沒設的收入：預設不勾；有設的這次取消勾選就只記收入
    const r2 = be.call('upsertRecurring', { recurring: { name: '乙銀-利息', freq: '每月', days: [Number(today.slice(8, 10))], holiday: '不調整', startDate: today, type: '收入', dstAccount: main, dstSymbol: 'TWD', categoryId: cat, mode: '提醒確認' } });
    assert.ok(r2.ok, JSON.stringify(r2));
    assert.equal(r2.data.generated.length, 1, '今天到期：存檔當下就產生待確認');
    await page.reload(); await page.waitForSelector('.tabbar a[data-tab=home]');
    await a.tab('home'); await a.tab('todo');
    await page.click('[data-testid=pending-item]:has-text("乙銀-利息") [data-testid=confirm-pending]');
    await page.waitForSelector('.sheet [data-testid=confirm-transfer-toggle]');
    assert.equal(await page.isChecked('.sheet [data-testid=confirm-transfer-toggle]'), false, '定期沒設：預設不勾');
    assert.equal(await page.locator('.sheet [data-testid=confirm-transfer-box]').isVisible(), false);
    await page.check('.sheet [data-testid=confirm-transfer-toggle]'); // 這次臨時要轉
    await page.selectOption('.sheet [data-testid=confirm-transfer-to]', save);
    await page.fill('.sheet .field:has-text("金額（TWD）") input', '45');
    await page.click('.sheet [data-testid=confirm-save]');
    await page.waitForSelector('.sheet', { state: 'detached' });
    let inc2 = null, xfer2 = null;
    for (let i = 0; i < 50 && !xfer2; i++) {
      await page.waitForTimeout(100);
      inc2 = all().find((x) => x.recurringId === r2.data.recurring.id && x.status === '有效');
      xfer2 = inc2 ? all().find((x) => x.type === '轉帳' && x.relatedTxId === inc2.id) : null;
    }
    assert.ok(xfer2, '臨時勾的也記了轉帳');
    assert.deepEqual([xfer2.srcAccount, xfer2.dstAccount, xfer2.srcQty], [main, save, 45]);
    assert.equal(be.call('bootstrap').data.recurring.find((t) => t.id === r2.data.recurring.id).confirmTransferTo, '', '不會改到定期的設定');
  });
});

test('在別的月份畫面改上個月的交易：明細的月份統計、圖表存檔後就是新的數字，不用重新整理；換月份時不會掛著別的月份的數字', { skip }, async () => {
  await withApp({ demo: false }, async (a) => {
    const { page } = a, be = a.s.backend;
    const ok = (r) => { assert.ok(r.ok, JSON.stringify(r)); return r.data; };
    const today = be.ctx.FinDates.today(Date.now()), prev = be.ctx.FinDates.addMonths(today.slice(0, 7), -1);
    const bank = ok(be.call('upsertAccount', { account: { name: '甲銀', type: '銀行', defaultSymbol: 'TWD' } })).account.id;
    const categoryId = be.call('bootstrap').data.categories.find((c) => c.name === '早餐').id;
    const add = (date, srcQty, merchant) => ok(be.call('addTransaction', { tx: { type: '支出', date, srcAccount: bank, srcSymbol: 'TWD', srcQty, categoryId, merchant } }));
    add(prev + '-10', 100, '上月店'); add(today, 7, '本月店');
    await a.login(); await page.waitForSelector('[data-testid=networth]');
    // 讀取故意比存檔慢很多：存檔前送出的查詢會在存檔後才回來
    const slow = { getMonthlyExpenses: 1500, monthSummary: 500, listTransactions: 500 };
    await page.route('**/*', async (r) => {
      const q = r.request();
      if (q.method() !== 'POST') return r.continue();
      const action = JSON.parse(q.postData()).action, res = await r.fetch();
      await new Promise((x) => setTimeout(x, slow[action] || 50));
      return r.fulfill({ response: res }).catch(() => {});
    });
    const stats = () => page.locator('.stats').first().innerText().then((t) => t.replace(/\s+/g, ' '));
    const seen = (t) => page.waitForFunction((x) => { const e = document.querySelector('.stats'); return e && !e.classList.contains('is-stale') && e.innerText.replace(/\s+/g, ' ').includes(x); }, t);
    const edit = async (n) => {
      await page.click('.item:has-text("上月店")'); await page.click('.sheet button:has-text("編輯")');
      await page.waitForSelector('[data-testid=tx-save]'); await page.fill('.sheet input[aria-label="金額"]', String(n)); await a.save();
      await page.waitForSelector('.sheet', { state: 'detached' }); await page.waitForTimeout(60); // 等關視窗的「退回上一頁」做完再換頁
    };
    await page.evaluate(() => { location.hash = '#/tx'; }); await seen('支出 NT$7');
    await page.click('[aria-label=上個月]');
    assert.match(await stats(), /支出 …/, '還沒查到這個月之前不顯示別的月份的數字');
    await seen('支出 NT$100');
    await page.click('[aria-label=下個月]'); await seen('支出 NT$7');
    await page.fill('input[aria-label=搜尋]', '上月店'); await page.waitForSelector('.item:has-text("上月店")');
    await edit(200);
    await page.fill('input[aria-label=搜尋]', ''); await page.click('[aria-label=上個月]');
    await seen('支出 NT$200');
    // 圖表：查詢送出後、回來前存檔完成
    await page.evaluate(() => { location.hash = '#/tx?view=chart'; }); await page.waitForTimeout(150);
    await page.evaluate(() => { location.hash = '#/tx'; }); await page.waitForSelector('.item:has-text("上月店")');
    await edit(300);
    await page.evaluate(() => { location.hash = '#/tx?view=chart'; });
    await page.waitForFunction(() => /NT\$300/.test((document.querySelector('[data-testid=sp-months]') || {}).innerText || ''), null, { timeout: 8000 });
    await page.waitForTimeout(2000);
    assert.match(await page.locator('[data-testid=sp-months]').innerText(), /NT\$300/, '晚回來的舊查詢不會蓋掉新數字');
    await page.unrouteAll({ behavior: 'ignoreErrors' });
  });
});

test('交易頁期間與篩選：從首頁或帳戶點進來不留上次的篩選；清除篩選；整年／全部／自訂日期；股息等「不算收支」有金額', { skip }, async () => {
  await withApp({ demo: false }, async (a) => {
    const { page } = a, be = a.s.backend, D = be.ctx.FinDates;
    const ok = (r) => { assert.ok(r.ok, JSON.stringify(r)); return r.data; };
    const today = D.today(Date.now()), prev = D.addMonths(today.slice(0, 7), -1), y0 = Number(today.slice(0, 4));
    const acct = (name, type = '銀行') => ok(be.call('upsertAccount', { account: { name, type, defaultSymbol: 'TWD' } })).account.id;
    const bank = acct('甲銀'), bank2 = acct('乙銀'), sec = acct('證券', '證券');
    ok(be.call('upsertInstrument', { instrument: { symbol: '0050', name: '元大台灣50', type: 'ETF', market: '台股', quote: 'TWD', decimals: 0 } }));
    const categoryId = be.call('bootstrap').data.categories.find((c) => c.name === '早餐').id;
    const add = (tx) => ok(be.call('addTransaction', { tx }));
    const spend = (date, srcQty, srcAccount = bank) => add({ type: '支出', date, srcAccount, srcSymbol: 'TWD', srcQty, categoryId });
    spend(today, 30); spend(today, 5, bank2); spend(prev + '-10', 400); spend(`${y0 - 1}-01-05`, 7000);
    add({ type: '買入', date: today, srcAccount: bank, srcSymbol: 'TWD', srcQty: 1001, dstAccount: sec, dstSymbol: '0050', dstQty: 10, amount: 1000, fee: 1, settleDate: today });
    add({ type: '股息', date: today, dstAccount: bank, dstSymbol: 'TWD', dstQty: 90, amount: 100, fee: 10, relatedSymbol: '0050' });
    await a.login(); await page.waitForSelector('[data-testid=networth]');
    const count = (n) => page.waitForFunction((x) => { const e = document.querySelector('[data-testid=ft-count]'); return e && e.textContent === `共 ${x} 筆`; }, n);
    const acctSel = page.locator('select[aria-label=帳戶]'), clear = page.locator('[data-testid=tx-clear]');
    const home = async (sel) => { await a.tab('home'); await page.click(sel); await page.waitForSelector('.day-head'); };

    // 點帳戶 → 手動改回全部 → 再點同一個帳戶，還是要篩選
    await home(`a[href="#/tx?acct=${bank2}"]`); await count(1); assert.equal(await acctSel.inputValue(), bank2);
    await acctSel.selectOption(''); await page.waitForFunction(() => !document.querySelector('[data-testid=ft-count]'));
    await home(`a[href="#/tx?acct=${bank2}"]`); await count(1); assert.equal(await acctSel.inputValue(), bank2);
    await page.click('[aria-label=上個月]');
    // 切到別的分頁再回來：保留；從首頁「看明細」：回到這個月、沒有篩選
    await a.tab('todo'); await a.tab('tx'); assert.equal(await acctSel.inputValue(), bank2);
    await home('a:has-text("看明細")');
    assert.equal(await acctSel.inputValue(), ''); assert.match(await page.locator('.month-nav .m').innerText(), new RegExp(`${Number(today.slice(5, 7))} 月`));
    assert.equal(await clear.isVisible(), false);

    // 股息：只剩「不算收支」那一塊
    await page.selectOption('select[aria-label=類型]', '股息'); await count(1);
    assert.match(await page.locator('[data-testid=ft-x-dividend]').innerText(), /股息 1 筆\s*實收 NT\$90\s*稅前 NT\$100、手續費 NT\$10/);
    assert.equal(await page.locator('[data-testid=ft-income]').count(), 0);
    await page.selectOption('select[aria-label=類型]', '投資'); await count(2);
    assert.match(await page.locator('[data-testid=ft-x-buy]').innerText(), /實付 NT\$1,001\s*已含手續費 NT\$1/);
    if (process.env.FIN_SHOT) await page.screenshot({ path: process.env.FIN_SHOT + '-invest.png', fullPage: true });
    await clear.click(); await page.waitForFunction(() => !document.querySelector('[data-testid=filter-totals]')); assert.equal(await clear.isVisible(), false);

    // 期間
    const period = (p) => page.click(`[data-testid=tx-period] [data-period=${p}]`);
    const expense = () => page.locator('[data-testid=ft-expense]').innerText();
    await period('all'); await count(6); assert.equal(await expense(), 'NT$7,435'); assert.equal(await page.locator('.month-nav').isVisible(), false);
    await period('year'); await page.click('[aria-label=上一年]');
    await count(prev.startsWith(String(y0)) ? 1 : 2); assert.match(await page.locator('.month-nav .m').innerText(), new RegExp(`${y0 - 1} 年`));
    await page.click('[aria-label=下一年]');
    await period('custom'); await page.fill('[aria-label=開始日期]', prev + '-10'); await page.fill('[aria-label=結束日期]', prev + '-10');
    await count(1); assert.equal(await expense(), 'NT$400');
    await page.fill('[aria-label=結束日期]', prev + '-01');
    await page.waitForFunction(() => /開始日期不能晚於結束日期/.test((document.querySelector('[data-testid=tx-range-error]') || {}).textContent || ''));
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), '手機寬度不會橫向捲動');

    // 單月打關鍵字：自動找全部期間、上面不顯示單月統計；按回「單月」就只找這個月
    await period('month'); await page.fill('input[aria-label=搜尋]', '早餐'); await count(4);
    assert.equal(await page.locator('.stats').first().isVisible(), false);
    await period('month'); await count(2);
    await page.fill('input[aria-label=搜尋]', '0050'); await count(2);
    await page.fill('input[aria-label=搜尋]', '7000'); await page.waitForSelector('.empty'); await period('all'); await count(1);
    assert.match(await page.locator('.day-head').first().innerText(), new RegExp(`^${y0 - 1}/1/5`), '去年的日期要寫年份');
    if (process.env.FIN_SHOT) await page.screenshot({ path: process.env.FIN_SHOT + '-all.png', fullPage: true });
  });
});

test('交易頁自訂日期：打關鍵字只找那段期間、可以「改看全部期間」；「清除篩選」連自訂日期一起清掉、回到本月', { skip }, async () => {
  await withApp({ demo: false }, async (a) => {
    const { page } = a, be = a.s.backend, D = be.ctx.FinDates;
    const ok = (r) => { assert.ok(r.ok, JSON.stringify(r)); return r.data; };
    const today = D.today(Date.now()), month = today.slice(0, 7), prev = D.addMonths(month, -1);
    const bank = ok(be.call('upsertAccount', { account: { name: '甲銀', type: '銀行', defaultSymbol: 'TWD' } })).account.id;
    const categoryId = be.call('bootstrap').data.categories.find((c) => c.name === '早餐').id;
    for (const [date, srcQty] of [[today, 30], [prev + '-10', 400], [prev + '-20', 50]]) ok(be.call('addTransaction', { tx: { type: '支出', date, srcAccount: bank, srcSymbol: 'TWD', srcQty, categoryId, merchant: '豆漿店' } }));
    await a.login(); await page.waitForSelector('[data-testid=networth]'); await a.tab('tx');
    const count = (n) => page.waitForFunction((x) => { const e = document.querySelector('[data-testid=ft-count]'); return e && e.textContent === `共 ${x} 筆`; }, n);
    const period = (p) => page.click(`[data-testid=tx-period] [data-period=${p}]`);
    const on = () => page.locator('[data-testid=tx-period] button.on').getAttribute('data-period');
    const q = page.locator('input[aria-label=搜尋]'), all = page.locator('[data-testid=search-all]'), clear = page.locator('[data-testid=tx-clear]');
    const scope = () => page.locator('[data-testid=search-scope]').innerText();
    const custom = async () => { await period('custom'); await page.fill('[aria-label=開始日期]', prev + '-10'); await page.fill('[aria-label=結束日期]', prev + '-10'); };

    // 自訂日期＋關鍵字：還是那段期間；按「改看全部期間」用同一個關鍵字找全部
    await custom(); await count(1); assert.equal(await all.count(), 0, '沒打關鍵字就沒有這個按鈕');
    await q.fill('豆漿'); await all.waitFor(); await count(1);
    assert.equal(await on(), 'custom'); assert.match(await scope(), new RegExp(`「豆漿」：${prev}-10 ～ ${prev}-10共 1 筆`));
    if (process.env.FIN_SHOT) await page.screenshot({ path: process.env.FIN_SHOT + '-custom.png', fullPage: true });
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), '手機寬度不會橫向捲動');
    await all.click(); await count(3);
    assert.equal(await on(), 'all'); assert.equal(await q.inputValue(), '豆漿'); assert.match(await scope(), /「豆漿」：全部期間共 3 筆/); assert.equal(await all.count(), 0);

    // 清除篩選：關鍵字、自訂日期都清掉，回到本月（之前翻到別的月份也一樣）
    const cleared = async () => {
      await page.waitForFunction(() => !document.querySelector('[data-testid=filter-totals]') && document.querySelector('.day-head'));
      assert.equal(await on(), 'month'); assert.equal(await q.inputValue(), ''); assert.equal(await clear.isVisible(), false);
      assert.match(await page.locator('.month-nav .m').innerText(), new RegExp(`${Number(month.slice(5))} 月`));
      assert.equal(await page.locator('.item').count(), 1, '只有本月那一筆');
    };
    await period('month'); await page.click('[aria-label=上個月]'); await custom(); await count(1); await clear.click(); await cleared();
    await period('custom');
    assert.deepEqual([await page.inputValue('[aria-label=開始日期]'), await page.inputValue('[aria-label=結束日期]')], [month + '-01', today], '再選自訂：從本月開始，不是上次的日期');
    // 只選了自訂日期、沒有其他篩選，也可以清除
    assert.equal(await clear.isVisible(), true); await clear.click(); await cleared();

    // 單月打關鍵字：照舊自動找全部期間，不需要按鈕
    await q.fill('豆漿'); await count(3); assert.equal(await on(), 'all'); assert.equal(await all.count(), 0);
  });
});

test('待辦：一次確認多筆（預設不勾、全選、確認後入帳）；略過後可以「復原」，也能從交易詳情還原', { skip }, async () => {
  await withApp({ demo: false }, async (a) => {
    const { page } = a, be = a.s.backend;
    const ok = (r) => { assert.ok(r.ok, JSON.stringify(r)); return r.data; };
    const today = be.ctx.FinDates.today(Date.now()), day = Number(today.slice(8));
    const bank = ok(be.call('upsertAccount', { account: { name: '甲銀', type: '銀行', defaultSymbol: 'TWD' } })).account.id;
    const categoryId = be.call('bootstrap').data.categories.find((c) => c.name === '早餐').id;
    const rule = (name, srcQty) => ok(be.call('upsertRecurring', { recurring: { name, freq: '每月', days: [day], holiday: '不調整', startDate: today, type: '支出', mode: '提醒確認', srcAccount: bank, srcSymbol: 'TWD', srcQty, categoryId } }));
    rule('房租', 12000); rule('網路費', 799); rule('訂閱', 390); rule('電話費', null);
    await a.login(); await page.waitForSelector('[data-testid=networth]'); await a.tab('todo');
    const items = (n) => page.waitForFunction((x) => document.querySelectorAll('[data-testid=todo-now] [data-testid=pending-item]').length === x, n);
    await items(4);
    // 略過 → 復原
    await page.click('[data-testid=pending-item]:has-text("房租") button:text-is("略過")'); await page.click('.sheet .btn-danger');
    await page.click('.toast button:text-is("復原")'); await items(4);
    await page.waitForFunction(() => /已還原，在「待辦」等你確認/.test(document.body.innerText));
    // 略過 → 之後從交易詳情還原
    await page.click('[data-testid=pending-item]:has-text("訂閱") button:text-is("略過")'); await page.click('.sheet .btn-danger'); await items(3);
    await a.tab('tx'); await page.check('text=顯示已作廢、略過的交易'); await page.click('.item.voided:has-text("訂閱")');
    await page.click('.sheet button:text-is("還原成待確認")'); await page.waitForSelector('.item.voided', { state: 'detached' });
    await a.tab('todo'); await items(4);
    // 一次確認
    await page.click('[data-testid=batch-open]'); await page.waitForSelector('[data-testid=batch-sheet]');
    assert.equal(await page.locator('[data-testid=batch-row]').count(), 3); assert.match(await page.locator('[data-testid=batch-sheet]').innerText(), /另外 1 筆要逐筆確認/);
    const save = page.locator('[data-testid=batch-save]'); assert.equal(await save.isDisabled(), true, '預設都不勾');
    await page.click('[data-testid=batch-all]'); assert.equal(await save.innerText(), '確認 3 筆');
    await page.click('[data-testid=batch-row]:has-text("訂閱")'); assert.equal(await save.innerText(), '確認 2 筆');
    assert.deepEqual(await page.locator('[data-testid=batch-check]').evaluateAll((l) => l.map((x) => x.checked)), (await page.locator('[data-testid=batch-row]').allInnerTexts()).map((s) => !s.includes('訂閱')), '打勾的跟要確認的一致');
    await page.waitForTimeout(300); // 勾勾的動畫
    if (process.env.FIN_SHOT) await page.screenshot({ path: process.env.FIN_SHOT + '-batch.png' });
    await save.click(); await items(2);
    assert.equal(be.call('bootstrap').data.balances.find((x) => x.accountId === bank).qty, -12799);
    assert.equal(await page.locator('[data-testid=batch-open]').count(), 0, '只剩一筆能一起確認的就不用這個按鈕');
  });
});

test('記帳到一半新增分類：新增後直接選上、已填的內容還在；子分類、拆帳、定期表單也可以；設定有分類管理；首頁順序', { skip }, async () => {
  await withApp({}, async (a) => {
    const { page } = a, be = a.s.backend, top = page.locator('.sheet').last();
    await a.login(); await page.waitForSelector('[data-testid=networth]');
    // 首頁：待辦、本月收支在走勢和資產配置前面，帳戶和最近交易在後面
    const at = await page.evaluate(() => { const t = document.querySelector('#view, main, body').innerText; return ['淨資產', '待辦', '支出圖表', '淨資產走勢', '資產配置', '最近交易'].map((k) => [k, k === '待辦' ? t.indexOf('待辦') : t.lastIndexOf(k)]); });
    const pos = Object.fromEntries(at); assert.ok(pos['支出圖表'] > 0 && pos['資產配置'] > pos['支出圖表'] && pos['最近交易'] > pos['資產配置'], JSON.stringify(at));
    if (process.env.FIN_SHOT) await page.screenshot({ path: process.env.FIN_SHOT + '-home.png', fullPage: true });

    const create = async (name) => { await top.locator('label.field:has(span.lbl:text-is("名稱（支出）")) input').fill(name); await top.locator('button:text-is("新增")').click(); };
    const sheets = (n) => page.waitForFunction((x) => document.querySelectorAll('.sheet').length === x, n);
    await page.click('.fab'); await page.fill('.sheet input[aria-label="金額"]', '321');
    await page.click('[data-testid=cat-add]'); await sheets(2); await create('寵物'); await sheets(1);
    assert.equal(await page.locator('.cat-grid button.on').getAttribute('data-cat'), '寵物', '建好直接選上');
    await page.click('[data-testid=cat-add-sub]'); await sheets(2); await create('飼料'); await sheets(1);
    assert.equal(await page.locator('.chips .chip.on[data-cat]').getAttribute('data-cat'), '飼料');
    await page.click('[data-testid=cat-add]'); await sheets(2); await create('寵物');
    await top.locator('.notice.bad:has-text("同一層已經有")').waitFor(); await top.locator('button:text-is("取消")').click(); await sheets(1);
    assert.equal(await page.locator('.chips .chip.on[data-cat]').getAttribute('data-cat'), '飼料', '取消不影響原本選的');
    assert.equal(await page.inputValue('.sheet input[aria-label="金額"]'), '321', '已填的金額還在');
    if (process.env.FIN_SHOT) await page.screenshot({ path: process.env.FIN_SHOT + '-cat.png' });
    await a.save(); await page.waitForSelector('.sheet', { state: 'detached' });
    const cats = () => be.call('bootstrap').data.categories, id = (n) => cats().find((c) => c.name === n).id;
    assert.ok(be.call('listTransactions', { filters: { categoryId: id('寵物') } }).data.items.some((t) => t.srcQty === 321 && t.categoryId === id('飼料')));

    // 拆帳
    await page.click('.fab'); await page.fill('.sheet input[aria-label="金額"]', '500'); await page.check('[data-testid=split-toggle]');
    const split = page.locator('[data-testid=split-cat]').first(); await page.locator('[data-testid=split-amt]').first().fill('200');
    await split.selectOption('__newcat__'); await sheets(2); await create('園藝'); await sheets(1);
    assert.equal(await split.inputValue(), id('園藝')); assert.equal(await page.locator('[data-testid=split-amt]').first().inputValue(), '200');
    await page.evaluate(() => { location.hash = '#/recurring'; }); await sheets(0);
    // 定期表單
    await page.click('[data-testid=add-recurring]'); const f = (l) => page.locator(`.sheet label.field:has(span.lbl:text-is("${l}"))`);
    await f('名稱').locator('input').fill('澆水服務'); await f('分類').locator('select').selectOption('__newcat__'); await sheets(2); await create('盆栽'); await sheets(1);
    assert.equal(await f('分類').locator('select').inputValue(), id('盆栽')); assert.equal(await f('名稱').locator('input').inputValue(), '澆水服務');
    await page.evaluate(() => { location.hash = '#/settings'; }); await sheets(0);
    await page.click('[data-testid=open-categories]'); await page.waitForSelector('text=盆栽');
  });
});
