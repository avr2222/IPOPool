/* ============================================================
   IPO Pool — IPO Details
   ============================================================ */

function Stat({ label, value, tone, sub }) {
  const c = { profit: 'var(--profit)', loss: 'var(--loss)', info: 'var(--info)' }[tone] || 'var(--ink)';
  return (
    <div>
      <div style={{ fontSize: 12, color: 'var(--ink-3)', fontWeight: 600 }}>{label}</div>
      <div className="num" style={{ fontSize: 18, fontWeight: 800, marginTop: 3, color: c }}>{value}</div>
      {sub && <div style={{ fontSize: 11.5, color: 'var(--ink-3)', marginTop: 1 }}>{sub}</div>}
    </div>
  );
}

function IpoDetails({ id, navigate }) {
  const D = window.DB;
  const ipo = D.ipo(id);
  const f = (n, o) => D.fmtINR(n, o);
  const allotsBase = D.allotsOfIpo(id);
  const applicantCols = [
    { key: 'holder',   label: 'PAN holder',   align: 'left',  get: a => { const p = D.pan(a.pan); return p ? p.holder : ''; } },
    { key: 'category', label: 'Category',     align: 'left',  get: a => a.category || '' },
    { key: 'status',   label: 'Status',       align: 'right', get: a => a.status || '' },
    { key: 'shares',   label: 'Shares',       align: 'right', get: a => a.shares || 0, defDir: 'desc' },
    { key: 'invest',   label: 'Invested',     align: 'right', get: a => a.invest || 0, defDir: 'desc' },
    { key: 'gain',     label: 'Listing gain', align: 'right', get: a => a.gain || 0, defDir: 'desc' },
  ];
  const [applicantSort, onApplicantSort] = useSortState(null);
  const [inspectMember, setInspectMember] = useState(null);
  const [appQuery, setAppQuery] = useState('');
  const [appFilter, setAppFilter] = useState('all');
  const [copiedMissing, setCopiedMissing] = useState(false);
  const [showMissingClosed, setShowMissingClosed] = useState(false);
  const aq = appQuery.trim().toLowerCase();
  const filteredAllots = allotsBase.filter(a => {
    if (appFilter === 'funded') { if (!D.fundingFor(a.appId).mode) return false; }
    else if (appFilter !== 'all' && a.status !== appFilter) return false;
    if (!aq) return true;
    const p = D.pan(a.pan);
    const m = p ? D.member(p.member) : null;
    return String(p?.holder || '').toLowerCase().includes(aq)
      || String(p?.pan || '').toLowerCase().includes(aq)
      || String(m?.name || '').toLowerCase().includes(aq)
      || String(a.category || '').toLowerCase().includes(aq);
  });
  const allots = sortRows(filteredAllots, applicantSort, applicantCols);
  const pool = D.pools.find(p => p.ipo === id);
  // Same shared math the dashboard, profit pool and ledger use, so every screen
  // reports the same rupees for the same IPO. This used to price the pool from
  // the browser's local settings (ignoring the rates a finalized pool captured)
  // and deduct brokerage once for the whole IPO instead of per category, which
  // gave this page a different net profit than the Profit Pool screen.
  const poolNetProfit = window.groupNetProfit(allotsBase);
  const allottedCount = allots.filter(a => a.status === 'allotted').length;

  // Missing active PANs (active pool PANs that have not applied to this IPO yet)
  const appliedPanIds = new Set(allotsBase.map(a => a.pan));
  const missingPans = (D.pans || [])
    .filter(p => p.status !== 'Inactive' && !appliedPanIds.has(p.id))
    .sort((a, b) => {
      const ma = D.member(a.member)?.name || '';
      const mb = D.member(b.member)?.name || '';
      return ma.localeCompare(mb) || String(a.holder || '').localeCompare(String(b.holder || ''));
    });
  const missingByMember = (() => {
    const map = {};
    missingPans.forEach(p => {
      const m = D.member(p.member) || { id: p.member, name: p.holder || 'Member', avatarHue: 180 };
      if (!map[m.id]) map[m.id] = { member: m, pans: [] };
      map[m.id].pans.push(p);
    });
    return Object.values(map).sort((a, b) => a.member.name.localeCompare(b.member.name));
  })();
  const missingReminderText = (() => {
    if (!missingPans.length) return '';
    const isUpcoming = ipo.status === 'Open' || ipo.status === 'Upcoming';
    const names = missingByMember.map(g =>
      g.pans.length === 1 && g.pans[0].holder === g.member.name
        ? g.member.name
        : `${g.member.name} (${g.pans.map(p => p.holder).join(', ')})`
    );
    const link = window.applyLinkFor ? `\nApply here: ${window.applyLinkFor(id)}` : '';
    const header = `*${ipo.name}*${ipo.close ? ` · closes ${ipo.close}` : ''}`;
    if (isUpcoming) {
      return `${header}\nStill pending to apply (${missingPans.length} PAN${missingPans.length === 1 ? '' : 's'}): ${names.join(', ')}${link}`;
    }
    return `${header}\nDid not apply (${missingPans.length} PAN${missingPans.length === 1 ? '' : 's'}): ${names.join(', ')}`;
  })();
  const copyMissingReminder = async () => {
    try {
      await navigator.clipboard.writeText(missingReminderText);
      setCopiedMissing(true);
      setTimeout(() => setCopiedMissing(false), 1800);
    } catch (e) { window.prompt('Copy reminder:', missingReminderText); }
  };

  // Mirrors the ledger's CSV export. The button existed with no handler.
  const exportCSV = () => {
    const esc = v => `"${String(v).replace(/"/g, '""')}"`;
    const header = ['PAN holder', 'PAN', 'Category', 'Status', 'Lots', 'Shares', 'Invested', 'Sell price', 'Gain'];
    const lines = allots.map(a => {
      const p = D.pan(a.pan);
      return [p?.holder || '', p?.pan || '', a.category || '', a.status || '',
        a.lots || 1, a.shares || 0, a.invest || 0, a.sellPrice ?? '', a.gain || 0].map(esc).join(',');
    });
    const csv = [header.map(esc).join(','), ...lines].join('\n');
    const el = document.createElement('a');
    el.href = 'data:text/csv;charset=utf-8,' + encodeURIComponent(csv);
    el.download = `applicants-${ipo.short || ipo.name}.csv`;
    el.click();
  };
  const timeline = [
    ['Open', ipo.open, true], ['Close', ipo.close, true], ['Allotment', ipo.allotDate, ipo.status === 'Listed' || ipo.status === 'Closed'],
    ['Listing', ipo.listDate, ipo.status === 'Listed'],
  ];

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 18 }}>
      <button onClick={() => navigate('dashboard')} style={{ display: 'flex', alignItems: 'center', gap: 6, border: 'none', background: 'none', color: 'var(--ink-2)', fontWeight: 700, fontSize: 13.5, padding: 0 }}>
        <Icon name="chevL" size={16} /> Dashboard
      </button>

      {/* Header */}
      <Card pad={22}>
        <div style={{ display: 'flex', justifyContent: 'space-between', flexWrap: 'wrap', gap: 18 }}>
          <div style={{ display: 'flex', gap: 16, alignItems: 'center' }}>
            <IpoLogo ipo={ipo} size={62} />
            <div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 9, flexWrap: 'wrap' }}>
                <h1 style={{ fontSize: 23, fontWeight: 800, margin: 0, letterSpacing: '-.02em' }}>{ipo.name}</h1>
                <Badge tone={ipo.type === 'SME' ? 'sme' : 'mainboard'}>{ipo.type}</Badge>
                <Badge tone={ipo.status === 'Listed' ? 'profit' : ipo.status === 'Open' ? 'info' : 'neutral'}>{ipo.status}</Badge>
              </div>
              <div style={{ fontSize: 13.5, color: 'var(--ink-3)', marginTop: 5 }}>{ipo.sector} · Price band {ipo.band} · {ipo.lotSize ? `Lot ${ipo.lotSize.toLocaleString('en-IN')} shares` : ''}</div>
            </div>
          </div>
          <div style={{ display: 'flex', gap: 10, alignItems: 'center' }}>
            {ipo.status === 'Open' && <Button variant="primary" icon="check" onClick={() => navigate('admin')}>Track applicants</Button>}
            {ipo.status === 'Closed' && <Button variant="primary" icon="allot" onClick={() => navigate('admin')}>Record allotments</Button>}
            {ipo.status === 'Listed' && <Button variant="primary" icon="trend" onClick={() => navigate('pooling', { id })}>View profit pool</Button>}
            <IconButton name="download" tip="Export applicants CSV" onClick={exportCSV} />
          </div>
        </div>

        {/* Timeline */}
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4,1fr)', gap: 0, marginTop: 22, position: 'relative' }} className="ipo-timeline">
          {timeline.map(([label, date, done], i) => (
            <div key={label} style={{ position: 'relative', textAlign: i === 0 ? 'left' : 'center', paddingTop: 22 }}>
              {i < 3 && <div style={{ position: 'absolute', top: 6, left: i === 0 ? 10 : '50%', right: i === 2 ? 10 : '-50%', height: 2, background: done ? 'var(--brand)' : 'var(--border)' }} />}
              <div style={{ position: 'absolute', top: 0, left: i === 0 ? 4 : '50%', transform: i === 0 ? 'none' : 'translateX(-50%)', width: 13, height: 13, borderRadius: 999, background: done ? 'var(--brand)' : 'var(--surface)', border: `2px solid ${done ? 'var(--brand)' : 'var(--border-strong)'}` }} />
              <div style={{ fontSize: 11.5, color: 'var(--ink-3)', fontWeight: 600, paddingLeft: i === 0 ? 2 : 0 }}>{label}</div>
              <div className="num" style={{ fontSize: 13.5, fontWeight: 700, marginTop: 1 }}>{date}</div>
            </div>
          ))}
        </div>
      </Card>

      {/* Key stats */}
      <div className="ipo-detail-grid" style={{ display: 'grid', gridTemplateColumns: '1.4fr 1fr', gap: 18 }}>
        <Card pad={20}>
          <SectionTitle title="IPO information" />
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3,1fr)', gap: '20px 16px' }}>
            <Stat label="Subscription" value={ipo.sub ? ipo.sub + 'x' : '—'} sub={ipo.sub ? 'oversubscribed' : 'not open'} />
            <Stat label="Lot value" value={f(ipo.lotValue, { compact: true })} sub="per application" />
            <Stat label="Listing gain" value={ipo.listGain ? `${ipo.listGain}%` : '—'} tone={ipo.listGain ? 'profit' : undefined} sub={ipo.listGain ? 'actual' : 'pending listing'} />
            <Stat label="Profit / lot" value={ipo.listGain ? f(Math.round(ipo.lotValue * ipo.listGain / 100), { compact: true }) : '—'} tone={ipo.listGain ? 'profit' : undefined} />
            <Stat label="Listing price" value={ipo.listPrice ? `₹${ipo.listPrice}` : '—'} tone={ipo.listPrice ? 'profit' : undefined} />
          </div>
          <div style={{ marginTop: 20, padding: 14, background: 'var(--brand-tint)', borderRadius: 'var(--r-md)', display: 'flex', alignItems: 'center', gap: 12 }}>
            <div style={{ width: 36, height: 36, borderRadius: 9, background: 'var(--brand)', color: '#fff', display: 'grid', placeItems: 'center', flexShrink: 0 }}><Icon name="spark" size={18} /></div>
            <div style={{ fontSize: 13, color: 'var(--ink-2)' }}>
              Pool applied with <strong style={{ color: 'var(--ink)' }}>{allots.length} PANs</strong>. {ipo.listGain ? <>Net pooled profit (after STCG &amp; charges) is <strong className="num" style={{ color: 'var(--brand)' }}>{f(poolNetProfit, { compact: true })}</strong>.</> : 'Allotment results will be visible after listing.'}
            </div>
          </div>
        </Card>

        <Card pad={20}>
          <SectionTitle title="Applications summary" />
          <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
            {[['PANs applied', allots.length, 'neutral'], ['Allotted', allottedCount, 'profit'], ['Not allotted', allots.length - allottedCount, 'loss']].map(([l, v, t]) => (
              <div key={l} style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                <span style={{ fontSize: 13.5, color: 'var(--ink-2)', fontWeight: 600 }}>{l}</span>
                <span className="num" style={{ fontSize: 17, fontWeight: 800, color: t === 'profit' ? 'var(--profit)' : t === 'loss' ? 'var(--loss)' : 'var(--ink)' }}>{v}</span>
              </div>
            ))}
            <div style={{ height: 1, background: 'var(--border)' }} />
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
              <span style={{ fontSize: 13.5, color: 'var(--ink-2)', fontWeight: 600 }}>Total invested</span>
              <span className="num" style={{ fontSize: 17, fontWeight: 800 }}>{f(allots.reduce((s, a) => s + (a.invest || 0), 0), { compact: true })}</span>
            </div>
            {pool && (
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                <span style={{ fontSize: 13.5, color: 'var(--ink-2)', fontWeight: 600 }}>Net pooled profit</span>
                <span className="num" style={{ fontSize: 17, fontWeight: 800, color: 'var(--profit)' }}>{f(poolNetProfit, { compact: true })}</span>
              </div>
            )}
          </div>
        </Card>
      </div>

      {/* Missing applicants + one-tap WhatsApp reminder */}
      {missingPans.length > 0 && (() => {
        const isLiveWindow = ipo.status === 'Open' || ipo.status === 'Upcoming';
        const expanded = isLiveWindow || showMissingClosed;
        return (
          <Card pad={isLiveWindow ? 16 : 12} style={isLiveWindow ? { borderColor: 'var(--warn)', background: 'var(--surface)' } : undefined}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 9 }}>
                <Icon name="clock" size={16} color={isLiveWindow ? 'var(--warn)' : 'var(--ink-3)'} />
                <div>
                  <div style={{ fontSize: 13.5, fontWeight: 800 }}>
                    {isLiveWindow ? 'Not yet applied' : 'Did not apply'} ({missingPans.length} active PAN{missingPans.length === 1 ? '' : 's'})
                  </div>
                  <div style={{ fontSize: 11.5, color: 'var(--ink-3)' }}>
                    {missingByMember.length} member{missingByMember.length === 1 ? '' : 's'} · {allotsBase.length} of {allotsBase.length + missingPans.length} active PANs applied
                  </div>
                </div>
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                <Button variant={isLiveWindow ? 'primary' : 'soft'} size="sm" icon={copiedMissing ? 'check' : 'copy'} onClick={copyMissingReminder}>
                  {copiedMissing ? 'Copied reminder ✓' : 'Copy WhatsApp reminder'}
                </Button>
                {!isLiveWindow && (
                  <button type="button" onClick={() => setShowMissingClosed(v => !v)}
                    style={{ border: 'none', background: 'none', color: 'var(--brand)', fontSize: 12, fontWeight: 700, cursor: 'pointer', padding: '4px 6px' }}>
                    {showMissingClosed ? 'Hide' : 'Show list'}
                  </button>
                )}
              </div>
            </div>
            {expanded && (
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 7, marginTop: 12 }}>
                {missingByMember.map(g => {
                  const waHref = (g.member.phone && window.waReminder)
                    ? window.waReminder(g.member.phone, `Hi ${g.member.name}, gentle reminder to apply for *${ipo.name}*${ipo.close ? ` (closes ${ipo.close})` : ''} with your pending PAN${g.pans.length > 1 ? 's' : ''} (${g.pans.map(p => p.holder).join(', ')}).${window.applyLinkFor ? ' ' + window.applyLinkFor(id) : ''}`)
                    : '';
                  return (
                    <div key={g.member.id} style={{ display: 'inline-flex', alignItems: 'center', gap: 6, padding: '5px 10px', borderRadius: 999, border: '1px solid var(--border)', background: 'var(--surface-2)', fontSize: 12 }}>
                      <span style={{ fontWeight: 700, color: 'var(--ink)' }}>{g.member.name}</span>
                      <span style={{ color: 'var(--ink-3)', fontSize: 11 }}>
                        ({g.pans.length === 1 && g.pans[0].holder === g.member.name ? '1 PAN' : g.pans.map(p => p.holder).join(', ')})
                      </span>
                      {waHref && (
                        <a href={waHref} target="_blank" rel="noopener noreferrer" title={`WhatsApp ${g.member.name}`}
                          style={{ color: 'var(--profit)', fontWeight: 800, fontSize: 11, textDecoration: 'none', marginLeft: 2 }}>
                          WA ›
                        </a>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </Card>
        );
      })()}

      {/* Applied PANs + allotment results */}
      <Card pad={0}>
        <div style={{ padding: '14px 20px', borderBottom: '1px solid var(--border)', display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 10 }}>
          <div style={{ fontSize: 14.5, fontWeight: 800 }}>Applied PAN accounts &amp; allotment results</div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            <input value={appQuery} onChange={e => setAppQuery(e.target.value)}
              placeholder="Search applicant or PAN…" aria-label="Search IPO applicants"
              style={{ width: 195, padding: '6px 10px', borderRadius: 'var(--r-sm)', border: '1px solid var(--border-strong)', background: 'var(--surface)', color: 'var(--ink)', fontSize: 12.5, outline: 'none' }} />
            <div style={{ display: 'flex', gap: 4 }}>
              {[['all', 'All'], ['allotted', 'Allotted'], ['not_allotted', 'Not allotted'], ['funded', 'Group funded']].map(([k, lbl]) => {
                const active = appFilter === k;
                return (
                  <button key={k} type="button" onClick={() => setAppFilter(k)}
                    style={{
                      border: '1px solid', borderColor: active ? 'var(--brand)' : 'var(--border)',
                      background: active ? 'var(--brand-tint)' : 'var(--surface)',
                      color: active ? 'var(--brand)' : 'var(--ink-2)',
                      fontSize: 12, fontWeight: 700, padding: '5px 10px', borderRadius: 999, cursor: 'pointer', whiteSpace: 'nowrap',
                    }}>
                    {lbl}
                  </button>
                );
              })}
            </div>
            {pool && <Button variant="soft" size="sm" icon="pool" onClick={() => navigate('pooling', { id })}>Profit pooling</Button>}
          </div>
        </div>
        <div style={{ overflowX: 'auto' }}>
          <table style={{ width: '100%', borderCollapse: 'collapse', minWidth: 640 }}>
            <thead>
              <tr style={{ fontSize: 11.5, color: 'var(--ink-3)', textTransform: 'uppercase', letterSpacing: '.04em' }}>
                {applicantCols.map(c => <SortTh key={c.key} col={c} sort={applicantSort} onSort={onApplicantSort} style={{ padding: '11px 20px' }} />)}
              </tr>
            </thead>
            <tbody>
              {allots.map((a, i) => {
                const pan     = D.pan(a.pan);
                const mem     = pan ? D.member(pan.member) : null;
                const catMeta = (window.CAT_META || {})[a.category] || { label: a.category || '—', tone: 'neutral' };
                return (
                  <tr key={i}
                    onClick={() => mem && window.MemberIpoModal && setInspectMember({ memberId: mem.id, category: a.category })}
                    title={mem ? 'View PAN & funding breakdown' : undefined}
                    style={{ borderTop: '1px solid var(--border)', cursor: mem ? 'pointer' : 'default' }}>
                    <td style={{ padding: '13px 20px' }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                        <Avatar name={pan?.holder || '?'} hue={mem?.avatarHue ?? (i * 47 % 360)} size={32} />
                        <div>
                          <div style={{ fontWeight: 700, fontSize: 13.5 }}>{pan?.holder || '—'}</div>
                          <div className="num" style={{ fontSize: 11.5, color: 'var(--ink-3)' }}>{pan?.pan || ''}</div>
                          {(() => {
                            const fs = window.fmtFundingSummary && window.fmtFundingSummary(a.appId);
                            if (!fs) return null;
                            return (
                              <div style={{ marginTop: 4, display: 'flex', alignItems: 'center', gap: 5, flexWrap: 'wrap' }}>
                                <Badge tone="brand" icon="groups" style={{ fontSize: 9.5, padding: '1px 6px' }}>{fs.modeLabel}</Badge>
                                <span style={{ fontSize: 11, color: 'var(--ink-2)', fontWeight: 600 }}>{fs.text}</span>
                              </div>
                            );
                          })()}
                        </div>
                      </div>
                    </td>
                    <td style={{ padding: '13px 20px' }}>
                      <Badge tone={catMeta.tone}>{catMeta.label}</Badge>
                    </td>
                    <td style={{ padding: '13px 20px', textAlign: 'right' }}>
                      <Badge tone={a.status === 'allotted' ? 'profit' : 'loss'} icon={a.status === 'allotted' ? 'check' : 'x'}>{a.status === 'allotted' ? 'Allotted' : 'Not allotted'}</Badge>
                    </td>
                    <td className="num" style={{ padding: '13px 20px', textAlign: 'right', color: 'var(--ink-2)' }}>{a.shares || '—'}</td>
                    <td className="num" style={{ padding: '13px 20px', textAlign: 'right', color: 'var(--ink-2)' }}>{a.invest ? f(a.invest) : '—'}</td>
                    <td className="num" style={{ padding: '13px 20px', textAlign: 'right', fontWeight: 700, color: a.gain ? 'var(--profit)' : 'var(--ink-3)' }}>{a.gain ? '+' + f(a.gain) : '—'}</td>
                  </tr>
                );
              })}
              {allots.length === 0 && (
                <tr><td colSpan={6} style={{ padding: '24px 20px', textAlign: 'center', color: 'var(--ink-3)', fontSize: 13 }}>No applicants match this filter.</td></tr>
              )}
            </tbody>
          </table>
        </div>
      </Card>

      {inspectMember && window.MemberIpoModal && (
        <window.MemberIpoModal
          ipoId={id}
          memberId={inspectMember.memberId}
          category={inspectMember.category}
          onClose={() => setInspectMember(null)} />
      )}
    </div>
  );
}

Object.assign(window, { IpoDetails });
