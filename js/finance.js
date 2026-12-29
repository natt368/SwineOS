/* SwineOS – Finances: income and expenses of the barn, in place of the "Expense & Income" and
 * Excel workbook. Tabs: Overview, Expenses, Income (hog sales, cripples, cull sows & boars)
 * and Year end (the workbook's REPORT and Year End sheets).
 * Records live in S.store (fin) and go into the same backups as the herd. */
(function (S) {
  'use strict';
  const U = S.U; const h = U.h;
  const ui = () => S.ui;

  const STREAMS = {
    hogs: { label: 'Hog sales', one: 'hog sale', unit: 'HOGS' },
    cripples: { label: 'Cripples', one: 'cripple sale', unit: 'CRIPPLES' },
    culls: { label: 'Cull sows & boars', one: 'cull sale', unit: 'SOWS' },
  };
  const INCOME = '#1f9d55'; const EXPENSE = '#b91c1c'; // green and red, checked to stay apart for colour-blind eyes
  // record kinds in the finance store that hold money (pigs moved to Finisher are kept there too)
  const MONEY = new Set(['exp', 'inc']);

  /* ---------- formatting ---------- */
  function money(v, dec = 2) {
    if (v === null || v === undefined || !Number.isFinite(v)) return '';
    const s = Math.abs(v).toLocaleString('en-US', { minimumFractionDigits: dec, maximumFractionDigits: dec });
    return (v < 0 ? '−$' : '$') + s;
  }
  function n(v, dec = 0) {
    if (v === null || v === undefined || !Number.isFinite(v)) return '';
    return v.toLocaleString('en-US', { minimumFractionDigits: dec, maximumFractionDigits: dec });
  }
  const pct = (v) => (Number.isFinite(v) ? (v * 100).toFixed(1) + '%' : '');
  const monthName = (m) => U.MONTHS[m];
  const num = (v) => { const x = parseFloat(String(v ?? '').replace(/[$,\s]/g, '')); return Number.isFinite(x) ? x : null; };

  /* ---------- settings ---------- */
  const finSettings = () => (S.store.settings && S.store.settings.fin) || S.DEFAULT_SETTINGS.fin;
  function cats() { return [...finSettings().cats].sort((a, b) => a.code - b.code); }
  function catName(code) { const c = cats().find((x) => x.code === Number(code)); return c ? c.name : code ? `Type ${code}` : 'No type'; }
  async function saveFinSettings(patch) {
    await S.store.saveSettings({ ...S.store.settings, fin: { ...finSettings(), ...patch } });
  }
  /** Breeding females on the last day of the year (or today), counted from the herd records. */
  function herdSows(year) {
    const end = `${year}-12-31` < U.today() ? `${year}-12-31` : U.today();
    return S.store.animals().filter((a) => S.model.isBreedingFemale(a, end)).length;
  }
  function sowsFor(year) { return Number(finSettings().sows[year]) || herdSows(year); }

  /* ---------- calculations (the workbook's REPORT sheet) ---------- */
  function years() {
    const ys = new Set(S.store.fin().filter((r) => MONEY.has(r.kind) && r.date).map((r) => +r.date.slice(0, 4)));
    ys.add(+U.today().slice(0, 4));
    return [...ys].sort((a, b) => a - b);
  }
  function recsOf(year, kind) { const y = String(year); return S.store.fin().filter((r) => r.kind === kind && r.date && r.date.startsWith(y)); }

  /** Everything the overview and year-end report show, for one year (optionally only up to a month, 0-based). */
  /** Feed conversion settings (dressing %, bushel weights). */
  function fcrSettings() { const d = S.DEFAULT_SETTINGS.fin.fcr; const f = finSettings().fcr || {}; return { ...d, ...f, bushel: { ...d.bushel, ...(f.bushel || {}) } }; }
  /**
   * A feed expense's quantity in kg (tons, kg, lb, bushels by product), or null when its unit is not a weight (bags,
   * pails…). The price shows a ton / kg mix-up in the workbooks (1,135 "TON" of granulime at $4 a ton is 1,135 kg):
   * a ton under $50 is read as kg, a kg over $100 as a ton. fixed counts those lines.
   */
  function feedKg(r, fc, fixed) {
    const q = Number(r.qty); if (!Number.isFinite(q) || !q) return null;
    const u = String(r.unit || '').toUpperCase().trim();
    const each = (r.total || 0) / q;
    if (/^(TON|TONNE|MT\b|T$)/.test(u)) { if (each > 0 && each < 50) { fixed.n++; return q; } return q * 1000; }
    if (/^(KG|KILO)/.test(u)) { if (each > 100) { fixed.n++; return q * 1000; } return q; }
    if (/^LB/.test(u)) return q * 0.45359;
    if (/^BU/.test(u)) { const item = String(r.item || '').toUpperCase(); const k = Object.keys(fc.bushel).find((b) => item.includes(b)); return q * (k ? fc.bushel[k] : fc.otherBushel); }
    return null;
  }

  function summarize(year, uptoMonth = 11) {
    const inMonths = (r) => +r.date.slice(5, 7) - 1 <= uptoMonth;
    const exp = recsOf(year, 'exp').filter(inMonths);
    const inc = recsOf(year, 'inc').filter(inMonths);
    const feed = new Set(cats().filter((c) => c.feed).map((c) => c.code));
    const months = Array.from({ length: 12 }, (_, m) => ({ m, income: 0, expense: 0, shipped: 0, hogHead: 0, hogTotal: 0, idx: 0, idxHead: 0, wt: 0, wtHead: 0, recs: 0 }));
    const byCat = new Map();
    let feedCost = 0; let feedKgSum = 0; let feedNoKg = 0; const noKgUnits = new Set(); const fixed = { n: 0 };
    const fc = fcrSettings();
    for (const r of exp) {
      const mo = months[+r.date.slice(5, 7) - 1];
      mo.expense += r.total || 0; mo.recs++;
      if (feed.has(Number(r.cat))) {
        feedCost += r.total || 0;
        const kg = feedKg(r, fc, fixed);
        if (kg === null) { feedNoKg += r.total || 0; noKgUnits.add(String(r.unit || 'no unit').toLowerCase()); } else feedKgSum += kg;
      }
      const k = Number(r.cat) || 0;
      const c = byCat.get(k) || { code: k, name: catName(k), feed: feed.has(k), total: 0, n: 0, units: {} };
      c.total += r.total || 0; c.n++;
      if (r.qty) { const u = (r.unit || '').toUpperCase(); c.units[u] = (c.units[u] || 0) + r.qty; }
      byCat.set(k, c);
    }
    const streams = {}; for (const k of Object.keys(STREAMS)) streams[k] = { head: 0, total: 0, n: 0, wt: 0 };
    const hog = { head: 0, total: 0, wt: 0, wtHead: 0, idx: 0, idxHead: 0, prices: [], priceW: 0, priceWt: 0, lean: 0, leanHead: 0, fat: 0, fatHead: 0, bonus: 0, bonusHead: 0, leanInc: 0, leanIncHead: 0 };
    for (const r of inc) {
      const mo = months[+r.date.slice(5, 7) - 1];
      mo.income += r.total || 0; mo.recs++;
      const st = streams[r.stream] || (streams[r.stream] = { head: 0, total: 0, n: 0, wt: 0 });
      st.head += r.head || 0; st.total += r.total || 0; st.n++;
      st.wt += Number.isFinite(r.totalWt) ? r.totalWt : Number.isFinite(r.avgWt) ? r.avgWt * (r.head || 0) : 0;
      if (r.stream === 'hogs' || r.stream === 'cripples') mo.shipped += r.head || 0;
      if (r.stream !== 'hogs') continue;
      const hd = r.head || 0;
      hog.head += hd; hog.total += r.total || 0; mo.hogHead += hd; mo.hogTotal += r.total || 0;
      const wt = Number.isFinite(r.totalWt) ? r.totalWt : Number.isFinite(r.avgWt) ? r.avgWt * hd : null;
      if (wt !== null) { hog.wt += wt; hog.wtHead += hd; mo.wt += wt; mo.wtHead += hd; }
      if (Number.isFinite(r.index)) { hog.idx += r.index * hd; hog.idxHead += hd; mo.idx += r.index * hd; mo.idxHead += hd; }
      if (Number.isFinite(r.price)) {
        hog.prices.push(r.price);
        const pw = wt !== null && wt > 0 ? wt : hd; // weighted by the kg sold (by head when a load has no weight)
        hog.priceW += r.price * pw; hog.priceWt += pw;
      }
      for (const k of ['lean', 'fat', 'bonus', 'leanInc']) if (Number.isFinite(r[k])) { hog[k] += r[k] * hd; hog[k + 'Head'] += hd; }
    }
    const income = U.sum(months.map((m) => m.income)); const expense = U.sum(months.map((m) => m.expense));
    const shipped = U.sum(months.map((m) => m.shipped));
    const sows = sowsFor(year);
    const per = (a, b) => (b ? a / b : NaN);
    // feed conversion: kg of feed ÷ kg produced. Hog sale weights are carcass kg; cripples and culls are live.
    // The oldest workbooks (2003) give live weights in pounds (about 257 a hog): a year averaging over 180 is read that way.
    const pounds = per(hog.wt, hog.wtHead) > 180;
    const lb = pounds ? 0.45359 : 1;
    const carcassKg = pounds ? NaN : hog.wt;
    const liveKg = (pounds ? hog.wt * lb : hog.wt / ((fc.dressing || 80) / 100)) + (streams.cripples.wt + streams.culls.wt) * lb;
    const feedConv = { kg: feedKgSum, perHog: per(feedKgSum, shipped), carcass: per(feedKgSum, carcassKg), live: per(feedKgSum, liveKg), liveKg, pounds,
      costPerKgCarcass: per(feedCost, carcassKg), notCounted: feedNoKg, notCountedUnits: [...noKgUnits], fixed: fixed.n, dressing: fc.dressing || 80 };
    return {
      feedConv,
      year, uptoMonth, months, income, expense, balance: income - expense, margin: per(income - expense, income), shipped, sows,
      feedCost, feedPerHog: per(feedCost, shipped), incomePerHog: per(income, shipped), costPerHog: per(expense, shipped), profitPerHog: per(income - expense, shipped),
      incomePerSow: per(income, sows), shippedPerSow: per(shipped, sows), byCat: [...byCat.values()].sort((a, b) => b.total - a.total), streams,
      hog: { head: hog.head, total: hog.total, perHog: per(hog.total, hog.head), avgWt: per(hog.wt, hog.wtHead), totalWt: hog.wt, index: per(hog.idx, hog.idxHead),
        // average price weighted by the kg sold, so a small load counts less than a big one;
        // priceLoads is the workbook's way (each load counts once), kept for comparison
        price: per(hog.priceW, hog.priceWt), priceLoads: hog.prices.length ? U.avg(hog.prices) : NaN, lean: per(hog.lean, hog.leanHead), fat: per(hog.fat, hog.fatHead),
        bonusTotal: hog.bonus, bonus: per(hog.bonus, hog.bonusHead), leanInc: per(hog.leanInc, hog.leanIncHead) },
      nExp: exp.length, nInc: inc.length,
    };
  }
  /** Last month (0-based) with any income or expense in the year, or -1. */
  function lastMonth(year) {
    let m = -1;
    for (const r of S.store.fin()) if (MONEY.has(r.kind) && r.date && r.date.startsWith(String(year))) m = Math.max(m, +r.date.slice(5, 7) - 1);
    return m;
  }

  /** History chart type, 'bar' or 'line' (remembered in this browser). Pass a mode to set it. */
  function histChart(mode) {
    const KEY = 'swineos.histChart';
    if (mode) { view.histChart = mode; try { localStorage.setItem(KEY, mode); } catch (e) { /* storage blocked */ } return mode; }
    if (!view.histChart) { let saved = null; try { saved = localStorage.getItem(KEY); } catch (e) { /* storage blocked */ } view.histChart = saved === 'line' ? 'line' : 'bar'; }
    return view.histChart;
  }

  /** "History 2003–2026" for the header. */
  function historySpan() {
    const ys = years().filter((y) => lastMonth(y) >= 0);
    return ys.length ? `History ${ys[0]}${ys.length > 1 ? '–' + ys[ys.length - 1] : ''}` : 'History';
  }

  /* ---------- window state ---------- */
  const view = { tab: 'overview', year: null, stream: 'hogs', exp: { month: '', cat: '', company: '', q: '' }, inc: { month: '', company: '', q: '' } };

  const SVG = {
    plus: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 5v14M5 12h14" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"/></svg>',
    upload: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 15V4M7.5 8.5L12 4l4.5 4.5" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/><path d="M4 14v4a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-4" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>',
    print: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 8V3h10v5M7 17H4v-7a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2v7h-3M7 14h10v7H7z" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linejoin="round"/></svg>',
    download: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 4v11M7.5 10.5L12 15l4.5-4.5" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/><path d="M4 14v4a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-4" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>',
    gear: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 8.6a3.4 3.4 0 1 0 0 6.8 3.4 3.4 0 0 0 0-6.8z" fill="none" stroke="currentColor" stroke-width="1.9"/><path d="M19.4 13.5a7.6 7.6 0 0 0 0-3l2-1.6-2-3.4-2.4 1a7.5 7.5 0 0 0-2.6-1.5L14 2.5h-4l-.4 2.5A7.5 7.5 0 0 0 7 6.5l-2.4-1-2 3.4 2 1.6a7.6 7.6 0 0 0 0 3l-2 1.6 2 3.4 2.4-1a7.5 7.5 0 0 0 2.6 1.5l.4 2.5h4l.4-2.5a7.5 7.5 0 0 0 2.6-1.5l2.4 1 2-3.4z" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linejoin="round"/></svg>',
    back: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M15 5l-7 7 7 7" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg>',
    next: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 5l7 7-7 7" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg>',
    search: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="10.5" cy="10.5" r="6" fill="none" stroke="currentColor" stroke-width="2"/><path d="M15 15l5 5" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"/></svg>',
    bars: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 20V11M10 20V5M15 20v-7M20 20V8" stroke="currentColor" stroke-width="2.6" stroke-linecap="round"/></svg>',
    lines: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 17l5-6 5 3 8-9" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/><circle cx="8" cy="11" r="1.6" fill="currentColor"/><circle cx="13" cy="14" r="1.6" fill="currentColor"/></svg>',
    calendar: '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3.5" y="5" width="17" height="15.5" rx="2" fill="none" stroke="currentColor" stroke-width="1.9"/><path d="M3.5 10h17M8 3v4M16 3v4" stroke="currentColor" stroke-width="1.9" stroke-linecap="round"/><path d="M13 14.5h4v3h-4z" fill="currentColor"/></svg>',
    pencil: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 20h4L19 9l-4-4L4 16z" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"/><path d="M13 7l4 4" stroke="currentColor" stroke-width="2"/></svg>',
    phone: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6.5 3.5h3l1.5 4-2 1.5a11 11 0 0 0 6 6l1.5-2 4 1.5v3a2 2 0 0 1-2 2A16 16 0 0 1 4.5 5.5a2 2 0 0 1 2-2z" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/></svg>',
  };
  const ico = (name) => h('span.fin-i', { html: SVG[name] });

  /* ---------- the window ---------- */
  function open() {
    // Finances always opens on the Overview of this year, so bills and cheques go in the right year
    view.tab = 'overview';
    setYear(+U.today().slice(0, 4));
    const win = ui().appWindow({ title: 'Finances', cls: 'fin-win', onClose: () => S.app.landing() });
    const head = h('header.fin-head');
    const tabs = h('nav.fin-tabs', { role: 'tablist' });
    const main = h('main.fin-main');
    win.append(head, tabs, main);

    function render() {
      const ys2 = years();
      const i = ys2.indexOf(view.year);
      head.innerHTML = '';
      head.append(
        h('button.fin-home', { type: 'button', title: 'Back to the SwineOS start screen', onclick: () => S.app.landing() }, ico('back'), h('span', 'SwineOS')),
        h('div.fin-titles', h('h1', 'Finances'), h('p', [S.store.settings.farmName, view.tab === 'history' ? historySpan() : `Income and expenses ${view.year}`].filter(Boolean).join('  ·  '))),
        view.tab === 'history' ? '' : h('div.fin-year', { role: 'group', 'aria-label': 'Year' },
          h('button', { type: 'button', title: 'Previous year', 'aria-label': 'Previous year', disabled: i <= 0, onclick: () => { setYear(ys2[i - 1]); render(); } }, ico('back')),
          h('select', { 'aria-label': 'Year', onchange: (e) => { setYear(+e.target.value); render(); } }, ys2.map((y) => h('option', { value: y, selected: y === view.year ? 'selected' : null }, String(y)))),
          h('button', { type: 'button', title: 'Next year', 'aria-label': 'Next year', disabled: i >= ys2.length - 1, onclick: () => { setYear(ys2[i + 1]); render(); } }, ico('next'))),
        h('div.fin-actions',
          h('button.fin-btn.solid', { type: 'button', onclick: () => bulkExpenses(render) }, ico('plus'), 'Expense'),
          h('button.fin-btn.solid', { type: 'button', onclick: () => bulkIncome(render) }, ico('plus'), 'Income'),
          h('button.fin-btn.icon', { type: 'button', title: 'Print the finance report (or save it as a PDF)', 'aria-label': 'Print the finance report', onclick: () => printReport(view.year, view.tab, current) }, ico('print')),
          h('button.fin-btn.icon', { type: 'button', title: 'Export to Excel (CSV)', 'aria-label': 'Export to Excel (CSV)', onclick: () => exportTab() }, ico('download')),
          h('button.fin-btn.icon', { type: 'button', title: 'Finance settings', 'aria-label': 'Finance settings', onclick: () => settingsDialog(render) }, ico('gear'))));
      tabs.innerHTML = '';
      [['overview', 'Overview'], ['history', 'History'], ['exp', 'Expenses'], ['inc', 'Income'], ['year', 'Year end']].forEach(([k, label]) => {
        tabs.appendChild(h('button.fin-tab' + (view.tab === k ? '.on' : ''), { type: 'button', role: 'tab', 'aria-selected': view.tab === k ? 'true' : 'false', onclick: () => { view.tab = k; render(); main.scrollTop = 0; } }, label));
      });
      main.innerHTML = '';
      current = VIEWS[view.tab](render);
      main.appendChild(current);
    }
    // what Print and Export act on: the open tab
    let current = null;
    function exportTab() {
      const csv = current && current.csv ? current.csv() : null;
      if (!csv) { ui().toast('Nothing to export on this tab.'); return; }
      ui().saveFile(`${current.fileName}-${U.today()}.csv`, csv, 'text/csv');
    }
    render();
    win.refresh = render;
    return win;
  }

  /* ---------- Overview ---------- */
  function kpi(label, value, sub, cls = '') {
    return h('div.fin-kpi' + cls, h('span.fin-kpi-l', label), h('b.fin-kpi-v', value || '—'), sub ? h('span.fin-kpi-s', sub) : null);
  }
  function change(cur, prev, upGood = true) {
    if (!Number.isFinite(cur) || !Number.isFinite(prev) || !prev) return null;
    const d = (cur - prev) / Math.abs(prev);
    const good = d === 0 ? null : (d > 0) === upGood;
    return h('span.fin-chg' + (good === null ? '' : good ? '.good' : '.bad'), `${d > 0 ? '▲' : d < 0 ? '▼' : '='} ${Math.abs(d * 100).toFixed(1)}%`);
  }

  function overviewView(render) {
    const y = view.year;
    const last = lastMonth(y);
    const wrap = h('div.fin-page');
    if (last < 0) {
      wrap.appendChild(emptyState(y, render));
      return wrap;
    }
    const s = summarize(y);
    const hasPrev = lastMonth(y - 1) >= 0;
    const p = hasPrev ? summarize(y - 1, last) : null;
    const vs = hasPrev ? `vs ${monthName(0)}–${monthName(last)} ${y - 1}` : '';
    const sub = (cur, prev, upGood, extra) => h('span', change(cur, prev, upGood), (prev !== undefined && hasPrev && Number.isFinite(prev) && prev) ? ' ' + vs : '', extra || '');

    wrap.appendChild(h('section.fin-kpis',
      kpi('Balance', money(s.balance, 0), h('span', s.income ? `Profit ${pct(s.margin)} of income` : 'No income yet'), s.balance >= 0 ? '.hero' : '.hero.neg'),
      kpi('Income', money(s.income, 0), sub(s.income, p && p.income, true), '.inc'),
      kpi('Expenses', money(s.expense, 0), sub(s.expense, p && p.expense, false), '.exp'),
      kpi('Hogs shipped', n(s.shipped), sub(s.shipped, p && p.shipped, true, hasPrev ? '' : 'Hog sales and cripples')),
      kpi('Profit / hog', money(s.profitPerHog), sub(s.profitPerHog, p && p.profitPerHog, true)),
      kpi('Feed cost / hog', money(s.feedPerHog), sub(s.feedPerHog, p && p.feedPerHog, false, hasPrev ? '' : `${money(s.feedCost, 0)} feed in total`)),
      fcrTile(y, last, s, hasPrev)));

    // monthly chart
    const chart = h('section.fin-card.fin-chart-card',
      h('div.fin-card-head', h('h2', 'Income and Expenses by month'),
        h('div.fin-legend', h('span', h('i', { style: { background: INCOME } }), 'Income'), h('span', h('i', { style: { background: EXPENSE } }), 'Expenses'))),
      monthChart(s.months));
    const catCard = h('section.fin-card',
      h('div.fin-card-head', h('h2', 'Expense'), h('span.fin-muted', `${money(s.expense, 0)} in ${s.nExp} bill${s.nExp === 1 ? '' : 's'}`)),
      barList(s.byCat.map((c) => ({ label: c.name, value: c.total, tag: c.feed ? 'feed' : '', onClick: () => { view.tab = 'exp'; view.exp = { month: '', cat: String(c.code), company: '', q: '' }; render(); } })), s.expense, undefined, EXPENSE));
    const incCard = h('section.fin-card',
      h('div.fin-card-head', h('h2', 'Income'), h('span.fin-muted', `${money(s.income, 0)} from ${s.nInc} cheque${s.nInc === 1 ? '' : 's'}`)),
      barList(Object.entries(STREAMS).map(([k, st]) => ({ label: st.label, value: s.streams[k].total, note: `${n(s.streams[k].head)} head`, onClick: () => { view.tab = 'inc'; view.stream = k; render(); } })).filter((x) => x.value), s.income, undefined, INCOME),
      h('div.fin-mini-grid',
        mini('Average $ / hog sold', money(s.hog.perHog)), mini('Average weight', Number.isFinite(s.hog.avgWt) ? n(s.hog.avgWt, 1) + ' kg' : ''), mini('Average index', n(s.hog.index, 1)),
        mini('Average price', s.hog.price ? money(s.hog.price, 3) + ' / kg' : ''), mini('Income / sow / year', s.sows ? money(s.incomePerSow, 0) : ''), mini('Hogs / sow / year', s.sows ? n(s.shippedPerSow, 1) : '')));
    wrap.append(chart, h('div.fin-two', catCard, incCard));

    // monthly report table (REPORT sheet: Month, Balance, Income, Expense, $/hog, index, weight, hogs, profit / hog, cost / hog)
    const months = s.months.filter((m) => m.m <= last);
    const cols = [
      ['Month', (m) => monthName(m.m)], ['Income', (m) => money(m.income)], ['Expenses', (m) => money(m.expense)], ['Balance', (m) => money(m.income - m.expense)],
      ['Hogs shipped', (m) => n(m.shipped)], ['Income / hog', (m) => (m.shipped ? money(m.income / m.shipped) : '')], ['Cost / hog', (m) => (m.shipped ? money(m.expense / m.shipped) : '')],
      ['Profit / hog', (m) => (m.shipped ? money((m.income - m.expense) / m.shipped) : '')], ['Avg index', (m) => (m.idxHead ? n(m.idx / m.idxHead, 1) : '')], ['Avg weight', (m) => (m.wtHead ? n(m.wt / m.wtHead, 1) : '')],
    ];
    const tot = { m: -1, income: s.income, expense: s.expense, shipped: s.shipped, idx: U.sum(months.map((m) => m.idx)), idxHead: U.sum(months.map((m) => m.idxHead)), wt: U.sum(months.map((m) => m.wt)), wtHead: U.sum(months.map((m) => m.wtHead)) };
    const table = h('table.fin-table',
      h('thead', h('tr', cols.map(([l], i) => h('th', { class: i ? 'num' : null }, l)))),
      h('tbody', months.map((m) => h('tr', { class: m.recs ? null : 'dim' }, cols.map(([, f], i) => h('td', { class: (i ? 'num' : '') + (i === 3 && m.income - m.expense < 0 ? ' neg' : '') }, f(m)))))),
      h('tfoot', h('tr', cols.map(([, f], i) => h('td', { class: i ? 'num' : null }, i ? f(tot) : 'Total')))));
    wrap.appendChild(h('section.fin-card', h('div.fin-card-head', h('h2', 'Monthly report'), h('span.fin-muted', 'Hogs shipped = hog sales and cripples')), h('div.fin-scroll', table)));
    wrap.printNode = () => table.cloneNode(true);
    wrap.printTitle = `Monthly finance report ${y}`;
    wrap.fileName = `finance-monthly-${y}`;
    wrap.csv = () => U.csv([cols.map(([l]) => l), ...months.map((m) => cols.map(([, f]) => f(m))), cols.map(([, f], i) => (i ? f(tot) : 'Total'))]);
    return wrap;
  }
  /** The months the feed conversion can use: up to the last month with feed entered (sales often run ahead of it). */
  function lastFeedMonth(y) {
    const feed = new Set(cats().filter((c) => c.feed).map((c) => c.code));
    let m = -1;
    for (const r of recsOf(y, 'exp')) if (feed.has(Number(r.cat))) m = Math.max(m, +r.date.slice(5, 7) - 1);
    return m;
  }
  /** Feed conversion of a year (live, whole herd), counted only up to the last month with feed entered. */
  function feedConvOf(y, upto, s) {
    const fm = Math.min(lastFeedMonth(y), upto);
    if (fm < 0) return null;
    const fc = (fm === upto && s ? s : summarize(y, fm)).feedConv;
    return fc.kg ? { ...fc, upto: fm } : null;
  }
  function fcrTile(y, last, s, hasPrev) {
    const fc = feedConvOf(y, last, s);
    if (!fc) return kpi('Feed conversion', '', 'no feed quantities entered');
    const prev = hasPrev ? feedConvOf(y - 1, fc.upto) : null;
    const part = fc.upto < last ? `${monthName(0)}–${monthName(fc.upto)}` : '';
    return kpi('Feed conversion', n(fc.live, 2), h('span', prev ? change(fc.live, prev.live, false) : null, prev ? ' ' : '',
      [fc.pounds ? 'live (lb year)' : `${n(fc.carcass, 2)} carcass`, `${n(fc.perHog, 0)} kg/hog`, part].filter(Boolean).join(' · ')));
  }

  function mini(label, value) { return h('div.fin-mini', h('span', label), h('b', value || '—')); }

  /* ---------- History: every year on file, side by side ---------- */
  function historyView(render) {
    const wrap = h('div.fin-page');
    const ys = years().filter((y) => lastMonth(y) >= 0);
    if (!ys.length) { wrap.appendChild(emptyState(view.year, render)); return wrap; }
    const rows = ys.map((y) => { const s = summarize(y); return { y, s, last: lastMonth(y), recs: s.nExp + s.nInc, income: s.income, expense: s.expense, shipped: s.shipped }; });
    const sum = (f) => U.sum(rows.map((r) => f(r.s)));
    const T = { income: sum((s) => s.income), expense: sum((s) => s.expense), shipped: sum((s) => s.shipped), feed: sum((s) => s.feedCost), feedKg: sum((s) => s.feedConv.kg), liveKg: sum((s) => (s.feedConv.kg ? s.feedConv.liveKg : 0)) };
    T.balance = T.income - T.expense;
    const span = ys.length > 1 ? `${ys[0]}–${ys[ys.length - 1]}` : String(ys[0]);
    const partial = (r) => r.last < 11 && r.y >= +U.today().slice(0, 4);
    const full = rows.filter((r) => !partial(r)); // records compare whole years only
    const pick = (list, f, best) => list.filter((r) => Number.isFinite(f(r.s))).sort((a, b) => (best ? f(b.s) - f(a.s) : f(a.s) - f(b.s)))[0];
    const best = pick(full, (s) => s.balance, true); const worst = pick(full, (s) => s.balance, false);
    const goTo = (y) => { setYear(y); view.tab = 'overview'; render(); };

    wrap.appendChild(h('section.fin-kpis',
      kpi(`Balance ${span}`, money(T.balance, 0), h('span', `Profit ${pct(T.balance / T.income)} of income`), T.balance >= 0 ? '.hero' : '.hero.neg'),
      kpi('Income', money(T.income, 0), `${ys.length} year${ys.length === 1 ? '' : 's'} on file`, '.inc'),
      kpi('Expenses', money(T.expense, 0), `${money(T.feed, 0)} of it feed`, '.exp'),
      kpi('Hogs shipped', n(T.shipped), `${n(T.shipped / ys.length)} a year on average`),
      kpi('Profit / hog', money(T.balance / T.shipped), 'all years together'),
      kpi('Feed cost / hog', money(T.feed / T.shipped), 'all years together'),
      kpi('Feed conversion', T.liveKg ? n(T.feedKg / T.liveKg, 2) : '', 'live, all years together')));

    // bars or lines: the switch redraws just the chart, and this computer remembers the choice
    const graph = () => pairChart(rows, { mode: histChart(), label: (i, narrow) => (narrow ? `'${String(rows[i].y).slice(2)}` : String(rows[i].y)), title: (i) => `${rows[i].y}${partial(rows[i]) ? ` (${monthName(0)}–${monthName(rows[i].last)})` : ''}`, aria: 'Income and expenses by year' });
    const legend = h('div.fin-legend');
    const toggle = h('div.fin-toggle', { role: 'group', 'aria-label': 'Chart type' });
    let plot = graph();
    const paint = () => {
      const mode = histChart();
      legend.innerHTML = '';
      legend.append(h('span', h('i' + (mode === 'line' ? '.ln' : ''), { style: { background: INCOME } }), 'Income'), h('span', h('i' + (mode === 'line' ? '.ln' : ''), { style: { background: EXPENSE } }), 'Expenses'));
      toggle.innerHTML = '';
      for (const [k, label, icon] of [['bar', 'Bar graph', 'bars'], ['line', 'Line graph', 'lines']]) {
        toggle.appendChild(h('button' + (mode === k ? '.on' : ''), { type: 'button', 'aria-pressed': mode === k ? 'true' : 'false', title: `Show a ${label.toLowerCase()}`,
          onclick: () => { if (histChart() === k) return; histChart(k); const next = graph(); plot.replaceWith(next); plot = next; paint(); } }, ico(icon), h('span', label)));
      }
    };
    paint();
    const chart = h('section.fin-card.fin-chart-card',
      h('div.fin-card-head', h('h2', 'Income and Expenses by year'), h('div.fin-chart-tools', legend, toggle)), plot);
    wrap.appendChild(chart);

    // the barn's records: best and worst whole years
    const rec = (label, r, value, note) => (r ? h('button.fin-rec', { type: 'button', title: `Open ${r.y}`, onclick: () => goTo(r.y) }, h('span', label), h('b', String(r.y)), h('em', value), note ? h('small', note) : null) : null);
    const most = pick(full, (s) => s.shipped, true); const topHog = pick(full, (s) => s.profitPerHog, true);
    const lowFeed = pick(full.filter((r) => r.s.shipped), (s) => s.feedPerHog, false); const topInc = pick(full, (s) => s.income, true);
    wrap.appendChild(h('section.fin-card',
      h('div.fin-card-head', h('h2', 'Barn records'), h('span.fin-muted', full.length < rows.length ? 'Whole years only; click a year to open it' : 'Click a year to open it')),
      h('div.fin-recs',
        rec('Best year', best, money(best && best.s.balance, 0), 'balance'),
        rec('Hardest year', worst, money(worst && worst.s.balance, 0), 'balance'),
        rec('Most income', topInc, money(topInc && topInc.s.income, 0)),
        rec('Most hogs shipped', most, n(most && most.s.shipped)),
        rec('Best profit / hog', topHog, money(topHog && topHog.s.profitPerHog)),
        rec('Lowest feed cost / hog', lowFeed, money(lowFeed && lowFeed.s.feedPerHog)))));

    // year by year (the workbooks' REPORT figures)
    const cols = [
      ['Year', (r) => (r.y === 'Total' ? 'Total' : `${r.y}${partial(r) ? ` (to ${monthName(r.last)})` : ''}`)],
      ['Sows', (r) => (r.s.sows ? n(r.s.sows) : '')], ['Hogs shipped', (r) => n(r.s.shipped)],
      ['Income', (r) => money(r.s.income, 0)], ['Expenses', (r) => money(r.s.expense, 0)], ['Balance', (r) => money(r.s.balance, 0)], ['Profit', (r) => pct(r.s.margin)],
      ['Income / hog', (r) => money(r.s.incomePerHog)], ['Cost / hog', (r) => money(r.s.costPerHog)], ['Profit / hog', (r) => money(r.s.profitPerHog)], ['Feed / hog', (r) => money(r.s.feedPerHog)], ['Feed conv.', (r) => (r.s.feedConv && r.s.feedConv.kg ? n(r.s.feedConv.live, 2) : '')],
      ['Hogs / sow', (r) => (r.s.sows ? n(r.s.shippedPerSow, 1) : '')], ['Income / sow', (r) => (r.s.sows ? money(r.s.incomePerSow, 0) : '')], ['$ / hog sold', (r) => money(r.s.hog.perHog)], ['Avg index', (r) => n(r.s.hog.index, 1)],
    ];
    const per = (a, b) => (b ? a / b : NaN);
    const tot = { y: 'Total', s: { sows: 0, shipped: T.shipped, income: T.income, expense: T.expense, balance: T.balance, margin: per(T.balance, T.income), incomePerHog: per(T.income, T.shipped), costPerHog: per(T.expense, T.shipped),
      profitPerHog: per(T.balance, T.shipped), feedPerHog: per(T.feed, T.shipped), feedConv: { kg: T.feedKg, live: per(T.feedKg, T.liveKg) }, hog: { perHog: per(sum((s) => s.hog.total), sum((s) => s.hog.head)), index: NaN } } };
    const list = [...rows].reverse();
    const table = h('table.fin-table.fin-hist',
      h('thead', h('tr', cols.map(([l], i) => h('th', { class: i ? 'num' : null }, l)))),
      h('tbody', list.map((r) => h('tr', { tabindex: 0, title: `Open ${r.y}`, onclick: () => goTo(r.y), onkeydown: (e) => { if (e.key === 'Enter') goTo(r.y); } },
        cols.map(([l, f], i) => h('td', { class: (i ? 'num' : 'yr') + ((l === 'Balance' || l === 'Profit / hog') && r.s.balance < 0 ? ' neg' : '') }, f(r)))))),
      h('tfoot', h('tr', cols.map(([, f], i) => h('td', { class: i ? 'num' : null }, f(tot))))));
    wrap.appendChild(h('section.fin-card', h('div.fin-card-head', h('h2', 'Year by year'), h('span.fin-muted', 'Hogs shipped = hog sales and cripples · click a year to open it')), h('div.fin-scroll', table)));
    wrap.printNode = () => table.cloneNode(true);
    wrap.printTitle = `Barn history ${span}`;
    wrap.fileName = `finance-history-${span}`;
    wrap.csv = () => U.csv([cols.map(([l]) => l), ...list.map((r) => cols.map(([, f]) => f(r))), cols.map(([, f]) => f(tot))]);
    return wrap;
  }

  function emptyState(y, render) {
    const has = S.store.fin().some((r) => MONEY.has(r.kind));
    return h('div.fin-empty',
      h('div.fin-empty-ico', { html: '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="2.5" y="6" width="19" height="12" rx="2" fill="none" stroke="currentColor" stroke-width="1.6"/><circle cx="12" cy="12" r="2.8" fill="none" stroke="currentColor" stroke-width="1.6"/><path d="M6 9.5v5M18 9.5v5" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg>' }),
      h('h2', has ? `Nothing recorded for ${y} yet` : 'Start your farm\'s income and expense book'),
      h('p', has ? 'Pick another year at the top, or add this year\'s first bill or cheque.' : 'Import the Expense & Income workbook you use now (.xls or .xlsx), or start typing bills and cheques here.'),
      h('div.fin-empty-btns',
        h('button.fin-btn.solid', { type: 'button', onclick: () => importDialog(render) }, ico('upload'), 'Import Excel workbook'),
        h('button.fin-btn', { type: 'button', onclick: () => bulkExpenses(render) }, ico('plus'), 'Add expenses'),
        h('button.fin-btn', { type: 'button', onclick: () => bulkIncome(render) }, ico('plus'), 'Add income')));
  }

  /** Grouped monthly bars (income and expenses), with a hover card per month. */
  function monthChart(months) {
    return pairChart(months, { label: (i, narrow) => (narrow ? monthName(i)[0] : monthName(i)), title: (i) => monthName(i) + ' ' + view.year, aria: 'Income and expenses by month' });
  }
  /**
   * Grouped bars of income and expenses, one group per item (a month or a year), with a hover card per group.
   * o.mode 'line' draws two lines instead of bars. Drawn at the box's own width so text stays readable.
   * items: { income, expense, shipped, recs }.
   */
  function pairChart(items, o) {
    const line = o.mode === 'line';
    const box = h('div.fin-chart');
    const tip = h('div.fin-tip', { hidden: true });
    let geo = null;
    const short = (v) => (v >= 1e6 ? `$${+(v / 1e6).toFixed(1)}M` : v >= 1e3 ? `$${+(v / 1e3).toFixed(0)}k` : `$${v}`);
    function draw(W) {
      const narrow = W < 560;
      const H = narrow ? 220 : 280; const pad = { l: narrow ? 46 : 60, r: 6, t: 12, b: 28 };
      const iw = W - pad.l - pad.r; const ih = H - pad.t - pad.b;
      const max = Math.max(1, ...items.map((m) => Math.max(m.income, m.expense)));
      const step = niceStep(max / 4); const top = Math.ceil(max / step) * step;
      const y = (v) => pad.t + ih - (v / top) * ih;
      const gw = iw / items.length; const bw = Math.max(2, Math.min(26, gw * 0.34));
      geo = { W, pad, gw };
      const bar = (x, v, c) => {
        if (!v) return '';
        const yt = y(v); const base = y(0); const r = Math.min(4, (base - yt) / 2, bw / 2);
        return `<path d="M${x} ${base}V${yt + r}Q${x} ${yt} ${x + r} ${yt}H${x + bw - r}Q${x + bw} ${yt} ${x + bw} ${yt + r}V${base}Z" fill="${c}"/>`;
      };
      let svg = `<svg viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" role="img" aria-label="${U.esc(o.aria)}">`;
      // too narrow to label every group: label every 2nd / 5th one
      const every = gw >= 34 ? 1 : gw >= 17 ? 2 : 5;
      for (let v = 0; v <= top + 1e-9; v += step) svg += `<line x1="${pad.l}" x2="${W - pad.r}" y1="${y(v)}" y2="${y(v)}" class="fc-grid"/><text x="${pad.l - 8}" y="${y(v) + 4}" text-anchor="end" class="fc-ax">${short(v)}</text>`;
      items.forEach((m, i) => {
        const cx = pad.l + gw * i + gw / 2;
        svg += `<rect class="fc-hit" data-i="${i}" x="${pad.l + gw * i}" y="${pad.t}" width="${gw}" height="${ih}"/>`;
        if (!line) svg += bar(cx - bw - 1, m.income, INCOME) + bar(cx + 1, m.expense, EXPENSE);
        if (i % every === 0 || i === items.length - 1) svg += `<text x="${cx}" y="${H - 9}" text-anchor="middle" class="fc-ax">${U.esc(o.label(i, narrow))}</text>`;
      });
      svg += `<line x1="${pad.l}" x2="${W - pad.r}" y1="${y(0)}" y2="${y(0)}" class="fc-base"/>`;
      if (line) {
        // a line per series through the groups that have records, with a marker on each point
        const pts = items.map((m, i) => (m.recs ? [pad.l + gw * i + gw / 2, m] : null)).filter(Boolean);
        for (const [k, c] of [['expense', EXPENSE], ['income', INCOME]]) {
          svg += `<polyline points="${pts.map(([x, m]) => `${x},${y(m[k])}`).join(' ')}" fill="none" stroke="${c}" stroke-width="2.5" stroke-linejoin="round" stroke-linecap="round" class="fc-line"/>`;
          svg += pts.map(([x, m]) => `<circle cx="${x}" cy="${y(m[k])}" r="${narrow ? 3 : 4}" fill="${c}" class="fc-dot"/>`).join('');
        }
      }
      svg += '</svg>';
      box.innerHTML = svg;
      tip.hidden = true;
      box.appendChild(tip);
    }
    let lastW = 0;
    const ro = new ResizeObserver((es) => { const w = Math.floor(es[0].contentRect.width); if (w > 0 && w !== lastW) { lastW = w; draw(w); } });
    ro.observe(box);
    draw(760);
    const show = (i) => {
      const m = items[i];
      U.$$('.fc-hit', box).forEach((r) => r.classList.toggle('on', +r.dataset.i === i));
      if (!m.recs) { tip.hidden = true; return; }
      tip.innerHTML = '';
      tip.append(h('b', o.title(i)),
        h('div', h('i', { style: { background: INCOME } }), 'Income', h('span', money(m.income, 0))),
        h('div', h('i', { style: { background: EXPENSE } }), 'Expenses', h('span', money(m.expense, 0))),
        h('div.sum', 'Balance', h('span', money(m.income - m.expense, 0))),
        m.shipped ? h('div.sum', 'Hogs shipped', h('span', n(m.shipped))) : null);
      tip.hidden = false;
      const x = geo.pad.l + geo.gw * i + geo.gw / 2;
      tip.style.left = x + 'px';
      tip.classList.toggle('flip', x > geo.W * 0.6);
    };
    box.addEventListener('pointerover', (e) => { const r = e.target.closest('.fc-hit'); if (r) show(+r.dataset.i); });
    box.addEventListener('pointerleave', () => { tip.hidden = true; U.$$('.fc-hit.on', box).forEach((r) => r.classList.remove('on')); });
    return box;
  }
  function niceStep(raw) {
    const p = Math.pow(10, Math.floor(Math.log10(raw || 1)));
    const f = raw / p;
    return (f <= 1 ? 1 : f <= 2 ? 2 : f <= 2.5 ? 2.5 : f <= 5 ? 5 : 10) * p;
  }
  /** Horizontal bars: label, bar, amount and share of the total. */
  function barList(items, total, fmt = (v) => money(v, 0), color = '') {
    if (!items.length) return h('p.fin-muted', 'Nothing yet.');
    const max = Math.max(...items.map((x) => x.value));
    return h('ul.fin-bars', items.map((x) => h('li', h('button', { type: 'button', onclick: x.onClick, title: `Show ${x.label}` },
      h('span.fb-l', x.label, x.tag ? h('em', x.tag) : null),
      h('span.fb-track', h('span.fb-fill', { style: { width: Math.max(0.5, (x.value / max) * 100) + '%', background: color || null } })),
      h('span.fb-v', fmt(x.value), h('small', x.note || pct(x.value / total)))))));
  }

  /* ---------- Expenses ---------- */
  function filterBar(state, opts, onChange) {
    const sel = (key, label, options) => h('label.fin-f', h('span', label), h('select', { onchange: (e) => { state[key] = e.target.value; onChange(); } },
      h('option', { value: '' }, 'All'), options.map(([v, t]) => h('option', { value: v, selected: String(v) === String(state[key]) ? 'selected' : null }, t))));
    const q = h('input', { type: 'search', placeholder: opts.placeholder || 'Search', value: state.q, 'aria-label': 'Search' });
    q.addEventListener('input', U.debounce(() => { state.q = q.value; onChange(true); }, 200));
    return h('div.fin-filters',
      h('label.fin-search', ico('search'), q),
      opts.months ? sel('month', 'Month', opts.months.map((m) => [String(m), monthName(m)])) : null,
      opts.cats ? sel('cat', 'Type', opts.cats.map((c) => [String(c.code), `${c.code} · ${c.name}`])) : null,
      opts.companies ? sel('company', 'Company', opts.companies.map((c) => [c, c])) : null,
      (state.q || state.month || state.cat || state.company) ? h('button.fin-clear', { type: 'button', onclick: () => { Object.keys(state).forEach((k) => { state[k] = ''; }); onChange(); } }, 'Clear filters') : null);
  }
  const distinct = (arr) => [...new Set(arr.filter(Boolean))].sort(U.natCmp);
  const monthsIn = (recs) => [...new Set(recs.map((r) => +r.date.slice(5, 7) - 1))].sort((a, b) => a - b);

  function expensesView(render) {
    const all = recsOf(view.year, 'exp');
    const f = view.exp;
    const wrap = h('div.fin-page');
    const usedCats = new Set(all.map((r) => Number(r.cat) || 0));
    const filters = filterBar(f, { placeholder: 'Product, company or note', months: monthsIn(all), cats: cats().filter((c) => usedCats.has(c.code)), companies: distinct(all.map((r) => r.company)) }, (typing) => { if (typing) update(); else render(); });
    const stats = h('div.fin-stats');
    const columns = [
      { label: 'Date', value: (r) => r.date, render: (r) => U.fmt(r.date) },
      { label: 'Product', value: (r) => r.item },
      { label: 'Company', value: (r) => r.company },
      { label: 'Quantity', num: true, value: (r) => r.qty ?? '', render: (r) => n(r.qty, r.qty % 1 ? 3 : 0) },
      { label: 'Unit', value: (r) => r.unit },
      { label: 'Total $', num: true, value: (r) => r.total, render: (r) => money(r.total) },
      { label: '$ / unit', num: true, value: (r) => (r.qty ? r.total / r.qty : ''), render: (r) => (r.qty ? money(r.total / r.qty, r.total / r.qty < 10 ? 3 : 2) : '') },
      { label: 'Type', value: (r) => Number(r.cat) || 0, render: (r) => h('span.fin-chip', `${r.cat || '–'} · ${catName(r.cat)}`) },
      { label: 'Note', value: (r) => [r.tag, r.note].filter(Boolean).join(' · ') },
    ];
    const grid = ui().grid({ columns, rows: [], cls: 'fin-grid', rowKey: (r) => r.id, emptyText: all.length ? 'No expenses match these filters.' : `No expenses recorded for ${view.year}.`, onRowClick: (r) => viewExpense(r, render) });
    function rows() {
      const q = f.q.trim().toLowerCase();
      return all.filter((r) => (!f.month || +r.date.slice(5, 7) - 1 === +f.month) && (!f.cat || String(Number(r.cat) || 0) === f.cat) && (!f.company || r.company === f.company)
        && (!q || [r.item, r.company, r.unit, r.tag, r.note, catName(r.cat)].some((x) => String(x || '').toLowerCase().includes(q))))
        .sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : U.natCmp(a.item, b.item)));
    }
    function update() {
      const list = rows();
      grid.update(list);
      const total = U.sum(list.map((r) => r.total));
      const units = {}; list.forEach((r) => { if (r.qty) { const u = (r.unit || '').toUpperCase(); units[u] = (units[u] || 0) + r.qty; } });
      const unitKeys = Object.keys(units);
      stats.innerHTML = '';
      stats.append(...[h('span', h('b', n(list.length)), list.length === 1 ? ' bill' : ' bills'), h('span', 'Total ', h('b', money(total))),
        unitKeys.length === 1 && unitKeys[0] ? h('span', h('b', n(units[unitKeys[0]], 1)), ' ' + unitKeys[0].toLowerCase(), ' · average ', h('b', money(total / units[unitKeys[0]], 3)), ' / ' + unitKeys[0].toLowerCase()) : null].filter(Boolean));
    }
    update();
    wrap.append(h('section.fin-card.fin-list-card', filters, stats, grid));
    wrap.printNode = () => tableOf(columns, rows(), `Expenses ${view.year}`);
    wrap.printTitle = `Expenses ${view.year}`;
    wrap.fileName = `expenses-${view.year}`;
    wrap.csv = () => U.csv([['Date', 'Product', 'Company', 'Quantity', 'Unit', 'Total $', '$ / unit', 'Type', 'Type name', 'Type 2', 'Note'],
      ...rows().map((r) => [r.date, r.item, r.company, r.qty ?? '', r.unit, r.total, r.qty ? +(r.total / r.qty).toFixed(4) : '', r.cat || '', catName(r.cat), r.tag || '', r.note || ''])]);
    return wrap;
  }
  /** A plain table of grid rows, for printing. */
  function tableOf(columns, rows) {
    return h('table', h('thead', h('tr', columns.map((c) => h('th', c.label)))),
      h('tbody', rows.map((r) => h('tr', columns.map((c) => { const v = c.render ? c.render(r) : c.value(r); return h('td', { style: c.num ? { textAlign: 'right' } : null }, v instanceof Node ? v.textContent : v ?? ''); })))));
  }

  /* ---------- entry dialogs ---------- */
  function datalist(id, values) { return h('datalist', { id }, distinct(values).map((v) => h('option', { value: v }))); }
  function moneyInput(id, v) { return ui().input(id, v === null || v === undefined || v === '' ? '' : String(v), { inputmode: 'decimal', autocomplete: 'off' }); }
  function dialogFoot(isNew, save, del) {
    return [
      { label: 'Save', primary: true, onClick: () => save(false) },
      isNew ? { label: 'Save and add another', onClick: () => save(true) } : null,
      del ? { label: 'Delete', cls: 'danger', onClick: del } : null,
      { label: 'Cancel', right: true },
    ].filter(Boolean);
  }
  /** New bills and cheques start on today's date, whatever year is on screen. */
  function defaultDate() { return U.today(); }
  /**
   * Bills and cheques dated in another year than this one are easy to enter by mistake: ask first.
   * Resolves true to go ahead.
   */
  async function confirmYears(dates) {
    const cur = +U.today().slice(0, 4);
    const other = [...new Set(dates.map((d) => +d.slice(0, 4)))].filter((y) => y !== cur).sort((a, b) => a - b);
    if (!other.length) return true;
    const what = dates.length === 1 ? 'This is dated' : `${dates.filter((d) => +d.slice(0, 4) !== cur).length} of these are dated`;
    return ui().confirmBox('Check the year', `${what} ${other.join(', ')}, not ${cur}.\n\nSave in ${other.join(', ')} anyway?`, `Save in ${other.join(', ')}`);
  }

  /**
   * A record opens read-only; the pencil beside the X (or Edit) opens the form.
   * rows: [label, value] pairs; empty values are left out.
   */
  function viewDialog(title, rows, onEdit) {
    const body = h('dl.fin-view', rows.filter(([, v]) => v !== '' && v !== null && v !== undefined && v !== '—')
      .map(([l, v]) => [h('dt', l), h('dd', v instanceof Node ? v : String(v))]));
    const edit = () => { m.close(); onEdit(); };
    const m = ui().modal({ title, width: 520, cls: 'fin-dlg', body, buttons: [{ label: 'Close', primary: true }] });
    const pencil = h('button.dlg-edit', { type: 'button', title: 'Edit', 'aria-label': 'Edit', onclick: edit }, ico('pencil'));
    const bar = m.box.querySelector('.dlg-title');
    bar.insertBefore(pencil, bar.querySelector('.dlg-x'));
    return m;
  }
  const changedLine = (r) => (r.updated ? U.fmtDT(r.updated) : '');

  function viewExpense(r, render) {
    const per = r.qty ? r.total / r.qty : null;
    viewDialog('Expense', [
      ['Date', U.fmt(r.date)], ['Product', r.item], ['Company', r.company],
      ['Quantity', r.qty ? `${n(r.qty, r.qty % 1 ? 3 : 0)} ${r.unit || ''}`.trim() : ''],
      ['Total', h('b', money(r.total))], ['Price', per !== null ? `${money(per, per < 10 ? 3 : 2)} per ${(r.unit || 'unit').toLowerCase()}` : ''],
      ['Type', `${r.cat || '–'} · ${catName(r.cat)}`], ['Type 2', r.tag], ['Note', r.note], ['Last changed', changedLine(r)],
    ], () => editExpense(r, render));
  }
  function viewIncome(r, render) {
    const hog = r.stream === 'hogs';
    const m2 = (v, d = 2) => (Number.isFinite(v) ? money(v, d) : '');
    viewDialog(STREAMS[r.stream] ? STREAMS[r.stream].label : 'Income', [
      ['Date', U.fmt(r.date)], ['Company', r.company], ['Unit', r.unit], ['Head', n(r.head)],
      ['Cheque total', h('b', money(r.total))], ['Per head', r.head ? money(r.total / r.head) : ''],
      ['Average weight', Number.isFinite(r.avgWt) ? n(r.avgWt, 1) + ' kg' : ''], ['Total weight', Number.isFinite(r.totalWt) ? n(r.totalWt, 1) + ' kg' : ''],
      ...(hog ? [['Index', n(r.index, 1)], ['Price', Number.isFinite(r.price) ? money(r.price, 3) + ' / kg' : ''], ['Fat', n(r.fat, 0)], ['Lean', n(r.lean, 0)],
        ['Health bonus', Number.isFinite(r.bonus) ? `${m2(r.bonus)} / hog` : ''], ['Lean incentive', Number.isFinite(r.leanInc) ? `${m2(r.leanInc)} / hog` : '']] : [['Outstanding', r.outstanding]]),
      ['Note', r.note], ['Last changed', changedLine(r)],
    ], () => editIncome(r, render));
  }
  function editExpense(rec, render, preset) {
    const isNew = !rec;
    const r = rec || { kind: 'exp', date: (preset && preset.date) || defaultDate(), item: '', company: '', qty: null, unit: '', total: null, cat: '' };
    const past = S.store.fin().filter((x) => x.kind === 'exp');
    const date = ui().dateInput('fe-date', r.date);
    const item = ui().input('fe-item', r.item, { list: 'fe-items', autocomplete: 'off', placeholder: 'e.g. Soya, Duplocillin' });
    const company = ui().input('fe-company', r.company, { list: 'fe-companies', autocomplete: 'off' });
    const qty = moneyInput('fe-qty', r.qty);
    const unit = ui().input('fe-unit', r.unit, { list: 'fe-units', autocomplete: 'off', placeholder: 'TON, KGS, BOTTLES …' });
    const total = moneyInput('fe-total', r.total);
    const per = h('output.fin-out');
    const cat = ui().select('fe-cat', [['', 'Pick a type…'], ...cats().map((c) => [String(c.code), `${c.code} · ${c.name}${c.feed ? '  (feed)' : ''}`])], r.cat ? String(r.cat) : '');
    const tag = ui().input('fe-tag', r.tag || '', { autocomplete: 'off', list: 'fe-tags' });
    const note = ui().input('fe-note', r.note || '', { autocomplete: 'off' });
    const info = h('div.fin-hint');
    const calc = () => { const q = num(qty.value); const t = num(total.value); per.textContent = q && t !== null ? `${money(t / q, t / q < 10 ? 3 : 2)} per ${(unit.value || 'unit').toLowerCase()}` : '—'; };
    // a product bought before fills in its company, unit and type, and shows the last price paid
    item.addEventListener('change', () => {
      const prev = past.filter((x) => x.item.toLowerCase() === item.value.trim().toLowerCase() && x.id !== r.id).sort((a, b) => (a.date < b.date ? 1 : -1))[0];
      if (!prev) { info.textContent = ''; return; }
      if (!company.value) company.value = prev.company || '';
      if (!unit.value) unit.value = prev.unit || '';
      if (!cat.value && prev.cat) cat.value = String(prev.cat);
      info.textContent = `Last bought ${U.fmt(prev.date)}: ${n(prev.qty, prev.qty % 1 ? 3 : 0)} ${prev.unit} for ${money(prev.total)}${prev.qty ? ` (${money(prev.total / prev.qty, 3)} / ${prev.unit.toLowerCase()})` : ''} from ${prev.company}.`;
      calc();
    });
    [qty, total, unit].forEach((x) => x.addEventListener('input', calc));
    calc();
    const form = h('div.form.fin-form.fin-big',
      ui().field('Date', date), ui().field('Product', item), info, ui().field('Company', company),
      h('div.fin-row2', ui().field('Quantity', qty), ui().field('Unit', unit)),
      h('div.fin-row2', ui().field('Total $', total), h('div.frow', h('span.flabel', 'Price'), per)),
      ui().field('Type', cat), ui().field('Type 2', tag, 'Optional second tag, e.g. RESPOND or SURGE'), ui().field('Note', note),
      datalist('fe-items', past.map((x) => x.item)), datalist('fe-companies', past.map((x) => x.company)), datalist('fe-units', ['TON', 'KGS', 'BUSHELS', 'BOTTLES', 'EACH', 'ANIMALS', ...past.map((x) => x.unit)]), datalist('fe-tags', past.map((x) => x.tag)));
    async function save(again) {
      const d = date.value; const t = num(total.value);
      if (!d) { ui().toast('Type the date of the bill.', 'error'); date.focus(); return true; }
      if (!item.value.trim()) { ui().toast('Type what was bought.', 'error'); item.focus(); return true; }
      if (t === null) { ui().toast('Type the total of the bill.', 'error'); total.focus(); return true; }
      if (!cat.value) { ui().toast('Pick the expense type.', 'error'); cat.focus(); return true; }
      const out = { ...r, kind: 'exp', date: d, item: item.value.trim(), company: company.value.trim(), qty: num(qty.value), unit: unit.value.trim().toUpperCase(), total: Math.round(t * 100) / 100, cat: +cat.value, tag: tag.value.trim().toUpperCase() };
      if (note.value.trim()) out.note = note.value.trim(); else delete out.note;
      if (!isNew) out.hand = true; // changed in SwineOS: a later Excel import leaves it alone
      if ((isNew || r.date.slice(0, 4) !== d.slice(0, 4)) && !(await confirmYears([d]))) return true;
      const fresh = lastMonth(+d.slice(0, 4)) < 0;
      await S.store.saveFin(out);
      const moved = followYear(d, fresh);
      render();
      S.store.log(`${isNew ? 'Added' : 'Edited'} expense ${out.item}${out.company ? ' from ' + out.company : ''}: ${money(out.total)}, dated ${U.fmt(d)}`);
      ui().toast(`${isNew ? 'Added' : 'Saved'} ${out.item}: ${money(out.total)}.${moved}`, 'ok');
      if (again) setTimeout(() => editExpense(null, render, { date: d }), 0);
      return false;
    }
    ui().modal({ title: isNew ? 'New expense' : 'Edit expense', width: 720, cls: 'fin-dlg', body: form, buttons: dialogFoot(isNew, save, isNew ? null : () => remove(r, `${r.item} (${money(r.total)})`, render)) });
  }

  /**
   * Bulk entry: a table, one record per row, saved together. An empty date takes the row above's; Enter moves to the
   * next box (and adds a row at the end); rows copied from Excel can be pasted in, filling across and down from the box.
   * cfg: { title, hint, cols: [{ k, label, w, num, list, options, hog, nonHog }], lists, past, onRow(tr, k, past), toRec(v, d) -> { rec, bad },
   *        need: { key: 'name' }, firstKey, preset, render, saved(recs) -> toast text }
   */
  function bulkDialog(cfg) {
    const COLS = cfg.cols;
    const tbody = h('tbody');
    const sum = h('div.fin-bulk-sum');
    const firstDate = (cfg.preset && cfg.preset.date) || defaultDate();
    function cell(tr, c) {
      let el;
      if (c.k === 'date') el = ui().dateInput(null, '', { 'aria-label': 'Date' });
      else if (c.options) el = ui().select(null, c.options(), '', { 'aria-label': c.label });
      else el = h('input', { autocomplete: 'off', 'aria-label': c.label, list: c.list || null, inputmode: c.num ? 'decimal' : null });
      const box = el.classList && el.classList.contains('dt-wrap') ? el.querySelector('input.dt') : el;
      box.dataset.k = c.k;
      tr.els[c.k] = box;
      return h('td', el);
    }
    /** opts.need: the boxes that make a row count (a filled-in month-end row is skipped while they are empty);
     *  opts.hints: faint example text per box (e.g. last month's quantity). */
    function addRow(vals = {}, opts = {}) {
      const tr = h('tr'); tr.els = {};
      // every row shows its date: a row without its own date takes the one above, and follows it when that one changes
      const above = tbody.rows.length ? tbody.rows[tbody.rows.length - 1].els.date.value : '';
      tr.dateAuto = !vals.date;
      vals = { ...vals, date: vals.date || above || firstDate };
      if (opts.need) { tr.need = opts.need; tr.classList.add('fin-bulk-pre'); }
      COLS.forEach((c) => tr.appendChild(cell(tr, c)));
      tr.appendChild(h('td.fin-bulk-x', h('button', { type: 'button', title: 'Remove this row', 'aria-label': 'Remove this row', tabindex: -1, onclick: () => { tr.remove(); if (!tbody.rows.length) addRow(); update(); } }, '✕')));
      tbody.appendChild(tr);
      for (const [k, v] of Object.entries(vals)) if (tr.els[k] && v !== undefined && v !== null) tr.els[k].value = v;
      for (const [k, v] of Object.entries(opts.hints || {})) if (tr.els[k] && v) tr.els[k].placeholder = v;
      COLS.forEach((c) => tr.els[c.k].addEventListener('change', () => { if (c.k === 'date') dateChanged(tr); if (cfg.onRow) cfg.onRow(tr, c.k); update(); }));
      if (cfg.onRow) cfg.onRow(tr, null);
      return tr;
    }
    const rows = () => [...tbody.rows];
    /** A date typed in a row: it is that row's own now, and the rows below that still follow take it too. */
    function dateChanged(tr) {
      tr.dateAuto = false;
      for (let next = tr.nextElementSibling; next && next.dateAuto; next = next.nextElementSibling) next.els.date.value = tr.els.date.value;
    }
    const blank = (tr) => (tr.need ? tr.need.every((k) => !String(tr.els[k].value || '').trim()) // a filled-in row counts once its own boxes are typed
      : COLS.every((c) => c.k === 'date' || c.options || c.auto || !String(tr.els[c.k].value || '').trim())); // filled-in-for-you boxes do not count
    function read() {
      let lastD = firstDate;
      return rows().map((tr) => {
        if (blank(tr)) return { tr, skip: true };
        const v = {}; COLS.forEach((c) => { v[c.k] = tr.els[c.k].disabled ? '' : String(tr.els[c.k].value || '').trim(); });
        const d = v.date || lastD; lastD = d;
        const out = cfg.toRec(v, d);
        if (!d) out.bad.unshift('date');
        return { tr, ...out };
      });
    }
    function update() {
      const list = read().filter((x) => !x.skip);
      const ok = list.filter((x) => !x.bad.length);
      sum.innerHTML = '';
      sum.append(h('span', h('b', n(ok.length)), ' ready to save'), h('span', 'Total ', h('b', money(U.sum(ok.map((x) => x.rec.total)) || 0))));
      if (list.length > ok.length) sum.append(h('span.fin-bulk-warn', `${list.length - ok.length} incomplete`));
    }
    tbody.addEventListener('input', U.debounce(update, 150));
    tbody.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter' || !['INPUT', 'SELECT'].includes(e.target.tagName)) return;
      e.preventDefault(); e.stopPropagation();
      const all = [...tbody.querySelectorAll('input:not(.dt-native):not([disabled]), select:not([disabled])')];
      const i = all.indexOf(e.target);
      if (i === all.length - 1) { const tr = addRow(); tr.els.date.focus(); } else if (i >= 0) { all[i + 1].focus(); if (all[i + 1].select) all[i + 1].select(); }
    }, true);
    tbody.addEventListener('paste', (e) => {
      const text = (e.clipboardData || window.clipboardData).getData('text');
      if (!text || (!text.includes('\t') && !text.includes('\n'))) return;
      e.preventDefault();
      const lines = text.replace(/\r/g, '').split('\n').filter((l) => l.trim());
      let tr = e.target.closest('tr');
      const startCol = COLS.findIndex((c) => c.k === e.target.dataset.k);
      lines.forEach((line, li) => {
        if (li > 0) tr = tr.nextElementSibling || addRow();
        line.split('\t').forEach((val, j) => {
          const c = COLS[startCol + j]; if (!c) return;
          let v = val.trim();
          if (c.k === 'date') { v = U.parseDate(v) || ''; if (v) tr.dateAuto = false; }
          else if (c.options) v = c.match ? c.match(v) : v;
          else if (c.num) v = v.replace(/[$,\s]/g, '');
          tr.els[c.k].value = v;
        });
        COLS.filter((c) => c.options).forEach((c) => tr.els[c.k].dispatchEvent(new Event('change')));
      });
      update();
    });
    for (let i = 0; i < 6; i++) addRow(i === 0 ? { date: firstDate, ...(cfg.preset && cfg.preset.row) } : { ...(cfg.preset && cfg.preset.row) });
    const table = h('table.fin-bulk', { style: { width: (U.sum(COLS.map((c) => c.w)) + 34) + 'px' } }, h('colgroup', COLS.map((c) => h('col', { style: { width: c.w + 'px' } })), h('col', { style: { width: '34px' } })),
      h('thead', h('tr', COLS.map((c) => h('th', { class: c.num ? 'num' : null, title: c.tip || null }, c.label)), h('th'))), tbody);
    const body = h('div.fin-form.fin-big',
      h('p.fin-hint', cfg.hint),
      h('div.fin-bulk-wrap', table),
      h('div.fin-bulk-bar', h('button.fin-btn', { type: 'button', onclick: () => { for (let i = 0; i < 5; i++) addRow({ ...(cfg.preset && cfg.preset.row) }); } }, ico('plus'), 'Add 5 rows'),
        (cfg.buttons || []).map((b) => h('button.fin-btn' + (b.cls ? '.' + b.cls : ''), { type: 'button', title: b.title || null, onclick: () => b.onClick({ addRow, rows, blank, update, tbody }) }, b.icon ? ico(b.icon) : null, b.label)), sum),
      cfg.lists);
    update();
    async function saveAll() {
      const list = read().filter((x) => !x.skip);
      rows().forEach((tr) => { tr.classList.remove('bad'); Object.values(tr.els).forEach((el) => el.classList.remove('fin-bad')); });
      if (!list.length) { ui().toast('Type at least one row.', 'error'); return true; }
      const bad = list.filter((x) => x.bad.length);
      if (bad.length) {
        bad.forEach((x) => { x.tr.classList.add('bad'); x.bad.forEach((k) => x.tr.els[k] && x.tr.els[k].classList.add('fin-bad')); });
        ui().toast(`${bad.length} ${bad.length === 1 ? 'row is' : 'rows are'} missing ${[...new Set(bad.flatMap((x) => x.bad))].map((k) => cfg.need[k] || k).join(', ')}.`, 'error');
        const el = bad[0].tr.els[bad[0].bad[0]]; if (el) el.focus();
        return true;
      }
      const recs = list.map((x) => x.rec);
      if (!(await confirmYears(recs.map((r) => r.date)))) return true;
      const fresh = [...new Set(recs.map((r) => +r.date.slice(0, 4)))].filter((y) => lastMonth(y) < 0);
      await S.store.putFin(recs, []);
      const latest = recs.map((r) => r.date).sort().pop();
      const moved = followYear(latest, fresh.includes(+latest.slice(0, 4)));
      const msg = cfg.saved(recs);
      S.store.log(msg);
      render();
      ui().toast(`${msg}: ${money(U.sum(recs.map((r) => r.total)))}.${moved}`, 'ok');
      return false;
    }
    const render = cfg.render;
    ui().modal({ title: cfg.title, width: 1260, cls: 'fin-dlg.fin-dlg-bulk', body, buttons: [
      { label: 'Save all', primary: true, onClick: saveAll },
      { label: 'Cancel', right: true },
    ] });
    setTimeout(() => { const el = tbody.rows[0] && tbody.rows[0].els[cfg.firstKey]; if (el) el.focus(); }, 60);
  }

  /** New expenses: a table of bills. A product bought before fills in its company, unit and type. */
  function bulkExpenses(render, preset) {
    const past = S.store.fin().filter((x) => x.kind === 'exp');
    const catOpts = () => [['', 'Pick…'], ...cats().map((c) => [String(c.code), `${c.code} · ${c.name}`])];
    bulkDialog({
      title: 'New expenses', render, preset, firstKey: 'item', past,
      hint: 'One bill per row. A product bought before fills in its company, unit and type. Quantity × $ / unit makes the total. Each row takes the date above it; change the top date and the rows below follow. You can also copy rows from Excel and paste them here. Month end fills in last month end\'s products: the faint numbers are what was paid then.',
      cols: [
        { k: 'date', label: 'Date', w: 138 }, { k: 'item', label: 'Product', w: 170, list: 'fb-items' }, { k: 'company', label: 'Company', w: 140, list: 'fb-companies' },
        { k: 'qty', label: 'Quantity', w: 96, num: true }, { k: 'unit', label: 'Unit', w: 84, list: 'fb-units' },
        { k: 'per', label: '$ / unit', w: 100, num: true, auto: true, tip: 'Quantity × $ / unit fills in the total' }, { k: 'total', label: 'Total $', w: 112, num: true },
        { k: 'cat', label: 'Type', w: 170, options: catOpts, match: (v) => { const code = parseInt(v, 10); const hit = cats().find((x) => x.code === code || x.name.toLowerCase() === v.toLowerCase()); return hit ? String(hit.code) : ''; } },
        { k: 'tag', label: 'Type 2', w: 90, list: 'fb-tags' }, { k: 'note', label: 'Note', w: 120 },
      ],
      lists: [datalist('fb-items', past.map((x) => x.item)), datalist('fb-companies', past.map((x) => x.company)), datalist('fb-units', ['TON', 'KGS', 'BUSHELS', 'BOTTLES', 'EACH', 'ANIMALS', ...past.map((x) => x.unit)]), datalist('fb-tags', past.map((x) => x.tag))],
      onRow: (tr, k) => {
        // quantity × $ / unit makes the total; a typed total with a quantity gives the $ / unit
        const q = num(tr.els.qty.value); const p = num(tr.els.per.value); const t = num(tr.els.total.value);
        if ((k === 'qty' || k === 'per') && q && p !== null) tr.els.total.value = (Math.round(q * p * 100) / 100).toFixed(2);
        else if (k === 'total' && q && t !== null) tr.els.per.value = String(+(t / q).toFixed(4));
        if (k !== 'item') return;
        const name = tr.els.item.value.trim().toLowerCase();
        const prev = past.filter((x) => (x.item || '').toLowerCase() === name).sort((a, b) => (a.date < b.date ? 1 : -1))[0];
        if (!prev) return;
        if (!tr.els.company.value) tr.els.company.value = prev.company || '';
        if (!tr.els.unit.value) tr.els.unit.value = prev.unit || '';
        if (!tr.els.cat.value && prev.cat) tr.els.cat.value = String(prev.cat);
      },
      need: { date: 'date', item: 'product', total: 'total', per: '$ / unit', cat: 'type' },
      toRec: (v, d) => {
        const q = num(v.qty); const p = num(v.per);
        const t = num(v.total) ?? (q && p !== null ? q * p : null); const bad = [];
        if (!v.item) bad.push('item'); if (t === null) bad.push(p === null && q ? 'per' : 'total'); if (!v.cat) bad.push('cat');
        const rec = { kind: 'exp', date: d, item: v.item, company: v.company, qty: num(v.qty), unit: v.unit.toUpperCase(), total: t === null ? null : Math.round(t * 100) / 100, cat: +v.cat || '', tag: v.tag.toUpperCase() };
        if (v.note) rec.note = v.note;
        return { rec, bad };
      },
      saved: (recs) => `Added ${recs.length} ${recs.length === 1 ? 'expense' : 'expenses'}`,
      buttons: [{ label: 'Month end', icon: 'calendar', cls: 'solid', title: 'Fill in the products of the last month end: type each quantity and $ / unit', onClick: (t) => fillMonthEnd(t, past) }],
    });
  }

  /**
   * The month-end bills: the expenses dated on the last day of a month (feed, minerals, grain…), from the latest
   * month end on file. Returns { date: that day, rows } or null.
   */
  function lastMonthEnd(past) {
    const isEnd = (d) => U.addDays(d, 1).slice(8, 10) === '01';
    const days = {};
    for (const r of past) if (r.date && isEnd(r.date)) days[r.date] = (days[r.date] || 0) + 1;
    const day = Object.keys(days).filter((d) => days[d] >= 3).sort().pop(); // a month end has several bills
    if (!day) return null;
    const rows = past.filter((r) => r.date === day).sort((a, b) => U.natCmp(a.item, b.item) || U.natCmp(a.tag || '', b.tag || ''));
    return { date: day, rows };
  }
  /** Fill the new-expenses table with last month end's products, dated the next month end. */
  function fillMonthEnd(t, past) {
    const me = lastMonthEnd(past);
    if (!me) { ui().toast('No month end found yet: once a month end is entered (several bills on the last day of a month), this button fills in its products.', 'error'); return; }
    const endOf = (iso) => U.addDays(U.addMonths(`${iso.slice(0, 7)}-01`, 1), -1);
    const thisEnd = endOf(U.today());
    let date = endOf(U.addMonths(`${me.date.slice(0, 7)}-01`, 1)); // the month after the last month end
    if (date > thisEnd) date = thisEnd;
    t.rows().filter((tr) => !tr.need && t.blank(tr)).forEach((tr) => tr.remove()); // empty rows make way
    const already = past.filter((r) => r.date === date).length;
    me.rows.forEach((r, i) => {
      const last = r.qty ? r.total / r.qty : null;
      t.addRow({ date: i === 0 ? date : undefined, item: r.item, company: r.company || '', unit: r.unit || '', cat: r.cat ? String(r.cat) : '', tag: r.tag || '' }, {
        need: ['qty', 'per', 'total'],
        hints: { qty: r.qty ? n(r.qty, r.qty % 1 ? 3 : 0) : '', per: last !== null ? (last < 10 ? last.toFixed(3) : last.toFixed(2)) : '', total: n(r.total, 2) },
      });
    });
    t.update();
    const first = t.rows().find((tr) => tr.need); if (first) first.els.qty.focus();
    ui().toast(`${me.rows.length} month-end products from ${U.fmt(me.date)}, dated ${U.fmt(date)}. Type each quantity and $ / unit; products left empty are not saved.${already ? ` Note: ${already} bills are already dated ${U.fmt(date)}.` : ''}`, already ? 'error' : 'ok');
  }

  /** New income: a table of cheques (hog sales, cripples, cull sows & boars). Hog-only columns are off for the others. */
  function bulkIncome(render, preset) {
    const past = S.store.fin().filter((x) => x.kind === 'inc');
    const stream0 = (preset && preset.stream) || (view.tab === 'inc' ? view.stream : 'hogs');
    const HOG = ['index', 'price', 'fat', 'lean', 'bonus', 'leanInc'];
    const defaultUnits = Object.values(STREAMS).map((x) => x.unit);
    bulkDialog({
      title: 'New income', render, firstKey: 'company', past,
      preset: { date: preset && preset.date, row: { stream: stream0 } },
      hint: 'One cheque per row. Pick what the income is from; the hog columns (index, price, fat, lean, bonus, lean incentive) are for hog sales only. Each row takes the date above it; change the top date and the rows below follow. You can also copy rows from Excel and paste them here.',
      cols: [
        { k: 'date', label: 'Date', w: 138 },
        { k: 'stream', label: 'Income from', w: 150, options: () => Object.entries(STREAMS).map(([k, x]) => [k, x.label]), match: (v) => { const t = v.toLowerCase(); const hit = Object.entries(STREAMS).find(([k, x]) => k === t || x.label.toLowerCase() === t || x.unit.toLowerCase() === t || t.startsWith(x.label.toLowerCase().slice(0, 4))); return hit ? hit[0] : 'hogs'; } },
        { k: 'company', label: 'Company', w: 140, list: 'fbi-companies' }, { k: 'unit', label: 'Unit', w: 96, list: 'fbi-units', auto: true },
        { k: 'head', label: 'Head', w: 72, num: true }, { k: 'total', label: 'Cheque $', w: 110, num: true },
        { k: 'avgWt', label: 'Avg wt', w: 76, num: true, tip: 'Average weight (kg)' }, { k: 'totalWt', label: 'Total wt', w: 88, num: true, tip: 'Total weight (kg); empty = head × average' },
        { k: 'index', label: 'Index', w: 70, num: true }, { k: 'price', label: '$ / kg', w: 74, num: true }, { k: 'fat', label: 'Fat', w: 60, num: true }, { k: 'lean', label: 'Lean', w: 60, num: true },
        { k: 'bonus', label: 'Bonus', w: 74, num: true, tip: 'Health bonus $ / hog' }, { k: 'leanInc', label: 'Lean inc.', w: 78, num: true, tip: 'Lean incentive $ / hog' },
        { k: 'outstanding', label: 'Outstanding', w: 100, tip: 'Money still to come (not hog sales)' }, { k: 'note', label: 'Note', w: 140 },
      ],
      lists: [datalist('fbi-companies', past.map((x) => x.company)), datalist('fbi-units', ['HOGS', 'CRIPPLES', 'SOWS', 'BOARS', 'GILTS', 'DEAD', 'BUTCHER', 'FINISHER', 'WEANER', 'GROWERS', ...past.map((x) => x.unit)])],
      onRow: (tr, k) => {
        const st = tr.els.stream.value;
        if (k === null || k === 'stream') {
          HOG.forEach((x) => { tr.els[x].disabled = st !== 'hogs'; });
          tr.els.outstanding.disabled = st === 'hogs';
          if (!tr.els.unit.value || defaultUnits.includes(tr.els.unit.value.toUpperCase())) tr.els.unit.value = STREAMS[st].unit;
        }
        if (k === 'company') {
          // a company sold to before: its usual unit for this kind of income
          const prev = past.filter((x) => x.stream === st && (x.company || '').toLowerCase() === tr.els.company.value.trim().toLowerCase()).sort((a, b) => (a.date < b.date ? 1 : -1))[0];
          if (prev && prev.unit) tr.els.unit.value = prev.unit;
        }
      },
      need: { date: 'date', total: 'head or cheque total' },
      toRec: (v, d) => {
        const hd = num(v.head); const t = num(v.total); const bad = [];
        if (hd === null && t === null) bad.push('total');
        const rec = { kind: 'inc', stream: v.stream || 'hogs', date: d, company: v.company.toUpperCase(), unit: (v.unit || STREAMS[v.stream || 'hogs'].unit).toUpperCase(), head: hd || 0, total: Math.round((t || 0) * 100) / 100 };
        const aw = num(v.avgWt); const tw = num(v.totalWt);
        if (aw !== null) rec.avgWt = aw;
        if (tw !== null) rec.totalWt = tw; else if (aw !== null && hd) rec.totalWt = Math.round(aw * hd * 10) / 10;
        if (rec.stream === 'hogs') HOG.forEach((x) => { const val = num(v[x]); if (val !== null) rec[x] = val; });
        else if (v.outstanding) rec.outstanding = v.outstanding;
        if (v.note) rec.note = v.note;
        return { rec, bad };
      },
      saved: (recs) => { if (view.tab === 'inc' && recs.length) view.stream = recs[recs.length - 1].stream; return `Added ${recs.length} income ${recs.length === 1 ? 'record' : 'records'}`; },
    });
  }

  /** Show another year; month filters belong to the year they were picked in. */
  function setYear(y) { view.year = y; view.exp.month = ''; view.inc.month = ''; }
  /**
   * After saving a record of another year, show that year. The first record of a year starts its page:
   * the Overview of the new year opens. Returns a line for the toast, or ''.
   */
  function followYear(iso, fresh) {
    const y = +iso.slice(0, 4);
    if (y === view.year) return '';
    setYear(y);
    if (!fresh) return ` Showing ${y}.`;
    view.tab = 'overview';
    return ` Started ${y}: a new page for the year.`;
  }
  async function remove(r, what, render) {
    const ok = await ui().confirmBox('Delete', `Delete ${what}?`, 'Delete');
    if (!ok) return true;
    await S.store.deleteFin(r.id);
    S.store.log(`Deleted ${r.kind === 'exp' ? 'expense ' : ''}${what}`);
    render();
    ui().toast('Deleted.', 'ok');
    return false;
  }

  /* ---------- Income ---------- */
  function incomeView(render) {
    const all = recsOf(view.year, 'inc');
    const f = view.inc;
    const st = view.stream;
    const recs = all.filter((r) => r.stream === st);
    const wrap = h('div.fin-page');
    const seg = h('div.fin-seg', { role: 'tablist' }, Object.entries(STREAMS).map(([k, x]) => {
      const t = U.sum(all.filter((r) => r.stream === k).map((r) => r.total));
      return h('button' + (k === st ? '.on' : ''), { type: 'button', role: 'tab', 'aria-selected': k === st ? 'true' : 'false', onclick: () => { view.stream = k; render(); } }, h('b', x.label), h('span', money(t, 0)));
    }));
    const filters = filterBar(f, { placeholder: 'Company, unit or note', months: monthsIn(recs), companies: distinct(recs.map((r) => r.company)) }, (typing) => { if (typing) update(); else render(); });
    const stats = h('div.fin-kpis.sm');
    const hogCols = st === 'hogs';
    const columns = [
      { label: 'Date', value: (r) => r.date, render: (r) => U.fmt(r.date) },
      { label: 'Company', value: (r) => r.company },
      { label: 'Unit', value: (r) => r.unit },
      { label: 'Head', num: true, value: (r) => r.head, render: (r) => n(r.head) },
      { label: 'Cheque $', num: true, value: (r) => r.total, render: (r) => money(r.total) },
      { label: '$ / head', num: true, value: (r) => (r.head ? r.total / r.head : ''), render: (r) => (r.head ? money(r.total / r.head) : '') },
      { label: 'Avg weight', num: true, value: (r) => r.avgWt ?? '', render: (r) => n(r.avgWt, 1) },
      { label: 'Total weight', num: true, value: (r) => r.totalWt ?? '', render: (r) => n(r.totalWt, 1) },
      ...(hogCols ? [
        { label: 'Index', num: true, value: (r) => r.index ?? '', render: (r) => n(r.index, 1) },
        { label: 'Price', num: true, value: (r) => r.price ?? '', render: (r) => (Number.isFinite(r.price) ? money(r.price) : '') },
        { label: 'Fat', num: true, value: (r) => r.fat ?? '', render: (r) => n(r.fat, 0) },
        { label: 'Lean', num: true, value: (r) => r.lean ?? '', render: (r) => n(r.lean, 0) },
        { label: 'Health bonus', num: true, value: (r) => r.bonus ?? '', render: (r) => (Number.isFinite(r.bonus) ? money(r.bonus) : '') },
        { label: 'Lean incentive', num: true, value: (r) => r.leanInc ?? '', render: (r) => (Number.isFinite(r.leanInc) ? money(r.leanInc) : '') },
      ] : [{ label: 'Outstanding', value: (r) => r.outstanding || '' }]),
      { label: 'Note', value: (r) => r.note || '' },
    ];
    const grid = ui().grid({ columns, rows: [], cls: 'fin-grid', rowKey: (r) => r.id, emptyText: recs.length ? 'No cheques match these filters.' : `No ${STREAMS[st].label.toLowerCase()} recorded for ${view.year}.`, onRowClick: (r) => viewIncome(r, render) });
    function rows() {
      const q = f.q.trim().toLowerCase();
      return recs.filter((r) => (!f.month || +r.date.slice(5, 7) - 1 === +f.month) && (!f.company || r.company === f.company)
        && (!q || [r.company, r.unit, r.note, r.outstanding].some((x) => String(x || '').toLowerCase().includes(q))))
        .sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0));
    }
    function update() {
      const list = rows();
      grid.update(list);
      const head = U.sum(list.map((r) => r.head)); const total = U.sum(list.map((r) => r.total));
      const w = (k) => { const v = list.filter((r) => Number.isFinite(r[k]) && r.head); const hh = U.sum(v.map((r) => r.head)); return hh ? U.sum(v.map((r) => r[k] * r.head)) / hh : NaN; };
      const wt = list.filter((r) => Number.isFinite(r.totalWt)); const wtHead = U.sum(wt.map((r) => r.head));
      stats.innerHTML = '';
      stats.append(kpi('Head', n(head)), kpi('Cheques', money(total)), kpi('$ / head', head ? money(total / head) : ''), kpi('Average weight', wtHead ? n(U.sum(wt.map((r) => r.totalWt)) / wtHead, 1) + ' kg' : ''));
      if (hogCols) {
        // average price weighted by the kg sold (by head when a load has no weight)
        const priced = list.filter((r) => Number.isFinite(r.price)); const pw = (r) => (Number.isFinite(r.totalWt) && r.totalWt > 0 ? r.totalWt : r.head || 0);
        const pWt = U.sum(priced.map(pw));
        stats.append(kpi('Average index', n(w('index'), 1)), kpi('Average price', pWt ? money(U.sum(priced.map((r) => r.price * pw(r))) / pWt, 3) : '', 'weighted by kg'), kpi('Health bonus', money(U.sum(list.map((r) => (r.bonus || 0) * r.head)), 0), `${money(w('bonus'), 2)} / hog`), kpi('Lean incentive', money(w('leanInc'), 2), 'per hog'));
      }
    }
    update();
    wrap.append(seg, h('section.fin-kpis-wrap', stats), h('section.fin-card.fin-list-card', filters, grid));
    wrap.printNode = () => tableOf(columns, rows());
    wrap.printTitle = `${STREAMS[st].label} ${view.year}`;
    wrap.fileName = `${st === 'hogs' ? 'hog-sales' : st}-${view.year}`;
    wrap.csv = () => U.csv([columns.map((c) => c.label), ...rows().map((r) => columns.map((c) => { const v = c.value(r); return v ?? ''; }))]);
    return wrap;
  }

  function editIncome(rec, render, preset) {
    const isNew = !rec;
    const stream0 = (rec && rec.stream) || (preset && preset.stream) || (view.tab === 'inc' ? view.stream : 'hogs');
    const r = rec || { kind: 'inc', stream: stream0, date: (preset && preset.date) || defaultDate(), company: '', unit: STREAMS[stream0].unit, head: null, total: null };
    const past = S.store.fin().filter((x) => x.kind === 'inc');
    const stream = ui().select('fi-stream', Object.entries(STREAMS).map(([k, x]) => [k, x.label]), r.stream);
    const date = ui().dateInput('fi-date', r.date);
    const company = ui().input('fi-company', r.company, { list: 'fi-companies', autocomplete: 'off', placeholder: 'e.g. HAMS, OLYMEL' });
    const unit = ui().input('fi-unit', r.unit, { list: 'fi-units', autocomplete: 'off' });
    const head = moneyInput('fi-head', r.head);
    const total = moneyInput('fi-total', r.total);
    const avgWt = moneyInput('fi-avgwt', r.avgWt);
    const totalWt = moneyInput('fi-totalwt', r.totalWt);
    const perHead = h('output.fin-out');
    const hogBox = h('div.fin-sub');
    const fields = {};
    for (const [k, label, note] of [['index', 'Index'], ['price', 'Price $ / kg'], ['fat', 'Fat'], ['lean', 'Lean'], ['bonus', 'Health bonus $ / hog'], ['leanInc', 'Lean incentive $ / hog']]) {
      fields[k] = moneyInput('fi-' + k, r[k]);
      hogBox.appendChild(ui().field(label, fields[k], note));
    }
    const outstanding = ui().input('fi-out', r.outstanding || '', { autocomplete: 'off' });
    const outRow = ui().field('Outstanding', outstanding, 'Money still to come, e.g. 300');
    const note = ui().input('fi-note', r.note || '', { autocomplete: 'off' });
    const calc = () => {
      const hd = num(head.value); const t = num(total.value);
      perHead.textContent = hd && t !== null ? `${money(t / hd)} per head` : '—';
      const aw = num(avgWt.value);
      totalWt.placeholder = hd && aw ? n(hd * aw, 1) + ' (head × average)' : '';
    };
    const showStream = () => { hogBox.hidden = stream.value !== 'hogs'; outRow.hidden = stream.value === 'hogs'; };
    stream.addEventListener('change', () => { if (!unit.value || Object.values(STREAMS).some((x) => x.unit === unit.value)) unit.value = STREAMS[stream.value].unit; showStream(); });
    [head, total, avgWt].forEach((x) => x.addEventListener('input', calc));
    // a company sold to before: fill in this stream's usual unit
    company.addEventListener('change', () => {
      const prev = past.filter((x) => x.stream === stream.value && x.company.toLowerCase() === company.value.trim().toLowerCase()).sort((a, b) => (a.date < b.date ? 1 : -1))[0];
      if (prev && !rec) unit.value = prev.unit;
    });
    calc(); showStream();
    const form = h('div.form.fin-form.fin-big',
      ui().field('Income from', stream), ui().field('Date', date), ui().field('Company', company), ui().field('Unit', unit),
      h('div.fin-row2', ui().field('Head', head), ui().field('Cheque total $', total)),
      h('div.frow', h('span.flabel', 'Per head'), perHead),
      h('div.fin-row2', ui().field('Average weight', avgWt), ui().field('Total weight', totalWt)),
      hogBox, outRow, ui().field('Note', note),
      datalist('fi-companies', past.map((x) => x.company)), datalist('fi-units', ['HOGS', 'CRIPPLES', 'SOWS', 'BOARS', 'GILTS', 'DEAD', 'BUTCHER', 'FINISHER', 'WEANER', 'GROWERS', ...past.map((x) => x.unit)]));
    async function save(again) {
      const d = date.value; const hd = num(head.value); const t = num(total.value);
      if (!d) { ui().toast('Type the date of the cheque.', 'error'); date.focus(); return true; }
      if (hd === null && t === null) { ui().toast('Type the number of head or the cheque total.', 'error'); head.focus(); return true; }
      const out = { ...r, kind: 'inc', stream: stream.value, date: d, company: company.value.trim().toUpperCase(), unit: unit.value.trim().toUpperCase(), head: hd || 0, total: Math.round((t || 0) * 100) / 100 };
      const aw = num(avgWt.value); const tw = num(totalWt.value);
      const setOpt = (k, v) => { if (v === null || v === undefined) delete out[k]; else out[k] = v; };
      setOpt('avgWt', aw); setOpt('totalWt', tw !== null ? tw : aw !== null && hd ? Math.round(aw * hd * 10) / 10 : null);
      for (const k of Object.keys(fields)) setOpt(k, stream.value === 'hogs' ? num(fields[k].value) : null);
      setOpt('outstanding', stream.value !== 'hogs' && outstanding.value.trim() ? outstanding.value.trim() : null);
      setOpt('note', note.value.trim() || null);
      if (!isNew) out.hand = true; // changed in SwineOS: a later Excel import leaves it alone
      if ((isNew || r.date.slice(0, 4) !== d.slice(0, 4)) && !(await confirmYears([d]))) return true;
      const fresh = lastMonth(+d.slice(0, 4)) < 0;
      await S.store.saveFin(out);
      const moved = followYear(d, fresh);
      if (view.tab === 'inc') view.stream = out.stream;
      render();
      S.store.log(`${isNew ? 'Added' : 'Edited'} ${STREAMS[out.stream].one}${out.company ? ' ' + out.company : ''}: ${n(out.head)} head, ${money(out.total)}, dated ${U.fmt(d)}`);
      ui().toast(`${isNew ? 'Added' : 'Saved'} ${STREAMS[out.stream].one}: ${money(out.total)}.${moved}`, 'ok');
      if (again) setTimeout(() => editIncome(null, render, { date: d, stream: out.stream }), 0);
      return false;
    }
    ui().modal({ title: isNew ? 'New income' : `Edit ${STREAMS[r.stream].one}`, width: 720, cls: 'fin-dlg', body: form, buttons: dialogFoot(isNew, save, isNew ? null : () => remove(r, `the ${STREAMS[r.stream].one} of ${U.fmt(r.date)} (${money(r.total)})`, render)) });
  }

  /** Year-end key figures: [label, value, note]. */
  function keyFigures(y, s) {
    const sowsSet = Number(finSettings().sows[y]);
    // feed conversion only over the months with feed entered (like the Overview tile)
    const last = lastMonth(y);
    const fc = feedConvOf(y, last, s) || s.feedConv;
    const part = fc.upto !== undefined && fc.upto < last ? `${monthName(0)}–${monthName(fc.upto)} (the months with feed entered); ` : '';
    return [
      ['Average breeding females', s.sows ? n(s.sows) : '—', sowsSet ? 'set in Finance settings' : s.sows ? 'from the herd records' : 'set it in Finance settings'],
      ['Total income', money(s.income)], ['Total expenses', money(s.expense)], ['Balance', money(s.balance)], ['Profit', pct(s.margin), 'of income'],
      ['Hogs shipped', n(s.shipped), 'hog sales and cripples'], ['Income / hog shipped', money(s.incomePerHog)], ['Expenses / hog shipped', money(s.costPerHog)], ['Profit / hog shipped', money(s.profitPerHog)],
      ['Feed cost', money(s.feedCost)], ['Feed cost / hog shipped', money(s.feedPerHog)],
      ['Feed fed', fc.kg ? `${n(fc.kg / 1000, 1)} t` : '—', [`${part}quantities of the feed expenses (bushels at the weights in Finance settings)`,
        fc.notCounted ? `${money(fc.notCounted, 0)} in ${fc.notCountedUnits.join(', ')} not counted` : '',
        fc.fixed ? `${fc.fixed} ${fc.fixed === 1 ? 'line' : 'lines'} with tons and kg mixed up read by their price` : ''].filter(Boolean).join('; ')],
      ['Feed / hog shipped', fc.kg ? `${n(fc.perHog, 0)} kg` : '—', part ? part.replace(/; $/, '') : ''],
      ['Feed conversion, carcass', fc.kg && !fc.pounds ? n(fc.carcass, 2) : '—', fc.pounds ? 'this year\'s hog weights are live pounds' : 'kg feed ÷ kg carcass of the hog sales'],
      ['Feed conversion, live (whole herd)', fc.kg ? n(fc.live, 2) : '—', fc.pounds ? 'kg feed ÷ kg live: hog sales (live pounds), cripples and culls' : `kg feed ÷ kg live: hog sales at ${fc.dressing}% dressing, cripples and culls`],
      ['Feed cost / kg carcass', money(fc.costPerKgCarcass, 3)],
      ['Income / breeding female / year', s.sows ? money(s.incomePerSow) : '—'], ['Hogs shipped / breeding female / year', s.sows ? n(s.shippedPerSow, 1) : '—'],
      ['Hogs sold (hog sales)', n(s.hog.head)], ['Average $ / hog sold', money(s.hog.perHog)], ['Average weight / hog sold', n(s.hog.avgWt, 1) + ' kg'], ['Total weight sold', n(s.hog.totalWt, 0) + ' kg'],
      ['Average index', n(s.hog.index, 2)], ['Average price', money(s.hog.price, 4), Number.isFinite(s.hog.priceLoads) ? `weighted by the kg sold; ${money(s.hog.priceLoads, 4)} as the workbook averages it (each load counts once)` : 'weighted by the kg sold'], ['Average fat', n(s.hog.fat, 1)], ['Average lean', n(s.hog.lean, 1)],
      ['Total health bonus', money(s.hog.bonusTotal)], ['Average health bonus / hog sold', money(s.hog.bonus, 4)], ['Average lean incentive / hog sold', money(s.hog.leanInc, 4)],
    ];
  }
  const unitsOf = (c) => Object.entries(c.units).filter(([u, q]) => q && u).map(([u, q]) => `${n(q, q % 1 ? 1 : 0)} ${u.toLowerCase()}`).join(' + ');
  const perUnitOf = (c) => { const e = Object.entries(c.units).filter(([u, q]) => q && u); return e.length === 1 ? `${money(c.total / e[0][1], c.total / e[0][1] < 10 ? 3 : 2)} / ${e[0][0].toLowerCase()}` : ''; };

  /* ---------- Year end (REPORT and Year End sheets) ---------- */
  function yearEndView(render) {
    const y = view.year;
    const wrap = h('div.fin-page');
    if (lastMonth(y) < 0) { wrap.appendChild(emptyState(y, render)); return wrap; }
    const s = summarize(y);
    const key = keyFigures(y, s);
    const keyTable = h('table.fin-table.fin-key', h('tbody', key.map(([l, v, note]) => h('tr', h('th', l), h('td.num', v), h('td.fin-muted', note || '')))));
    const units = unitsOf;
    const perUnit = perUnitOf;
    const catRows = [...s.byCat].sort((a, b) => a.code - b.code);
    const sub = (label, list) => { const t = U.sum(list.map((c) => c.total)); return h('tr.sub', h('td'), h('td', label), h('td'), h('td.num', money(t)), h('td'), h('td.num', pct(t / s.expense)), h('td.num', s.shipped ? money(t / s.shipped) : '')); };
    const catTable = h('table.fin-table',
      h('thead', h('tr', h('th', 'Type'), h('th', 'Expense'), h('th', 'Quantity'), h('th.num', 'Total $'), h('th', 'Average price'), h('th.num', '% of expenses'), h('th.num', '$ / hog shipped'))),
      h('tbody', catRows.map((c) => h('tr', h('td', String(c.code || '–')), h('td', c.name, c.feed ? h('em.fin-tag', 'feed') : null), h('td', units(c)), h('td.num', money(c.total)), h('td', perUnit(c)), h('td.num', pct(c.total / s.expense)), h('td.num', s.shipped ? money(c.total / s.shipped) : '')))),
      h('tfoot', sub('Feed', catRows.filter((c) => c.feed)), sub('Other expenses', catRows.filter((c) => !c.feed)), sub('Total expenses', catRows)));
    const incTable = h('table.fin-table',
      h('thead', h('tr', h('th', 'Income'), h('th.num', 'Head'), h('th.num', 'Total $'), h('th.num', '$ / head'), h('th.num', '% of income'))),
      h('tbody', Object.entries(STREAMS).map(([k, x]) => { const t = s.streams[k]; return h('tr', h('td', x.label), h('td.num', n(t.head)), h('td.num', money(t.total)), h('td.num', t.head ? money(t.total / t.head) : ''), h('td.num', pct(t.total / s.income))); })),
      h('tfoot', h('tr.sub', h('td', 'Total income'), h('td.num', n(U.sum(Object.values(s.streams).map((t) => t.head)))), h('td.num', money(s.income)), h('td'), h('td.num', '100.0%'))));
    const partial = lastMonth(y) < 11 && `${y}` >= U.today().slice(0, 4) ? h('p.fin-note', `${y} so far: ${monthName(0)} to ${monthName(lastMonth(y))}.`) : null;
    wrap.append(partial || '',
      // the key figures get the whole width (their notes are long); Income goes below
      h('section.fin-card', h('div.fin-card-head', h('h2', `Year end ${y}`)), h('div.fin-scroll', keyTable)),
      h('section.fin-card', h('div.fin-card-head', h('h2', 'Income')), h('div.fin-scroll', incTable)),
      h('section.fin-card', h('div.fin-card-head', h('h2', 'Expenses by type'), h('span.fin-muted', 'Click Finance settings to rename types or change which count as feed')), h('div.fin-scroll', catTable)));
    wrap.printNode = () => h('div', h('h4', 'Key figures'), keyTable.cloneNode(true), h('h4', 'Income'), incTable.cloneNode(true), h('h4', 'Expenses by type'), catTable.cloneNode(true));
    wrap.printTitle = `Year end ${y}`;
    wrap.fileName = `year-end-${y}`;
    wrap.csv = () => U.csv([['Key figures', '', ''], ...key.map(([l, v, nn]) => [l, v, nn || '']), [], ['Income', 'Head', 'Total $', '$ / head'],
      ...Object.entries(STREAMS).map(([k, x]) => [x.label, s.streams[k].head, s.streams[k].total.toFixed(2), s.streams[k].head ? (s.streams[k].total / s.streams[k].head).toFixed(2) : '']), [],
      ['Type', 'Expense', 'Feed', 'Quantity', 'Total $', 'Average price', '% of expenses', '$ / hog shipped'],
      ...catRows.map((c) => [c.code, c.name, c.feed ? 'yes' : '', units(c), c.total.toFixed(2), perUnit(c), pct(c.total / s.expense), s.shipped ? (c.total / s.shipped).toFixed(2) : ''])]);
    return wrap;
  }

  /* ---------- Printed finance report (print, or Save as PDF in the print dialog) ---------- */
  // Set like a printed financial statement: letterhead, a statement of income and expenses, hairline tables,
  // a running footer with page numbers. Income prints green, expenses red, as on the screen.
  const REPORT_CSS = `
@page { size: letter; margin: 17mm 16mm 18mm; }
@page wide { size: letter landscape; margin: 14mm 14mm 16mm; }
* { box-sizing: border-box; }
html, body { margin: 0; background: #fff; }
body { font: 9.6pt/1.45 "Source Sans 3", "Segoe UI", "Helvetica Neue", Arial, sans-serif; color: #1b2233; -webkit-print-color-adjust: exact; print-color-adjust: exact; font-variant-numeric: tabular-nums lining-nums; }
.fr-page { break-after: page; }
.fr-page:last-child { break-after: auto; }
.fr-page.wide { page: wide; }
h1, h2 { font-family: "Iowan Old Style", "Palatino Linotype", Palatino, "Book Antiqua", Georgia, "Times New Roman", serif; }
/* letterhead */
.fr-lh { display: flex; justify-content: space-between; align-items: flex-end; gap: 20px; padding-bottom: 8px; border-bottom: 2.2pt solid #1d3fae; }
.fr-lh .farm { font: 600 15pt/1.15 "Iowan Old Style", "Palatino Linotype", Palatino, Georgia, serif; color: #1d3fae; letter-spacing: .2px; }
.fr-lh .farm small { display: block; font: 600 7.6pt/1.4 "Segoe UI", "Helvetica Neue", Arial, sans-serif; letter-spacing: 1.6px; text-transform: uppercase; color: #6b7390; margin-top: 2px; }
.fr-lh .doc { text-align: right; font-size: 8.2pt; color: #4a5370; line-height: 1.5; }
.fr-lh .doc b { display: block; font-size: 7.6pt; letter-spacing: 1.6px; text-transform: uppercase; color: #1d3fae; }
.fr-lh + .fr-rule { border-top: .5pt solid #1d3fae; margin-top: 2px; }
.fr-title { margin: 20px 0 3px; font-size: 22pt; font-weight: 500; line-height: 1.1; color: #111a33; letter-spacing: -.2px; }
.fr-sub { color: #5a6380; font-size: 9.5pt; margin: 0 0 16px; }
/* running header on the following pages */
.fr-run { display: flex; justify-content: space-between; align-items: baseline; border-bottom: .75pt solid #1d3fae; padding-bottom: 4px; margin-bottom: 14px; font-size: 8pt; color: #5a6380; }
.fr-run b { font: 600 10.5pt "Iowan Old Style", "Palatino Linotype", Palatino, Georgia, serif; color: #1d3fae; }
/* headline figures */
.fr-figs { display: grid; grid-template-columns: repeat(4, 1fr); border-top: .75pt solid #1b2233; border-bottom: .75pt solid #1b2233; margin-bottom: 6px; }
.fr-figs > div { padding: 9px 12px 9px; border-left: .5pt solid #cfd4e2; }
.fr-figs > div:first-child { border-left: 0; padding-left: 0; }
.fr-figs span { display: block; font-size: 7.4pt; letter-spacing: 1.2px; text-transform: uppercase; color: #5a6380; font-weight: 600; }
.fr-figs b { display: block; font: 600 17pt/1.2 "Iowan Old Style", "Palatino Linotype", Palatino, Georgia, serif; color: #111a33; margin-top: 2px; }
.fr-figs em { display: block; font-style: normal; font-size: 7.8pt; color: #5a6380; margin-top: 1px; }
.fr-figs.sm { border-top: 0; margin-bottom: 18px; }
.fr-figs.sm b { font-size: 12.5pt; }
.inc { color: ${INCOME} !important; } .exp { color: ${EXPENSE} !important; }
.fr-figs b.inc + em span, .fr-figs b.exp + em span { color: #5a6380; }
.up { color: #1b7a43; font-weight: 700; } .down { color: #a3241f; font-weight: 700; }
/* sections */
h2 { font-size: 12.5pt; font-weight: 600; color: #111a33; margin: 18px 0 6px; display: flex; justify-content: space-between; align-items: baseline; gap: 12px; }
h2 small { font: 400 8pt "Segoe UI", "Helvetica Neue", Arial, sans-serif; color: #6b7390; }
.fr-sec:first-of-type h2, .fr-run + .fr-sec h2 { margin-top: 0; }
.fr-sec { break-inside: avoid; }
.fr-sec.flow { break-inside: auto; }
.fr-two { display: grid; grid-template-columns: 1fr 1fr; gap: 0 26px; }
/* tables: hairlines, no fills */
table { width: 100%; border-collapse: collapse; }
th, td { padding: 3.2px 6px; text-align: left; vertical-align: baseline; }
th:first-child, td:first-child { padding-left: 0; } th:last-child, td:last-child { padding-right: 0; }
thead th { font-size: 7.3pt; letter-spacing: .9px; text-transform: uppercase; color: #5a6380; font-weight: 700; border-bottom: .75pt solid #1b2233; padding-bottom: 4px; }
thead { display: table-header-group; }
tbody td { border-bottom: .4pt solid #e3e6ee; }
td.num, th.num { text-align: right; white-space: nowrap; }
td.neg { color: #a3241f; }
tfoot td { font-weight: 700; border-top: .75pt solid #1b2233; padding-top: 4px; }
tr { break-inside: avoid; }
/* the statement */
.fr-stmt td { border-bottom: 0; padding-top: 2.4px; padding-bottom: 2.4px; }
.fr-stmt tr.hd td { font: 600 10.5pt "Iowan Old Style", "Palatino Linotype", Palatino, Georgia, serif; padding-top: 12px; color: #111a33; }
.fr-stmt tr.hd:first-child td { padding-top: 2px; }
.fr-stmt tr.grp td { font-weight: 600; color: #3a4360; padding-top: 6px; }
.fr-stmt td.ind { padding-left: 14px; } .fr-stmt td.ind2 { padding-left: 26px; color: #3a4360; }
.fr-stmt td.pc { color: #7a8299; font-size: 8.4pt; width: 13%; }
.fr-stmt td.amt { width: 17%; }
.fr-stmt tr.sub td.amt { border-top: .5pt solid #1b2233; }
.fr-stmt tr.tot td { font-weight: 700; padding-top: 3px; }
.fr-stmt tr.tot td.amt { border-top: .75pt solid #1b2233; }
.fr-stmt tr.net td { font: 700 11.5pt "Iowan Old Style", "Palatino Linotype", Palatino, Georgia, serif; padding-top: 12px; }
.fr-stmt tr.net td.amt { border-bottom: 2.4pt double #1b2233; padding-bottom: 2px; }
.fr-tag { display: inline-block; margin-left: 5px; font-size: 6.8pt; letter-spacing: .8px; text-transform: uppercase; color: #6b7390; border: .5pt solid #b9bfd0; border-radius: 2px; padding: 0 3px; vertical-align: 1px; }
.fr-key td:first-child { color: #2b3350; } .fr-key td.num { font-weight: 600; }
.fr-key .note { color: #7a8299; font-size: 7.6pt; line-height: 1.3; }
.fr-legend { font: 400 8pt "Segoe UI", Arial, sans-serif; color: #4a5370; }
.fr-legend i { display: inline-block; width: 8px; height: 8px; margin: 0 4px 0 12px; vertical-align: 0; }
.fr-chart { margin: 2px 0 4px; }
.fr-note { color: #6b7390; font-size: 7.8pt; margin: 6px 0 0; }
.fr-end { margin-top: 18px; padding-top: 6px; border-top: .4pt solid #cfd4e2; color: #8a91a8; font-size: 7.4pt; display: flex; justify-content: space-between; }
.fr-list td, .fr-list th { font-size: 8pt; padding-top: 2.4px; padding-bottom: 2.4px; }
.fr-wide td, .fr-wide th { font-size: 7.8pt; padding-left: 4px; padding-right: 4px; }
.fr-wide thead th, .fr-wide thead th.num { white-space: normal; letter-spacing: .2px; vertical-align: bottom; }
.fr-wide td:first-child { white-space: nowrap; }
`;
  /** The page frame: page size, and the running footer (farm, report, page n of m) in the page margin. */
  function reportPageCSS(footLeft) {
    // a CSS string: quotes and backslashes escaped, and < written as \3C so a name can never close the <style> element
    const q = (t) => `"${String(t).replace(/[\\"]/g, '\\$&').replace(/</g, '\\3C ').replace(/[\n\r]/g, ' ')}"`;
    const foot = `@bottom-left { content: ${q(footLeft)}; font: 7pt "Segoe UI", Arial, sans-serif; color: #8a91a8; vertical-align: top; padding-top: 6mm; }
      @bottom-right { content: "Page " counter(page) " of " counter(pages); font: 7pt "Segoe UI", Arial, sans-serif; color: #8a91a8; vertical-align: top; padding-top: 6mm; }`;
    return `@page { ${foot} } @page wide { ${foot} }`;
  }

  /** Income / expense bars (months or years) as a fixed-size SVG for the printed report. */
  function reportChart(items, opts = {}) {
    const W = 700; const H = opts.height || 190; const pad = { l: 50, r: 4, t: 8, b: 22 };
    const iw = W - pad.l - pad.r; const ih = H - pad.t - pad.b;
    const max = Math.max(1, ...items.map((m) => Math.max(m.income, m.expense)));
    const step = niceStep(max / 4); const top = Math.ceil(max / step) * step;
    const y = (v) => pad.t + ih - (v / top) * ih;
    const gw = iw / items.length; const bw = Math.min(16, gw * 0.3);
    const short = (v) => (v >= 1e6 ? `$${+(v / 1e6).toFixed(1)}M` : v >= 1e3 ? `$${+(v / 1e3).toFixed(0)}k` : `$${v}`);
    const bar = (x, v, c) => (v > 0 ? `<rect x="${x.toFixed(1)}" y="${y(v).toFixed(1)}" width="${bw.toFixed(1)}" height="${(y(0) - y(v)).toFixed(1)}" fill="${c}"/>` : '');
    let svg = `<svg class="fr-chart" viewBox="0 0 ${W} ${H}" width="100%" xmlns="http://www.w3.org/2000/svg" font-family="Segoe UI, Helvetica Neue, Arial, sans-serif">`;
    for (let v = step; v <= top + 1e-9; v += step) svg += `<line x1="${pad.l}" x2="${W - pad.r}" y1="${y(v)}" y2="${y(v)}" stroke="#e3e6ee" stroke-width=".7"/>`;
    for (let v = 0; v <= top + 1e-9; v += step) svg += `<text x="${pad.l - 7}" y="${y(v) + 3.2}" text-anchor="end" font-size="8.5" fill="#7a8299">${short(v)}</text>`;
    items.forEach((m, i) => {
      const cx = pad.l + gw * i + gw / 2;
      svg += bar(cx - bw - 0.8, m.income, INCOME) + bar(cx + 0.8, m.expense, EXPENSE);
      svg += `<text x="${cx}" y="${H - 6}" text-anchor="middle" font-size="8.5" fill="${opts.dim && opts.dim(i) ? '#b8bdcc' : '#3a4360'}">${U.esc(opts.label(i))}</text>`;
    });
    return svg + `<line x1="${pad.l}" x2="${W - pad.r}" y1="${y(0)}" y2="${y(0)}" stroke="#1b2233" stroke-width=".8"/></svg>`;
  }

  /** Letterhead (first page) and running head (other pages) of the printed report. */
  function reportHeads(docTitle, period) {
    const E = U.esc;
    const st = S.store.settings;
    const farm = st.farmName || 'SwineOS';
    const printed = U.fmtDT(new Date());
    const lh = `<div class="fr-lh"><div class="farm">${E(farm)}<small>${E([st.farmNumber ? `Farm #${st.farmNumber}` : '', 'Barn finances'].filter(Boolean).join('  ·  '))}</small></div>
      <div class="doc"><b>${E(docTitle)}</b>${E(period)}<br>Printed ${E(printed)}</div></div><div class="fr-rule"></div>`;
    const run = (title) => `<div class="fr-run"><b>${E(title)}</b><span>${E(farm)} · ${E(period)}</span></div>`;
    return { lh, run, farm, printed };
  }

  /** The whole year as a printed statement: summary and statement, month by month, year end and expense detail; plus the open list. */
  function reportHTML(y, tab, current) {
    const E = U.esc;
    if (tab === 'history') return historyReportHTML(current);
    const last = lastMonth(y);
    const monthLong = (m) => new Date(Date.UTC(y, m, 1)).toLocaleString('en-US', { month: 'long', timeZone: 'UTC' });
    const period = last === 11 ? `January – December ${y}` : last >= 0 ? `January – ${monthLong(last)} ${y}` : String(y);
    const H = reportHeads('Finance report', period);
    if (last < 0) return `<section class="fr-page">${H.lh}<h1 class="fr-title">Income and Expenses ${y}</h1><p class="fr-sub">Nothing has been recorded for ${y}.</p></section>`;
    const s = summarize(y);
    const hasPrev = lastMonth(y - 1) >= 0;
    const p = hasPrev ? summarize(y - 1, last) : null;
    const vsLabel = last === 11 ? String(y - 1) : `${monthName(0)}–${monthName(last)} ${y - 1}`;
    const chg = (cur, prev, upGood) => {
      if (!p || !Number.isFinite(cur) || !Number.isFinite(prev) || !prev) return '';
      const d = (cur - prev) / Math.abs(prev);
      const good = (d > 0) === upGood;
      return `<span class="${d === 0 ? '' : good ? 'up' : 'down'}">${d > 0 ? '▲' : d < 0 ? '▼' : '='} ${Math.abs(d * 100).toFixed(1)}%</span> vs ${E(vsLabel)}`;
    };
    const fig = (label, value, note, cls = '') => `<div><span>${E(label)}</span><b class="${cls}">${E(value || '—')}</b><em>${note || '&nbsp;'}</em></div>`;
    const fc = feedConvOf(y, last, s);
    const fcOk = !!fc && Number.isFinite(fc.live);

    // statement of income and expenses
    const line = (label, amount, share, cls = '', lcls = 'ind', acls = '') => `<tr class="${cls}"><td class="${lcls}">${label}</td><td class="num pc">${share}</td><td class="num amt ${acls}">${amount}</td></tr>`;
    const incLines = Object.entries(STREAMS).map(([k, x]) => ({ label: x.label, t: s.streams[k] })).filter((x) => x.t.total || x.t.head);
    const feedCats = s.byCat.filter((c) => c.feed); const otherCats = s.byCat.filter((c) => !c.feed);
    const catLines = (list) => list.map((c) => line(E(c.name), money(c.total), pct(c.total / s.expense), '', 'ind2')).join('');
    const feedTotal = U.sum(feedCats.map((c) => c.total)); const otherTotal = U.sum(otherCats.map((c) => c.total));
    const stmt = `<table class="fr-stmt"><tbody>
      <tr class="hd"><td>Income</td><td class="num pc">% of income</td><td></td></tr>
      ${incLines.map((x) => line(`${E(x.label)} <span class="fr-note">· ${n(x.t.head)} head</span>`, money(x.t.total), pct(x.t.total / s.income))).join('')}
      ${line('Total income', money(s.income), '', 'tot', '', 'inc')}
      <tr class="hd"><td>Expenses</td><td class="num pc">% of expenses</td><td></td></tr>
      ${feedCats.length ? `<tr class="grp"><td class="ind">Feed</td><td></td><td></td></tr>${catLines(feedCats)}${line('Total feed', money(feedTotal), pct(feedTotal / s.expense), 'sub')}` : ''}
      ${otherCats.length ? `<tr class="grp"><td class="ind">Operating</td><td></td><td></td></tr>${catLines(otherCats)}${line('Total operating', money(otherTotal), pct(otherTotal / s.expense), 'sub')}` : ''}
      ${line('Total expenses', money(s.expense), '', 'tot', '', 'exp')}
      ${s.balance >= 0 ? line('Balance (income less expenses)', money(s.balance), s.income ? pct(s.margin) + ' of income' : '', 'net', '')
    : line('Loss (expenses more than income)', `(${money(-s.balance)})`, '', 'net', '', 'exp')}
    </tbody></table>`;

    const page1 = `<section class="fr-page">${H.lh}
      <h1 class="fr-title">Income and Expenses ${y}</h1>
      <p class="fr-sub">${E(period)}${last < 11 && y >= +U.today().slice(0, 4) ? ' · year to date' : ''}${p ? ` · compared with the same months of ${y - 1}` : ''}</p>
      <div class="fr-figs">
        ${fig('Income', money(s.income, 0), chg(s.income, p && p.income, true) || `${n(s.nInc)} cheque${s.nInc === 1 ? '' : 's'}`, 'inc')}
        ${fig('Expenses', money(s.expense, 0), chg(s.expense, p && p.expense, false) || `${n(s.nExp)} bill${s.nExp === 1 ? '' : 's'}`, 'exp')}
        ${fig('Balance', money(s.balance, 0), s.income ? `${pct(s.margin)} of income` : '', s.balance < 0 ? 'exp' : '')}
        ${fig('Profit / hog', money(s.profitPerHog), chg(s.profitPerHog, p && p.profitPerHog, true))}
      </div>
      <div class="fr-figs sm">
        ${fig('Hogs shipped', n(s.shipped), chg(s.shipped, p && p.shipped, true) || 'hog sales and cripples')}
        ${fig('Feed cost / hog', money(s.feedPerHog), chg(s.feedPerHog, p && p.feedPerHog, false) || `${money(s.feedCost, 0)} feed`)}
        ${fig('Feed conversion', fcOk ? n(fc.live, 2) : '', fcOk ? E(['live', !fc.pounds && Number.isFinite(fc.carcass) ? `${n(fc.carcass, 2)} carcass` : '', fc.upto < last ? `${monthName(0)}–${monthName(fc.upto)}` : ''].filter(Boolean).join(' · ')) : '')}
        ${fig('Average $ / hog sold', money(s.hog.perHog), E([s.hog.price ? `${money(s.hog.price, 3)} / kg` : '', Number.isFinite(s.hog.avgWt) ? `${n(s.hog.avgWt, 1)} kg` : ''].filter(Boolean).join(' · ')))}
      </div>
      <div class="fr-sec"><h2>Statement of income and expenses<small>${E(period)}</small></h2>${stmt}</div>
    </section>`;

    const months = s.months.filter((m) => m.m <= last);
    const per = (a, b) => (b ? money(a / b) : '');
    const monthRows = months.map((m) => `<tr><td>${monthLong(m.m)}</td><td class="num">${money(m.income)}</td><td class="num">${money(m.expense)}</td><td class="num${m.income - m.expense < 0 ? ' neg' : ''}">${money(m.income - m.expense)}</td><td class="num">${n(m.shipped)}</td><td class="num">${per(m.income, m.shipped)}</td><td class="num">${per(m.expense, m.shipped)}</td><td class="num">${per(m.income - m.expense, m.shipped)}</td><td class="num">${m.idxHead ? n(m.idx / m.idxHead, 1) : ''}</td><td class="num">${m.wtHead ? n(m.wt / m.wtHead, 1) : ''}</td></tr>`).join('');
    const ti = U.sum(months.map((m) => m.idx)); const tih = U.sum(months.map((m) => m.idxHead)); const tw = U.sum(months.map((m) => m.wt)); const twh = U.sum(months.map((m) => m.wtHead));
    const page2 = `<section class="fr-page">${H.run('Month by month')}
      <div class="fr-sec"><h2>Income and expenses by month<span class="fr-legend"><i style="background:${INCOME}"></i>Income<i style="background:${EXPENSE}"></i>Expenses</span></h2>
        ${reportChart(s.months, { label: (i) => monthName(i), dim: (i) => i > last })}</div>
      <div class="fr-sec"><h2>Monthly report<small>Hogs shipped = hog sales and cripples</small></h2>
        <table><thead><tr><th>Month</th><th class="num">Income</th><th class="num">Expenses</th><th class="num">Balance</th><th class="num">Hogs</th><th class="num">Income / hog</th><th class="num">Cost / hog</th><th class="num">Profit / hog</th><th class="num">Index</th><th class="num">Weight</th></tr></thead>
        <tbody>${monthRows}</tbody>
        <tfoot><tr><td>Total</td><td class="num inc">${money(s.income)}</td><td class="num exp">${money(s.expense)}</td><td class="num${s.balance < 0 ? ' neg' : ''}">${money(s.balance)}</td><td class="num">${n(s.shipped)}</td><td class="num">${per(s.income, s.shipped)}</td><td class="num">${per(s.expense, s.shipped)}</td><td class="num">${per(s.balance, s.shipped)}</td><td class="num">${tih ? n(ti / tih, 1) : ''}</td><td class="num">${twh ? n(tw / twh, 1) : ''}</td></tr></tfoot></table></div>
    </section>`;

    const key = keyFigures(y, s);
    const half = Math.ceil(key.length / 2);
    const keyTable = (list) => `<table class="fr-key"><tbody>${list.map(([l, v, note]) => `<tr><td>${E(l)}${note ? `<div class="note">${E(note)}</div>` : ''}</td><td class="num">${E(v)}</td></tr>`).join('')}</tbody></table>`;
    const catRows = [...s.byCat].sort((a, b) => a.code - b.code);
    const sub = (label, list) => { const t = U.sum(list.map((c) => c.total)); return `<tr><td></td><td>${E(label)}</td><td></td><td class="num">${money(t)}</td><td></td><td class="num">${pct(t / s.expense)}</td><td class="num">${s.shipped ? money(t / s.shipped) : ''}</td></tr>`; };
    const page3 = `<section class="fr-page">${H.run('Year end')}
      <div class="fr-sec"><h2>Year end ${y}${last < 11 ? `<small>${E(period)}</small>` : ''}</h2><div class="fr-two">${keyTable(key.slice(0, half))}${keyTable(key.slice(half))}</div></div>
      <div class="fr-sec flow"><h2>Expenses by type<small>quantities and average prices</small></h2><table><thead><tr><th>Type</th><th>Expense</th><th>Quantity</th><th class="num">Total</th><th>Average price</th><th class="num">% of exp.</th><th class="num">$ / hog</th></tr></thead><tbody>
        ${catRows.map((c) => `<tr><td>${E(String(c.code || '–'))}</td><td>${E(c.name)}${c.feed ? '<span class="fr-tag">feed</span>' : ''}</td><td>${E(unitsOf(c))}</td><td class="num">${money(c.total)}</td><td>${E(perUnitOf(c))}</td><td class="num">${pct(c.total / s.expense)}</td><td class="num">${s.shipped ? money(c.total / s.shipped) : ''}</td></tr>`).join('')}
        </tbody><tfoot>${sub('Feed', catRows.filter((c) => c.feed))}${sub('Operating', catRows.filter((c) => !c.feed))}${sub('Total expenses', catRows)}</tfoot></table></div>
      <div class="fr-end"><span>Prepared with SwineOS from the barn's own records</span><span>${E(H.farm)} · printed ${E(H.printed)}</span></div>
    </section>`;

    // the list open on the Expenses or Income tab, as filtered there
    let page4 = '';
    if ((tab === 'exp' || tab === 'inc') && current && current.printNode) {
      const t = current.printNode();
      const tbl = t.tagName === 'TABLE' ? t : t.querySelector('table');
      if (tbl) {
        tbl.className = 'fr-list';
        U.$$('td', tbl).forEach((td) => { if (td.style.textAlign === 'right') { td.removeAttribute('style'); td.className = 'num'; } });
        page4 = `<section class="fr-page">${H.run(current.printTitle || 'List')}<div class="fr-sec flow"><h2>${E(current.printTitle || '')}<small>${U.$$('tbody tr', tbl).length} records</small></h2>${tbl.outerHTML}</div></section>`;
      }
    }
    return page1 + page2 + page3 + page4;
  }

  /** The History tab printed: every year on file, on a landscape page. */
  function historyReportHTML(current) {
    const E = U.esc;
    const ys = years().filter((y) => lastMonth(y) >= 0);
    const span = ys.length > 1 ? `${ys[0]} – ${ys[ys.length - 1]}` : String(ys[0] || '');
    const H = reportHeads('Barn history', span);
    if (!ys.length) return `<section class="fr-page">${H.lh}<h1 class="fr-title">Barn history</h1><p class="fr-sub">Nothing has been recorded yet.</p></section>`;
    const rows = ys.map((y) => { const s = summarize(y); return { y, income: s.income, expense: s.expense, last: lastMonth(y) }; });
    const tbl = current && current.printNode ? current.printNode() : null;
    let table = '';
    if (tbl) {
      tbl.className = 'fr-wide';
      U.$$('[tabindex],[title]', tbl).forEach((el) => { el.removeAttribute('tabindex'); el.removeAttribute('title'); });
      table = tbl.outerHTML;
    }
    const inc = U.sum(rows.map((r) => r.income)); const exp = U.sum(rows.map((r) => r.expense));
    const thisYear = +U.today().slice(0, 4);
    return `<section class="fr-page wide">${H.lh}
      <h1 class="fr-title">Barn history ${E(span)}</h1>
      <p class="fr-sub">${ys.length} year${ys.length === 1 ? '' : 's'} on file · income and expenses by year</p>
      <div class="fr-figs sm" style="border-top:.75pt solid #1b2233">
        <div><span>Income</span><b class="inc">${E(money(inc, 0))}</b><em>all years</em></div>
        <div><span>Expenses</span><b class="exp">${E(money(exp, 0))}</b><em>all years</em></div>
        <div><span>Balance</span><b${inc - exp < 0 ? ' class="exp"' : ''}>${E(money(inc - exp, 0))}</b><em>${inc ? pct((inc - exp) / inc) + ' of income' : ''}</em></div>
        <div><span>Years</span><b>${ys.length}</b><em>${E(span)}</em></div>
      </div>
      <div class="fr-sec"><h2>Income and expenses by year<span class="fr-legend"><i style="background:${INCOME}"></i>Income<i style="background:${EXPENSE}"></i>Expenses</span></h2>
        ${reportChart(rows, { height: 140, label: (i) => (rows.length > 14 ? `'${String(rows[i].y).slice(2)}` : String(rows[i].y)), dim: (i) => rows[i].last < 11 && rows[i].y >= thisYear })}</div>
      <div class="fr-sec flow"><h2>Year by year<small>newest first · hogs shipped = hog sales and cripples</small></h2>${table}</div>
      <div class="fr-end"><span>Prepared with SwineOS from the barn's own records</span><span>${E(H.farm)} · printed ${E(H.printed)}</span></div></section>`;
  }

  /** The report as a whole HTML document, ready to print. */
  function reportDoc(y, tab, current) {
    const st = S.store.settings;
    const title = tab === 'history' ? `Barn history${st.farmName ? ' - ' + st.farmName : ''}` : `Finance report ${y}${st.farmName ? ' - ' + st.farmName : ''}`;
    const foot = `${st.farmName || 'SwineOS'}  ·  ${tab === 'history' ? 'Barn history' : `Finance report ${y}`}`;
    return { title, html: `<!doctype html><html><head><meta charset="utf-8"><title>${U.esc(title)}</title><style>${REPORT_CSS}${reportPageCSS(foot)}</style></head><body>${reportHTML(y, tab, current)}</body></html>` };
  }

  /** Print the finance report from a hidden frame; the print dialog's "Save as PDF" makes the PDF. */
  function printReport(y, tab, current) {
    const { title, html } = reportDoc(y, tab, current);
    U.$$('iframe.fin-print-frame').forEach((f) => f.remove());
    const frame = h('iframe.fin-print-frame', { title: 'Finance report', 'aria-hidden': 'true', style: { position: 'fixed', right: '0', bottom: '0', width: '0', height: '0', border: '0' } });
    document.body.appendChild(frame);
    const doc = frame.contentDocument;
    doc.open(); doc.write(html); doc.close();
    const save = () => {
      ui().saveFile(title.toLowerCase().replace(/[^a-z0-9]+/g, '-') + '.html', html, 'text/html');
      ui().toast('Printing is not available here. The report was saved as a file: open it in your browser and print it or save it as a PDF.');
    };
    if (window.claude) { frame.remove(); save(); return; } // the Claude app has no print dialog
    const go = () => {
      try { frame.contentWindow.focus(); frame.contentWindow.print(); } catch (e) { save(); }
    };
    setTimeout(go, 300);
  }

  /** What an import leaves alone: records typed in SwineOS, and imported lines changed in SwineOS since. */
  function keptNote(kept, yrs) {
    const typed = kept.filter((r) => !String(r.id || '').startsWith('x')); const changed = kept.length - typed.length;
    const when = yrs.length > 1 ? 'these years' : String(yrs[0]);
    const parts = [];
    if (typed.length) parts.push(`${n(typed.length)} ${typed.length === 1 ? 'record' : 'records'} typed in SwineOS (${money(U.sum(typed.map((r) => r.total)))})`);
    if (changed) parts.push(`${n(changed)} workbook ${changed === 1 ? 'line' : 'lines'} changed in SwineOS`);
    return `Kept as ${kept.length === 1 ? 'it is' : 'they are'} for ${when}: ${parts.join(' and ')}.` + (typed.length ? ' If a typed record is also a line in this workbook, delete one of the two after importing.' : '');
  }
  /** A record that came from an Excel import and has not been changed in SwineOS since (ids from an import start with x). */
  function fromImport(r) { return String(r.id || '').startsWith('x') && !r.hand; }

  /* ---------- Finance settings ---------- */
  function settingsDialog(render) {
    const fs = finSettings();
    const y = view.year;
    const herd = herdSows(y);
    const sows = ui().input('fs-sows', fs.sows[y] || '', { inputmode: 'numeric', placeholder: herd ? String(herd) : '' });
    const fc = fcrSettings();
    const dressing = ui().input('fs-dress', String(fc.dressing), { inputmode: 'decimal', style: { maxWidth: '90px' } });
    const bu = Object.fromEntries(Object.entries(fc.bushel).map(([k, v]) => [k, ui().input('fs-bu-' + k, String(v), { inputmode: 'decimal', style: { maxWidth: '90px' } })]));
    const buOther = ui().input('fs-bu-other', String(fc.otherBushel), { inputmode: 'decimal', style: { maxWidth: '90px' } });
    const list = cats().map((c) => ({ ...c }));
    const tbody = h('tbody');
    const draw = () => {
      tbody.innerHTML = '';
      list.forEach((c, i) => tbody.appendChild(h('tr',
        h('td', h('input.fs-code', { value: c.code, inputmode: 'numeric', 'aria-label': 'Code', oninput: (e) => { c.code = +e.target.value || 0; } })),
        h('td', h('input', { value: c.name, 'aria-label': 'Name', oninput: (e) => { c.name = e.target.value; } })),
        h('td.c', h('input', { type: 'checkbox', checked: c.feed, 'aria-label': 'Counts as feed', onchange: (e) => { c.feed = e.target.checked; } })),
        h('td', S.store.fin().some((r) => r.kind === 'exp' && Number(r.cat) === c.code) ? h('span.fin-muted', 'in use') : h('button.linkbtn', { type: 'button', onclick: () => { list.splice(i, 1); draw(); } }, 'Remove')))));
    };
    draw();
    const body = h('div.fin-form.fin-settings',
      h('h3', `Number of sows in ${y}`),
      ui().field('Average breeding females', sows, herd ? `Leave blank to use the herd records: ${herd} breeding females.` : 'Used for income and hogs shipped per sow per year.'),
      h('h3', 'Feed conversion'),
      h('p.fin-muted', 'Feed conversion is kg of feed ÷ kg of pig. The feed is the quantity of the feed expenses (grain from the bins entered as an expense counts as fed). Hog sale weights are carcass weights: the dressing % turns them into live weight.'),
      ui().field('Dressing %', dressing, 'Carcass weight as a % of live weight (about 80 for index hogs)'),
      h('div.fs-bu', Object.entries(bu).map(([k, el]) => ui().field(`${k.charAt(0)}${k.slice(1).toLowerCase()}, kg per bushel`, el)), ui().field('Other grain, kg per bushel', buOther)),
      h('h3', 'Expense types'),
      h('p.fin-muted', 'The type codes from the TYPE column of the expense sheet. Types marked feed add up to the feed cost.'),
      h('div.fin-scroll.fs-cats', h('table.fin-table', h('thead', h('tr', h('th', 'Code'), h('th', 'Name'), h('th.c', 'Feed'), h('th'))), tbody)),
      h('button.fin-btn', { type: 'button', onclick: () => { list.push({ code: Math.max(0, ...list.map((c) => c.code)) + 1, name: '', feed: false }); draw(); } }, ico('plus'), 'Add a type'));
    ui().modal({ title: 'Finance settings', width: 560, cls: 'fin-dlg', body, buttons: [
      { label: 'Save', primary: true, onClick: async () => {
        const codes = list.map((c) => c.code);
        if (codes.some((c) => !c) || new Set(codes).size !== codes.length) { ui().toast('Every type needs its own code number.', 'error'); return true; }
        const v = num(sows.value);
        const s2 = { ...fs.sows }; if (v) s2[y] = v; else delete s2[y];
        const pos = (el, d) => { const x = num(el.value); return x && x > 0 ? x : d; };
        const fcr = { dressing: Math.min(100, pos(dressing, fc.dressing)), bushel: Object.fromEntries(Object.entries(bu).map(([k, el]) => [k, pos(el, fc.bushel[k])])), otherBushel: pos(buOther, fc.otherBushel) };
        await saveFinSettings({ cats: list.map((c) => ({ code: c.code, name: c.name.trim() || `Type ${c.code}`, feed: !!c.feed })), sows: s2, fcr });
        render();
        return false;
      } },
      { label: 'Cancel' },
    ] });
  }

  /* ---------- Import Excel ---------- */
  function importDialog(render) {
    const status = h('div.fin-import-status');
    const pick = h('label.fin-drop',
      h('input', { type: 'file', accept: '.xls,.xlsx,application/vnd.ms-excel,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', onchange: (e) => read(e.target.files[0]) }),
      ico('upload'), h('b', 'Choose an Excel file'), h('span', 'The Expense & Income workbook (.xls or .xlsx)'));
    const m = ui().modal({ title: 'Import Excel workbook', width: 600, cls: 'fin-dlg', body: h('div', pick, status), buttons: [{ label: 'Close' }] });
    async function read(file) {
      if (!file) return;
      status.innerHTML = ''; status.append(h('p', `Reading ${file.name}…`));
      let res;
      try {
        const wb = await S.xls.readWorkbook(await file.arrayBuffer(), S.pigwin && S.pigwin.unzip);
        res = S.finImport.convert(wb, view.year);
      } catch (e) { status.innerHTML = ''; status.append(h('p.fin-err', e.message || String(e))); return; }
      if (!res.records.length) { status.innerHTML = ''; status.append(h('p.fin-err', 'No expenses or income were found in this workbook. It needs sheets named EXPENSE, HOGS SALES, CRIPPLES or CULL SOW & BOARS with a MONTH column.')); return; }
      const groups = [
        ['Expenses', res.records.filter((r) => r.kind === 'exp')],
        ...Object.entries(STREAMS).map(([k, x]) => [x.label, res.records.filter((r) => r.stream === k)]),
      ].filter(([, l]) => l.length);
      // records already here that this import stands in for: the same years' expenses / income streams
      const kinds = new Set(res.records.map((r) => r.kind + (r.stream || '')));
      const yrs = res.years && res.years.length ? res.years : [res.year];
      const span = yrs.length > 1 ? `${yrs[0]}–${yrs[yrs.length - 1]} (${yrs.length} years)` : String(yrs[0]);
      const same = S.store.fin().filter((r) => kinds.has(r.kind + (r.stream || '')) && yrs.includes(+r.date.slice(0, 4)));
      // only records that came from an earlier Excel import are replaced; anything typed or changed in SwineOS stays
      const replaced = same.filter(fromImport);
      const kept = same.filter((r) => !fromImport(r));
      const keptIds = new Set(kept.map((r) => r.id));
      const incoming = res.records.filter((r) => !keptIds.has(r.id)); // a line changed by hand keeps the hand-made version
      const replace = h('input', { type: 'checkbox', checked: true });
      status.innerHTML = '';
      status.append(
        h('p', h('b', file.name), `  ·  ${span}`, res.farm ? `  ·  ${res.farm}` : '', res.sows && yrs.length === 1 ? `  ·  ${n(res.sows)} sows` : ''),
        h('table.fin-table', h('tbody', groups.map(([label, l]) => h('tr', h('td', label), h('td.num', `${n(l.length)} ${l.length === 1 ? 'record' : 'records'}`),
          h('td.num', money(U.sum(l.map((r) => r.total)))), h('td.num', l[0].kind === 'inc' ? `${n(U.sum(l.map((r) => r.head)))} head` : ''))))),
        replaced.length ? h('label.fin-check', replace, ` Replace the ${n(replaced.length)} records from earlier Excel imports of ${yrs.length > 1 ? 'these years' : yrs[0]} (recommended, so nothing is counted twice)`) : null,
        kept.length ? h('p.fin-hint', keptNote(kept, yrs)) : null,
        h('div.fin-import-go', h('button.fin-btn.solid', { type: 'button', onclick: go }, ico('upload'), `Import ${n(incoming.length)} records`)));
      async function go(e) {
        e.target.disabled = true;
        const removeIds = replaced.length && replace.checked ? replaced.map((r) => r.id) : [];
        await S.store.putFin(incoming, removeIds);
        // the workbook's expense types and number of sows
        const fs = finSettings();
        const known = new Set(fs.cats.map((c) => c.code));
        const extra = res.codes.filter((c) => !known.has(c.code)).map((c) => ({ code: c.code, name: c.name.charAt(0) + c.name.slice(1).toLowerCase(), feed: false }));
        const usedCodes = new Set(res.records.filter((r) => r.kind === 'exp').map((r) => Number(r.cat)).filter((c) => c && !known.has(c) && !extra.some((x) => x.code === c)));
        usedCodes.forEach((c) => extra.push({ code: c, name: `Type ${c}`, feed: false }));
        const patch = {};
        if (extra.length) patch.cats = [...fs.cats, ...extra];
        // sows per year from the workbook, for years that have none set yet
        const sows = { ...(res.sowsByYear || {}) }; if (res.sows && !sows[res.year]) sows[res.year] = res.sows;
        const newSows = Object.entries(sows).filter(([y2, v]) => v && !fs.sows[y2]);
        if (newSows.length) patch.sows = { ...fs.sows, ...Object.fromEntries(newSows) };
        if (Object.keys(patch).length) await saveFinSettings(patch);
        if (res.farm && (!S.store.settings.farmName || S.store.settings.farmName === S.DEFAULT_SETTINGS.farmName)) await S.store.saveSettings({ ...S.store.settings, farmName: res.farm });
        S.store.log(`Imported finance workbook ${file.name}: ${res.records.length} records`);
        view.year = res.year;
        view.tab = 'overview';
        m.close();
        render();
        ui().toast(`Imported ${n(res.records.length)} records from ${file.name}.`, 'ok');
      }
    }
  }

  const VIEWS = { overview: overviewView, history: historyView, exp: expensesView, inc: incomeView, year: yearEndView };

  S.finance = { open, summarize, reportHTML, reportDoc, importDialog: (done) => importDialog(done || (() => {})),
    // shared with the other royal blue screens (Moved to Finisher)
    kit: { money, n, num, ico, kpi, barList, filterBar, tableOf, datalist, moneyInput, dialogFoot, viewDialog, remove, changedLine, distinct, monthsIn } };
})(window.SOS);
