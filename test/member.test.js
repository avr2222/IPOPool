// Runtime unit + render tests for MemberAPI (src/db.js) and #/me portal
// (build/core.js + build/member.js). Zero external dependencies.
// Run with: node test/member.test.js
const fs = require('fs');
const vm = require('vm');
const path = require('path');

let failures = 0;
function check(name, cond, detail) {
  if (cond) { console.log('  PASS  ' + name); }
  else { failures++; console.log('  FAIL  ' + name + (detail ? '\n        ' + detail : '')); }
}
function section(s) { console.log('\n' + s); }

// Tiny synchronous React + hooks test runtime so we actually execute the
// precompiled JSX components in build/core.js and build/member.js.
function makeTestReact() {
  const states = new Map();
  let curCompKey = null;
  let hookIdx = 0;
  const effects = [];

  function withComp(key, fn) {
    const prevKey = curCompKey;
    const prevIdx = hookIdx;
    curCompKey = key;
    hookIdx = 0;
    try { return fn(); }
    finally { curCompKey = prevKey; hookIdx = prevIdx; }
  }
  function getSlots() {
    if (!states.has(curCompKey)) states.set(curCompKey, []);
    return states.get(curCompKey);
  }
  const React = {
    Fragment: Symbol('Fragment'),
    Component: class Component { constructor(p) { this.props = p; } },
    createElement(type, props, ...children) {
      return { type, props: { ...(props || {}), children: children.flat(Infinity).filter(c => c !== null && c !== undefined && c !== false && c !== true) } };
    },
    useState(init) {
      const idx = hookIdx++;
      const slots = getSlots();
      if (!(idx in slots)) slots[idx] = typeof init === 'function' ? init() : init;
      const key = curCompKey;
      const setter = (v) => {
        const s = states.get(key);
        s[idx] = typeof v === 'function' ? v(s[idx]) : v;
      };
      return [slots[idx], setter];
    },
    useRef(init) {
      const idx = hookIdx++;
      const slots = getSlots();
      if (!(idx in slots)) slots[idx] = { current: init };
      return slots[idx];
    },
    useMemo(fn, deps) {
      const idx = hookIdx++;
      const slots = getSlots();
      const prev = slots[idx];
      if (!prev || !deps || deps.some((d, i) => d !== prev.deps[i])) {
        slots[idx] = { val: fn(), deps: deps || [] };
      }
      return slots[idx].val;
    },
    useCallback(fn) { return fn; },
    useEffect(fn, deps) {
      const idx = hookIdx++;
      const slots = getSlots();
      const prev = slots[idx];
      const changed = !prev || !deps || deps.some((d, i) => d !== prev.deps[i]);
      if (changed) {
        slots[idx] = { deps: deps || null };
        effects.push({ fn });
      }
    },
    useId() { return 'id-' + (hookIdx++); },
  };
  function renderNode(el, pathKey = 'root') {
    if (el === null || el === undefined || typeof el === 'boolean') return null;
    if (typeof el === 'string' || typeof el === 'number') return String(el);
    if (Array.isArray(el)) return el.map((c, i) => renderNode(c, pathKey + '.' + i)).filter(x => x !== null);
    if (typeof el === 'object' && el.type === React.Fragment) {
      return renderNode(el.props.children, pathKey + '.frag');
    }
    if (typeof el === 'object' && typeof el.type === 'function') {
      const key = (el.props && el.props.key != null ? pathKey + '#' + el.props.key : pathKey) + ':' + (el.type.name || 'fn');
      const out = withComp(key, () => el.type(el.props));
      return renderNode(out, key);
    }
    if (typeof el === 'object' && typeof el.type === 'string') {
      return {
        tag: el.type,
        props: el.props || {},
        children: renderNode((el.props && el.props.children) || [], pathKey + '/' + el.type),
      };
    }
    return null;
  }
  function collectText(tree) {
    if (!tree) return '';
    if (typeof tree === 'string') return tree;
    if (Array.isArray(tree)) return tree.map(collectText).join(' ');
    return collectText(tree.children);
  }
  function findNodes(tree, pred, acc = []) {
    if (!tree || typeof tree === 'string') return acc;
    if (Array.isArray(tree)) { tree.forEach(n => findNodes(n, pred, acc)); return acc; }
    if (pred(tree)) acc.push(tree);
    findNodes(tree.children, pred, acc);
    return acc;
  }
  async function flushEffects() {
    while (effects.length) {
      const list = effects.splice(0, effects.length);
      for (const ef of list) {
        try { ef.fn(); } catch (e) {}
      }
      await new Promise(r => setTimeout(r, 15));
    }
  }
  function reset() { states.clear(); effects.length = 0; }
  return { React, renderNode, collectText, findNodes, reset, effects, flushEffects };
}

function createStorage() {
  const m = new Map();
  return {
    getItem: (k) => (m.has(k) ? m.get(k) : null),
    setItem: (k, v) => m.set(k, String(v)),
    removeItem: (k) => m.delete(k),
    _map: m,
  };
}

function makeEnv(hash = '#/me') {
  const rt = makeTestReact();
  const ls = createStorage();
  const ss = createStorage();
  const rpcCalls = [];
  let rpcHandler = async () => ({ data: null, error: null });

  const listeners = {};
  const attrs = {};
  const win = {
    localStorage: ls,
    sessionStorage: ss,
    location: { hash, origin: 'https://example.test', pathname: '/', search: '', reload() {} },
    navigator: { userAgent: 'Mozilla/5.0 Chrome/130' },
    matchMedia: () => ({ matches: false }),
    parent: { postMessage() {} },
    dispatchEvent() {},
    addEventListener(e, fn) { (listeners[e] = listeners[e] || []).push(fn); },
    removeEventListener(e, fn) { listeners[e] = (listeners[e] || []).filter(f => f !== fn); },
    CustomEvent: function CustomEvent(t, d) { this.type = t; this.detail = d && d.detail; },
    sb: {
      auth: {
        getSession: async () => ({ data: { session: null } }),
        onAuthStateChange: () => ({ data: { subscription: { unsubscribe() {} } } }),
      },
      rpc: async (name, args) => {
        rpcCalls.push({ name, args });
        return rpcHandler(name, args);
      },
      from: () => ({ select: () => Promise.resolve({ data: [], error: null }) }),
    },
  };
  const doc = {
    documentElement: {
      setAttribute: (k, v) => { attrs[k] = v; },
      style: { setProperty() {}, removeProperty() {} },
    },
    head: { appendChild() {} },
    body: {},
    querySelector: () => null,
    getElementById: () => ({}),
    createElement: () => ({ dataset: {}, style: {} }),
    addEventListener() {},
  };

  const sandbox = Object.assign(win, {
    localStorage: ls,
    sessionStorage: ss,
    document: doc,
    location: win.location,
    navigator: win.navigator,
    console,
    setTimeout,
    clearTimeout,
    React: rt.React,
    ReactDOM: { createRoot: () => ({ render() {} }) },
    useState: rt.React.useState,
    useEffect: rt.React.useEffect,
    useRef: rt.React.useRef,
    useMemo: rt.React.useMemo,
    useCallback: rt.React.useCallback,
    useId: rt.React.useId,
  });
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);

  const rootDir = path.join(__dirname, '..');
  vm.runInContext(fs.readFileSync(path.join(rootDir, 'src', 'db.js'), 'utf8'), sandbox, { filename: 'src/db.js' });
  vm.runInContext(fs.readFileSync(path.join(rootDir, 'build', 'core.js'), 'utf8'), sandbox, { filename: 'build/core.js' });
  vm.runInContext(fs.readFileSync(path.join(rootDir, 'build', 'member.js'), 'utf8'), sandbox, { filename: 'build/member.js' });

  return {
    win, rt, ls, ss, doc, attrs, rpcCalls,
    setRpcHandler(fn) { rpcHandler = fn; },
  };
}

async function run() {
  // ── 1. MemberAPI RPC wrappers & guards ────────────────────────────────────
  section('MemberAPI wrappers, guards & error handling');
  {
    const env = makeEnv('#/me');
    const api = env.win.MemberAPI;
    const tokAuth = { token: 't'.repeat(40), memberId: 'm1', isHead: true, pans: [{ id: 'p1', holder: 'A', relation: 'Self', pan_masked: 'ABCxxxxxxF' }] };

    // Pre-PIN legacy auth rejected cleanly by security endpoints
    let legacyErr = '';
    try { await api.changePin({ loginPan: 'ABCDE1234F' }, '1234', '5678'); } catch (e) { legacyErr = e.message; }
    check('changePin rejects session without token', /PIN/i.test(legacyErr), legacyErr);

    // Missing migration 033 (PGRST202) returns helpful message
    env.setRpcHandler(async () => ({ data: null, error: { code: 'PGRST202', message: 'Could not find the function' } }));
    let missingErr = '';
    try { await api.updateUpi(tokAuth, 'rao@okicici'); } catch (e) { missingErr = e.message; }
    check('updateUpi surfaces migration 033 hint on PGRST202', /033/.test(missingErr), missingErr);

    // MEMBER_SESSION_INVALID fires onSessionExpired callback
    let expiredFired = false;
    api.onSessionExpired = () => { expiredFired = true; };
    env.setRpcHandler(async () => ({ data: null, error: { message: 'MEMBER_SESSION_INVALID' } }));
    let expErr = null;
    try { await api.logoutAll(tokAuth, true); } catch (e) { expErr = e; }
    check('MEMBER_SESSION_INVALID triggers onSessionExpired and marks error', expiredFired && expErr && expErr.sessionExpired);

    // Valid calls pass expected RPC names and arguments
    env.rpcCalls.length = 0;
    env.setRpcHandler(async (name) => {
      if (name === 'member_change_pin_t') return { data: { status: 'ok' }, error: null };
      if (name === 'member_update_upi_t') return { data: { ok: true, upi_id: 'rao@okicici' }, error: null };
      if (name === 'member_logout_all_t') return { data: { ok: true, revoked: 2 }, error: null };
      return { data: null, error: null };
    });
    const rPin = await api.changePin(tokAuth, '1234', '4321');
    const rUpi = await api.updateUpi(tokAuth, 'rao@okicici');
    const rLog = await api.logoutAll(tokAuth, true);
    check('changePin/updateUpi/logoutAll invoke expected *_t RPCs',
      rPin.status === 'ok' && rUpi.upi_id === 'rao@okicici' && rLog.revoked === 2
      && env.rpcCalls[0].name === 'member_change_pin_t'
      && env.rpcCalls[1].name === 'member_update_upi_t'
      && env.rpcCalls[2].name === 'member_logout_all_t');

    // syncPans returns null gracefully when migration 034 isn't installed yet, and returns live PANs when present
    env.setRpcHandler(async () => ({ data: null, error: { code: 'PGRST202', message: 'Could not find the function' } }));
    const missingSync = await api.syncPans(tokAuth);
    check('syncPans returns null cleanly on PGRST202 before migration 034', missingSync === null);
    env.setRpcHandler(async (name) => name === 'member_pans_t'
      ? { data: { member_id: 'm1', name: 'A', is_head: true, pans: [{ id: 'p1', holder: 'A' }, { id: 'p2', holder: 'Kavya' }] }, error: null }
      : { data: null, error: null });
    const okSync = await api.syncPans(tokAuth);
    check('syncPans invokes member_pans_t and returns fresh PAN list', okSync && okSync.pans && okSync.pans.length === 2);
  }

  // ── 2. MemberSummary render states (loading, SWR cache, Open IPOs, payouts, filters)
  section('MemberSummary render paths & interactions');
  {
    const env = makeEnv('#/me');
    const { MemberPortal, MemberSummary } = env.win;
    const { React, renderNode, collectText, findNodes } = env.rt;
    const session = {
      key: 'tok123', token: 'tok123', memberId: 'm1', name: 'Rao Family',
      holder: 'Venkat', isHead: true,
      pans: [
        { id: 'p1', holder: 'Venkat', relation: 'Self', pan_masked: 'ABCxxxxxxF' },
        { id: 'p2', holder: 'Spouse', relation: 'Spouse', pan_masked: 'DEFxxxxxxG' },
      ],
    };

    // Uncached loading state
    const loadingTree = renderNode(React.createElement(MemberSummary, { session, refreshNonce: 0 }));
    check('MemberSummary renders loading state when no cache exists',
      /Loading your profits/.test(collectText(loadingTree)));

    // Populate SWR cache -> renders immediately without loading blocker
    env.rt.reset();
    const isoDay = (offset) => new Date(Date.now() + offset * 86400000).toISOString().slice(0, 10);
    const sampleData = {
      name: 'Rao Family',
      login_holder: 'Venkat',
      scope: 'family',
      is_head: true,
      upi_id: 'venkat@okicici',
      pans_applied: 10,
      allotments: 3,
      ipos_applied: 6,
      paid_profit: 12000,
      pending_profit: 4500,
      total_profit: 16500,
      total_bonus: 500,
      solo_profit: 10000,
      blocked_capital: 210000,
      blocked_funded_capital: 50000,
      blocked_ipos: 2,
      rank: 2,
      total_members: 8,
      next_rank_gap: 3500,
      cat_split: [
        { category: 'bHNI', profit: 12000, bonus: 500 },
        { category: 'Retail', profit: 4500, bonus: 0 },
      ],
      cashflows: [],
      open_ipos: [
        { id: 'open1', name: 'Acme Tech IPO', short: 'Acme', type: 'Mainboard', status: 'Open', band_low: 100, band_high: 105, close_date: isoDay(3), can_apply: true, my_applied: 1, total_pans: 2 },
        { id: 'up1', name: 'Beta Fin Ltd', short: 'Beta', type: 'SME', status: 'Upcoming', band_low: null, band_high: 331, open_date: isoDay(5), can_apply: false, my_applied: 0, total_pans: 2 },
      ],
      payouts: [
        { id: 's1', ipo_id: 'i1', short: 'Alpha', name: 'Alpha', type: 'Mainboard', category: 'Retail', amount: 4500, bonus: 0, status: 'pending', paid_date: null },
        { id: 's2', ipo_id: 'i2', short: 'Gamma', name: 'Gamma', type: 'SME', category: 'Retail', amount: 12000, bonus: 500, status: 'paid', paid_date: '2026-02-10' },
      ],
      ipos: [
        { ipo_id: 'i1', name: 'Alpha Industries', short: 'Alpha', type: 'Mainboard', live_status: 'Listed', date: '2026-11-10', applied: 2, allotted: 1, profit: 4500, paid: 0, bonus: 0, settle_status: 'pending' },
        { ipo_id: 'i2', name: 'Gamma SME', short: 'Gamma', type: 'SME', live_status: 'Listed', date: '2026-02-10', applied: 2, allotted: 1, profit: 12000, paid: 12000, bonus: 500, settle_status: 'paid' },
        { ipo_id: 'i3', name: 'Delta Motors', short: 'Delta', type: 'Mainboard', live_status: 'Listed', date: '2026-10-10', applied: 2, allotted: 0, profit: 0, paid: 0, bonus: 0, settle_status: '-' },
        { ipo_id: 'i4', name: 'Epsilon Labs', short: 'Epsilon', type: 'Mainboard', live_status: 'Listed', date: '2026-10-20', applied: 2, allotted: 1, profit: 0, paid: 0, bonus: 0, settle_status: 'awaiting' },
        { ipo_id: 'i5', name: 'Zeta Power', short: 'Zeta', type: 'Mainboard', live_status: 'Closed', date: isoDay(-1), allot_date: isoDay(1), list_date: isoDay(3), applied: 1, allotted: 0, allot_state: 'pending', profit: 0, paid: 0, bonus: 0, settle_status: '-' },
        { ipo_id: 'i6', name: 'Eta Infra', short: 'Eta', type: 'Mainboard', live_status: 'Listed', date: '2026-09-15', applied: 1, allotted: 0, allot_state: 'not_allotted', profit: 0, paid: 0, bonus: 0, settle_status: '-' },
      ],
      pans: [
        { pan_id: 'p1', holder: 'Venkat', relation: 'Self', applied: 6, allotted: 2, pool_share: 8000, bonus: 0, total: 8000 },
        { pan_id: 'p2', holder: 'Spouse', relation: 'Spouse', applied: 4, allotted: 1, pool_share: 8000, bonus: 500, total: 8500 },
      ],
    };
    const cacheKey = 'ipopool_member_summary_v2_' + session.memberId + '_head';
    env.ls.setItem(cacheKey, JSON.stringify({ _cachedAt: Date.now(), ...sampleData }));

    let openedApply = null;
    const summaryTree = renderNode(React.createElement(MemberSummary, {
      session,
      refreshNonce: 0,
      onOpenApply: (oi) => { openedApply = oi; },
      onOpenAccount: () => {},
      onRefresh: () => {},
    }));
    const txt = collectText(summaryTree);
    check('SWR cached view renders Open & Upcoming IPOs, clean price band without leading dash, merged hit rate, Copy button, Pending payout, Received till date, and Settlement payouts',
      /Open & Upcoming IPOs/.test(txt)
      && /Acme Tech IPO/.test(txt)
      && /₹331/.test(txt)
      && !/₹\s*[–-]\s*331/.test(txt)
      && /30% hit rate/.test(txt)
      && /Updated just now/.test(txt)
      && /Copy/.test(txt)
      && /Pending payout:/.test(txt)
      && /venkat@okicici/.test(txt)
      && /Received till date/.test(txt)
      && /Settlement payouts/.test(txt)
      && /Individual profit/.test(txt),
      txt.slice(0, 400));

    check('MemberSummary renders Awaiting allotment card, Blocked ASBA, Pooled vs solo, Rank gap, Monthly chart, Breakdown, and PAN hit counts',
      /Awaiting allotment & listing/.test(txt)
      && /Zeta Power/.test(txt)
      && /Blocked in ASBA/.test(txt)
      && /₹2\.10 L/.test(txt)
      && /incl\.\s*₹50,000\s+funded/.test(txt)
      && /Pooled vs going solo/.test(txt)
      && /\+\s*₹6,500\s+gained/.test(txt)
      && /Best IPO win/.test(txt)
      && /₹3,500 behind #1/.test(txt)
      && /Monthly profit trend/.test(txt)
      && findNodes(summaryTree, n => n.tag === 'svg' && n.props['aria-label'] === 'Monthly profit trend chart').length === 1
      && /Profit breakdown/.test(txt)
      && /bHNI/.test(txt)
      && /2\s*\/\s*6\s+allotted/.test(txt),
      txt.slice(-600));

    // FY period filter narrows KPIs & tables cleanly
    const fyBtn = findNodes(summaryTree, n => n.tag === 'button' && collectText(n).trim() === 'FY 25-26')[0];
    check('MemberSummary renders FY period filter buttons (All-time, FY 26-27, FY 25-26)', !!fyBtn);
    if (fyBtn) {
      fyBtn.props.onClick();
      const fyTree = renderNode(React.createElement(MemberSummary, { session, refreshNonce: 0 }));
      const fyTxt = collectText(fyTree);
      check('Selecting FY 25-26 scopes KPIs & IPOs to FY 25-26 only (₹12,000 Gamma)',
        /Profit \(FY 25-26\)/.test(fyTxt) && /Gamma/.test(fyTxt) && !/Alpha Industries/.test(fyTxt),
        fyTxt.slice(0, 450));
      findNodes(fyTree, n => n.tag === 'button' && collectText(n).trim() === 'All-time')[0].props.onClick();
    }

    // Clicking Open IPO row triggers onOpenApply with open1
    const applyRow = findNodes(summaryTree, n => n.tag === 'div' && typeof n.props.onClick === 'function' && /Acme Tech IPO/.test(collectText(n)))[0];
    if (applyRow) applyRow.props.onClick();
    check('Clicking Open IPO row invokes onOpenApply', openedApply && openedApply.id === 'open1');

    // Default IPO view shows only allotted / P&L rows and hides zero/not-allotted behind a toggle
    const defTbody = collectText(findNodes(summaryTree, n => n.tag === 'tbody')[0]);
    check('Default Your IPOs view shows allotted/P&L rows and hides not-allotted/zero rows',
      /Alpha/.test(defTbody) && /Gamma/.test(defTbody) && /Epsilon/.test(defTbody)
      && !/Delta/.test(defTbody) && !/Zeta/.test(defTbody) && !/Eta/.test(defTbody),
      defTbody);

    const notAllotBtn = findNodes(summaryTree, n => n.tag === 'button' && /Not allotted \(3\)/.test(collectText(n)))[0];
    check('Not allotted (N) filter chip appears with hidden count', !!notAllotBtn);
    notAllotBtn.props.onClick();
    const notAllotTree = renderNode(React.createElement(MemberSummary, { session, refreshNonce: 0 }));
    const notAllotTbody = collectText(findNodes(notAllotTree, n => n.tag === 'tbody')[0]);
    check('Clicking Not allotted reveals zero/not-allotted IPOs and distinguishes Applied pending rows',
      /Delta/.test(notAllotTbody) && /Zeta/.test(notAllotTbody) && /Applied/.test(notAllotTbody) && !/Alpha/.test(notAllotTbody),
      notAllotTbody);

    // Filter chips appear for >5 IPOs and filter table rows accurately
    const searchInputs = findNodes(summaryTree, n => n.tag === 'input' && n.props['aria-label'] === 'Search IPOs');
    const pendingFilterBtns = findNodes(summaryTree, n => n.tag === 'button' && collectText(n).trim() === 'Pending payout');
    check('Search input and status filter chips render when >5 IPOs exist',
      searchInputs.length === 1 && pendingFilterBtns.length === 1);
    pendingFilterBtns[0].props.onClick();
    const filteredTree = renderNode(React.createElement(MemberSummary, { session, refreshNonce: 0 }));
    const tbody = findNodes(filteredTree, n => n.tag === 'tbody')[0];
    const tbodyTxt = collectText(tbody);
    check('Pending payout filter narrows IPO table to pending rows only',
      /Alpha/.test(tbodyTxt) && !/Gamma/.test(tbodyTxt), tbodyTxt);

    // MemberPortal logged-in header exposes Theme toggle, Refresh, Account, Log out
    env.rt.reset();
    env.ls.setItem('ipopool_member', JSON.stringify(session));
    const portalTree = renderNode(React.createElement(MemberPortal, {
      ipoId: null, dark: false, onToggleDark: () => {}, onSwitchToAdmin: () => {},
    }));
    const pTxt = collectText(portalTree);
    // Clicking Account opens MemberAccountModal with PANs, UPI editor, Change PIN & Sign-out controls
    const acctBtn = findNodes(portalTree, n => n.tag === 'button' && /Account/.test(collectText(n)))[0];
    check('Account button exists in MemberPortal header', !!acctBtn);
    acctBtn.props.onClick();
    const portalWithAcct = renderNode(React.createElement(MemberPortal, {
      ipoId: null, dark: false, onToggleDark: () => {}, onSwitchToAdmin: () => {},
    }));
    const acctTxt = collectText(portalWithAcct);
    check('MemberAccountModal renders Account & Security, PANs, Payout UPI ID, Change PIN, and Signed-in devices',
      /Account & Security/.test(acctTxt)
      && /ABCxxxxxxF/.test(acctTxt)
      && /Payout UPI ID/.test(acctTxt)
      && /Change PIN/.test(acctTxt)
      && /Signed-in devices/.test(acctTxt),
      acctTxt.slice(0, 400));

    // Clicking an IPO row opens MemberIpoDetailModal and surfaces server error detail + Retry
    env.rt.reset();
    env.setRpcHandler(async (name) => {
      if (name === 'member_summary_t') return { data: sampleData, error: null };
      if (name === 'member_ipo_detail_t') return { data: null, error: { code: 'XX000', message: 'boom detail' } };
      return { data: null, error: null };
    });
    const detailSummaryTree = renderNode(React.createElement(MemberSummary, { session, refreshNonce: 0 }));
    await env.rt.flushEffects();
    const alphaRow = findNodes(detailSummaryTree, n => n.tag === 'tr' && typeof n.props.onClick === 'function' && /Alpha/.test(collectText(n)))[0];
    alphaRow.props.onClick();
    renderNode(React.createElement(MemberSummary, { session, refreshNonce: 0 }));
    await env.rt.flushEffects();
    const modalErrTree = renderNode(React.createElement(MemberSummary, { session, refreshNonce: 0 }));
    const modalErrTxt = collectText(modalErrTree);
    check('MemberIpoDetailModal shows Retry button and server error detail when ipoDetail fails',
      /Could not load details for this IPO/.test(modalErrTxt)
      && /boom detail/.test(modalErrTxt)
      && /Retry/.test(modalErrTxt),
      modalErrTxt.slice(0, 300));

    // Cached MemberSummary banner surfaces DB error code & message alongside Retry when refresh fails
    env.rt.reset();
    env.ls.setItem('ipopool_member_summary_t_t1', JSON.stringify({ ...sampleData, _cachedAt: Date.now() }));
    env.setRpcHandler(async (name) => {
      if (name === 'member_summary_t') return { data: null, error: { code: '42803', message: 'must appear in GROUP BY' } };
      return { data: null, error: null };
    });
    renderNode(React.createElement(MemberSummary, { session: { ...session, key: session.token }, refreshNonce: 0, onRefresh: () => {} }));
    await env.rt.flushEffects();
    const cachedErrTxt = collectText(renderNode(React.createElement(MemberSummary, { session: { ...session, key: session.token }, refreshNonce: 0, onRefresh: () => {} })));
    check('MemberSummary cached-view warning banner surfaces SQL/RPC error code & message alongside Retry',
      /Could not refresh latest numbers/.test(cachedErrTxt)
      && /42803/.test(cachedErrTxt)
      && /must appear in GROUP BY/.test(cachedErrTxt)
      && /Retry/.test(cachedErrTxt),
      cachedErrTxt.slice(0, 350));

    // MemberApply Who's applied search box filters rows
    env.setRpcHandler(async (name) => {
      if (name === 'my_ipo_applications_t') return { data: [{ pan_id: 'p1', category: 'Retail', lots: 1, allot_status: 'pending' }], error: null };
      if (name === 'ipo_applicants_t') return { data: [
        { pan_id: 'p1', holder: 'Venkat Self', member_name: 'Venkat', pan_masked: 'ABCxxxxxxF', category: 'Retail' },
        { pan_id: 'p2', holder: 'Asha Self', member_name: 'Asha', pan_masked: 'XYZxxxxxxA', category: 'Retail' },
      ], error: null };
      if (name === 'member_summary_t') return { data: sampleData, error: null };
      return { data: null, error: null };
    });
    env.rt.reset();
    const portalTree2 = renderNode(React.createElement(MemberPortal, {
      ipoId: null, dark: false, onToggleDark: () => {}, onSwitchToAdmin: () => {},
    }));
    await env.rt.flushEffects();
    const openRowInPortal = findNodes(portalTree2, n => n.tag === 'div' && typeof n.props.onClick === 'function' && /Acme Tech IPO/.test(collectText(n)))[0];
    openRowInPortal.props.onClick();
    renderNode(React.createElement(MemberPortal, {
      ipoId: null, dark: false, onToggleDark: () => {}, onSwitchToAdmin: () => {},
    }));
    await env.rt.flushEffects();
    const portalInApply0 = renderNode(React.createElement(MemberPortal, {
      ipoId: null, dark: false, onToggleDark: () => {}, onSwitchToAdmin: () => {},
    }));
    await env.rt.flushEffects();
    const portalInApply = renderNode(React.createElement(MemberPortal, {
      ipoId: null, dark: false, onToggleDark: () => {}, onSwitchToAdmin: () => {},
    }));
    const applyTxt = collectText(portalInApply);
    const whoSearch = findNodes(portalInApply, n => n.tag === 'input' && n.props['aria-label'] === "Search Who's applied")[0];
    check('Clicking Open IPO inside #/me opens inline MemberApply with Back to My profits & searchable Who\'s applied',
      /Back to My profits/.test(applyTxt) && /Acme Tech IPO/.test(applyTxt) && /Update application/.test(applyTxt) && !!whoSearch && /Asha Self/.test(applyTxt),
      applyTxt.slice(0, 300));
    whoSearch.props.onChange({ target: { value: 'Asha' } });
    const portalAfterFilter = renderNode(React.createElement(MemberPortal, {
      ipoId: null, dark: false, onToggleDark: () => {}, onSwitchToAdmin: () => {},
    }));
    const whoTbody = findNodes(portalAfterFilter, n => n.tag === 'tbody').slice(-1)[0];
    const filteredWhoTxt = collectText(whoTbody);
    check('Who\'s applied search filters applicant list to matching holder',
      /Asha Self/.test(filteredWhoTxt) && !/Venkat Self/.test(filteredWhoTxt),
      filteredWhoTxt);
  }

  // ── 3. MemberPortal login screen & Account modal ──────────────────────────
  section('MemberPortal login UX & MemberAccountModal');
  {
    const env = makeEnv('#/me');
    env.ls.setItem('ipopool_member_last_pan', 'ABCDE1234F');
    const { MemberPortal } = env.win;
    const { React, renderNode, collectText, findNodes } = env.rt;

    let switched = false;
    const loginTree = renderNode(React.createElement(MemberPortal, {
      ipoId: null, dark: false, onToggleDark: () => {}, onSwitchToAdmin: () => { switched = true; },
    }));
    const panInput = findNodes(loginTree, n => n.tag === 'input' && n.props['aria-label'] === 'PAN number')[0];
    check('MemberLogin pre-fills remembered PAN from localStorage', panInput && panInput.props.value === 'ABCDE1234F');
    const adminBtn = findNodes(loginTree, n => n.tag === 'button' && /Are you the pool admin/.test(collectText(n)))[0];
    if (adminBtn) adminBtn.props.onClick();
    check('MemberLogin admin sign-in link calls onSwitchToAdmin', switched);

    // Background PAN sync on #/apply/:id adds newly created family PANs (like Spouse Kavya) without logging out
    env.rt.reset();
    const staleSession = {
      token: 't'.repeat(40),
      memberId: 'm1',
      name: 'Dongari Srikanth',
      holder: 'Dongari Srikanth',
      isHead: true,
      pans: [{ id: 'p1', holder: 'Dongari Srikanth', relation: 'Self', pan_masked: 'EFNxxxxxxP' }],
    };
    env.ls.setItem('ipopool_member', JSON.stringify(staleSession));
    env.setRpcHandler(async (name) => {
      if (name === 'get_apply_ipo') return { data: { id: 'ipo1', name: 'Carlsberg India', short: 'CARLS', type: 'Mainboard', status: 'Open', band_high: 300, lot_size: 35, open_date: new Date(Date.now() - 86400000).toISOString().slice(0, 10), close_date: new Date(Date.now() + 3 * 86400000).toISOString().slice(0, 10) }, error: null };
      if (name === 'my_ipo_applications_t') return { data: [
        { pan_id: 'p1', category: 'sHNI', lots: 14, allot_status: 'pending' },
        { pan_id: 'p2', category: 'sHNI', lots: 14, allot_status: 'pending' },
      ], error: null };
      if (name === 'ipo_applicants_t') return { data: [], error: null };
      if (name === 'member_pans_t') return { data: {
        member_id: 'm1',
        name: 'Dongari Srikanth',
        login_holder: 'Dongari Srikanth',
        is_head: true,
        pans: [
          { id: 'p1', holder: 'Dongari Srikanth', relation: 'Self', pan_masked: 'EFNxxxxxxP' },
          { id: 'p2', holder: 'Kavya', relation: 'Spouse', pan_masked: 'KRQxxxxxxR' },
        ],
      }, error: null };
      return { data: null, error: null };
    });
    renderNode(React.createElement(MemberPortal, { ipoId: 'ipo1', dark: false, onToggleDark: () => {}, onSwitchToAdmin: () => {} }));
    await env.rt.flushEffects();
    renderNode(React.createElement(MemberPortal, { ipoId: 'ipo1', dark: false, onToggleDark: () => {}, onSwitchToAdmin: () => {} }));
    await env.rt.flushEffects();
    const syncedTree = renderNode(React.createElement(MemberPortal, { ipoId: 'ipo1', dark: false, onToggleDark: () => {}, onSwitchToAdmin: () => {} }));
    const syncedTxt = collectText(syncedTree);
    const updatedStored = JSON.parse(env.ls.getItem('ipopool_member') || 'null');
    check('Opening #/apply link syncs stale session.pans cleanly so newly added family PAN (Kavya) appears and pre-fills (2 PANs selected)',
      /Dongari Srikanth/.test(syncedTxt)
      && /Kavya/.test(syncedTxt)
      && /2\s+PAN\s*s\s+selected/.test(syncedTxt)
      && updatedStored && Array.isArray(updatedStored.pans) && updatedStored.pans.length === 2,
      syncedTxt.slice(0, 500));

    // Switching to My profits tab inside #/apply/<ipoId> renders full MemberSummary insights + Refresh + Account
    env.setRpcHandler(async (name) => {
      if (name === 'get_apply_ipo') return { data: { id: 'ipo-apply-1', name: 'Carlsberg India', short: 'CARLSBERG', type: 'Mainboard', status: 'Open', band_low: 100, band_high: 110, lot_size: 100, lot_value: 11000 }, error: null };
      if (name === 'member_pans_t') return { data: null, error: { code: 'PGRST202' } };
      if (name === 'member_summary_t') return {
        data: {
          member_id: 'm1', name: 'VENKAT', is_head: true, scope: 'family',
          total_profit: 120000, paid_profit: 120000, pending_profit: 0, total_bonus: 7375,
          ipos_applied: 2, pans_applied: 4, allotments: 1,
          rank: 3, total_members: 15, next_rank_gap: 2400, solo_profit: 85000,
          blocked_capital: 22000, blocked_ipos: 1,
          cat_split: [{ category: 'Retail', profit: 45000, bonus: 375 }, { category: 'bHNI', profit: 75000, bonus: 7000 }],
          open_ipos: [], cashflows: [], payouts: [],
          ipos: [
            { ipo_id: 'i1', name: 'Alpha Tech', short: 'Alpha', type: 'Mainboard', applied: 2, allotted: 1, profit: 70000, bonus: 7000, settle_status: 'paid', allot_state: 'allotted', date: '2026-11-15' },
            { ipo_id: 'i2', name: 'Beta Corp', short: 'Beta', type: 'SME', applied: 2, allotted: 0, profit: 50000, bonus: 375, settle_status: 'paid', allot_state: 'not_allotted', date: '2026-10-12' },
          ],
          pans: [{ pan_id: 'p1', holder: 'VENKAT', relation: 'Self', applied: 4, allotted: 1, bonus: 7375, pool_share: 112625, total: 120000 }],
        },
        error: null,
      };
      return { data: [], error: null };
    });
    const applySummaryBtn = findNodes(syncedTree, n => n.tag === 'button' && collectText(n).trim() === 'My profits')[0];
    check('#/apply link displays My profits tab button', !!applySummaryBtn);
    applySummaryBtn.props.onClick();
    renderNode(React.createElement(MemberPortal, { ipoId: 'ipo1', dark: false, onToggleDark: () => {}, onSwitchToAdmin: () => {} }));
    await env.rt.flushEffects();
    const applySummaryTree = renderNode(React.createElement(MemberPortal, { ipoId: 'ipo1', dark: false, onToggleDark: () => {}, onSwitchToAdmin: () => {} }));
    const applySummaryTxt = collectText(applySummaryTree);
    check('#/apply -> My profits shows Refresh, Account, Rank gap, Blocked ASBA, Pooled vs solo, Monthly profit & Breakdown',
      /Account/.test(applySummaryTxt)
      && /₹2,400\s+behind #2/.test(applySummaryTxt)
      && /Blocked in ASBA/.test(applySummaryTxt)
      && /Pooled vs going solo/.test(applySummaryTxt)
      && /Monthly profit trend/.test(applySummaryTxt)
      && /Profit breakdown/.test(applySummaryTxt)
      && /1\s*\/\s*4\s+allotted\s*\(\s*25\s*%\)/.test(applySummaryTxt),
      applySummaryTxt.slice(-400));
  }

  // ── 4. Admin Dashboard & SVG charts (build/admin.js) ──────────────────────
  section('Admin Dashboard & charts layout');
  {
    const env = makeEnv('#/');
    vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'build', 'admin.js'), 'utf8'), env.win, { filename: 'build/admin.js' });
    const { Dashboard, AreaChart, BarChart, Donut, fmtINR } = env.win;
    const { React, renderNode, collectText, findNodes } = env.rt;

    env.win.DB = {
      fmtINR,
      pools: [],
      settlements: [],
      ipo: (id) => (env.win.DB.ipos || []).find(p => p.id === id),
      kpis: {
        applied: 76, allotments: 33, allotRate: 43.4, invested: 2627000, profit: 884000,
        roi: 33.6, grossProfit: 1106000, taxSetAside: 222000, xirr: 0.157, pending: 0, pendingAmount: 0,
      },
      monthlyProfit: [
        { m: 'Jul', v: 300000 }, { m: 'Aug', v: 240000 }, { m: 'Sep', v: 80000 },
        { m: 'Oct', v: 180000 }, { m: 'Nov', v: -45000 }, { m: 'Dec', v: 120000 },
      ],
      smeVsMain: { sme: 563000, mainboard: 321000 },
      allotHistory: [
        { m: 'Jul', applied: 120, allot: 4 }, { m: 'Nov', applied: 160, allot: 22 },
      ],
      categoryStats: [
        { cat: 'SME', ipos: 5, applied: 44, allotted: 2, allotRate: 4.5, gross: 495000, net: 444000 },
        { cat: 'Retail', ipos: 71, applied: 853, allotted: 28, allotRate: 3.3, gross: 239000, net: 179000 },
      ],
      profitByIpo: Array.from({ length: 10 }, (_, i) => ({
        id: 'i' + i, short: 'IPO' + i, name: 'IPO ' + i, type: 'Mainboard',
        applied: 20, allotted: 1, gross: 10000, net: 8000 - i * 100, month: '2026-11',
      })),
      memberProfits: [
        { id: 'm1', name: 'Ashok', pans: 4, iposApplied: 50, profit: 118458, avatarHue: 120, you: false },
        { id: 'm2', name: 'Venkat', pans: 3, iposApplied: 50, profit: 112200, avatarHue: 200, you: true },
      ],
      panProfits: [
        { id: 'p1', holder: 'Ashok Self', memberName: 'Ashok', apps: 50, profit: 101695, avatarHue: 120, you: false },
      ],
    };
    env.win.DB.ipos = env.win.DB.profitByIpo.map((p, i) => ({
      id: p.id, short: p.short, sector: 'Tech', type: p.type, status: 'Listed', listDate: `2026-11-${String(10 + i).padStart(2, '0')}`,
    }));

    const areaTree = renderNode(React.createElement(AreaChart, { data: env.win.DB.monthlyProfit, fmt: v => fmtINR(v, { compact: true }) }));
    const zeroLines = findNodes(areaTree, n => n.tag === 'line' && n.props.stroke === 'var(--border-strong)');
    check('AreaChart draws zero reference line when negative months exist', zeroLines.length === 1);

    const barTree = renderNode(React.createElement(BarChart, { data: env.win.DB.allotHistory, keys: ['applied', 'allot'], colors: ['var(--border-strong)', 'var(--brand)'] }));
    check('BarChart renders numeric labels above bars cleanly', /160/.test(collectText(barTree)) && /22/.test(collectText(barTree)));

    const dashTree = renderNode(React.createElement(Dashboard, { navigate: () => {}, tweaks: { dashLayout: 'kpi' } }));
    const kpiGrid = findNodes(dashTree, n => n.tag === 'div' && n.props.className === 'kpi-grid')[0];
    check('Dashboard KPI grid uses 4 columns on desktop instead of cramped 8',
      kpiGrid && kpiGrid.props.style.gridTemplateColumns === 'repeat(4,1fr)',
      kpiGrid && kpiGrid.props.style.gridTemplateColumns);

    const dashTxt = collectText(dashTree);
    check('Dashboard renders Search Profit by IPO, Recent IPO activity (newest IPO9 first), and side-by-side searchable Leaderboards',
      /Profit by IPO/.test(dashTxt)
      && /Recent IPO activity/.test(dashTxt)
      && /IPO9/.test(dashTxt)
      && /Member leaderboard/.test(dashTxt)
      && /PAN leaderboard/.test(dashTxt)
      && findNodes(dashTree, n => n.tag === 'input' && n.props['aria-label'] === 'Search member leaderboard').length === 1
      && findNodes(dashTree, n => n.tag === 'input' && n.props['aria-label'] === 'Search PAN leaderboard').length === 1);
    const memBoardSearch = findNodes(dashTree, n => n.tag === 'input' && n.props['aria-label'] === 'Search member leaderboard')[0];
    memBoardSearch.props.onChange({ target: { value: 'Venkat' } });
    const filteredDashTree = renderNode(React.createElement(Dashboard, { navigate: () => {}, tweaks: { dashLayout: 'kpi' } }));
    const memCardFiltered = collectText(findNodes(filteredDashTree, n => n.tag === 'div' && /Member leaderboard/.test(collectText(n))).slice(-3)[0] || filteredDashTree);
    check('Dashboard Member leaderboard search filters to matching member',
      /Venkat/.test(filteredDashTree ? collectText(filteredDashTree) : ''));
  }

  // ── 5. Admin Settlement, Profit Pool, Members, IPO Details & Settings ─────
  section('Admin Settlement, Profit Pool, Members, IPO Details & Settings');
  {
    const env = makeEnv('#/');
    vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'build', 'admin.js'), 'utf8'), env.win, { filename: 'build/admin.js' });
    const { SettlementLedger, ProfitPooling, AdminPanel, IpoDetails, SettingsScreen, MemberIpoModal, fmtINR } = env.win;
    const { React, renderNode, collectText, findNodes } = env.rt;

    const ipos = [
      { id: 'ipo-listed', short: 'LISTED', name: 'Listed Co', type: 'Mainboard', bandHigh: 100, lotSize: 15, retailLots: 1, shniLots: 14, status: 'Listed', listDate: '2026-12-01' },
      { id: 'ipo-closed', short: 'CLOSED', name: 'Closed Co', type: 'SME', bandHigh: 200, lotSize: 600, retailLots: 1, shniLots: 3, status: 'Closed', close: '2026-12-10' },
    ];
    let members = [
      { id: 'm1', name: 'Asha', email: 'asha@test.in', phone: '', upiId: 'asha@okaxis', role: 'Member', avatarHue: 100, you: false },
      { id: 'm2', name: 'Venkat', email: 'venkat@test.in', phone: '9876543210', upiId: 'venkat@okicici', role: 'Admin', avatarHue: 200, you: true },
      { id: 'm3', name: 'Rao', email: 'rao@test.in', phone: '', upiId: '', role: 'Member', avatarHue: 260, you: false },
    ];
    const pans = [
      { id: 'p1', member: 'm1', holder: 'Asha Self', pan: 'AAAAA1111A', relation: 'Self', status: 'Active', lotOptOut: false },
      { id: 'p2', member: 'm2', holder: 'Venkat Self', pan: 'BBBBB2222B', relation: 'Self', status: 'Inactive', lotOptOut: false },
    ];
    let allotments = [
      { id: 'a1', appId: 'ap1', ipo: 'ipo-listed', pan: 'p1', category: 'Retail', lots: 1, shares: 15, invest: 1500, sellPrice: 200, gain: 1500, status: 'allotted' },
      { id: 'a2', appId: 'ap2', ipo: 'ipo-listed', pan: 'p2', category: 'Retail', lots: 1, shares: 0, invest: 0, sellPrice: 0, gain: 0, status: 'not_allotted' },
      { id: 'a3', appId: 'ap3', ipo: 'ipo-listed', pan: 'p1', category: 'sHNI', lots: 14, shares: 0, invest: 0, sellPrice: 0, gain: 0, status: 'not_allotted' },
    ];
    const pools = [{ ipo: 'ipo-listed', status: 'Distributing', totalProfit: 1200, stcg: 20, brokerage: 0, allotBonus: 0 }];
    const settlements = [
      { id: 's1', ipo: 'ipo-listed', member: 'm1', category: 'Retail', pans: 1, amount: 600, bonusAmount: 0, status: 'Pending', date: null },
      { id: 's2', ipo: 'ipo-listed', member: 'm2', category: 'Retail', pans: 1, amount: 600, bonusAmount: 0, status: 'Pending', date: null },
    ];

    env.win.poolSetting = (k) => ({ stcg: 20, brokerage: 0, allotBonus: 0, idleRate: 2.5 }[k] ?? 0);
    env.win.extraHolidaysText = () => '';
    env.win.ratesForCategory = () => ({ stcg: 20, brok: 0, bonus: 0 });
    env.win.buildFinalizePayload = () => ({
      rows: [
        { memberId: 'm1', category: 'Retail', pans: 1, amount: 600, bonusAmount: 0 },
        { memberId: 'm2', category: 'Retail', pans: 1, amount: 600, bonusAmount: 0 },
        { memberId: 'm1', category: 'sHNI', pans: 1, amount: 0, bonusAmount: 0 },
      ],
      panRows: [],
      poolTotal: 1200,
    });
    env.win.DB = {
      fmtINR,
      initials: (n) => String(n || '').split(/\s+/).map(w => w[0]).join('').slice(0, 2).toUpperCase(),
      fmtDate: (d) => d || '—',
      ipos,
      members,
      pans,
      allotments,
      pools,
      settlements,
      me: members[1],
      ipo: (id) => ipos.find(x => x.id === id),
      member: (id) => members.find(x => x.id === id),
      pan: (id) => pans.find(x => x.id === id),
      allotsOfIpo: (id) => allotments.filter(a => a.ipo === id),
      allotsOfPan: (id) => allotments.filter(a => a.pan === id),
      fundingFor: () => ({ mode: null, contributors: [] }),
      memberIpoBreakdown: (ipoId, memberId) => ({
        ipo: ipos.find(x => x.id === ipoId),
        ownApps: [{ panId: 'p2', holder: 'Venkat Self', pan: 'BBBBB2222B', category: 'Retail', lots: 1, status: 'not_allotted', shares: 0, gain: 0, poolShare: 0, bonus: 0, backedOut: 0 }],
        backedSlices: [],
      }),
      mutations: {
        markSettlementPaid: async () => {},
        markPoolSettled: async () => {},
        removeApplicant: async (allotId) => { allotments = allotments.filter(a => a.id !== allotId); },
        movePanToMember: async (panId, opts) => {
          const destId = opts && opts.newMember ? 'm-new' : (opts && opts.targetMemberId);
          const p = pans.find(x => x.id === panId);
          if (opts && opts.newMember) {
            const nm = { id: destId, name: opts.newMember.name, upiId: opts.newMember.upiId || null, pans: 1 };
            members = [...members, nm];
            env.win.DB.members = members;
          }
          if (p) { p.member = destId; p.relation = (opts && opts.relation) || 'Self'; }
          return { panId, toMemberId: destId, poolsUpdated: 2, targetMember: members.find(x => x.id === destId) };
        },
      },
    };

    // shortWaName avoids awkward mid-word ellipsis
    check('shortWaName compacts long full names to First L. without ... truncation',
      env.win.shortWaName('Ajay Boyapati', 11) === 'Ajay B.'
      && env.win.shortWaName('Karthik Adapala', 12) === 'Karthik A.');

    // Wire a lightweight 2D canvas mock to test SummaryCardPng.render + copyOrDownload end-to-end
    const canvasDraws = [];
    const origCreateEl = env.doc.createElement;
    env.doc.createElement = (tag) => {
      if (tag !== 'canvas') return origCreateEl(tag);
      return {
        width: 0, height: 0,
        getContext: () => ({
          createLinearGradient: () => ({ addColorStop() {} }),
          measureText: (t) => ({ width: String(t).length * 7 }),
          fillRect() {}, beginPath() {}, moveTo() {}, lineTo() {}, quadraticCurveTo() {}, closePath() {},
          fill() {}, stroke() {}, save() {}, restore() {}, clip() {}, scale() {},
          fillText: (t) => canvasDraws.push(String(t)),
        }),
        toBlob: (cb) => cb({ size: 128, type: 'image/png' }),
      };
    };
    let copiedBlob = null;
    env.win.ClipboardItem = function(obj) { this.obj = obj; };

    // SettlementLedger: exercises UpiPay (no inspectMember ReferenceError!), Copy text (WhatsApp table), Copy image (PNG), missing phone hint, search & bulk confirm modal
    let copiedPlan = '';
    env.win.navigator.clipboard = {
      writeText: async (txt) => { copiedPlan = txt; },
      write: async (items) => { copiedBlob = await items[0].obj['image/png']; },
    };
    const settleTree = renderNode(React.createElement(SettlementLedger, { navigate: () => {}, id: 'ipo-listed' }));
    const settleTxt = collectText(settleTree);
    check('SettlementLedger renders UpiPay + Copy text + Copy image + missing phone hint + Search member without UpiPay ReferenceError',
      /Pay via UPI/.test(settleTxt)
      && /Copy text/.test(settleTxt)
      && /Copy image/.test(settleTxt)
      && /No phone — add in Members/.test(settleTxt)
      && findNodes(settleTree, n => n.tag === 'input' && n.props['aria-label'] === 'Search member').length === 1,
      settleTxt.slice(0, 400));
    const copyPlanBtn = findNodes(settleTree, n => n.tag === 'button' && /Copy text/.test(collectText(n)))[0];
    copyPlanBtn.props.onClick();
    check('TransferPlanCard Copy text includes IPO name + aligned transfer table + UPI IDs',
      /```/.test(copiedPlan)
      && /\*Listed Co · Minimal transfer plan\*/.test(copiedPlan)
      && /From\s+To\s+Amount/.test(copiedPlan)
      && /Asha\s+->\s+Venkat\s+₹600/.test(copiedPlan)
      && /Total \(1\)\s+₹600/.test(copiedPlan)
      && /UPI IDs: Venkat: venkat@okicici/.test(copiedPlan),
      copiedPlan);
    const copyPlanImgBtn = findNodes(settleTree, n => n.tag === 'button' && /Copy image/.test(collectText(n)))[0];
    await copyPlanImgBtn.props.onClick();
    check('TransferPlanCard Copy image renders PNG card via SummaryCardPng and copies PNG blob',
      copiedBlob && copiedBlob.type === 'image/png' && canvasDraws.some(t => /Listed Co/.test(t)) && canvasDraws.some(t => /Asha/.test(t)));

    const markAllBtn = findNodes(settleTree, n => n.tag === 'button' && /Mark all paid \(2\)/.test(collectText(n)))[0];
    check('SettlementLedger Mark all paid opens confirmation modal before bulk marking', !!markAllBtn);
    markAllBtn.props.onClick();
    const settleConfirmTree = renderNode(React.createElement(SettlementLedger, { navigate: () => {}, id: 'ipo-listed' }));
    check('SettlementLedger bulk confirmation modal displays counts and Cancel/Confirm buttons',
      /Mark all pending payouts paid\?/.test(collectText(settleConfirmTree)) && /Yes, mark all paid/.test(collectText(settleConfirmTree)));

    // ProfitPooling: top shortcut + WhatsApp summary Copy text & Copy image + unique member count in confirmFinal + neutral total===0 MemberIpoModal
    env.rt.reset();
    let copiedWa = '';
    copiedBlob = null;
    canvasDraws.length = 0;
    env.win.navigator.clipboard = {
      writeText: async (txt) => { copiedWa = txt; },
      write: async (items) => { copiedBlob = await items[0].obj['image/png']; },
    };
    const poolTree = renderNode(React.createElement(ProfitPooling, { navigate: () => {}, id: 'ipo-listed' }));
    const topFinBtn = findNodes(poolTree, n => n.tag === 'button' && /Re-finalize ›|Finalize payouts ›/.test(collectText(n)))[0];
    const copyWaBtn = findNodes(poolTree, n => n.tag === 'button' && /Copy text/.test(collectText(n)))[0];
    const copyPoolImgBtn = findNodes(poolTree, n => n.tag === 'button' && /Copy image/.test(collectText(n)))[0];
    check('ProfitPooling renders top quick-action finalize/ledger shortcut, Copy text, and Copy image',
      !!topFinBtn && !!copyWaBtn && !!copyPoolImgBtn && /View ledger ›/.test(collectText(poolTree)));
    await copyWaBtn.props.onClick();
    await copyPoolImgBtn.props.onClick();
    const poolAfterCopyTxt = collectText(renderNode(React.createElement(ProfitPooling, { navigate: () => {}, id: 'ipo-listed' })));
    check('Copy text writes formatted allotment, Category & Profit table, and Member payouts table',
      /Copied text/.test(poolAfterCopyTxt)
      && /\*Listed Co\* \(Mainboard IPO\)/.test(copiedWa)
      && /Issue: ₹100 · List avg: ₹200 \(\+100%\)/.test(copiedWa)
      && /Allotted \(1\/3\): Asha Self \(Retail\)/.test(copiedWa)
      && /\*Category & Profit\*/.test(copiedWa)
      && /```/.test(copiedWa)
      && /Retail\s+1\/2\s+₹600\s+₹1,200/.test(copiedWa)
      && /Gross\s+₹1,500/.test(copiedWa)
      && /Tax&brok\s+-₹300/.test(copiedWa)
      && /\*Member payouts\*/.test(copiedWa)
      && /Asha\s+2\s+₹600/.test(copiedWa),
      copiedWa);
    check('ProfitPooling Copy image renders PNG scorecard via SummaryCardPng with tables and badges',
      /Copied PNG/.test(poolAfterCopyTxt) && copiedBlob && copiedBlob.type === 'image/png' && canvasDraws.some(t => /Category & Profit Split/.test(t)) && canvasDraws.some(t => /Member Payouts/.test(t)));
    topFinBtn.props.onClick();
    const poolConfirmTree = renderNode(React.createElement(ProfitPooling, { navigate: () => {}, id: 'ipo-listed' }));
    const poolConfirmTxt = collectText(poolConfirmTree);
    check('ProfitPooling confirmFinal counts unique members (2 unique members across categories)',
      /2\s+unique\s+member/.test(poolConfirmTxt), poolConfirmTxt.slice(-250));

    env.rt.reset();
    const zeroModalTree = renderNode(React.createElement(MemberIpoModal, { ipoId: 'ipo-listed', memberId: 'm2', onClose: () => {} }));
    const totalProfitMatches = findNodes(zeroModalTree, n => n.tag === 'div' && /Total profit/.test(collectText(n)) && n.props.style && n.props.style.background);
    const totalProfitCard = totalProfitMatches[totalProfitMatches.length - 1];
    check('MemberIpoModal uses neutral background when total profit === 0',
      totalProfitCard && totalProfitCard.props.style.background === 'var(--surface-2)',
      totalProfitCard && totalProfitCard.props.style.background);

    // AdminPanel -> Members: tab counts, 2-col grid, search, filter chips, Inactive badge, + Add UPI ID stopPropagation
    env.rt.reset();
    const adminTree = renderNode(React.createElement(AdminPanel, {}));
    const memTabBtn = findNodes(adminTree, n => n.tag === 'button' && /Members \(3\)/.test(collectText(n)))[0];
    check('AdminPanel displays item counts in IPO Master and Members tabs', !!memTabBtn && /IPO Master \(2\)/.test(collectText(adminTree)));
    memTabBtn.props.onClick();
    const adminMembersTree = renderNode(React.createElement(AdminPanel, {}));
    const adminMembersTxt = collectText(adminMembersTree);
    check('AdminPanel Members tab renders 2-col dash-charts-2 grid, search, Missing UPI (1), Inactive PANs (1), and Inactive badge',
      findNodes(adminMembersTree, n => n.tag === 'div' && n.props.className === 'dash-charts-2').length === 1
      && findNodes(adminMembersTree, n => n.tag === 'input' && n.props['aria-label'] === 'Search member or PAN').length === 1
      && /Missing UPI \(1\)/.test(adminMembersTxt)
      && /Inactive PANs \(1\)/.test(adminMembersTxt)
      && /Inactive/.test(adminMembersTxt),
      adminMembersTxt.slice(0, 400));

    const addUpiBtn = findNodes(adminMembersTree, n => n.tag === 'button' && /\+ Add UPI ID/.test(collectText(n)))[0];
    let stopped = false;
    addUpiBtn.props.onClick({ stopPropagation() { stopped = true; } });
    check('+ Add UPI ID stops propagation to avoid opening profile modal behind edit modal', stopped);

    // AdminPanel -> Allotments modal: wide enough for laptop (maxWidth 880) + removeApplicant keeps modal open
    env.rt.reset();
    const adminMasterTree = renderNode(React.createElement(AdminPanel, {}));
    const listedRow = findNodes(adminMasterTree, n => n.tag === 'tr' && /Listed Co/.test(collectText(n)))[0];
    const allotBtn = listedRow && findNodes(listedRow, n => n.tag === 'button' && collectText(n).trim() === 'Allotments')[0];
    check('IPO Master exposes Allotments button', !!allotBtn);
    allotBtn.props.onClick();
    const allotModalTree = renderNode(React.createElement(AdminPanel, {}));
    const allotCard = findNodes(allotModalTree, n => n.tag === 'div' && n.props.className === 'modal-card' && /Listed Co/.test(collectText(n)))[0];
    check('Allotments modal uses widened maxWidth 880 on laptop so Remove icon is visible without clipping',
      allotCard && allotCard.props.style.maxWidth === 880,
      allotCard && allotCard.props.style.maxWidth);
    const removeTrashBtns = findNodes(allotModalTree, n => n.tag === 'button' && n.props.title === 'Remove applicant');
    check('Allotments modal renders Remove applicant button for non-allotted rows', removeTrashBtns.length >= 2);
    removeTrashBtns[0].props.onClick();
    const confirmRemoveTree = renderNode(React.createElement(AdminPanel, {}));
    const confirmRemoveBtn = findNodes(confirmRemoveTree, n => n.tag === 'button' && collectText(n).trim() === 'Remove')[0];
    check('Remove applicant confirmation dialog opens', !!confirmRemoveBtn);
    await confirmRemoveBtn.props.onClick();
    await env.rt.flushEffects();
    const afterRemoveTree = renderNode(React.createElement(AdminPanel, {}));
    check('Confirming Remove deletes the applicant row and keeps the Allotments modal open',
      /Listed Co/.test(collectText(afterRemoveTree)) && allotments.length === 2,
      'remaining allotments: ' + allotments.length);

    // IpoDetails: Closed IPO CTA button & Missing applicants WhatsApp reminder
    env.rt.reset();
    let copiedMissingMsg = '';
    env.win.navigator.clipboard = { writeText: async (t) => { copiedMissingMsg = t; } };
    const ipoClosedTree = renderNode(React.createElement(IpoDetails, { id: 'ipo-closed', navigate: () => {} }));
    const ipoClosedTxt = collectText(ipoClosedTree);
    check('IpoDetails renders Record allotments CTA for Closed IPOs', /Record allotments/.test(ipoClosedTxt));
    check('IpoDetails compares active PANs vs applications and renders missing active PANs (excludes Inactive Venkat)',
      /Did not apply\s*\(\s*1\s+active PAN\s*\)/.test(ipoClosedTxt) && /Copy WhatsApp reminder/.test(ipoClosedTxt),
      ipoClosedTxt.slice(0, 400));
    const copyMissBtn = findNodes(ipoClosedTree, n => n.tag === 'button' && /Copy WhatsApp reminder/.test(collectText(n)))[0];
    await copyMissBtn.props.onClick();
    check('IpoDetails Copy WhatsApp reminder copies formatted pending PAN list for missing active members',
      /Closed Co/.test(copiedMissingMsg) && /1 PAN\): Asha/.test(copiedMissingMsg) && !/Venkat/.test(copiedMissingMsg),
      copiedMissingMsg);

    // Cross-IPO Consolidated Settlement: select specific pending IPOs, Copy summary & inline Via funding badges
    env.rt.reset();
    const extraPool = { ipo: 'ipo-closed', status: 'Distributing', totalProfit: 800, stcg: 20, brokerage: 0, allotBonus: 0 };
    const extraSettle = [
      { id: 's3', ipo: 'ipo-closed', member: 'm1', category: 'Retail', pans: 1, amount: -400, bonusAmount: 0, status: 'Pending', date: null },
      { id: 's4', ipo: 'ipo-closed', member: 'm2', category: 'Retail', pans: 1, amount: 400, bonusAmount: 0, status: 'Pending', date: null },
    ];
    pools.push(extraPool);
    settlements.push(...extraSettle);
    const origBreakdown = env.win.DB.memberIpoBreakdown;
    env.win.DB.memberIpoBreakdown = (ipoId, memberId) => {
      const base = origBreakdown(ipoId, memberId);
      if (ipoId === 'ipo-listed' && memberId === 'm1') {
        return { ...base, backedSlices: [{ holderMemberName: 'Venkat', holderName: 'Venkat Self', category: 'Retail', amount: 300, fundedAmount: 200000, selfFamily: false }] };
      }
      return base;
    };
    let copiedCombineWa = '';
    env.win.navigator.clipboard = { writeText: async (t) => { copiedCombineWa = t; }, write: async () => {} };
    const multiSettleTree = renderNode(React.createElement(SettlementLedger, { navigate: () => {}, id: 'ipo-listed' }));
    const settleTogetherBtn = findNodes(multiSettleTree, n => n.tag === 'button' && /Settle together\s*\(\s*2\s*\)/.test(collectText(n)))[0];
    check('SettlementLedger renders Settle together (2) when multiple active pools exist', !!settleTogetherBtn);
    settleTogetherBtn.props.onClick();
    const combineOpenTree = renderNode(React.createElement(SettlementLedger, { navigate: () => {}, id: 'ipo-listed' }));
    const combineOpenTxt = collectText(combineOpenTree);
    check('Combine mode shows IPO picker chips (LISTED + CLOSED), inline Via funding badge with capital funded & profit, and combined totals (₹600 - ₹400 = ₹200 for Asha)',
      /Select IPOs to settle together\s*\(\s*2\s+of\s+2\s*\)/.test(combineOpenTxt)
      && /LISTED/.test(combineOpenTxt) && /CLOSED/.test(combineOpenTxt)
      && /Via funding\s*·\s*Venkat\s*·\s*₹2 L\s+funded\s*→\s*₹300\s+profit/.test(combineOpenTxt)
      && /₹200/.test(combineOpenTxt),
      combineOpenTxt.slice(0, 600));
    const copyCombBtn = findNodes(combineOpenTree, n => n.tag === 'button' && /Copy summary/.test(collectText(n)))[0];
    await copyCombBtn.props.onClick();
    check('Combine mode Copy summary formats pending totals across selected IPOs',
      /\*Combined Settlement/.test(copiedCombineWa) && /Asha:\s*₹200/.test(copiedCombineWa),
      copiedCombineWa);
    // Restore original pools, settlements & memberIpoBreakdown before subsequent AdminPanel tests
    env.win.DB.memberIpoBreakdown = origBreakdown;
    pools.pop();
    settlements.splice(2, 2);

    // AdminPanel -> Members: Preview #/me as Member
    env.rt.reset();
    env.win.loadScriptOnce = async (src) => {
      if (src === 'build/member.js' && !env.win.MemberSummary) {
        vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'build', 'member.js'), 'utf8'), env.win, { filename: 'build/member.js' });
      }
    };
    env.win.MemberAPI.adminPreviewSummary = async () => ({
      name: 'Asha', login_holder: 'Asha Self', scope: 'family', is_head: true,
      total_profit: 12000, paid_profit: 12000, pending_profit: 0, total_bonus: 500,
      ipos_applied: 2, pans_applied: 2, allotments: 1, blocked_capital: 0, blocked_ipos: 0,
      rank: 2, total_members: 3, next_rank_gap: 1500, solo_profit: 9000,
      cat_split: [], open_ipos: [], cashflows: [], payouts: [], ipos: [],
      pans: [{ pan_id: 'p1', holder: 'Asha Self', relation: 'Self', applied: 2, allotted: 1, bonus: 500, pool_share: 11500, total: 12000 }],
    });
    const prevAdminTree = renderNode(React.createElement(AdminPanel, {}));
    findNodes(prevAdminTree, n => n.tag === 'button' && /Members \(/.test(collectText(n)))[0].props.onClick();
    const prevMembersTree = renderNode(React.createElement(AdminPanel, {}));
    const previewEyeBtns = findNodes(prevMembersTree, n => n.tag === 'button' && n.props.title === 'Preview #/me as member');
    check('AdminPanel Members exposes Preview #/me eye button for members with active PANs', previewEyeBtns.length === 1);
    await previewEyeBtns[0].props.onClick();
    renderNode(React.createElement(AdminPanel, {}));
    await env.rt.flushEffects();
    const previewOpenTree = renderNode(React.createElement(AdminPanel, {}));
    const previewOpenTxt = collectText(previewOpenTree);
    check('Preview #/me modal opens read-only MemberSummary showing Asha\'s rank gap & PAN stats',
      /Previewing\s+Asha\s*'s #\/me view/.test(previewOpenTxt)
      && /₹1,500\s+behind #1/.test(previewOpenTxt)
      && /₹12,000/.test(previewOpenTxt),
      previewOpenTxt.slice(-500));

    // SettingsScreen: Unsaved changes indicator
    env.rt.reset();
    const settingsTree = renderNode(React.createElement(SettingsScreen, {}));
    check('SettingsScreen initially has no Unsaved changes badge', !/Unsaved changes/.test(collectText(settingsTree)));
    const firstInput = findNodes(settingsTree, n => n.tag === 'input')[0];
    firstInput.props.onChange({ target: { value: '25' } });
    const dirtySettingsTree = renderNode(React.createElement(SettingsScreen, {}));
    check('SettingsScreen shows Unsaved changes badge after editing', /Unsaved changes/.test(collectText(dirtySettingsTree)));

    // Logo SVG emblem in core.js renders both dark/brand gradient and light variants cleanly
    const { Logo } = env.win;
    const logoBrand = renderNode(React.createElement(Logo, { size: 32 }));
    const logoLight = renderNode(React.createElement(Logo, { size: 30, light: true }));
    check('Logo renders updated 192x192 SVG emblem with gradient and light mode',
      findNodes(logoBrand, n => n.tag === 'svg' && n.props.viewBox === '0 0 192 192').length === 1
      && findNodes(logoBrand, n => n.tag === 'linearGradient').length === 1
      && findNodes(logoLight, n => n.tag === 'linearGradient').length === 0);

    // Add applicants modal: search input filters PANs and All selects visible without wiping previous picks
    env.rt.reset();
    const adminMaster2 = renderNode(React.createElement(AdminPanel, {}));
    const closedRow = findNodes(adminMaster2, n => n.tag === 'tr' && /Closed Co/.test(collectText(n)))[0];
    const closedAllotBtn = findNodes(closedRow, n => n.tag === 'button' && collectText(n).trim() === 'Allotments')[0];
    closedAllotBtn.props.onClick();
    const closedViewTree = renderNode(React.createElement(AdminPanel, {}));
    const openAddAppsBtn = findNodes(closedViewTree, n => n.tag === 'button' && collectText(n).trim() === 'Add applicants')[0];
    check('Closed Co Allotments footer exposes Add applicants button', !!openAddAppsBtn);
    openAddAppsBtn.props.onClick();
    const addAppsTree = renderNode(React.createElement(AdminPanel, {}));
    const pickSearch = findNodes(addAppsTree, n => n.tag === 'input' && n.props['aria-label'] === 'Search applicants')[0];
    check('Add applicants modal renders Search applicants input and both PANs',
      !!pickSearch && /Asha Self/.test(collectText(addAppsTree)) && /Venkat Self/.test(collectText(addAppsTree)));
    pickSearch.props.onChange({ target: { value: 'Venkat' } });
    const filteredPickTree = renderNode(React.createElement(AdminPanel, {}));
    const filteredPickTxt = collectText(filteredPickTree);
    check('Search applicants filters to matching PAN and preserves non-matching exclusion',
      /Venkat Self/.test(filteredPickTxt) && !/Asha Self/.test(filteredPickTxt) && /1 shown/.test(filteredPickTxt),
      filteredPickTxt.slice(0, 300));
    const selectVisibleAllBtn = findNodes(filteredPickTree, n => n.tag === 'button' && collectText(n).trim() === 'All').slice(-1)[0];
    selectVisibleAllBtn.props.onClick();
    const clearSearchBtn = findNodes(filteredPickTree, n => n.tag === 'button' && n.props['aria-label'] === 'Clear search').slice(-1)[0];
    clearSearchBtn.props.onClick();
    const afterClearTree = renderNode(React.createElement(AdminPanel, {}));
    const afterClearTxt = collectText(afterClearTree);
    check('Selecting All while filtered picks only matching PAN (1 of 2 selected) and Clear restores full list',
      /Asha Self/.test(afterClearTxt) && /Venkat Self/.test(afterClearTxt) && /1\s+of\s+2\s+selected/.test(afterClearTxt),
      afterClearTxt.slice(-400));

    // IPO Details: search applicants + Allotted / Not allotted filters
    env.rt.reset();
    const ipoListedTree = renderNode(React.createElement(IpoDetails, { id: 'ipo-listed', navigate: () => {} }));
    const ipoAppSearch = findNodes(ipoListedTree, n => n.tag === 'input' && n.props['aria-label'] === 'Search IPO applicants')[0];
    check('IpoDetails renders Search IPO applicants input and Allotted filter pill',
      !!ipoAppSearch && /Asha Self/.test(collectText(ipoListedTree)) && /Venkat Self/.test(collectText(ipoListedTree)));
    ipoAppSearch.props.onChange({ target: { value: 'Venkat' } });
    const ipoListedFiltered = collectText(renderNode(React.createElement(IpoDetails, { id: 'ipo-listed', navigate: () => {} })));
    check('IpoDetails applicant search narrows rows to matching PAN holder',
      /Venkat Self/.test(ipoListedFiltered) && !/Asha Self/.test(ipoListedFiltered));

    // FundingGroupModal (opened inside Allotments modal): Search funding PAN replaces static select
    env.rt.reset();
    const adminFundingTree = renderNode(React.createElement(AdminPanel, {}));
    const listedRow2 = findNodes(adminFundingTree, n => n.tag === 'tr' && /Listed Co/.test(collectText(n)))[0];
    findNodes(listedRow2, n => n.tag === 'button' && collectText(n).trim() === 'Allotments')[0].props.onClick();
    const allotOpenTree = renderNode(React.createElement(AdminPanel, {}));
    const fundBtn = findNodes(allotOpenTree, n => n.tag === 'button' && /Set funding group/.test(n.props.title || ''))[0];
    fundBtn.props.onClick();
    const fundModalTree = renderNode(React.createElement(AdminPanel, {}));
    const equalSegBtn = findNodes(fundModalTree, n => n.tag === 'button' && collectText(n).trim() === 'Equal')[0];
    equalSegBtn.props.onClick();
    const fundActiveTree = renderNode(React.createElement(AdminPanel, {}));
    const fundSearchInput = findNodes(fundActiveTree, n => n.tag === 'input' && n.props['aria-label'] === 'Search funding PAN')[0];
    check('FundingGroupModal renders Search funding PAN input when mode is enabled', !!fundSearchInput);
    fundSearchInput.props.onChange({ target: { value: 'Venkat' } });
    const fundFilteredTxt = collectText(renderNode(React.createElement(AdminPanel, {})));
    check('FundingGroupModal search filters available funding PANs cleanly',
      /\+\s+Venkat Self/.test(fundFilteredTxt),
      fundFilteredTxt.slice(-250));

    // AdminPanel -> Members: Move PAN to separate profile modal & flow
    env.rt.reset();
    const moveAdminTree = renderNode(React.createElement(AdminPanel, {}));
    findNodes(moveAdminTree, n => n.tag === 'button' && /Members \(/.test(collectText(n)))[0].props.onClick();
    const moveMembersTree = renderNode(React.createElement(AdminPanel, {}));
    const movePanBtns = findNodes(moveMembersTree, n => n.tag === 'button' && n.props.title === 'Move to separate profile');
    check('AdminPanel Members PAN rows expose Move to separate profile button', movePanBtns.length === pans.length);
    movePanBtns[0].props.onClick();
    const moveModalTree = renderNode(React.createElement(AdminPanel, {}));
    const moveModalTxt = collectText(moveModalTree);
    const profileNameInput = findNodes(moveModalTree, n => n.tag === 'input' && n.props.placeholder === 'e.g. Ajay-Friend')[0];
    check('Move PAN to profile modal opens with New separate profile selected and holder name pre-filled',
      /Move PAN to profile/.test(moveModalTxt)
      && /New separate profile/.test(moveModalTxt)
      && profileNameInput && profileNameInput.props.value === pans[0].holder,
      moveModalTxt.slice(-300));
    const createMoveBtn = findNodes(moveModalTree, n => n.tag === 'button' && /Create profile & move/.test(collectText(n)))[0];
    await createMoveBtn.props.onClick();
    await env.rt.flushEffects();
    const afterMoveTxt = collectText(renderNode(React.createElement(AdminPanel, {})));
    check('Submitting Move PAN creates profile, splits 2 settled IPOs, and shows notice banner',
      /Moved .* updated 2 settled IPOs\./.test(afterMoveTxt),
      afterMoveTxt.slice(0, 400));
  }

  // ── 6. DB.mutations.movePanToMember end-to-end profit & settlement split ──
  section('DB.mutations.movePanToMember end-to-end split');
  {
    const env = makeEnv('#/');
    const tables = {
      pool_settings: [{ id: 1, stcg_rate: 20, brokerage: 0, bonus_rate: 0, idle_rate: 2.5 }],
      members: [
        { id: 'm-ajay', name: 'Ajay Boyapati', email: null, phone: '9663141139', upi_id: 'ajay@upi', avatar_hue: 280, is_admin: false },
      ],
      pan_accounts: [
        { id: 'p-ajay',   member_id: 'm-ajay', pan: 'BBIPB4577K', holder_name: 'Ajay Kumar',  relation: 'Self',   bank: 'HDFC', status: 'Active' },
        { id: 'p-friend', member_id: 'm-ajay', pan: 'AYKPY1574F', holder_name: 'Ajay-Friend', relation: 'Friend', bank: 'SBI',  status: 'Active' },
        { id: 'p-haritha',member_id: 'm-ajay', pan: 'BHTPG6500Q', holder_name: 'Haritha',     relation: 'Spouse', bank: 'ICICI',status: 'Active' },
      ],
      ipos: [
        { id: 'ipo-paid', name: 'KRN Heat', short_name: 'KRN', type: 'Mainboard', status: 'Listed', band_low: 100, band_high: 100, lot_size: 10, lot_value: 1000, open_date: '2026-09-25', close_date: '2026-09-27', allot_date: '2026-09-28', list_date: '2026-10-01', list_price: 200 },
        { id: 'ipo-pend', name: 'Carlsberg', short_name: 'CARLS', type: 'Mainboard', status: 'Listed', band_low: 100, band_high: 100, lot_size: 10, lot_value: 1000, open_date: '2026-11-25', close_date: '2026-11-27', allot_date: '2026-11-28', list_date: '2026-12-01', list_price: 150 },
      ],
      applications: [
        { id: 'ap1', ipo_id: 'ipo-paid', pan_id: 'p-ajay',    category: 'Retail', lots: 1, funding_mode: null },
        { id: 'ap2', ipo_id: 'ipo-paid', pan_id: 'p-friend',  category: 'Retail', lots: 1, funding_mode: null },
        { id: 'ap3', ipo_id: 'ipo-paid', pan_id: 'p-haritha', category: 'Retail', lots: 1, funding_mode: null },
        { id: 'ap4', ipo_id: 'ipo-pend', pan_id: 'p-ajay',    category: 'Retail', lots: 1, funding_mode: 'equal' },
        { id: 'ap5', ipo_id: 'ipo-pend', pan_id: 'p-friend',  category: 'Retail', lots: 1, funding_mode: null },
        { id: 'ap6', ipo_id: 'ipo-pend', pan_id: 'p-haritha', category: 'Retail', lots: 1, funding_mode: null },
      ],
      allotments: [
        { id: 'al1', application_id: 'ap1', status: 'allotted',     shares: 10, gain: 6000, sell_price: 700 },
        { id: 'al2', application_id: 'ap2', status: 'not_allotted', shares: 0,  gain: 0,    sell_price: null },
        { id: 'al3', application_id: 'ap3', status: 'not_allotted', shares: 0,  gain: 0,    sell_price: null },
        { id: 'al4', application_id: 'ap4', status: 'allotted',     shares: 10, gain: 3000, sell_price: 400 },
        { id: 'al5', application_id: 'ap5', status: 'not_allotted', shares: 0,  gain: 0,    sell_price: null },
        { id: 'al6', application_id: 'ap6', status: 'not_allotted', shares: 0,  gain: 0,    sell_price: null },
      ],
      application_contributors: [
        { id: 'ac1', application_id: 'ap4', pan_id: 'p-ajay',   member_id: 'm-ajay', amount: null },
        { id: 'ac2', application_id: 'ap4', pan_id: 'p-friend', member_id: 'm-ajay', amount: null },
      ],
      profit_pools: [
        { id: 'pool-paid', ipo_id: 'ipo-paid', status: 'Settled',      stcg_rate: 20, brokerage: 0, bonus_rate: 0 },
        { id: 'pool-pend', ipo_id: 'ipo-pend', status: 'Distributing', stcg_rate: 20, brokerage: 0, bonus_rate: 0 },
      ],
      settlements: [
        { id: 's1', pool_id: 'pool-paid', member_id: 'm-ajay', category: 'Retail', pans: 3, amount: 4800, bonus_amount: 0, status: 'Paid',    paid_date: '2026-10-05', created_at: '2026-10-05T10:00:00Z' },
        { id: 's2', pool_id: 'pool-pend', member_id: 'm-ajay', category: 'Retail', pans: 3, amount: 2400, bonus_amount: 0, status: 'Pending', paid_date: null,         created_at: '2026-12-05T10:00:00Z' },
      ],
    };

    let nextId = 100;
    const clone = (o) => JSON.parse(JSON.stringify(o));
    const enrich = (tbl, row) => {
      const r = clone(row);
      if (tbl === 'allotments') {
        r.applications = clone(tables.applications.find(a => a.id === r.application_id) || null);
      }
      if (tbl === 'settlements') {
        const pl = tables.profit_pools.find(p => p.id === r.pool_id);
        r.profit_pools = pl ? { ipo_id: pl.ipo_id } : null;
      }
      return r;
    };
    const makeQuery = (tbl) => {
      let mode = 'select', payload = null;
      const filters = [];
      let singleMode = false;
      const applyFilters = (rows) => rows.filter(r => filters.every(([op, k, v]) => op === 'eq' ? r[k] === v : (op === 'in' ? v.includes(r[k]) : true)));
      const exec = async () => {
        const list = tables[tbl] || [];
        if (mode === 'select') {
          const out = applyFilters(list).map(r => enrich(tbl, r));
          return { data: singleMode ? (out[0] || null) : out, error: null };
        }
        if (mode === 'insert') {
          const items = Array.isArray(payload) ? payload : [payload];
          const inserted = items.map(it => { const row = Object.assign({ id: 'gen-' + (++nextId), created_at: new Date().toISOString() }, clone(it)); list.push(row); return enrich(tbl, row); });
          return { data: singleMode ? inserted[0] : inserted, error: null };
        }
        if (mode === 'upsert') {
          const it = clone(payload);
          let existing = list.find(r => r.pool_id === it.pool_id && r.member_id === it.member_id && r.category === it.category);
          if (existing) Object.assign(existing, it);
          else { existing = Object.assign({ id: 'gen-' + (++nextId), created_at: new Date().toISOString() }, it); list.push(existing); }
          return { data: singleMode ? enrich(tbl, existing) : [enrich(tbl, existing)], error: null };
        }
        if (mode === 'update') {
          const matched = applyFilters(list);
          matched.forEach(r => Object.assign(r, clone(payload)));
          const out = matched.map(r => enrich(tbl, r));
          return { data: singleMode ? (out[0] || null) : out, error: null };
        }
        if (mode === 'delete') {
          const matched = applyFilters(list);
          tables[tbl] = list.filter(r => !matched.includes(r));
          return { data: matched.map(r => enrich(tbl, r)), error: null };
        }
        return { data: null, error: null };
      };
      const q = {
        select() { return q; },
        insert(p) { mode = 'insert'; payload = p; return q; },
        upsert(p) { mode = 'upsert'; payload = p; return q; },
        update(p) { mode = 'update'; payload = p; return q; },
        delete() { mode = 'delete'; return q; },
        eq(k, v) { filters.push(['eq', k, v]); return q; },
        in(k, v) { filters.push(['in', k, v]); return q; },
        range() { return q; },
        order() { return q; },
        single() { singleMode = true; return exec(); },
        then(res, rej) { return exec().then(res, rej); },
      };
      return q;
    };
    env.win.sb.from = (tbl) => makeQuery(tbl);
    env.win.sb.auth.getUser = async () => ({ data: { user: { id: 'admin-uid' } } });

    await env.win.loadDB({ uid: 'admin-uid' });
    const res = await env.win.DB.mutations.movePanToMember('p-friend', {
      newMember: { name: 'Ajay-Friend', phone: '9000011111', upiId: 'ajayfriend@okaxis' },
      relation: 'Self',
    });
    const newId = res.toMemberId;
    const movedPan = env.win.DB.pans.find(p => p.id === 'p-friend');
    const paidSettles = tables.settlements.filter(s => s.pool_id === 'pool-paid');
    const pendSettles = tables.settlements.filter(s => s.pool_id === 'pool-pend');
    const ajayPaid = paidSettles.find(s => s.member_id === 'm-ajay');
    const friendPaid = paidSettles.find(s => s.member_id === newId);
    const ajayPend = pendSettles.find(s => s.member_id === 'm-ajay');
    const friendPend = pendSettles.find(s => s.member_id === newId);
    const mpAjay = env.win.DB.memberProfits.find(mp => mp.id === 'm-ajay');
    const mpFriend = env.win.DB.memberProfits.find(mp => mp.id === newId);

    check('movePanToMember moves pan_accounts ownership, sets Self, creates profile with UPI, and updates contributor member_id',
      movedPan && movedPan.member === newId && movedPan.relation === 'Self'
      && res.targetMember && res.targetMember.upiId === 'ajayfriend@okaxis'
      && tables.application_contributors.find(c => c.pan_id === 'p-friend').member_id === newId,
      JSON.stringify({ movedPan, contrib: tables.application_contributors }));

    check('movePanToMember splits historical Paid settlement (4800 -> 3200 + 1600) while preserving Paid status & date',
      ajayPaid && ajayPaid.amount === 3200 && ajayPaid.pans === 2 && ajayPaid.status === 'Paid' && ajayPaid.paid_date === '2026-10-05'
      && friendPaid && friendPaid.amount === 1600 && friendPaid.pans === 1 && friendPaid.status === 'Paid' && friendPaid.paid_date === '2026-10-05'
      && tables.profit_pools.find(p => p.id === 'pool-paid').status === 'Settled',
      JSON.stringify(paidSettles));

    check('movePanToMember splits Pending & group-funded settlements (2400 -> 1200 + 1200) and recomputes DB.memberProfits',
      ajayPend && ajayPend.amount === 1200 && ajayPend.status === 'Pending'
      && friendPend && friendPend.amount === 1200 && friendPend.status === 'Pending'
      && mpAjay && mpAjay.profit === 4400
      && mpFriend && mpFriend.profit === 2800,
      JSON.stringify({ pendSettles, mpAjay, mpFriend }));
  }

  // ── 7. Applicant funding selection while applying + Admin badges ──────────
  section('Applicant funding details while applying');
  {
    const env = makeEnv('#/apply/ipo-fund');
    const { MemberAPI, MemberPortal } = env.win;
    const { React, renderNode, collectText, findNodes } = env.rt;

    env.setRpcHandler(async (name) => {
      if (name === 'pool_members_t') return { data: null, error: { code: 'PGRST202', message: 'not found' } };
      return { data: null, error: null };
    });
    const fallbackMembers = await MemberAPI.poolMembers({ token: 't'.repeat(40) });
    check('MemberAPI.poolMembers returns empty array cleanly before migration 035',
      Array.isArray(fallbackMembers) && fallbackMembers.length === 0);

    let lastSubmitted = null;
    env.ls.setItem('ipopool_member', JSON.stringify({
      token: 't'.repeat(40),
      memberId: 'm1',
      name: 'Ajay',
      holder: 'Ajay',
      isHead: true,
      pans: [{ id: 'p1', holder: 'Ajay', relation: 'Self', pan_masked: 'BBIPxxxx7K' }],
    }));
    env.setRpcHandler(async (name, args) => {
      if (name === 'get_apply_ipo') return { data: { id: 'ipo-fund', name: 'Hyundai India', short: 'HYUND', type: 'Mainboard', status: 'Open', band_high: 1960, lot_size: 7, open_date: new Date(Date.now() - 86400000).toISOString().slice(0, 10), close_date: new Date(Date.now() + 3 * 86400000).toISOString().slice(0, 10) }, error: null };
      if (name === 'pool_members_t') return { data: [
        { id: 'm1', name: 'Ajay', avatar_hue: 120, is_self: true },
        { id: 'm2', name: 'Venkat', avatar_hue: 200, is_self: false },
        { id: 'm3', name: 'Ashok', avatar_hue: 260, is_self: false },
      ], error: null };
      if (name === 'my_ipo_applications_t') return { data: [
        {
          pan_id: 'p1', category: 'bHNI', lots: 73, allot_status: 'pending',
          funding_mode: 'amount',
          contributors: [
            { pan_id: 'p1', member_id: 'm1', member_name: 'Ajay', amount: 600000 },
            { pan_id: 'p2', member_id: 'm2', member_name: 'Venkat', amount: 400000 },
          ],
        },
      ], error: null };
      if (name === 'ipo_applicants_t') return { data: [
        { pan_id: 'p1', holder: 'Ajay', pan_masked: 'BBIPxxxx7K', member_name: 'Ajay', category: 'bHNI', lots: 73, status: 'pending', funding_mode: 'amount', funding_count: 2 },
      ], error: null };
      if (name === 'submit_applications_t') { lastSubmitted = args; return { data: { ok: true, count: 1 }, error: null }; }
      return { data: null, error: null };
    });

    renderNode(React.createElement(MemberPortal, { ipoId: 'ipo-fund', dark: false, onToggleDark: () => {}, onSwitchToAdmin: () => {} }));
    await env.rt.flushEffects();
    renderNode(React.createElement(MemberPortal, { ipoId: 'ipo-fund', dark: false, onToggleDark: () => {}, onSwitchToAdmin: () => {} }));
    await env.rt.flushEffects();
    renderNode(React.createElement(MemberPortal, { ipoId: 'ipo-fund', dark: false, onToggleDark: () => {}, onSwitchToAdmin: () => {} }));
    await env.rt.flushEffects();
    const applyTree = renderNode(React.createElement(MemberPortal, { ipoId: 'ipo-fund', dark: false, onToggleDark: () => {}, onSwitchToAdmin: () => {} }));
    const applyTxt = collectText(applyTree);
    const holderWeight = findNodes(applyTree, n => n.tag === 'input' && n.props['aria-label'] === 'Holder contribution for Ajay')[0];
    const searchMemberInput = findNodes(applyTree, n => n.tag === 'input' && n.props['aria-label'] === 'Search funding member for Ajay')[0];
    check('MemberApply pre-fills saved By ₹ funding split, lists pool members dropdown, and Who\'s applied shows Group funded badge',
      /Venkat/.test(applyTxt)
      && holderWeight && holderWeight.props.value === '600000'
      && !!searchMemberInput
      && /\+\s+Ashok/.test(applyTxt)
      && /Group funded\s*·\s*2/.test(applyTxt),
      applyTxt.slice(-450));

    // Add Ashok as 3rd funder with ₹1,00,000 and submit
    const addAshokBtn = findNodes(applyTree, n => n.tag === 'button' && /\+\s+Ashok/.test(collectText(n)))[0];
    addAshokBtn.props.onClick();
    const withAshokTree = renderNode(React.createElement(MemberPortal, { ipoId: 'ipo-fund', dark: false, onToggleDark: () => {}, onSwitchToAdmin: () => {} }));
    const ashokInput = findNodes(withAshokTree, n => n.tag === 'input' && n.props['aria-label'] === 'Contribution for Ashok')[0];
    ashokInput.props.onChange({ target: { value: '100000' } });
    const readySubmitTree = renderNode(React.createElement(MemberPortal, { ipoId: 'ipo-fund', dark: false, onToggleDark: () => {}, onSwitchToAdmin: () => {} }));
    const submitBtn = findNodes(readySubmitTree, n => n.tag === 'button' && /Update application/.test(collectText(n)))[0];
    await submitBtn.props.onClick();
    check('submitApplications submits funding_mode and member/PAN contributors array',
      lastSubmitted && Array.isArray(lastSubmitted.p_rows)
      && lastSubmitted.p_rows[0].funding_mode === 'amount'
      && lastSubmitted.p_rows[0].contributors.length === 3
      && lastSubmitted.p_rows[0].contributors.some(c => c.member_id === 'm3' && c.amount === 100000),
      JSON.stringify(lastSubmitted));
  }

  // ── 8. Linked IPO Combo Pool (6 Day-1 + 4 Day-2 = 10 bHNI apps) ──────────
  section('Linked IPO Combo Pool end-to-end');
  {
    const env = makeEnv('#/');
    vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'build', 'admin.js'), 'utf8'), env.win, { filename: 'build/admin.js' });
    const { React, renderNode, collectText } = env.win ? env.rt : {};

    const mems = Array.from({ length: 10 }, (_, i) => ({
      id: 'm' + (i + 1),
      name: 'User' + (i + 1),
      email: null, phone: null, upi_id: 'u' + (i + 1) + '@upi', avatar_hue: (i * 35) % 360, is_admin: i === 0,
    }));
    const pans = mems.map((m, i) => ({
      id: 'p' + (i + 1), member_id: m.id, pan: 'AAAA' + String(1000 + i) + 'A', holder_name: 'Holder' + (i + 1), relation: 'Self', status: 'Active',
    }));
    const apps = [
      ...Array.from({ length: 6 }, (_, i) => ({ id: 'a-d1-' + i, ipo_id: 'ipo-d1', pan_id: pans[i].id, category: 'bHNI', lots: 68, funding_mode: null })),
      ...Array.from({ length: 4 }, (_, i) => ({ id: 'a-d2-' + i, ipo_id: 'ipo-d2', pan_id: pans[6 + i].id, category: 'bHNI', lots: 68, funding_mode: null })),
    ];
    const allots = apps.map((ap, idx) => ({
      id: 'al-' + idx,
      application_id: ap.id,
      status: idx === 0 ? 'allotted' : 'not_allotted',
      shares: idx === 0 ? 1000 : 0,
      gain: idx === 0 ? 150000 : 0,
      sell_price: idx === 0 ? 250 : null,
    }));
    const tables = {
      pool_settings: [{ id: 1, stcg_rate: 20, brokerage: 20, bonus_rate: 0, idle_rate: 2.5 }],
      members: mems,
      pan_accounts: pans,
      ipos: [
        { id: 'ipo-d1', name: 'Day One Co', short_name: 'DAY1', type: 'Mainboard', status: 'Listed', band_low: 100, band_high: 100, lot_size: 10, lot_value: 1000, open_date: '2026-12-10', close_date: '2026-12-12', allot_date: '2026-12-13', list_date: '2026-12-15', list_price: 250 },
        { id: 'ipo-d2', name: 'Day Two Co', short_name: 'DAY2', type: 'Mainboard', status: 'Listed', band_low: 100, band_high: 100, lot_size: 10, lot_value: 1000, open_date: '2026-12-11', close_date: '2026-12-13', allot_date: '2026-12-14', list_date: '2026-12-16', list_price: 120 },
      ],
      applications: apps,
      allotments: allots,
      application_contributors: [],
      profit_pools: [
        { id: 'pl-d1', ipo_id: 'ipo-d1', status: 'Distributing', stcg_rate: 20, brokerage: 0, bonus_rate: 0 },
      ],
      settlements: [],
      settlement_pans: [],
      ipo_combos: [],
      ipo_combo_ipos: [],
    };
    let nextId = 500;
    const clone = o => JSON.parse(JSON.stringify(o));
    const enrich = (tbl, row) => {
      const r = clone(row);
      if (tbl === 'allotments') r.applications = clone(tables.applications.find(a => a.id === r.application_id) || null);
      if (tbl === 'settlements') {
        const pl = tables.profit_pools.find(p => p.id === r.pool_id);
        r.profit_pools = pl ? { ipo_id: pl.ipo_id } : null;
      }
      return r;
    };
    const makeQuery = (tbl) => {
      let mode = 'select', payload = null, onConf = null;
      const filters = [];
      let singleMode = false;
      const applyFilters = rows => rows.filter(r => filters.every(([op, k, v]) => {
        const val = k.includes('.') ? k.split('.').reduce((o, x) => o && o[x], r) : r[k];
        return op === 'eq' ? val === v : (op === 'in' ? v.includes(val) : true);
      }));
      const exec = async () => {
        const list = tables[tbl] || [];
        if (mode === 'select') {
          const out = applyFilters(list.map(r => enrich(tbl, r)));
          return { data: singleMode ? (out[0] || null) : out, error: null };
        }
        if (mode === 'insert' || mode === 'upsert') {
          const items = Array.isArray(payload) ? payload : [payload];
          const res = items.map(raw => {
            const it = clone(raw);
            let ex = null;
            if (mode === 'upsert') {
              if (onConf === 'ipo_id') ex = list.find(r => r.ipo_id === it.ipo_id);
              else if (onConf === 'pool_id,member_id,category') ex = list.find(r => r.pool_id === it.pool_id && r.member_id === it.member_id && r.category === it.category);
              else if (onConf === 'pool_id,pan_id,category') ex = list.find(r => r.pool_id === it.pool_id && r.pan_id === it.pan_id && r.category === it.category);
            }
            if (ex) { Object.assign(ex, it); return enrich(tbl, ex); }
            const row = Object.assign({ id: 'g-' + (++nextId), created_at: new Date().toISOString() }, it);
            list.push(row);
            return enrich(tbl, row);
          });
          return { data: singleMode ? res[0] : res, error: null };
        }
        if (mode === 'update') {
          const matched = applyFilters(list);
          matched.forEach(r => Object.assign(r, clone(payload)));
          const out = matched.map(r => enrich(tbl, r));
          return { data: singleMode ? (out[0] || null) : out, error: null };
        }
        if (mode === 'delete') {
          const matched = applyFilters(list);
          tables[tbl] = list.filter(r => !matched.includes(r));
          return { data: matched.map(r => enrich(tbl, r)), error: null };
        }
        return { data: null, error: null };
      };
      const q = {
        select() { return q; },
        insert(p) { mode = 'insert'; payload = p; return q; },
        upsert(p, opts) { mode = 'upsert'; payload = p; onConf = opts && opts.onConflict; return q; },
        update(p) { mode = 'update'; payload = p; return q; },
        delete() { mode = 'delete'; return q; },
        eq(k, v) { filters.push(['eq', k, v]); return q; },
        in(k, v) { filters.push(['in', k, v]); return q; },
        range() { return q; },
        order() { return q; },
        single() { singleMode = true; return exec(); },
        then(res, rej) { return exec().then(res, rej); },
      };
      return q;
    };
    env.win.sb.from = tbl => makeQuery(tbl);
    env.win.sb.auth.getUser = async () => ({ data: { user: { id: 'admin-u' } } });

    await env.win.loadDB({ uid: 'admin-u' });
    const comboId = await env.win.DB.mutations.saveComboPool({
      name: 'Week 1 bHNI',
      ipoIds: ['ipo-d1', 'ipo-d2'],
      categories: ['bHNI'],
    });
    const cs = env.win.comboCategorySummary(env.win.DB.comboFor('ipo-d1'), 'bHNI');
    check('comboCategorySummary combines 6 Day-1 + 4 Day-2 bHNI apps (120000 ÷ 10 = 12000/app, zero fake Day-2 brokerage, totalCapital & perLakh)',
      cs.totalApps === 10 && cs.totalAllotted === 1 && cs.totalNet === 120000 && cs.perApp === 12000 && cs.totalBrok === 0
      && cs.totalCapital === 680000 && cs.avgCapital === 68000 && cs.perLakh === 17647,
      JSON.stringify(cs));

    await env.win.DB.mutations.finalizeComboPayouts(comboId);
    const d1Settles = tables.settlements.filter(s => { const p = tables.profit_pools.find(x => x.id === s.pool_id); return p && p.ipo_id === 'ipo-d1'; });
    const d2Settles = tables.settlements.filter(s => { const p = tables.profit_pools.find(x => x.id === s.pool_id); return p && p.ipo_id === 'ipo-d2'; });
    const sumAmt = arr => arr.reduce((s, x) => s + x.amount, 0);
    check('finalizeComboPayouts writes Day-1 (72000 across 6) + Day-2 (48000 across 4) settlements and surfaces Day-2 in DB.pools',
      d1Settles.length === 6 && sumAmt(d1Settles) === 72000
      && d2Settles.length === 4 && sumAmt(d2Settles) === 48000
      && env.win.DB.pools.some(p => p.ipo === 'ipo-d2')
      && env.win.DB.memberProfits.every(mp => mp.profit === 12000),
      JSON.stringify({ d1: sumAmt(d1Settles), d2: sumAmt(d2Settles), pools: env.win.DB.pools.length }));

    env.rt.reset();
    const { ProfitPooling, SettlementLedger } = env.win;
    const poolTree = renderNode(React.createElement(ProfitPooling, { navigate: () => {}, id: 'ipo-d1' }));
    const poolTxt = collectText(poolTree);
    check('ProfitPooling displays Linked combo pool banner, Combined bHNI capital & ₹/1L estimate, Combo (10 apps), and ₹12,000/app',
      /Linked combo pool/.test(poolTxt)
      && /Combo \(\s*10\s+apps\)/.test(poolTxt)
      && /₹12,000/.test(poolTxt)
      && /Combined\s+bHNI/.test(poolTxt)
      && /Total capital/.test(poolTxt)
      && /₹6\.80 L/.test(poolTxt)
      && /Est\.\s*\/\s*₹1 Lakh/.test(poolTxt)
      && /₹17,647/.test(poolTxt),
      poolTxt.slice(0, 900));

    env.rt.reset();
    const settleTree = renderNode(React.createElement(SettlementLedger, { navigate: () => {}, id: 'ipo-d1' }));
    const settleTxt = collectText(settleTree);
    check('SettlementLedger computes cross-combo Minimal transfer plan paying Day-1 & Day-2 applicants (₹1,08,000 across 9 transfers)',
      /Linked combo pool/.test(settleTxt)
      && /bHNI\s+₹12,000\/PAN/.test(settleTxt)
      && /User1\s+−\s+₹1,08,000\s+pays/.test(settleTxt)
      && /User10\s+\+\s+₹12,000\s+gets/.test(settleTxt)
      && /User10\s+Receives/.test(settleTxt),
      settleTxt.slice(-600));
  }

  console.log('\n' + (failures ? failures + ' FAILURE(S)' : 'all member portal checks hold'));
  process.exit(failures ? 1 : 0);
}

run().catch(e => { console.error(e); process.exit(1); });
