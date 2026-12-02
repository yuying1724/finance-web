import { h, mount } from '../dom.js';
import { state, prefs, accountById, instrumentBySymbol } from '../store.js';
import * as api from '../api.js';
import { money as rawMoney, shares, amountClass, MASK } from '../fmt.js';
import { errorText, loading, toast } from '../ui.js';
import { cachedRead } from '../readcache.js';
import { isTrustAccount, summarize, reconcile } from '../trustcalc.js';

/**
 * 投資頁「持股信託」：員工持股信託（例如富邦金）一頁看完——目前股數、市值與報酬、剩餘現金、
 * 公提／自提累計提存（跟網銀「薪資/信託 → 持股信託」同一套算法）、今年收到的股利與利息、各月買入明細，
 * 還可以把網銀上的四個數字填進來對帳（填過的數字只記在這台裝置）。
 */
const money = (n, sym) => rawMoney(n, sym || state.data.base, { whole: true });
const money2 = (n) => rawMoney(n, state.data.base, { whole: false });
const signed = (n) => rawMoney(n, state.data.base, { whole: true, sign: n !== 0 });
const pct = (r) => (r === null || r === undefined || !Number.isFinite(r) ? '—' : prefs.mask ? MASK : `${r > 0 ? '+' : ''}${(r * 100).toFixed(2)}%`);
const cls = (n) => amountClass(n > 0 ? 'pos' : n < 0 ? 'neg' : 'mute');
const qty = (n, symbol) => shares(n, { symbol, mask: true });
const LS_RECON = 'fin.trust.recon';
const LS_ACCT = 'fin.trust.acct';

function loadRecon(accountId) {
  try { const all = JSON.parse(localStorage.getItem(LS_RECON) || '{}') || {}; return all[accountId] || { pub: '', self: '', qty: '', cash: '' }; } catch (e) { return { pub: '', self: '', qty: '', cash: '' }; }
}
function saveRecon(accountId, v) {
  try { const all = JSON.parse(localStorage.getItem(LS_RECON) || '{}') || {}; all[accountId] = v; localStorage.setItem(LS_RECON, JSON.stringify(all)); } catch (e) { /* 忽略 */ }
}

function stat(label, value, testid, extraClass) {
  return h('div', { class: 'rz-stat' }, h('div', { class: 'muted small' }, label), h('div', { class: 'rz-val ' + (extraClass || ''), 'data-testid': testid }, value));
}

export function renderTrustBody(root) {
  const accounts = (state.data.accounts || []).filter(isTrustAccount);
  if (!accounts.length) {
    mount(root, h('div', { class: 'card' }, h('div', { class: 'empty' }, h('div', { class: 'big' }, '🏢'),
      '還沒有持股信託帳戶。新增一個名稱含「持股信託」的證券帳戶（例如「富邦金持股信託」），這裡就會出現。')));
    return;
  }
  let acctId = '';
  try { acctId = localStorage.getItem(LS_ACCT) || ''; } catch (e) { /* 忽略 */ }
  if (!accounts.some((a) => a.id === acctId)) acctId = accounts[0].id;

  const picker = accounts.length > 1 ? h('div', { class: 'chips', style: { marginBottom: '12px' } }, accounts.map((a) => h('button', {
    type: 'button', class: 'chip chip-sm' + (a.id === acctId ? ' on' : ''),
    onclick: () => { try { localStorage.setItem(LS_ACCT, a.id); } catch (e) { /* 忽略 */ } renderTrustBody(root); },
  }, a.name))) : null;
  const body = h('div', null, loading());
  mount(root, picker, body);

  const bal = (sym) => { const b = (state.data.balances || []).find((x) => x.accountId === acctId && x.symbol === sym); return b ? b.qty : 0; };

  async function load() {
    try {
      const [txRes, hold] = await Promise.all([
        api.call('listTransactions', { filters: { accountId: acctId }, limit: 500 }),
        new Promise((resolve, reject) => { const r = cachedRead('getHoldings', {}, { onError: reject }); r.promise.then(resolve, reject); }),
      ]);
      draw(txRes.items || [], (hold && hold.positions) || []);
    } catch (err) { mount(body, h('div', { class: 'notice bad', role: 'alert' }, errorText(err))); }
  }

  function draw(txs, positions) {
    const interestIds = (state.data.categories || []).filter((c) => c.name === '利息收入').map((c) => c.id);
    const year = state.data.today.slice(0, 4);
    const first = summarize(txs, { accountId: acctId, interestCategoryIds: interestIds, year });
    const sym = first.symbol || '';
    const s = summarize(txs, { accountId: acctId, symbol: sym, interestCategoryIds: interestIds, year, qty: bal(sym), cash: bal(state.data.base) });
    const pos = positions.find((p) => p.accountId === acctId && p.symbol === sym) || null;
    const inst = instrumentBySymbol(sym);
    const acct = accountById(acctId);
    const cards = [];

    // 1. 目前持有
    const hasMv = pos && !pos.missing;
    const pl = hasMv ? pos.totalBase : null;
    const ret = hasMv && pos.costBase > 0 ? pos.totalBase / pos.costBase : null;
    cards.push(h('div', { class: 'card' },
      h('div', { class: 'card-title' }, h('h2', null, acct ? acct.name : '持股信託'), h('span', { class: 'muted small' }, sym ? `${sym}　${inst ? inst.name : ''}` : '')),
      h('div', { class: 'rz-stats' },
        stat('持有股數', qty(s.qty, sym), 'trust-qty'),
        stat('市值', hasMv ? money(pos.mvBase) : '缺價格', 'trust-mv'),
        stat('成本', pos ? money(pos.costBase) : '—', 'trust-cost'),
        stat('帳面損益', pl === null ? '—' : signed(pl), 'trust-pl', pl === null ? '' : cls(pl)),
        stat('報酬率', pct(ret), 'trust-ret', ret === null ? '' : cls(ret)),
        stat('剩餘現金', money2(s.cash), 'trust-cash')),
      h('div', { class: 'muted small', style: { marginTop: '8px' } }, '剩餘現金是買不滿一股留在信託戶裡的錢，會跟下個月的提存一起買。')));

    // 2. 累計提存
    cards.push(h('div', { class: 'card', style: { marginTop: '12px' } },
      h('div', { class: 'card-title' }, h('h2', null, '累計提存')),
      h('div', { class: 'rz-stats' },
        stat('累計公提', s.splitKnown ? money(s.pub) : '—', 'trust-pub'),
        stat('累計自提（扣手續費後）', s.splitKnown ? money(s.self) : '—', 'trust-self'),
        stat('合計', money(s.total), 'trust-total'),
        stat('作業處理費與保管費', money(s.fees + s.openingFees), 'trust-fees')),
      h('div', { class: 'rz-stats', style: { marginTop: '8px' } },
        stat(`${year} 年股利`, signed(s.ytdDividend), 'trust-ydiv', cls(s.ytdDividend)),
        stat(`${year} 年存款利息`, signed(s.ytdInterest), 'trust-yint', cls(s.ytdInterest))),
      !s.splitKnown ? h('div', { class: 'muted small', style: { marginTop: '8px' } }, '開帳調整的備註沒有「公提 X＋自提 Y」，公提、自提拆不開，只顯示合計。') : null));

    // 3. 網銀對帳
    cards.push(reconCard(s));

    // 4. 各月買入
    const rows = s.months.slice(0, 24);
    cards.push(h('div', { class: 'card', style: { marginTop: '12px' } },
      h('div', { class: 'card-title' }, h('h2', null, '各月買入'), h('span', { class: 'muted small' }, '系統記下的每月買入（開帳前的歷史已合併在開帳裡）')),
      rows.length ? h('ul', { class: 'list', 'data-testid': 'trust-months' }, rows.map((m) => h('li', null, h('div', { class: 'item' },
        h('div', { class: 'grow' }, h('div', { class: 't' }, `${m.ym.replace('-', ' 年 ')} 月　買入 ${qty(m.qty, sym)}`),
          h('div', { class: 's' }, `${m.date} · 成交金額 ${money(m.amount)}${m.avg ? ` · 均價 ${rawMoney(m.avg, state.data.base, { whole: false })}` : ''}`)),
        h('div', { class: 'muted small' }, m.fee ? `費用 ${money(m.fee)}` : ''))))) : h('div', { class: 'empty' }, '還沒有每月買入的紀錄。'),
      h('div', { class: 'muted small', style: { marginTop: '8px' } }, '每月 15 日左右會在「待辦」出現「持股信託買入」，把網銀的分配單位數、作業處理費與保管費、剩餘現金填進去就好。')));

    mount(body, ...cards);
  }

  function reconCard(s) {
    const saved = loadRecon(acctId);
    const f = { ...saved };
    const box = h('div', { 'data-testid': 'trust-recon-result', style: { marginTop: '10px' } });
    const fields = [['pub', '累計公提提存金額'], ['self', '累計自提提存金額'], ['qty', '合計累計單位數（股）'], ['cash', '剩餘現金合計']];
    const inputs = fields.map(([k, label]) => h('label', { class: 'field' }, h('span', { class: 'lbl' }, label),
      h('input', { type: 'text', inputmode: 'decimal', value: f[k] || '', 'data-testid': 'trust-bank-' + k, placeholder: '網銀上的數字',
        oninput: (e) => { f[k] = e.target.value.replace(/,/g, '').trim(); saveRecon(acctId, f); drawResult(); } })));
    function drawResult() {
      const r = reconcile(s, f);
      if (r.every((x) => x.ok === null)) { mount(box, h('div', { class: 'muted small' }, '填入網銀的數字，這裡會顯示跟系統是否一致。')); return; }
      const allOk = r.filter((x) => x.ok !== null).every((x) => x.ok);
      mount(box,
        h('div', { class: allOk ? 'notice' : 'notice bad', role: 'status', 'data-testid': 'trust-recon-status' }, allOk ? '填的數字都跟網銀一致。' : '有數字對不上，請看下面的差異。'),
        h('ul', { class: 'list' }, r.filter((x) => x.ok !== null).map((x) => h('li', null, h('div', { class: 'item' },
          h('div', { class: 'grow' }, h('div', { class: 't' }, x.label), h('div', { class: 's' }, `網銀 ${x.bank}　系統 ${x.mine === null ? '—' : x.mine}`)),
          h('div', { class: x.ok ? amountClass('pos') : amountClass('neg'), 'data-testid': 'trust-recon-' + x.key }, x.ok ? '✓ 一致' : `差 ${x.diff > 0 ? '+' : ''}${x.diff}`))))));
    }
    drawResult();
    return h('div', { class: 'card', style: { marginTop: '12px' } },
      h('div', { class: 'card-title' }, h('h2', null, '跟網銀對帳')),
      h('div', { class: 'muted small', style: { marginBottom: '10px' } }, '富邦網銀：薪資/信託 → 持股信託，把「截至本月」那一塊的數字填進來（只存在這台裝置）。'),
      ...inputs, box);
  }

  load();
}
