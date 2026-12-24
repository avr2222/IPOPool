/* ============================================================
   IPO Pool — Profit Pooling
   SME:        one pool — all applicants share equally per PAN.
   Mainboard:  separate pools per category (Retail / sHNI / bHNI).
               Profit from sHNI allotments splits only among sHNI applicants.
   ============================================================ */

// ── Category display metadata ──────────────────────────────────
const CAT_META = {
  SME:    { label: 'SME',    tone: 'sme',     desc: 'All applicants — single pool', textColor: 'var(--sme)' },
  Retail: { label: 'Retail', tone: 'neutral',  desc: 'Up to ₹2L application (1 lot)', textColor: 'var(--ink-2)' },
  sHNI:   { label: 'sHNI',   tone: 'info',    desc: '₹2L – ₹10L application', textColor: 'var(--info)' },
  bHNI:   { label: 'bHNI',   tone: 'warn',    desc: 'Above ₹10L application', textColor: 'var(--warn)' },
};

// Sortable member-shares table for one category pool. `bonuses` (optional)
// is each member's personal allotted-PAN bonus, kept on top of their equal
// pool share -- shown as its own column only when at least one is non-zero,
// so a pool with no bonus configured renders exactly as before.
function MemberSharesTable({ D, shares, f, bonuses, roles, onSelectMember }) {
  const hasBonus = bonuses && Object.values(bonuses).some(b => b > 0);
  const rows = Object.entries(shares || {})
    .map(([mid, row]) => ({ mid, m: D.member(mid), pans: row.pans, share: row.share, bonus: (bonuses && bonuses[mid]) || 0 }))
    .filter(r => r.m);
  const cols = [
    { key: 'member', label: 'Member', align: 'left',   get: r => r.m.name || '' },
    { key: 'pans',   label: 'PANs',   align: 'center', get: r => r.pans || 0, defDir: 'desc' },
    ...(hasBonus ? [{ key: 'bonus', label: 'Bonus', align: 'right', get: r => r.bonus || 0, defDir: 'desc' }] : []),
    { key: 'share',  label: hasBonus ? 'Total' : 'Share', align: 'right', get: r => (r.share || 0) + (r.bonus || 0), defDir: 'desc' },
  ];
  const [sort, onSort] = useSortState('share', 'desc');
  const sorted = sortRows(rows, sort, cols);
  return (
    <table style={{ width: '100%', borderCollapse: 'collapse' }}>
      <thead>
        <tr style={{ fontSize: 11, color: 'var(--ink-3)', textTransform: 'uppercase', letterSpacing: '.04em' }}>
          {cols.map((c, i) => <SortTh key={c.key} col={c} sort={sort} onSort={onSort} style={{ padding: i === 0 ? '6px 20px' : '6px 8px' }} />)}
        </tr>
      </thead>
      <tbody>
        {sorted.map(({ mid, m, pans, share, bonus }) => (
          <tr key={mid} style={{ borderTop: '1px solid var(--border)', background: m.you ? 'var(--brand-tint)' : 'transparent' }}>
            <td style={{ padding: '10px 20px' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <Avatar name={m.name} hue={m.avatarHue} size={28} you={m.you} />
                <div style={{ minWidth: 0 }}>
                  {onSelectMember ? (
                    <button type="button" onClick={() => onSelectMember(mid)}
                      title="View individual PANs & funding breakdown"
                      style={{ border: 'none', background: 'none', padding: 0, cursor: 'pointer', fontSize: 13, fontWeight: 700, color: 'var(--ink)', textAlign: 'left', display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                      <span style={{ textDecoration: 'underline', textDecorationColor: 'var(--border-strong)', textUnderlineOffset: 3 }}>{m.name.split(' ')[0]}</span>
                      {m.you && <span style={{ color: 'var(--brand)', fontWeight: 600 }}> · You</span>}
                      <span style={{ color: 'var(--ink-3)', fontSize: 11 }}>›</span>
                    </button>
                  ) : (
                    <span style={{ fontSize: 13, fontWeight: 700 }}>{m.name.split(' ')[0]}{m.you && <span style={{ color: 'var(--brand)', fontWeight: 600 }}> · You</span>}</span>
                  )}
                  {roles && roles[mid] && (() => {
                    const r = roles[mid];
                    return (
                      <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap', marginTop: 3 }}>
                        {r.allotted && <Badge tone="profit" icon="check" style={{ fontSize: 9.5, padding: '1px 6px' }}>Allotted</Badge>}
                        {r.applied && !r.allotted && <Badge tone="info" icon="pan" style={{ fontSize: 9.5, padding: '1px 6px' }}>Pooled</Badge>}
                        {r.backer && <Badge tone="brand" icon="groups" style={{ fontSize: 9.5, padding: '1px 6px' }}>Backer</Badge>}
                      </div>
                    );
                  })()}
                </div>
              </div>
            </td>
            <td style={{ textAlign: 'center', padding: '10px 8px' }}>
              <div style={{ display: 'flex', justifyContent: 'center', gap: 3 }}>
                {Array.from({ length: pans }).map((_, i) => (
                  <div key={i} style={{ width: 9, height: 9, borderRadius: '50%', background: `hsl(${m.avatarHue} 55% 52%)` }} />
                ))}
              </div>
            </td>
            {hasBonus && (
              <td className="num" style={{ padding: '10px 8px', textAlign: 'right', fontSize: 13, fontWeight: 700, color: 'var(--warn)' }}>{bonus > 0 ? f(bonus) : '—'}</td>
            )}
            <td className="num" style={{ padding: '10px 20px', textAlign: 'right', fontSize: 14, fontWeight: 800, color: m.you ? 'var(--brand)' : ((share + bonus) < 0 ? 'var(--loss)' : 'var(--profit)') }}>{f(share + bonus)}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

const FUNDING_LABELS = { equal: 'Equal split', amount: 'By ₹ invested', percent: 'By % share', pans: 'By PAN count' };
const ALLOT_STATUS_META = {
  allotted:     { label: 'Allotted',     tone: 'profit', icon: 'check' },
  not_allotted: { label: 'Not allotted', tone: 'loss',   icon: 'x' },
  pending:      { label: 'Applied · Pending', tone: 'info', icon: 'clock' },
};

// Per-(IPO, member) drill-down modal showing individual PANs, allotment
// statuses, group-funding splits, and slices earned by backing others.
function MemberIpoModal({ ipoId, memberId, category: initialCat, ledgerAmount, ledgerStatus, onClose }) {
  const D = window.DB;
  const f = (n, o) => D.fmtINR(n, o);
  const member = D.member(memberId);
  const data = useMemo(() => D.memberIpoBreakdown(ipoId, memberId), [ipoId, memberId, D.allotments, D.pools]);
  const [catFilter, setCatFilter] = useState(initialCat || null);

  useEffect(() => {
    const onKey = (e) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  if (!member || !data || !data.ipo) return null;
  const ipo = data.ipo;
  const isSME = ipo.type === 'SME';
  const catLabel = (c) => (isSME && c === 'Retail') ? 'Individual' : (CAT_META[c]?.label || c);
  const allOwn = data.ownApps || [];
  const allBacked = data.backedSlices || [];
  const hasOtherCats = !!(initialCat && (allOwn.some(a => a.category !== initialCat) || allBacked.some(b => b.category !== initialCat)));

  const ownApps = catFilter ? allOwn.filter(a => a.category === catFilter) : allOwn;
  const backedSlices = catFilter ? allBacked.filter(b => b.category === catFilter) : allBacked;
  const totalPool = ownApps.reduce((s, r) => s + r.poolShare, 0) + backedSlices.reduce((s, r) => s + r.amount, 0);
  const totalBonus = ownApps.reduce((s, r) => s + r.bonus, 0);
  const total = totalPool + totalBonus;

  return (
    <div className="modal-overlay" onClick={onClose} style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,.48)', zIndex: 70, display: 'grid', placeItems: 'center', padding: 16 }}>
      <div className="modal-card" onClick={e => e.stopPropagation()} style={{ background: 'var(--surface)', borderRadius: 'var(--r-lg)', width: '100%', maxWidth: 560, maxHeight: 'calc(100dvh - 32px)', display: 'flex', flexDirection: 'column', boxShadow: 'var(--sh-pop)', overflow: 'hidden', animation: 'popIn .22s cubic-bezier(.2,.7,.3,1)' }}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '16px 20px', borderBottom: '1px solid var(--border)', flexShrink: 0, gap: 12 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 11, minWidth: 0 }}>
            <Avatar name={member.name} hue={member.avatarHue} size={38} you={member.you} />
            <div style={{ minWidth: 0 }}>
              <div style={{ fontSize: 15, fontWeight: 800, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                {member.name}{member.you && <span style={{ color: 'var(--brand)', fontWeight: 600 }}> · You</span>}
              </div>
              <div style={{ fontSize: 12, color: 'var(--ink-3)', display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap', marginTop: 1 }}>
                <span>{ipo.name}</span>
                <Badge tone={isSME ? 'sme' : 'mainboard'} style={{ fontSize: 10 }}>{ipo.type}</Badge>
                {catFilter && <Badge tone={CAT_META[catFilter]?.tone || 'neutral'} style={{ fontSize: 10 }}>{catLabel(catFilter)}</Badge>}
              </div>
            </div>
          </div>
          <IconButton name="x" size={32} onClick={onClose} />
        </div>

        <div style={{ padding: '16px 20px 22px', overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 14, minHeight: 0 }}>
          {hasOtherCats && (
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
              <Segmented size="sm"
                options={[catLabel(initialCat), 'All categories']}
                value={catFilter ? catLabel(initialCat) : 'All categories'}
                onChange={v => setCatFilter(v === 'All categories' ? null : initialCat)} />
            </div>
          )}

          {/* Summary band */}
          <div style={{ display: 'grid', gridTemplateColumns: totalBonus !== 0 ? 'repeat(3, 1fr)' : 'repeat(2, 1fr)', gap: 10 }}>
            <div style={{ padding: '11px 14px', borderRadius: 'var(--r-md)', background: total > 0 ? 'var(--profit-soft)' : total < 0 ? 'var(--loss-soft)' : 'var(--surface-2)', border: `1px solid ${total > 0 ? 'var(--profit)' : total < 0 ? 'var(--loss)' : 'var(--border)'}` }}>
              <div style={{ fontSize: 11, color: 'var(--ink-2)', fontWeight: 600 }}>Total profit</div>
              <div className="num" style={{ fontSize: 20, fontWeight: 800, color: total > 0 ? 'var(--profit)' : total < 0 ? 'var(--loss)' : 'var(--ink-2)', marginTop: 2 }}>{f(total)}</div>
            </div>
            <div style={{ padding: '11px 14px', borderRadius: 'var(--r-md)', background: 'var(--surface-2)', border: '1px solid var(--border)' }}>
              <div style={{ fontSize: 11, color: 'var(--ink-3)', fontWeight: 600 }}>Pool share</div>
              <div className="num" style={{ fontSize: 18, fontWeight: 800, marginTop: 2 }}>{f(totalPool)}</div>
            </div>
            {totalBonus !== 0 && (
              <div style={{ padding: '11px 14px', borderRadius: 'var(--r-md)', background: 'var(--warn-soft)', border: '1px solid var(--warn)' }}>
                <div style={{ fontSize: 11, color: 'var(--warn)', fontWeight: 700 }}>Allotted bonus</div>
                <div className="num" style={{ fontSize: 18, fontWeight: 800, color: 'var(--warn)', marginTop: 2 }}>+{f(totalBonus)}</div>
              </div>
            )}
          </div>

          {ledgerAmount != null && ledgerAmount !== total && (
            <div style={{ padding: '9px 12px', borderRadius: 'var(--r-sm)', background: 'var(--warn-soft)', color: 'var(--warn)', fontSize: 12, fontWeight: 600 }}>
              Finalized ledger row: {f(ledgerAmount)}{ledgerStatus ? ` (${ledgerStatus})` : ''} · Current pool math: {f(total)}.
            </div>
          )}

          {/* Own PAN applications */}
          {ownApps.length > 0 && (
            <div style={{ border: '1px solid var(--border)', borderRadius: 'var(--r-md)', overflow: 'hidden' }}>
              <div style={{ padding: '10px 14px', background: 'var(--surface-2)', borderBottom: '1px solid var(--border)', fontSize: 12, fontWeight: 800, color: 'var(--ink-2)', textTransform: 'uppercase', letterSpacing: '.04em' }}>
                Own PAN applications ({ownApps.length})
              </div>
              {ownApps.map((a, i) => {
                const st = ALLOT_STATUS_META[a.status] || ALLOT_STATUS_META.pending;
                const cmeta = CAT_META[a.category] || { label: a.category, tone: 'neutral' };
                return (
                  <div key={a.allotmentId} style={{ padding: '12px 14px', borderTop: i === 0 ? 'none' : '1px solid var(--border)' }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 12 }}>
                      <div style={{ minWidth: 0, flex: 1 }}>
                        <div style={{ fontSize: 13.5, fontWeight: 700 }}>{a.holder}</div>
                        <div style={{ fontSize: 11.5, color: 'var(--ink-3)', display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap', marginTop: 3 }}>
                          <span className="num">{a.pan}</span>
                          <Badge tone={cmeta.tone} style={{ fontSize: 10 }}>{catLabel(a.category)}</Badge>
                          <span>{a.lots} lot{a.lots === 1 ? '' : 's'}</span>
                          <Badge tone={st.tone} icon={st.icon} style={{ fontSize: 10 }}>
                            {a.status === 'allotted' && a.shares > 0 ? `${st.label} · ${a.shares.toLocaleString('en-IN')} sh` : st.label}
                          </Badge>
                          {a.fundingMode && <Badge tone="brand" icon="groups" style={{ fontSize: 10 }}>Group-funded</Badge>}
                        </div>
                        {a.status === 'allotted' && a.gain !== 0 && (
                          <div style={{ fontSize: 11.5, color: a.gain >= 0 ? 'var(--profit)' : 'var(--loss)', fontWeight: 600, marginTop: 4 }}>
                            Listing gain: {a.gain > 0 ? '+' : ''}{f(a.gain)}
                          </div>
                        )}
                      </div>
                      <div style={{ textAlign: 'right', flexShrink: 0 }}>
                        <div className="num" style={{ fontSize: 15, fontWeight: 800, color: a.total > 0 ? 'var(--profit)' : a.total < 0 ? 'var(--loss)' : 'var(--ink-3)' }}>
                          {f(a.total)}
                        </div>
                        {a.bonus !== 0 && (
                          <div style={{ fontSize: 11, color: 'var(--ink-3)', marginTop: 2 }}>
                            {f(a.poolShare)} pool + <span style={{ color: 'var(--warn)', fontWeight: 700 }}>{f(a.bonus)} bonus</span>
                          </div>
                        )}
                      </div>
                    </div>
                    {a.fundingMode && a.funders.length > 0 && (
                      <div style={{ marginTop: 8, padding: '7px 10px', borderRadius: 'var(--r-sm)', background: 'var(--surface-2)', fontSize: 11.5, color: 'var(--ink-2)', lineHeight: 1.5 }}>
                        <span style={{ fontWeight: 700, color: 'var(--brand)' }}>Split ({FUNDING_LABELS[a.fundingMode] || a.fundingMode})</span>
                        {' from '}{f(a.totalPanPoolShare)} PAN pool:
                        {' '}{a.funders.map((fn, j) => (
                          <span key={j}>
                            {j > 0 ? ' · ' : ' '}
                            <strong style={{ color: fn.isHolderPan ? 'var(--ink)' : 'var(--ink-2)' }}>{fn.holder}</strong>
                            {' '}
                            <span className="num">
                              ({fn.fundedAmount > 0 ? `${f(fn.fundedAmount, { compact: true })} funded · ` : ''}{f(fn.amount)})
                            </span>
                          </span>
                        ))}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}

          {/* Slices earned through funding other PANs */}
          {backedSlices.length > 0 && (
            <div style={{ border: '1px solid var(--border)', borderRadius: 'var(--r-md)', overflow: 'hidden' }}>
              <div style={{ padding: '10px 14px', background: 'var(--surface-2)', borderBottom: '1px solid var(--border)', fontSize: 12, fontWeight: 800, color: 'var(--brand)', textTransform: 'uppercase', letterSpacing: '.04em' }}>
                Through funding ({backedSlices.length})
              </div>
              {backedSlices.map((b, i) => {
                const st = ALLOT_STATUS_META[b.status] || ALLOT_STATUS_META.pending;
                const cmeta = CAT_META[b.category] || { label: b.category, tone: 'neutral' };
                return (
                  <div key={b.allotmentId + '-' + (b.funderPanId || i)} style={{ padding: '12px 14px', borderTop: i === 0 ? 'none' : '1px solid var(--border)', display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 12 }}>
                    <div style={{ minWidth: 0, flex: 1 }}>
                      <div style={{ fontSize: 13.5, fontWeight: 700 }}>
                        Funded {b.holderName}
                        {b.holderMemberName && b.holderMemberName !== b.holderName && (
                          <span style={{ fontWeight: 600, color: 'var(--ink-3)' }}> ({b.holderMemberName})</span>
                        )}
                      </div>
                      <div style={{ fontSize: 11.5, color: 'var(--ink-3)', display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap', marginTop: 3 }}>
                        <Badge tone="brand" icon="groups" style={{ fontSize: 10 }}>Via funding</Badge>
                        {b.fundedAmount > 0 && (
                          <span className="num" style={{ fontWeight: 700, color: 'var(--brand)' }}>{f(b.fundedAmount, { compact: true })} funded</span>
                        )}
                        <span>Using {b.funderHolder}</span>
                        <Badge tone={cmeta.tone} style={{ fontSize: 10 }}>{catLabel(b.category)}</Badge>
                        <span>{FUNDING_LABELS[b.fundingMode] || b.fundingMode}</span>
                        <Badge tone={st.tone} icon={st.icon} style={{ fontSize: 10 }}>
                          {b.status === 'allotted' && b.shares > 0 ? `${st.label} · ${b.shares.toLocaleString('en-IN')} sh` : st.label}
                        </Badge>
                      </div>
                    </div>
                    <div className="num" style={{ fontSize: 15, fontWeight: 800, color: b.amount > 0 ? 'var(--profit)' : b.amount < 0 ? 'var(--loss)' : 'var(--ink-3)', flexShrink: 0 }}>
                      {f(b.amount)}
                    </div>
                  </div>
                );
              })}
            </div>
          )}

          {ownApps.length === 0 && backedSlices.length === 0 && (
            <div style={{ padding: 20, textAlign: 'center', color: 'var(--ink-3)', fontSize: 13 }}>
              No applications or funding slices found for this member in this view.
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

function LinkComboModal({ D, currentIpoId, initialCombo, onClose, onSaved }) {
  const f = (n, o) => D.fmtINR(n, o);
  const candidateIpos = (D.ipos || []).filter(ip => D.allotsOfIpo(ip.id).length > 0);
  const [selectedIds, setSelectedIds] = useState(() => (
    initialCombo && Array.isArray(initialCombo.ipoIds)
      ? initialCombo.ipoIds.slice()
      : (currentIpoId ? [currentIpoId] : [])
  ));
  const [cats, setCats] = useState(() => (
    initialCombo && Array.isArray(initialCombo.categories) && initialCombo.categories.length
      ? initialCombo.categories.slice()
      : ['bHNI']
  ));
  const [name, setName] = useState(initialCombo ? (initialCombo.name || '') : '');
  const [query, setQuery] = useState('');
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState('');

  useEffect(() => {
    const onKey = (e) => { if (e.key === 'Escape' && !saving) onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose, saving]);

  const toggleIpo = (id) => {
    setSelectedIds(prev => prev.includes(id) ? prev.filter(x => x !== id) : [...prev, id]);
  };
  const toggleCat = (c) => {
    setCats(prev => prev.includes(c) ? prev.filter(x => x !== c) : [...prev, c]);
  };

  const q = query.trim().toLowerCase();
  const shownIpos = candidateIpos.filter(ip =>
    selectedIds.includes(ip.id) || !q || (String(ip.name || '') + ' ' + String(ip.short || '')).toLowerCase().includes(q)
  );

  const previewSummary = selectedIds.length >= 2 && cats.length > 0 && window.comboCategorySummary
    ? cats.map(c => ({ cat: c, ...window.comboCategorySummary({ ipoIds: selectedIds, categories: cats }, c) })).filter(x => x.totalApps > 0)
    : [];

  const save = async () => {
    if (selectedIds.length < 2) { setErr('Select at least 2 IPOs to combine.'); return; }
    if (!cats.length) { setErr('Select at least one category (e.g. bHNI).'); return; }
    setSaving(true); setErr('');
    try {
      await D.mutations.saveComboPool({ id: initialCombo ? initialCombo.id : null, name: name.trim(), ipoIds: selectedIds, categories: cats });
      if (onSaved) onSaved();
      onClose();
    } catch (e) {
      setErr((e && e.message) || 'Could not save linked combo pool.');
    }
    setSaving(false);
  };

  const unlink = async () => {
    if (!initialCombo) return;
    setSaving(true); setErr('');
    try {
      await D.mutations.deleteComboPool(initialCombo.id);
      if (onSaved) onSaved();
      onClose();
    } catch (e) {
      setErr((e && e.message) || 'Could not unlink combo.');
    }
    setSaving(false);
  };

  return (
    <div className="modal-overlay" onClick={e => { if (e.target === e.currentTarget && !saving) onClose(); }}
      style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,.48)', zIndex: 75, display: 'grid', placeItems: 'center', padding: 16 }}>
      <div className="modal-card" style={{ background: 'var(--surface)', borderRadius: 'var(--r-lg)', width: '100%', maxWidth: 540, maxHeight: 'calc(100dvh - 32px)', display: 'flex', flexDirection: 'column', boxShadow: 'var(--sh-pop)', overflow: 'hidden', animation: 'popIn .22s cubic-bezier(.2,.7,.3,1)' }}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '16px 20px', borderBottom: '1px solid var(--border)', flexShrink: 0 }}>
          <div>
            <div style={{ fontSize: 16, fontWeight: 800 }}>Link IPOs into combo pool</div>
            <div style={{ fontSize: 12, color: 'var(--ink-3)', marginTop: 2 }}>
              Combine overlapping IPOs (e.g. Day 1 + Day 2 bHNI) so profits &amp; losses share across all applications.
            </div>
          </div>
          <IconButton name="x" size={32} onClick={() => !saving && onClose()} />
        </div>

        <div style={{ padding: '16px 20px', overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 14, minHeight: 0 }}>
          <div>
            <div style={{ fontSize: 12, fontWeight: 700, color: 'var(--ink-2)', marginBottom: 6 }}>Categories to combine</div>
            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
              {['bHNI', 'sHNI', 'Retail', 'SME'].map(c => {
                const active = cats.includes(c);
                return (
                  <button key={c} type="button" onClick={() => toggleCat(c)}
                    style={{
                      border: '1px solid', borderColor: active ? 'var(--brand)' : 'var(--border)',
                      background: active ? 'var(--brand-tint)' : 'var(--surface)',
                      color: active ? 'var(--brand)' : 'var(--ink-2)',
                      fontSize: 12.5, fontWeight: 700, padding: '5px 12px', borderRadius: 999, cursor: 'pointer',
                    }}>
                    {c}
                  </button>
                );
              })}
            </div>
          </div>

          <div>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, marginBottom: 6 }}>
              <span style={{ fontSize: 12, fontWeight: 700, color: 'var(--ink-2)' }}>IPOs in combo ({selectedIds.length} selected)</span>
              <input value={query} onChange={e => setQuery(e.target.value)} placeholder="Search IPO…" aria-label="Search IPOs for combo"
                style={{ width: 165, padding: '5px 9px', borderRadius: 'var(--r-sm)', border: '1px solid var(--border-strong)', background: 'var(--surface)', color: 'var(--ink)', fontSize: 12, outline: 'none' }} />
            </div>
            <div style={{ border: '1px solid var(--border)', borderRadius: 'var(--r-md)', maxHeight: 220, overflowY: 'auto' }}>
              {shownIpos.map((ip, i) => {
                const allots = D.allotsOfIpo(ip.id);
                const checked = selectedIds.includes(ip.id);
                const catCounts = ['bHNI', 'sHNI', 'Retail', 'SME']
                  .map(c => [c, allots.filter(a => a.category === c).length])
                  .filter(([, cnt]) => cnt > 0);
                const existing = D.comboFor && D.comboFor(ip.id);
                const otherCombo = existing && (!initialCombo || existing.id !== initialCombo.id);
                return (
                  <label key={ip.id} style={{
                    display: 'flex', alignItems: 'center', gap: 10, padding: '10px 12px', cursor: 'pointer',
                    borderTop: i === 0 ? 'none' : '1px solid var(--border)',
                    background: checked ? 'var(--brand-tint)' : 'transparent',
                  }}>
                    <input type="checkbox" checked={checked} onChange={() => toggleIpo(ip.id)}
                      style={{ width: 16, height: 16, accentColor: 'var(--brand)', flexShrink: 0 }} />
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div style={{ fontSize: 13, fontWeight: 700 }}>
                        {ip.name} <span style={{ fontSize: 11, color: 'var(--ink-3)', fontWeight: 600 }}>({ip.type})</span>
                        {otherCombo && <span style={{ marginLeft: 6, fontSize: 10.5, color: 'var(--warn)', fontWeight: 700 }}>in another combo</span>}
                      </div>
                      <div style={{ fontSize: 11, color: 'var(--ink-3)', marginTop: 2 }}>
                        {catCounts.map(([c, cnt]) => `${c}: ${cnt}`).join(' · ')}
                      </div>
                    </div>
                  </label>
                );
              })}
            </div>
          </div>

          <div>
            <div style={{ fontSize: 12, fontWeight: 700, color: 'var(--ink-2)', marginBottom: 4 }}>Label (optional)</div>
            <input value={name} onChange={e => setName(e.target.value)}
              placeholder={selectedIds.map(id => D.ipo(id)?.short).filter(Boolean).join(' + ') || 'e.g. Week-3 bHNI cluster'}
              style={{ width: '100%', boxSizing: 'border-box', padding: '7px 10px', borderRadius: 'var(--r-sm)', border: '1px solid var(--border-strong)', background: 'var(--surface)', color: 'var(--ink)', fontSize: 12.5, outline: 'none' }} />
          </div>

          {previewSummary.length > 0 && (
            <div style={{ padding: '10px 12px', borderRadius: 'var(--r-md)', background: 'var(--surface-2)', border: '1px solid var(--border)', display: 'flex', flexDirection: 'column', gap: 6 }}>
              <div style={{ fontSize: 11, fontWeight: 800, color: 'var(--ink-3)', textTransform: 'uppercase', letterSpacing: '.04em' }}>Combined split preview</div>
              {previewSummary.map(s => (
                <div key={s.category} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap', fontSize: 12.5, fontWeight: 700 }}>
                  <div>
                    <span>{s.category}: {s.totalAllotted}/{s.totalApps} allotted</span>
                    {s.totalCapital > 0 && (
                      <span style={{ fontSize: 11.5, color: 'var(--ink-3)', fontWeight: 600 }}> · {f(s.totalCapital, { compact: true })} total</span>
                    )}
                  </div>
                  <div className="num" style={{ color: s.totalNet >= 0 ? 'var(--profit)' : 'var(--loss)', textAlign: 'right' }}>
                    {f(s.totalNet)} ÷ {s.totalApps} = {f(s.perApp)}/app
                    {s.perLakh != null && <span style={{ fontSize: 11, color: 'var(--ink-3)', fontWeight: 700 }}> · {f(s.perLakh)}/₹1L</span>}
                  </div>
                </div>
              ))}
            </div>
          )}

          {err && <div style={{ color: 'var(--loss)', fontSize: 12.5, fontWeight: 600 }}>{err}</div>}
        </div>

        <div style={{ padding: '12px 20px', borderTop: '1px solid var(--border)', display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10 }}>
          <div>
            {initialCombo && (
              <Button variant="ghost" size="sm" disabled={saving} onClick={unlink} style={{ color: 'var(--loss)' }}>
                Unlink combo
              </Button>
            )}
          </div>
          <div style={{ display: 'flex', gap: 8 }}>
            <Button variant="ghost" disabled={saving} onClick={onClose}>Cancel</Button>
            <Button variant="primary" disabled={saving} onClick={save}>
              {saving ? 'Saving…' : 'Save combo pool'}
            </Button>
          </div>
        </div>
      </div>
    </div>
  );
}

function ProfitPooling({ navigate, id }) {
  const D = window.DB;
  const f = (n, o) => D.fmtINR(n, o);

  const listedPools  = D.pools;
  // Settled pools are hidden from the working strip by default; a toggle reveals
  // them. If every pool is settled, show them so the screen isn't empty.
  const activeTabPools = listedPools.filter(p => p.status !== 'Settled');
  const settledPools   = listedPools.filter(p => p.status === 'Settled');
  const [sel, setSel] = useState(id || activeTabPools[0]?.ipo || listedPools[0]?.ipo);
  const [showSettled, setShowSettled] = useState(false);
  const [finalizing, setFinalizing] = useState(false);
  const [finalErr,   setFinalErr]   = useState('');
  const [confirmFinal, setConfirmFinal] = useState(false);
  const [linkModalOpen, setLinkModalOpen] = useState(false);
  const [inspectMember, setInspectMember] = useState(null);
  const [copiedSummary, setCopiedSummary] = useState(false);
  const [pngStatus, setPngStatus] = useState(''); // '' | 'copied' | 'downloaded'
  const effectiveShow = showSettled || activeTabPools.length === 0;
  const visiblePools  = effectiveShow ? [...activeTabPools, ...settledPools] : activeTabPools;

  useEffect(() => { setCopiedSummary(false); setPngStatus(''); }, [sel]);

  useEffect(() => {
    if (!confirmFinal) return;
    const onKey = (e) => { if (e.key === 'Escape') setConfirmFinal(false); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [confirmFinal]);

  if (!listedPools.length) return (
    <Card pad={32} style={{ textAlign: 'center', display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 14 }}>
      <div style={{ width: 52, height: 52, borderRadius: 14, background: 'var(--surface-2)', display: 'grid', placeItems: 'center' }}>
        <Icon name="pool" size={26} color="var(--ink-3)" />
      </div>
      <div style={{ fontSize: 16, fontWeight: 800 }}>No profit pools yet</div>
      <div style={{ fontSize: 13.5, color: 'var(--ink-3)', maxWidth: 360, lineHeight: 1.6 }}>
        Pools are created when you finalize allotments. Go to <strong>IPO Master → eye icon</strong>, mark allotment results for a closed IPO, then return here and click <strong>Finalize payouts</strong>.
      </div>
      <Button variant="primary" icon="settings" onClick={() => navigate('admin')}>Go to Admin Panel</Button>
    </Card>
  );

  const ipo        = D.ipo(sel);
  const pool       = D.pools.find(p => p.ipo === sel);
  const combo      = D.comboFor ? D.comboFor(sel) : null;
  const comboPeers = combo ? (combo.ipoIds || []).map(pid => D.ipo(pid)).filter(Boolean) : [];
  const comboCatSet = new Set(combo && Array.isArray(combo.categories) ? combo.categories : []);
  const ipoAllots  = D.allotsOfIpo(sel);
  const me         = D.members.find(m => m.you);

  // Once a pool is finalized it carries the rates used at that time, so the
  // math stays identical on every device. Before finalize, preview with the
  // current local settings.
  const rates        = window.ratesForIpo(sel);
  const stcgRate     = rates.stcg;
  const brokerageAmt = rates.brok;
  const bonusRate    = rates.bonus;

  // Unique categories in this IPO's allotments (order: SME, Retail, sHNI, bHNI)
  const CAT_ORDER  = ['SME', 'Retail', 'sHNI', 'bHNI'];
  const categories = CAT_ORDER.filter(c => ipoAllots.some(a => a.category === c));

  // Per-category summary math. Combo categories pull combined net & per-app
  // share across all linked IPOs so Day 1 + Day 2 match to the rupee.
  const ipoLotVal = (ipo && ipo.lotValue)
    ? ipo.lotValue
    : (ipo && ipo.lotSize && ipo.bandHigh ? Math.round(ipo.lotSize * ipo.bandHigh) : 0);
  const catData = categories.map(cat => {
    const catAllots = ipoAllots.filter(a => a.category === cat);
    const cr = window.ratesForCategory(sel, cat);
    const isComboCat = !!(combo && comboCatSet.has(cat) && window.comboCategorySummary);
    const comboSummary = isComboCat ? window.comboCategorySummary(combo, cat) : null;
    const effBrok = (isComboCat && !catAllots.some(a => a.status === 'allotted')) ? 0 : cr.brok;
    const math = window.PoolMath.category(catAllots, cr.stcg, effBrok, cr.bonus);
    const catCapital = catAllots.reduce((s, a) => s + ipoLotVal * (a.lots || 1), 0);
    const totalCapital = comboSummary ? comboSummary.totalCapital : catCapital;
    const effNet = comboSummary ? comboSummary.totalNet : math.net;
    const effApps = comboSummary ? comboSummary.totalApps : math.total;
    const avgCapital = (effApps > 0 && totalCapital > 0) ? Math.round(totalCapital / effApps) : 0;
    const perLakh = totalCapital > 0 ? Math.round((effNet / totalCapital) * 100000) : null;
    return { cat, catAllots, ...math, brok: effBrok, bonusRate: cr.bonus, comboSummary, catCapital, totalCapital, avgCapital, perLakh, memberShares: {}, memberBonuses: {} };
  });

  // Your combined share across ALL categories (pool share + personal bonus)
  // SME IPOs split differently (combined lot/head pool with per-PAN opt-out),
  // so rebuild each category's member shares from the SAME payload Finalize will
  // write — PoolMath.smeShares via buildFinalizePayload — so the preview matches
  // the actual payout to the rupee. Mainboard keeps the per-category equal split.
  const isSME = ipo?.type === 'SME';
  const smeMemberShares = {}, smeMemberBonuses = {};
  // Always rebuild each category's member shares from the SAME payload Finalize
  // writes (window.buildFinalizePayload), so the preview matches the created
  // ledger to the rupee for EVERY IPO type. This payload is funding-aware: a
  // funded application's pool share goes to the PANs that funded it, not just
  // the holder — so for a mainboard IPO with a funding group the preview now
  // shows the funders as recipients instead of the pre-funding holder split.
  {
    const payload = window.buildFinalizePayload(sel);
    const byCat = {};
    payload.rows.forEach(r => { (byCat[r.category] = byCat[r.category] || {})[r.memberId] = r; });
    catData.forEach(d => {
      const ms = {}, mb = {};
      Object.keys(byCat[d.cat] || {}).forEach(mid => {
        const r = byCat[d.cat][mid];
        ms[mid] = { pans: r.pans, share: r.amount - r.bonusAmount };
        mb[mid] = r.bonusAmount;
      });
      d.memberShares = ms;
      d.memberBonuses = mb;
    });
    // Combined pool payouts (one row per member, summed across categories) —
    // SME shares profit across the whole opted-in pool, so a member who applied
    // in Retail can still receive a share of bHNI profit. The per-category cards
    // show where profit was GENERATED; this shows who actually RECEIVES it.
    if (isSME) {
      payload.rows.forEach(r => {
        if (!smeMemberShares[r.memberId]) smeMemberShares[r.memberId] = { pans: 0, share: 0 };
        smeMemberShares[r.memberId].pans  += r.pans;
        smeMemberShares[r.memberId].share += (r.amount - r.bonusAmount);
        smeMemberBonuses[r.memberId] = (smeMemberBonuses[r.memberId] || 0) + r.bonusAmount;
      });
    }
  }

  // Why each member is in the SME payout (allotted / pooled from own application
  // / backer via funding) — drives the "source" badges in the Member payouts
  // table so it's clear where each person's share came from.
  const memberRoles = isSME ? window.memberPoolRoles(sel) : {};

  const myPoolShare = catData.reduce((s, d) => s + (d.memberShares[me?.id]?.share || 0), 0);
  const myBonus     = catData.reduce((s, d) => s + (d.memberBonuses[me?.id] || 0), 0);
  const myTotal     = myPoolShare + myBonus;
  const myPanCount  = catData.reduce((s, d) => s + (d.memberShares[me?.id]?.pans  || 0), 0);

  // Overall summary. totalNet is the pool-only amount left to be split
  // equally; totalBonus is what's carved out and paid directly to allottees;
  // together they are the IPO's whole realised profit (matches groupNetProfit).
  const totalPans     = ipoAllots.length;
  const totalAllotted = ipoAllots.filter(a => a.status === 'allotted').length;
  const totalComboAllotted = combo
    ? (combo.ipoIds || []).reduce((s, pid) => s + D.allotsOfIpo(pid).filter(a => a.status === 'allotted' && comboCatSet.has(a.category)).length, 0)
    : 0;
  const anyAllotted = totalAllotted > 0 || totalComboAllotted > 0;
  const totalNet      = catData.reduce((s, d) => s + d.net, 0);
  const totalBonus    = catData.reduce((s, d) => s + d.bonusTotal, 0);

  const buildWhatsappSummary = () => {
    const labelOf = c => (isSME && c === 'Retail') ? 'Individual' : (CAT_META[c]?.label || c);
    const lines = [`*${ipo.name}* (${ipo.type} IPO)`];
    if (combo) lines.push(`Combo: ${comboPeers.map(x => x.short).join(' + ')} (${(combo.categories || []).join(', ')})`);

    const allottedRows = ipoAllots.filter(a => a.status === 'allotted');
    if (ipo.bandHigh > 0) {
      let shSum = 0, valSum = 0;
      allottedRows.forEach(a => {
        if (a.sellPrice > 0 && a.shares > 0) { shSum += a.shares; valSum += a.sellPrice * a.shares; }
      });
      const avgSell = shSum > 0 ? Math.round(valSum / shSum) : 0;
      const pct = avgSell > 0 ? Math.round((avgSell - ipo.bandHigh) / ipo.bandHigh * 1000) / 10 : null;
      lines.push(avgSell > 0
        ? `Issue: ₹${ipo.bandHigh} · List avg: ₹${avgSell} (${pct >= 0 ? '+' : ''}${pct}%)`
        : `Issue: ₹${ipo.bandHigh}`);
    }

    if (!anyAllotted) {
      lines.push(`Allotted: 0/${totalPans} PANs — better luck next IPO! 🤞`);
      return lines.join('\n');
    }

    const winners = allottedRows.map(a => {
      const p = D.pan(a.pan);
      return `${p?.holder || 'Allottee'} (${labelOf(a.category)})`;
    });
    const shownWinners = winners.slice(0, 6).join(', ') + (winners.length > 6 ? ` +${winners.length - 6} more` : '');
    if (winners.length > 0) lines.push(`Allotted (${totalAllotted}/${totalPans}): ${shownWinners}`);
    else if (combo) lines.push(`Combo allotted (${totalComboAllotted} across ${comboPeers.map(x => x.short).join(' + ')})`);

    const wholeProfit = totalNet + totalBonus;
    if (wholeProfit === 0 && (!combo || !catData.some(d => d.comboSummary && d.comboSummary.totalNet !== 0))) {
      lines.push('Net profit: ₹0 (sold at cost — no payouts)');
      return lines.join('\n');
    }

    const grossTotal = catData.reduce((s, d) => s + (d.gross || 0), 0);
    const taxBrokTotal = catData.reduce((s, d) => s + (d.stcgAmt || 0) + (d.brok || 0), 0);

    const catHeaders = isSME ? ['Cat', 'Allot', 'Gross', 'Net'] : ['Cat', 'Allot', '/PAN', 'Net'];
    const catRows = catData.filter(d => d.total > 0).map(d => {
      if (d.comboSummary) {
        const cs = d.comboSummary;
        return [labelOf(d.cat) + '*', `${d.allotted}/${d.total}`, f(cs.perApp), f(cs.totalNet)];
      }
      return isSME
        ? [labelOf(d.cat), `${d.allotted}/${d.total}`, f(d.gross || 0), f(d.net)]
        : [labelOf(d.cat), `${d.allotted}/${d.total}`, f(d.perPan), f(d.net)];
    });
    catRows.push('---');
    catRows.push(['Gross', '', '', f(grossTotal)]);
    if (taxBrokTotal > 0) catRows.push(['Tax&brok', '', '', '-' + f(taxBrokTotal)]);
    if (totalBonus > 0) catRows.push(['Bonus', String(totalAllotted), '', f(totalBonus)]);
    catRows.push(['Pool', `${totalAllotted}/${totalPans}`, '', f(totalNet)]);
    catRows.push(['Total', '', '', f(wholeProfit)]);

    lines.push('');
    lines.push('*Category & Profit*');
    lines.push(window.fmtWaTable(catHeaders, catRows, { aligns: ['l', 'r', 'r', 'r'], maxCols: [10, 6, 8, 9], gap: ' ' }));

    // Combined member payout table across all categories
    const memMap = {};
    const addMem = (mid, pansCnt, shareAmt, bonusAmt) => {
      if (!memMap[mid]) memMap[mid] = { mid, pans: 0, share: 0, bonus: 0 };
      memMap[mid].pans += pansCnt || 0;
      memMap[mid].share += shareAmt || 0;
      memMap[mid].bonus += bonusAmt || 0;
    };
    if (isSME) {
      Object.entries(smeMemberShares).forEach(([mid, info]) => addMem(mid, info.pans, info.share, smeMemberBonuses[mid] || 0));
    } else {
      catData.forEach(d => {
        Object.entries(d.memberShares).forEach(([mid, info]) => {
          addMem(mid, info.pans, info.share, (d.memberBonuses || {})[mid] || 0);
        });
      });
    }
    const memRows = Object.values(memMap)
      .map(x => ({ ...x, name: D.member(x.mid)?.name || x.mid, total: x.share + x.bonus }))
      .filter(x => x.total !== 0)
      .sort((a, b) => b.total - a.total);
    if (memRows.length > 0) {
      const hasAnyBonus = memRows.some(x => x.bonus > 0);
      lines.push('');
      lines.push('*Member payouts*');
      lines.push(window.fmtWaTable(
        ['Member', 'PANs', 'Total'],
        memRows.map(x => [x.name, String(x.pans), f(x.total) + (x.bonus > 0 ? '*' : '')]),
        { aligns: ['l', 'r', 'r'], maxCols: [13, 4, 11], gap: '  ' }
      ));
      if (hasAnyBonus) lines.push('_* includes allotted-PAN bonus_');
    }

    return lines.join('\n');
  };

  const buildSummaryCardSpec = () => {
    const labelOf = c => (isSME && c === 'Retail') ? 'Individual' : (CAT_META[c]?.label || c);
    const allottedRows = ipoAllots.filter(a => a.status === 'allotted');
    let shSum = 0, valSum = 0;
    allottedRows.forEach(a => { if (a.sellPrice > 0 && a.shares > 0) { shSum += a.shares; valSum += a.sellPrice * a.shares; } });
    const avgSell = shSum > 0 ? Math.round(valSum / shSum) : 0;
    const pct = (ipo.bandHigh > 0 && avgSell > 0) ? Math.round((avgSell - ipo.bandHigh) / ipo.bandHigh * 1000) / 10 : null;
    const subParts = [`${ipo.type} IPO`, `${totalAllotted}/${totalPans} allotted`];
    if (ipo.bandHigh > 0) subParts.push(`Issue ₹${ipo.bandHigh}`);
    if (avgSell > 0) subParts.push(`List avg ₹${avgSell} (${pct >= 0 ? '+' : ''}${pct}%)`);

    const wholeProfit = totalNet + totalBonus;
    const grossTotal = catData.reduce((s, d) => s + (d.gross || 0), 0);
    const taxBrokTotal = catData.reduce((s, d) => s + (d.stcgAmt || 0) + (d.brok || 0), 0);

    const kpis = [
      { label: 'Net profit', value: f(wholeProfit), tone: wholeProfit > 0 ? 'profit' : wholeProfit < 0 ? 'loss' : 'ink' },
      { label: 'Pool split', value: f(totalNet), tone: 'ink' },
    ];
    if (totalBonus > 0) kpis.push({ label: 'Allottee bonus', value: f(totalBonus), tone: 'warn' });
    kpis.push({ label: 'PANs allotted', value: `${totalAllotted}/${totalPans}`, tone: 'brand' });

    const sections = [];
    if (anyAllotted) {
      const catHeaders = isSME ? ['Category', 'Allotted', 'Gross', 'Net Profit'] : ['Category', 'Allotted', 'Share / PAN', 'Net Profit'];
      const catRows = catData.filter(d => d.total > 0).map(d => {
        if (d.comboSummary) {
          const cs = d.comboSummary;
          return [
            labelOf(d.cat) + ' Combo',
            `${cs.totalAllotted}/${cs.totalApps}`,
            { text: f(cs.perApp) + '/app', bold: cs.perApp !== 0 },
            { text: f(cs.totalNet), tone: cs.totalNet > 0 ? 'profit' : cs.totalNet < 0 ? 'loss' : 'muted', bold: true },
          ];
        }
        return isSME
          ? [labelOf(d.cat), `${d.allotted}/${d.total}`, f(d.gross || 0), { text: f(d.net), tone: d.net > 0 ? 'profit' : d.net < 0 ? 'loss' : 'muted', bold: true }]
          : [labelOf(d.cat), `${d.allotted}/${d.total}`, { text: f(d.perPan), bold: d.perPan !== 0 }, { text: f(d.net), tone: d.net > 0 ? 'profit' : d.net < 0 ? 'loss' : 'muted', bold: true }];
      });
      const catFoot = [['Gross gain', '', '', f(grossTotal)]];
      if (taxBrokTotal > 0) catFoot.push(['Tax & brokerage', '', '', { text: '-' + f(taxBrokTotal), tone: 'loss' }]);
      if (totalBonus > 0) catFoot.push(['Allottee bonus', `${totalAllotted} PANs`, '', { text: f(totalBonus), tone: 'warn' }]);
      catFoot.push(['Total net profit', `${totalAllotted}/${totalPans}`, '', { text: f(wholeProfit), tone: wholeProfit >= 0 ? 'profit' : 'loss', bold: true }]);

      sections.push({
        heading: 'Category & Profit Split',
        headers: catHeaders,
        aligns: ['l', 'r', 'r', 'r'],
        colFracs: [0.30, 0.20, 0.25, 0.25],
        rows: catRows,
        footerRows: catFoot,
      });

      const memMap = {};
      const addMem = (mid, pansCnt, shareAmt, bonusAmt) => {
        if (!memMap[mid]) memMap[mid] = { mid, pans: 0, share: 0, bonus: 0 };
        memMap[mid].pans += pansCnt || 0;
        memMap[mid].share += shareAmt || 0;
        memMap[mid].bonus += bonusAmt || 0;
      };
      if (isSME) {
        Object.entries(smeMemberShares).forEach(([mid, info]) => addMem(mid, info.pans, info.share, smeMemberBonuses[mid] || 0));
      } else {
        catData.forEach(d => {
          Object.entries(d.memberShares).forEach(([mid, info]) => addMem(mid, info.pans, info.share, (d.memberBonuses || {})[mid] || 0));
        });
      }
      const memRows = Object.values(memMap)
        .map(x => ({ ...x, name: D.member(x.mid)?.name || x.mid, total: x.share + x.bonus }))
        .filter(x => x.total !== 0)
        .sort((a, b) => b.total - a.total);
      if (memRows.length > 0) {
        sections.push({
          heading: 'Member Payouts',
          headers: ['Member', 'PANs', 'Pool Share', 'Bonus', 'Total Payout'],
          aligns: ['l', 'r', 'r', 'r', 'r'],
          colFracs: [0.34, 0.12, 0.18, 0.16, 0.20],
          rows: memRows.map(x => [
            x.name,
            String(x.pans),
            f(x.share),
            x.bonus > 0 ? { text: '+' + f(x.bonus), tone: 'warn' } : { text: '—', tone: 'muted' },
            { text: f(x.total), tone: x.total >= 0 ? 'profit' : 'loss', bold: true },
          ]),
        });
      }
    }

    return {
      title: ipo.name,
      subtitle: subParts.join(' · '),
      badges: allottedRows.map(a => `${D.pan(a.pan)?.holder || 'Allottee'} (${labelOf(a.category)})`),
      kpis,
      sections,
      footnote: totalAllotted === 0 ? 'No PANs allotted in this IPO — better luck next time!' : 'Generated by IPO Pool',
    };
  };

  const shareSummaryPng = async (forceDownload = false) => {
    if (!window.SummaryCardPng) return;
    const filename = `ipopool-${String(ipo?.short || 'summary').toLowerCase().replace(/[^a-z0-9]+/g, '-')}.png`;
    const mode = await window.SummaryCardPng.copyOrDownload(buildSummaryCardSpec(), filename, forceDownload);
    if (mode === 'copied' || mode === 'downloaded') {
      setPngStatus(mode);
      setTimeout(() => setPngStatus(''), 2000);
    }
  };

  const copyWhatsappSummary = async () => {
    const msg = buildWhatsappSummary();
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) await navigator.clipboard.writeText(msg);
      else if (window.prompt) window.prompt('Copy WhatsApp summary:', msg);
    } catch (e) {
      try { if (window.prompt) window.prompt('Copy WhatsApp summary:', msg); } catch (_) {}
    }
    setCopiedSummary(true);
    setTimeout(() => setCopiedSummary(false), 1800);
  };

  // Build settlement rows and save to Supabase. Delegates the actual row/
  // panRow computation to window.buildFinalizePayload (db.js) -- the same
  // function the Settings screen's backfill repair reuses for every
  // historical IPO -- so this screen's live Finalize can never compute a
  // different payload than that repair does.
  const finalizePayouts = async () => {
    setFinalizing(true); setFinalErr('');
    try {
      if (combo && D.mutations.finalizeComboPayouts) {
        if (!anyAllotted) {
          setFinalErr('Nothing to distribute yet — mark the allotment results first.'); setFinalizing(false); return;
        }
        await D.mutations.finalizeComboPayouts(combo.id);
        navigate('settlement', { id: sel });
        return;
      }
      const payload = window.buildFinalizePayload(sel);
      if (payload.rows.length === 0 && totalAllotted === 0) {
        setFinalErr('Nothing to distribute yet — mark the allotment results first.'); setFinalizing(false); return;
      }
      await D.mutations.createSettlements(sel, payload.rows, payload.rates, payload.panRows);
      navigate('settlement', { id: sel });
    } catch (e) {
      setFinalErr(e.message || 'Failed to save settlements.');
      setFinalizing(false);
    }
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 18 }}>

      {/* IPO selector pills */}
      <div style={{ display: 'flex', gap: 10, overflowX: 'auto', paddingBottom: 2, alignItems: 'center' }}>
        {listedPools.length > 8 && (
          <JumpToIpo pools={listedPools} value={sel} onChange={ipoId => {
            if (settledPools.some(p => p.ipo === ipoId)) setShowSettled(true);
            setSel(ipoId);
          }} />
        )}
        {stripPools(visiblePools, sel).map(p => {
          const ip = D.ipo(p.ipo);
          const active = p.ipo === sel;
          return (
            <button key={p.ipo} onClick={() => setSel(p.ipo)} style={{
              display: 'flex', alignItems: 'center', gap: 10, padding: '10px 14px', borderRadius: 'var(--r-md)', flexShrink: 0,
              border: '1px solid', borderColor: active ? 'var(--brand)' : 'var(--border)',
              background: active ? 'var(--brand-tint)' : 'var(--surface)', cursor: 'pointer',
              opacity: p.status === 'Settled' ? 0.72 : 1,
            }}>
              <IpoLogo ipo={ip} size={30} />
              <div style={{ textAlign: 'left' }}>
                <div style={{ fontSize: 13, fontWeight: 700, color: active ? 'var(--brand)' : 'var(--ink)' }}>{ip.short}</div>
                <div style={{ fontSize: 11, color: 'var(--ink-3)', display: 'flex', gap: 4, marginTop: 2 }}>
                  <Badge tone={ip.type === 'SME' ? 'sme' : 'mainboard'} style={{ fontSize: 10 }}>{ip.type}</Badge>
                  <Badge tone={p.status === 'Settled' ? 'profit' : 'warn'} style={{ fontSize: 10 }}>{p.status}</Badge>
                </div>
              </div>
            </button>
          );
        })}
        {settledPools.length > 0 && activeTabPools.length > 0 && (
          <Button variant="ghost" size="sm" style={{ flexShrink: 0 }}
            onClick={() => {
              const next = !showSettled;
              setShowSettled(next);
              if (!next && settledPools.some(p => p.ipo === sel)) setSel(activeTabPools[0]?.ipo);
            }}>
            {effectiveShow ? 'Hide settled' : `Show settled (${settledPools.length})`}
          </Button>
        )}
        <Button variant={combo ? 'soft' : 'ghost'} size="sm" icon="pool" style={{ flexShrink: 0 }}
          onClick={() => setLinkModalOpen(true)}>
          {combo ? `Combo (${comboPeers.length})` : 'Link IPOs'}
        </Button>
      </div>

      {/* Linked combo pool banner & combined estimation strip */}
      {combo && (
        <Card pad={14} style={{ background: 'var(--brand-tint)', border: '1px solid var(--brand)', display: 'flex', flexDirection: 'column', gap: 10 }}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap' }}>
            <div style={{ fontSize: 12.5, color: 'var(--ink-2)', lineHeight: 1.5 }}>
              <strong style={{ color: 'var(--brand)' }}>Linked combo pool{combo.name ? ` · ${combo.name}` : ''}:</strong>{' '}
              Combining {(combo.categories || []).join(', ')} across{' '}
              <strong>{comboPeers.map(x => x.short).join(' + ')}</strong> so profits/losses split equally per application across all linked IPOs.
            </div>
            <div style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
              {comboPeers.filter(x => x.id !== sel).map(x => (
                <Button key={x.id} variant="ghost" size="sm" onClick={() => setSel(x.id)}>Open {x.short} ›</Button>
              ))}
              <Button variant="ghost" size="sm" onClick={() => setLinkModalOpen(true)}>Edit link</Button>
            </div>
          </div>
          {catData.filter(d => d.comboSummary && d.comboSummary.totalApps > 0).map(d => {
            const cs = d.comboSummary;
            const roiPct = cs.totalCapital > 0 ? +((cs.totalNet / cs.totalCapital) * 100).toFixed(2) : null;
            return (
              <div key={d.cat} style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(125px, 1fr))', gap: 8, paddingTop: 10, borderTop: '1px solid var(--border)' }}>
                <div style={{ background: 'var(--surface)', borderRadius: 'var(--r-sm)', padding: '8px 10px', border: '1px solid var(--border)' }}>
                  <div style={{ fontSize: 10.5, fontWeight: 700, color: 'var(--ink-3)', textTransform: 'uppercase' }}>Combined {d.cat}</div>
                  <div className="num" style={{ fontSize: 15.5, fontWeight: 800, marginTop: 2 }}>{cs.totalApps} applied</div>
                  <div style={{ fontSize: 11, color: 'var(--ink-3)' }}>{cs.totalAllotted} allotted · {cs.perIpo.map(pi => `${D.ipo(pi.ipoId)?.short || ''}: ${pi.applied}`).join(' + ')}</div>
                </div>
                <div style={{ background: 'var(--surface)', borderRadius: 'var(--r-sm)', padding: '8px 10px', border: '1px solid var(--border)' }}>
                  <div style={{ fontSize: 10.5, fontWeight: 700, color: 'var(--ink-3)', textTransform: 'uppercase' }}>Total capital</div>
                  <div className="num" style={{ fontSize: 15.5, fontWeight: 800, marginTop: 2 }}>{cs.totalCapital > 0 ? f(cs.totalCapital, { compact: true }) : '—'}</div>
                  <div style={{ fontSize: 11, color: 'var(--ink-3)' }}>{cs.avgCapital > 0 ? `~${f(cs.avgCapital, { compact: true })} / app` : 'set lot value to estimate'}</div>
                </div>
                <div style={{ background: 'var(--surface)', borderRadius: 'var(--r-sm)', padding: '8px 10px', border: '1px solid var(--border)' }}>
                  <div style={{ fontSize: 10.5, fontWeight: 700, color: 'var(--ink-3)', textTransform: 'uppercase' }}>Profit / app</div>
                  <div className="num" style={{ fontSize: 15.5, fontWeight: 800, color: cs.perApp >= 0 ? 'var(--profit)' : 'var(--loss)', marginTop: 2 }}>{f(cs.perApp)}</div>
                  <div style={{ fontSize: 11, color: 'var(--ink-3)' }}>{f(cs.totalNet, { compact: true })} ÷ {cs.totalApps}</div>
                </div>
                <div style={{ background: 'var(--surface)', borderRadius: 'var(--r-sm)', padding: '8px 10px', border: '1px solid var(--border)' }}>
                  <div style={{ fontSize: 10.5, fontWeight: 700, color: 'var(--ink-3)', textTransform: 'uppercase' }}>Est. / ₹1 Lakh</div>
                  <div className="num" style={{ fontSize: 15.5, fontWeight: 800, color: cs.perLakh > 0 ? 'var(--profit)' : cs.perLakh < 0 ? 'var(--loss)' : 'var(--ink)', marginTop: 2 }}>
                    {cs.perLakh != null ? f(cs.perLakh) : '—'}
                  </div>
                  <div style={{ fontSize: 11, color: 'var(--ink-3)' }}>{roiPct != null ? `${roiPct >= 0 ? '+' : ''}${roiPct}% return` : 'per ₹1 L deployed'}</div>
                </div>
              </div>
            );
          })}
        </Card>
      )}

      {/* Settled banner */}
      {pool?.status === 'Settled' && (
        <div style={{ display: 'flex', alignItems: 'center', gap: 12, padding: '13px 18px', background: 'var(--profit-soft)', borderRadius: 'var(--r-lg)', border: '1px solid var(--profit)', flexWrap: 'wrap' }}>
          <Icon name="check" size={18} color="var(--profit)" />
          <div style={{ flex: 1, minWidth: 180 }}>
            <div style={{ fontSize: 13.5, fontWeight: 800, color: 'var(--profit)' }}>This pool is fully settled</div>
            <div style={{ fontSize: 12, color: 'var(--ink-3)' }}>All payouts have been distributed. This pool is read-only.</div>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            <Button variant="ghost" size="sm" icon={copiedSummary ? 'check' : 'copy'} onClick={copyWhatsappSummary}>
              {copiedSummary ? 'Copied text' : 'Copy text'}
            </Button>
            <Button variant="ghost" size="sm" icon={pngStatus ? 'check' : 'spark'} onClick={() => shareSummaryPng(false)}>
              {pngStatus === 'copied' ? 'Copied PNG' : pngStatus === 'downloaded' ? 'Saved PNG' : 'Copy image'}
            </Button>
            <IconButton name="download" size={32} tip="Download PNG summary card" onClick={() => shareSummaryPng(true)} />
            <Button variant="ghost" size="sm" icon="ledger" onClick={() => navigate('settlement', { id: sel })}>View ledger</Button>
          </div>
        </div>
      )}

      {/* Top quick-action bar so admin doesn't need to scroll past category breakdowns */}
      {pool?.status !== 'Settled' && totalPans > 0 && (() => {
        const noProfit = totalNet === 0 && totalBonus === 0;
        const hasLedgerRows = D.settlements.some(s => s.ipo === sel);
        return (
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, padding: '10px 16px', background: 'var(--surface)', borderRadius: 'var(--r-md)', border: '1px solid var(--border)', flexWrap: 'wrap' }}>
            <div style={{ fontSize: 12.5, color: 'var(--ink-2)', fontWeight: 600 }}>
              {!anyAllotted
                ? 'No allotments recorded for this IPO.'
                : hasLedgerRows
                  ? 'Settlement ledger generated for this IPO.'
                  : (noProfit ? 'Allotted shares sold at cost — ready to mark settled.' : 'Split reviewed? Finalize payouts or share the summary.')}
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
              <Button variant="ghost" size="sm" icon={copiedSummary ? 'check' : 'copy'} onClick={copyWhatsappSummary}>
                {copiedSummary ? 'Copied text' : 'Copy text'}
              </Button>
              <Button variant="ghost" size="sm" icon={pngStatus ? 'check' : 'spark'} onClick={() => shareSummaryPng(false)}>
                {pngStatus === 'copied' ? 'Copied PNG' : pngStatus === 'downloaded' ? 'Saved PNG' : 'Copy image'}
              </Button>
              <IconButton name="download" size={32} tip="Download PNG summary card" onClick={() => shareSummaryPng(true)} />
              {anyAllotted && hasLedgerRows && <Button variant="ghost" size="sm" icon="ledger" onClick={() => navigate('settlement', { id: sel })}>View ledger ›</Button>}
              {anyAllotted && (
                <Button variant={noProfit ? 'ghost' : 'primary'} size="sm" icon="check" onClick={() => setConfirmFinal(true)}>
                  {noProfit ? 'Mark settled ›' : hasLedgerRows ? (combo ? 'Re-finalize combo ›' : 'Re-finalize ›') : (combo ? 'Finalize combo ›' : 'Finalize payouts ›')}
                </Button>
              )}
            </div>
          </div>
        );
      })()}

      {/* Your combined share */}
      {myTotal !== 0 && (
        <div style={{ display: 'flex', alignItems: 'center', gap: 14, padding: '14px 20px', background: 'var(--brand-tint)', borderRadius: 'var(--r-lg)', border: '1.5px solid var(--brand)' }}>
          <Avatar name={me.name} hue={me.avatarHue} size={44} you />
          <div style={{ flex: 1 }}>
            <div style={{ fontSize: 13, color: 'var(--ink-2)', fontWeight: 600 }}>Your combined share across all categories</div>
            <div style={{ fontSize: 12, color: 'var(--ink-3)', marginTop: 2 }}>
              {catData.filter(d => d.memberShares[me?.id]).map(d => {
                const r = d.memberShares[me.id];
                // SME splits by lots/head, not a flat per-PAN figure, so show
                // the member's actual share for the category instead of "× perPan".
                if (isSME) return `${CAT_META[d.cat]?.label || d.cat}: ${f(r.share)}${r.pans > 1 ? ` (${r.pans} PANs)` : ''}`;
                // The remainder rupees go one each to the first few PANs, so a
                // share can be ₹1 above pans × perPan — say so rather than
                // show "1 PAN × ₹217" next to a ₹218 total.
                const extra = (r.share || 0) - r.pans * d.perPan;
                return `${CAT_META[d.cat]?.label || d.cat}: ${r.pans} PAN${r.pans > 1 ? 's' : ''} × ${f(d.perPan)}`
                  + (extra !== 0 ? ` + ${f(extra)} rounding` : '');
              }).join(' · ')}
              {myBonus > 0 && <span style={{ color: 'var(--warn)', fontWeight: 700 }}> · +{f(myBonus)} allotted-PAN bonus</span>}
            </div>
          </div>
          <div className="num" style={{ fontSize: 30, fontWeight: 800, color: 'var(--brand)' }}>{f(myTotal)}</div>
        </div>
      )}

      {/* Overall KPI summary */}
      <div className="pool-summary" style={{ display: 'grid', gridTemplateColumns: 'repeat(4,1fr)', gap: 14 }}>
        {[
          { label: 'PANs applied',  value: totalPans,                       icon: 'pan',    tone: 'neutral' },
          { label: 'Allotted',      value: totalAllotted,                   icon: 'check',  tone: 'info' },
          { label: 'Net profit',    value: f(totalNet + totalBonus, { compact: true }), icon: 'trend', tone: (totalNet + totalBonus) >= 0 ? 'profit' : 'loss' },
          { label: 'Your share',    value: f(myTotal),                      icon: 'wallet', tone: 'brand' },
        ].map(s => (
          <Card key={s.label} pad={16} style={{ background: s.tone === 'brand' ? 'var(--brand-tint)' : 'var(--surface)', borderColor: s.tone === 'brand' ? 'var(--brand)' : 'var(--border)' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 10 }}>
              <div style={{ width: 28, height: 28, borderRadius: 7, background: s.tone === 'brand' ? 'var(--brand)' : 'var(--bg)', color: s.tone === 'brand' ? '#fff' : 'var(--ink-2)', display: 'grid', placeItems: 'center' }}>
                <Icon name={s.icon} size={15} />
              </div>
              <span style={{ fontSize: 12, color: 'var(--ink-2)', fontWeight: 600 }}>{s.label}</span>
            </div>
            <div className="num" style={{ fontSize: 22, fontWeight: 800, color: s.tone === 'profit' ? 'var(--profit)' : s.tone === 'loss' ? 'var(--loss)' : s.tone === 'brand' ? 'var(--brand)' : 'var(--ink)' }}>{s.value}</div>
          </Card>
        ))}
      </div>

      {/* Total profit summary band */}
      {totalNet !== 0 && (
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '11px 18px', background: totalNet > 0 ? 'var(--profit-soft)' : 'var(--loss-soft)', borderRadius: 'var(--r-md)', border: `1px solid ${totalNet > 0 ? 'var(--profit)' : 'var(--loss)'}` }}>
          <span style={{ fontSize: 13.5, fontWeight: 700, color: 'var(--ink-2)' }}>{totalNet > 0 ? 'Total net profit across all categories' : 'Total net loss across all categories'}</span>
          <span className="num" style={{ fontSize: 20, fontWeight: 800, color: totalNet > 0 ? 'var(--profit)' : 'var(--loss)' }}>{f(totalNet)}</span>
        </div>
      )}

      {/* No profit at all: allotted shares sold at (or below) cost, nothing to
          distribute. Make that explicit instead of leaving empty category cards
          that read like something is pending. */}
      {totalNet === 0 && totalBonus === 0 && totalAllotted > 0 && (
        <div style={{ display: 'flex', alignItems: 'center', gap: 12, padding: '12px 18px', background: 'var(--surface-2)', borderRadius: 'var(--r-md)', border: '1px solid var(--border)' }}>
          <Icon name="info" size={18} color="var(--ink-3)" />
          <div style={{ fontSize: 13, color: 'var(--ink-2)' }}>
            <strong>No profit on this IPO.</strong> The allotted shares sold at cost, so there's nothing to distribute or settle here.
          </div>
        </div>
      )}

      {/* SME split explainer */}
      {isSME && (
        <div style={{ display: 'flex', gap: 10, padding: '11px 16px', background: 'var(--info-soft)', borderRadius: 'var(--r-md)', border: '1px solid var(--info)', alignItems: 'flex-start' }}>
          <Icon name="pool" size={16} color="var(--info)" />
          <div style={{ fontSize: 12.5, color: 'var(--ink-2)', lineHeight: 1.55 }}>
            <strong>SME lot-based pooling.</strong> Each category's profit is shared across the opted-in pool by lots, capped at that category's lot level: Retail is per head, sHNI caps everyone at the sHNI level (so sHNI and bHNI tie), and bHNI uses full lots applied. PANs opted out (set on the PAN) take only the equal share of their own category.
          </div>
        </div>
      )}

      {/* Per-category breakdown */}
      {catData.map(d => {
        const meta    = CAT_META[d.cat] || { label: d.cat, tone: 'neutral', desc: '', textColor: 'var(--ink-2)' };
        // A category can legitimately have all its profit go to the bonus
        // (net rounds to 0 after a high bonus rate) and still have real
        // money to show -- not just an empty "no allotments" category. A
        // real LOSS (net < 0) counts too: it must still show its breakdown
        // and split, not be mistaken for "no allotments in this category".
        const cs = d.comboSummary;
        const hasProfit = cs ? (cs.totalNet !== 0 || cs.totalBonus > 0) : (d.net !== 0 || d.bonusTotal > 0);
        const effPerPan = cs ? cs.perApp : d.perPan;
        return (
          <Card key={d.cat} pad={0} style={{ borderColor: hasProfit ? 'var(--border)' : 'var(--border)', overflow: 'hidden' }}>
            {/* Category header */}
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '14px 20px', borderBottom: '1px solid var(--border)', background: hasProfit ? 'var(--surface-2)' : 'var(--surface)' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
                <Badge tone={meta.tone} style={{ fontSize: 13, padding: '4px 12px', fontWeight: 800 }}>{meta.label}</Badge>
                {cs && <Badge tone="brand" icon="pool" style={{ fontSize: 10.5 }}>Combo ({cs.totalApps} apps)</Badge>}
                <span style={{ fontSize: 13, color: 'var(--ink-3)' }}>{meta.desc}</span>
              </div>
              <div style={{ display: 'flex', gap: 18 }}>
                <div style={{ textAlign: 'right' }}>
                  <div style={{ fontSize: 10.5, color: 'var(--ink-3)', fontWeight: 700, textTransform: 'uppercase', letterSpacing: '.04em' }}>PANs applied</div>
                  <div className="num" style={{ fontSize: 18, fontWeight: 800 }}>{d.total}{cs ? <span style={{ fontSize: 11, color: 'var(--ink-3)', fontWeight: 600 }}> / {cs.totalApps}</span> : ''}</div>
                </div>
                <div style={{ textAlign: 'right' }}>
                  <div style={{ fontSize: 10.5, color: 'var(--ink-3)', fontWeight: 700, textTransform: 'uppercase', letterSpacing: '.04em' }}>Allotted</div>
                  <div className="num" style={{ fontSize: 18, fontWeight: 800, color: (cs ? cs.totalAllotted : d.allotted) > 0 ? 'var(--profit)' : 'var(--ink-3)' }}>{d.allotted}{cs ? <span style={{ fontSize: 11, color: 'var(--ink-3)', fontWeight: 600 }}> / {cs.totalAllotted}</span> : ''}</div>
                </div>
                {hasProfit && !isSME && (
                  <div style={{ textAlign: 'right' }}>
                    <div style={{ fontSize: 10.5, color: 'var(--ink-3)', fontWeight: 700, textTransform: 'uppercase', letterSpacing: '.04em' }}>{cs ? 'Per app (Combo)' : 'Per PAN'}</div>
                    <div className="num" style={{ fontSize: 18, fontWeight: 800, color: meta.textColor }}>{f(effPerPan)}</div>
                  </div>
                )}
                {hasProfit && isSME && (
                  <div style={{ textAlign: 'right' }}>
                    <div style={{ fontSize: 10.5, color: 'var(--ink-3)', fontWeight: 700, textTransform: 'uppercase', letterSpacing: '.04em' }}>Net profit</div>
                    <div className="num" style={{ fontSize: 18, fontWeight: 800, color: meta.textColor }}>{f(d.net)}</div>
                  </div>
                )}
              </div>
            </div>

            {d.totalCapital > 0 && (
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 14, flexWrap: 'wrap', padding: '9px 20px', borderBottom: '1px solid var(--border)', background: 'var(--surface)', fontSize: 12 }}>
                <div style={{ display: 'flex', gap: 14, flexWrap: 'wrap', alignItems: 'center', color: 'var(--ink-2)' }}>
                  <span>
                    Applied: <strong className="num" style={{ color: 'var(--ink)' }}>{cs ? cs.totalApps : d.total}</strong>
                    {cs && <span style={{ color: 'var(--ink-3)' }}> ({cs.totalAllotted} allotted)</span>}
                  </span>
                  <span>
                    Capital: <strong className="num" style={{ color: 'var(--ink)' }}>{f(d.totalCapital, { compact: true })}</strong>
                    {d.avgCapital > 0 && <span style={{ color: 'var(--ink-3)' }}> (~{f(d.avgCapital, { compact: true })}/app)</span>}
                  </span>
                  {!isSME && (
                    <span>
                      Profit / app: <strong className="num" style={{ color: effPerPan >= 0 ? 'var(--profit)' : 'var(--loss)' }}>{f(effPerPan)}</strong>
                    </span>
                  )}
                </div>
                {d.perLakh != null && (
                  <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6, background: 'var(--surface-2)', padding: '3px 10px', borderRadius: 999, border: '1px solid var(--border)' }}>
                    <span style={{ color: 'var(--ink-3)', fontWeight: 700 }}>Est. / ₹1 Lakh:</span>
                    <strong className="num" style={{ color: d.perLakh > 0 ? 'var(--profit)' : d.perLakh < 0 ? 'var(--loss)' : 'var(--ink)' }}>{f(d.perLakh)}</strong>
                    <span style={{ color: 'var(--ink-3)', fontSize: 11 }}>
                      ({d.totalCapital > 0 ? `${(((cs ? cs.totalNet : d.net) / d.totalCapital) * 100) >= 0 ? '+' : ''}${(((cs ? cs.totalNet : d.net) / d.totalCapital) * 100).toFixed(2)}%` : '0%'})
                    </span>
                  </div>
                )}
              </div>
            )}

            {!hasProfit ? (
              /* No profit generated in this category */
              <div style={{ display: 'flex', alignItems: 'center', gap: 12, padding: '18px 20px', color: 'var(--ink-3)' }}>
                <div style={{ width: 36, height: 36, borderRadius: 9, background: 'var(--bg)', display: 'grid', placeItems: 'center' }}><Icon name="x" size={18} /></div>
                <div>
                  <div style={{ fontSize: 13.5, fontWeight: 700 }}>
                    {d.allotted > 0 ? `${meta.label}: allotted, but no profit` : `No allotments in ${meta.label} category`}
                  </div>
                  <div style={{ fontSize: 12, marginTop: 2 }}>
                    {isSME
                      ? `${d.total} PAN${d.total !== 1 ? 's' : ''} applied — these still share the SME pool (see Member payouts below).`
                      : d.allotted > 0
                        ? `${d.allotted} PAN${d.allotted !== 1 ? 's' : ''} allotted but sold at cost — nothing to distribute for this group.`
                        : `${d.total} PAN${d.total !== 1 ? 's' : ''} applied — no profit distribution for this group.`}
                  </div>
                </div>
              </div>
            ) : (
              <div className="pool-main" style={{ display: 'grid', gridTemplateColumns: isSME ? '1fr' : '1fr 1fr', gap: 0 }}>
                {/* Profit breakdown */}
                <div style={{ padding: '16px 20px', borderRight: isSME ? 'none' : '1px solid var(--border)' }}>
                  <div style={{ fontSize: 13, fontWeight: 800, marginBottom: 12 }}>Profit breakdown</div>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 0 }}>
                    {[
                      ['Gross profit', d.gross, 'var(--ink)'],
                      [`STCG (${stcgRate}%)`, -d.stcgAmt, 'var(--loss)'],
                      ...(d.bonusTotal > 0 ? [[`Allotted-PAN bonus (${d.bonusRate}%, kept personally)`, -d.bonusTotal, 'var(--warn)']] : []),
                      [categories.length > 1 ? 'Brokerage (share)' : 'Brokerage', -d.brok, 'var(--loss)'],
                    ].map(([l, v, c]) => (
                      <div key={l} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '9px 0', borderBottom: '1px solid var(--border)' }}>
                        <span style={{ fontSize: 12.5, color: 'var(--ink-2)', fontWeight: 600 }}>{l}</span>
                        <span className="num" style={{ fontSize: 13, fontWeight: 800, color: c }}>{v < 0 ? '-' : ''}{f(Math.abs(v))}</span>
                      </div>
                    ))}
                  </div>
                  <div style={{ marginTop: 10, padding: '10px 14px', background: 'var(--brand-tint)', borderRadius: 'var(--r-md)', display: 'flex', justifyContent: 'space-between', alignItems: 'baseline' }}>
                    {cs ? (
                      <>
                        <div>
                          <div style={{ fontSize: 12, color: 'var(--ink-2)', fontWeight: 600 }}>Combo {f(cs.totalNet)} ÷ {cs.totalApps} apps</div>
                          <div style={{ fontSize: 11, color: 'var(--ink-3)', marginTop: 2 }}>
                            {cs.perIpo.map(pi => `${D.ipo(pi.ipoId)?.short || ''}: ${pi.allotted}/${pi.applied} (${f(pi.net, { compact: true })})`).join(' · ')}
                          </div>
                        </div>
                        <div className="num" style={{ fontSize: 22, fontWeight: 800, color: 'var(--brand)' }}>{f(cs.perApp)}<span style={{ fontSize: 12, fontWeight: 600, color: 'var(--ink-3)' }}>/app</span></div>
                      </>
                    ) : isSME ? (
                      <>
                        <div>
                          <div style={{ fontSize: 12, color: 'var(--ink-2)', fontWeight: 600 }}>
                            Split {d.cat === 'bHNI' ? 'by lots applied' : d.cat === 'sHNI' ? 'by lots, capped at sHNI level' : 'per head (equal)'}
                          </div>
                          <div style={{ fontSize: 11, color: 'var(--ink-3)', marginTop: 2 }}>
                            shared across the opted-in pool
                          </div>
                        </div>
                        <div className="num" style={{ fontSize: 20, fontWeight: 800, color: 'var(--brand)' }}>{f(d.net)}</div>
                      </>
                    ) : (
                      <>
                        <div>
                          <div style={{ fontSize: 12, color: 'var(--ink-2)', fontWeight: 600 }}>Net ÷ {d.total} PANs</div>
                          {d.remainder > 0 && (
                            <div style={{ fontSize: 11, color: 'var(--ink-3)', marginTop: 2 }}>
                              {d.remainder} PAN{d.remainder !== 1 ? 's' : ''} get ₹1 extra so every rupee is shared
                            </div>
                          )}
                        </div>
                        <div className="num" style={{ fontSize: 22, fontWeight: 800, color: 'var(--brand)' }}>{f(d.perPan)}<span style={{ fontSize: 12, fontWeight: 600, color: 'var(--ink-3)' }}>/PAN</span></div>
                      </>
                    )}
                  </div>
                </div>

                {/* Member shares in this category (Mainboard: per-category equal.
                    SME shares across the whole pool, shown in one combined table below.) */}
                {!isSME && (
                  <div>
                    <div style={{ padding: '16px 20px 10px', fontSize: 13, fontWeight: 800 }}>Member shares ({meta.label})</div>
                    <MemberSharesTable D={D} shares={d.memberShares} bonuses={d.memberBonuses} f={f}
                      onSelectMember={mid => setInspectMember({ memberId: mid, category: d.cat })} />
                  </div>
                )}
              </div>
            )}
          </Card>
        );
      })}

      {/* Combined member payouts (SME) — who actually receives what, across the
          whole opted-in pool (Retail PANs can receive bHNI/sHNI profit, etc.). */}
      {isSME && Object.keys(smeMemberShares).length > 0 && (
        <Card pad={0} style={{ overflow: 'hidden' }}>
          <div style={{ padding: '14px 20px', borderBottom: '1px solid var(--border)', background: 'var(--surface-2)' }}>
            <div style={{ fontSize: 13.5, fontWeight: 800 }}>Member payouts</div>
            <div style={{ fontSize: 12, color: 'var(--ink-3)', marginTop: 2 }}>Each member's total share across the SME pool</div>
            <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', marginTop: 8 }}>
              <Badge tone="profit" icon="check" style={{ fontSize: 9.5, padding: '1px 6px' }}>Allotted</Badge>
              <span style={{ fontSize: 10.5, color: 'var(--ink-3)' }}>got an allotment</span>
              <Badge tone="info" icon="pan" style={{ fontSize: 9.5, padding: '1px 6px' }}>Pooled</Badge>
              <span style={{ fontSize: 10.5, color: 'var(--ink-3)' }}>share from own application</span>
              <Badge tone="brand" icon="groups" style={{ fontSize: 9.5, padding: '1px 6px' }}>Backer</Badge>
              <span style={{ fontSize: 10.5, color: 'var(--ink-3)' }}>share from funding another PAN</span>
            </div>
          </div>
          <MemberSharesTable D={D} shares={smeMemberShares} bonuses={smeMemberBonuses} f={f} roles={memberRoles}
            onSelectMember={mid => setInspectMember({ memberId: mid, category: null })} />
        </Card>
      )}

      {/* Allotted PANs list */}
      {ipoAllots.some(a => a.status === 'allotted') && (
        <Card pad={20}>
          <SectionTitle title="Allotted PANs" sub="Shares received and sold on listing day" />
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(230px,1fr))', gap: 12, marginTop: 12 }}>
            {ipoAllots.filter(a => a.status === 'allotted').map((a, i) => {
              const panObj = D.pan(a.pan);
              const m = panObj ? D.member(panObj.member) : null;
              const meta = CAT_META[a.category] || { label: a.category, tone: 'neutral' };
              return (
                <div key={i} style={{ display: 'flex', alignItems: 'center', gap: 12, padding: 14, border: '1px solid var(--border)', borderRadius: 'var(--r-md)', background: 'var(--surface-2)' }}>
                  <div style={{ width: 38, height: 38, borderRadius: 10, background: m ? `hsl(${m.avatarHue} 55% 52%)` : 'var(--brand)', color: '#fff', display: 'grid', placeItems: 'center', fontWeight: 800, fontSize: 12, flexShrink: 0 }}>
                    {panObj ? D.initials(panObj.holder) : '?'}
                  </div>
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ fontSize: 13, fontWeight: 700 }}>{panObj?.holder || a.pan}</div>
                    <div style={{ fontSize: 11.5, color: 'var(--ink-3)', display: 'flex', gap: 5, alignItems: 'center', marginTop: 2 }}>
                      <Badge tone={meta.tone} style={{ fontSize: 10 }}>{meta.label}</Badge>
                      {a.shares.toLocaleString('en-IN')} shares · {m?.name.split(' ')[0]}
                    </div>
                  </div>
                  <div className="num" style={{ fontSize: 14, fontWeight: 800, color: a.gain < 0 ? 'var(--loss)' : 'var(--profit)', whiteSpace: 'nowrap' }}>{a.gain > 0 ? '+' : ''}{f(a.gain, { compact: true })}</div>
                </div>
              );
            })}
          </div>
        </Card>
      )}

      {/* Finalize payouts. totalNet !== 0 (not just > 0) so a loss-only pool
          can still be finalized -- a loss is distributed exactly like a
          profit, it just isn't hidden behind a "profit found" gate. */}
      {anyAllotted && pool?.status !== 'Settled' && (() => {
        const noProfit = totalNet === 0 && totalBonus === 0 && (!combo || totalComboAllotted === 0);
        return (
        <div style={{ padding: '16px 20px', background: noProfit ? 'var(--surface-2)' : 'var(--brand-tint)', borderRadius: 'var(--r-lg)', border: `1.5px solid ${noProfit ? 'var(--border)' : 'var(--brand)'}`, display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 16, flexWrap: 'wrap' }}>
          <div>
            <div style={{ fontSize: 14, fontWeight: 800 }}>{noProfit ? 'Close out this IPO' : combo ? `Ready to distribute combo (${comboPeers.map(x => x.short).join(' + ')})` : (totalNet >= 0 ? 'Ready to distribute' : 'Ready to settle (loss)')}</div>
            <div style={{ fontSize: 12.5, color: 'var(--ink-2)', marginTop: 3 }}>
              {noProfit
                ? 'No profit to distribute — finalizing records zero payouts and marks the pool settled, so it moves out of the active list.'
                : isSME
                ? catData.filter(d => d.net !== 0 || (d.comboSummary && d.comboSummary.totalNet !== 0)).map(d => `${d.cat}: ${f(d.comboSummary ? d.comboSummary.totalNet : d.net)} ${d.cat === 'bHNI' ? 'by lots' : d.cat === 'sHNI' ? 'capped lots' : 'per head'}`).join(' · ')
                : catData.filter(d => d.net !== 0 || (d.comboSummary && d.comboSummary.totalNet !== 0)).map(d => d.comboSummary ? `${d.cat} combo: ${f(d.comboSummary.perApp)}/app × ${d.comboSummary.totalApps} apps` : `${d.cat}: ${f(d.perPan)}/PAN × ${d.total} applicants`).join(' · ')}
            </div>
            {finalErr && <div style={{ fontSize: 12.5, color: 'var(--loss)', marginTop: 4, fontWeight: 600 }}>{finalErr}</div>}
          </div>
          <Button variant={noProfit ? 'ghost' : 'primary'} icon="check"
            onClick={() => setConfirmFinal(true)}
            style={{ flexShrink: 0 }}>
            {noProfit ? 'Mark settled →' : combo ? 'Finalize combo →' : 'Finalize payouts →'}
          </Button>
        </div>
        );
      })()}

      {/* Confirm finalize dialog */}
      {confirmFinal && (() => {
        const uniqueMembers = new Set(catData.flatMap(d => Object.keys(d.memberShares))).size;
        const totalPayout = totalNet + totalBonus;
        return (
        <div className="modal-overlay" onClick={e => { if (e.target === e.currentTarget) setConfirmFinal(false); }}
          style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,.45)', zIndex: 70, display: 'grid', placeItems: 'center', padding: 16 }}>
          <div className="modal-card" style={{ background: 'var(--surface)', borderRadius: 'var(--r-lg)', width: '100%', maxWidth: 400, padding: 24, boxShadow: 'var(--sh-pop)', display: 'flex', flexDirection: 'column', gap: 14, animation: 'popIn .22s cubic-bezier(.2,.7,.3,1)' }}>
            <div style={{ fontSize: 16, fontWeight: 800 }}>{totalNet === 0 && totalBonus === 0 ? 'Mark this IPO settled?' : 'Finalize payouts?'}</div>
            <div style={{ fontSize: 13.5, color: 'var(--ink-2)', lineHeight: 1.6 }}>
              {combo
                ? <>This combines <strong>{comboPeers.map(x => x.short).join(' + ')}</strong> ({(combo.categories || []).join(', ')}) and saves settlement records across all {comboPeers.length} linked IPOs.</>
                : (totalNet === 0 && totalBonus === 0
                  ? <>This IPO made <strong>no profit</strong> (allotted shares sold at cost), so there are no payouts to record. Finalizing marks the pool settled and moves it out of the active list.</>
                  : <>This will create settlement records for <strong>{uniqueMembers} unique member{uniqueMembers !== 1 ? 's' : ''}</strong> totalling <strong>{f(totalPayout)}</strong>{totalBonus !== 0 ? ` (includes ${f(totalBonus)} bonus)` : ''}. This cannot be easily undone.</>)}
            </div>
            {finalErr && <div style={{ color: 'var(--loss)', fontSize: 13, fontWeight: 600 }}>{finalErr}</div>}
            <div style={{ display: 'flex', gap: 10, justifyContent: 'flex-end' }}>
              <button onClick={() => setConfirmFinal(false)} style={{ border: '1px solid var(--border)', borderRadius: 'var(--r-md)', padding: '9px 16px', background: 'var(--surface)', color: 'var(--ink)', fontWeight: 700, fontSize: 13.5, cursor: 'pointer' }}>Cancel</button>
              <button onClick={async () => { await finalizePayouts(); setConfirmFinal(false); }}
                style={{ border: 'none', borderRadius: 'var(--r-md)', padding: '9px 18px', background: 'var(--brand)', color: '#fff', fontWeight: 700, fontSize: 13.5, cursor: 'pointer', opacity: finalizing ? .7 : 1 }}>
                {finalizing ? 'Saving…' : 'Yes, finalize'}
              </button>
            </div>
          </div>
        </div>
        );
      })()}

      <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
        {pool?.status === 'Settled'
          ? <Button variant="primary" icon="ledger" onClick={() => navigate('settlement', { id: sel })}>View settlement ledger</Button>
          : <Button variant="ghost"   icon="ledger" onClick={() => navigate('settlement', { id: sel })}>Go to settlement ledger</Button>
        }
        <Button variant="ghost" icon="settings" onClick={() => navigate('settings')}>Tax &amp; brokerage settings</Button>
      </div>

      {inspectMember && (
        <MemberIpoModal ipoId={sel} memberId={inspectMember.memberId} category={inspectMember.category}
          onClose={() => setInspectMember(null)} />
      )}
      {linkModalOpen && (
        <LinkComboModal D={D} currentIpoId={sel} initialCombo={combo}
          onClose={() => setLinkModalOpen(false)} />
      )}
    </div>
  );
}

Object.assign(window, { ProfitPooling, CAT_META, MemberIpoModal });
