/**
 * 工作台連結（唯讀）：讓「個人工作台」的後端讀「現在要處理」的待辦摘要（總覽的財務待辦卡、早上推播用），
 *  以及訂閱清單（訂閱的正本在財務的「定期」，工作台的訂閱頁、付款提醒都改讀這份）。
 *  - 金鑰只顯示一次（試算表選單「工作台連結：產生金鑰」），這裡只存雜湊在 Script Properties（WB_LINK_HASH）；
 *    重新產生＝舊金鑰立刻失效；「停用」＝刪掉雜湊，工作台就讀不到了。
 *  - 只開放讀待辦摘要（workbenchTodo）和訂閱清單（workbenchSubscriptions），不能寫入、也讀不到其他資料。
 */
var FinWbLink = (function () {
  var HASH_PROP = 'WB_LINK_HASH', AT_PROP = 'WB_LINK_AT';
  function props() { return PropertiesService.getScriptProperties(); }
  function toHex(bytes) { var out = ''; for (var i = 0; i < bytes.length; i++) { var b = bytes[i] & 0xff; out += (b < 16 ? '0' : '') + b.toString(16); } return out; }
  function sha256Hex(str) { return toHex(Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, str)); }
  function randomHex(n) { var out = ''; while (out.length < n) out += Utilities.getUuid().replace(/-/g, ''); return out.slice(0, n); }
  function constEq(a, b) {
    a = String(a); b = String(b);
    var diff = a.length === b.length ? 0 : 1, n = Math.max(a.length, b.length);
    for (var i = 0; i < n; i++) diff |= (a.charCodeAt(i) || 0) ^ (b.charCodeAt(i) || 0);
    return diff === 0;
  }

  /** 產生新金鑰（舊的立刻失效）；回傳金鑰本身，只有這一次看得到 */
  function generate(nowMs) {
    var key = randomHex(48);
    props().setProperty(HASH_PROP, sha256Hex(key));
    props().setProperty(AT_PROP, FinDates.timestamp(nowMs));
    return key;
  }
  function disable() { props().deleteProperty(HASH_PROP); props().deleteProperty(AT_PROP); }
  function status() { var at = props().getProperty(AT_PROP); return { enabled: !!props().getProperty(HASH_PROP), createdAt: at || '' }; }
  function check(key) {
    var h = props().getProperty(HASH_PROP);
    key = String(key || '');
    if (!h || !/^[a-f0-9]{48}$/.test(key)) return false;
    return constEq(sha256Hex(key), h);
  }
  return { generate: generate, disable: disable, status: status, check: check, HASH_PROP: HASH_PROP };
})();
