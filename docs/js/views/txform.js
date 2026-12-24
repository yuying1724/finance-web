import { h, mount } from '../dom.js';
import { icon } from '../icons.js';
import { state, accountById, balanceOf, instrumentBySymbol, brokerSettingsOf, suggestSettleDate } from '../store.js';
import * as api from '../api.js';
import { money, decimalsOf, categoryInfo, catIconStyle, sortCategories } from '../fmt.js';
import { openSheet, toast } from '../ui.js';
import { refresh, write, applyTxLocal } from '../data.js';
import { QUICK_TYPES, quickItems, openSaveQuick } from './quicktx.js';
import { openCategoryForm } from './categories.js';
import { installmentOf, installmentText } from './installments.js';

const last = { type: '支出', acct: '', acct2: '' };
const PRIMARY = ['支出', '收入', '轉帳', '換匯'];
const EXTRA = ['退款', '調整', '買入', '賣出', '股息', '股數調整'];
const EXTRA_LABEL = { 調整: '餘額調整（對帳）', 股數調整: '拆股／併股' };
const INVEST_TYPES = ['買入', '賣出', '股息', '股數調整'];

function parseAmount(s) {
  const t = String(s === null || s === undefined ? '' : s).replace(/[,\s]/g, '');
  if (t === '') return { empty: true };
  const n = Number(t);
  return Number.isFinite(n) ? { n } : { bad: true };
}

/** 把後端回報的欄位名稱換成畫面上的欄位 */
function uiField(type, serverField) {
  const twoSided = type === '轉帳' || type === '換匯';
  const sm = /^(split|pay)(\d+)/.exec(String(serverField || '')); // 拆帳的第幾行、混合付款的第幾個
  if (sm) return sm[1] + sm[2];
  if (serverField === 'splits') return 'splits';
  if (serverField === 'payments') return 'pays';
  if (type === '買入') {
    const m = { date: 'date', note: 'note', settleDate: 'settleDate', amount: 'gross', fee: 'fee', tax: 'tax',
      srcAccount: 'cashAcct', srcSymbol: 'cashSym', srcQty: 'cashQty', dstAccount: 'instAcct', dstSymbol: 'instSym', dstQty: 'instQty' };
    return m[serverField] || 'form';
  }
  if (type === '賣出') {
    const m = { date: 'date', note: 'note', settleDate: 'settleDate', amount: 'gross', fee: 'fee', tax: 'tax',
      srcAccount: 'instAcct', srcSymbol: 'instSym', srcQty: 'instQty', dstAccount: 'cashAcct', dstSymbol: 'cashSym', dstQty: 'cashQty' };
    return m[serverField] || 'form';
  }
  if (type === '股息') {
    const m = { date: 'date', note: 'note', amount: 'gross', fee: 'fee', tax: 'tax', relatedSymbol: 'relatedSymbol',
      dstAccount: 'cashAcct', dstSymbol: 'cashSym', dstQty: 'cashQty' };
    return m[serverField] || 'form';
  }
  if (type === '股數調整') {
    const m = { date: 'date', note: 'note', srcAccount: 'instAcct', srcSymbol: 'instSym', srcQty: 'instQty',
      dstAccount: 'instAcct', dstSymbol: 'instSym', dstQty: 'instQty' };
    return m[serverField] || 'form';
  }
  const map = {
    date: 'date', note: 'note', categoryId: 'cat', relatedTxId: 'related', type: 'type', terms: 'inst', remainderOn: 'inst',
    merchant: 'merchant', tags: 'tags', fxSymbol: 'fxQty', fxQty: 'fxQty', feeAmount: 'feeAmount', settleDate: 'postDate',
    srcAccount: 'acct', srcSymbol: 'sym', srcQty: 'amount',
    dstAccount: twoSided ? 'acct2' : 'acct', dstSymbol: twoSided ? (type === '換匯' ? 'sym2' : 'sym') : 'sym', dstQty: twoSided ? 'amount2' : 'amount',
  };
  return map[serverField] || 'form';
}

const ACCOUNT_TYPE_ORDER = ['信用卡', '銀行', '現金', '數位錢包', '點數', '證券', '加密交易所', '應收', '應付', '貸款'];
const ACCOUNT_TYPE_SHORT = { 數位錢包: '錢包', 加密交易所: '加密' };

export function openTxForm({ tx = null, preset = {}, onDone, draft = null, serverErrors = null } = {}) {
  const d = state.data;
  const editing = !!tx;
  const today = d.today;
  const requestId = api.newRequestId();
  const usedAccounts = editing ? [tx.srcAccount, tx.dstAccount].filter(Boolean) : [];
  const usedSymbols = editing ? [tx.srcSymbol, tx.dstSymbol].filter(Boolean) : [];
  const accounts = d.accounts.filter((a) => a.active || usedAccounts.includes(a.id));
  const symbols = d.instruments.filter((i) => i.active || usedSymbols.includes(i.symbol)).sort((a, b) => (a.type === '法幣' ? 0 : 1) - (b.type === '法幣' ? 0 : 1));
  const currencies = symbols.filter((i) => i.type === '法幣');
  const investSymbols = symbols.filter((i) => i.type !== '法幣');

  if (!accounts.length) { toast('請先到「帳戶」新增至少一個帳戶', { kind: 'bad' }); return; }

  let type = editing ? tx.type : preset.type || (d.enabledTxTypes.includes(last.type) ? last.type : '支出');
  const f = {
    date: editing ? tx.date : today, note: editing ? tx.note : '', categoryId: editing ? tx.categoryId : '',
    acct: '', sym: '', amount: '', acct2: '', sym2: '', amount2: '', side: 'dst', actual: '', related: preset.related || null,
    instAcct: '', instSym: '', instQty: '', cashAcct: '', cashSym: '', cashQty: '', gross: '', fee: '', tax: '',
    settleDate: '', settleTouched: false, relatedSymbol: '', adjSide: 'dst',
    merchant: editing ? (tx.merchant || '') : '', tags: editing ? (tx.tags || '') : '', fxSymbol: editing ? (tx.fxSymbol || '') : '', fxQty: editing && tx.fxQty ? String(tx.fxQty) : '',
    feeAmount: '', more: false, postDate: editing && (tx.type === '支出' || tx.type === '退款') ? (tx.settleDate || '') : '',
    instOn: false, instTerms: '6', instRemainder: '末期',
    closeChoice: editing && tx.settleDate && tx.settleDate !== tx.date ? 'custom' : '',
    splitOn: false, splits: [{ cat: '', amt: '', note: '' }, { cat: '', amt: '', note: '' }], // 拆帳：一次刷卡拆成好幾個分類（某行可以是「幫別人代墊」）
    payOn: false, pays: [{ acct: '', amt: '' }], // 混合付款：其他帳戶各付多少，主要付款帳戶付剩下的 // 快結帳提醒的選擇：this／next／custom／auto（依卡片設定預估）
  };

  const fmtNum = (n) => String(n);
  if (editing) {
    if (type === '支出') Object.assign(f, { acct: tx.srcAccount, sym: tx.srcSymbol, amount: fmtNum(tx.srcQty) });
    else if (type === '收入' || type === '退款') Object.assign(f, { acct: tx.dstAccount, sym: tx.dstSymbol, amount: fmtNum(tx.dstQty) });
    else if (type === '轉帳' || type === '換匯') Object.assign(f, { acct: tx.srcAccount, sym: tx.srcSymbol, amount: fmtNum(tx.srcQty), acct2: tx.dstAccount, sym2: tx.dstSymbol, amount2: fmtNum(tx.dstQty) });
    else if (type === '調整') Object.assign(f, { acct: tx.dstAccount || tx.srcAccount, sym: tx.dstSymbol || tx.srcSymbol, side: tx.dstAccount ? 'dst' : 'src', amount: fmtNum(tx.dstQty !== null && tx.dstAccount ? tx.dstQty : tx.srcQty) });
    else if (type === '買入') Object.assign(f, { cashAcct: tx.srcAccount, cashSym: tx.srcSymbol, cashQty: fmtNum(tx.srcQty), instAcct: tx.dstAccount, instSym: tx.dstSymbol, instQty: fmtNum(tx.dstQty), gross: fmtNum(tx.amount), fee: fmtNum(tx.fee || 0), tax: fmtNum(tx.tax || 0), settleDate: tx.settleDate || tx.date, settleTouched: true });
    else if (type === '賣出') Object.assign(f, { instAcct: tx.srcAccount, instSym: tx.srcSymbol, instQty: fmtNum(tx.srcQty), cashAcct: tx.dstAccount, cashSym: tx.dstSymbol, cashQty: fmtNum(tx.dstQty), gross: fmtNum(tx.amount), fee: fmtNum(tx.fee || 0), tax: fmtNum(tx.tax || 0), settleDate: tx.settleDate || tx.date, settleTouched: true });
    else if (type === '股息') Object.assign(f, { cashAcct: tx.dstAccount, cashSym: tx.dstSymbol, cashQty: fmtNum(tx.dstQty), gross: fmtNum(tx.amount || 0), fee: fmtNum(tx.fee || 0), tax: fmtNum(tx.tax || 0), relatedSymbol: tx.relatedSymbol });
    else if (type === '股數調整') Object.assign(f, { instAcct: tx.dstAccount || tx.srcAccount, instSym: tx.dstSymbol || tx.srcSymbol, adjSide: tx.dstAccount ? 'dst' : 'src', instQty: fmtNum(tx.dstAccount ? tx.dstQty : tx.srcQty) });
    f.related = null;
  } else if (preset.related) {
    const r = preset.related;
    Object.assign(f, { acct: r.srcAccount, sym: r.srcSymbol, amount: fmtNum(r.srcQty), categoryId: r.categoryId });
  }
  if (!editing && preset.acct && accounts.some((a) => a.id === preset.acct)) { f.acct = preset.acct; f.sym = accountById(preset.acct).defaultSymbol; f.acctTouched = true; }
  if (!editing && preset.acct2 && accounts.some((a) => a.id === preset.acct2)) { f.acct2 = preset.acct2; f.sym2 = accountById(preset.acct2).defaultSymbol; }
  if (!editing && preset.amount !== undefined && preset.amount !== '') { f.amount = String(preset.amount); f.amount2 = String(preset.amount); }
  if (!editing && preset.note) f.note = String(preset.note);
  if (!f.acct) {
    const remembered = accounts.find((a) => a.id === last.acct);
    const a = remembered || accounts[0];
    f.acct = a.id; f.sym = a.defaultSymbol;
  }
  if (!f.acct2) { const other = accounts.find((a) => a.id !== f.acct && a.id === last.acct2) || accounts.find((a) => a.id !== f.acct) || accounts[0]; f.acct2 = other.id; }
  if (!f.sym) f.sym = (accountById(f.acct) || {}).defaultSymbol || 'TWD';
  if (!f.sym2) f.sym2 = (currencies.find((c) => c.symbol !== f.sym) || currencies[0] || { symbol: 'TWD' }).symbol;
  if (!f.instAcct) { const a = accounts.find((a2) => a2.type === '證券' || a2.type === '加密交易所') || accounts[0]; f.instAcct = a.id; }
  if (!f.cashAcct) { const a = accounts.find((a2) => a2.id !== f.instAcct && (a2.type === '銀行' || a2.type === '數位錢包')) || accounts.find((a2) => a2.id !== f.instAcct) || accounts[0]; f.cashAcct = a.id; }
  if (!f.instSym && investSymbols.length) f.instSym = investSymbols[0].symbol;
  if (!f.cashSym) f.cashSym = (accountById(f.cashAcct) || {}).defaultSymbol || 'TWD';
  if (draft) { type = draft.type; Object.assign(f, draft.f); } // 儲存失敗後「重新編輯」：帶回剛才輸入的內容

  const bodyBox = h('div');
  const banner = h('div', { class: 'notice bad', role: 'alert', style: { display: 'none', marginBottom: '10px' } });
  const fieldEls = {};

  // ---------- 欄位元件 ----------
  function field(key, label, ...content) {
    const el = h('div', { class: 'field', dataset: { field: key } }, label ? h('span', { class: 'lbl' }, label) : null, ...content, h('div', { class: 'msg', style: { display: 'none' } }));
    fieldEls[key] = el;
    return el;
  }
  function setError(key, message) {
    const el = fieldEls[key] || fieldEls.form;
    if (!el) { banner.style.display = ''; mount(banner, message); return; }
    el.classList.add('err');
    const msg = el.querySelector('.msg');
    if (msg) { msg.style.display = ''; msg.textContent = message; }
    if (!el.__scrolled) { el.scrollIntoView({ block: 'center', behavior: 'smooth' }); el.__scrolled = true; }
  }
  function clearErrors() {
    banner.style.display = 'none';
    Object.values(fieldEls).forEach((el) => { el.classList.remove('err'); el.__scrolled = false; const m = el.querySelector('.msg'); if (m) m.style.display = 'none'; });
  }

  let wantFocus = true;
  // 帳戶選單：依類型分組；帳戶多的時候上面多一排「常用」（最近 120 天最常用的 4 個）和一排類型（點了只列那一類）
  const typeFilter = {};
  const usage = d.accountUsage || {};
  function accountSelect(key, label, accKey, symKey, changesSym = true, list) {
    const hint = h('div', { class: 'muted small', style: { marginTop: '3px' } });
    const paint = () => {
      if (type === '調整' && !editing) { hint.textContent = ''; return; }
      const bal = balanceOf(f[accKey], f[symKey]);
      const auto = accKey === 'acct' && f.acctAuto && f.acctAuto.id === f.acct ? `　已依「${f.acctAuto.merchant}」上次的付款帳戶自動帶入` : '';
      hint.textContent = f[accKey] ? `目前餘額 ${money(bal, f[symKey], { noMask: false })}${auto}` : '';
    };
    const opts = list || accounts;
    const choose = (id) => {
      f[accKey] = id; f[accKey + 'Touched'] = true;
      if (accKey === 'acct') f.acctAuto = null;
      const a = accountById(id);
      if (a && symKey && changesSym && !f[symKey + 'Touched']) { f[symKey] = a.defaultSymbol; }
      if (accKey === 'acct' && !editing) drawTypes(); // 選到證券帳戶時自動露出買入／賣出／股息
      draw();
    };
    const types = ACCOUNT_TYPE_ORDER.filter((t) => opts.some((a) => a.type === t)).concat([...new Set(opts.map((a) => a.type))].filter((t) => !ACCOUNT_TYPE_ORDER.includes(t)));
    const many = opts.length > 6 && types.length > 1;
    const filt = many && typeFilter[accKey] && types.includes(typeFilter[accKey]) ? typeFilter[accKey] : '';
    const optEl = (a) => h('option', { value: a.id, selected: a.id === f[accKey] }, a.name + (a.active ? '' : '（已停用）'));
    let options;
    if (filt) options = opts.filter((a) => a.type === filt || a.id === f[accKey]).map(optEl);
    else if (many) options = types.map((t) => h('optgroup', { label: t }, opts.filter((a) => a.type === t).map(optEl)));
    else options = opts.map(optEl);
    const sel = h('select', { 'aria-label': label, 'data-testid': 'acct-select-' + accKey, onchange: (e) => choose(e.target.value) }, options);
    let extra = null;
    if (many) {
      const top = opts.filter((a) => usage[a.id]).sort((a, b) => usage[b.id] - usage[a.id]).slice(0, 4);
      const quick = top.length >= 2 ? h('div', { class: 'chips', style: { gap: '6px', marginBottom: '6px', flexWrap: 'nowrap', overflowX: 'auto', paddingBottom: '2px' }, 'data-testid': 'acct-quick-' + accKey },
        h('span', { class: 'muted small', style: { alignSelf: 'center', flexShrink: 0 } }, '常用'),
        top.map((a) => h('button', { type: 'button', class: 'chip chip-sm' + (a.id === f[accKey] ? ' on' : ''), style: { flexShrink: 0, whiteSpace: 'nowrap' }, onclick: () => choose(a.id) }, a.name))) : null;
      const typeRow = h('div', { class: 'chips', style: { gap: '6px', marginBottom: '6px', flexWrap: 'nowrap', overflowX: 'auto', paddingBottom: '2px' }, 'data-testid': 'acct-types-' + accKey },
        [['', '全部']].concat(types.map((t) => [t, ACCOUNT_TYPE_SHORT[t] || t])).map(([t, txt]) => h('button', { type: 'button', class: 'chip chip-sm' + (filt === t ? ' on' : ''), style: { flexShrink: 0, whiteSpace: 'nowrap' }, 'data-type': t || 'all', onclick: () => {
          typeFilter[accKey] = t;
          const cur = accountById(f[accKey]);
          if (t && (!cur || cur.type !== t)) { // 換到這一類最常用的帳戶
            const pick = opts.filter((a) => a.type === t).sort((a, b) => (usage[b.id] || 0) - (usage[a.id] || 0))[0];
            if (pick) { choose(pick.id); return; }
          }
          draw();
        } }, txt)));
      extra = h('div', null, quick, typeRow);
    }
    paint();
    return field(key, label, extra, sel, hint);
  }

  function symbolSelect(symKey, list) {
    return h('select', { 'aria-label': '幣別', onchange: (e) => { f[symKey] = e.target.value; f[symKey + 'Touched'] = true; draw(); } },
      (list || symbols).map((i) => h('option', { value: i.symbol, selected: i.symbol === f[symKey] }, i.symbol)));
  }

  function amountField(key, label, amtKey, symKey, list, autofocus) {
    const input = h('input', { type: 'text', inputmode: 'decimal', class: 'amount-input', autocomplete: 'off', placeholder: '0', value: f[amtKey], 'aria-label': label,
      oninput: (e) => { f[amtKey] = e.target.value; paintRate(); if (f.splitOn) { const sm = bodyBox.querySelector('[data-testid=split-summary]'); if (sm && sm.__paint) sm.__paint(); } if (f.payOn) { const ps = bodyBox.querySelector('[data-testid=pay-summary]'); if (ps && ps.__paint) ps.__paint(); } } });
    if (autofocus && wantFocus && !editing) { wantFocus = false; setTimeout(() => input.focus(), 60); }
    const dec = decimalsOf(f[symKey]);
    return field(key, label, h('div', { class: 'two' }, input, symbolSelect(symKey, list)),
      h('div', { class: 'muted small', style: { marginTop: '3px' } }, dec === 0 ? `${f[symKey]} 不含小數` : `${f[symKey]} 最多 ${dec} 位小數`));
  }

  /** 投資用：一個純數字輸入（不含幣別選單，幣別/股數位數已經由旁邊的標的或帳戶選單決定） */
  function plainAmountField(key, label, valKey, decSym, placeholder, autofocus) {
    const dec = decimalsOf(decSym);
    const input = h('input', { type: 'text', inputmode: 'decimal', class: 'amount-input', autocomplete: 'off', placeholder: placeholder || '0', value: f[valKey], 'aria-label': label,
      oninput: (e) => { f[valKey] = e.target.value; paintImplied(); } });
    if (autofocus && wantFocus && !editing) { wantFocus = false; setTimeout(() => input.focus(), 60); }
    return field(key, label, input, h('div', { class: 'muted small', style: { marginTop: '3px' } }, dec === 0 ? `${decSym} 不含小數` : `${decSym} 最多 ${dec} 位小數`));
  }

  function dateField() {
    const input = h('input', { type: 'date', value: f.date, 'aria-label': '日期', onchange: (e) => { f.date = e.target.value; autoSettleDate(); paintClose(); } });
    const quick = h('div', { class: 'chips', style: { marginTop: '6px' } },
      [['今天', today], ['昨天', FinDates.addDays(today, -1)], ['前天', FinDates.addDays(today, -2)]].map(([t, v]) =>
        h('button', { type: 'button', class: 'chip', onclick: () => { f.date = v; input.value = v; autoSettleDate(); paintClose(); } }, t)));
    return field('date', '日期', input, quick);
  }
  const noteField = () => field('note', '備註（選填）', h('input', { type: 'text', maxlength: 500, value: f.note, placeholder: '例如：和同事聚餐', oninput: (e) => { f.note = e.target.value; } }));
  // 商家（自動完成用最近常用的商家）
  const merchantListId = 'merchant-list-' + requestId.slice(0, 8);
  const merchantField = () => field('merchant', '商家（選填）',
    h('input', { type: 'text', maxlength: 40, value: f.merchant, list: merchantListId, placeholder: '例如：全聯、Uber Eats', 'aria-label': '商家', oninput: (e) => { f.merchant = e.target.value; }, onchange: (e) => autoAccountFromMerchant(e.target.value) }),
    h('datalist', { id: merchantListId }, (d.merchants || []).map((m) => h('option', { value: m }))));
  // 填了商家：還沒手動選過付款帳戶的話，自動換成上次在這個商家付款用的帳戶（支出、新增時）
  function autoAccountFromMerchant(v) {
    if (editing || type !== '支出' || f.acctTouched) return;
    const m = String(v || '').trim();
    const id = (d.merchantAccounts || {})[m];
    const a = id && accounts.find((x) => x.id === id && x.active);
    if (!a || a.id === f.acct) return;
    f.acct = a.id;
    if (!f.symTouched) f.sym = a.defaultSymbol;
    f.acctAuto = { id: a.id, merchant: m };
    draw();
  }
  // 「更多」：標籤、原幣金額（台幣帳戶刷外幣時保留原幣）
  const tagListId = 'tag-list-' + requestId.slice(0, 8);
  function moreFields(withFx) {
    const withPost = type === '支出' || type === '退款';
    if (withPost && f.postDate) f.more = true; // 編輯時已經填過入帳日：直接展開讓人看到
    const box = h('div', { style: { display: f.more ? '' : 'none' } });
    const toggle = h('button', { type: 'button', class: 'chip', 'data-testid': 'tx-more', onclick: () => { f.more = !f.more; box.style.display = f.more ? '' : 'none'; toggle.textContent = f.more ? '收起' : '更多（標籤' + (withFx ? '、外幣金額' : '') + (withPost ? '、入帳日' : '') + '）'; } }, f.more ? '收起' : '更多（標籤' + (withFx ? '、外幣金額' : '') + (withPost ? '、入帳日' : '') + '）');
    const tagInput = h('input', { type: 'text', maxlength: 160, value: f.tags, list: tagListId, placeholder: '用逗號分隔，例如：日本旅遊,公司報帳', 'aria-label': '標籤', oninput: (e) => { f.tags = e.target.value; } });
    box.appendChild(field('tags', '標籤（選填）', tagInput, h('datalist', { id: tagListId }, (d.tagList || []).map((m) => h('option', { value: m })))));
    if (withFx) {
      const fxSel = h('select', { 'aria-label': '原幣', onchange: (e) => { f.fxSymbol = e.target.value; } },
        h('option', { value: '', selected: !f.fxSymbol }, '（不填）'),
        currencies.map((c) => h('option', { value: c.symbol, selected: c.symbol === f.fxSymbol }, `${c.symbol} ${c.name}`)));
      const fxInput = h('input', { type: 'text', inputmode: 'decimal', value: f.fxQty, placeholder: '例如 12000', 'aria-label': '原幣金額', oninput: (e) => { f.fxQty = e.target.value; } });
      box.appendChild(field('fxQty', '原幣金額（選填，刷外幣時記錄原幣）', h('div', { class: 'two' }, fxInput, fxSel),
        h('div', { class: 'muted small', style: { marginTop: '3px' } }, '上面的「金額」仍填帳戶幣別的實際扣款金額；這裡只是保留當時的外幣金額供查閱')));
    }
    if (withPost) {
      // 信用卡「入帳日」（選填）：銀行請款入帳那天。結帳日前刷、隔幾天才入帳的消費，銀行會列入下一期帳單；填了系統就照入帳日算帳單
      const postInput = h('input', { type: 'date', value: f.postDate, 'aria-label': '信用卡入帳日', onchange: (e) => { f.postDate = e.target.value; f.closeChoice = f.postDate ? 'custom' : ''; paintClose(); } });
      postInputRef = postInput; moreRef = { box, toggle };
      box.appendChild(field('postDate', '信用卡入帳日（選填）', postInput,
        h('div', { class: 'muted small', style: { marginTop: '3px' } }, '銀行帳單上的「入帳日」。只有結帳日前幾天刷的卡才需要填，填了帳單期別就會跟銀行一樣；不是信用卡不用填')));
    }
    return h('div', { style: { margin: '4px 0 12px' } }, toggle, box);
  }
  // 快結帳提醒：用信用卡記支出、離結帳日只剩 3 天內（含當天）時，問這筆是「這期」還是「下期」才請款，一鍵填好入帳日
  const CLOSE_PROMPT_DAYS = 3;
  let postInputRef = null, moreRef = null;
  const closeBox = h('div', { 'data-testid': 'close-prompt' });
  function statementCloseFor(day, date) {
    const lastDay = (ym) => FinDates.monthRange(ym).to;
    const at = (ym) => { const end = lastDay(ym); const dd = String(Math.min(Number(day), Number(end.slice(8, 10)))).padStart(2, '0'); return ym + '-' + dd; };
    let close = at(date.slice(0, 7));
    if (date > close) close = at(FinDates.addMonths(date.slice(0, 7), 1));
    return close;
  }
  const mmddOf = (d) => `${Number(d.slice(5, 7))}/${Number(d.slice(8, 10))}`;
  function setPostDate(v, choice) {
    f.postDate = v; f.closeChoice = choice;
    if (postInputRef) postInputRef.value = v;
    paintClose();
  }
  function clearAuto() { if (f.closeChoice === 'auto') { f.postDate = ''; f.closeChoice = ''; if (postInputRef) postInputRef.value = ''; } }
  function paintClose() {
    mount(closeBox);
    closeBox.style.display = 'none';
    const hide = () => { clearAuto(); };
    if (type !== '支出' || f.instOn) return hide();
    const a = accountById(f.acct);
    if (!a || a.type !== '信用卡') return hide();
    const cs = (d.cardSettings || []).find((c) => c.accountId === a.id);
    if (!cs || !cs.statementDay || !FinDates.isValid(f.date)) return hide();
    const close = statementCloseFor(cs.statementDay, f.date);
    const left = Math.round((Date.parse(close) - Date.parse(f.date)) / 86400000);
    if (left < 0 || left > CLOSE_PROMPT_DAYS) return hide();
    const next = FinDates.addDays(close, 1);
    const when = left === 0 ? '今天就是結帳日' : `${mmddOf(close)} 結帳（還有 ${left} 天）`;
    // 卡片設定了「通常幾天後請款」：新增時先依天數預估（使用者還沒自己選、也沒填入帳日才帶）
    const delay = cs.postDelayDays === null || cs.postDelayDays === undefined || cs.postDelayDays === '' ? null : Number(cs.postDelayDays);
    if (!editing && delay !== null && isFinite(delay) && (!f.closeChoice || f.closeChoice === 'auto')) {
      const est = FinDates.addDays(f.date, delay);
      if (est > close) { f.postDate = est; f.closeChoice = 'auto'; } else if (f.closeChoice === 'auto' || !f.postDate) { f.postDate = ''; f.closeChoice = 'auto'; }
      if (postInputRef) postInputRef.value = f.postDate;
    }
    const chip = (label, on, fn, tid) => h('button', { type: 'button', class: 'chip chip-sm' + (on ? ' on' : ''), 'data-testid': tid, onclick: fn }, label);
    const status = f.closeChoice === 'auto' ? (f.postDate ? `依卡片設定（刷卡後 ${delay} 天請款），預估 ${mmddOf(f.postDate)} 入帳，會列入下一期帳單` : `依卡片設定（刷卡後 ${delay} 天請款），會在結帳日前入帳，列入這一期帳單`)
      : f.closeChoice === 'next' ? `入帳日 ${mmddOf(f.postDate)}，會列入下一期帳單`
      : f.closeChoice === 'this' ? '列入這一期帳單'
        : f.closeChoice === 'custom' && f.postDate ? `入帳日 ${mmddOf(f.postDate)}${f.postDate > close ? '，會列入下一期帳單' : '，列入這一期帳單'}` : '';
    closeBox.style.display = '';
    mount(closeBox, h('div', { class: 'notice', style: { marginBottom: '12px', display: 'block' } },
      h('div', null, `這張卡${when}。結帳日前刷的消費，銀行常常隔幾天才請款，會列到下一期帳單。這筆是？`),
      h('div', { class: 'chips', style: { marginTop: '8px', gap: '6px' } },
        chip('這期請款', f.closeChoice === 'this' || (f.closeChoice === 'auto' && !f.postDate), () => setPostDate('', 'this'), 'close-this'),
        chip('下期請款', f.closeChoice === 'next' || (f.closeChoice === 'auto' && !!f.postDate), () => setPostDate(f.closeChoice === 'auto' && f.postDate ? f.postDate : next, 'next'), 'close-next'),
        chip('自己選入帳日', f.closeChoice === 'custom', () => {
          f.closeChoice = 'custom';
          if (moreRef && !f.more) moreRef.toggle.click();
          if (postInputRef) setTimeout(() => { postInputRef.focus(); if (postInputRef.showPicker) try { postInputRef.showPicker(); } catch (e) { /* 有些瀏覽器不允許 */ } }, 50);
          paintClose();
        }, 'close-custom')),
      status ? h('div', { class: 'small', style: { marginTop: '6px' }, 'data-testid': 'close-status' }, status) : h('div', { class: 'muted small', style: { marginTop: '6px' } }, '不確定可以先不選，之後看到帳單再到「更多」補入帳日')));
  }

  // 拆帳：一次付款（同帳戶、同日期）拆成好幾個分類，例如好市多＝食材＋日用品。存成同一組的多筆支出，各行加起來要等於上面的金額。
  // 某一行可以選「幫別人代墊」（例如幫朋友或同事先付）：那行記成轉帳到「應收」帳戶，不算自己的支出，對方還錢時再從應收帳戶「收回」
  function splitField() {
    if (editing || type !== '支出') return null;
    const box = h('div', { style: { display: f.splitOn ? '' : 'none', marginTop: '8px' }, 'data-testid': 'split-box' });
    /** 每次畫的時候才讀：中途新增的分類、背景更新後的分類都選得到 */
    const catOptions = () => {
      const all = state.data.categories, cats = [];
      sortCategories(all.filter((c) => !c.parentId && c.type === '支出' && c.active)).forEach((p) => {
        cats.push({ id: p.id, label: p.name });
        sortCategories(all.filter((c) => c.parentId === p.id && c.active)).forEach((k) => cats.push({ id: k.id, label: `${p.name} › ${k.name}` }));
      });
      return cats;
    };
    const advs = d.accounts.filter((a) => a.type === '應收' && a.active && a.defaultSymbol === f.sym).map((a) => ({ id: 'adv:' + a.id, label: `幫別人代墊 → ${a.name}` }));
    // 新增代墊帳戶：沒有任何應收帳戶時就叫「幫別人代墊」（第一次存會自動建立，名稱預設「代墊款」可以改）
    advs.push({ id: 'adv:__new__', label: advs.length ? '幫別人代墊 → 新增一個代墊帳戶' : '幫別人代墊' });
    const hasDefault = d.accounts.some((a) => a.name === '代墊款');
    const summary = h('div', { class: 'small', style: { marginTop: '6px' }, 'data-testid': 'split-summary' });
    const dec = () => decimalsOf(f.sym);
    const units = (v) => { const a = parseAmount(v); return a.empty || a.bad ? 0 : Math.round(a.n * Math.pow(10, dec())); };
    const fromUnits = (u) => FinMoney.fromUnits(u, dec());
    summary.__paint = () => paintSummary();
    const paintSummary = () => {
      const total = units(f.amount), used = f.splits.reduce((sum, x) => sum + units(x.amt), 0);
      const left = total - used;
      const advUsed = f.splits.reduce((sum, x) => sum + (String(x.cat).startsWith('adv:') ? units(x.amt) : 0), 0);
      summary.textContent = !total ? '先在上面填總金額' : left === 0 ? `已分完：${f.splits.length} 行，合計 ${money(fromUnits(used), f.sym, { noMask: true })}${advUsed ? `（自己 ${money(fromUnits(used - advUsed), f.sym, { noMask: true })}，代墊 ${money(fromUnits(advUsed), f.sym, { noMask: true })}）` : ''}`
        : left > 0 ? `還沒分配 ${money(fromUnits(left), f.sym, { noMask: true })}` : `多分了 ${money(fromUnits(-left), f.sym, { noMask: true })}`;
      summary.style.color = total && left !== 0 ? 'var(--bad)' : '';
    };
    const paintLines = () => {
      const cats = catOptions();
      mount(box, f.splits.map((ln, i) => {
        const sel = h('select', { 'aria-label': `第 ${i + 1} 行分類`, 'data-testid': 'split-cat', onchange: (e) => {
          if (e.target.value === '__newcat__') { e.target.value = ln.cat; openCategoryForm({ type: '支出', onDone: (c) => { if (c) ln.cat = c.id; paintLines(); } }); return; }
          const was = String(ln.cat).startsWith('adv:'); ln.cat = e.target.value; if (was !== ln.cat.startsWith('adv:')) paintLines(); else paintSummary(); } },
          [h('option', { value: '' }, '選分類')].concat(cats.map((c) => h('option', { value: c.id, selected: c.id === ln.cat }, c.label)),
            advs.length ? [h('optgroup', { label: '不是自己的消費' }, advs.map((c) => h('option', { value: c.id, selected: c.id === ln.cat }, c.label)))] : [], h('option', { value: '__newcat__' }, '＋ 新增分類…')));
        const amt = h('input', { type: 'text', inputmode: 'decimal', value: ln.amt, placeholder: '金額', 'aria-label': `第 ${i + 1} 行金額`, 'data-testid': 'split-amt', style: { maxWidth: '110px' }, oninput: (e) => { ln.amt = e.target.value; paintSummary(); } });
        const rest = h('button', { type: 'button', class: 'chip chip-sm', title: '填入還沒分配的金額', 'data-testid': 'split-rest', onclick: () => {
          const total = units(f.amount), others = f.splits.reduce((sum, x, j) => sum + (j === i ? 0 : units(x.amt)), 0);
          if (total - others > 0) { ln.amt = String(fromUnits(total - others)); amt.value = ln.amt; paintSummary(); }
        } }, '剩下的');
        const del = f.splits.length > 2 ? h('button', { type: 'button', class: 'icon-btn', 'aria-label': `刪除第 ${i + 1} 行`, onclick: () => { f.splits.splice(i, 1); paintLines(); } }, icon('x')) : null;
        const isAdv = String(ln.cat).startsWith('adv:');
        if (ln.cat === 'adv:__new__' && ln.newName === undefined) ln.newName = hasDefault ? '' : '代墊款';
        const newAcct = ln.cat === 'adv:__new__' ? h('div', { style: { marginTop: '6px' } },
          h('input', { type: 'text', value: ln.newName || '', maxlength: 30, placeholder: '代墊帳戶名稱，例如：代墊款、代墊-朋友', 'aria-label': `第 ${i + 1} 行代墊帳戶名稱`, 'data-testid': 'split-newacct', oninput: (e) => { ln.newName = e.target.value; } }),
          h('div', { class: 'muted small', style: { marginTop: '2px' } }, '會建立這個「應收」帳戶，之後代墊直接選它；所有人共用一個也可以，用下面的「幫誰付」分辨')) : null;
        const who = isAdv ? h('input', { type: 'text', value: ln.note || '', maxlength: 200, placeholder: '幫誰付（選填，例如：小王 80、小李 120）', 'aria-label': `第 ${i + 1} 行幫誰付`, 'data-testid': 'split-who', style: { marginTop: '6px' }, oninput: (e) => { ln.note = e.target.value; } }) : null;
        return field('split' + i, '', h('div', { class: 'row-flex', style: { gap: '6px', alignItems: 'center' } }, h('div', { class: 'grow', style: { minWidth: 0 } }, sel), amt, rest, del), newAcct, who);
      }), f.splits.length < 10 ? h('button', { type: 'button', class: 'chip', 'data-testid': 'split-add', onclick: () => { f.splits.push({ cat: '', amt: '', note: '' }); paintLines(); } }, icon('plus'), '再加一行') : null, summary);
      paintSummary();
    };
    paintLines();
    const toggle = h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: f.splitOn, 'data-testid': 'split-toggle', onchange: (e) => { f.splitOn = e.target.checked; if (f.splitOn) f.instOn = false; draw(); } }),
      '拆帳：分成多個分類或幫別人代墊（例如好市多食材＋日用品、幫朋友先付）');
    return field('splits', '', toggle, box);
  }

  // 混合付款：同一筆消費有一部分用其他帳戶付（例如信用卡＋pandapay 餘額、LINE POINTS），主要付款帳戶付剩下的；可以跟拆帳一起用
  function payField() {
    if (editing || type !== '支出') return null;
    const main = accountById(f.acct);
    const eligible = accounts.filter((a) => a.active && a.id !== f.acct && a.defaultSymbol === f.sym && !['貸款', '應收', '應付'].includes(a.type));
    const box = h('div', { style: { display: f.payOn ? '' : 'none', marginTop: '8px' }, 'data-testid': 'pay-box' });
    const summary = h('div', { class: 'small', style: { marginTop: '6px' }, 'data-testid': 'pay-summary' });
    const dec = () => decimalsOf(f.sym);
    const units = (v) => { const x = parseAmount(v); return x.empty || x.bad ? 0 : Math.round(x.n * Math.pow(10, dec())); };
    const fromUnits = (u) => FinMoney.fromUnits(u, dec());
    const paintSummary = () => {
      const total = units(f.amount), others = f.pays.reduce((sum, x) => sum + (x.acct ? units(x.amt) : 0), 0);
      const left = total - others;
      summary.textContent = !total ? '先在上面填總金額' : left > 0 ? `「${main ? main.name : ''}」付剩下的 ${money(fromUnits(left), f.sym, { noMask: true })}` : '其他帳戶加起來要少於總金額';
      summary.style.color = total && left <= 0 ? 'var(--bad)' : '';
    };
    summary.__paint = paintSummary;
    const paintRows = () => {
      mount(box, f.pays.map((ln, i) => {
        if (ln.acct && !eligible.some((a) => a.id === ln.acct)) ln.acct = '';
        const amt = h('input', { type: 'text', inputmode: 'decimal', value: ln.amt, placeholder: '金額', 'aria-label': `其他付款第 ${i + 1} 個金額`, 'data-testid': 'pay-amt', style: { maxWidth: '100px' }, oninput: (e) => { ln.amt = e.target.value; paintSummary(); } });
        const sel = h('select', { 'aria-label': `其他付款第 ${i + 1} 個帳戶`, 'data-testid': 'pay-acct', onchange: (e) => { ln.acct = e.target.value; paintSummary(); } },
          [h('option', { value: '' }, '選帳戶')].concat(eligible.map((a) => h('option', { value: a.id, selected: a.id === ln.acct }, `${a.name}（${money(balanceOf(a.id, f.sym), f.sym, { noMask: true })}）`))));
        const all = h('button', { type: 'button', class: 'chip chip-sm', title: '填入這個帳戶的全部餘額（不超過還沒付的金額）', 'data-testid': 'pay-all', onclick: () => {
          if (!ln.acct) return;
          const bal = units(String(balanceOf(ln.acct, f.sym)));
          const total = units(f.amount), others = f.pays.reduce((sum, x, j) => sum + (j === i || !x.acct ? 0 : units(x.amt)), 0);
          const v = Math.min(bal, total - others - 1);
          if (v > 0) { ln.amt = String(fromUnits(v)); amt.value = ln.amt; paintSummary(); }
        } }, '用完餘額');
        const del = f.pays.length > 1 ? h('button', { type: 'button', class: 'icon-btn', 'aria-label': `刪除其他付款第 ${i + 1} 個`, onclick: () => { f.pays.splice(i, 1); paintRows(); } }, icon('x')) : null;
        return field('pay' + i, '', h('div', { class: 'row-flex', style: { gap: '6px', alignItems: 'center' } }, h('div', { class: 'grow', style: { minWidth: 0 } }, sel), amt, all, del));
      }), f.pays.length < 3 ? h('button', { type: 'button', class: 'chip', 'data-testid': 'pay-add', onclick: () => { f.pays.push({ acct: '', amt: '' }); paintRows(); } }, icon('plus'), '再加一個付款方式') : null, summary);
      paintSummary();
    };
    paintRows();
    const toggle = h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: f.payOn, 'data-testid': 'pay-toggle', onchange: (e) => { f.payOn = e.target.checked; if (f.payOn) f.instOn = false; draw(); } }),
      '混合付款（還有用其他帳戶付一部分，例如 pandapay 餘額、點數）');
    return field('pays', '', toggle, eligible.length ? box : h('div', { class: 'muted small', style: { display: f.payOn ? '' : 'none' } }, '沒有其他同幣別的帳戶可以選'));
  }

  // 分期付款（零利率）：付款帳戶是信用卡、新增時才出現。購買當下記全額，帳單每期只算一份（見 core/creditcard.js）
  function installmentField() {
    const a = accountById(f.acct);
    if (editing) {
      // 編輯時不在這裡改分期（期數、零頭、提前清償在交易詳情的按鈕調整），只顯示目前的分期設定；改金額或日期後各期會自動重算
      const inst = installmentOf(tx.id);
      if (!inst) return null;
      return field('inst', '', h('div', { class: 'notice', 'data-testid': 'inst-editing' },
        `這筆是分期：${installmentText(inst)}・零頭放${inst.remainderOn || '首期'}。存檔後分期設定不變（改了金額或日期，各期會自動重算）；要改零頭或提前清償，請在交易詳情按對應的按鈕。`));
    }
    if (!a || a.type !== '信用卡') return null;
    const hasSettings = (d.cardSettings || []).some((c) => c.accountId === a.id);
    const box = h('div', { style: { display: f.instOn ? '' : 'none', marginTop: '8px' } });
    const preview = h('div', { class: 'muted small', style: { marginTop: '4px' }, 'data-testid': 'inst-preview' });
    const paintPreview = () => {
      const amt = parseAmount(f.amount), n = Math.floor(Number(f.instTerms));
      if (!amt.n || !(n >= 2)) { preview.textContent = ''; return; }
      const dec = decimalsOf(f.sym), unit = Math.pow(10, dec), step = Math.pow(10, dec - FinMoney.billingDecimals(f.sym, dec)); // 台幣每期以整數元計（同 core/creditcard.js）
      const total = Math.round(amt.n * unit), base = Math.floor(total / n / step) * step, rem = total - base * n;
      const first = (f.instRemainder === '末期' ? base : base + rem) / unit, other = base / unit, last = (f.instRemainder === '末期' ? base + rem : base) / unit;
      preview.textContent = rem ? `每期 ${money(other, f.sym, { noMask: true })}，${f.instRemainder === '末期' ? '最後一期 ' + money(last, f.sym, { noMask: true }) : '第 1 期 ' + money(first, f.sym, { noMask: true })}（含零頭）；今天記全額，帳單每期只算一份`
        : `每期 ${money(other, f.sym, { noMask: true })}；今天記全額，帳單每期只算一份`;
    };
    const termsInput = h('input', { type: 'text', inputmode: 'numeric', value: f.instTerms, 'aria-label': '分期期數', style: { maxWidth: '90px' }, oninput: (e) => { f.instTerms = e.target.value; paintPreview(); } });
    const chips = h('div', { class: 'chips' }, [3, 6, 12, 24].map((n) => h('button', { type: 'button', class: 'chip', onclick: () => { f.instTerms = String(n); termsInput.value = String(n); paintPreview(); } }, `${n} 期`)));
    const remSel = h('select', { 'aria-label': '零頭', style: { maxWidth: '140px' }, onchange: (e) => { f.instRemainder = e.target.value; paintPreview(); } },
      ['首期', '末期'].map((v) => h('option', { value: v, selected: v === f.instRemainder }, `零頭放${v}`)));
    box.append(h('div', { class: 'row-flex wrap', style: { gap: '8px', alignItems: 'center' } }, termsInput, h('span', null, '期'), remSel), h('div', { style: { marginTop: '6px' } }, chips), preview);
    const toggle = h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: f.instOn, 'data-testid': 'inst-toggle', disabled: !hasSettings, onchange: (e) => { f.instOn = e.target.checked; if (f.instOn && f.payOn) { f.payOn = false; draw(); return; } box.style.display = f.instOn ? '' : 'none'; paintPreview(); paintClose(); } }),
      hasSettings ? '分期付款（零利率）' : '分期付款（這張卡要先設定結帳日／繳款日）');
    paintPreview();
    return field('inst', '', toggle, box);
  }
  // 編輯「同一組」裡的其中一筆（新增時一起建立的：轉帳＋手續費、混合付款、拆分、合併帳單繳卡費、貸款還款本金＋利息）：
  // 表單只改這一筆，所以列出同組的其他筆，提醒要改的話去改那幾筆
  const groupBox = h('div', { class: 'notice', 'data-testid': 'group-editing', style: { marginBottom: '12px' } }, '這筆是一組交易的其中一筆，讀取同組的其他筆…');
  if (editing && tx.groupId) {
    api.call('listTransactions', { filters: { groupId: tx.groupId, includeVoid: true }, limit: 50 }).then((r) => {
      const all = (r.items || []).filter((x) => x.status !== '作廢');
      const others = all.filter((x) => x.id !== tx.id);
      if (!others.length) { groupBox.remove(); return; }
      const acctName = (id) => (accountById(id) || {}).name || id || '';
      const isFee = (x) => x.type === '支出' && x.relatedTxId && x.relatedTxId === tx.groupId;
      const allTransfer = all.every((x) => x.type === '轉帳');
      const srcs = new Set(all.filter((x) => x.type === '支出').map((x) => x.srcAccount));
      const kind = all.some(isFee) ? (isFee(tx) ? '這筆是轉帳／換匯另外記的「手續費」' : '這筆轉帳／換匯新增時另外記了一筆手續費')
        : allTransfer && all.every((x) => (accountById(x.dstAccount) || {}).type === '信用卡') ? '這筆是「合併帳單繳卡費」拆成的其中一筆'
          : all.some((x) => /^貸款還款/.test(x.note || '')) ? '這筆是貸款還款（本金＋利息）的其中一筆'
            : srcs.size > 1 ? '這筆是「混合付款」的其中一筆'
              : '這筆是「拆分」的其中一筆';
      const line = (x) => {
        const amt = x.type === '轉帳' || x.type === '支出' || x.type === '換匯' ? money(x.srcQty, x.srcSymbol, { noMask: true }) : money(x.dstQty, x.dstSymbol, { noMask: true });
        const what = x.type === '支出' ? `${categoryInfo(x.categoryId).name}・${acctName(x.srcAccount)}` : x.type === '轉帳' ? `${acctName(x.srcAccount)} → ${acctName(x.dstAccount)}` : acctName(x.dstAccount || x.srcAccount);
        return h('li', null, `${x.type} ${amt}（${what}，${x.date}，${x.id}${x.status === '待確認' ? '，待確認' : ''}）`);
      };
      mount(groupBox, h('div', null, `${kind}，新增時一起建立了 ${all.length} 筆。這裡只會改這一筆，其他筆不會自動跟著改；要改的話請到交易清單點那一筆：`),
        h('ul', { style: { margin: '6px 0 0', paddingLeft: '18px' } }, others.map(line)));
    }).catch(() => { mount(groupBox, '這筆是一組交易的其中一筆（新增時一起建立的）。這裡只會改這一筆，其他筆不會自動跟著改。'); });
  }

  // 手續費（轉帳／換匯）：另外產生一筆同群組的「支出」（分類：手續費），從轉出帳戶扣
  const feeField = () => field('feeAmount', '手續費（選填）',
    h('input', { type: 'text', inputmode: 'decimal', value: f.feeAmount, placeholder: '例如 15，會另外記成一筆「手續費」支出', 'aria-label': '手續費', oninput: (e) => { f.feeAmount = e.target.value; } }));

  /** 交割日：依證券帳戶設定與休市日自動帶出，除非使用者手動改過就不再自動覆蓋 */
  const settleHint = h('div', { class: 'muted small', style: { marginTop: '3px' } });
  function autoSettleDate() {
    if (f.settleTouched) return;
    f.settleDate = suggestSettleDate(f.instAcct, f.date, type === '買入' ? 'buy' : 'sell');
    if (settleInputRef) settleInputRef.value = f.settleDate;
    settleHint.textContent = '已依證券帳戶設定與休市日自動帶出，可手動修改';
  }
  let settleInputRef = null;
  function settleDateField() {
    settleInputRef = h('input', { type: 'date', value: f.settleDate, 'aria-label': '交割日', onchange: (e) => { f.settleDate = e.target.value; f.settleTouched = true; } });
    autoSettleDate();
    return field('settleDate', '交割日', settleInputRef, settleHint);
  }

  function categoryField(catType) {
    const box = h('div');
    const addCat = (parentId) => openCategoryForm({ type: catType, parentId, onDone: (c) => { if (c) f.categoryId = c.id; paint(); } });
    const paint = () => {
      const all = state.data.categories; // 每次都讀最新的：中途新增的分類也要選得到
      const sel = f.categoryId ? all.find((c) => c.id === f.categoryId) : null;
      const selParent = sel ? (sel.parentId || sel.id) : '';
      const parents = sortCategories(all.filter((c) => !c.parentId && c.type === catType && (c.active || c.id === selParent)));
      const kids = selParent ? sortCategories(all.filter((c) => c.parentId === selParent && (c.active || c.id === f.categoryId))) : [];
      mount(box,
        h('div', { class: 'cat-grid' }, parents.map((p) => h('button', { type: 'button', class: p.id === selParent ? 'on' : '', 'data-cat': p.name, onclick: () => { f.categoryId = p.id; paint(); } },
          h('span', { class: 'e cat-ico', style: catIconStyle(p.color) }, icon(p.icon || 'dots')), h('span', null, p.name))),
          h('button', { type: 'button', 'data-testid': 'cat-add', onclick: () => addCat('') }, h('span', { class: 'e cat-ico', style: catIconStyle('') }, icon('plus')), h('span', null, '新增分類'))),
        selParent ? h('div', { class: 'chips', style: { marginTop: '10px' } },
          kids.length ? h('button', { type: 'button', class: 'chip' + (f.categoryId === selParent ? ' on' : ''), onclick: () => { f.categoryId = selParent; paint(); } }, '不細分') : null,
          kids.map((k) => h('button', { type: 'button', class: 'chip' + (k.id === f.categoryId ? ' on' : ''), 'data-cat': k.name, onclick: () => { f.categoryId = k.id; paint(); } }, k.name)),
          h('button', { type: 'button', class: 'chip', 'data-testid': 'cat-add-sub', onclick: () => addCat(selParent) }, icon('plus'), '子分類')) : null);
    };
    paint();
    return field('cat', '分類', box);
  }

  const rateBox = h('div', { class: 'muted small', style: { marginTop: '-4px', marginBottom: '10px' } });
  function paintRate() {
    if (type !== '換匯') return;
    const a = parseAmount(f.amount), b = parseAmount(f.amount2);
    if (!a.n || !b.n) { rateBox.textContent = ''; return; }
    const twd = f.sym === 'TWD' ? a.n : f.sym2 === 'TWD' ? b.n : null;
    if (twd !== null) {
      const fx = f.sym === 'TWD' ? b.n : a.n, fxSym = f.sym === 'TWD' ? f.sym2 : f.sym;
      rateBox.textContent = `匯率：1 ${fxSym} ≈ ${FinMoney.format(twd / fx, 3, { trim: true })} TWD`;
    } else rateBox.textContent = `匯率：1 ${f.sym} ≈ ${FinMoney.format(b.n / a.n, 4, { trim: true })} ${f.sym2}`;
  }

  const impliedBox = h('div', { class: 'muted small', style: { marginTop: '-4px', marginBottom: '10px' } });
  /** 買入／賣出：實付／實收金額 vs（成交金額+手續費+稅款）換算出的隱含匯率，只是給使用者參考，真正的合理性檢查在後端 */
  function paintImplied() {
    if (type !== '買入' && type !== '賣出') { impliedBox.textContent = ''; return; }
    const inst = instrumentBySymbol(f.instSym);
    if (!inst || inst.quote === f.cashSym) { impliedBox.textContent = ''; return; }
    const g = parseAmount(f.gross), fee = parseAmount(f.fee), cash = parseAmount(f.cashQty);
    if (!g.n || !cash.n) { impliedBox.textContent = ''; return; }
    const total = g.n + (fee.n || 0) + (parseAmount(f.tax).n || 0);
    if (!total) { impliedBox.textContent = ''; return; }
    impliedBox.textContent = `隱含匯率：1 ${inst.quote} ≈ ${FinMoney.format(cash.n / total, 4, { trim: true })} ${f.cashSym}`;
  }

  // ---------- 依類型畫出欄位 ----------
  function draw() {
    for (const k of Object.keys(fieldEls)) delete fieldEls[k];
    const parts = [];
    if (type === '支出') {
      parts.push(amountField('amount', f.splitOn || f.payOn ? '金額（這次消費的總額）' : '金額', 'amount', 'sym', null, true), accountSelect('acct', f.payOn ? '主要付款帳戶' : '付款帳戶', 'acct', 'sym'), closeBox,
        f.splitOn || f.payOn ? null : installmentField(), payField(), splitField(), f.splitOn ? null : categoryField('支出'), merchantField(), dateField(), noteField(), moreFields(true));
    } else if (type === '收入') {
      parts.push(amountField('amount', '金額', 'amount', 'sym', null, true), accountSelect('acct', '入帳帳戶', 'acct', 'sym'), categoryField('收入'), merchantField(), dateField(), noteField(), moreFields(true));
    } else if (type === '退款') {
      parts.push(f.related ? h('div', { class: 'notice', style: { marginBottom: '12px' } }, `退款給：${categoryInfo(f.related.categoryId).name} ${money(f.related.srcQty, f.related.srcSymbol, { noMask: true })}（${f.related.date}）`) : null,
        amountField('amount', '退款金額', 'amount', 'sym', null, true), accountSelect('acct', '退回到哪個帳戶', 'acct', 'sym'), categoryField('支出'), merchantField(), dateField(), noteField(), moreFields(true));
    } else if (type === '轉帳') {
      parts.push(!editing && preset.cardPay && preset.cardPay.accountIds.length > 1 ? h('div', { class: 'notice', style: { marginBottom: '12px' } }, `繳「${preset.cardPay.name}」合併帳單：會依各卡目前欠款自動分攤成多筆轉帳，各卡餘額各自歸零`) : null,
        amountField('amount', '金額', 'amount', 'sym', null, true), accountSelect('acct', '轉出帳戶', 'acct', 'sym'), accountSelect('acct2', '轉入帳戶', 'acct2', 'sym', false), editing ? null : feeField(), dateField(), noteField(), moreFields(false));
    } else if (type === '換匯') {
      parts.push(amountField('amount', '賣出（付出）', 'amount', 'sym', currencies, true), accountSelect('acct', '付款帳戶', 'acct', 'sym'),
        amountField('amount2', '買入（收到）', 'amount2', 'sym2', currencies), accountSelect('acct2', '入帳帳戶', 'acct2', 'sym2'), rateBox, editing ? null : feeField(), dateField(), noteField(), moreFields(false));
    } else if (type === '調整') {
      if (editing) {
        parts.push(field('side', '方向', h('div', { class: 'seg' }, [['dst', '調多（增加）'], ['src', '調少（減少）']].map(([v, t]) =>
          h('button', { type: 'button', class: f.side === v ? 'on' : '', onclick: () => { f.side = v; draw(); } }, t)))),
        amountField('amount', '調整金額', 'amount', 'sym'), accountSelect('acct', '帳戶', 'acct', 'sym'), dateField(), noteField());
      } else {
        const diffBox = h('div', { class: 'muted small', style: { marginTop: '3px' } });
        const paintDiff = () => {
          const a = parseAmount(f.actual);
          if (a.empty || a.bad) { diffBox.textContent = `目前系統餘額 ${money(balanceOf(f.acct, f.sym), f.sym, { noMask: false })}`; return; }
          const dec = decimalsOf(f.sym);
          const diff = FinMoney.toUnits(a.n, dec) - FinMoney.toUnits(balanceOf(f.acct, f.sym), dec);
          diffBox.textContent = `目前系統餘額 ${money(balanceOf(f.acct, f.sym), f.sym)}，` + (diff === 0 ? '與輸入相同，按儲存會記為「已對帳」' : `將調整 ${diff > 0 ? '+' : '-'}${FinMoney.format(FinMoney.fromUnits(Math.abs(diff), dec), dec, { trim: dec > 2, trimWhole: FinMoney.billingDecimals(f.sym, dec) < dec })} ${f.sym}`);
        };
        const input = h('input', { type: 'text', inputmode: 'decimal', class: 'amount-input', autocomplete: 'off', placeholder: '0', value: f.actual, 'aria-label': '實際餘額', oninput: (e) => { f.actual = e.target.value; paintDiff(); } });
        if (wantFocus) { wantFocus = false; setTimeout(() => input.focus(), 60); }
        paintDiff();
        parts.push(h('div', { class: 'notice', style: { marginBottom: '12px' } }, '對帳用：輸入帳戶「實際的餘額」，系統會自動補上差額。差額會記為「餘額調整」，不計入收入或支出。'),
          accountSelect('acct', '帳戶', 'acct', 'sym'),
          field('actual', '實際餘額', h('div', { class: 'two' }, input, symbolSelect('sym')), diffBox), dateField(), noteField());
      }
    } else if (type === '買入' || type === '賣出') {
      const isBuy = type === '買入';
      const instSel = h('select', { 'aria-label': '標的', onchange: (e) => { f.instSym = e.target.value; f.settleTouched = false; autoSettleDate(); draw(); } },
        investSymbols.map((i) => h('option', { value: i.symbol, selected: i.symbol === f.instSym }, `${i.symbol}　${i.name}`)));
      const quote = (instrumentBySymbol(f.instSym) || {}).quote || 'TWD';
      if (!f.cashSymTouched && f.cashSym !== quote && !editing) f.cashSym = quote;
      parts.push(
        field('instSym', '標的', instSel, investSymbols.length ? null : h('div', { class: 'notice bad', style: { marginTop: '6px' } }, '請先到「標的」新增股票／ETF／加密貨幣等投資標的')),
        accountSelect('instAcct', isBuy ? '證券帳戶（存入股票）' : '證券帳戶（賣出股票）', 'instAcct', null, false),
        plainAmountField('instQty', isBuy ? '成交股數' : '賣出股數', 'instQty', f.instSym, '0', true),
        plainAmountField('gross', '成交金額（' + quote + '）', 'gross', quote),
        plainAmountField('fee', '手續費（' + quote + '，選填）', 'fee', quote),
        plainAmountField('tax', '稅款（' + quote + '，選填）', 'tax', quote),
        accountSelect('cashAcct', isBuy ? '付款帳戶' : '收款帳戶', 'cashAcct', 'cashSym'),
        h('div', { class: 'field' }, h('span', { class: 'lbl' }, isBuy ? '實付幣別' : '實收幣別'), symbolSelect('cashSym', currencies)),
        plainAmountField('cashQty', isBuy ? '實付金額' : '實收金額', 'cashQty', f.cashSym),
        impliedBox,
        settleDateField(),
        dateField(), noteField(),
      );
    } else if (type === '股息') {
      const relSel = h('select', { 'aria-label': '關聯標的', onchange: (e) => { f.relatedSymbol = e.target.value; draw(); } },
        [h('option', { value: '' }, '請選擇')].concat(investSymbols.map((i) => h('option', { value: i.symbol, selected: i.symbol === f.relatedSymbol }, `${i.symbol}　${i.name}`))));
      if (!f.relatedSymbol && investSymbols.length) f.relatedSymbol = investSymbols[0].symbol;
      parts.push(
        field('relatedSymbol', '這筆股息屬於哪個標的', relSel),
        accountSelect('cashAcct', '入帳帳戶', 'cashAcct', 'cashSym'),
        h('div', { class: 'field' }, h('span', { class: 'lbl' }, '入帳幣別'), symbolSelect('cashSym', currencies)),
        plainAmountField('cashQty', '實收金額', 'cashQty', f.cashSym, '0', true),
        plainAmountField('gross', '稅前股息（選填）', 'gross', f.cashSym),
        plainAmountField('tax', '預扣稅（選填）', 'tax', f.cashSym),
        plainAmountField('fee', '手續費（選填）', 'fee', f.cashSym),
        dateField(), noteField(),
      );
    } else if (type === '股數調整') {
      parts.push(
        h('div', { class: 'notice', style: { marginBottom: '12px' } }, '用於拆股、併股、股票更名：只改變股數，投資成本不變。'),
        field('adjSide', '方向', h('div', { class: 'seg' }, [['dst', '增加（拆股、配股）'], ['src', '減少（併股）']].map(([v, t]) =>
          h('button', { type: 'button', class: f.adjSide === v ? 'on' : '', onclick: () => { f.adjSide = v; draw(); } }, t)))),
        field('instSym', '標的', h('select', { 'aria-label': '標的', onchange: (e) => { f.instSym = e.target.value; draw(); } },
          investSymbols.map((i) => h('option', { value: i.symbol, selected: i.symbol === f.instSym }, `${i.symbol}　${i.name}`)))),
        accountSelect('instAcct', '帳戶', 'instAcct', null, false),
        plainAmountField('instQty', f.adjSide === 'dst' ? '增加的股數' : '減少的股數', 'instQty', f.instSym, '0', true),
        dateField(), noteField(),
      );
    }
    paintClose(); // 快結帳提醒要等「更多」裡的入帳日欄位建好才畫
    if (editing && tx.groupId) parts.unshift(groupBox);
    mount(bodyBox, ...parts);
    if (typeof paintQuickSave === 'function') paintQuickSave();
    paintRate(); paintImplied();
  }

  // ---------- 送出 ----------
  function buildTx() {
    const base = { type, date: f.date, note: f.note.trim(), merchant: f.merchant.trim(), tags: f.tags.trim() };
    if (type === '支出' || type === '退款') {
      const isCard = (accountById(f.acct) || {}).type === '信用卡';
      if (isCard && f.postDate && f.postDate < f.date) return { error: { field: 'postDate', message: '入帳日不能早於消費日' } };
      base.settleDate = isCard && f.postDate && f.postDate !== f.date ? f.postDate : '';
    }
    if (f.fxSymbol || String(f.fxQty).trim() !== '') {
      const a = parseAmount(f.fxQty);
      if (!f.fxSymbol) return { error: { field: 'fxQty', message: '請選擇原幣幣別' } };
      if (a.empty || a.bad || !(a.n > 0)) return { error: { field: 'fxQty', message: '原幣金額必須是大於 0 的數字' } };
      base.fxSymbol = f.fxSymbol; base.fxQty = a.n;
    }
    if (!editing && type === '支出' && f.instOn && !f.payOn && (accountById(f.acct) || {}).type === '信用卡') {
      const n = Number(String(f.instTerms).trim());
      if (!(n >= 2 && n <= 60 && Math.floor(n) === n)) return { error: { field: 'inst', message: '分期期數請填 2～60 的整數' } };
      base.__inst = { terms: n, remainderOn: f.instRemainder };
    }
    if (!editing && (type === '轉帳' || type === '換匯') && String(f.feeAmount).trim() !== '') {
      const fa = parseAmount(f.feeAmount);
      if (fa.bad || !(fa.n >= 0)) return { error: { field: 'feeAmount', message: '手續費不是有效的數字' } };
      if (fa.n > 0) base.feeAmount = fa.n;
    }
    const amt = (key, label) => {
      const a = parseAmount(f[key]);
      if (a.empty) return { error: { field: key, message: `請輸入${label}` } };
      if (a.bad) return { error: { field: key, message: `${label}不是有效的數字` } };
      if (!(a.n > 0)) return { error: { field: key, message: `${label}必須大於 0` } };
      const symKey = key === 'amount2' ? 'sym2' : 'sym';
      if (!FinMoney.fitsDecimals(a.n, decimalsOf(f[symKey]))) return { error: { field: key, message: `${f[symKey]} 最多 ${decimalsOf(f[symKey])} 位小數` } };
      return { n: a.n };
    };
    const invAmt = (key, label, decSym, zeroOk = false) => {
      const a = parseAmount(f[key]);
      if (a.empty) return { error: { field: key, message: `請輸入${label}` } };
      if (a.bad) return { error: { field: key, message: `${label}不是有效的數字` } };
      if (zeroOk && a.n < 0) return { error: { field: key, message: `${label}不能是負數` } };
      if (!zeroOk && !(a.n > 0)) return { error: { field: key, message: `${label}必須大於 0` } };
      if (!FinMoney.fitsDecimals(a.n, decimalsOf(decSym))) return { error: { field: key, message: `${decSym} 最多 ${decimalsOf(decSym)} 位小數` } };
      return { n: a.n };
    };
    // 選填的金額（手續費、稅款、預扣稅、稅前股息）：0 跟空白都代表沒有，負數才擋（跟後端 core/validate.js 的 checkMoney 一致）
    const invAmtOpt = (key, label, decSym) => {
      if (String(f[key]).trim() === '') return { n: undefined };
      return invAmt(key, label, decSym, true);
    };
    if (!FinDates.isValid(f.date)) return { error: { field: 'date', message: '請選擇日期' } };
    if (type === '支出' || type === '收入' || type === '退款') {
      const a = amt('amount', type === '退款' ? '退款金額' : '金額'); if (a.error) return a;
      let payments = null;
      if (!editing && type === '支出' && f.payOn) {
        const dec = decimalsOf(f.sym), unit = Math.pow(10, dec);
        const out = [], seen = new Set([f.acct]);
        let sum = 0;
        for (let i = 0; i < f.pays.length; i++) {
          const ln = f.pays[i];
          if (!ln.acct && String(ln.amt).trim() === '') continue;
          if (!ln.acct) return { error: { field: 'pay' + i, message: '請選擇用哪個帳戶付' } };
          if (seen.has(ln.acct)) return { error: { field: 'pay' + i, message: '這個帳戶重複了' } };
          seen.add(ln.acct);
          const x = parseAmount(ln.amt);
          if (x.empty || x.bad || !(x.n > 0)) return { error: { field: 'pay' + i, message: '金額要大於 0' } };
          if (!FinMoney.fitsDecimals(x.n, dec)) return { error: { field: 'pay' + i, message: `${f.sym} 最多 ${dec} 位小數` } };
          sum += Math.round(x.n * unit);
          out.push({ account: ln.acct, amount: x.n });
        }
        if (!out.length) return { error: { field: 'pays', message: '請填其他帳戶付了多少（沒有的話就取消勾選混合付款）' } };
        if (sum >= Math.round(a.n * unit)) return { error: { field: 'pays', message: '其他帳戶加起來要少於總金額（全部用同一個帳戶付的話，直接選那個帳戶就好）' } };
        payments = out;
      }
      if (!editing && type === '支出' && f.splitOn) {
        const dec = decimalsOf(f.sym), unit = Math.pow(10, dec);
        const lines = [];
        let sum = 0;
        for (let i = 0; i < f.splits.length; i++) {
          const ln = f.splits[i];
          if (!ln.cat && String(ln.amt).trim() === '') continue; // 空白行略過
          if (!ln.cat) return { error: { field: 'split' + i, message: '請選這一行的分類' } };
          const x = parseAmount(ln.amt);
          if (x.empty || x.bad || !(x.n > 0)) return { error: { field: 'split' + i, message: '這一行的金額要大於 0' } };
          if (!FinMoney.fitsDecimals(x.n, dec)) return { error: { field: 'split' + i, message: `${f.sym} 最多 ${dec} 位小數` } };
          sum += Math.round(x.n * unit);
          if (ln.cat === 'adv:__new__') {
            const nm = String(ln.newName || '').trim();
            if (!nm) return { error: { field: 'split' + i, message: '請幫新的代墊帳戶取個名稱（例如：代墊款）' } };
            const dupA = d.accounts.find((ac) => ac.name.toLowerCase() === nm.toLowerCase());
            if (dupA && !(dupA.type === '應收' && dupA.active)) return { error: { field: 'split' + i, message: `已經有叫「${nm}」的帳戶，請換個名稱` } };
            lines.push({ kind: '代墊', dstAccount: dupA ? dupA.id : '__new__', newAccountName: nm, amount: x.n, note: String(ln.note || '').trim() });
          } else if (String(ln.cat).startsWith('adv:')) lines.push({ kind: '代墊', dstAccount: ln.cat.slice(4), amount: x.n, note: String(ln.note || '').trim() });
          else lines.push({ categoryId: ln.cat, amount: x.n });
        }
        if (lines.length < 2) return { error: { field: 'splits', message: '拆帳至少要 2 行（只有一個分類就取消勾選）' } };
        const own = lines.find((x) => x.kind !== '代墊');
        if (!own) return { error: { field: 'splits', message: '至少要有一行是自己的消費（全部都是幫別人付的話，請改記「轉帳」到代墊帳戶）' } };
        if (sum !== Math.round(a.n * unit)) return { error: { field: 'splits', message: '各行金額加起來要等於上面的總金額' } };
        const t = { ...base, categoryId: own.categoryId, srcAccount: f.acct, srcSymbol: f.sym, srcQty: a.n, __splits: lines, __payments: payments };
        return { tx: t };
      }
      if (!f.categoryId) return { error: { field: 'cat', message: '請選擇分類' } };
      const t = { ...base, categoryId: f.categoryId };
      if (type === '支出') Object.assign(t, { srcAccount: f.acct, srcSymbol: f.sym, srcQty: a.n, __payments: payments });
      else Object.assign(t, { dstAccount: f.acct, dstSymbol: f.sym, dstQty: a.n });
      if (type === '退款' && f.related) t.relatedTxId = f.related.id;
      return { tx: t };
    }
    if (type === '轉帳') {
      const a = amt('amount', '金額'); if (a.error) return a;
      if (f.acct === f.acct2) return { error: { field: 'acct2', message: '轉出與轉入不能是同一個帳戶' } };
      return { tx: { ...base, srcAccount: f.acct, srcSymbol: f.sym, srcQty: a.n, dstAccount: f.acct2, dstSymbol: f.sym, dstQty: a.n } };
    }
    if (type === '換匯') {
      const a = amt('amount', '賣出金額'); if (a.error) return a;
      const b = amt('amount2', '買入金額'); if (b.error) return b;
      if (f.sym === f.sym2) return { error: { field: 'sym2', message: '兩邊的幣別不能相同' } };
      return { tx: { ...base, srcAccount: f.acct, srcSymbol: f.sym, srcQty: a.n, dstAccount: f.acct2, dstSymbol: f.sym2, dstQty: b.n } };
    }
    if (type === '調整') {
      if (editing) {
        const a = amt('amount', '調整金額'); if (a.error) return a;
        return { tx: { ...base, ...(f.side === 'dst' ? { dstAccount: f.acct, dstSymbol: f.sym, dstQty: a.n } : { srcAccount: f.acct, srcSymbol: f.sym, srcQty: a.n }) } };
      }
      const a = parseAmount(f.actual);
      if (a.empty) return { error: { field: 'actual', message: '請輸入帳戶實際的餘額' } };
      if (a.bad) return { error: { field: 'actual', message: '實際餘額不是有效的數字' } };
      const dec = decimalsOf(f.sym);
      if (!FinMoney.fitsDecimals(a.n, dec)) return { error: { field: 'actual', message: `${f.sym} 最多 ${dec} 位小數` } };
      const diff = FinMoney.toUnits(a.n, dec) - FinMoney.toUnits(balanceOf(f.acct, f.sym), dec);
      if (diff === 0) return { reconcileOnly: { accountId: f.acct, date: f.date || state.data.today } };
      const qty = FinMoney.fromUnits(Math.abs(diff), dec);
      return { tx: { ...base, ...(diff > 0 ? { dstAccount: f.acct, dstSymbol: f.sym, dstQty: qty } : { srcAccount: f.acct, srcSymbol: f.sym, srcQty: qty }) } };
    }
    if (type === '買入' || type === '賣出') {
      if (!f.instSym) return { error: { field: 'instSym', message: '請先新增投資標的' } };
      const qty = invAmt('instQty', '股數', f.instSym); if (qty.error) return qty;
      const gross = invAmt('gross', '成交金額', (instrumentBySymbol(f.instSym) || {}).quote || 'TWD'); if (gross.error) return gross;
      const fee = invAmtOpt('fee', '手續費', (instrumentBySymbol(f.instSym) || {}).quote || 'TWD'); if (fee.error) return fee;
      const tax = invAmtOpt('tax', '稅款', (instrumentBySymbol(f.instSym) || {}).quote || 'TWD'); if (tax.error) return tax;
      const cash = invAmt('cashQty', type === '買入' ? '實付金額' : '實收金額', f.cashSym); if (cash.error) return cash;
      const t = { ...base, settleDate: f.settleDate, amount: gross.n, fee: fee.n || 0, tax: tax.n || 0 };
      if (type === '買入') Object.assign(t, { srcAccount: f.cashAcct, srcSymbol: f.cashSym, srcQty: cash.n, dstAccount: f.instAcct, dstSymbol: f.instSym, dstQty: qty.n });
      else Object.assign(t, { srcAccount: f.instAcct, srcSymbol: f.instSym, srcQty: qty.n, dstAccount: f.cashAcct, dstSymbol: f.cashSym, dstQty: cash.n });
      return { tx: t };
    }
    if (type === '股息') {
      if (!f.relatedSymbol) return { error: { field: 'relatedSymbol', message: '請選擇這筆股息屬於哪個標的' } };
      const cash = invAmt('cashQty', '實收金額', f.cashSym); if (cash.error) return cash;
      const gross = invAmtOpt('gross', '稅前股息', f.cashSym); if (gross.error) return gross;
      const tax = invAmtOpt('tax', '預扣稅', f.cashSym); if (tax.error) return tax;
      const fee = invAmtOpt('fee', '手續費', f.cashSym); if (fee.error) return fee;
      return { tx: { ...base, dstAccount: f.cashAcct, dstSymbol: f.cashSym, dstQty: cash.n, amount: gross.n || 0, tax: tax.n || 0, fee: fee.n || 0, relatedSymbol: f.relatedSymbol } };
    }
    if (type === '股數調整') {
      if (!f.instSym) return { error: { field: 'instSym', message: '請先新增投資標的' } };
      const qty = invAmt('instQty', '股數', f.instSym); if (qty.error) return qty;
      return { tx: { ...base, ...(f.adjSide === 'dst' ? { dstAccount: f.instAcct, dstSymbol: f.instSym, dstQty: qty.n } : { srcAccount: f.instAcct, srcSymbol: f.instSym, srcQty: qty.n }) } };
    }
    return { error: { field: 'form', message: '不支援的類型' } };
  }

  const submitBtn = h('button', { class: 'btn btn-primary', type: 'button', 'data-testid': 'tx-save', onclick: submit }, editing ? '儲存修改' : '儲存');
  const cancelBtn = h('button', { class: 'btn', type: 'button', onclick: () => sheet.close() }, '取消');

  // 樂觀更新：按下儲存就關視窗，先把這筆交易套到本機（首頁最近交易、帳戶餘額、淨值），背景送出；
  // 後端回覆失敗就還原並提示；驗證不過的話可以按「重新編輯」把剛才的內容帶回表單。
  async function submit() {
    clearErrors();
    const built = buildTx();
    if (built.error) { setError(built.error.field, built.error.message); return; }
    if (built.reconcileOnly) {
      // 對帳：餘額本來就對，不用新增調整交易，只記下「這天對過帳」
      sheet.close();
      const r = await write('markReconciled', built.reconcileOnly, { failPrefix: '記錄對帳失敗：' });
      if (!r) return;
      state.data.reconciled = Object.assign({}, state.data.reconciled, { [built.reconcileOnly.accountId]: r.date });
      toast('餘額相符，已記為對帳');
      if (onDone && onDone !== refresh) { try { await onDone(); } catch (e) { /* 資料稍後會自動更新 */ } }
      return;
    }
    const inst = built.tx.__inst || null;
    delete built.tx.__inst;
    const splits = built.tx.__splits || null;
    delete built.tx.__splits;
    const payments = built.tx.__payments || null;
    delete built.tx.__payments;
    last.type = type; last.acct = f.acct; if (type === '轉帳' || type === '換匯') last.acct2 = f.acct2;
    const localTx = Object.assign({}, editing ? tx : { status: '有效', createdAt: '', updatedAt: '' }, built.tx, { id: editing ? tx.id : 'tmp-' + Date.now().toString(36) });
    // 合併帳單繳款：後端依各卡欠款分攤成多筆轉帳（畫面上先當一筆轉帳套用，背景更新後會是正式的多筆）
    const cardPay = !editing && type === '轉帳' && preset.cardPay && preset.cardPay.accountIds && preset.cardPay.accountIds.includes(built.tx.dstAccount) ? preset.cardPay : null;
    const params = editing ? { id: tx.id, expectedUpdatedAt: tx.updatedAt, tx: built.tx }
      : cardPay ? { accountIds: cardPay.accountIds, fromAccount: built.tx.srcAccount, amount: built.tx.srcQty, date: built.tx.date, note: built.tx.note, tags: built.tx.tags, requestId }
        : { tx: built.tx, requestId };
    if (inst) { params.terms = inst.terms; params.remainderOn = inst.remainderOn; }
    if (splits) params.splits = splits;
    if (payments) params.payments = payments;
    const action = editing ? 'updateTransaction' : cardPay ? 'addCardPayment' : inst ? 'addInstallment' : 'addTransaction';
    const reopen = (errors) => openTxForm({ tx, preset, onDone, draft: { type, f: Object.assign({}, f) }, serverErrors: errors || null });
    sheet.close();
    const res = await write(action, params, {
      optimistic: () => applyTxLocal(localTx, editing ? tx : null),
      onResult: (r) => {
        if (r && r.split) { // 拆帳／混合付款：本機那一筆總額換成後端正式的多筆
          const i = state.data.recent.findIndex((t) => t.id === localTx.id);
          if (i >= 0) state.data.recent.splice(i, 1, ...r.split);
          if (r.createdAccount && !state.data.accounts.some((a) => a.id === r.createdAccount.id)) state.data.accounts.push(r.createdAccount);
          return;
        }
        if (r && r.tx) { const i = state.data.recent.findIndex((t) => t.id === localTx.id); if (i >= 0) state.data.recent[i] = r.tx; }
      },
      retry: () => reopen(null),
      onError: (e) => {
        if (e.code === 'VALIDATION' && e.details && e.details.errors && e.details.errors.length) setTimeout(() => reopen(e.details.errors), 0);
      },
    });
    if (!res) return;
    if (onDone && onDone !== refresh) { try { await onDone(); } catch (e) { /* 資料稍後會自動更新 */ } }
    if (cardPay) { toast(`已記錄繳款${res.txs && res.txs.length > 1 ? `（分攤到 ${res.txs.length} 張卡）` : ''}`); return; }
    const saved = res.tx;
    const advN = splits ? splits.filter((x) => x.kind === '代墊').length : 0;
    const payTxt = payments ? '混合付款 ' + (payments.length + 1) + ' 個帳戶' : '';
    const msgs = [editing ? '已儲存修改' : inst ? `已新增（分 ${inst.terms} 期）`
      : advN ? `已新增（自己 ${splits.length - advN} 行、代墊 ${advN} 行${payTxt ? '、' + payTxt : ''}${res.createdAccount ? `，已建立「${res.createdAccount.name}」帳戶` : ''}）`
        : splits ? `已新增（拆成 ${splits.length} 個分類${payTxt ? '、' + payTxt : ''}）` : payTxt ? `已新增（${payTxt}）` : '已新增'].concat(res.warnings || []);
    toast(msgs.join('　'), editing ? {} : { action: { label: '復原', fn: async () => {
      // 拆帳：整組一起作廢（畫面上先當成一筆總額還原）
      const grouped = !!(splits || payments);
      const undoLocal = grouped ? Object.assign({}, localTx, { id: saved.id }) : saved;
      const r = await write('voidTransaction', { id: saved.id, expectedUpdatedAt: saved.updatedAt, wholeGroup: grouped }, { optimistic: () => applyTxLocal(Object.assign({}, undoLocal, { status: '作廢' }), undoLocal), failPrefix: '復原失敗：' });
      if (r) toast('已復原');
    } } });
  }

  // ---------- 視窗 ----------
  // 常用交易：只有一般「記一筆」才顯示（編輯、退款、繳卡費、對帳這些有帶好資料的不顯示）
  const plain = !editing && !preset.type && !preset.related && !preset.cardPay && !draft;
  let quickOn = '';
  const quickRow = h('div', { 'data-testid': 'quick-row' });
  function applyQuick(q) {
    quickOn = q.id;
    type = q.type;
    const okAcct = (id) => id && accounts.some((a) => a.id === id && a.active);
    if (okAcct(q.acct)) { f.acct = q.acct; f.sym = accountById(q.acct).defaultSymbol || f.sym; f.acctTouched = true; f.acctAuto = null; }
    if (q.type === '轉帳' && okAcct(q.acct2)) { f.acct2 = q.acct2; f.sym2 = accountById(q.acct2).defaultSymbol || f.sym2; }
    Object.assign(f, { categoryId: q.categoryId || '', merchant: q.merchant || '', note: q.note || '', tags: q.tags || '', amount: q.amount ? String(q.amount) : '', splitOn: false, payOn: false, instOn: false });
    wantFocus = true;
    paintQuick(); drawTypes(); draw();
  }
  function paintQuick() {
    const items = plain ? quickItems() : [];
    if (!items.length) { mount(quickRow); return; }
    mount(quickRow, h('div', { class: 'chips', style: { gap: '6px', marginBottom: '10px', flexWrap: 'nowrap', overflowX: 'auto', paddingBottom: '2px' } },
      h('span', { class: 'muted small', style: { alignSelf: 'center', flexShrink: 0 } }, '常用'),
      items.map((q) => h('button', { type: 'button', class: 'chip chip-sm' + (quickOn === q.id ? ' on' : ''), style: { flexShrink: 0, whiteSpace: 'nowrap' }, 'data-testid': 'quick-chip', 'data-name': q.name, onclick: () => applyQuick(q) }, q.name))));
  }
  const quickSaveBox = h('div', { style: { marginTop: '6px' } });
  function paintQuickSave() {
    if (editing || !QUICK_TYPES.includes(type)) { mount(quickSaveBox); return; }
    mount(quickSaveBox, h('button', { type: 'button', class: 'link-btn', 'data-testid': 'save-quick', onclick: () => {
      const amt = parseAmount(f.amount);
      openSaveQuick({ type, acct: f.acct, acct2: type === '轉帳' ? f.acct2 : '', categoryId: type === '轉帳' ? '' : f.categoryId, merchant: (f.merchant || '').trim(), note: (f.note || '').trim(), tags: (f.tags || '').trim(), amount: amt.empty || amt.bad ? '' : amt.n },
        () => paintQuick());
    } }, '＋ 存成常用交易（下次按一下就帶好）'));
  }
  paintQuick();

  // 類型：常用 4 種做成大頁籤；其他 6 種收在「更多 ▾」裡，目前選的是其他類型、或付款帳戶選了證券帳戶（多半要記買賣／股息）時才自動展開
  const typeSeg = h('div', { class: 'seg', role: 'tablist' });
  const extraRow = h('div', { class: 'chips', style: { margin: '8px 0 12px' }, 'data-testid': 'type-extra' });
  let extraOpen = false;
  const extraVisible = () => extraOpen || EXTRA.includes(type) || (type === '支出' && (accountById(f.acct) || {}).type === '證券');
  function drawTypes() {
    const enabled = d.enabledTxTypes;
    const extras = EXTRA.filter((t) => enabled.includes(t));
    const open = extraVisible();
    mount(typeSeg, PRIMARY.filter((t) => enabled.includes(t)).map((t) => h('button', { type: 'button', role: 'tab', 'aria-selected': type === t, 'data-type': t, class: (type === t ? 'on ' : '') + (t === '收入' ? 't-inc' : ''), onclick: () => { type = t; wantFocus = true; extraOpen = false; drawTypes(); draw(); } }, t))
      .concat(extras.length ? [h('button', { type: 'button', role: 'tab', 'aria-selected': EXTRA.includes(type), 'aria-expanded': String(open), 'data-type': '更多', class: EXTRA.includes(type) ? 'on' : '', onclick: () => { extraOpen = !open; drawTypes(); } }, EXTRA.includes(type) ? (EXTRA_LABEL[type] || type) : '更多', h('span', { class: 'muted', style: { marginLeft: '2px' } }, open ? '▴' : '▾'))] : []));
    extraRow.style.display = open ? '' : 'none';
    mount(extraRow, extras.map((t) => h('button', { type: 'button', 'data-type': t, class: 'chip' + (type === t ? ' on' : '') + (INVEST_TYPES.includes(t) ? ' chip-invest' : ''), onclick: () => { type = t; wantFocus = true; f.settleTouched = false; drawTypes(); draw(); } }, EXTRA_LABEL[t] || t)));
  }
  drawTypes(); draw();
  if (serverErrors) { banner.style.display = ''; mount(banner, '剛才儲存失敗，請修正後再送出'); serverErrors.forEach((er) => setError(uiField(type, er.field), er.message)); }

  const sheet = openSheet({
    title: editing ? `編輯${type}` : '記一筆',
    body: h('div', null, banner, editing ? null : [quickRow, typeSeg, extraRow], bodyBox, quickSaveBox),
    footer: [cancelBtn, submitBtn],
    dismissable: false,
  });
  return sheet;
}
