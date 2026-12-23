/* ============================================================
   IPO Pool — Member self-service portal (PAN + PIN login)
   Opened via the shared deep link  #/apply/<ipoId>
   Talks ONLY to window.MemberAPI (SECURITY DEFINER RPCs); never
   loads the full admin dataset.
   ============================================================ */

const MEMBER_CATS = ['Retail', 'sHNI', 'bHNI'];
const MEMBER_SESSION_KEY = 'ipopool_member';
const MEMBER_SUMMARY_CACHE_PREFIX = 'ipopool_member_summary_v2_';
const MEMBER_SUMMARY_OLD_PREFIX = 'ipopool_member_summary_v1_';
const MEMBER_LAST_PAN_KEY = 'ipopool_member_last_pan';
const MEMBER_A2HS_DISMISSED_KEY = 'ipopool_a2hs_dismissed';

function memberSummaryCacheKey(session) {
  if (!session || !session.memberId) return null;
  const scope = session.isHead
    ? 'head'
    : ((session.pans && session.pans[0] && session.pans[0].id) || 'pan');
  return MEMBER_SUMMARY_CACHE_PREFIX + session.memberId + '_' + scope;
}

function clearMemberSummaryCaches() {
  try {
    Object.keys(localStorage).forEach(k => {
      if (k.indexOf(MEMBER_SUMMARY_CACHE_PREFIX) === 0 || k.indexOf(MEMBER_SUMMARY_OLD_PREFIX) === 0) {
        localStorage.removeItem(k);
      }
    });
  } catch (e) {}
}

function fmtPriceBand(low, high) {
  if (!high && !low) return '';
  if (low && high && Number(low) !== Number(high)) return `₹${low}–${high}`;
  return `₹${high || low}`;
}

function fmtShortDate(d) {
  if (!d) return '';
  try {
    return new Date(d).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' });
  } catch (e) { return String(d); }
}

// Minimum application value (in ₹) a category must EXCEED. Retail has no floor
// (starts at 1 lot) on Mainboard; the HNI buckets need enough lots to cross
// their threshold. SME's NII entry is a fixed lot count instead — see db.js.
const CAT_FLOOR = { sHNI: 200000, bHNI: 1000000 };
const SME_INDIVIDUAL_MAX_LOTS_FALLBACK = 2;

// Smallest number of lots that qualifies for a category, given one lot's value
// (lot_size × cut-off price). e.g. lot value ₹15,000 → sHNI needs ⌊2L/15k⌋+1 = 14 lots.
// SME (SEBI, effective 1 Jul 2025): NII (sHNI) entry is a FIXED 3 lots, not
// value-based — see db.js's catMinLots for the full explanation.
// Delegates to the shared db.js helper so the admin share message and this form
// agree; keeps a local fallback in case db.js hasn't defined it.
//
// IMPORTANT: this must NOT be named catMinLots. index.html loads this file as
// <script type="text/babel">, which Babel Standalone evaluates unwrapped, so a
// top-level `function catMinLots` here overwrites window.catMinLots (the one
// db.js just set) with ITSELF — and then the `if (window.catMinLots) return
// window.catMinLots(...)` line below calls itself forever. Confirmed live:
// window.catMinLots's source contained this very file's fallback body, and
// invoking it threw "Maximum call stack size exceeded". Every other top-level
// name in this file was cross-checked against db.js's window exports too.
function memberCatMinLots(cat, lotValue, isSME) {
  if (window.catMinLots) return window.catMinLots(cat, lotValue, isSME);
  if (cat === 'Retail' || cat === 'SME') return 1;
  const floor = CAT_FLOOR[cat];
  const valueFloor = floor && lotValue ? Math.floor(floor / lotValue) + 1 : 1;
  if (cat === 'sHNI' && isSME) return Math.max(3, valueFloor);
  return valueFloor;
}

// ipoId is null when opened at #/me — the standalone "my profits" entry point.
// Members previously had to dig out an old apply link to check what they were
// owed, because the bare URL shows an admin login they can never get past.
function MemberPortal({ ipoId, dark, onToggleDark, onSwitchToAdmin }) {
  const applyMode = !!ipoId;
  const [ipo,              setIpo]              = useState(null);
  const [ipoErr,           setIpoErr]           = useState('');
  const [tab,              setTab]              = useState(applyMode ? 'apply' : 'summary');
  const [internalApplyIpo, setInternalApplyIpo] = useState(null);
  const [refreshNonce,     setRefreshNonce]     = useState(0);
  const [summaryRefreshing, setSummaryRefreshing] = useState(false);
  const [accountOpen,      setAccountOpen]      = useState(false);
  const [summaryData,      setSummaryData]      = useState(null);
  // A PIN login (migration 028) yields a session token, remembered in
  // localStorage so the installed app opens straight to the member's profits.
  // The pre-028 PAN-only session carries the PAN itself as its credential, so
  // it stays in sessionStorage and ends with the tab, as before.
  const [session, setSession] = useState(() => {
    try {
      const s = JSON.parse(localStorage.getItem(MEMBER_SESSION_KEY) || sessionStorage.getItem(MEMBER_SESSION_KEY) || 'null');
      return s && (s.token || s.loginPan) ? { ...s, key: s.token || s.loginPan } : null;
    } catch (e) { return null; }
  });
  const [expired, setExpired] = useState(false);

  // Prefetch the linked IPO (and, when already logged in, the member's
  // applications + pool applicants list) in parallel on mount instead of
  // waiting for getApplyIpo to resolve first.
  const [appsPromise, setAppsPromise] = useState(null);
  const [gridPromise, setGridPromise] = useState(null);
  const [membersPromise, setMembersPromise] = useState(null);
  useEffect(() => {
    setInternalApplyIpo(null);
    setTab(applyMode ? 'apply' : 'summary');
    setIpo(null);
    setIpoErr('');
    if (!applyMode) return;
    let alive = true;
    window.MemberAPI.getApplyIpo(ipoId)
      .then(d => { if (alive) { if (d) setIpo(d); else setIpoErr('This IPO could not be found.'); } })
      .catch(() => alive && setIpoErr('Could not load this IPO. Check your connection.'));
    return () => { alive = false; };
  }, [applyMode, ipoId]);

  useEffect(() => {
    if (!applyMode || !session || !ipoId) { setAppsPromise(null); setGridPromise(null); return; }
    setAppsPromise(window.MemberAPI.myIpoApplications(session, ipoId));
    setGridPromise(window.MemberAPI.ipoApplicants(session, ipoId));
  }, [applyMode, ipoId, session && session.key]);

  useEffect(() => {
    if (!session || !session.token || !window.MemberAPI || !window.MemberAPI.poolMembers) { setMembersPromise(null); return; }
    setMembersPromise(window.MemberAPI.poolMembers(session));
  }, [session && session.key]);

  // Refresh the member's active PAN list in the background so newly added or
  // updated family PANs appear on already-logged-in phones without logging out.
  useEffect(() => {
    if (!session || !session.token || !window.MemberAPI || !window.MemberAPI.syncPans) return;
    let alive = true;
    window.MemberAPI.syncPans(session).then(fresh => {
      if (!alive || !fresh || !Array.isArray(fresh.pans)) return;
      setSession(prev => {
        if (!prev) return prev;
        const nextMemberId = fresh.member_id || prev.memberId;
        const nextHolder   = fresh.login_holder != null ? fresh.login_holder : (prev.holder || '');
        const nextIsHead   = fresh.is_head != null ? !!fresh.is_head : !!prev.isHead;
        const changed = JSON.stringify(prev.pans || []) !== JSON.stringify(fresh.pans)
          || prev.name !== fresh.name
          || !!prev.isHead !== nextIsHead
          || (prev.holder || '') !== nextHolder;
        if (!changed) return prev;
        const merged = {
          ...prev,
          memberId: nextMemberId,
          name: fresh.name || prev.name,
          holder: nextHolder,
          isHead: nextIsHead,
          pans: fresh.pans,
          key: prev.key,
        };
        try {
          const { key, ...toStore } = merged;
          localStorage.setItem(MEMBER_SESSION_KEY, JSON.stringify(toStore));
        } catch (e) {}
        if (JSON.stringify(prev.pans || []) !== JSON.stringify(fresh.pans)) {
          try { localStorage.removeItem(memberSummaryCacheKey(prev)); } catch (e) {}
        }
        return merged;
      });
    }).catch(() => {});
    return () => { alive = false; };
  }, [session && session.key, applyMode, ipoId, refreshNonce]);

  const forget = () => {
    try { localStorage.removeItem(MEMBER_SESSION_KEY); } catch (e) {}
    try { sessionStorage.removeItem(MEMBER_SESSION_KEY); } catch (e) {}
    clearMemberSummaryCaches();
  };
  const onLogin = (s) => {
    setExpired(false);
    setSession({ ...s, key: s.token || s.loginPan });
    forget();
    try { (s.token ? localStorage : sessionStorage).setItem(MEMBER_SESSION_KEY, JSON.stringify(s)); } catch (e) {}
  };
  const onLogout = () => {
    window.MemberAPI.logout(session);
    setSession(null);
    setSummaryData(null);
    setInternalApplyIpo(null);
    setAccountOpen(false);
    forget();
  };
  // Any member call that finds the session dead (expired, PIN reset by the
  // admin, PAN deactivated) lands here: back to the login screen, with a note.
  useEffect(() => {
    window.MemberAPI.onSessionExpired = () => {
      forget();
      setSession(null);
      setSummaryData(null);
      setInternalApplyIpo(null);
      setAccountOpen(false);
      setExpired(true);
    };
    return () => { window.MemberAPI.onSessionExpired = null; };
  }, []);

  const showInternalApply = !!internalApplyIpo && !!session;

  return (
    <div style={{ minHeight: '100vh', background: 'radial-gradient(1100px 480px at 50% -8%, var(--brand-tint), transparent 62%), var(--bg)', display: 'grid', placeItems: 'center', padding: '28px 14px calc(28px + env(safe-area-inset-bottom, 0px))' }}>
      <div className="animate member-portal" style={{ width: '100%' }}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 20, gap: 10 }}>
          <Logo size={26} />
          <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            {onToggleDark && (
              <IconButton name={dark ? 'sun' : 'moon'} size={34} tip="Toggle theme" onClick={onToggleDark} />
            )}
            {session && (!applyMode || tab === 'summary') && !showInternalApply && (
              <>
                <IconButton name="refresh" size={34} tip="Refresh" spin={summaryRefreshing}
                  disabled={summaryRefreshing} onClick={() => setRefreshNonce(n => n + 1)} />
                <button onClick={() => setAccountOpen(true)} style={{
                  border: '1px solid var(--border)', background: 'var(--surface)', color: 'var(--ink-2)',
                  fontSize: 12.5, fontWeight: 700, cursor: 'pointer', borderRadius: 'var(--r-sm)',
                  padding: '6px 10px', display: 'inline-flex', alignItems: 'center', gap: 5,
                }}>
                  <Icon name="settings" size={14} /> Account
                </button>
              </>
            )}
            {session ? (
              <button onClick={onLogout} style={{ border: 'none', background: 'none', color: 'var(--ink-3)', fontSize: 13, fontWeight: 700, cursor: 'pointer', padding: '6px 6px' }}>
                Log out
              </button>
            ) : (!applyMode && onSwitchToAdmin && (
              <button onClick={onSwitchToAdmin} style={{ border: 'none', background: 'none', color: 'var(--ink-3)', fontSize: 12.5, fontWeight: 700, cursor: 'pointer', padding: '6px 6px' }}>
                Admin login
              </button>
            ))}
          </div>
        </div>

        {ipoErr && !ipo
          ? <Card pad={28} style={{ textAlign: 'center' }}>
              <div style={{ fontSize: 15, fontWeight: 800, marginBottom: 6 }}>Can't open this link</div>
              <div style={{ fontSize: 13.5, color: 'var(--ink-3)' }}>{ipoErr}</div>
            </Card>
          : !session
            ? <MemberLogin ipo={ipo} onLogin={onLogin} expired={expired} applyMode={applyMode} onSwitchToAdmin={!applyMode ? onSwitchToAdmin : null} />
            : showInternalApply
              ? (
                <>
                  <button onClick={() => setInternalApplyIpo(null)} style={{
                    border: 'none', background: 'none', padding: 0, marginBottom: 14,
                    display: 'inline-flex', alignItems: 'center', gap: 5,
                    color: 'var(--brand)', fontSize: 13, fontWeight: 700, cursor: 'pointer',
                  }}>
                    <Icon name="chevL" size={15} /> Back to My profits
                  </button>
                  <MemberApply ipo={internalApplyIpo} ipoId={internalApplyIpo.id} session={session} membersPromise={membersPromise}
                    onSubmitted={() => setRefreshNonce(n => n + 1)}
                    onDoneBack={() => setInternalApplyIpo(null)} />
                </>
              )
              : (
                <>
                  {/* No tab bar at #/me — there is no external deep-link IPO. */}
                  {applyMode && (
                    <div style={{ display: 'flex', gap: 6, background: 'var(--surface-2)', border: '1px solid var(--border)', borderRadius: 'var(--r-md)', padding: 4, marginBottom: 16 }}>
                      {[['apply', 'Apply'], ['summary', 'My profits']].map(([key, label]) => (
                        <button key={key} onClick={() => setTab(key)} style={{
                          flex: 1, border: 'none', borderRadius: 'var(--r-sm)', padding: '9px 12px', cursor: 'pointer',
                          fontSize: 13.5, fontWeight: 700,
                          background: tab === key ? 'var(--surface)' : 'transparent',
                          color: tab === key ? 'var(--brand)' : 'var(--ink-3)',
                          boxShadow: tab === key ? 'var(--shadow-sm, 0 1px 2px rgba(0,0,0,.06))' : 'none',
                        }}>{label}</button>
                      ))}
                    </div>
                  )}
                  {applyMode && tab === 'apply'
                    ? (ipo
                        ? <MemberApply ipo={ipo} ipoId={ipoId} session={session} appsPromise={appsPromise} gridPromise={gridPromise} membersPromise={membersPromise}
                            onSubmitted={() => setRefreshNonce(n => n + 1)} />
                        : <Card pad={28} style={{ textAlign: 'center', color: 'var(--ink-3)', fontSize: 13.5 }}>Loading…</Card>)
                    : <MemberSummary session={session} refreshNonce={refreshNonce}
                        onRefreshingChange={setSummaryRefreshing}
                        onDataChange={setSummaryData}
                        onOpenApply={(oi) => {
                          if (applyMode && oi && oi.id === ipoId) { setInternalApplyIpo(null); setTab('apply'); }
                          else setInternalApplyIpo(oi);
                        }}
                        onOpenAccount={() => setAccountOpen(true)}
                        onRefresh={() => setRefreshNonce(n => n + 1)} />}
                </>
              )}
      </div>
      {accountOpen && session && (
        <MemberAccountModal
          session={session}
          data={summaryData}
          onClose={() => setAccountOpen(false)}
          onUpiUpdated={(upi) => {
            setSummaryData(prev => {
              const next = prev ? { ...prev, upi_id: upi } : prev;
              const ck = memberSummaryCacheKey(session);
              if (ck && next) { try { localStorage.setItem(ck, JSON.stringify(next)); } catch (e) {} }
              return next;
            });
            setRefreshNonce(n => n + 1);
          }}
          onLogoutAll={() => {
            setSession(null);
            setSummaryData(null);
            setInternalApplyIpo(null);
            setAccountOpen(false);
            forget();
          }} />
      )}
    </div>
  );
}

function useMemberInstallPrompt() {
  const [promptEvt, setPromptEvt] = useState(null);
  const [dismissed, setDismissed] = useState(() => {
    try { return localStorage.getItem(MEMBER_A2HS_DISMISSED_KEY) === '1'; } catch (e) { return false; }
  });
  const isStandalone = useMemo(() => {
    try {
      return window.matchMedia('(display-mode: standalone)').matches || !!window.navigator.standalone;
    } catch (e) { return false; }
  }, []);
  const isIOS = useMemo(() => {
    try {
      return /iPad|iPhone|iPod/.test(navigator.userAgent || '') && !window.MSStream;
    } catch (e) { return false; }
  }, []);

  useEffect(() => {
    const onPrompt = (e) => { e.preventDefault(); setPromptEvt(e); };
    const onInstalled = () => { setPromptEvt(null); setDismissed(true); };
    window.addEventListener('beforeinstallprompt', onPrompt);
    window.addEventListener('appinstalled', onInstalled);
    return () => {
      window.removeEventListener('beforeinstallprompt', onPrompt);
      window.removeEventListener('appinstalled', onInstalled);
    };
  }, []);

  const dismiss = () => {
    setDismissed(true);
    try { localStorage.setItem(MEMBER_A2HS_DISMISSED_KEY, '1'); } catch (e) {}
  };
  const triggerInstall = async () => {
    if (!promptEvt) return;
    try {
      promptEvt.prompt();
      const res = await promptEvt.userChoice;
      if (res && res.outcome === 'accepted') dismiss();
    } catch (e) {}
    setPromptEvt(null);
  };

  return {
    visible: !dismissed && !isStandalone && (!!promptEvt || isIOS),
    canPrompt: !!promptEvt,
    isIOS,
    triggerInstall,
    dismiss,
  };
}

function fmtUpdatedAgo(ts) {
  if (!ts) return '';
  const mins = Math.max(0, Math.floor((Date.now() - ts) / 60000));
  if (mins < 1) return 'Updated just now';
  if (mins < 60) return `Updated ${mins}m ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `Updated ${hrs}h ago`;
  return `Updated ${fmtShortDate(ts)}`;
}

function fyOfDate(d) {
  if (!d) return null;
  const s = String(d).slice(0, 10);
  const y = parseInt(s.slice(0, 4), 10);
  const m = parseInt(s.slice(5, 7), 10);
  if (!y || !m) return null;
  const start = m >= 4 ? y : y - 1;
  return `FY ${String(start).slice(-2)}-${String(start + 1).slice(-2)}`;
}

function MemberMonthlyChart({ months, f }) {
  if (!months || !months.length || months.every(x => x.v === 0)) return null;
  const maxAbs = Math.max(1, ...months.map(x => Math.abs(x.v)));
  const hasNeg = months.some(x => x.v < 0);
  const W = 320, H = 92;
  const padT = 18, padB = 20, usableH = H - padT - padB;
  const zeroY = hasNeg ? padT + Math.round(usableH * (Math.max(0, ...months.map(x => x.v)) / (Math.max(1, Math.max(0, ...months.map(x => x.v)) + Math.max(0, ...months.map(x => -x.v)))))) : (H - padB);
  const slotW = W / months.length;
  const barW = Math.min(28, slotW * 0.56);
  return (
    <Card pad={16}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', marginBottom: 8 }}>
        <div style={{ fontSize: 13.5, fontWeight: 800 }}>Monthly profit trend</div>
        <div style={{ fontSize: 11, color: 'var(--ink-3)', fontWeight: 600 }}>Last {months.length} months</div>
      </div>
      <svg viewBox={`0 0 ${W} ${H}`} width="100%" height="96" role="img" aria-label="Monthly profit trend chart" style={{ display: 'block', overflow: 'visible' }}>
        <line x1={4} y1={zeroY} x2={W - 4} y2={zeroY} stroke="var(--border-strong)" strokeWidth="1" />
        {months.map((pt, idx) => {
          const cx = slotW * idx + slotW / 2;
          const upH = hasNeg
            ? (pt.v >= 0 ? Math.round((pt.v / maxAbs) * Math.max(8, zeroY - padT)) : 0)
            : Math.round((Math.max(0, pt.v) / maxAbs) * usableH);
          const dnH = hasNeg && pt.v < 0 ? Math.round((Math.abs(pt.v) / maxAbs) * Math.max(8, (H - padB) - zeroY)) : 0;
          const h = Math.max(pt.v !== 0 ? 3 : 0, pt.v >= 0 ? upH : dnH);
          const y = pt.v >= 0 ? zeroY - h : zeroY;
          const col = pt.v > 0 ? 'var(--profit)' : pt.v < 0 ? 'var(--loss)' : 'var(--border)';
          return (
            <g key={pt.key}>
              <rect x={cx - barW / 2} y={y} width={barW} height={h} rx="4" fill={col} opacity={pt.v === 0 ? 0.35 : 0.9} />
              {pt.v !== 0 && (
                <text x={cx} y={pt.v >= 0 ? Math.max(10, y - 4) : Math.min(H - padB + 1, y + h + 10)}
                  textAnchor="middle" fontSize="9.5" fontWeight="700" fill={pt.v > 0 ? 'var(--profit)' : 'var(--loss)'}>
                  {f(pt.v, { compact: true })}
                </text>
              )}
              <text x={cx} y={H - 4} textAnchor="middle" fontSize="10" fontWeight="600" fill="var(--ink-3)">{pt.m}</text>
            </g>
          );
        })}
      </svg>
    </Card>
  );
}

function MemberSummary({ session, refreshNonce, onRefreshingChange, onDataChange, onOpenApply, onOpenAccount, onRefresh, api, isPreview }) {
  const memberApi = api || window.MemberAPI;
  const cacheKey = useMemo(() => (isPreview ? null : memberSummaryCacheKey(session)), [isPreview, session && session.key]);
  const [data, setData] = useState(() => {
    if (!cacheKey) return null;
    try {
      const raw = localStorage.getItem(cacheKey);
      return raw ? JSON.parse(raw) : null;
    } catch (e) { return null; }
  });
  const [updatedAt,  setUpdatedAt]  = useState(() => (data && data._cachedAt) || null);
  const [loading,    setLoading]    = useState(!data);
  const [refreshing, setRefreshing] = useState(false);
  const [err,        setErr]        = useState('');
  const [errInfo,    setErrInfo]    = useState('');
  const [fyFilter,   setFyFilter]   = useState('all'); // 'all' | 'FY 26-27' | ...
  const [ipoQuery,   setIpoQuery]   = useState('');
  const [ipoFilter,  setIpoFilter]  = useState('impact'); // 'impact' | 'none' | 'all' | 'pending' | 'paid'
  const [showAllIpos,    setShowAllIpos]    = useState(false);
  const [showAllPayouts, setShowAllPayouts] = useState(false);
  const [copiedFamily,   setCopiedFamily]   = useState(false);
  // Every hook must run on every render, before any early return below —
  // otherwise the count changes once loading flips false and React throws
  // "Rendered more hooks than during the previous render". useSortState is a
  // hook, so it lives up here, not next to the table it feeds.
  const [iposSort, onIposSort] = useSortState('profit', 'desc');
  const [pansSort, onPansSort] = useSortState('total', 'desc');
  const [selectedIpo, setSelectedIpo] = useState(null);
  const detailCacheRef = useRef({});
  const a2hs = useMemberInstallPrompt();
  const f = (n, o) => (window.fmtINR ? window.fmtINR(n, o) : '₹' + (n || 0));
  // Annualised, money-weighted return -- solved client-side (window.xirr,
  // src/db.js) from the raw dated cash-flow legs the member_summary RPC
  // returns, so the same Newton-Raphson solver the Dashboard uses stays the
  // single source of truth for this math. Must run before the early returns
  // below like every other hook here (see comment above).
  const cashflows = data && data.cashflows;
  const xirr = useMemo(() => {
    if (!window.xirr || !cashflows || !cashflows.length) return null;
    return window.xirr(cashflows.map(c => ({ date: new Date(c.date), amount: c.amount })));
  }, [cashflows]);

  useEffect(() => {
    let alive = true;
    setErr(''); setErrInfo('');
    if (data) setRefreshing(true); else setLoading(true);
    if (onRefreshingChange) onRefreshingChange(true);
    memberApi.summary(session)
      .then(d => {
        if (!alive) return;
        const now = Date.now();
        const next = d || {};
        setData(next);
        setUpdatedAt(now);
        if (onDataChange) onDataChange(next);
        if (cacheKey) {
          try { localStorage.setItem(cacheKey, JSON.stringify({ ...next, _cachedAt: now })); } catch (e) {}
        }
        detailCacheRef.current = {};
        setLoading(false);
        setRefreshing(false);
        if (onRefreshingChange) onRefreshingChange(false);
      })
      .catch(e => {
        if (!alive) return;
        console.error('[IPOPool] summary failed', e);
        if (!e?.sessionExpired) {
          setErr('Could not load your profits. Please try again.');
          const info = [e && e.code, e && e.message, e && e.details].filter(Boolean).join(' · ');
          if (info) setErrInfo(info);
        }
        setLoading(false);
        setRefreshing(false);
        if (onRefreshingChange) onRefreshingChange(false);
      });
    return () => { alive = false; };
  }, [session.key, refreshNonce]);

  if (loading && !data) return <Card pad={28} style={{ textAlign: 'center', color: 'var(--ink-3)', fontSize: 13.5 }}>Loading your profits…</Card>;
  if (err && !data) {
    return (
      <Card pad={28} style={{ textAlign: 'center', display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 12 }}>
        <div style={{ color: 'var(--loss)', fontSize: 13.5, fontWeight: 700 }}>{err}</div>
        {errInfo && <div style={{ color: 'var(--ink-3)', fontSize: 11.5, wordBreak: 'break-word', maxWidth: 420 }}>{errInfo}</div>}
        {onRefresh && (
          <Button variant="primary" size="sm" icon="refresh" onClick={onRefresh}>Retry</Button>
        )}
      </Card>
    );
  }

  const d        = data || {};
  const allIpos  = d.ipos || [];
  const openIpos = d.open_ipos || [];
  const allPayouts = d.payouts || [];

  // Financial Years available in the member's IPO history (newest FY first)
  const fyList = Array.from(new Set(allIpos.map(p => fyOfDate(p.date || p.list_date || p.allot_date || p.close_date)).filter(Boolean)))
    .sort((a, b) => b.localeCompare(a));
  const activeFy = fyFilter !== 'all' && fyList.includes(fyFilter) ? fyFilter : 'all';
  const ipos = activeFy === 'all'
    ? allIpos
    : allIpos.filter(p => fyOfDate(p.date || p.list_date || p.allot_date || p.close_date) === activeFy);
  const scopedIpoIds = new Set(ipos.map(p => p.ipo_id));
  const payouts = activeFy === 'all'
    ? allPayouts
    : allPayouts.filter(po => scopedIpoIds.has(po.ipo_id) || fyOfDate(po.paid_date) === activeFy);

  // Scoped metrics (exact server totals when 'all'; computed cleanly from scoped IPOs when FY filtered)
  const isFyScoped     = activeFy !== 'all';
  const scopedProfit   = isFyScoped ? ipos.reduce((s, p) => s + (p.profit || 0), 0) : (d.total_profit || 0);
  const totalBonus     = isFyScoped ? ipos.reduce((s, p) => s + (p.bonus || 0), 0) : (d.total_bonus || 0);
  const totalPoolShare = scopedProfit - totalBonus;
  const paidProfit     = isFyScoped ? ipos.reduce((s, p) => s + (p.paid != null ? p.paid : (p.settle_status === 'paid' ? (p.profit || 0) : 0)), 0) : (d.paid_profit || 0);
  const pendingProfit  = isFyScoped ? (scopedProfit - paidProfit) : (d.pending_profit || 0);
  const applied        = isFyScoped ? ipos.reduce((s, p) => s + (p.applied || 0), 0) : (d.pans_applied || 0);
  const allot          = isFyScoped ? ipos.reduce((s, p) => s + (p.allotted || 0), 0) : (d.allotments || 0);
  const iposAppliedCnt = isFyScoped ? ipos.length : (d.ipos_applied || 0);
  const rate           = applied > 0 ? Math.round(allot / applied * 100) : 0;
  const isFamily       = d.scope ? d.scope === 'family' : !!session.isHead;
  const xirrLabel      = xirr == null ? '—' : (xirr >= 0 ? '+' : '') + (Math.abs(xirr * 100) >= 1000 ? Math.round(xirr * 100) : +(xirr * 100).toFixed(1)) + '%';

  // Pending allotment / listing IPOs (closed & waiting for registrar / admin update)
  const awaitingIpos = allIpos.filter(p =>
    p.allot_state === 'pending'
    && (p.profit || 0) === 0
    && (p.live_status === 'Closed' || (!p.live_status && p.status === 'Closed'))
  );

  // Best win & Mainboard/SME breakdown across scoped IPOs
  const bestIpo = ipos.reduce((best, p) => (!best || (p.profit || 0) > (best.profit || 0) ? p : best), null);
  const boardStats = ['Mainboard', 'SME'].map(t => {
    const rows = ipos.filter(p => p.type === t);
    return {
      type: t,
      count: rows.length,
      profit: rows.reduce((s, p) => s + (p.profit || 0), 0),
    };
  }).filter(x => x.count > 0 && x.profit !== 0);

  // Last 6 months profit chart (anchored to most recent month with profit/date)
  const monthlyData = (() => {
    const MONTHS = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
    const byMonth = {};
    ipos.forEach(p => {
      const ds = p.date || p.list_date || p.allot_date || p.close_date;
      if (!ds || !p.profit) return;
      const ym = String(ds).slice(0, 7);
      byMonth[ym] = (byMonth[ym] || 0) + (p.profit || 0);
    });
    const keys = Object.keys(byMonth).sort();
    if (!keys.length) return [];
    const anchor = keys[keys.length - 1];
    const ay = parseInt(anchor.slice(0, 4), 10);
    const am = parseInt(anchor.slice(5, 7), 10) - 1;
    const pts = [];
    for (let b = 5; b >= 0; b--) {
      const dt = new Date(ay, am - b, 1);
      const ym = dt.getFullYear() + '-' + String(dt.getMonth() + 1).padStart(2, '0');
      pts.push({ key: ym, m: MONTHS[dt.getMonth()], v: byMonth[ym] || 0 });
    }
    return pts;
  })();

  const SETTLE = {
    paid:     { label: 'Paid',      tone: 'profit' },
    partly:   { label: 'Part paid', tone: 'info' },
    pending:  { label: 'Pending',   tone: 'warn' },
    awaiting: { label: 'Awaiting',  tone: 'neutral' },
    '-':      { label: '—',         tone: 'neutral' },
  };

  const Stat = ({ label, value, sub, tone, wide }) => (
    <Card pad={16} style={{ display: 'flex', flexDirection: 'column', gap: 4, gridColumn: wide ? '1 / -1' : undefined }}>
      <span style={{ fontSize: 12, color: 'var(--ink-3)', fontWeight: 600 }}>{label}</span>
      <span className="num" style={{ fontSize: 20, fontWeight: 800, color: tone || 'var(--ink)' }}>{value}</span>
      {sub && <span style={{ fontSize: 11, color: 'var(--ink-3)' }}>{sub}</span>}
    </Card>
  );

  const cols = [
    { key: 'short',         label: 'IPO',      align: 'left',  get: p => p.short || '' },
    { key: 'applied',       label: 'Applied',  align: 'right', cls: 'member-hide-xs', get: p => p.applied || 0, defDir: 'desc' },
    { key: 'allotted',      label: 'Allotted', align: 'right', cls: 'member-hide-xs', get: p => p.allotted || 0, defDir: 'desc' },
    { key: 'profit',        label: 'Profit',   align: 'right', get: p => p.profit || 0, defDir: 'desc' },
    { key: 'settle_status', label: 'Status',   align: 'right', get: p => p.settle_status || '' },
  ];
  const hasImpact = p => (p.allotted > 0) || (p.profit !== 0) || (p.settle_status && p.settle_status !== '-');
  const activeCount   = ipos.filter(hasImpact).length;
  const pendingResCount = ipos.filter(p => !hasImpact(p) && p.allot_state === 'pending').length;
  const inactiveCount = ipos.length - activeCount;

  const qNorm = ipoQuery.trim().toLowerCase();
  const filteredIpos = ipos.filter(p => {
    if (ipoFilter === 'impact' && !hasImpact(p)) return false;
    if (ipoFilter === 'none' && hasImpact(p)) return false;
    if (ipoFilter === 'pending' && p.settle_status !== 'pending' && p.settle_status !== 'partly') return false;
    if (ipoFilter === 'paid' && p.settle_status !== 'paid') return false;
    if (qNorm && !String(p.name || '').toLowerCase().includes(qNorm) && !String(p.short || '').toLowerCase().includes(qNorm)) return false;
    return true;
  });
  const sortedIpos   = sortRows(filteredIpos, iposSort, cols);
  const visibleIpos  = (showAllIpos || !!qNorm) ? sortedIpos : sortedIpos.slice(0, 10);
  const hasMoreIpos  = !qNorm && sortedIpos.length > 10;

  const familyPans     = d.pans || null;   // only present for the family head (migration 011)
  const showIpoSearch  = ipos.length > 5;
  const showIpoChips   = inactiveCount > 0 || ipos.length > 5;
  const hasPendingSettle = ipos.some(p => p.settle_status === 'pending' || p.settle_status === 'partly');
  const hasPaidSettle    = ipos.some(p => p.settle_status === 'paid');
  const visiblePayouts = showAllPayouts ? payouts : payouts.slice(0, 6);
  const updatedLabel   = refreshing ? 'Updating…' : fmtUpdatedAgo(updatedAt);
  const soloProfit     = !isFyScoped && d.solo_profit != null ? Number(d.solo_profit) : null;
  const poolDelta      = soloProfit != null ? Math.round(scopedProfit - soloProfit) : null;
  const blockedCap     = !isFyScoped && d.blocked_capital > 0 ? Number(d.blocked_capital) : 0;
  const blockedFunded  = !isFyScoped && d.blocked_funded_capital > 0 ? Number(d.blocked_funded_capital) : 0;

  const statItems = [
    {
      key: 'profit',
      label: isFyScoped ? `Profit (${activeFy})` : (isFamily ? 'Profit till date' : 'Your profit'),
      value: f(scopedProfit, { compact: true }),
      tone: scopedProfit >= 0 ? 'var(--profit)' : 'var(--loss)',
      sub: totalBonus !== 0
        ? `${f(totalPoolShare, { compact: true })} pool share + ${f(totalBonus, { compact: true })} bonus`
        : (pendingProfit !== 0 ? f(pendingProfit, { compact: true }) + ' pending' : 'all settled'),
    },
    ...(paidProfit !== 0 || pendingProfit !== 0 ? [{
      key: 'paid',
      label: 'Received till date',
      value: f(paidProfit, { compact: true }),
      tone: 'var(--profit)',
      sub: pendingProfit !== 0 ? `${f(pendingProfit, { compact: true })} pending payout` : 'nothing pending',
    }] : []),
    ...(totalBonus !== 0 ? [{
      key: 'bonus',
      label: 'Allotted-PAN bonus',
      value: f(totalBonus, { compact: true }),
      tone: 'var(--warn)',
      sub: 'kept personally, on top of your pool share',
    }] : []),
    ...(!isFyScoped && xirr != null ? [{
      key: 'xirr',
      label: 'Your XIRR',
      value: xirrLabel,
      tone: xirr >= 0 ? 'var(--profit)' : 'var(--loss)',
      sub: 'annualised return',
    }] : []),
    ...(blockedCap > 0 ? [{
      key: 'blocked',
      label: 'Blocked in ASBA',
      value: f(blockedCap, { compact: true }),
      tone: 'var(--info)',
      sub: blockedFunded > 0
        ? `across ${d.blocked_ipos || 1} pending IPO${(d.blocked_ipos || 1) === 1 ? '' : 's'} · incl. ${f(blockedFunded, { compact: true })} funded`
        : `across ${d.blocked_ipos || 1} pending IPO${(d.blocked_ipos || 1) === 1 ? '' : 's'}`,
    }] : []),
    {
      key: 'applied',
      label: 'IPOs applied',
      value: iposAppliedCnt,
      sub: `${applied} ${isFamily ? 'PAN applications' : 'applications'}`,
    },
    {
      key: 'allotments',
      label: 'Allotments',
      value: allot,
      sub: `${rate}% hit rate`,
    },
  ];
  const oddStats = statItems.length % 2 === 1;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
        <div style={{ fontSize: 12.5, color: 'var(--ink-3)', fontWeight: 700 }}>
          Signed in as {session.holder || d.login_holder || d.name || session.name}
          {(() => { const pool = d.name || session.name; const who = session.holder || d.login_holder; return pool && who && pool !== who ? <span style={{ fontWeight: 600, color: 'var(--ink-4, var(--ink-3))' }}> · {pool}'s pool</span> : null; })()}
          {updatedLabel && <span style={{ fontWeight: 600, color: 'var(--ink-4, var(--ink-3))' }}> · {updatedLabel}</span>}
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          {isFamily && !isPreview && (
            <button onClick={onOpenAccount} style={{
              border: '1px solid var(--border)', background: 'var(--surface)', borderRadius: 999,
              padding: '3px 10px', fontSize: 11, fontWeight: 700, cursor: 'pointer',
              color: d.upi_id ? 'var(--ink-2)' : 'var(--warn)',
              display: 'inline-flex', alignItems: 'center', gap: 4,
            }}>
              <Icon name="wallet" size={11} />
              {d.upi_id ? d.upi_id : 'Add payout UPI'}
            </button>
          )}
        </div>
      </div>

      {err && data && (
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, padding: '9px 12px', borderRadius: 'var(--r-sm)', background: 'var(--warn-soft)', color: 'var(--warn)', fontSize: 12, fontWeight: 700 }}>
          <div style={{ minWidth: 0 }}>
            <div>Could not refresh latest numbers — showing saved view.</div>
            {errInfo && <div style={{ fontSize: 11, fontWeight: 600, opacity: 0.85, marginTop: 2, wordBreak: 'break-word' }}>{errInfo}</div>}
          </div>
          {onRefresh && <button onClick={onRefresh} style={{ border: 'none', background: 'none', color: 'inherit', fontWeight: 800, textDecoration: 'underline', cursor: 'pointer', padding: 0, flexShrink: 0 }}>Retry</button>}
        </div>
      )}

      {pendingProfit !== 0 && (
        <Card pad={13} style={{ background: 'var(--warn-soft)', border: '1px solid var(--warn)', display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 0 }}>
            <Icon name="clock" size={17} color="var(--warn)" style={{ flexShrink: 0 }} />
            <div style={{ fontSize: 12.5, lineHeight: 1.4 }}>
              <strong style={{ color: 'var(--ink)' }}>Pending payout: {f(pendingProfit)}</strong>
              <div style={{ fontSize: 11.5, color: 'var(--ink-2)' }}>
                {isFamily
                  ? (d.upi_id ? `Settlement scheduled to ${d.upi_id}` : 'Set your UPI ID so the admin can pay via UPI')
                  : 'Pending settlement with the pool admin'}
              </div>
            </div>
          </div>
          {isFamily && !d.upi_id && !isPreview && onOpenAccount && (
            <Button variant="ghost" size="sm" onClick={onOpenAccount}>Add UPI ID</Button>
          )}
        </Card>
      )}

      {openIpos.length > 0 && (
        <Card pad={0}>
          <div style={{ padding: '14px 16px', borderBottom: '1px solid var(--border)', display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
            <div>
              <div style={{ fontSize: 14, fontWeight: 800, display: 'flex', alignItems: 'center', gap: 7 }}>
                Open &amp; Upcoming IPOs
                <Badge tone="brand" style={{ fontSize: 10 }}>{openIpos.length}</Badge>
              </div>
              <div style={{ fontSize: 11.5, color: 'var(--ink-3)', marginTop: 2 }}>Tap an open IPO to record or edit your PAN applications</div>
            </div>
          </div>
          <div style={{ display: 'flex', flexDirection: 'column' }}>
            {openIpos.map((oi, idx) => {
              const appliedCnt = oi.my_applied || 0;
              const totPans = oi.total_pans || 0;
              return (
                <div key={oi.id}
                  onClick={oi.can_apply && onOpenApply ? () => onOpenApply(oi) : undefined}
                  className={oi.can_apply ? 'ui-row-hover' : ''}
                  style={{
                    padding: '12px 16px',
                    borderTop: idx === 0 ? 'none' : '1px solid var(--border)',
                    display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12,
                    cursor: oi.can_apply ? 'pointer' : 'default',
                  }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 11, minWidth: 0 }}>
                    <IpoLogo ipo={{ hue: 220, logo: (oi.short || oi.name || '?').slice(0, 2).toUpperCase(), name: oi.name, short: oi.short }} size={36} />
                    <div style={{ minWidth: 0 }}>
                      <div style={{ fontSize: 13.5, fontWeight: 800, display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                        <span style={{ whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{oi.name}</span>
                        <Badge tone={oi.type === 'SME' ? 'sme' : 'mainboard'} style={{ fontSize: 10 }}>{oi.type}</Badge>
                      </div>
                      <div style={{ fontSize: 11.5, color: 'var(--ink-3)', marginTop: 2, display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                        {(oi.band_high || oi.band_low) ? <span>{fmtPriceBand(oi.band_low, oi.band_high)}</span> : null}
                        {oi.close_date && <span>· Closes {fmtShortDate(oi.close_date)}</span>}
                        {!oi.can_apply && oi.open_date && <span>· Opens {fmtShortDate(oi.open_date)}</span>}
                      </div>
                    </div>
                  </div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexShrink: 0 }}>
                    {oi.can_apply ? (
                      <>
                        <Badge tone={appliedCnt > 0 ? 'profit' : 'info'} style={{ fontSize: 10.5 }}>
                          {appliedCnt > 0 ? (isFamily ? `${appliedCnt}/${totPans} applied` : 'Applied') : 'Apply'}
                        </Badge>
                        <Icon name="chevR" size={14} color="var(--ink-3)" />
                      </>
                    ) : (
                      <Badge tone="neutral" style={{ fontSize: 10.5 }}>Upcoming</Badge>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </Card>
      )}

      {awaitingIpos.length > 0 && (
        <Card pad={0}>
          <div style={{ padding: '12px 16px', borderBottom: '1px solid var(--border)', display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
            <div>
              <div style={{ fontSize: 13.5, fontWeight: 800, display: 'flex', alignItems: 'center', gap: 7 }}>
                Awaiting allotment &amp; listing
                <Badge tone="info" style={{ fontSize: 10 }}>{awaitingIpos.length}</Badge>
              </div>
              <div style={{ fontSize: 11.5, color: 'var(--ink-3)', marginTop: 1 }}>Closed applications awaiting results · tap to view PANs</div>
            </div>
          </div>
          <div style={{ display: 'flex', flexDirection: 'column' }}>
            {awaitingIpos.map((ap, idx) => (
              <div key={ap.ipo_id} onClick={() => setSelectedIpo(ap)} className="ui-row-hover"
                style={{
                  padding: '11px 16px',
                  borderTop: idx === 0 ? 'none' : '1px solid var(--border)',
                  display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, cursor: 'pointer',
                }}>
                <div style={{ minWidth: 0 }}>
                  <div style={{ fontSize: 13, fontWeight: 800, display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                    <span>{ap.name}</span>
                    <Badge tone={ap.type === 'SME' ? 'sme' : 'mainboard'} style={{ fontSize: 10 }}>{ap.type}</Badge>
                  </div>
                  <div style={{ fontSize: 11.5, color: 'var(--ink-3)', marginTop: 2 }}>
                    {ap.applied} {ap.applied === 1 ? 'PAN' : 'PANs'} applied
                    {ap.allot_date && ` · Allot ${fmtShortDate(ap.allot_date)}`}
                    {ap.list_date && ` · List ${fmtShortDate(ap.list_date)}`}
                  </div>
                </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
                  <Badge tone="info" style={{ fontSize: 10 }}>Awaiting results</Badge>
                  <Icon name="chevR" size={14} color="var(--ink-3)" />
                </div>
              </div>
            ))}
          </div>
        </Card>
      )}

      {d.rank && d.total_members > 1 && (
        <Card pad={16} style={{
          display: 'flex', alignItems: 'center', gap: 12,
          background: d.rank === 1 ? 'var(--profit-soft)' : 'var(--surface)',
          border: d.rank === 1 ? '1px solid var(--profit)' : undefined,
        }}>
          <div style={{
            width: 40, height: 40, borderRadius: 12, flexShrink: 0, display: 'grid', placeItems: 'center',
            fontSize: 18, fontWeight: 800, background: d.rank === 1 ? 'var(--profit)' : 'var(--brand-tint)',
            color: d.rank === 1 ? '#fff' : 'var(--brand)',
          }}>
            {d.rank <= 3 ? '🏆' : '#' + d.rank}
          </div>
          <div style={{ minWidth: 0, flex: 1 }}>
            <div style={{ fontSize: 14.5, fontWeight: 800 }}>
              {d.rank === 1 ? "You're #1" : `Ranked #${d.rank}`} of {d.total_members} members
            </div>
            <div style={{ fontSize: 12, color: 'var(--ink-3)' }}>
              {d.rank === 1
                ? 'Leading the pool by total profit'
                : (d.next_rank_gap > 0 ? `${f(d.next_rank_gap, { compact: true })} behind #${d.rank - 1} · ` : '') + 'by total profit across the pool'}
            </div>
          </div>
        </Card>
      )}

      {fyList.length > 1 && (
        <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
          <span style={{ fontSize: 11.5, color: 'var(--ink-3)', fontWeight: 700, marginRight: 2 }}>Period:</span>
          {[['all', 'All-time'], ...fyList.map(fy => [fy, fy])].map(([key, label]) => {
            const active = activeFy === key;
            return (
              <button key={key} type="button" onClick={() => { setFyFilter(key); setShowAllIpos(false); setShowAllPayouts(false); }}
                style={{
                  border: '1px solid', borderColor: active ? 'var(--brand)' : 'var(--border)',
                  background: active ? 'var(--brand-tint)' : 'var(--surface)',
                  color: active ? 'var(--brand)' : 'var(--ink-2)',
                  borderRadius: 999, padding: '4px 11px', fontSize: 11.5, fontWeight: 700, cursor: 'pointer',
                }}>
                {label}
              </button>
            );
          })}
        </div>
      )}

      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
        {statItems.map((s, idx) => (
          <Stat key={s.key} label={s.label} value={s.value} tone={s.tone} sub={s.sub} wide={oddStats && idx === 0} />
        ))}
      </div>

      {(poolDelta != null || (bestIpo && (bestIpo.profit || 0) > 0)) && (
        <div style={{ display: 'grid', gridTemplateColumns: (poolDelta != null && bestIpo && bestIpo.profit > 0) ? '1fr 1fr' : '1fr', gap: 10 }}>
          {poolDelta != null && (
            <Card pad={14} style={{
              background: poolDelta > 0 ? 'var(--profit-soft)' : 'var(--surface)',
              border: poolDelta > 0 ? '1px solid var(--profit)' : undefined,
            }}>
              <div style={{ fontSize: 11.5, color: 'var(--ink-2)', fontWeight: 700 }}>Pooled vs going solo</div>
              <div className="num" style={{ fontSize: 18, fontWeight: 800, color: poolDelta >= 0 ? 'var(--profit)' : 'var(--loss)', marginTop: 3 }}>
                {poolDelta >= 0 ? '+' : ''}{f(poolDelta, { compact: true })} {poolDelta >= 0 ? 'gained' : 'shared'}
              </div>
              <div style={{ fontSize: 11, color: 'var(--ink-3)', marginTop: 2 }}>
                Solo on own allotments: {f(soloProfit, { compact: true })}
              </div>
            </Card>
          )}
          {bestIpo && (bestIpo.profit || 0) > 0 && (
            <Card pad={14} onClick={() => setSelectedIpo(bestIpo)} className="ui-row-hover" style={{ cursor: 'pointer' }}>
              <div style={{ fontSize: 11.5, color: 'var(--ink-3)', fontWeight: 700 }}>Best IPO win</div>
              <div className="num" style={{ fontSize: 18, fontWeight: 800, color: 'var(--profit)', marginTop: 3 }}>
                {f(bestIpo.profit, { compact: true })}
              </div>
              <div style={{ fontSize: 11.5, fontWeight: 700, color: 'var(--ink-2)', marginTop: 2 }}>
                {bestIpo.short} · {bestIpo.type} ›
              </div>
            </Card>
          )}
        </div>
      )}

      <MemberMonthlyChart months={monthlyData} f={f} />

      {(boardStats.length > 0 || (!isFyScoped && Array.isArray(d.cat_split) && d.cat_split.length > 0)) && (
        <Card pad={15}>
          <div style={{ fontSize: 13.5, fontWeight: 800, marginBottom: 10 }}>Profit breakdown</div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            {boardStats.length > 0 && (
              <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
                {boardStats.map(b => (
                  <div key={b.type} style={{ flex: '1 1 130px', padding: '9px 12px', borderRadius: 'var(--r-sm)', background: 'var(--surface-2)', border: '1px solid var(--border)' }}>
                    <div style={{ fontSize: 11, color: 'var(--ink-3)', fontWeight: 700 }}>{b.type} ({b.count} IPOs)</div>
                    <div className="num" style={{ fontSize: 15, fontWeight: 800, color: b.profit >= 0 ? 'var(--profit)' : 'var(--loss)', marginTop: 2 }}>
                      {f(b.profit, { compact: true })}
                    </div>
                  </div>
                ))}
              </div>
            )}
            {!isFyScoped && Array.isArray(d.cat_split) && d.cat_split.length > 0 && (() => {
              const maxCat = Math.max(1, ...d.cat_split.map(c => Math.abs(c.profit || 0)));
              return (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 7 }}>
                  {d.cat_split.map(c => (
                    <div key={c.category} style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                      <div style={{ width: 62, fontSize: 11.5, fontWeight: 700, color: 'var(--ink-2)' }}>{c.category}</div>
                      <div style={{ flex: 1, height: 7, borderRadius: 999, background: 'var(--surface-2)', overflow: 'hidden' }}>
                        <div style={{ width: `${Math.round(Math.abs(c.profit || 0) / maxCat * 100)}%`, height: '100%', background: (c.profit || 0) >= 0 ? 'var(--profit)' : 'var(--loss)', borderRadius: 999 }} />
                      </div>
                      <div className="num" style={{ width: 72, textAlign: 'right', fontSize: 12, fontWeight: 800, color: (c.profit || 0) >= 0 ? 'var(--profit)' : 'var(--loss)' }}>
                        {f(c.profit, { compact: true })}
                      </div>
                    </div>
                  ))}
                </div>
              );
            })()}
          </div>
        </Card>
      )}

      <Card pad={0}>
        <div style={{ padding: '14px 16px', borderBottom: '1px solid var(--border)' }}>
          <div style={{ fontSize: 14, fontWeight: 800 }}>{isFamily ? 'Your IPOs' : 'Your applications'}</div>
          <div style={{ fontSize: 11.5, color: 'var(--ink-3)', marginTop: 2 }}>
            {ipoFilter === 'impact' && inactiveCount > 0
              ? 'Showing IPOs with allotment or profit/loss · tap any row for details'
              : 'Tap any IPO to view PAN status, funding & individual profit'}
          </div>
          {(showIpoSearch || showIpoChips) && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8, marginTop: 11 }}>
              {showIpoSearch && (
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, border: '1px solid var(--border-strong)', borderRadius: 'var(--r-sm)', padding: '7px 10px', background: 'var(--surface-2)' }}>
                  <Icon name="search" size={14} color="var(--ink-3)" style={{ flexShrink: 0 }} />
                  <input value={ipoQuery} onChange={e => setIpoQuery(e.target.value)}
                    placeholder="Search IPO…" aria-label="Search IPOs"
                    style={{ border: 'none', outline: 'none', background: 'transparent', fontSize: 12.5, fontWeight: 600, color: 'var(--ink)', width: '100%' }} />
                  {ipoQuery && (
                    <button onClick={() => setIpoQuery('')} style={{ border: 'none', background: 'none', padding: 0, cursor: 'pointer', color: 'var(--ink-3)', display: 'grid', placeItems: 'center' }}>
                      <Icon name="x" size={13} />
                    </button>
                  )}
                </div>
              )}
              {showIpoChips && (
                <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                  {[
                    ['impact', `Allotted / P&L (${activeCount})`],
                    ...(inactiveCount > 0 ? [['none', `Not allotted (${inactiveCount})`], ['all', `All (${ipos.length})`]] : []),
                    ...(hasPendingSettle ? [['pending', 'Pending payout']] : []),
                    ...(hasPaidSettle ? [['paid', 'Paid']] : []),
                  ].map(([k, lbl]) => {
                    const active = ipoFilter === k;
                    return (
                      <button key={k} onClick={() => { setIpoFilter(k); setShowAllIpos(false); }} style={{
                        border: '1px solid', borderColor: active ? 'var(--brand)' : 'var(--border)',
                        background: active ? 'var(--brand-tint)' : 'var(--surface)',
                        color: active ? 'var(--brand)' : 'var(--ink-3)',
                        borderRadius: 999, padding: '3px 10px', fontSize: 11, fontWeight: 700, cursor: 'pointer',
                      }}>{lbl}</button>
                    );
                  })}
                </div>
              )}
            </div>
          )}
        </div>
        <div style={{ overflowX: 'auto' }}>
          <table style={{ width: '100%', borderCollapse: 'collapse' }}>
            <thead>
              <tr style={{ fontSize: 11, color: 'var(--ink-3)', textTransform: 'uppercase', letterSpacing: '.04em' }}>
                {cols.map(c => <SortTh key={c.key} col={c} sort={iposSort} onSort={onIposSort} className={c.cls || ''} style={{ padding: '10px 14px' }} />)}
              </tr>
            </thead>
            <tbody>
              {visibleIpos.map(p => {
                const isAppliedPending = p.settle_status === '-' && p.allot_state === 'pending';
                const st = isAppliedPending ? { label: 'Applied', tone: 'info' } : (SETTLE[p.settle_status] || SETTLE['-']);
                return (
                  <tr key={p.ipo_id} className="ui-row-hover" onClick={() => setSelectedIpo(p)} style={{ borderTop: '1px solid var(--border)', cursor: 'pointer' }}>
                    <td style={{ padding: '11px 14px' }}>
                      <div style={{ fontSize: 13, fontWeight: 700, display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                        <span style={{ textDecoration: 'underline', textDecorationColor: 'var(--border-strong)', textUnderlineOffset: 3 }}>{p.short}</span>
                        <span style={{ color: 'var(--ink-3)', fontSize: 11 }}>›</span>
                      </div>
                      <div style={{ fontSize: 11, color: 'var(--ink-3)' }}>
                        {p.type}
                        <span className="member-only-xs"> · {p.allotted > 0 ? `${p.allotted}/${p.applied} allotted` : `${p.applied} applied`}</span>
                      </div>
                    </td>
                    <td className="num member-hide-xs" style={{ padding: '11px 14px', textAlign: 'right', color: 'var(--ink-2)' }}>{p.applied}</td>
                    <td className="num member-hide-xs" style={{ padding: '11px 14px', textAlign: 'right', color: 'var(--ink-2)' }}>{p.allotted || '—'}</td>
                    <td className="num" style={{ padding: '11px 14px', textAlign: 'right', fontWeight: 700, color: p.profit > 0 ? 'var(--profit)' : p.profit < 0 ? 'var(--loss)' : 'var(--ink-3)' }}>{p.profit !== 0 ? f(p.profit, { compact: true }) : '—'}</td>
                    <td style={{ padding: '11px 14px', textAlign: 'right' }}><Badge tone={st.tone} style={{ fontSize: 10 }}>{st.label}</Badge></td>
                  </tr>
                );
              })}
              {visibleIpos.length === 0 && (
                <tr style={{ borderTop: '1px solid var(--border)' }}>
                  <td colSpan={cols.length} style={{ padding: '18px', textAlign: 'center', color: 'var(--ink-3)', fontSize: 13 }}>
                    {ipos.length === 0 ? 'No applications yet.' : (
                      <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 8 }}>
                        <span>{ipoFilter === 'impact' ? 'No allotted or profit/loss IPOs yet.' : 'No IPOs match this filter.'}</span>
                        {inactiveCount > 0 && ipoFilter !== 'all' && (
                          <Button variant="ghost" size="sm" onClick={() => { setIpoQuery(''); setShowAllIpos(false); setIpoFilter(qNorm ? 'all' : 'none'); }}>
                            {qNorm ? `Search all ${ipos.length} IPOs` : `Show ${inactiveCount} not-allotted IPO${inactiveCount === 1 ? '' : 's'}`}
                          </Button>
                        )}
                      </div>
                    )}
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
        {(hasMoreIpos || (showAllIpos && sortedIpos.length > 10 && !qNorm) || (ipoFilter === 'impact' && inactiveCount > 0 && !qNorm && visibleIpos.length > 0)) && (
          <div style={{ borderTop: '1px solid var(--border)', background: 'var(--surface-2)', display: 'flex', flexWrap: 'wrap' }}>
            {(hasMoreIpos || (showAllIpos && sortedIpos.length > 10 && !qNorm)) && (
              <button onClick={() => setShowAllIpos(v => !v)} style={{
                flex: 1, minWidth: 160, border: 'none', background: 'transparent',
                padding: '10px 14px', fontSize: 12, fontWeight: 700, color: 'var(--brand)', cursor: 'pointer', textAlign: 'center',
              }}>
                {showAllIpos ? 'Show top 10 ▴' : `Show all ${sortedIpos.length} IPOs ▾`}
              </button>
            )}
            {ipoFilter === 'impact' && inactiveCount > 0 && !qNorm && visibleIpos.length > 0 && (
              <button onClick={() => { setIpoFilter('none'); setShowAllIpos(false); }} style={{
                flex: 1, minWidth: 180, border: 'none',
                borderLeft: (hasMoreIpos || (showAllIpos && sortedIpos.length > 10 && !qNorm)) ? '1px solid var(--border)' : 'none',
                background: 'transparent', padding: '10px 14px', fontSize: 12, fontWeight: 700, color: 'var(--ink-3)',
                cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 6,
              }}>
                <span>{inactiveCount} not-allotted hidden</span>
                <span style={{ color: 'var(--brand)' }}>View ›</span>
              </button>
            )}
          </div>
        )}
      </Card>

      {payouts.length > 0 && (
        <Card pad={0}>
          <div style={{ padding: '14px 16px', borderBottom: '1px solid var(--border)', display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
            <div>
              <div style={{ fontSize: 14, fontWeight: 800 }}>Settlement payouts</div>
              <div style={{ fontSize: 11.5, color: 'var(--ink-3)', marginTop: 2 }}>
                {isFamily ? 'Category-wise payouts recorded for your family' : 'Your PAN share across settled IPOs'}
              </div>
            </div>
            {payouts.length > 6 && (
              <button onClick={() => setShowAllPayouts(v => !v)} style={{ border: 'none', background: 'none', color: 'var(--brand)', fontSize: 12, fontWeight: 700, cursor: 'pointer', padding: 0 }}>
                {showAllPayouts ? 'Show less' : `Show all (${payouts.length})`}
              </button>
            )}
          </div>
          <div style={{ display: 'flex', flexDirection: 'column' }}>
            {visiblePayouts.map((po, idx) => {
              const isPaid = po.status === 'paid';
              return (
                <div key={po.id || (po.ipo_id + '_' + po.category + '_' + idx)}
                  onClick={() => setSelectedIpo({ ipo_id: po.ipo_id, name: po.name, short: po.short, type: po.type })}
                  className="ui-row-hover"
                  style={{
                  padding: '11px 16px',
                  borderTop: idx === 0 ? 'none' : '1px solid var(--border)',
                  display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12,
                  cursor: 'pointer',
                }}>
                  <div style={{ minWidth: 0 }}>
                    <div style={{ fontSize: 13, fontWeight: 700, display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                      <span>{po.short || po.name}</span>
                      <Badge tone={po.category === 'SME' ? 'sme' : 'neutral'} style={{ fontSize: 10 }}>
                        {po.type === 'SME' && po.category === 'Retail' ? 'Individual' : po.category}
                      </Badge>
                      <span style={{ color: 'var(--ink-3)', fontSize: 11 }}>›</span>
                    </div>
                    <div style={{ fontSize: 11, color: 'var(--ink-3)', marginTop: 2 }}>
                      {isPaid && po.paid_date ? `Paid on ${fmtShortDate(po.paid_date)}` : isPaid ? 'Marked paid' : 'Pending transfer'}
                      {po.bonus ? ` · incl. ${f(po.bonus, { compact: true })} bonus` : ''}
                    </div>
                  </div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexShrink: 0 }}>
                    <span className="num" style={{ fontSize: 13.5, fontWeight: 800, color: po.amount > 0 ? 'var(--profit)' : po.amount < 0 ? 'var(--loss)' : 'var(--ink-2)' }}>
                      {f(po.amount, { compact: true })}
                    </span>
                    <Badge tone={isPaid ? 'profit' : 'warn'} style={{ fontSize: 10 }}>
                      {isPaid ? 'Paid' : 'Pending'}
                    </Badge>
                  </div>
                </div>
              );
            })}
          </div>
        </Card>
      )}

      {isFamily && familyPans && familyPans.length > 0 && (() => {
        const hasAnyBonus = familyPans.some(p => (p.bonus || 0) !== 0);
        const pansCols = [
          { key: 'holder',     label: 'Member',    align: 'left',  get: p => p.holder || '' },
          ...(hasAnyBonus ? [{ key: 'bonus', label: 'Bonus', align: 'right', get: p => p.bonus || 0, defDir: 'desc' }] : []),
          { key: 'total',      label: hasAnyBonus ? 'Total' : 'Profit', align: 'right', get: p => p.total || 0, defDir: 'desc' },
        ];
        const sortedPans = sortRows(familyPans, pansSort, pansCols);
        const copyFamily = () => {
          const lines = [
            `${d.name || session.name || 'Family'} · IPO Pool Summary`,
            ...sortedPans.map(p => `• ${p.holder} (${p.relation}): ${f(p.total || 0)}${p.bonus ? ` (incl. ${f(p.bonus)} bonus)` : ''}`),
            `Total: ${f(d.total_profit || 0)}`,
          ].join('\n');
          if (navigator.clipboard && navigator.clipboard.writeText) {
            navigator.clipboard.writeText(lines).then(() => {
              setCopiedFamily(true);
              setTimeout(() => setCopiedFamily(false), 2000);
            }).catch(() => {});
          }
        };
        return (
          <Card pad={0}>
            <div style={{ padding: '14px 16px', borderBottom: '1px solid var(--border)', display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
              <div>
                <div style={{ fontSize: 14, fontWeight: 800 }}>Individual profit</div>
                <div style={{ fontSize: 11.5, color: 'var(--ink-3)', marginTop: 2 }}>Each family PAN's own pool share{hasAnyBonus ? ' + allotted-PAN bonus' : ''}, all-time</div>
              </div>
              <button onClick={copyFamily} style={{
                border: '1px solid var(--border)', background: 'var(--surface-2)', borderRadius: 'var(--r-sm)',
                padding: '5px 10px', fontSize: 11.5, fontWeight: 700, cursor: 'pointer',
                color: copiedFamily ? 'var(--profit)' : 'var(--ink-2)', flexShrink: 0,
              }}>
                {copiedFamily ? 'Copied ✓' : 'Copy'}
              </button>
            </div>
            <div style={{ overflowX: 'auto' }}>
              <table style={{ width: '100%', borderCollapse: 'collapse', minWidth: 380 }}>
                <thead>
                  <tr style={{ fontSize: 11, color: 'var(--ink-3)', textTransform: 'uppercase', letterSpacing: '.04em' }}>
                    {pansCols.map(c => <SortTh key={c.key} col={c} sort={pansSort} onSort={onPansSort} style={{ padding: '10px 16px' }} />)}
                  </tr>
                </thead>
                <tbody>
                  {sortedPans.map(p => (
                    <tr key={p.pan_id} style={{ borderTop: '1px solid var(--border)' }}>
                      <td style={{ padding: '11px 16px' }}>
                        <div style={{ fontSize: 13, fontWeight: 700 }}>{p.holder}</div>
                        <div style={{ fontSize: 11, color: 'var(--ink-3)' }}>
                          {p.relation}
                          {p.applied != null && (
                            <span> · {p.allotted || 0}/{p.applied} allotted{p.applied > 0 ? ` (${Math.round(((p.allotted || 0) / p.applied) * 100)}%)` : ''}</span>
                          )}
                        </div>
                      </td>
                      {hasAnyBonus && (
                        <td className="num" style={{ padding: '11px 16px', textAlign: 'right', fontWeight: 700, color: 'var(--warn)' }}>{p.bonus ? f(p.bonus, { compact: true }) : '—'}</td>
                      )}
                      <td className="num" style={{ padding: '11px 16px', textAlign: 'right', fontWeight: 800, color: p.total > 0 ? 'var(--profit)' : p.total < 0 ? 'var(--loss)' : 'var(--ink-3)' }}>{p.total !== 0 ? f(p.total, { compact: true }) : '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </Card>
        );
      })()}

      {!isPreview && a2hs.visible && (
        <Card pad={14} style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, background: 'var(--surface-2)' }}>
          <div style={{ minWidth: 0 }}>
            <div style={{ fontSize: 13, fontWeight: 800 }}>Add IPO Pool to Home Screen</div>
            <div style={{ fontSize: 11.5, color: 'var(--ink-3)', marginTop: 2 }}>
              {a2hs.canPrompt
                ? 'Open your profits in one tap without searching for the link.'
                : 'In Safari, tap Share and choose "Add to Home Screen" for 1-tap access.'}
            </div>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
            {a2hs.canPrompt && <Button variant="primary" size="sm" onClick={a2hs.triggerInstall}>Install</Button>}
            <button onClick={a2hs.dismiss} aria-label="Dismiss" style={{ border: 'none', background: 'none', color: 'var(--ink-3)', cursor: 'pointer', padding: 4, display: 'grid', placeItems: 'center' }}>
              <Icon name="x" size={15} />
            </button>
          </div>
        </Card>
      )}

      {selectedIpo && (
        <MemberIpoDetailModal
          ipoRow={selectedIpo}
          session={session}
          api={memberApi}
          cacheRef={detailCacheRef}
          onClose={() => setSelectedIpo(null)} />
      )}
    </div>
  );
}

function MemberAccountModal({ session, data, onClose, onUpiUpdated, onLogoutAll }) {
  const isHead = !!(data ? data.is_head : session.isHead);
  const pans   = session.pans || [];
  const hasToken = !!(session && session.token);

  const [upi, setUpi] = useState(() => (data && data.upi_id) || '');
  const [upiSaving, setUpiSaving] = useState(false);
  const [upiMsg, setUpiMsg] = useState('');
  const [upiErr, setUpiErr] = useState('');

  const [oldPin, setOldPin] = useState('');
  const [newPin, setNewPin] = useState('');
  const [newPin2, setNewPin2] = useState('');
  const [showPins, setShowPins] = useState(false);
  const [pinSaving, setPinSaving] = useState(false);
  const [pinMsg, setPinMsg] = useState('');
  const [pinErr, setPinErr] = useState('');

  const [devBusy, setDevBusy] = useState(false);
  const [devMsg, setDevMsg] = useState('');
  const [devErr, setDevErr] = useState('');

  useEffect(() => {
    if (data && data.upi_id !== undefined) setUpi(data.upi_id || '');
  }, [data && data.upi_id]);

  useEffect(() => {
    const onKey = (e) => { if (e.key === 'Escape' && onClose) onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const onPinInput = (set) => (e) => { set(e.target.value.replace(/[^0-9]/g, '').slice(0, 6)); setPinErr(''); setPinMsg(''); };

  const saveUpi = async () => {
    if (upiSaving) return;
    const clean = upi.trim();
    if (clean && !/^[A-Za-z0-9.\-_]{2,256}@[A-Za-z0-9.\-_]{2,64}$/.test(clean)) {
      setUpiErr('Enter a valid UPI ID (e.g. name@okicici).');
      return;
    }
    setUpiSaving(true); setUpiErr(''); setUpiMsg('');
    try {
      const res = await window.MemberAPI.updateUpi(session, clean || null);
      const saved = (res && res.upi_id) || '';
      setUpi(saved);
      setUpiMsg(saved ? 'Payout UPI ID saved.' : 'Payout UPI ID cleared.');
      if (onUpiUpdated) onUpiUpdated(saved || null);
    } catch (e) {
      if (!e?.sessionExpired) setUpiErr(e.message || 'Could not save UPI ID.');
    }
    setUpiSaving(false);
  };

  const savePin = async () => {
    if (pinSaving) return;
    if (!/^[0-9]{4,6}$/.test(oldPin)) { setPinErr('Enter your current 4 to 6 digit PIN.'); return; }
    if (!/^[0-9]{4,6}$/.test(newPin)) { setPinErr('New PIN must be 4 to 6 digits.'); return; }
    if (newPin !== newPin2) { setPinErr("The new PINs don't match."); return; }
    if (newPin === oldPin) { setPinErr('Choose a different PIN than your current one.'); return; }
    setPinSaving(true); setPinErr(''); setPinMsg('');
    try {
      const res = await window.MemberAPI.changePin(session, oldPin, newPin);
      if (res && res.status === 'ok') {
        setOldPin(''); setNewPin(''); setNewPin2('');
        setPinMsg('PIN updated.');
      } else if (res && res.status === 'wrong_pin') {
        setOldPin('');
        setPinErr(`Current PIN is wrong. ${res.attempts_left} ${res.attempts_left === 1 ? 'try' : 'tries'} left before a 15-minute lock.`);
      } else if (res && res.status === 'locked') {
        const mins = Math.max(1, Math.ceil((res.retry_seconds || 900) / 60));
        setPinErr(`Too many wrong PINs. Try again in ${mins} minute${mins === 1 ? '' : 's'}, or ask the admin to reset it.`);
      } else {
        setPinErr('Could not update PIN.');
      }
    } catch (e) {
      if (!e?.sessionExpired) setPinErr(e.message || 'Could not update PIN.');
    }
    setPinSaving(false);
  };

  const revokeDevices = async (keepCurrent) => {
    if (devBusy) return;
    setDevBusy(true); setDevErr(''); setDevMsg('');
    try {
      const res = await window.MemberAPI.logoutAll(session, keepCurrent);
      if (!keepCurrent) {
        if (onLogoutAll) onLogoutAll();
        return;
      }
      const n = (res && res.revoked) || 0;
      setDevMsg(n > 0 ? `Signed out of ${n} other device${n === 1 ? '' : 's'}.` : 'No other active device sessions found.');
    } catch (e) {
      if (!e?.sessionExpired) setDevErr(e.message || 'Could not update sessions.');
    }
    setDevBusy(false);
  };

  const inputBox = { display: 'flex', alignItems: 'center', gap: 8, border: '1.5px solid var(--border-strong)', borderRadius: 'var(--r-sm)', padding: '9px 12px', background: 'var(--surface)' };

  return (
    <div className="modal-overlay" onClick={onClose} style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,.48)', zIndex: 70, display: 'grid', placeItems: 'center', padding: 16 }}>
      <div className="modal-card" onClick={e => e.stopPropagation()} style={{ background: 'var(--surface)', borderRadius: 'var(--r-lg)', width: '100%', maxWidth: 480, maxHeight: 'calc(100dvh - 32px)', display: 'flex', flexDirection: 'column', boxShadow: 'var(--sh-pop)', overflow: 'hidden', animation: 'popIn .22s cubic-bezier(.2,.7,.3,1)' }}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '16px 20px', borderBottom: '1px solid var(--border)', flexShrink: 0 }}>
          <div>
            <div style={{ fontSize: 15.5, fontWeight: 800 }}>Account &amp; Security</div>
            <div style={{ fontSize: 12, color: 'var(--ink-3)', marginTop: 2 }}>
              {session.holder || session.name} · {isHead ? 'Family head (all family PANs)' : 'Single PAN view'}
            </div>
          </div>
          <button onClick={onClose} aria-label="Close" style={{ width: 32, height: 32, borderRadius: 8, border: '1px solid var(--border)', background: 'var(--surface-2)', display: 'grid', placeItems: 'center', cursor: 'pointer', color: 'var(--ink-2)' }}>
            <Icon name="x" size={16} />
          </button>
        </div>

        <div style={{ padding: '16px 20px', overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 18 }}>
          {pans.length > 0 && (
            <div>
              <div style={{ fontSize: 11.5, fontWeight: 800, color: 'var(--ink-3)', textTransform: 'uppercase', letterSpacing: '.05em', marginBottom: 8 }}>
                Registered PAN{pans.length === 1 ? '' : 's'} ({pans.length})
              </div>
              <div style={{ border: '1px solid var(--border)', borderRadius: 'var(--r-md)', overflow: 'hidden' }}>
                {pans.map((p, idx) => (
                  <div key={p.id} style={{ padding: '9px 12px', borderTop: idx === 0 ? 'none' : '1px solid var(--border)', display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                    <div style={{ fontSize: 13, fontWeight: 700 }}>{p.holder} <span style={{ fontSize: 11.5, fontWeight: 600, color: 'var(--ink-3)' }}>· {p.relation}</span></div>
                    <span className="num" style={{ fontSize: 12, color: 'var(--ink-3)', letterSpacing: '.05em' }}>{p.pan_masked}</span>
                  </div>
                ))}
              </div>
            </div>
          )}

          {isHead && hasToken && (
            <div>
              <div style={{ fontSize: 11.5, fontWeight: 800, color: 'var(--ink-3)', textTransform: 'uppercase', letterSpacing: '.05em', marginBottom: 6 }}>
                Payout UPI ID
              </div>
              <div style={{ fontSize: 12, color: 'var(--ink-3)', marginBottom: 8 }}>
                Used by the admin to settle your family's profits via UPI.
              </div>
              <div style={{ display: 'flex', gap: 8 }}>
                <div style={{ ...inputBox, flex: 1 }}>
                  <Icon name="wallet" size={15} color="var(--ink-3)" style={{ flexShrink: 0 }} />
                  <input value={upi} onChange={e => { setUpi(e.target.value); setUpiErr(''); setUpiMsg(''); }}
                    onKeyDown={e => e.key === 'Enter' && saveUpi()}
                    placeholder="name@okicici" autoCapitalize="none" autoCorrect="off" spellCheck={false}
                    style={{ border: 'none', outline: 'none', background: 'transparent', fontSize: 13.5, fontWeight: 600, color: 'var(--ink)', width: '100%' }} />
                </div>
                <Button variant="primary" size="sm" onClick={saveUpi} disabled={upiSaving}>
                  {upiSaving ? 'Saving…' : 'Save'}
                </Button>
              </div>
              {upiErr && <div style={{ color: 'var(--loss)', fontSize: 12, fontWeight: 600, marginTop: 6 }}>{upiErr}</div>}
              {upiMsg && <div style={{ color: 'var(--profit)', fontSize: 12, fontWeight: 600, marginTop: 6 }}>{upiMsg}</div>}
            </div>
          )}

          {hasToken && (
            <div>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 8 }}>
                <span style={{ fontSize: 11.5, fontWeight: 800, color: 'var(--ink-3)', textTransform: 'uppercase', letterSpacing: '.05em' }}>Change PIN</span>
                <button onClick={() => setShowPins(v => !v)} style={{ border: 'none', background: 'none', color: 'var(--ink-3)', fontSize: 11.5, fontWeight: 700, cursor: 'pointer', display: 'inline-flex', alignItems: 'center', gap: 4, padding: 0 }}>
                  <Icon name={showPins ? 'eyeOff' : 'eye'} size={13} /> {showPins ? 'Hide' : 'Show'}
                </button>
              </div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                <div style={inputBox}>
                  <input value={oldPin} onChange={onPinInput(setOldPin)} type={showPins ? 'text' : 'password'} inputMode="numeric" maxLength={6}
                    placeholder="Current PIN" aria-label="Current PIN"
                    style={{ border: 'none', outline: 'none', background: 'transparent', fontSize: 14, fontWeight: 700, letterSpacing: '.18em', color: 'var(--ink)', width: '100%' }} />
                </div>
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
                  <div style={inputBox}>
                    <input value={newPin} onChange={onPinInput(setNewPin)} type={showPins ? 'text' : 'password'} inputMode="numeric" maxLength={6}
                      placeholder="New PIN" aria-label="New PIN"
                      style={{ border: 'none', outline: 'none', background: 'transparent', fontSize: 14, fontWeight: 700, letterSpacing: '.18em', color: 'var(--ink)', width: '100%' }} />
                  </div>
                  <div style={inputBox}>
                    <input value={newPin2} onChange={onPinInput(setNewPin2)} onKeyDown={e => e.key === 'Enter' && savePin()}
                      type={showPins ? 'text' : 'password'} inputMode="numeric" maxLength={6}
                      placeholder="Confirm PIN" aria-label="Confirm new PIN"
                      style={{ border: 'none', outline: 'none', background: 'transparent', fontSize: 14, fontWeight: 700, letterSpacing: '.18em', color: 'var(--ink)', width: '100%' }} />
                  </div>
                </div>
                {pinErr && <div style={{ color: 'var(--loss)', fontSize: 12, fontWeight: 600 }}>{pinErr}</div>}
                {pinMsg && <div style={{ color: 'var(--profit)', fontSize: 12, fontWeight: 600 }}>{pinMsg}</div>}
                <div>
                  <Button variant="ghost" size="sm" onClick={savePin} disabled={pinSaving}>
                    {pinSaving ? 'Updating PIN…' : 'Update PIN'}
                  </Button>
                </div>
              </div>
            </div>
          )}

          {hasToken && (
            <div style={{ borderTop: '1px solid var(--border)', paddingTop: 14 }}>
              <div style={{ fontSize: 11.5, fontWeight: 800, color: 'var(--ink-3)', textTransform: 'uppercase', letterSpacing: '.05em', marginBottom: 6 }}>
                Signed-in devices
              </div>
              <div style={{ fontSize: 12, color: 'var(--ink-3)', marginBottom: 10 }}>
                Your device stays signed in for 90 days. Sign out everywhere if you used a shared phone.
              </div>
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                <Button variant="ghost" size="sm" onClick={() => revokeDevices(true)} disabled={devBusy}>Sign out other devices</Button>
                <Button variant="ghost" size="sm" onClick={() => revokeDevices(false)} disabled={devBusy} style={{ color: 'var(--loss)' }}>Sign out all devices</Button>
              </div>
              {devErr && <div style={{ color: 'var(--loss)', fontSize: 12, fontWeight: 600, marginTop: 6 }}>{devErr}</div>}
              {devMsg && <div style={{ color: 'var(--profit)', fontSize: 12, fontWeight: 600, marginTop: 6 }}>{devMsg}</div>}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

const MEMBER_FUND_LABELS = { equal: 'Equal split', amount: 'By ₹ invested', percent: 'By % share', pans: 'By PAN count' };
const MEMBER_ALLOT_META = {
  allotted:     { label: 'Allotted',          tone: 'profit', icon: 'check' },
  not_allotted: { label: 'Not allotted',      tone: 'loss',   icon: 'x' },
  pending:      { label: 'Applied · Pending', tone: 'info',   icon: 'clock' },
};
const MEMBER_CAT_TONE = { SME: 'sme', Retail: 'neutral', sHNI: 'info', bHNI: 'warn' };

function MemberIpoDetailModal({ ipoRow, session, api, cacheRef, onClose }) {
  const memberApi = api || window.MemberAPI;
  const f = (n, o) => (window.fmtINR ? window.fmtINR(n, o) : '₹' + (n || 0));
  const ipoId = ipoRow.ipo_id;
  const cached = cacheRef && cacheRef.current ? cacheRef.current[ipoId] : null;
  const [detail,  setDetail]  = useState(cached || null);
  const [loading, setLoading] = useState(!cached);
  const [err,     setErr]     = useState('');
  const [errInfo, setErrInfo] = useState('');
  const [retrySeq, setRetrySeq] = useState(0);

  useEffect(() => {
    if (cached && retrySeq === 0) { setDetail(cached); setLoading(false); return; }
    let alive = true;
    setLoading(true); setErr(''); setErrInfo('');
    memberApi.ipoDetail(session, ipoId)
      .then(d => {
        if (!alive) return;
        if (cacheRef && cacheRef.current && d) cacheRef.current[ipoId] = d;
        setDetail(d);
        setLoading(false);
      })
      .catch(e => {
        if (!alive) return;
        console.error('[IPOPool] ipoDetail failed', e);
        if (window.memberFnMissing && window.memberFnMissing(e)) {
          setErr('Detailed breakdown is not enabled on the server yet (run migration 032).');
        } else if (!e?.sessionExpired) {
          setErr('Could not load details for this IPO. Please try again.');
          const info = [e && e.code, e && e.message, e && e.details].filter(Boolean).join(' · ');
          if (info) setErrInfo(info);
        }
        setLoading(false);
      });
    return () => { alive = false; };
  }, [ipoId, session.key, retrySeq]);

  useEffect(() => {
    const onKey = (e) => { if (e.key === 'Escape' && onClose) onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const ipo = (detail && detail.ipo) || { name: ipoRow.name || ipoRow.short, type: ipoRow.type, finalized: false };
  const isSME = ipo.type === 'SME';
  const catLabel = (c) => (isSME && c === 'Retail') ? 'Individual' : c;
  const ownApps = (detail && detail.own_apps) || [];
  const fundedApps = (detail && detail.funded_apps) || [];
  const finalized = !!(detail && detail.ipo && detail.ipo.finalized);

  const totalPool = ownApps.reduce((s, r) => s + (r.pool_share || 0), 0)
    + fundedApps.reduce((s, r) => s + (r.amount || 0), 0);
  const totalBonus = ownApps.reduce((s, r) => s + (r.bonus || 0), 0);
  const total = totalPool + totalBonus;

  return (
    <div className="modal-overlay" onClick={onClose} style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,.48)', zIndex: 70, display: 'grid', placeItems: 'center', padding: 16 }}>
      <div className="modal-card" onClick={e => e.stopPropagation()} style={{ background: 'var(--surface)', borderRadius: 'var(--r-lg)', width: '100%', maxWidth: 520, maxHeight: 'calc(100dvh - 32px)', display: 'flex', flexDirection: 'column', boxShadow: 'var(--sh-pop)', overflow: 'hidden', animation: 'popIn .22s cubic-bezier(.2,.7,.3,1)' }}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '16px 20px', borderBottom: '1px solid var(--border)', flexShrink: 0, gap: 12 }}>
          <div style={{ minWidth: 0 }}>
            <div style={{ fontSize: 15.5, fontWeight: 800, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
              {ipo.name || ipoRow.short}
            </div>
            <div style={{ fontSize: 12, color: 'var(--ink-3)', display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap', marginTop: 2 }}>
              <Badge tone={isSME ? 'sme' : 'mainboard'} style={{ fontSize: 10 }}>{ipo.type}</Badge>
              {(ipo.allot_date || ipo.list_date || ipo.close_date) && (
                <span>
                  {ipo.list_date ? `Listed ${fmtShortDate(ipo.list_date)}`
                    : ipo.allot_date ? `Allot ${fmtShortDate(ipo.allot_date)}`
                    : `Closes ${fmtShortDate(ipo.close_date)}`}
                </span>
              )}
              {detail && !finalized && (
                <Badge tone="warn" style={{ fontSize: 10 }}>
                  {ownApps.some(a => a.allot_status === 'allotted') || fundedApps.some(a => a.allot_status === 'allotted')
                    ? 'Awaiting finalize (estimate)'
                    : 'Awaiting results'}
                </Badge>
              )}
              {ipo.combo && (
                <Badge tone="brand" icon="pool" style={{ fontSize: 10 }}>
                  Combo: {(ipo.combo.ipos || []).map(x => x.short).join(' + ')}
                  {Array.isArray(ipo.combo.categories) && ipo.combo.categories.length ? ` (${ipo.combo.categories.join(', ')})` : ''}
                </Badge>
              )}
            </div>
          </div>
          <IconButton name="x" size={32} onClick={onClose} />
        </div>

        <div style={{ padding: '16px 20px 22px', overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 14, minHeight: 0 }}>
          {loading ? (
            <div style={{ padding: '26px 12px', textAlign: 'center', color: 'var(--ink-3)', fontSize: 13.5 }}>Loading IPO details…</div>
          ) : err ? (
            <div style={{ padding: '18px 12px', textAlign: 'center', display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 10 }}>
              <div style={{ color: 'var(--loss)', fontSize: 13, fontWeight: 600 }}>{err}</div>
              {errInfo && (
                <div style={{ fontSize: 11.5, color: 'var(--ink-3)', fontFamily: 'monospace', wordBreak: 'break-word', background: 'var(--surface-2)', padding: '6px 10px', borderRadius: 6, maxWidth: '100%' }}>
                  {errInfo}
                </div>
              )}
              <Button variant="ghost" size="sm" icon="refresh" onClick={() => setRetrySeq(n => n + 1)}>Retry</Button>
            </div>
          ) : (
            <>
              {/* Summary */}
              <div style={{ display: 'grid', gridTemplateColumns: totalBonus !== 0 ? 'repeat(3, 1fr)' : 'repeat(2, 1fr)', gap: 10 }}>
                <div style={{
                  padding: '11px 14px', borderRadius: 'var(--r-md)',
                  background: total > 0 ? 'var(--profit-soft)' : total < 0 ? 'var(--loss-soft)' : 'var(--surface-2)',
                  border: `1px solid ${total > 0 ? 'var(--profit)' : total < 0 ? 'var(--loss)' : 'var(--border)'}`,
                }}>
                  <div style={{ fontSize: 11, color: 'var(--ink-2)', fontWeight: 600 }}>{finalized ? 'Your profit' : 'Est. profit'}</div>
                  <div className="num" style={{ fontSize: 20, fontWeight: 800, color: total > 0 ? 'var(--profit)' : total < 0 ? 'var(--loss)' : 'var(--ink-3)', marginTop: 2 }}>
                    {total !== 0 || finalized ? f(total) : '—'}
                  </div>
                </div>
                <div style={{ padding: '11px 14px', borderRadius: 'var(--r-md)', background: 'var(--surface-2)', border: '1px solid var(--border)' }}>
                  <div style={{ fontSize: 11, color: 'var(--ink-3)', fontWeight: 600 }}>Pool share</div>
                  <div className="num" style={{ fontSize: 18, fontWeight: 800, marginTop: 2 }}>{totalPool !== 0 || finalized ? f(totalPool) : '—'}</div>
                </div>
                {totalBonus !== 0 && (
                  <div style={{ padding: '11px 14px', borderRadius: 'var(--r-md)', background: 'var(--warn-soft)', border: '1px solid var(--warn)' }}>
                    <div style={{ fontSize: 11, color: 'var(--warn)', fontWeight: 700 }}>Allotted bonus</div>
                    <div className="num" style={{ fontSize: 18, fontWeight: 800, color: 'var(--warn)', marginTop: 2 }}>+{f(totalBonus)}</div>
                  </div>
                )}
              </div>

              {/* Own PAN applications */}
              {ownApps.length > 0 && (
                <div style={{ border: '1px solid var(--border)', borderRadius: 'var(--r-md)', overflow: 'hidden' }}>
                  <div style={{ padding: '10px 14px', background: 'var(--surface-2)', borderBottom: '1px solid var(--border)', fontSize: 11.5, fontWeight: 800, color: 'var(--ink-2)', textTransform: 'uppercase', letterSpacing: '.04em' }}>
                    Your applications ({ownApps.length})
                  </div>
                  {ownApps.map((a, i) => {
                    const st = MEMBER_ALLOT_META[a.allot_status] || MEMBER_ALLOT_META.pending;
                    const amtShown = a.total !== 0 || finalized;
                    return (
                      <div key={a.app_id || a.pan_id} style={{ padding: '12px 14px', borderTop: i === 0 ? 'none' : '1px solid var(--border)' }}>
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 12 }}>
                          <div style={{ minWidth: 0, flex: 1 }}>
                            <div style={{ fontSize: 13.5, fontWeight: 700 }}>{a.holder}</div>
                            <div style={{ fontSize: 11.5, color: 'var(--ink-3)', display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap', marginTop: 3 }}>
                              {a.relation && <Badge tone="neutral" style={{ fontSize: 10 }}>{a.relation}</Badge>}
                              {a.pan_masked && <span className="num">{a.pan_masked}</span>}
                              <Badge tone={MEMBER_CAT_TONE[a.category] || 'neutral'} style={{ fontSize: 10 }}>{catLabel(a.category)}</Badge>
                              <span>{a.lots} lot{a.lots === 1 ? '' : 's'}</span>
                            </div>
                            <div style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap', marginTop: 6 }}>
                              <Badge tone={st.tone} icon={st.icon} style={{ fontSize: 10 }}>
                                {a.allot_status === 'allotted' && a.shares > 0
                                  ? `${st.label} · ${a.shares.toLocaleString('en-IN')} shares`
                                  : st.label}
                              </Badge>
                              {a.funding_mode && <Badge tone="brand" icon="groups" style={{ fontSize: 10 }}>Group-funded</Badge>}
                            </div>
                          </div>
                          <div style={{ textAlign: 'right', flexShrink: 0 }}>
                            <div className="num" style={{ fontSize: 15, fontWeight: 800, color: !amtShown ? 'var(--ink-3)' : a.total > 0 ? 'var(--profit)' : a.total < 0 ? 'var(--loss)' : 'var(--ink-3)' }}>
                              {amtShown ? `${!finalized ? '~' : ''}${f(a.total)}` : '—'}
                            </div>
                            {amtShown && a.bonus !== 0 && (
                              <div style={{ fontSize: 11, color: 'var(--ink-3)', marginTop: 2 }}>
                                {f(a.pool_share)} pool + <span style={{ color: 'var(--warn)', fontWeight: 700 }}>{f(a.bonus)} bonus</span>
                              </div>
                            )}
                          </div>
                        </div>
                        {a.funding_mode && a.funders && a.funders.length > 0 && (
                          <div style={{ marginTop: 8, padding: '7px 10px', borderRadius: 'var(--r-sm)', background: 'var(--surface-2)', fontSize: 11.5, color: 'var(--ink-2)', lineHeight: 1.5 }}>
                            <span style={{ fontWeight: 700, color: 'var(--brand)' }}>Split ({MEMBER_FUND_LABELS[a.funding_mode] || a.funding_mode})</span>
                            {': '}
                            {a.funders.map((fn, j) => (
                              <span key={j}>
                                {j > 0 ? ' · ' : ''}
                                <strong style={{ color: fn.is_holder ? 'var(--ink)' : 'var(--ink-2)' }}>{fn.holder}</strong>
                                {amtShown && <> <span className="num">({f(fn.amount)})</span></>}
                              </span>
                            ))}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}

              {/* Through funding (backed other PANs) */}
              {fundedApps.length > 0 && (
                <div style={{ border: '1px solid var(--border)', borderRadius: 'var(--r-md)', overflow: 'hidden' }}>
                  <div style={{ padding: '10px 14px', background: 'var(--surface-2)', borderBottom: '1px solid var(--border)', fontSize: 11.5, fontWeight: 800, color: 'var(--brand)', textTransform: 'uppercase', letterSpacing: '.04em' }}>
                    Through funding ({fundedApps.length})
                  </div>
                  {fundedApps.map((fa, i) => {
                    const st = MEMBER_ALLOT_META[fa.allot_status] || MEMBER_ALLOT_META.pending;
                    const amtShown = fa.amount !== 0 || finalized;
                    return (
                      <div key={fa.app_id + '-' + i} style={{ padding: '12px 14px', borderTop: i === 0 ? 'none' : '1px solid var(--border)', display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 12 }}>
                        <div style={{ minWidth: 0, flex: 1 }}>
                          <div style={{ fontSize: 13.5, fontWeight: 700 }}>
                            Funded {fa.holder}
                            {fa.holder_member && fa.holder_member !== fa.holder && (
                              <span style={{ fontWeight: 600, color: 'var(--ink-3)' }}> ({fa.holder_member})</span>
                            )}
                          </div>
                          <div style={{ fontSize: 11.5, color: 'var(--ink-3)', display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap', marginTop: 3 }}>
                            {fa.funder_holder && <span>Using {fa.funder_holder}</span>}
                            <Badge tone={MEMBER_CAT_TONE[fa.category] || 'neutral'} style={{ fontSize: 10 }}>{catLabel(fa.category)}</Badge>
                            <span>{MEMBER_FUND_LABELS[fa.funding_mode] || fa.funding_mode}</span>
                          </div>
                          <div style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap', marginTop: 6 }}>
                            <Badge tone="brand" icon="groups" style={{ fontSize: 10 }}>Through funding</Badge>
                            <Badge tone={st.tone} icon={st.icon} style={{ fontSize: 10 }}>
                              {fa.allot_status === 'allotted' && fa.shares > 0
                                ? `${st.label} · ${fa.shares.toLocaleString('en-IN')} shares`
                                : st.label}
                            </Badge>
                          </div>
                        </div>
                        <div className="num" style={{ fontSize: 15, fontWeight: 800, color: !amtShown ? 'var(--ink-3)' : fa.amount > 0 ? 'var(--profit)' : fa.amount < 0 ? 'var(--loss)' : 'var(--ink-3)', flexShrink: 0 }}>
                          {amtShown ? `${!finalized ? '~' : ''}${f(fa.amount)}` : '—'}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}

              {ownApps.length === 0 && fundedApps.length === 0 && (
                <div style={{ padding: 20, textAlign: 'center', color: 'var(--ink-3)', fontSize: 13 }}>
                  No application records found for this IPO.
                </div>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
}

function MemberLogin({ ipo, onLogin, expired, applyMode, onSwitchToAdmin }) {
  const [step,    setStep]    = useState('pan');   // 'pan' | 'create' (first login: choose a PIN) | 'enter'
  const [pan,     setPan]     = useState(() => {
    try { return localStorage.getItem(MEMBER_LAST_PAN_KEY) || ''; } catch (e) { return ''; }
  });
  const [pin,     setPin]     = useState('');
  const [pin2,    setPin2]    = useState('');
  const [showPin, setShowPin] = useState(false);
  const [loading, setLoading] = useState(false);
  const [err,     setErr]     = useState('');

  const clean = pan.trim().toUpperCase();
  const looksValid = /^[A-Z]{5}[0-9]{4}[A-Z]$/.test(clean);
  const pinOk = /^[0-9]{4,6}$/.test(pin);

  const finish = (res) => {
    try { localStorage.setItem(MEMBER_LAST_PAN_KEY, clean); } catch (e) {}
    // Token sessions don't keep the PAN on the device; the pre-028 fallback
    // has nothing else to identify the member with.
    const base = { memberId: res.member_id, name: res.name, holder: res.login_holder || '', isHead: !!res.is_head, pans: res.pans || [] };
    onLogin(res.token ? { ...base, token: res.token } : { ...base, loginPan: clean });
  };
  const lockedMsg = (res) => {
    const mins = Math.max(1, Math.ceil((res.retry_seconds || 900) / 60));
    return `Too many wrong PINs. Try again in ${mins} minute${mins === 1 ? '' : 's'}, or ask the admin to reset your PIN.`;
  };
  const backToPan = () => { setStep('pan'); setPin(''); setPin2(''); setErr(''); };

  const submit = async () => {
    if (loading) return;
    if (step === 'pan' && !clean) { setErr('Enter your PAN number.'); return; }
    if (step !== 'pan' && !pinOk) { setErr('Your PIN is 4 to 6 digits.'); return; }
    if (step === 'create' && pin !== pin2) { setErr("Those two PINs don't match."); return; }
    setLoading(true); setErr('');
    try {
      const res = step === 'pan'    ? await window.MemberAPI.login(clean)
                : step === 'create' ? await window.MemberAPI.login(clean, null, pin)
                :                     await window.MemberAPI.login(clean, pin);
      if (!res) {
        setStep('pan'); setPin(''); setPin2('');
        setErr("That PAN isn't registered in this pool. Ask the admin to add it.");
      } else if (res.status === 'ok') {
        finish(res);
        return;
      } else if (res.status === 'needs_pin_setup') {
        setStep('create'); setPin(''); setPin2('');
      } else if (res.status === 'needs_pin') {
        // Also where a 'create' lands if this PAN already has a PIN.
        if (step === 'create') setErr('This PAN already has a PIN. Enter it to continue.');
        setStep('enter'); setPin(''); setPin2('');
      } else if (res.status === 'wrong_pin') {
        setPin('');
        setErr(`Wrong PIN. ${res.attempts_left} ${res.attempts_left === 1 ? 'try' : 'tries'} left before a 15-minute lock.`);
      } else if (res.status === 'locked') {
        setPin('');
        setErr(lockedMsg(res));
      } else {
        setErr('Could not log you in. Try again.');
      }
    } catch (e) {
      setErr('Could not verify your details. Check your connection and try again.');
    }
    setLoading(false);
  };

  const boxSt = (on) => ({ display: 'flex', alignItems: 'center', gap: 10, border: '1.5px solid', borderColor: on ? 'var(--brand)' : 'var(--border-strong)', borderRadius: 'var(--r-md)', padding: '13px 15px', background: 'var(--surface)' });
  const pinInputSt = { border: 'none', outline: 'none', fontSize: 18, fontWeight: 700, letterSpacing: '.3em', width: '100%', background: 'transparent', color: 'var(--ink)' };
  const labelSt = { fontSize: 13, fontWeight: 700, color: 'var(--ink-2)', display: 'block', marginBottom: 8 };
  const onPin = (set) => (e) => { set(e.target.value.replace(/[^0-9]/g, '').slice(0, 6)); setErr(''); };

  return (
    <Card pad={26}>
      {ipo && (
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 18, paddingBottom: 16, borderBottom: '1px solid var(--border)' }}>
          <IpoLogo ipo={{ hue: 220, logo: (ipo.short || ipo.name || '?').slice(0, 2).toUpperCase() }} size={40} />
          <div style={{ minWidth: 0 }}>
            <div style={{ fontSize: 15, fontWeight: 800 }}>{ipo.name}</div>
            <div style={{ fontSize: 12, color: 'var(--ink-3)', display: 'flex', gap: 6, alignItems: 'center' }}>
              <Badge tone={ipo.type === 'SME' ? 'sme' : 'mainboard'}>{ipo.type}</Badge>
              {(ipo.band_high || ipo.band_low) ? <span>{fmtPriceBand(ipo.band_low, ipo.band_high)}</span> : null}
            </div>
          </div>
        </div>
      )}
      {expired && step === 'pan' && !err && (
        <div style={{ background: 'var(--surface-2)', border: '1px solid var(--border)', borderRadius: 'var(--r-sm)', padding: '9px 12px', fontSize: 12.5, fontWeight: 600, color: 'var(--ink-2)', marginBottom: 16 }}>
          Your login has ended. Please log in again.
        </div>
      )}

      {step === 'pan' && (
        <>
          <div style={{ fontSize: 18, fontWeight: 800, letterSpacing: '-.01em' }}>{applyMode ? 'Record your application' : 'See your profits'}</div>
          <div style={{ fontSize: 13.5, color: 'var(--ink-3)', margin: '4px 0 20px' }}>
            {applyMode
              ? 'Already applied in your Demat? Enter your PAN to fill in which of your family PANs applied.'
              : 'Enter your PAN to see your allotments, profits and pending settlements.'}
          </div>

          <label style={labelSt}>Your PAN number</label>
          <div style={{ ...boxSt(looksValid), marginBottom: err ? 10 : 20 }}>
            <Icon name="pan" size={16} color="var(--ink-2)" style={{ flexShrink: 0 }} />
            <input value={pan} onChange={e => { setPan(e.target.value); setErr(''); }}
              onKeyDown={e => e.key === 'Enter' && submit()}
              placeholder="ABCDE1234F" autoCapitalize="characters" autoCorrect="off" spellCheck={false} aria-label="PAN number"
              style={{ border: 'none', outline: 'none', fontSize: 15, fontWeight: 700, letterSpacing: '.06em', width: '100%', background: 'transparent', color: 'var(--ink)', textTransform: 'uppercase' }} />
            {pan && (
              <button onClick={() => { setPan(''); setErr(''); try { localStorage.removeItem(MEMBER_LAST_PAN_KEY); } catch (e) {} }}
                aria-label="Clear PAN" style={{ border: 'none', background: 'none', padding: 0, cursor: 'pointer', color: 'var(--ink-3)', display: 'grid', placeItems: 'center' }}>
                <Icon name="x" size={15} />
              </button>
            )}
          </div>
        </>
      )}

      {step !== 'pan' && (
        <>
          <button onClick={backToPan}
            style={{ border: 'none', background: 'none', padding: 0, marginBottom: 14, display: 'inline-flex', alignItems: 'center', gap: 5, color: 'var(--ink-3)', fontSize: 13, fontWeight: 700, cursor: 'pointer' }}>
            <Icon name="chevL" size={14} /> {clean}
          </button>
          <div style={{ fontSize: 18, fontWeight: 800, letterSpacing: '-.01em' }}>{step === 'create' ? 'Choose a PIN' : 'Enter your PIN'}</div>
          <div style={{ fontSize: 13.5, color: 'var(--ink-3)', margin: '4px 0 20px' }}>
            {step === 'create'
              ? "First time here with this PAN. Pick a 4 to 6 digit PIN — you'll need it on a new device. If you forget it, the admin can reset it."
              : 'The PIN you chose for this PAN. Forgotten it? Ask the admin to reset it.'}
          </div>

          <label style={labelSt}>{step === 'create' ? 'New PIN' : 'PIN'}</label>
          <div style={{ ...boxSt(pinOk), marginBottom: step === 'create' ? 14 : (err ? 10 : 20) }}>
            <Icon name="lock" size={16} color="var(--ink-2)" style={{ flexShrink: 0 }} />
            <input value={pin} onChange={onPin(setPin)} onKeyDown={e => e.key === 'Enter' && submit()} autoFocus
              type={showPin ? 'text' : 'password'} inputMode="numeric" autoComplete={step === 'create' ? 'new-password' : 'current-password'} maxLength={6} aria-label={step === 'create' ? 'New PIN' : 'PIN'}
              placeholder="••••" style={pinInputSt} />
            <button onClick={() => setShowPin(v => !v)} aria-label={showPin ? 'Hide PIN' : 'Show PIN'}
              style={{ border: 'none', background: 'none', padding: 0, cursor: 'pointer', color: 'var(--ink-3)', display: 'grid', placeItems: 'center' }}>
              <Icon name={showPin ? 'eyeOff' : 'eye'} size={16} />
            </button>
          </div>
          {step === 'create' && (
            <>
              <label style={labelSt}>Confirm PIN</label>
              <div style={{ ...boxSt(pinOk && pin === pin2), marginBottom: err ? 10 : 20 }}>
                <Icon name="lock" size={16} color="var(--ink-2)" style={{ flexShrink: 0 }} />
                <input value={pin2} onChange={onPin(setPin2)} onKeyDown={e => e.key === 'Enter' && submit()}
                  type={showPin ? 'text' : 'password'} inputMode="numeric" autoComplete="new-password" maxLength={6} aria-label="Confirm PIN"
                  placeholder="••••" style={pinInputSt} />
              </div>
            </>
          )}
        </>
      )}

      {err && <div style={{ color: 'var(--loss)', fontSize: 13, fontWeight: 600, marginBottom: 12 }}>{err}</div>}

      <Button variant="primary" size="lg" full onClick={submit} iconRight={loading ? undefined : 'chevR'}
        style={{ opacity: loading ? .7 : 1, pointerEvents: loading ? 'none' : 'auto' }}>
        {loading ? 'Checking…' : step === 'create' ? 'Set PIN and continue' : 'Continue'}
      </Button>
      <div style={{ fontSize: 11.5, color: 'var(--ink-4, var(--ink-3))', textAlign: 'center', marginTop: 14 }}>
        {step === 'pan' ? 'Only PANs the admin has registered can log in.' : 'You stay logged in on this device until you log out.'}
      </div>
      {onSwitchToAdmin && (
        <div style={{ textAlign: 'center', marginTop: 10 }}>
          <button onClick={onSwitchToAdmin} style={{ border: 'none', background: 'none', color: 'var(--ink-3)', fontSize: 12, fontWeight: 700, cursor: 'pointer', textDecoration: 'underline', textUnderlineOffset: 3 }}>
            Are you the pool admin? Sign in here
          </button>
        </div>
      )}
    </Card>
  );
}

function hydrateApplyRow(a, isSME) {
  const smeMax = window.SME_INDIVIDUAL_MAX_LOTS || SME_INDIVIDUAL_MAX_LOTS_FALLBACK;
  const rawMode = a && a.funding_mode;
  const mode = (rawMode === 'equal' || rawMode === 'amount' || rawMode === 'percent') ? rawMode : (rawMode === 'pans' ? 'equal' : 'off');
  let holderAmount = '';
  const funders = [];
  if (mode !== 'off' && Array.isArray(a && a.contributors)) {
    a.contributors.forEach(c => {
      if (c.pan_id && c.pan_id === a.pan_id) {
        holderAmount = c.amount != null ? String(c.amount) : '';
      } else if (c.member_id || c.pan_id) {
        funders.push({
          panId: c.pan_id || null,
          memberId: c.member_id || null,
          memberName: c.member_name || c.holder || 'Member',
          amount: c.amount != null ? String(c.amount) : '',
        });
      }
    });
  }
  return {
    on: true,
    category: (a && a.category) || 'Retail',
    lots: (a && a.lots) || (isSME ? smeMax : 1),
    fundingMode: mode,
    holderAmount,
    funders,
    funderQuery: '',
  };
}

function MemberApply({ ipo, ipoId, session, appsPromise, gridPromise, membersPromise, onSubmitted, onDoneBack }) {
  const isSME = ipo && ipo.type === 'SME';
  const pans  = session.pans || [];
  const f = (n, o) => (window.fmtINR ? window.fmtINR(n, o) : '₹' + (n || 0));

  // Shares per lot, and one lot's rupee value, used to show share counts and the
  // per-category default lots. Fall back to lot_size × cut-off price if lot_value
  // wasn't captured on the IPO.
  const lotSize  = Number(ipo && ipo.lot_size)  || 0;
  const lotValue = Number(ipo && ipo.lot_value) || (lotSize * (Number(ipo && ipo.band_high) || 0)) || 0;

  // Per-PAN application state: { [panId]: { on, category, lots, fundingMode, holderAmount, funders } }
  const defaultRow = () => {
    const smeMax = window.SME_INDIVIDUAL_MAX_LOTS || SME_INDIVIDUAL_MAX_LOTS_FALLBACK;
    return { on: false, category: 'Retail', lots: isSME ? smeMax : 1, fundingMode: 'off', holderAmount: '', funders: [], funderQuery: '' };
  };
  const [rows, setRows] = useState(() => {
    const init = {};
    pans.forEach(p => { init[p.id] = defaultRow(); });
    return init;
  });
  const [appliedIds, setAppliedIds] = useState({});   // { [panId]: allot_status } — already-applied PANs
  const [existingApps, setExistingApps] = useState(null);
  const [poolMembers, setPoolMembers] = useState([]);
  const [loading, setLoading] = useState(true);
  const [saving,  setSaving]  = useState(false);
  const [err,     setErr]     = useState('');
  const [done,    setDone]    = useState(null);   // { count, updated } after success

  useEffect(() => {
    if (!session || !session.token || !window.MemberAPI || !window.MemberAPI.poolMembers) return;
    let alive = true;
    const req = membersPromise || window.MemberAPI.poolMembers(session);
    req.then(list => { if (alive && Array.isArray(list)) setPoolMembers(list); }).catch(() => {});
    return () => { alive = false; };
  }, [session && session.key, membersPromise]);

  // Load the member's existing applications for this IPO, so re-opening the link
  // edits the current application instead of starting blank.
  useEffect(() => {
    const targetIpoId = (ipo && ipo.id) || ipoId;
    if (!targetIpoId) { setLoading(false); return; }
    let alive = true;
    const req = appsPromise || window.MemberAPI.myIpoApplications(session, targetIpoId);
    req.then(existing => {
        if (!alive) return;
        const list = existing || [];
        const applied = {};
        const byPan = {};
        list.forEach(a => {
          applied[a.pan_id] = a.allot_status || 'pending';
          byPan[a.pan_id] = a;
        });
        setAppliedIds(applied);
        setExistingApps(byPan);
        setRows(prev => {
          const next = { ...prev };
          list.forEach(a => {
            next[a.pan_id] = hydrateApplyRow(a, isSME);
          });
          return next;
        });
        setLoading(false);
      })
      .catch(() => { if (alive) setLoading(false); });
    return () => { alive = false; };
  }, [ipo && ipo.id, ipoId, session.key, appsPromise]);

  // If session.pans refreshes in the background (adding a new family PAN like
  // Spouse), initialize rows for the newly arrived PANs and apply any saved
  // application for them without disturbing user edits on existing PANs.
  const pansSig = pans.map(p => p.id).join(',');
  useEffect(() => {
    setRows(prev => {
      let dirty = false;
      const next = { ...prev };
      pans.forEach(p => {
        if (!next[p.id]) {
          dirty = true;
          const savedApp = existingApps && existingApps[p.id];
          next[p.id] = savedApp ? hydrateApplyRow(savedApp, isSME) : defaultRow();
        }
      });
      return dirty ? next : prev;
    });
  }, [pansSig, existingApps, isSME]);

  const setRow = (id, patch) => setRows(prev => ({ ...prev, [id]: { ...prev[id], ...patch } }));
  const addFunderToRow = (panId, member) => setRows(prev => {
    const cur = prev[panId] || defaultRow();
    const list = cur.funders || [];
    if (list.some(x => x.memberId === member.id && !x.panId)) return prev;
    return {
      ...prev,
      [panId]: { ...cur, funderQuery: '', funders: [...list, { panId: null, memberId: member.id, memberName: member.name, amount: '' }] },
    };
  });
  const removeFunderFromRow = (panId, idx) => setRows(prev => {
    const cur = prev[panId] || defaultRow();
    return { ...prev, [panId]: { ...cur, funders: (cur.funders || []).filter((_, i) => i !== idx) } };
  });
  const setFunderAmount = (panId, idx, val) => setRows(prev => {
    const cur = prev[panId] || defaultRow();
    return { ...prev, [panId]: { ...cur, funders: (cur.funders || []).map((x, i) => i === idx ? { ...x, amount: val } : x) } };
  });

  const selected    = pans.filter(p => rows[p.id] && rows[p.id].on);
  const hasExisting = Object.keys(appliedIds).length > 0;
  const isClosed = ipo && ipo.close_date && new Date(ipo.close_date) < new Date(new Date().toDateString());

  const submit = async () => {
    if (!selected.length) { setErr('Select at least one PAN that applied.'); return; }
    for (const p of selected) {
      const r = rows[p.id] || {};
      const fm = r.fundingMode || 'off';
      if (fm !== 'off') {
        const list = r.funders || [];
        if (!list.length) { setErr(`Add at least one funding member for ${p.holder}, or switch Funding back to Self.`); return; }
        const hAmt = parseFloat(r.holderAmount) || 0;
        const sumAmt = hAmt + list.reduce((s, fn) => s + (parseFloat(fn.amount) || 0), 0);
        if (fm === 'percent' && Math.round(sumAmt) !== 100) {
          setErr(`Percentages for ${p.holder} must total 100% (currently ${Math.round(sumAmt)}%).`);
          return;
        }
        if (fm === 'amount' && sumAmt <= 0) {
          setErr(`Enter contribution amounts (₹) for ${p.holder}, or pick Equal split.`);
          return;
        }
      }
    }
    setSaving(true); setErr('');
    try {
      const payload = selected.map(p => {
        const r = rows[p.id] || {};
        const fm = r.fundingMode && r.fundingMode !== 'off' ? r.fundingMode : null;
        const prop = fm === 'amount' || fm === 'percent';
        const contributors = fm ? [
          { member_id: session.memberId, pan_id: p.id, amount: prop && r.holderAmount !== '' ? parseFloat(r.holderAmount) : null },
          ...(r.funders || []).map(fn => ({
            pan_id: fn.panId || null,
            member_id: fn.memberId || null,
            amount: prop && fn.amount !== '' ? parseFloat(fn.amount) : null,
          })),
        ] : [];
        return {
          pan_id: p.id,
          category: r.category,
          lots: Math.max(1, parseInt(r.lots, 10) || 1),
          funding_mode: fm,
          contributors,
        };
      });
      const res = await window.MemberAPI.submitApplications(session, ipo.id, payload);
      setDone({ count: (res && res.count) || payload.length, updated: hasExisting });
      if (onSubmitted) onSubmitted();
    } catch (e) {
      setErr(e.message || 'Could not save your application. Please try again.');
    }
    setSaving(false);
  };

  if (loading) return <Card pad={28} style={{ textAlign: 'center', color: 'var(--ink-3)', fontSize: 13.5 }}>Loading…</Card>;

  // Nothing was ever saved and the window is closed -- no application to show
  // read-only, so there's nothing worth rendering the (empty) form for.
  if (isClosed && !hasExisting) {
    return (
      <Card pad={28} style={{ textAlign: 'center', display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 12 }}>
        <div style={{ width: 52, height: 52, borderRadius: 14, background: 'var(--warn-soft)', color: 'var(--warn)', display: 'grid', placeItems: 'center' }}>
          <Icon name="lock" size={24} />
        </div>
        <div style={{ fontSize: 17, fontWeight: 800 }}>Applications closed</div>
        <div style={{ fontSize: 13.5, color: 'var(--ink-3)', maxWidth: 340, lineHeight: 1.6 }}>
          {ipo.name} stopped accepting applications on <strong>{new Date(ipo.close_date).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' })}</strong>. Contact the admin if you still need to apply.
        </div>
      </Card>
    );
  }

  if (done) {
    return (
      <Card pad={28} style={{ textAlign: 'center', display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 12 }}>
        <div style={{ width: 52, height: 52, borderRadius: 14, background: 'var(--profit-soft)', color: 'var(--profit)', display: 'grid', placeItems: 'center' }}>
          <Icon name="check" size={26} />
        </div>
        <div style={{ fontSize: 17, fontWeight: 800 }}>{done.updated ? 'Application updated' : 'Application recorded'}</div>
        <div style={{ fontSize: 13.5, color: 'var(--ink-3)', maxWidth: 340, lineHeight: 1.6 }}>
          {done.updated ? 'Updated' : 'Saved'} <strong>{done.count} PAN{done.count === 1 ? '' : 's'}</strong> for <strong>{ipo.name}</strong>.
          The admin will update allotment results after listing.
        </div>
        <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', justifyContent: 'center' }}>
          {onDoneBack && <Button variant="primary" onClick={onDoneBack}>Back to My profits</Button>}
          <Button variant="ghost" onClick={() => setDone(null)}>Edit my application</Button>
        </div>
      </Card>
    );
  }

  return (
    <>
    <Card pad={0}>
      <div style={{ padding: '18px 20px', borderBottom: '1px solid var(--border)' }}>
        <div style={{ fontSize: 12.5, color: 'var(--ink-3)', fontWeight: 700 }}>
          Signed in as {session.holder || session.name}
          {session.holder && session.name && session.name !== session.holder && <span style={{ fontWeight: 600, color: 'var(--ink-4, var(--ink-3))' }}> · {session.name}'s pool</span>}
        </div>
        <div style={{ fontSize: 16, fontWeight: 800, marginTop: 2 }}>{ipo ? ipo.name : 'Apply'}</div>
        <div style={{ fontSize: 12.5, color: 'var(--ink-3)', marginTop: 3 }}>
          {isClosed
            ? <>Applications closed on <strong>{new Date(ipo.close_date).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' })}</strong> — your saved application below is read-only.</>
            : hasExisting
              ? 'Your saved application is loaded below — adjust and update.'
              : 'Tick the PANs that applied, pick a category and the number of lots.'}
        </div>
        {!isClosed && lotValue > 0 && (
          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginTop: 10 }}>
            {MEMBER_CATS.map(c => {
              // SME's Individual bucket is a fixed 2 lots (SEBI, since 1 Jul
              // 2025), not a 1-lot floor with no ceiling like Mainboard Retail —
              // show the real application size, not a misleading "1 lot".
              const smeMax = window.SME_INDIVIDUAL_MAX_LOTS || SME_INDIVIDUAL_MAX_LOTS_FALLBACK;
              const isSmeRetail = isSME && c === 'Retail';
              const m = isSmeRetail ? smeMax : memberCatMinLots(c, lotValue, isSME);
              const label = isSmeRetail ? 'Individual' : c;
              return (
                <span key={c} style={{ fontSize: 11, fontWeight: 700, background: 'var(--surface-2)', border: '1px solid var(--border)', borderRadius: 999, padding: '3px 10px', color: 'var(--ink-2)' }}>
                  {label} · {isSmeRetail ? `${m} lots` : `${m} lot${m === 1 ? '' : 's'}`}
                  <span style={{ color: 'var(--ink-3)', fontWeight: 600 }}> · {(m * lotSize).toLocaleString('en-IN')} sh</span>
                </span>
              );
            })}
          </div>
        )}
      </div>

      <div style={{ display: 'flex', flexDirection: 'column' }}>
        {pans.length === 0 && (
          <div style={{ padding: '22px 20px', textAlign: 'center', color: 'var(--ink-3)', fontSize: 13 }}>
            No PANs are registered under your name yet. Ask the admin to add them.
          </div>
        )}
        {Object.keys(appliedIds).some(id => !pans.some(p => p.id === id)) && (
          <div style={{ padding: '10px 20px', background: 'var(--warn-soft)', borderTop: '1px solid var(--border)', fontSize: 12.5, color: 'var(--ink-2)', fontWeight: 600 }}>
            Another family PAN has applied on this IPO but isn't in this device's saved login yet — tap <strong>Log out</strong> and sign in again if it doesn't appear automatically.
          </div>
        )}
        {/* Closed: only the PANs that actually applied are worth showing —
            nothing else can be added now, so an unchecked row is just noise. */}
        {(isClosed ? pans.filter(p => appliedIds[p.id]) : pans).map(p => {
          const r = rows[p.id] || {};
          return (
            <div key={p.id} style={{ padding: '13px 20px', borderTop: '1px solid var(--border)', background: r.on ? 'var(--brand-tint)' : 'transparent' }}>
              <label style={{ display: 'flex', alignItems: 'center', gap: 11, cursor: isClosed ? 'default' : 'pointer' }}>
                <input type="checkbox" checked={!!r.on} disabled={isClosed}
                  onChange={e => setRow(p.id, { on: e.target.checked })}
                  style={{ width: 18, height: 18, accentColor: 'var(--brand)', flexShrink: 0 }} />
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div style={{ fontSize: 14, fontWeight: 700 }}>{p.holder}</div>
                  <div style={{ fontSize: 11.5, color: 'var(--ink-3)' }}>
                    <Badge tone="neutral" style={{ fontSize: 10 }}>{p.relation}</Badge>
                    <span className="num" style={{ marginLeft: 8, letterSpacing: '.06em' }}>{p.pan_masked}</span>
                    {appliedIds[p.id] && (
                      <Badge tone={appliedIds[p.id] === 'allotted' ? 'profit' : 'info'} style={{ fontSize: 10, marginLeft: 8 }}>
                        {appliedIds[p.id] === 'allotted' ? 'Allotted' : 'Applied'}
                      </Badge>
                    )}
                  </div>
                </div>
              </label>

              {r.on && (() => {
                const lots   = Math.max(1, parseInt(r.lots, 10) || 1);
                const shares = lots * lotSize;
                const amount = lots * lotValue;
                return (
                <>
                <div style={{ display: 'flex', gap: 10, marginTop: 11, marginLeft: 29, flexWrap: 'wrap', alignItems: 'center' }}>
                  {(() => {
                    const smeMax = window.SME_INDIVIDUAL_MAX_LOTS || SME_INDIVIDUAL_MAX_LOTS_FALLBACK;
                    const defaultLots = (cat) => (isSME && cat === 'Retail') ? smeMax : memberCatMinLots(cat, lotValue, isSME);
                    // A saved application from before this app split SME into
                    // Retail/sHNI/bHNI may still carry the old 'SME' category —
                    // keep it selectable rather than silently reassigning it.
                    const options = MEMBER_CATS.includes(r.category) ? MEMBER_CATS : [...MEMBER_CATS, r.category];
                    return (
                      <select value={r.category} disabled={isClosed}
                        onChange={e => { const cat = e.target.value; setRow(p.id, { category: cat, lots: defaultLots(cat) }); }}
                        style={{ border: '1px solid var(--border-strong)', borderRadius: 'var(--r-sm)', padding: '7px 10px', fontSize: 13, fontWeight: 600, background: 'var(--surface)', color: 'var(--ink)', opacity: isClosed ? .75 : 1, cursor: isClosed ? 'default' : 'pointer' }}>
                        {options.map(c => {
                          if (c === 'SME') return <option key={c} value={c}>SME (legacy)</option>;
                          const isSmeRetail = isSME && c === 'Retail';
                          const m = isSmeRetail ? smeMax : memberCatMinLots(c, lotValue, isSME);
                          const label = isSmeRetail ? 'Individual' : c;
                          const hint  = isSmeRetail ? ' · ' + m + ' lots (fixed)' : (m > 1 ? ' · min ' + m + ' lots' : '');
                          return <option key={c} value={c}>{label}{hint}</option>;
                        })}
                      </select>
                    );
                  })()}
                  <div style={{ display: 'flex', alignItems: 'center', gap: 7 }}>
                    <span style={{ fontSize: 12.5, color: 'var(--ink-3)', fontWeight: 600 }}>Lots</span>
                    <input type="number" min="1" value={r.lots} disabled={isClosed}
                      onChange={e => setRow(p.id, { lots: e.target.value })}
                      style={{ width: 64, border: '1px solid var(--border-strong)', borderRadius: 'var(--r-sm)', padding: '7px 10px', fontSize: 13, fontWeight: 700, background: 'var(--surface)', color: 'var(--ink)', opacity: isClosed ? .75 : 1 }} />
                  </div>
                  {lotSize > 0 && (
                    <span style={{ fontSize: 12.5, color: 'var(--ink-3)', fontWeight: 600 }}>
                      = <strong style={{ color: 'var(--ink-2)' }}>{shares.toLocaleString('en-IN')}</strong> shares
                      {amount > 0 && <span> · {f(amount, { compact: true })}</span>}
                    </span>
                  )}
                </div>
                {(() => {
                  const fm = r.fundingMode || 'off';
                  const funders = r.funders || [];
                  const fq = String(r.funderQuery || '').trim().toLowerCase();
                  const pickedIds = new Set(funders.map(x => x.memberId).filter(Boolean));
                  if (session.memberId) pickedIds.add(session.memberId);
                  const availMembers = (poolMembers || []).filter(m =>
                    !pickedIds.has(m.id) && (!fq || String(m.name || '').toLowerCase().includes(fq))
                  );
                  const prop = fm === 'amount' || fm === 'percent';
                  const totalWeight = (parseFloat(r.holderAmount) || 0) + funders.reduce((s, fn) => s + (parseFloat(fn.amount) || 0), 0);
                  const MODE_LABELS = [['off', 'Self-funded'], ['equal', 'Equal'], ['amount', 'By ₹'], ['percent', 'By %']];
                  if (isClosed && fm === 'off') return null;
                  return (
                    <div style={{ marginTop: 10, marginLeft: 29, paddingTop: 9, borderTop: '1px dashed var(--border)' }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                        <span style={{ fontSize: 11.5, color: 'var(--ink-3)', fontWeight: 700 }}>Funding:</span>
                        {MODE_LABELS.map(([key, label]) => {
                          const active = fm === key;
                          return (
                            <button key={key} type="button" disabled={isClosed}
                              onClick={() => setRow(p.id, { fundingMode: key })}
                              style={{
                                border: '1px solid',
                                borderColor: active ? 'var(--brand)' : 'var(--border)',
                                background: active ? 'var(--brand-tint)' : 'var(--surface)',
                                color: active ? 'var(--brand)' : 'var(--ink-2)',
                                fontSize: 11.5, fontWeight: 700, padding: '3px 9px', borderRadius: 999,
                                cursor: isClosed ? 'default' : 'pointer', opacity: isClosed && !active ? .5 : 1,
                              }}>
                              {label}
                            </button>
                          );
                        })}
                      </div>

                      {fm !== 'off' && (
                        <div style={{ marginTop: 8, padding: '10px 12px', borderRadius: 'var(--r-md)', background: 'var(--surface)', border: '1px solid var(--border)', display: 'flex', flexDirection: 'column', gap: 7 }}>
                          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                            <div style={{ flex: 1, fontSize: 12.5, fontWeight: 700 }}>
                              {p.holder} <span style={{ fontSize: 11, fontWeight: 600, color: 'var(--ink-3)' }}>(Holder PAN)</span>
                            </div>
                            {prop && (
                              <input type="number" min="0" step="any" disabled={isClosed}
                                aria-label={`Holder contribution for ${p.holder}`}
                                value={r.holderAmount || ''} onChange={e => setRow(p.id, { holderAmount: e.target.value })}
                                placeholder={fm === 'percent' ? '%' : '₹'}
                                style={{ width: 88, border: '1px solid var(--border-strong)', borderRadius: 'var(--r-sm)', padding: '5px 8px', fontSize: 12.5, fontWeight: 700, textAlign: 'right', background: 'var(--surface)', color: 'var(--ink)' }} />
                            )}
                          </div>

                          {funders.map((fn, idx) => (
                            <div key={(fn.panId || fn.memberId || idx) + '-' + idx} style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                              <div style={{ flex: 1, fontSize: 12.5, fontWeight: 600 }}>{fn.memberName}</div>
                              {prop && (
                                <input type="number" min="0" step="any" disabled={isClosed}
                                  aria-label={`Contribution for ${fn.memberName}`}
                                  value={fn.amount} onChange={e => setFunderAmount(p.id, idx, e.target.value)}
                                  placeholder={fm === 'percent' ? '%' : '₹'}
                                  style={{ width: 88, border: '1px solid var(--border-strong)', borderRadius: 'var(--r-sm)', padding: '5px 8px', fontSize: 12.5, fontWeight: 700, textAlign: 'right', background: 'var(--surface)', color: 'var(--ink)' }} />
                              )}
                              {!isClosed && (
                                <button type="button" aria-label={`Remove ${fn.memberName}`}
                                  onClick={() => removeFunderFromRow(p.id, idx)}
                                  style={{ border: 'none', background: 'none', color: 'var(--ink-3)', cursor: 'pointer', fontSize: 15, padding: '0 4px', lineHeight: 1 }}>×</button>
                              )}
                            </div>
                          ))}

                          {!isClosed && (poolMembers.length > 0 || funders.length === 0) && (
                            <div style={{ paddingTop: 4, borderTop: '1px solid var(--border)' }}>
                              <input type="text" value={r.funderQuery || ''}
                                aria-label={`Search funding member for ${p.holder}`}
                                onChange={e => setRow(p.id, { funderQuery: e.target.value })}
                                placeholder="+ Add funding member…"
                                style={{ width: '100%', boxSizing: 'border-box', border: '1px solid var(--border)', borderRadius: 'var(--r-sm)', padding: '6px 9px', fontSize: 12, background: 'var(--surface-2)', color: 'var(--ink)', outline: 'none' }} />
                              {availMembers.length > 0 && (
                                <div style={{ display: 'flex', gap: 5, flexWrap: 'wrap', marginTop: 6, maxHeight: 88, overflowY: 'auto' }}>
                                  {availMembers.slice(0, fq ? 12 : 6).map(m => (
                                    <button key={m.id} type="button" onClick={() => addFunderToRow(p.id, m)}
                                      style={{
                                        border: '1px solid var(--border)', background: 'var(--surface-2)', color: 'var(--ink-2)',
                                        fontSize: 11.5, fontWeight: 600, padding: '3px 9px', borderRadius: 999, cursor: 'pointer',
                                      }}>
                                      + {m.name}
                                    </button>
                                  ))}
                                </div>
                              )}
                            </div>
                          )}

                          <div style={{ fontSize: 11, color: fm === 'percent' && Math.round(totalWeight) !== 100 ? 'var(--warn)' : 'var(--ink-3)', fontWeight: 600 }}>
                            {fm === 'equal'
                              ? `Equal pool split across ${1 + funders.length} member${1 + funders.length === 1 ? '' : 's'}`
                              : fm === 'percent'
                                ? `Total: ${Math.round(totalWeight)}% (must equal 100%)`
                                : `Total entered: ${f(totalWeight)}`}
                          </div>
                        </div>
                      )}
                    </div>
                  );
                })()}
                </>
                );
              })()}
            </div>
          );
        })}
      </div>

      <div style={{ padding: '16px 20px', borderTop: '1px solid var(--border)' }}>
        {isClosed ? (
          <div style={{ display: 'flex', alignItems: 'center', gap: 9, fontSize: 12.5, color: 'var(--ink-3)', fontWeight: 600 }}>
            <Icon name="lock" size={14} style={{ flexShrink: 0 }} />
            Locked in — contact the admin if this needs to change.
          </div>
        ) : (
          <>
            {err && <div style={{ color: 'var(--loss)', fontSize: 13, fontWeight: 600, marginBottom: 10 }}>{err}</div>}
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
              <div style={{ fontSize: 12.5, color: 'var(--ink-3)', fontWeight: 600 }}>
                {selected.length} PAN{selected.length === 1 ? '' : 's'} selected
              </div>
              <Button variant="primary" icon="check" onClick={submit}
                style={{ opacity: saving || !selected.length ? .6 : 1, pointerEvents: saving || !selected.length ? 'none' : 'auto' }}>
                {saving ? 'Saving…' : (hasExisting ? 'Update application' : 'Submit application')}
              </Button>
            </div>
          </>
        )}
      </div>
    </Card>

    {(ipoId || (ipo && ipo.id)) && <IpoApplicantsGrid ipoId={(ipo && ipo.id) || ipoId} session={session} gridPromise={gridPromise} />}
    </>
  );
}

// Read-only, pool-wide "who applied" table -- every family's applications for
// this one IPO, not just the logged-in member's own (that's the point: a
// shared pool where everyone can see who applied under which category). Sits
// below the editable apply form rather than replacing it.
function IpoApplicantsGrid({ ipoId, session, gridPromise }) {
  const [rows,    setRows]    = useState(null);
  const [loading, setLoading] = useState(true);
  const [err,     setErr]     = useState('');
  const [query,   setQuery]   = useState('');
  const [sort, onSort] = useSortState('holder', 'asc');

  useEffect(() => {
    let alive = true;
    setLoading(true); setErr('');
    const req = gridPromise || window.MemberAPI.ipoApplicants(session, ipoId);
    req.then(d => { if (alive) { setRows(d || []); setLoading(false); } })
      .catch(() => { if (alive) { setErr('Could not load applicants. Please try again.'); setLoading(false); } });
    return () => { alive = false; };
  }, [ipoId, session.key, gridPromise]);

  const cols = [
    { key: 'holder',   label: 'Applicant', align: 'left', get: r => r.holder || '' },
    { key: 'category', label: 'Category',  align: 'left', get: r => r.category || '' },
  ];
  const q = query.trim().toLowerCase();
  const filteredRows = (rows || []).filter(r => {
    if (!q) return true;
    return String(r.holder || '').toLowerCase().includes(q)
      || String(r.member_name || '').toLowerCase().includes(q)
      || String(r.pan_masked || '').toLowerCase().includes(q)
      || String(r.category || '').toLowerCase().includes(q);
  });
  const sortedRows = sortRows(filteredRows, sort, cols);

  return (
    <Card pad={0} style={{ marginTop: 14 }}>
      <div style={{ padding: '12px 16px', borderBottom: '1px solid var(--border)', display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
        <div style={{ fontSize: 14, fontWeight: 800 }}>
          Who's applied{rows && rows.length > 0 ? <span style={{ color: 'var(--ink-3)', fontWeight: 700, fontSize: 12.5 }}> ({rows.length})</span> : null}
        </div>
        {rows && rows.length > 0 && (
          <input value={query} onChange={e => setQuery(e.target.value)}
            placeholder="Search applicant…" aria-label="Search Who's applied"
            style={{ width: 170, padding: '6px 10px', borderRadius: 'var(--r-sm)', border: '1px solid var(--border-strong)', background: 'var(--surface)', color: 'var(--ink)', fontSize: 12.5, outline: 'none' }} />
        )}
      </div>
      {loading ? (
        <div style={{ padding: '22px 16px', textAlign: 'center', color: 'var(--ink-3)', fontSize: 13 }}>Loading…</div>
      ) : err ? (
        <div style={{ padding: '22px 16px', textAlign: 'center', color: 'var(--loss)', fontSize: 13, fontWeight: 600 }}>{err}</div>
      ) : (
        <div style={{ overflowX: 'auto' }}>
          <table style={{ width: '100%', borderCollapse: 'collapse' }}>
            <thead>
              <tr style={{ fontSize: 11, color: 'var(--ink-3)', textTransform: 'uppercase', letterSpacing: '.04em' }}>
                {cols.map(c => <SortTh key={c.key} col={c} sort={sort} onSort={onSort} style={{ padding: '10px 16px' }} />)}
              </tr>
            </thead>
            <tbody>
              {sortedRows.map(r => {
                const catMeta = (window.CAT_META || {})[r.category] || { label: r.category || '—', tone: 'neutral' };
                return (
                  <tr key={r.pan_id} style={{ borderTop: '1px solid var(--border)' }}>
                    <td style={{ padding: '11px 16px' }}>
                      <div style={{ fontSize: 13, fontWeight: 700 }}>{r.holder}</div>
                      <div style={{ fontSize: 11, color: 'var(--ink-3)' }}>{r.member_name}{r.pan_masked ? ' · ' + r.pan_masked : ''}</div>
                    </td>
                    <td style={{ padding: '11px 16px' }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                        <Badge tone={catMeta.tone}>{catMeta.label}</Badge>
                        {r.funding_mode && (
                          <Badge tone="brand" icon="groups" style={{ fontSize: 10 }}>
                            Group funded{r.funding_count > 1 ? ` · ${r.funding_count}` : ''}
                          </Badge>
                        )}
                      </div>
                    </td>
                  </tr>
                );
              })}
              {sortedRows.length === 0 && (
                <tr>
                  <td colSpan={cols.length} style={{ padding: '18px', textAlign: 'center', color: 'var(--ink-3)', fontSize: 13 }}>
                    {q ? `No applicants match “${query}”.` : 'No one has applied yet.'}
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      )}
    </Card>
  );
}

Object.assign(window, { MemberPortal, MemberSummary });
