/* ============================================================
   IPO Pool — Dashboard (with layout variants)
   ============================================================ */

function KPICard({ icon, label, value, delta, tone = 'neutral', spark, sparkUp = true, big = false, onClick }) {
  const toneColor = { profit: 'var(--profit)', loss: 'var(--loss)', info: 'var(--info)', brand: 'var(--brand)', warn: 'var(--warn)', neutral: 'var(--ink)' };
  const toneSoft = { profit: 'var(--profit-soft)', loss: 'var(--loss-soft)', info: 'var(--info-soft)', brand: 'var(--brand-tint)', warn: 'var(--warn-soft)', neutral: 'var(--bg)' };
  return (
    <Card pad={16} hover onClick={onClick} style={{ display: 'flex', flexDirection: 'column', gap: big ? 14 : 10, cursor: onClick ? 'pointer' : undefined }}>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 9 }}>
          <div style={{ width: 32, height: 32, borderRadius: 9, background: toneSoft[tone], color: toneColor[tone], display: 'grid', placeItems: 'center' }}>
            <Icon name={icon} size={17} stroke={2.2} />
          </div>
          <span style={{ fontSize: 13, color: 'var(--ink-2)', fontWeight: 600 }}>{label}</span>
        </div>
        {spark && <Sparkline data={spark} up={sparkUp} w={64} h={24} />}
      </div>
      <div style={{ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap', rowGap: 6 }}>
        <span className="num" style={{ fontSize: big ? 30 : 23, fontWeight: 800, letterSpacing: '-.02em', whiteSpace: 'nowrap', color: toneColor[tone] === 'var(--ink)' ? 'var(--ink)' : (tone === 'profit' || tone === 'loss' ? toneColor[tone] : 'var(--ink)') }}>{value}</span>
        {delta && <Badge tone={delta.tone} icon={delta.tone === 'profit' ? 'arrowUp' : delta.tone === 'loss' ? 'arrowDown' : undefined}>{delta.label}</Badge>}
      </div>
    </Card>
  );
}

function ChartCard({ title, sub, right, children, style }) {
  return (
    <Card pad={18} style={style}>
      <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', marginBottom: 16 }}>
        <div>
          <div style={{ fontSize: 14.5, fontWeight: 800, whiteSpace: 'nowrap' }}>{title}</div>
          {sub && <div style={{ fontSize: 12.5, color: 'var(--ink-3)', marginTop: 2 }}>{sub}</div>}
        </div>
        {right}
      </div>
      {children}
    </Card>
  );
}

function Legend({ items }) {
  return (
    <div style={{ display: 'flex', gap: 16, flexWrap: 'wrap' }}>
      {items.map(it => (
        <div key={it.label} style={{ display: 'flex', alignItems: 'center', gap: 7, fontSize: 12.5, color: 'var(--ink-2)', fontWeight: 600 }}>
          <span style={{ width: 10, height: 10, borderRadius: 3, background: it.color }} /> {it.label}
          {it.value && <span className="num" style={{ color: 'var(--ink)', fontWeight: 800 }}>{it.value}</span>}
        </div>
      ))}
    </div>
  );
}

// One stat cell in the personalised "You" band.
function YouStat({ label, value, sub, color }) {
  return (
    <div style={{ textAlign: 'right', minWidth: 84 }}>
      <div style={{ fontSize: 10.5, color: 'var(--ink-3)', fontWeight: 700, textTransform: 'uppercase', letterSpacing: '.04em' }}>{label}</div>
      <div className="num" style={{ fontSize: 20, fontWeight: 800, color: color || 'var(--ink)', whiteSpace: 'nowrap' }}>{value}</div>
      {sub && <div style={{ fontSize: 11, color: 'var(--ink-3)', whiteSpace: 'nowrap', marginTop: 1 }}>{sub}</div>}
    </div>
  );
}

// Category → badge tone + bar colour, shared by the category card.
const CAT_TONE = { Retail: 'info', sHNI: 'brand', bHNI: 'warn', SME: 'sme' };
const CAT_COLOR = { Retail: 'var(--info)', sHNI: 'var(--brand)', bHNI: 'var(--warn)', SME: 'var(--sme)' };

// Annualised, money-weighted return (see computeXirrData/xirr in db.js) --
// null when there isn't enough dated cash-flow history to solve one.
function xirrLabel(rate) {
  if (rate == null || !isFinite(rate)) return '—';
  const pct = rate * 100;
  const rounded = Math.abs(pct) >= 1000 ? Math.round(pct) : +pct.toFixed(1);
  return (rounded > 0 ? '+' : '') + rounded + '%';
}

// Long lists (every IPO, every member, every PAN) made the dashboard ~13 phone
// screens tall. Show the first `limit` rows plus a toggle; the signed-in
// user's own row is always kept visible even when it falls past the cut.
function limitRows(rows, limit, expanded) {
  if (expanded || rows.length <= limit) return rows;
  const head = rows.slice(0, limit);
  const mine = rows.slice(limit).filter(r => r.you);
  return head.concat(mine);
}
function ShowAllToggle({ total, limit, expanded, onToggle, noun }) {
  if (total <= limit) return null;
  return (
    <button onClick={onToggle} style={{
      width: '100%', border: 'none', borderTop: '1px solid var(--border)', background: 'var(--surface-2)',
      color: 'var(--brand)', fontWeight: 700, fontSize: 13, padding: '11px 18px', cursor: 'pointer',
    }}>
      {expanded ? 'Show fewer' : `Show all ${total} ${noun}`}
    </button>
  );
}

// Sortable "Profit by IPO" table (net profit per IPO + combined total row).
function ProfitByIpoCard({ D, navigate, f }) {
  const cols = [
    { key: 'short',    label: 'IPO',        align: 'left'  },
    { key: 'type',     label: 'Board',      align: 'left'  },
    { key: 'applied',  label: 'Applied',    align: 'right', defDir: 'desc' },
    { key: 'allotted', label: 'Allotted',   align: 'right', defDir: 'desc' },
    { key: 'gross',    label: 'Gross gain', align: 'right', defDir: 'desc' },
    { key: 'net',      label: 'Net profit', align: 'right', defDir: 'desc' },
  ];
  const [sort, onSort] = useSortState('net', 'desc');
  const [expanded, setExpanded] = useState(false);
  const [query, setQuery] = useState('');
  const IPO_LIMIT = 8;
  const qNorm = query.trim().toLowerCase();
  const baseRows = useMemo(() => {
    const src = D.profitByIpo || [];
    return qNorm ? src.filter(p => String(p.short || '').toLowerCase().includes(qNorm) || String(p.name || '').toLowerCase().includes(qNorm)) : src;
  }, [D.profitByIpo, qNorm]);
  const allRows = useMemo(() => sortRows(baseRows, sort, cols), [baseRows, sort]);
  const rows = qNorm ? allRows : limitRows(allRows, IPO_LIMIT, expanded);
  const settledIpoIds = useMemo(
    () => new Set((D.pools || []).filter(pl => pl.status === 'Settled').map(pl => pl.ipo)),
    [D.pools]
  );
  const tot = useMemo(() => (D.profitByIpo || []).reduce((s, p) => ({
    gross: s.gross + p.gross, net: s.net + p.net, applied: s.applied + p.applied, allotted: s.allotted + p.allotted,
  }), { gross: 0, net: 0, applied: 0, allotted: 0 }), [D.profitByIpo]);

  return (
    <Card pad={0}>
      <div style={{ padding: '16px 18px', borderBottom: '1px solid var(--border)', display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap' }}>
        <div>
          <div style={{ fontSize: 14.5, fontWeight: 800 }}>Profit by IPO</div>
          <div style={{ fontSize: 12.5, color: 'var(--ink-3)', marginTop: 2 }}>Net profit per IPO · Applied &amp; Allotted count PAN applications · tap a heading to sort</div>
        </div>
        {(D.profitByIpo || []).length > IPO_LIMIT && (
          <div style={{ display: 'flex', alignItems: 'center', gap: 7, border: '1px solid var(--border-strong)', borderRadius: 'var(--r-sm)', padding: '6px 10px', background: 'var(--surface-2)', minWidth: 190 }}>
            <Icon name="search" size={14} color="var(--ink-3)" style={{ flexShrink: 0 }} />
            <input value={query} onChange={e => setQuery(e.target.value)} placeholder="Search IPO…" aria-label="Search Profit by IPO"
              style={{ border: 'none', outline: 'none', background: 'transparent', fontSize: 12.5, fontWeight: 600, color: 'var(--ink)', width: '100%' }} />
            {query && (
              <button onClick={() => setQuery('')} aria-label="Clear search" style={{ border: 'none', background: 'none', padding: 0, cursor: 'pointer', color: 'var(--ink-3)', display: 'grid', placeItems: 'center' }}>
                <Icon name="x" size={13} />
              </button>
            )}
          </div>
        )}
      </div>
      <div style={{ overflowX: 'auto' }}>
        <table style={{ width: '100%', borderCollapse: 'collapse', minWidth: 640 }}>
          <thead>
            <tr style={{ fontSize: 11.5, color: 'var(--ink-3)', textTransform: 'uppercase', letterSpacing: '.04em' }}>
              {cols.map(c => <SortTh key={c.key} col={c} sort={sort} onSort={onSort} style={{ padding: '11px 18px' }} />)}
            </tr>
          </thead>
          <tbody>
            {rows.map(p => (
              <tr key={p.id} className="ui-row-hover" onClick={() => navigate('ipo', { id: p.id })} style={{ borderTop: '1px solid var(--border)', cursor: 'pointer' }}>
                <td style={{ padding: '12px 18px', fontWeight: 700, fontSize: 13.5 }}>
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: 7, flexWrap: 'wrap' }}>
                    {p.short}
                    {settledIpoIds.has(p.id) && <Badge tone="profit">Settled</Badge>}
                  </span>
                </td>
                <td style={{ padding: '12px 18px' }}><Badge tone={p.type === 'SME' ? 'sme' : 'mainboard'}>{p.type}</Badge></td>
                <td className="num" style={{ padding: '12px 18px', textAlign: 'right', color: 'var(--ink-2)' }}>{p.applied}</td>
                <td className="num" style={{ padding: '12px 18px', textAlign: 'right', color: 'var(--ink-2)' }}>{p.allotted}</td>
                <td className="num" style={{ padding: '12px 18px', textAlign: 'right', color: 'var(--ink-2)' }}>{p.gross > 0 ? f(p.gross, { compact: true }) : '—'}</td>
                <td className="num" style={{ padding: '12px 18px', textAlign: 'right', fontWeight: 700, color: p.net > 0 ? 'var(--profit)' : p.net < 0 ? 'var(--loss)' : 'var(--ink-3)' }}>{p.net !== 0 ? f(p.net, { compact: true }) : '—'}</td>
              </tr>
            ))}
            {!qNorm && allRows.length > IPO_LIMIT && (
              <tr style={{ borderTop: '1px solid var(--border)' }}>
                <td colSpan={cols.length} style={{ padding: 0 }}>
                  <ShowAllToggle total={allRows.length} limit={IPO_LIMIT} expanded={expanded} onToggle={() => setExpanded(e => !e)} noun="IPOs" />
                </td>
              </tr>
            )}
            {rows.length > 0 && (
              <tr style={{ borderTop: '2px solid var(--border-strong)', background: 'var(--surface-2)' }}>
                <td style={{ padding: '12px 18px', fontWeight: 800, fontSize: 13.5 }}>All IPOs together</td>
                <td style={{ padding: '12px 18px' }} />
                <td className="num" style={{ padding: '12px 18px', textAlign: 'right', fontWeight: 800 }}>{tot.applied}</td>
                <td className="num" style={{ padding: '12px 18px', textAlign: 'right', fontWeight: 800 }}>{tot.allotted}</td>
                <td className="num" style={{ padding: '12px 18px', textAlign: 'right', fontWeight: 800 }}>{tot.gross > 0 ? f(tot.gross, { compact: true }) : '—'}</td>
                <td className="num" style={{ padding: '12px 18px', textAlign: 'right', fontWeight: 800, color: tot.net < 0 ? 'var(--loss)' : 'var(--profit)' }}>{tot.net !== 0 ? f(tot.net, { compact: true }) : '—'}</td>
              </tr>
            )}
            {rows.length === 0 && (
              <tr style={{ borderTop: '1px solid var(--border)' }}>
                <td colSpan={cols.length} style={{ padding: '18px', textAlign: 'center', color: 'var(--ink-3)', fontSize: 13 }}>No applications yet.</td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </Card>
  );
}

// Per-category KPI chart + sortable report (Retail / sHNI / bHNI / SME).
function CategoryCard({ D, f }) {
  const cats = D.categoryStats || [];
  const cols = [
    { key: 'cat',       label: 'Category', align: 'left'  },
    { key: 'ipos',      label: 'IPOs',     align: 'right', defDir: 'desc' },
    { key: 'applied',   label: 'Applied',  align: 'right', defDir: 'desc' },
    { key: 'allotted',  label: 'Allotted', align: 'right', defDir: 'desc' },
    { key: 'allotRate', label: 'Rate',     align: 'right', defDir: 'desc' },
    { key: 'gross',     label: 'Gross',    align: 'right', defDir: 'desc' },
    { key: 'net',       label: 'Net',      align: 'right', defDir: 'desc' },
  ];
  const [sort, onSort] = useSortState('net', 'desc');
  const rows = sortRows(cats, sort, cols);
  const tot = cats.reduce((s, c) => ({
    ipos: s.ipos + c.ipos, applied: s.applied + c.applied, allotted: s.allotted + c.allotted, gross: s.gross + c.gross, net: s.net + c.net,
  }), { ipos: 0, applied: 0, allotted: 0, gross: 0, net: 0 });
  const barData = cats.map(c => ({ m: c.cat, applied: c.applied, allot: c.allotted }));

  return (
    <Card pad={0}>
      <div style={{ padding: '16px 18px', display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 12, borderBottom: '1px solid var(--border)', flexWrap: 'wrap' }}>
        <div>
          <div style={{ fontSize: 14.5, fontWeight: 800 }}>By category</div>
          <div style={{ fontSize: 12.5, color: 'var(--ink-3)', marginTop: 2 }}>Applications, allotments & net profit per category</div>
        </div>
        <Legend items={[{ label: 'Applied', color: 'var(--border-strong)' }, { label: 'Allotted', color: 'var(--brand)' }]} />
      </div>

      {cats.length === 0 ? (
        <div style={{ padding: '26px 18px', textAlign: 'center', color: 'var(--ink-3)', fontSize: 13 }}>No applications yet.</div>
      ) : (
        <>
          {/* Net profit meters + Applied vs allotted bars side-by-side on desktop */}
          <div className="dash-charts-2" style={{ display: 'grid', gridTemplateColumns: '1fr 1.15fr', alignItems: 'center', borderBottom: '1px solid var(--border)' }}>
            <div style={{ padding: '16px 18px', display: 'grid', gap: 12 }}>
              {(() => { const maxNet = Math.max(1, ...cats.map(c => c.net)); return cats.map(c => (
                <div key={c.cat} style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
                  <div style={{ width: 58, flexShrink: 0 }}><Badge tone={CAT_TONE[c.cat] || 'neutral'}>{c.cat}</Badge></div>
                  <div style={{ flex: 1, minWidth: 0 }}><Meter value={c.net} max={maxNet} color={CAT_COLOR[c.cat] || 'var(--brand)'} style={{ height: 8 }} /></div>
                  <div className="num" style={{ width: 72, textAlign: 'right', fontSize: 13, fontWeight: 800, color: c.net > 0 ? 'var(--profit)' : c.net < 0 ? 'var(--loss)' : 'var(--ink-3)' }}>{c.net !== 0 ? f(c.net, { compact: true }) : '—'}</div>
                </div>
              )); })()}
            </div>
            <div style={{ padding: '14px 18px 8px' }}>
              <BarChart data={barData} keys={['applied', 'allot']} colors={['var(--border-strong)', 'var(--brand)']} h={155} />
            </div>
          </div>

          {/* Sortable report */}
          <div style={{ overflowX: 'auto' }}>
            <table style={{ width: '100%', borderCollapse: 'collapse', minWidth: 520 }}>
              <thead>
                <tr style={{ fontSize: 11.5, color: 'var(--ink-3)', textTransform: 'uppercase', letterSpacing: '.04em' }}>
                  {cols.map(c => <SortTh key={c.key} col={c} sort={sort} onSort={onSort} style={{ padding: '10px 18px' }} />)}
                </tr>
              </thead>
              <tbody>
                {rows.map(c => (
                  <tr key={c.cat} style={{ borderTop: '1px solid var(--border)' }}>
                    <td style={{ padding: '11px 18px' }}><Badge tone={CAT_TONE[c.cat] || 'neutral'}>{c.cat}</Badge></td>
                    <td className="num" style={{ padding: '11px 18px', textAlign: 'right', color: 'var(--ink-2)' }}>{c.ipos}</td>
                    <td className="num" style={{ padding: '11px 18px', textAlign: 'right', color: 'var(--ink-2)' }}>{c.applied}</td>
                    <td className="num" style={{ padding: '11px 18px', textAlign: 'right', color: 'var(--ink-2)' }}>{c.allotted}</td>
                    <td className="num" style={{ padding: '11px 18px', textAlign: 'right', color: 'var(--ink-2)' }}>{c.allotRate}%</td>
                    <td className="num" style={{ padding: '11px 18px', textAlign: 'right', color: 'var(--ink-2)' }}>{c.gross > 0 ? f(c.gross, { compact: true }) : '—'}</td>
                    <td className="num" style={{ padding: '11px 18px', textAlign: 'right', fontWeight: 700, color: c.net > 0 ? 'var(--profit)' : c.net < 0 ? 'var(--loss)' : 'var(--ink-3)' }}>{c.net !== 0 ? f(c.net, { compact: true }) : '—'}</td>
                  </tr>
                ))}
                <tr style={{ borderTop: '2px solid var(--border-strong)', background: 'var(--surface-2)' }}>
                  <td style={{ padding: '11px 18px', fontWeight: 800 }}>All</td>
                  <td className="num" style={{ padding: '11px 18px', textAlign: 'right', fontWeight: 800 }}>{tot.ipos}</td>
                  <td className="num" style={{ padding: '11px 18px', textAlign: 'right', fontWeight: 800 }}>{tot.applied}</td>
                  <td className="num" style={{ padding: '11px 18px', textAlign: 'right', fontWeight: 800 }}>{tot.allotted}</td>
                  <td className="num" style={{ padding: '11px 18px', textAlign: 'right', fontWeight: 800 }}>{tot.applied > 0 ? Math.round(tot.allotted / tot.applied * 100) : 0}%</td>
                  <td className="num" style={{ padding: '11px 18px', textAlign: 'right', fontWeight: 800 }}>{tot.gross > 0 ? f(tot.gross, { compact: true }) : '—'}</td>
                  <td className="num" style={{ padding: '11px 18px', textAlign: 'right', fontWeight: 800, color: tot.net < 0 ? 'var(--loss)' : 'var(--profit)' }}>{tot.net !== 0 ? f(tot.net, { compact: true }) : '—'}</td>
                </tr>
              </tbody>
            </table>
          </div>
        </>
      )}
    </Card>
  );
}

function Dashboard({ navigate, tweaks }) {
  const D = window.DB;
  const layout = (tweaks && tweaks.dashLayout) || 'kpi';
  const f = (n, o) => D.fmtINR(n, o);

  const kpiCards = [
    { icon: 'calendar', label: 'IPOs Applied',        value: D.kpis.applied,                                tone: 'neutral', nav: 'admin' },
    { icon: 'check',    label: 'IPOs Allotted',       value: D.kpis.allotments,                             tone: 'neutral', nav: 'admin' },
    { icon: 'spark',    label: 'IPO Hit Rate',        value: D.kpis.allotRate + '%',                        tone: 'neutral', nav: 'admin' },
    { icon: 'wallet',   label: 'Total Investment',    value: f(D.kpis.invested, { compact: true }),         tone: 'neutral', nav: 'pooling', delta: { tone: 'neutral', label: 'this season' } },
    { icon: 'trend',    label: 'Total Profit',        value: f(D.kpis.profit,   { compact: true }),         tone: D.kpis.profit >= 0 ? 'profit' : 'loss',  nav: 'pooling',
      delta: D.kpis.roi > 0 ? { tone: 'profit', label: '+' + D.kpis.roi + '% ROI' }
           : D.kpis.roi < 0 ? { tone: 'loss', label: D.kpis.roi + '% ROI' } : undefined },
    { icon: 'rupee',    label: 'Tax Set Aside',       value: f(D.kpis.taxSetAside, { compact: true }),      tone: 'warn',    nav: 'settings',
      delta: D.kpis.grossProfit > 0 ? { tone: 'neutral', label: Math.round(D.kpis.taxSetAside / D.kpis.grossProfit * 100) + '% of gross' } : undefined },
    { icon: 'spark',    label: 'Portfolio XIRR',      value: xirrLabel(D.kpis.xirr),                        tone: D.kpis.xirr == null ? 'neutral' : D.kpis.xirr >= 0 ? 'profit' : 'loss', nav: 'pooling' },
    { icon: 'ledger',   label: 'Pending Settlements', value: D.kpis.pending, tone: D.kpis.pending > 0 ? 'warn' : 'profit', nav: 'settlement',
      delta: D.kpis.pendingAmount > 0 ? { tone: 'warn', label: f(D.kpis.pendingAmount, { compact: true }) } : undefined },
  ];

  // Personalised band: the signed-in member's own standing, pulled from the
  // same PoolMath-derived memberProfits the leaderboard uses. Hidden for an
  // admin who isn't themselves a pool member.
  const me = (D.memberProfits || []).find(m => m.you);
  const myRank = (D.memberProfits || []).findIndex(m => m.you) + 1;
  const myPending = me
    ? (D.settlements || []).filter(s => s.member === me.id && s.status === 'Pending').reduce((s, r) => s + (r.amount || 0), 0)
    : 0;
  const YouBand = me ? (
    <Card pad={0} hover onClick={() => navigate('pooling')} style={{ cursor: 'pointer', overflow: 'hidden' }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 16, padding: '15px 20px', background: 'var(--brand-tint)', border: '1px solid var(--brand)', borderRadius: 'var(--r-lg)', flexWrap: 'wrap' }}>
        <Avatar name={me.name} hue={me.avatarHue} size={46} you />
        <div style={{ flex: 1, minWidth: 150 }}>
          <div style={{ fontSize: 12.5, color: 'var(--ink-2)', fontWeight: 600 }}>Your pooled position</div>
          <div style={{ fontSize: 16, fontWeight: 800, marginTop: 2 }}>{me.name}<span style={{ color: 'var(--brand)', fontWeight: 600 }}> · You</span></div>
          <div style={{ fontSize: 11.5, color: 'var(--ink-3)', marginTop: 2 }}>{me.iposApplied} IPO{me.iposApplied === 1 ? '' : 's'} applied · {me.pans} PAN{me.pans === 1 ? '' : 's'}</div>
        </div>
        <div style={{ display: 'flex', gap: 24, flexWrap: 'wrap', rowGap: 10 }}>
          <YouStat label="Net profit" value={f(me.profit, { compact: true })} color={me.profit >= 0 ? 'var(--profit)' : 'var(--loss)'}
            sub={me.xirr != null ? xirrLabel(me.xirr) + ' XIRR' : null} />
          <YouStat label="Your rank" value={myRank > 0 ? '#' + myRank : '—'} sub={'of ' + (D.memberProfits || []).length + ' members'} />
          <YouStat label="Your pending" value={f(myPending, { compact: true })} color={myPending > 0 ? 'var(--warn)' : 'var(--ink-3)'}
            sub={myPending > 0 ? 'awaiting transfer' : 'all settled'} />
        </div>
      </div>
    </Card>
  ) : null;

  const ProfitTrend = (
    <ChartCard title="Monthly profit trend" sub="Pooled net profit · last 6 months"
      right={null}>
      <AreaChart data={D.monthlyProfit} h={184} fmt={v => f(v, { compact: true })} />
    </ChartCard>
  );
  const SmeVsMain = (
    <ChartCard title="SME vs Mainboard" sub="Profit split by board">
      <div style={{ display: 'flex', alignItems: 'center', gap: 22 }}>
        <Donut size={162} stroke={18}
          segments={[{ v: D.smeVsMain.sme, color: 'var(--sme)' }, { v: D.smeVsMain.mainboard, color: 'var(--mainboard)' }]}
          centerLabel={f(D.smeVsMain.sme + D.smeVsMain.mainboard, { compact: true })} centerSub="net profit" />
        <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
          {[['SME', D.smeVsMain.sme, 'var(--sme)'], ['Mainboard', D.smeVsMain.mainboard, 'var(--mainboard)']].map(([l, v, c]) => (
            <div key={l}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 7, fontSize: 13, fontWeight: 700 }}>
                <span style={{ width: 10, height: 10, borderRadius: 3, background: c }} /> {l}
              </div>
              <div className="num" style={{ fontSize: 19, fontWeight: 800, marginTop: 3 }}>{f(v, { compact: true })}</div>
              <div style={{ fontSize: 11.5, color: 'var(--ink-3)' }}>{(() => { const t = D.smeVsMain.sme + D.smeVsMain.mainboard; return t > 0 ? Math.round(v / t * 100) + '% of total' : '—'; })()}</div>
            </div>
          ))}
        </div>
      </div>
    </ChartCard>
  );
  const AllotHistory = (
    <ChartCard title="Allotment history" sub="Applications vs allotments"
      right={<Legend items={[{ label: 'Applied', color: 'var(--border-strong)' }, { label: 'Allotted', color: 'var(--brand)' }]} />}>
      <BarChart data={D.allotHistory} keys={['applied', 'allot']} colors={['var(--border-strong)', 'var(--brand)']} h={184} />
    </ChartCard>
  );

  const ProfitByIpo = <ProfitByIpoCard D={D} navigate={navigate} f={f} />;
  const ByCategory  = <CategoryCard D={D} f={f} />;

  // Recent activity = IPOs the pool actually applied to (any status), newest
  // first by exact IPO date (list/close/open), falling back to month.
  const recentActivity = (D.profitByIpo || [])
    .map(p => ({ ...p, ipo: D.ipo(p.id) }))
    .filter(r => r.ipo)
    .sort((a, b) => {
      const da = String(a.ipo.listDate || a.ipo.closeDate || a.ipo.openDate || a.month || '');
      const db = String(b.ipo.listDate || b.ipo.closeDate || b.ipo.openDate || b.month || '');
      return db.localeCompare(da);
    })
    .slice(0, 5);

  const RecentTable = (
    <Card pad={0}>
      <div style={{ padding: '16px 18px', display: 'flex', alignItems: 'center', justifyContent: 'space-between', borderBottom: '1px solid var(--border)' }}>
        <div style={{ fontSize: 14.5, fontWeight: 800 }}>Recent IPO activity</div>
        <Button variant="ghost" size="sm" onClick={() => navigate('admin')}>View all →</Button>
      </div>
      <div style={{ overflowX: 'auto' }}>
        <table style={{ width: '100%', borderCollapse: 'collapse', minWidth: 640 }}>
          <thead>
            <tr style={{ fontSize: 11.5, color: 'var(--ink-3)', textTransform: 'uppercase', letterSpacing: '.04em' }}>
              {['IPO', 'Board', 'Applied', 'Allotted', 'Profit', 'Status'].map((h, i) => (
                <th key={h} style={{ textAlign: i > 1 ? 'right' : 'left', fontWeight: 700, padding: '11px 18px' }}>{h}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {recentActivity.map(({ ipo, applied, allotted, net }) => (
              <tr key={ipo.id} className="ui-row-hover" onClick={() => navigate('ipo', { id: ipo.id })} style={{ borderTop: '1px solid var(--border)', cursor: 'pointer' }}>
                <td style={{ padding: '13px 18px' }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 11 }}>
                    <IpoLogo ipo={ipo} size={36} />
                    <div>
                      <div style={{ fontWeight: 700, fontSize: 13.5 }}>{ipo.short}</div>
                      <div style={{ fontSize: 11.5, color: 'var(--ink-3)' }}>{ipo.sector}</div>
                    </div>
                  </div>
                </td>
                <td style={{ padding: '13px 18px' }}><Badge tone={ipo.type === 'SME' ? 'sme' : 'mainboard'}>{ipo.type}</Badge></td>
                <td className="num" style={{ padding: '13px 18px', textAlign: 'right', color: 'var(--ink-2)' }}>{applied || '—'}</td>
                <td className="num" style={{ padding: '13px 18px', textAlign: 'right', color: 'var(--ink-2)' }}>{allotted || '—'}</td>
                <td className="num" style={{ padding: '13px 18px', textAlign: 'right', fontWeight: 700, color: net > 0 ? 'var(--profit)' : net < 0 ? 'var(--loss)' : 'var(--ink-3)' }}>{net !== 0 ? f(net, { compact: true }) : '—'}</td>
                <td style={{ padding: '13px 18px', textAlign: 'right' }}>
                  <Badge tone={ipo.status === 'Listed' ? 'profit' : ipo.status === 'Open' ? 'info' : 'neutral'}>{ipo.status}</Badge>
                </td>
              </tr>
            ))}
            {recentActivity.length === 0 && (
              <tr style={{ borderTop: '1px solid var(--border)' }}>
                <td colSpan={6} style={{ padding: '18px', textAlign: 'center', color: 'var(--ink-3)', fontSize: 13 }}>No IPO activity yet.</td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </Card>
  );

  // Small "vs solo" delta line -- how much more (or less) this member/PAN got
  // via pooling than they'd have kept just from their own allotment luck
  // (D.memberProfits/panProfits.soloProfit, see PoolMath.panSolo in db.js).
  // Omitted when there's nothing meaningful to show (no allotment history, or
  // pooling made no difference).
  const SoloDelta = ({ profit, soloProfit }) => {
    if (soloProfit == null) return null;
    const delta = Math.round(profit - soloProfit);
    if (delta === 0) return null;
    const up = delta > 0;
    return (
      <div style={{ fontSize: 11, fontWeight: 700, color: up ? 'var(--profit)' : 'var(--loss)', whiteSpace: 'nowrap' }}>
        {up ? '▲' : '▼'} {f(Math.abs(delta), { compact: true })} vs solo
      </div>
    );
  };

  // Annualised return for this member/PAN (D.memberProfits/panProfits.xirr,
  // see computeXirrData in db.js). Omitted when there isn't enough dated
  // cash-flow history to solve one (e.g. no applications yet).
  const XirrTag = ({ xirr }) => {
    if (xirr == null) return null;
    return (
      <div style={{ fontSize: 11, fontWeight: 700, color: 'var(--ink-3)', whiteSpace: 'nowrap' }}>
        {xirrLabel(xirr)} XIRR
      </div>
    );
  };

  // Member leaderboard — every member ranked by total net profit across all IPOs
  // (D.memberProfits, computed once in loadDB via PoolMath). Highlights the top
  // earner, then lists everyone with a relative profit bar.
  const memberRanks = (D.memberProfits || []).filter(m => m.profit > 0);
  const BOARD_LIMIT = 5;
  const [showAllMembers, setShowAllMembers] = useState(false);
  const [showAllPans,    setShowAllPans]    = useState(false);
  const [memberQuery,    setMemberQuery]    = useState('');
  const [panQuery,       setPanQuery]       = useState('');
  const topProfit   = memberRanks.length ? memberRanks[0].profit : 0;
  const mq          = memberQuery.trim().toLowerCase();
  const filteredMembers = mq ? memberRanks.filter(m => String(m.name || '').toLowerCase().includes(mq)) : memberRanks;
  const shownMembers    = mq ? filteredMembers : limitRows(memberRanks, BOARD_LIMIT, showAllMembers);

  const MemberLeaderboard = (
    <Card pad={0}>
      <div style={{ padding: '14px 18px', borderBottom: '1px solid var(--border)', display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
        <div>
          <div style={{ fontSize: 14.5, fontWeight: 800 }}>Member leaderboard</div>
          <div style={{ fontSize: 12.5, color: 'var(--ink-3)', marginTop: 2 }}>Net profit earned per member · across all IPOs</div>
        </div>
        {memberRanks.length > 0 && (
          <input value={memberQuery} onChange={e => setMemberQuery(e.target.value)}
            placeholder="Search member…" aria-label="Search member leaderboard"
            style={{ width: 155, padding: '6px 10px', borderRadius: 'var(--r-sm)', border: '1px solid var(--border-strong)', background: 'var(--surface)', color: 'var(--ink)', fontSize: 12.5, outline: 'none' }} />
        )}
      </div>
      {memberRanks.length > 0 ? (
        <>
          {!mq && (
            <div style={{ display: 'flex', alignItems: 'center', gap: 14, padding: '16px 18px', background: 'var(--profit-soft)', borderBottom: '1px solid var(--border)' }}>
              <Avatar name={memberRanks[0].name} hue={memberRanks[0].avatarHue} size={44} you={memberRanks[0].you} />
              <div style={{ flex: 1, minWidth: 0 }}>
                <Badge tone="profit" icon="spark">Top earner</Badge>
                <div style={{ fontSize: 15, fontWeight: 800, marginTop: 5 }}>
                  {memberRanks[0].name}{memberRanks[0].you && <span style={{ color: 'var(--brand)', fontWeight: 600 }}> · You</span>}
                </div>
                <div style={{ fontSize: 11.5, color: 'var(--ink-3)' }}>
                  {memberRanks[0].iposApplied} IPO{memberRanks[0].iposApplied === 1 ? '' : 's'} applied · {memberRanks[0].pans} PAN{memberRanks[0].pans === 1 ? '' : 's'}
                </div>
              </div>
              <div style={{ textAlign: 'right' }}>
                <div className="num" style={{ fontSize: 24, fontWeight: 800, color: 'var(--profit)', whiteSpace: 'nowrap' }}>{f(memberRanks[0].profit)}</div>
                <SoloDelta profit={memberRanks[0].profit} soloProfit={memberRanks[0].soloProfit} />
                <XirrTag xirr={memberRanks[0].xirr} />
              </div>
            </div>
          )}
          {shownMembers.length === 0 ? (
            <div style={{ padding: '20px 18px', textAlign: 'center', color: 'var(--ink-3)', fontSize: 13 }}>No members match “{memberQuery}”.</div>
          ) : shownMembers.map((m) => { const i = memberRanks.indexOf(m); return (
            <div key={m.id} style={{ display: 'flex', alignItems: 'center', gap: 12, padding: '11px 18px', borderTop: i === 0 && !mq ? 'none' : '1px solid var(--border)', background: m.you ? 'var(--brand-tint)' : 'transparent' }}>
              <span className="num" style={{ width: 18, textAlign: 'right', fontSize: 13, fontWeight: 700, color: 'var(--ink-3)' }}>{i + 1}</span>
              <Avatar name={m.name} hue={m.avatarHue} size={30} you={m.you} />
              <div style={{ flex: 1, minWidth: 0 }}>
                <div style={{ fontSize: 13.5, fontWeight: 700, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                  {m.name}{m.you && <span style={{ color: 'var(--brand)', fontWeight: 600 }}> · You</span>}
                </div>
                <div style={{ fontSize: 11, color: 'var(--ink-3)', marginTop: 1 }}>{m.iposApplied} IPO{m.iposApplied === 1 ? '' : 's'}</div>
                <div style={{ marginTop: 5 }}><Meter value={m.profit} max={topProfit} color="var(--profit)" style={{ height: 6 }} /></div>
              </div>
              <div style={{ textAlign: 'right' }}>
                <div className="num" style={{ fontSize: 14, fontWeight: 800, whiteSpace: 'nowrap' }}>{f(m.profit, { compact: true })}</div>
                <SoloDelta profit={m.profit} soloProfit={m.soloProfit} />
                <XirrTag xirr={m.xirr} />
              </div>
            </div>
          ); })}
          {!mq && <ShowAllToggle total={memberRanks.length} limit={BOARD_LIMIT} expanded={showAllMembers} onToggle={() => setShowAllMembers(e => !e)} noun="members" />}
        </>
      ) : (
        <div style={{ padding: '18px', textAlign: 'center', color: 'var(--ink-3)', fontSize: 13 }}>No member profits yet.</div>
      )}
    </Card>
  );

  // Same leaderboard, one row per PAN instead of rolled up by family (D.panProfits,
  // same PoolMath split memberProfits uses -- see computePanProfits in db.js).
  // Rolling up by family hides which PAN is actually carrying the total, which
  // matters once the allotted-PAN bonus makes individual PANs in the same
  // family earn different amounts.
  const panRanks  = (D.panProfits || []).filter(p => p.profit > 0);
  const topPanProfit = panRanks.length ? panRanks[0].profit : 0;
  const pq        = panQuery.trim().toLowerCase();
  const filteredPans = pq ? panRanks.filter(p =>
    String(p.holder || '').toLowerCase().includes(pq)
    || String(p.pan || '').toLowerCase().includes(pq)
    || String(p.memberName || '').toLowerCase().includes(pq)
  ) : panRanks;
  const shownPans = pq ? filteredPans : limitRows(panRanks, BOARD_LIMIT, showAllPans);

  const PanLeaderboard = (
    <Card pad={0}>
      <div style={{ padding: '14px 18px', borderBottom: '1px solid var(--border)', display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
        <div>
          <div style={{ fontSize: 14.5, fontWeight: 800 }}>PAN leaderboard</div>
          <div style={{ fontSize: 12.5, color: 'var(--ink-3)', marginTop: 2 }}>Net profit earned per PAN · across all IPOs</div>
        </div>
        {panRanks.length > 0 && (
          <input value={panQuery} onChange={e => setPanQuery(e.target.value)}
            placeholder="Search PAN or holder…" aria-label="Search PAN leaderboard"
            style={{ width: 165, padding: '6px 10px', borderRadius: 'var(--r-sm)', border: '1px solid var(--border-strong)', background: 'var(--surface)', color: 'var(--ink)', fontSize: 12.5, outline: 'none' }} />
        )}
      </div>
      {panRanks.length > 0 ? (
        <>
          {!pq && (
            <div style={{ display: 'flex', alignItems: 'center', gap: 14, padding: '16px 18px', background: 'var(--profit-soft)', borderBottom: '1px solid var(--border)' }}>
              <Avatar name={panRanks[0].holder} hue={panRanks[0].avatarHue} size={44} you={panRanks[0].you} />
              <div style={{ flex: 1, minWidth: 0 }}>
                <Badge tone="profit" icon="spark">Top earner</Badge>
                <div style={{ fontSize: 15, fontWeight: 800, marginTop: 5 }}>
                  {panRanks[0].holder}{panRanks[0].you && <span style={{ color: 'var(--brand)', fontWeight: 600 }}> · You</span>}
                </div>
                <div style={{ fontSize: 11.5, color: 'var(--ink-3)' }}>{panRanks[0].memberName} · {panRanks[0].isBacker ? 'Backer' : `${panRanks[0].apps} IPO${panRanks[0].apps === 1 ? '' : 's'}`}{panRanks[0].receivedFunding && ' · group-funded'}</div>
              </div>
              <div style={{ textAlign: 'right' }}>
                <div className="num" style={{ fontSize: 24, fontWeight: 800, color: 'var(--profit)', whiteSpace: 'nowrap' }}>{f(panRanks[0].profit)}</div>
                <SoloDelta profit={panRanks[0].profit} soloProfit={panRanks[0].soloProfit} />
                <XirrTag xirr={panRanks[0].xirr} />
              </div>
            </div>
          )}
          {shownPans.length === 0 ? (
            <div style={{ padding: '20px 18px', textAlign: 'center', color: 'var(--ink-3)', fontSize: 13 }}>No PANs match “{panQuery}”.</div>
          ) : shownPans.map((p) => { const i = panRanks.indexOf(p); return (
            <div key={p.id} style={{ display: 'flex', alignItems: 'center', gap: 12, padding: '11px 18px', borderTop: i === 0 && !pq ? 'none' : '1px solid var(--border)', background: p.you ? 'var(--brand-tint)' : 'transparent' }}>
              <span className="num" style={{ width: 18, textAlign: 'right', fontSize: 13, fontWeight: 700, color: 'var(--ink-3)' }}>{i + 1}</span>
              <Avatar name={p.holder} hue={p.avatarHue} size={30} you={p.you} />
              <div style={{ flex: 1, minWidth: 0 }}>
                <div style={{ fontSize: 13.5, fontWeight: 700, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                  {p.holder}{p.you && <span style={{ color: 'var(--brand)', fontWeight: 600 }}> · You</span>}
                  <span style={{ fontWeight: 600, color: 'var(--ink-3)' }}> · {p.memberName}</span>
                </div>
                <div style={{ fontSize: 11, color: 'var(--ink-3)', marginTop: 1 }}>
                  {p.isBacker ? 'Backer' : `${p.apps} IPO${p.apps === 1 ? '' : 's'}`}
                  {p.receivedFunding && <span style={{ color: 'var(--brand)', fontWeight: 600 }}> · group-funded</span>}
                </div>
                <div style={{ marginTop: 5 }}><Meter value={p.profit} max={topPanProfit} color="var(--profit)" style={{ height: 6 }} /></div>
              </div>
              <div style={{ textAlign: 'right' }}>
                <div className="num" style={{ fontSize: 14, fontWeight: 800, whiteSpace: 'nowrap' }}>{f(p.profit, { compact: true })}</div>
                <SoloDelta profit={p.profit} soloProfit={p.soloProfit} />
                <XirrTag xirr={p.xirr} />
              </div>
            </div>
          ); })}
          {!pq && <ShowAllToggle total={panRanks.length} limit={BOARD_LIMIT} expanded={showAllPans} onToggle={() => setShowAllPans(e => !e)} noun="PANs" />}
        </>
      ) : (
        <div style={{ padding: '18px', textAlign: 'center', color: 'var(--ink-3)', fontSize: 13 }}>No PAN profits yet.</div>
      )}
    </Card>
  );

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 18 }}>
      {/* Spotlight hero (variant) */}
      {layout === 'spotlight' && (
        <div className="dash-spotlight">
          <Card pad={24} style={{ background: 'linear-gradient(135deg, var(--brand) 0%, var(--brand-700) 100%)', border: 'none', color: '#fff', position: 'relative', overflow: 'hidden' }}>
            <div style={{ position: 'absolute', width: 280, height: 280, borderRadius: '50%', background: 'rgba(255,255,255,.08)', top: -120, right: -60 }} />
            <div style={{ position: 'relative' }}>
              <div style={{ fontSize: 13, fontWeight: 600, color: 'rgba(255,255,255,.8)' }}>Total pooled profit · this season</div>
              <div className="num" style={{ fontSize: 44, fontWeight: 800, letterSpacing: '-.02em', margin: '6px 0' }}>{f(D.kpis.profit)}</div>
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                {D.kpis.roi > 0 && <Badge tone="neutral" icon="arrowUp"><span style={{ color: '#fff' }}>+{D.kpis.roi}% ROI</span></Badge>}
                {D.kpis.xirr != null && <span style={{ background: 'rgba(255,255,255,.16)', borderRadius: 999, padding: '3px 11px', fontSize: 12, fontWeight: 700 }}>{xirrLabel(D.kpis.xirr)} XIRR</span>}
                <span style={{ background: 'rgba(255,255,255,.16)', borderRadius: 999, padding: '3px 11px', fontSize: 12, fontWeight: 700 }}>{D.kpis.allotments} IPOs allotted</span>
                {D.kpis.pendingAmount > 0 && <span style={{ background: 'rgba(255,255,255,.16)', borderRadius: 999, padding: '3px 11px', fontSize: 12, fontWeight: 700 }}>{f(D.kpis.pendingAmount, { compact: true })} pending</span>}
              </div>
            </div>
          </Card>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2,1fr)', gap: 14 }}>
            {kpiCards.slice(0, 4).map((k, i) => <KPICard key={i} {...k} />)}
          </div>
        </div>
      )}

      {/* KPI grid */}
      {layout !== 'spotlight' && (
        <div className="kpi-grid" style={{ display: 'grid', gridTemplateColumns: layout === 'compact' ? 'repeat(3,1fr)' : 'repeat(4,1fr)', gap: 12 }}>
          {kpiCards.map((k, i) => <KPICard key={i} {...k} onClick={k.nav ? () => navigate(k.nav) : undefined} />)}
        </div>
      )}

      {/* Your personal standing */}
      {YouBand}

      {/* Charts */}
      {layout === 'compact' ? (
        <div className="dash-charts-2" style={{ display: 'grid', gridTemplateColumns: '1.3fr 1fr', gap: 18 }}>
          {ProfitTrend}{SmeVsMain}
          <div style={{ gridColumn: '1 / -1' }}>{AllotHistory}</div>
        </div>
      ) : (
        <>
          <div className="dash-charts-2" style={{ display: 'grid', gridTemplateColumns: '1.5fr 1fr', gap: 18 }}>
            {ProfitTrend}{SmeVsMain}
          </div>
          <div className="dash-charts-2" style={{ display: 'grid', gridTemplateColumns: '1fr', gap: 18 }}>
            {AllotHistory}
          </div>
        </>
      )}

      {ByCategory}

      {ProfitByIpo}

      {RecentTable}

      <div className="dash-charts-2" style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 18, alignItems: 'start' }}>
        {MemberLeaderboard}
        {PanLeaderboard}
      </div>
    </div>
  );
}

Object.assign(window, { Dashboard, KPICard, ChartCard, Legend });
