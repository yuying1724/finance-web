import { h, mount, clear } from '../dom.js';
import { state, accountById } from '../store.js';
import * as api from '../api.js';
import { money } from '../fmt.js';
import { openSheet, toast, errorText, withBusy, confirmDialog, loading } from '../ui.js';
import { cachedRead } from '../readcache.js';
import { mergeRow, refreshInBackground } from '../data.js';
import { installmentListBlock } from './installments.js';
import { nearCloseNotice } from './cards.js';
import { openCardRecon } from './cardrecon.js';

const LOAN_METHODS = ['本息平均攤還', '本金平均攤還', '只繳息'];

function cashAccounts(exceptId) {
  return state.data.accounts.filter((a) => a.id !== exceptId && ['銀行', '數位錢包', '現金'].includes(a.type));
}

function fieldHelpers() {
  const msgs = {};
  const banner = h('div', { class: 'notice bad', role: 'alert', style: { display: 'none', marginBottom: '10px' } });
  const fld = (key, label, control, hint) => {
    const msg = h('div', { class: 'msg', style: { display: 'none' } });
    msgs[key] = { msg, wrap: null };
    const wrap = h('label', { class: 'field' }, h('span', { class: 'lbl' }, label), control, hint ? h('div', { class: 'muted small', style: { marginTop: '3px' } }, hint) : null, msg);
    msgs[key].wrap = wrap;
    return wrap;
  };
  const showErr = (key, text) => {
    const m = msgs[key];
    if (!m) { banner.style.display = ''; mount(banner, text); return; }
    m.wrap.classList.add('err'); m.msg.style.display = ''; m.msg.textContent = text;
  };
  const clearErr = () => { banner.style.display = 'none'; Object.values(msgs).forEach((m) => { m.wrap.classList.remove('err'); m.msg.style.display = 'none'; }); };
  return { banner, fld, showErr, clearErr };
}

// ---------- 信用卡設定 ----------
export function openCardSettingsForm({ account, card, onDone } = {}) {
  const f = card ? { ...card } : { statementDay: '5', dueDay: '20', limit: '', payAccountId: '', note: '', limitGroup: '', postDelayDays: '' };
  Object.keys(f).forEach((k) => { if (f[k] === null || f[k] === undefined) f[k] = ''; else f[k] = String(f[k]); });
  const { banner, fld, showErr, clearErr } = fieldHelpers();

  const numInput = (key, placeholder) => h('input', { type: 'text', inputmode: 'numeric', value: f[key], placeholder, oninput: (e) => { f[key] = e.target.value; } });
  if (!f.interestBasis) f.interestBasis = '按月';
  const basisSel = h('select', { 'data-testid': 'loan-basis', onchange: (e) => { f.interestBasis = e.target.value; } },
    [['按月', '按月（年利率 ÷ 12，每期利息算法一樣）'], ['按日', '按日（實際天數 ÷ 365，大月利息多一點）']].map(([v, t]) => h('option', { value: v, selected: v === f.interestBasis }, t)));
  const payAcctSel = h('select', { onchange: (e) => { f.payAccountId = e.target.value; } },
    [h('option', { value: '' }, '（不指定）')].concat(cashAccounts(account.id).map((a) => h('option', { value: a.id, selected: a.id === f.payAccountId }, a.name))));
  const noteInput = h('input', { type: 'text', maxlength: 200, value: f.note, oninput: (e) => { f.note = e.target.value; } });
  // 額度群組：同一機構好幾張卡共用一個總額度時，填同一個名稱（例如「A 銀行」）；用既有的群組名稱做建議，避免打錯字對不起來
  const existingGroups = Array.from(new Set((state.data.cardSettings || [])
    .map((x) => x.limitGroup).filter((x) => x && x.trim() && x !== (card && card.limitGroup))));
  const groupListId = 'limit-group-list';
  const groupInput = h('input', { type: 'text', maxlength: 60, list: groupListId, value: f.limitGroup, placeholder: '例如：A 銀行（不填表示這張卡額度獨立）', oninput: (e) => { f.limitGroup = e.target.value; } });
  const groupDatalist = h('datalist', { id: groupListId }, existingGroups.map((g) => h('option', { value: g })));

  const save = h('button', { class: 'btn btn-primary', type: 'button', 'data-testid': 'card-save', onclick: async (e) => {
    clearErr();
    await withBusy(e.currentTarget, async () => {
      try {
        const r = await api.call('upsertCardSettings', { card: { accountId: account.id, statementDay: f.statementDay, dueDay: f.dueDay, limit: f.limit, payAccountId: f.payAccountId, note: f.note, limitGroup: f.limitGroup, postDelayDays: f.postDelayDays } });
        sheet.close();
        mergeRow('cardSettings', 'accountId', r.card); refreshInBackground();
        if (onDone) await onDone();
        toast('已儲存信用卡設定');
      } catch (err) {
        if (err.code === 'VALIDATION' && err.details && err.details.errors) err.details.errors.forEach((x) => showErr(x.field, x.message));
        else { banner.style.display = ''; mount(banner, errorText(err)); }
      }
    });
  } }, '儲存');

  const sheet = openSheet({
    title: '信用卡設定', dismissable: false,
    body: h('div', null, banner, groupDatalist,
      h('div', { class: 'notice', style: { marginBottom: '12px' } }, `帳戶：${account.name}`),
      fld('statementDay', '結帳日', numInput('statementDay', '1～31'), '每個月幾號結算這一期帳單'),
      fld('dueDay', '繳款截止日', numInput('dueDay', '1～31'), '結帳日之後，帳單最晚繳款日'),
      fld('limit', '額度（選填）', numInput('limit'), '這張卡的額度；如果跟其他卡共用額度，這裡請填「共用的總額度」'),
      fld('limitGroup', '額度群組（選填）', groupInput, '同一群組的卡片會共用這個額度，可用額度＝總額度－群組內所有卡片欠款加總'),
      fld('payAccountId', '預設繳款帳戶（選填）', payAcctSel),
      fld('postDelayDays', '通常刷卡後幾天請款（選填）', numInput('postDelayDays', '例如 2；不知道就留空'), '快結帳時記帳，系統會依這個天數預估入帳日，自動判斷這筆會列入這期還是下期帳單（記帳時仍可改）'),
      fld('note', '備註（選填）', noteInput)),
    footer: [h('button', { class: 'btn', type: 'button', onclick: () => sheet.close() }, '取消'), save],
  });
  return sheet;
}

// ---------- 貸款設定 ----------
export function openLoanSettingsForm({ account, loan, onDone } = {}) {
  const editing = !!loan;
  const f = loan ? { ...loan } : { principal: '', rate: '', terms: '', startDate: new Date().toISOString().slice(0, 10), payDay: '15', method: LOAN_METHODS[0], payAccountId: '', payment: '', openTerm: '', openBalance: '', interestBasis: '按月' };
  Object.keys(f).forEach((k) => { if (f[k] === null || f[k] === undefined) f[k] = ''; else f[k] = String(f[k]); });
  const { banner, fld, showErr, clearErr } = fieldHelpers();

  const numInput = (key, placeholder) => h('input', { type: 'text', inputmode: 'decimal', value: f[key], placeholder, oninput: (e) => { f[key] = e.target.value; } });
  const dateInput = h('input', { type: 'date', value: f.startDate, onchange: (e) => { f.startDate = e.target.value; } });
  const methodSel = h('select', { onchange: (e) => { f.method = e.target.value; } }, LOAN_METHODS.map((m) => h('option', { value: m, selected: m === f.method }, m)));
  const payAcctSel = h('select', { onchange: (e) => { f.payAccountId = e.target.value; } },
    [h('option', { value: '' }, '（不指定）')].concat(cashAccounts(account.id).map((a) => h('option', { value: a.id, selected: a.id === f.payAccountId }, a.name))));

  const save = h('button', { class: 'btn btn-primary', type: 'button', 'data-testid': 'loan-save', onclick: async (e) => {
    clearErr();
    if (editing) {
      const ok = await confirmDialog({ title: '修改貸款設定', message: '修改貸款金額、利率、期數或起貸日會重新計算整份攤還表，之前記錄的還款交易不會自動調整，請自行確認。', confirmText: '仍要儲存' });
      if (!ok) return;
    }
    await withBusy(e.currentTarget, async () => {
      try {
        const r = await api.call('upsertLoanSettings', { loan: { accountId: account.id, principal: f.principal, rate: f.rate, terms: f.terms, startDate: f.startDate, payDay: f.payDay, method: f.method, payAccountId: f.payAccountId, payment: f.payment, openTerm: f.openTerm, openBalance: f.openBalance, interestBasis: f.interestBasis } });
        sheet.close();
        mergeRow('loanSettings', 'accountId', r.loan); refreshInBackground();
        if (onDone) await onDone();
        toast('已儲存貸款設定');
      } catch (err) {
        if (err.code === 'VALIDATION' && err.details && err.details.errors) err.details.errors.forEach((x) => showErr(x.field, x.message));
        else { banner.style.display = ''; mount(banner, errorText(err)); }
      }
    });
  } }, '儲存');

  const sheet = openSheet({
    title: '貸款設定', dismissable: false,
    body: h('div', null, banner,
      h('div', { class: 'notice', style: { marginBottom: '12px' } }, `帳戶：${account.name}`),
      fld('principal', '貸款金額', numInput('principal')),
      fld('rate', '年利率（%）', numInput('rate', '例如 2.1')),
      fld('terms', '期數（月）', numInput('terms', '例如 240')),
      fld('startDate', '起貸日', dateInput),
      fld('payDay', '每月還款日', numInput('payDay', '1～31')),
      fld('method', '還款方式', methodSel),
      fld('interestBasis', '計息方式', basisSel, '看銀行的還款明細：每期利息會因為那個月 30 或 31 天而不同，就選「按日」（多數信貸是這樣）；每期利息只跟餘額有關就選「按月」'),
      fld('payment', '每期還款金額（選填）', numInput('payment', '例如 10606'), '銀行每月固定扣款的金額。填了就照這個金額攤還，最後一期再補差額；留空就依利率自動計算（只適用本息平均攤還）'),
      fld('payAccountId', '預設扣款帳戶（選填）', payAcctSel),
      fld('openTerm', '開帳前已繳期數（選填）', numInput('openTerm', '例如 36'), '貸款繳到一半才開始記帳時填：已經繳了幾期。期別會跟銀行一樣（例如從第 37 期開始）'),
      fld('openBalance', '開帳時剩餘本金（選填）', numInput('openBalance', '例如 478272'), '跟上一欄一起填：繳完那幾期之後銀行顯示的剩餘本金。之後各期從這個金額開始攤還')),
    footer: [h('button', { class: 'btn', type: 'button', onclick: () => sheet.close() }, '取消'), save],
  });
  return sheet;
}

// ---------- 信用卡帳單 ----------
export function openCardStatement(account) {
  const body = h('div', null, loading());
  const sheet = openSheet({ title: `${account.name}　帳單`, body });
  // 本機快取先畫（上次看過的帳單），背景再更新
  cachedRead('getCardStatement', { accountId: account.id }, { onData: (st) => { if (body.isConnected) render(st); }, onError: (e, meta) => { if (!meta.hadData) fail(e); } });
  function render(s) {
    clear(body);
    // 額度群組：同群組的卡片視為銀行合併成一張帳單（同結帳日／繳款日、一個總金額），
    // 所以本期消費／目前總欠款／上期帳單待繳／可用額度都是「整組加總」，不是只看這張卡自己的交易。
    const suffix = s.sharedLimit ? `（「${s.cardSettings.limitGroup}」合併帳單）` : '';
    const rows = [
      [`本期消費${suffix}`, money(s.currentSpend, s.symbol)],
      [`目前總欠款${suffix}`, money(s.currentlyOwed, s.symbol)],
      [`上期帳單待繳${suffix}`, money(s.statementAmountDue, s.symbol)],
      ['繳款截止日', s.dueDate || '—'],
      [`可用額度${suffix}`, s.availableCredit === null ? '未設定額度' : money(s.availableCredit, s.symbol)],
    ];
    if (s.installmentRemaining > 0) rows.push(['分期未出帳', `${money(s.installmentRemaining, s.symbol)}（之後各期，已含在總欠款）`]);
    const groupBlock = s.sharedLimit ? h('div', { class: 'notice', style: { marginTop: '12px' } },
      h('div', { class: 't', style: { marginBottom: '6px' } }, `額度群組「${s.cardSettings.limitGroup}」共 ${s.groupMembers.length} 張卡合併帳單，共用總額度 ${money(s.limit, s.symbol)}`),
      s.groupLimitMismatch ? h('div', { class: 'muted small', style: { marginBottom: '6px', color: 'var(--bad)' } }, '這個群組裡的卡片，額度欄位填的數字不一致，目前是用這張卡自己填的數字去算，建議把群組內每張卡的額度都改成同一個總額度') : null,
      s.groupDateMismatch ? h('div', { class: 'muted small', style: { marginBottom: '6px', color: 'var(--bad)' } }, '這個群組裡的卡片，結帳日或繳款日填的不一樣，以上合併帳單的數字是用這張卡自己的結帳日／繳款日去算，建議把群組內每張卡的結帳日與繳款日都改成一致') : null,
      h('div', { class: 'muted small', style: { marginBottom: '4px' } }, '這期各卡刷了多少：'),
      h('ul', { class: 'list small' }, s.groupMembers.map((m) => h('li', null, `${m.name}：${money(m.currentSpend, m.symbol)}`)))) : null;
    mount(body,
      s.overdue ? h('div', { class: 'notice bad', style: { marginBottom: '12px' } }, '這期帳單已逾期，請盡快繳款') : null,
      nearCloseNotice(s),
      h('dl', { class: 'kv' }, rows.map(([k, v]) => [h('dt', null, k), h('dd', null, v)])),
      groupBlock,
      installmentListBlock(s.installments),
      h('div', { class: 'row-flex wrap', style: { marginTop: '16px' } },
        h('button', { class: 'btn btn-sm', 'data-testid': 'statement-recon', onclick: () => { sheet.close(); setTimeout(() => openCardRecon(account.id), 0); } }, '對帳'),
        h('button', { class: 'btn btn-sm', onclick: () => { sheet.close(); setTimeout(() => openCardSettingsForm({ account, card: s.cardSettings }), 0); } }, '設定信用卡')));
  }
  function fail(e) {
    clear(body); mount(body, h('div', { class: 'notice bad' }, errorText(e)),
      h('div', { class: 'row-flex wrap', style: { marginTop: '16px' } },
        h('button', { class: 'btn btn-sm btn-primary', onclick: () => { sheet.close(); setTimeout(() => openCardSettingsForm({ account }), 0); } }, '設定信用卡')));
  }
}

// ---------- 貸款排程與還款 ----------
function scheduleRow(r, currentPeriod) {
  const isCurrent = currentPeriod && r.period === currentPeriod.period;
  return h('li', null, h('div', { class: 'item' },
    h('div', { class: 'grow' }, h('div', { class: 't' }, `第 ${r.period} 期　${r.date}`, isCurrent ? h('span', { class: 'badge', style: { marginLeft: '6px' } }, '本期') : null),
      h('div', { class: 's' }, `本金 ${money(r.principal, r.symbol)}　利息 ${money(r.interest, r.symbol)}`)),
    h('div', { class: 'amt' }, money(r.payment, r.symbol))));
}

export function openLoanDetail(account) {
  const body = h('div', null, loading());
  const sheet = openSheet({ title: `${account.name}　還款明細`, body });
  load();
  function load(force) {
    // 本機快取先畫，背景再更新；剛記完還款要強制重抓
    const c = cachedRead('getLoanSchedule', { accountId: account.id }, { force, onData: (r) => { if (body.isConnected) render(r); }, onError: (e, meta) => { if (!meta.hadData) fail(e); } });
    if (c.data === null || force) { clear(body); mount(body, loading()); }
  }
  function render(r) {
      clear(body);
      const sym = r.symbol;
      r.schedule.forEach((row) => { row.symbol = sym; });
      const sum = r.summary;
      const rows = [
        ['還款方式', r.loanSettings.method],
        ['已繳期數', `${sum.paidCount} / ${sum.terms}`],
        ['預估總利息', money(sum.totalInterest, sym)],
      ];
      if (!sum.settled) {
        rows.splice(2, 0, ['本期應繳', `第 ${sum.currentPeriod.period} 期　${sum.currentPeriod.date}　${money(sum.currentPeriod.payment, sym)}`]);
      }
      mount(body,
        sum.settled ? h('div', { class: 'notice', style: { marginBottom: '12px' } }, '這筆貸款已經繳清') : null,
        h('dl', { class: 'kv' }, rows.map(([k, v]) => [h('dt', null, k), h('dd', null, v)])),
        h('div', { class: 'row-flex wrap', style: { margin: '16px 0' } },
          !sum.settled ? h('button', { class: 'btn btn-sm btn-primary', 'data-testid': 'loan-pay', onclick: (e) => payCurrent(e, r, sum) }, '記一筆還款') : null,
          h('button', { class: 'btn btn-sm', onclick: () => { sheet.close(); setTimeout(() => openLoanSettingsForm({ account, loan: r.loanSettings }), 0); } }, '設定貸款')),
        h('div', { class: 'day-head' }, h('span', null, '攤還表')),
        h('ul', { class: 'list' }, r.schedule.map((row) => scheduleRow(row, sum.settled ? null : sum.currentPeriod))));
  }
  function fail(e) {
    clear(body); mount(body, h('div', { class: 'notice bad' }, errorText(e)),
      h('div', { class: 'row-flex wrap', style: { marginTop: '16px' } },
        h('button', { class: 'btn btn-sm btn-primary', onclick: () => { sheet.close(); setTimeout(() => openLoanSettingsForm({ account }), 0); } }, '設定貸款')));
  }
  async function payCurrent(e, r, sum) {
    const fromAccount = r.loanSettings.payAccountId || (cashAccounts(account.id)[0] && cashAccounts(account.id)[0].id);
    if (!fromAccount) { toast('請先在貸款設定裡指定扣款帳戶，或至少要有一個銀行／現金帳戶', { kind: 'bad' }); return; }
    const ok = await confirmDialog({ title: '記一筆還款', message: `第 ${sum.currentPeriod.period} 期，${money(sum.currentPeriod.payment, r.symbol)}，從「${(accountById(fromAccount) || {}).name || fromAccount}」扣款。` });
    if (!ok) return;
    await withBusy(e.currentTarget, async () => {
      try {
        await api.call('addLoanPayment', { accountId: account.id, fromAccount, requestId: api.newRequestId() });
        refreshInBackground();
        toast('已記錄還款');
        load(true);
      } catch (err) { toast(errorText(err), { kind: 'bad' }); }
    });
  }
}
