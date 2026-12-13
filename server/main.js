/**
 * Apps Script 進入點：網頁應用程式（doGet / doPost）、試算表選單、排程。
 * 選單函式必須是全域函式，所以放在這裡；實際邏輯在 FinSetup / FinAuth / FinApi。
 */
var MAX_BODY_BYTES = 200000;

function jsonOut_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}

function doGet() {
  // via: 'GET'：前端的 POST 如果被 Google 轉址成 GET 就會收到這個回應，前端看到它就知道操作沒有被執行、會自動重送
  return jsonOut_({ ok: true, via: 'GET', data: { name: 'finance-web', version: FinSchema.APP_VERSION, message: '後端運作中。請用網頁版登入使用。' } });
}

function doPost(e) {
  var body = null;
  try {
    var raw = e && e.postData ? e.postData.contents : '';
    if (raw && raw.length > MAX_BODY_BYTES) return jsonOut_({ ok: false, error: { code: 'BAD_REQUEST', message: '請求太大' } });
    body = JSON.parse(raw || '{}');
  } catch (err) {
    return jsonOut_({ ok: false, error: { code: 'BAD_REQUEST', message: '請求格式錯誤' } });
  }
  return jsonOut_(FinApi.handle(body));
}

function dailyJob() {
  FinJobs.refreshPrices();
  try { FinRecurringJob.runDaily(FinClock.now()); } catch (e) { try { Logger.log('定期排程失敗：' + (e && e.stack ? e.stack : e)); } catch (x) { /* ignore */ } }
  try { FinMaint.snapshot(FinClock.now()); } catch (e) { try { Logger.log('淨資產快照失敗：' + (e && e.stack ? e.stack : e)); } catch (x) { /* ignore */ } }
}

/** 下午收盤後的價格更新（只更新價格，不跑定期交易、不寄信）；再把今天的淨資產快照更新成收盤後的數字 */
function afternoonPriceJob() {
  FinJobs.refreshPrices();
  try { FinMaint.snapshot(FinClock.now()); } catch (e) { try { Logger.log('淨資產快照失敗：' + (e && e.stack ? e.stack : e)); } catch (x) { /* ignore */ } }
}

/** 每小時：到了各支手機設定的時間，有待辦就推播通知（詳見 FinPush） */
function pushJob() {
  try { FinPush.runHourly(FinClock.now()); } catch (e) { try { Logger.log('推播排程失敗：' + (e && e.stack ? e.stack : e)); } catch (x) { /* ignore */ } }
}

/** 每週日清晨：備份整份試算表到雲端硬碟 */
function weeklyBackupJob() {
  try { FinMaint.backup(FinClock.now(), '每週自動'); } catch (e) { try { Logger.log('備份失敗：' + (e && e.stack ? e.stack : e)); } catch (x) { /* ignore */ } }
}

/** 試算表選單／Apps Script 編輯器：立即備份（第一次執行會跳出雲端硬碟授權畫面） */
function menuBackupNow() {
  var info = FinMaint.backup(FinClock.now(), '手動（試算表選單）');
  try { alert_('備份完成', '已備份為「' + info.name + '」，放在雲端硬碟的「' + FinMaint.BACKUP_FOLDER + '」資料夾（保留最近 ' + FinMaint.KEEP + ' 份）。'); } catch (e) { Logger.log('備份完成：' + info.name); }
}

// ---------- 試算表選單 ----------
function onOpen() {
  SpreadsheetApp.getUi().createMenu('財務系統')
    .addItem('第一次設定（建議從這裡開始）', 'menuFirstTimeSetup')
    .addSeparator()
    .addItem('初始化／修復資料表', 'menuInitialize')
    .addItem('設定或變更 PIN', 'menuSetPin')
    .addItem('新增裝置授權碼', 'menuAddDevice')
    .addItem('查看或撤銷裝置', 'menuManageDevices')
    .addItem('登出所有裝置', 'menuSignOutAll')
    .addItem('安裝排程（匯率、定期交易、提醒信、每週備份）', 'menuInstallTriggers')
    .addItem('立即備份到雲端硬碟', 'menuBackupNow')
    .addItem('工作台連結：產生金鑰／停用', 'menuWorkbenchLink')
    .addItem('檢查目前狀態', 'menuStatus')
    .addToUi();
}

/**
 * 工作台連結：產生給「個人工作台」用的唯讀金鑰（只顯示一次），或停用。
 * 拿到金鑰後，到工作台試算表選單「財務系統連結：設定／測試」貼上這邊的後端網址和金鑰。
 */
function menuWorkbenchLink() {
  var u = ui_();
  var st = FinWbLink.status();
  if (st.enabled) {
    var act = u.alert('工作台連結', '目前已啟用（金鑰產生於 ' + st.createdAt + '）。\n\n按「是」重新產生金鑰（舊的立刻失效，要到工作台換新的）；按「否」停用連結；按「取消」離開。', u.ButtonSet.YES_NO_CANCEL);
    if (act === u.Button.NO) { FinWbLink.disable(); alert_('已停用', '工作台已經讀不到財務待辦了。要再連結就重新產生金鑰。'); return; }
    if (act !== u.Button.YES) return;
  } else if (u.alert('工作台連結', '產生一組金鑰給「個人工作台」，讓工作台總覽和早上推播顯示財務的待辦摘要（只能讀待辦，不能改任何資料）。要產生嗎？', u.ButtonSet.OK_CANCEL) !== u.Button.OK) return;
  var key = FinWbLink.generate(FinClock.now());
  alert_('工作台連結金鑰（只會顯示這一次）', '金鑰：\n' + key + '\n\n請到工作台試算表選單「財務系統連結：設定／測試」，貼上這邊的後端網址（財務網站登入畫面「連線設定」裡的 /exec 網址）和這組金鑰。關掉這個視窗後就看不到了；忘記的話重新產生一組即可。');
}

/** 還原 0.9.95 的一次性整理（把清掉的「分類待確認」加回去）：需要時在 Apps Script 編輯器選這個函式執行，結果看執行記錄 */
function restoreCategoryCleanup() {
  var r = FinApi.undoCategoryCleanup(FinClock.now());
  try { Logger.log('還原分類待確認：' + JSON.stringify(r)); } catch (e) { /* ignore */ }
  return r;
}

function ui_() { return SpreadsheetApp.getUi(); }
function alert_(title, msg) { var u = ui_(); u.alert(title, msg, u.ButtonSet.OK); }

/** 顯示輸入框；按取消回傳 null */
function ask_(title, msg) {
  var u = ui_();
  var res = u.prompt(title, msg, u.ButtonSet.OK_CANCEL);
  if (res.getSelectedButton() !== u.Button.OK) return null;
  return String(res.getResponseText());
}

function menuInitialize() {
  var r = FinSetup.initialize();
  var lines = [];
  if (r.created.length) lines.push('新建分頁：' + r.created.join('、'));
  if (r.repaired.length) lines.push('修復：' + r.repaired.join('；'));
  if (r.seeded.length) lines.push('寫入預設資料：' + r.seeded.join('；'));
  if (!lines.length) lines.push('所有資料表都已就緒，沒有需要修改的地方。');
  alert_('初始化完成', lines.join('\n'));
}

function askNewPin_() {
  for (var tries = 0; tries < 3; tries++) {
    var pin = ask_('設定 PIN', '請輸入新的 PIN（至少 ' + FinAuth.MIN_PIN_LENGTH + ' 碼，建議用數字；輸入時畫面看得到，請留意旁邊有沒有人）：');
    if (pin === null) return false;
    var bad = FinAuth.pinPolicyError(pin);
    if (bad) { alert_('PIN 不符合規則', bad); continue; }
    var again = ask_('確認 PIN', '請再輸入一次：');
    if (again === null) return false;
    if (again !== pin) { alert_('兩次輸入不一致', '請重新設定。'); continue; }
    FinAuth.setPin(pin);
    return true;
  }
  return false;
}

function menuSetPin() {
  if (!PropertiesService.getScriptProperties().getProperty('SHEET_ID')) { alert_('尚未初始化', '請先執行「第一次設定」。'); return; }
  if (askNewPin_()) alert_('完成', 'PIN 已設定。');
}

function addDeviceFlow_() {
  var name = ask_('新增裝置授權碼', '幫這台裝置取個名字（例如：我的手機、家裡電腦）：');
  if (name === null) return null;
  var d = FinAuth.addDevice(name);
  alert_('裝置授權碼（只會顯示這一次）',
    '裝置：' + d.name + '\n\n授權碼：\n' + d.token + '\n\n請立刻抄下或貼到那台裝置的登入畫面。關掉這個視窗後就看不到了；' +
    '如果忘記，可以在選單「查看或撤銷裝置」撤銷後重新新增。');
  return d;
}
function menuAddDevice() {
  if (!PropertiesService.getScriptProperties().getProperty('SHEET_ID')) { alert_('尚未初始化', '請先執行「第一次設定」。'); return; }
  addDeviceFlow_();
}

function menuManageDevices() {
  var list = FinAuth.listDevices();
  if (!list.length) { alert_('裝置', '目前沒有任何裝置授權碼。'); return; }
  var text = list.map(function (d) { return d.id + '：' + d.name + '（' + d.createdAt + '）'; }).join('\n');
  var id = ask_('查看或撤銷裝置', text + '\n\n要撤銷哪一台？請輸入代號（例如 D1）；不撤銷請按取消：');
  if (id === null || !String(id).trim()) return;
  if (FinAuth.revokeDevice(String(id).trim().toUpperCase())) alert_('已撤銷', '該裝置的授權碼與登入狀態已失效。');
  else alert_('找不到', '沒有代號為「' + id + '」的裝置。');
}

function menuSignOutAll() {
  FinAuth.signOutAll();
  alert_('已登出所有裝置', '所有裝置都需要重新輸入 PIN。');
}

function menuInstallTriggers() {
  FinSetup.installDailyTrigger();
  alert_('已安裝', '每天早上 7 點會自動更新匯率、執行到期的定期交易（自動入帳／產生待確認）、並視情況寄出提醒信；傍晚 6 點會再更新一次股價（上櫃股票用當天收盤價）；每天記一筆淨資產；每週日清晨 4 點備份整份試算表到雲端硬碟。' +
    '第一次安裝、或第一次寄信時 Google 可能會要求你另外授權（寄信需要的 script.send_mail 權限），請按允許。');
}

function menuStatus() {
  var s = FinSetup.status();
  var lines = [
    '已初始化：' + (s.initialized ? '是' : '否'),
    'PIN：' + (s.pin ? '已設定' : '尚未設定'),
    '裝置：' + (s.devices.length ? s.devices.map(function (d) { return d.name; }).join('、') : '無'),
    '每日排程：' + (s.triggers ? '已安裝' : '尚未安裝') + '；傍晚價格更新：' + (s.afternoonTriggers ? '已安裝' : '尚未安裝（請按「安裝排程」）') + '；每週備份：' + (s.backupTriggers ? '已安裝' : '尚未安裝（請按「安裝排程」）'),
  ];
  lines.push(s.problems.length ? '資料問題（' + s.problems.length + '）：\n' + s.problems.slice(0, 15).join('\n') : '資料檢查：沒有發現問題');
  alert_('目前狀態', lines.join('\n'));
}

function menuFirstTimeSetup() {
  var u = ui_();
  var go = u.alert('第一次設定', '接下來會依序：\n1. 建立所有資料表並放入預設分類與匯率\n2. 設定 PIN\n3. 產生第一組裝置授權碼\n4. 安裝每日更新匯率的排程\n\n要開始嗎？', u.ButtonSet.OK_CANCEL);
  if (go !== u.Button.OK) return;
  var report = FinSetup.initialize();
  if (!FinAuth.hasPin() && !askNewPin_()) { alert_('尚未完成', '資料表已建立，但 PIN 還沒設定。之後可從選單「設定或變更 PIN」繼續。'); return; }
  var device = FinAuth.listDevices().length ? null : addDeviceFlow_();
  try { FinSetup.installDailyTrigger(); } catch (e) { alert_('排程未安裝', '需要授權才能安裝排程，之後可從選單「安裝每日排程」再試一次。'); }
  alert_('設定完成',
    '資料表已就緒' + (report.created.length ? '（新建 ' + report.created.length + ' 個分頁）' : '') + '。\n\n' +
    '最後一步：在 Apps Script 編輯器按「部署」→「新增部署作業」→ 類型選「網頁應用程式」→ 執行身分「我」、存取權「所有人」，' +
    '把產生的網址貼到網站的登入畫面。' + (device ? '\n\n授權碼你已經看過了；如果沒抄到，請用選單重新新增。' : ''));
}
