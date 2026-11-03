'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { loadBackend } = require('./helpers/backend.js');
const Schema = require('../core/schema.js');

test('打包後的 Code.gs 可以載入，且不含 Node 專用語法', () => {
  const b = loadBackend();
  assert.equal(typeof b.ctx.doPost, 'function');
  assert.equal(typeof b.ctx.doGet, 'function');
  assert.equal(typeof b.ctx.onOpen, 'function');
  const code = require('node:fs').readFileSync(require('node:path').join(__dirname, '../dist/Code.gs'), 'utf8');
  assert.ok(!/\brequire\(/.test(code), '不該有 require');
  assert.ok(!/module\.exports/.test(code), '不該有 module.exports');
  assert.ok(!/\?\.|\?\?/.test(code.replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '').replace(/'[^'\n]*'|"[^"\n]*"/g, '')), '避免使用 ?. 與 ??');
  assert.ok(!/\.(replaceAll|flat|flatMap|fromEntries|at)\(/.test(code), '避免 Apps Script 可能不支援的新語法');
});

test('初始化：建立 17 張資料表、表頭正確、寫入預設資料、刪除空白預設分頁', () => {
  const b = loadBackend();
  const report = b.ctx.FinSetup.initialize(b.ss);
  const names = b.ss.getSheets().map((s) => s.getName());
  assert.equal(names.length, 17);
  assert.ok(!names.includes('工作表1'));
  Schema.SHEET_ORDER.forEach((k) => {
    const name = k === 'options' ? '選項' : Schema.TABLES[k].sheet;
    assert.ok(names.includes(name), '缺少 ' + name);
    if (k !== 'options') {
      const header = b.ss.sheet(name).getRange(1, 1, 1, b.ss.sheet(name).getLastColumn()).getValues()[0];
      assert.deepEqual(header, Schema.headers(k));
    }
  });
  assert.equal(report.created.length, 17);
  assert.ok(b.ss.sheet('分類').getLastRow() > 50);
  assert.equal(b.ss.sheet('標的').getLastRow(), 10);
  assert.equal(b.ss.sheet('價格').getLastRow(), 9);
  assert.equal(b.state.props.SHEET_ID, 'SS_MAIN');
  assert.ok(b.state.props.HMAC_KEY.length >= 48);
});

test('價格表的現價是 GOOGLEFINANCE 公式；日期與備註欄位是純文字格式', () => {
  const b = loadBackend();
  b.ctx.FinSetup.initialize(b.ss);
  const f = b.ss.sheet('價格').getRange(2, 2, 1, 1).getFormulas()[0][0];
  assert.match(f, /^=GOOGLEFINANCE\("CURRENCY:USDTWD"\)$/);
  const tx = b.ss.sheet('交易');
  assert.equal(tx._cell(500, 2).fmt, '@'); // 日期
  assert.equal(tx._cell(500, 19).fmt, '@'); // 備註
  assert.equal(tx._cell(500, 7).fmt, ''); // 數量維持一般格式
});

test('初始化可重複執行：不重複寫入預設資料、不覆蓋已存在的資料', () => {
  const b = loadBackend();
  b.ctx.FinSetup.initialize(b.ss);
  b.ss.sheet('設定').poke(2, 2, 'USD'); // 使用者改了基準幣別
  const catRows = b.ss.sheet('分類').getLastRow();
  const r2 = b.ctx.FinSetup.initialize(b.ss);
  assert.equal(r2.created.length, 0);
  assert.equal(r2.seeded.length, 0);
  assert.equal(b.ss.sheet('分類').getLastRow(), catRows);
  assert.equal(b.ss.sheet('設定').getRange(2, 2).getValue(), 'USD');
});

test('修復：缺少欄位會補在最後面，且不動原有欄位與資料', () => {
  const b = loadBackend();
  b.ctx.FinSetup.initialize(b.ss);
  const sh = b.ss.sheet('帳戶');
  sh.poke(1, 5, ''); // 使用者不小心刪掉「預設幣別」表頭
  sh.poke(2, 2, 'X');
  const r = b.ctx.FinSetup.initialize(b.ss);
  assert.ok(r.repaired.some((s) => s.includes('帳戶') && s.includes('預設幣別')));
  const header = sh.getRange(1, 1, 1, sh.getLastColumn()).getValues()[0];
  assert.ok(header.includes('預設幣別'));
  assert.equal(header.length, Schema.headers('accounts').length + 1); // 被清空的表頭格保留為空白欄，補上的欄位接在最後
  assert.equal(sh.getRange(2, 2).getValue(), 'X'); // 原本的資料沒被動到
});

test('欄位順序被使用者調換後仍能正確讀寫（以表頭文字對應）', () => {
  const b = loadBackend().setup();
  const sh = b.ss.sheet('帳戶');
  // 對調「名稱」與「機構」兩欄（含表頭）
  const h = sh.getRange(1, 1, 1, 10).getValues()[0];
  const iName = h.indexOf('名稱') + 1, iInst = h.indexOf('機構') + 1;
  sh.poke(1, iName, '機構'); sh.poke(1, iInst, '名稱');
  const r = b.call('upsertAccount', { account: { name: '玉山活存', institution: '玉山銀行', type: '銀行', defaultSymbol: 'TWD' } });
  assert.ok(r.ok, JSON.stringify(r));
  const boot = b.call('bootstrap');
  assert.equal(boot.data.accounts[0].name, '玉山活存');
  assert.equal(boot.data.accounts[0].institution, '玉山銀行');
});

test('選單：onOpen 建立「財務系統」選單', () => {
  const b = loadBackend();
  b.ctx.onOpen();
  const menu = b.state.ui.menus[0];
  assert.equal(menu.name, '財務系統');
  assert.ok(menu.items.length >= 6);
  menu.items.forEach(([, fn]) => assert.equal(typeof b.ctx[fn], 'function', fn + ' 必須是全域函式'));
});

test('第一次設定精靈：依序初始化、設 PIN、產生裝置授權碼、安裝排程', () => {
  const b = loadBackend();
  b.state.ui.queue('246810', '246810', '我的手機');
  b.ctx.menuFirstTimeSetup();
  assert.equal(b.ctx.FinAuth.hasPin(), true);
  const devs = b.ctx.FinAuth.listDevices();
  assert.equal(devs.length, 1);
  assert.equal(devs[0].name, '我的手機');
  assert.deepEqual(b.state.triggers.map((t) => t.getHandlerFunction()).sort(), ['afternoonPriceJob', 'dailyJob', 'pushJob', 'weeklyBackupJob']);
  const tokenAlert = b.state.ui.log.find((l) => l.kind === 'alert' && l.title.includes('授權碼'));
  assert.match(tokenAlert.msg, /[A-Z2-9]{5}-[A-Z2-9]{5}-[A-Z2-9]{5}-[A-Z2-9]{5}/);
  // 拿畫面上顯示的授權碼實際登入
  const token = tokenAlert.msg.match(/[A-Z2-9]{5}(?:-[A-Z2-9]{5}){3}/)[0];
  assert.ok(b.post({ action: 'login', params: { token, pin: '246810' } }).ok);
});

test('設定 PIN：太短、全同字元、兩次不一致都會被擋（最多重試 3 次），之後可再試', () => {
  const b = loadBackend();
  b.ctx.FinSetup.initialize(b.ss);
  b.state.ui.queue('123', '111111', '135790', '135791'); // 三次都失敗
  b.ctx.menuSetPin();
  assert.equal(b.ctx.FinAuth.hasPin(), false);
  const titles = b.state.ui.log.filter((l) => l.kind === 'alert').map((l) => l.title);
  assert.equal(titles.filter((t) => t === 'PIN 不符合規則').length, 2);
  assert.ok(titles.includes('兩次輸入不一致'));
  b.state.ui.queue('135790', '135790');
  b.ctx.menuSetPin();
  assert.equal(b.ctx.FinAuth.checkPin('135790'), true);
  assert.equal(b.ctx.FinAuth.checkPin('135791'), false);
});

test('排程：重複安裝只會留下早上、傍晚、每週備份、每小時推播各一個；dailyJob 更新價格', () => {
  const b = loadBackend().setup();
  b.ctx.FinSetup.installDailyTrigger();
  b.ctx.FinSetup.installDailyTrigger();
  assert.equal(b.state.triggers.length, 4);
  const byFn = Object.fromEntries(b.state.triggers.map((t) => [t.getHandlerFunction(), t.spec]));
  assert.equal(byFn.dailyJob.hour, 7);
  assert.equal(byFn.pushJob.hours, 1);
  assert.equal(byFn.afternoonPriceJob.hour, 18);
  assert.equal(byFn.weeklyBackupJob.weekDay, 'SUNDAY');
  assert.equal(byFn.weeklyBackupJob.hour, 4);
  assert.equal(b.ctx.FinSetup.status().backupTriggers, 1);
  assert.equal(b.ctx.FinSetup.status().afternoonTriggers, 1);
  const price = b.ss.sheet('價格');
  price.formulaResults['2,2'] = 32.5; // USD 的現價公式算出 32.5
  price.formulaResults['3,2'] = '#N/A'; // JPY 公式出錯
  b.ctx.dailyJob();
  const rows = price.dump();
  assert.equal(rows[1][2], 32.5); assert.equal(rows[1][5], '正常');
  assert.equal(rows[2][2], ''); assert.equal(rows[2][5], '缺價格');
  price.formulaResults['3,2'] = 0.21; b.ctx.dailyJob();
  price.formulaResults['3,2'] = '#N/A'; b.ctx.dailyJob();
  assert.equal(price.dump()[2][2], 0.21); assert.equal(price.dump()[2][5], '沿用舊值'); // 出錯時保留上一次的有效值
});


test('備份：複製整份試算表到「財務管理系統備份」資料夾，只保留最近 8 份；10 分鐘內不能重複手動備份；沒授權時給清楚的提示', () => {
  const b = loadBackend().setup();
  b.ctx.PropertiesService.getScriptProperties().setProperty('SHEET_ID', 'SS_MAIN');
  for (let i = 0; i < 10; i++) { b.ctx.weeklyBackupJob(); b.advance(7 * 24 * 3600 * 1000); }
  const live = b.state.drive.files.filter((f) => !f.trashed);
  assert.equal(live.length, 8);
  assert.equal(b.state.drive.files.filter((f) => f.trashed).length, 2);
  assert.equal(b.state.drive.folders.length, 1);
  assert.equal(b.state.drive.folders[0].name, '財務管理系統備份');
  assert.ok(live.every((f) => /^財務管理系統備份 \d{4}-\d{2}-\d{2} \d{4}$/.test(f.name)));
  b.login();
  const st = b.call('getBackupStatus').data;
  assert.equal(st.keep, 8);
  assert.match(st.last.name, /^財務管理系統備份 /);
  assert.equal(st.last.reason, '每週自動');
  const r1 = b.call('backupNow');
  assert.ok(r1.ok, JSON.stringify(r1));
  assert.match(r1.data.backup.reason, /手動/);
  const r2 = b.call('backupNow');
  assert.equal(r2.ok, false); assert.equal(r2.error.code, 'BUSY');
  b.advance(11 * 60000);
  b.state.drive.fail = 'You do not have permission to call DriveApp.getFolderById. Required permissions: https://www.googleapis.com/auth/drive';
  const r3 = b.call('backupNow');
  assert.equal(r3.ok, false); assert.equal(r3.error.code, 'NOT_AUTHORIZED');
  assert.match(r3.error.message, /授權/);
});

test('淨資產快照：dailyJob 每天記一筆、同一天重複執行只更新；走勢回傳過去的快照＋今天的即時數字', () => {
  const b = loadBackend().setup();
  const cash = b.call('upsertAccount', { account: { name: '測試活存', type: '銀行', defaultSymbol: 'TWD' } }).data.account;
  assert.ok(b.call('addTransaction', { tx: { type: '調整', date: b.ctx.FinDates.today(b.state.clock.now), dstAccount: cash.id, dstSymbol: 'TWD', dstQty: 50000, categoryId: '' } }).ok);
  const boot = b.call('bootstrap').data;
  const food = boot.categories.find((c) => c.type === '支出' && !c.parentId);
  b.ctx.FinMaint.snapshot(b.state.clock.now);
  b.ctx.FinMaint.snapshot(b.state.clock.now);
  let rows = b.ctx.FinRepo.goodRows('snapshots');
  assert.equal(rows.length, 1, '同一天只有一列');
  const day0 = rows[0];
  assert.equal(day0.netWorth, Math.round(boot.netWorth.total));
  b.advance(24 * 3600 * 1000);
  b.login();
  assert.ok(b.call('addTransaction', { tx: { type: '支出', date: b.ctx.FinDates.today(b.state.clock.now), srcAccount: cash.id, srcSymbol: cash.defaultSymbol, srcQty: 1000, categoryId: food.id } }).ok);
  const h = b.call('getNetWorthHistory').data;
  assert.equal(h.rows.length, 2);
  assert.equal(h.rows[0].date, day0.date);
  assert.equal(h.rows[1].live, true);
  assert.equal(h.rows[1].netWorth, day0.netWorth - 1000);
  assert.ok(h.rows[1].date > h.rows[0].date);
});
