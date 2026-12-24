/* ============================================================
   IPO Pool — Settlement Ledger
   Admin distributes net profit to members who applied.
   Profit = perPan × memberPanCount (for each member who applied).
   ============================================================ */

// Pay-a-settlement control: opens the receiver's UPI app pre-filled with the
// amount, shows a scannable QR (desktop / another phone), a Copy-UPI fallback,
// and an optional WhatsApp reminder to the payer. Needs receiver.upiId (VPA).
function UpiPay({ receiver, amount, payer, note }) {
  const [showQr, setShowQr] = useState(false);
  const [qrReady, setQrReady] = useState(() => !!window.qrToSvg);
  const [copied, setCopied] = useState(false);
  const f = (n) => (window.DB ? window.DB.fmtINR(n) : '₹' + n);
  const vpa = receiver && receiver.upiId;

  if (!vpa) {
    return <span style={{ fontSize: 11.5, color: 'var(--warn)', fontWeight: 600 }}>No UPI ID — add in Members</span>;
  }

  const uri = window.buildUpiUri({ vpa: vpa, name: receiver.name, amount: amount, note: note || 'IPO settlement' });
  const copy = () => { try { navigator.clipboard.writeText(vpa); setCopied(true); setTimeout(() => setCopied(false), 1500); } catch (e) {} };
  const waLink = payer && payer.phone
    ? window.waReminder(payer.phone, `Please pay ${f(amount)} to ${receiver.name} · UPI: ${vpa} (IPO settlement)`)
    : '';
  const missingPhone = payer && !payer.phone;

  const toggleQr = () => {
    const next = !showQr;
    setShowQr(next);
    if (next && !window.qrToSvg && window.loadScriptOnce) {
      window.loadScriptOnce('src/qrcode.js').then(() => setQrReady(true)).catch(() => {});
    }
  };

  const btn = { border: '1px solid var(--border-strong)', borderRadius: 'var(--r-sm)', padding: '5px 10px', fontSize: 12, fontWeight: 700, background: 'var(--surface)', color: 'var(--ink-2)', cursor: 'pointer', textDecoration: 'none', display: 'inline-flex', alignItems: 'center', gap: 5 };
  const payBtn = { ...btn, border: '1px solid var(--profit)', background: 'var(--profit-soft)', color: 'var(--profit)' };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 8, alignItems: 'flex-end' }}>
      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', justifyContent: 'flex-end', alignItems: 'center' }}>
        <a href={uri} style={payBtn}>↗ Pay via UPI</a>
        <button onClick={toggleQr} style={{ ...btn, background: showQr ? 'var(--surface-2)' : 'var(--surface)' }}>▤ QR</button>
        <button onClick={copy} style={btn}>{copied ? '✓ Copied' : '⧉ Copy UPI'}</button>
        {waLink
          ? <a href={waLink} target="_blank" rel="noopener noreferrer" style={btn}>Remind</a>
          : missingPhone && <span style={{ fontSize: 11, color: 'var(--ink-3)' }} title="Add phone in Admin → Members to enable Remind">No phone — add in Members</span>}
      </div>
      {showQr && (
        <div style={{ background: '#fff', padding: 10, borderRadius: 10, border: '1px solid var(--border)' }}>
          {qrReady && window.qrToSvg
            ? <div style={{ width: 140, height: 140 }} dangerouslySetInnerHTML={{ __html: window.qrToSvg(uri) }} />
            : <div style={{ width: 140, height: 140, display: 'grid', placeItems: 'center', fontSize: 12, color: '#666' }}>Loading QR…</div>}
          <div style={{ fontSize: 10.5, color: '#555', textAlign: 'center', marginTop: 4 }}>{f(amount)} → {receiver.name}</div>
        </div>
      )}
    </div>
  );
}

// Renders a minimal-transfer plan (payer→receiver arrows + UPI-pay) plus its
// net-position breakdown. Shared by the single-IPO view and the combined-
// across-pools view below, driven by whichever transferPlan/netPositions the
// caller passes in, so the two presentations can never drift apart.
function TransferPlanCard({ D, f, transferPlan, netPositions, title, subtitle, naiveCount, footnote, estimate, ipoName, fileSlug }) {
  const [copiedPlan, setCopiedPlan] = useState(false);
  const [pngStatus, setPngStatus] = useState('');
  if (!transferPlan.length) return null;
  const getItems = () => transferPlan.map(t => {
    const payer = D.member(t.from);
    const receiver = D.member(t.to);
    return (payer && receiver) ? { payer, receiver, amount: t.amount } : null;
  }).filter(Boolean);

  const copyPlan = () => {
    const items = getItems();
    if (!items.length) return;
    const totalAmt = items.reduce((s, x) => s + x.amount, 0);
    const tableRows = items.map(x => [
      window.shortWaName ? window.shortWaName(x.payer.name, 11) : x.payer.name,
      '->',
      window.shortWaName ? window.shortWaName(x.receiver.name, 12) : x.receiver.name,
      f(x.amount),
    ]);
    tableRows.push('---');
    tableRows.push([`Total (${items.length})`, '', '', f(totalAmt)]);
    const heading = ipoName ? `*${ipoName} · ${title}*` : `*${title}*`;
    const out = [
      `${heading} (${items.length} transfer${items.length === 1 ? '' : 's'})`,
      window.fmtWaTable(['From', '', 'To', 'Amount'], tableRows, { aligns: ['l', 'l', 'l', 'r'], maxCols: [11, 2, 12, 9], gap: '  ' }),
    ];
    const upiSeen = new Set();
    const upiList = [];
    items.forEach(x => {
      if (x.receiver.upiId && !upiSeen.has(x.receiver.id)) {
        upiSeen.add(x.receiver.id);
        upiList.push(`${x.receiver.name}: ${x.receiver.upiId}`);
      }
    });
    if (upiList.length > 0) out.push('UPI IDs: ' + upiList.join(' · '));
    const msg = out.join('\n');
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(msg);
      else if (window.prompt) window.prompt('Copy transfer plan:', msg);
      setCopiedPlan(true);
      setTimeout(() => setCopiedPlan(false), 1500);
    } catch (e) {}
  };

  const sharePlanPng = async (forceDownload = false) => {
    if (!window.SummaryCardPng) return;
    const items = getItems();
    if (!items.length) return;
    const totalAmt = items.reduce((s, x) => s + x.amount, 0);
    const upiSeen = new Set();
    const upiList = [];
    items.forEach(x => {
      if (x.receiver.upiId && !upiSeen.has(x.receiver.id)) {
        upiSeen.add(x.receiver.id);
        upiList.push(`${x.receiver.name} (${x.receiver.upiId})`);
      }
    });
    const spec = {
      title: ipoName ? `${ipoName} · ${title}` : title,
      subtitle: `${items.length} transfer${items.length === 1 ? '' : 's'} · Total ${f(totalAmt)}${estimate ? ' · Estimate' : ''}`,
      kpis: [
        { label: 'Transfers', value: String(items.length), tone: 'brand' },
        { label: 'Total to transfer', value: f(totalAmt), tone: 'profit' },
        ...(naiveCount > 0 ? [{ label: 'Transfers saved', value: `${Math.max(0, naiveCount - items.length)}`, tone: 'ink' }] : []),
      ],
      sections: [{
        heading: 'Who Pays Whom',
        headers: ['Payer (Sends)', 'Receiver (Gets)', 'UPI ID', 'Amount'],
        aligns: ['l', 'l', 'l', 'r'],
        colFracs: [0.27, 0.27, 0.26, 0.20],
        rows: items.map(x => [
          { text: x.payer.name, tone: 'loss', bold: true },
          { text: x.receiver.name, tone: 'profit', bold: true },
          x.receiver.upiId ? { text: x.receiver.upiId, mono: true, tone: 'muted' } : { text: '—', tone: 'muted' },
          { text: f(x.amount), bold: true },
        ]),
        footerRows: [
          [`Total (${items.length})`, '', '', { text: f(totalAmt), tone: 'profit', bold: true }],
        ],
      }],
      footnote: upiList.length > 0 ? `UPI IDs: ${upiList.join(' · ')}` : 'Generated by IPO Pool',
    };
    const slug = String(fileSlug || 'transfers').toLowerCase().replace(/[^a-z0-9]+/g, '-');
    const mode = await window.SummaryCardPng.copyOrDownload(spec, `ipopool-${slug}-transfers.png`, forceDownload);
    if (mode === 'copied' || mode === 'downloaded') {
      setPngStatus(mode);
      setTimeout(() => setPngStatus(''), 2000);
    }
  };
  return (
    <Card pad={0}>
      <div style={{ padding: '14px 18px', borderBottom: '1px solid var(--border)', display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 10 }}>
        <div>
          <div style={{ fontSize: 14.5, fontWeight: 800, display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            {title}
            {estimate && <Badge tone="warn">Estimate · not finalized</Badge>}
          </div>
          <div style={{ fontSize: 12, color: 'var(--ink-3)', marginTop: 2 }}>
            {subtitle} · {transferPlan.length} transfer{transferPlan.length !== 1 ? 's' : ''} needed
          </div>
          {estimate && (
            <div style={{ fontSize: 12, color: 'var(--warn)', fontWeight: 600, marginTop: 4 }}>
              Worked out from the current allotments and settings. Amounts can still change — finalize payouts before anyone transfers money.
            </div>
          )}
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
          {naiveCount > 0 && (
            <div style={{ fontSize: 12, color: 'var(--ink-3)', fontWeight: 600 }}>
              (without pooling this would be {naiveCount} transfers)
            </div>
          )}
          <Button variant="ghost" size="sm" icon={copiedPlan ? 'check' : 'copy'} onClick={copyPlan}>
            {copiedPlan ? 'Copied text' : 'Copy text'}
          </Button>
          <Button variant="ghost" size="sm" icon={pngStatus ? 'check' : 'spark'} onClick={() => sharePlanPng(false)}>
            {pngStatus === 'copied' ? 'Copied PNG' : pngStatus === 'downloaded' ? 'Saved PNG' : 'Copy image'}
          </Button>
          <IconButton name="download" size={30} tip="Download transfer plan PNG" onClick={() => sharePlanPng(true)} />
        </div>
      </div>
      <div style={{ padding: '8px 18px 18px' }}>
        {transferPlan.map((t, i) => {
          const payer    = D.member(t.from);
          const receiver = D.member(t.to);
          if (!payer || !receiver) return null;
          return (
            <div key={i} style={{ display: 'flex', alignItems: 'center', gap: 12, padding: '12px 0', borderBottom: i < transferPlan.length - 1 ? '1px solid var(--border)' : 'none', flexWrap: 'wrap' }}>
              {/* Payer */}
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 130 }}>
                <Avatar name={payer.name} hue={payer.avatarHue} size={36} />
                <div>
                  <div style={{ fontSize: 13, fontWeight: 700 }}>{payer.name}</div>
                  <div style={{ fontSize: 11.5, color: 'var(--loss)', fontWeight: 600 }}>Pays</div>
                </div>
              </div>

              {/* Arrow + amount */}
              <div style={{ flex: 1, display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 2, minWidth: 120 }}>
                <div className="num" style={{ fontSize: 18, fontWeight: 900, color: 'var(--ink)' }}>{f(t.amount)}</div>
                <div style={{ width: '100%', display: 'flex', alignItems: 'center', gap: 0 }}>
                  <div style={{ flex: 1, height: 2, background: 'var(--border)' }} />
                  <div style={{ fontSize: 16, color: 'var(--ink-3)', lineHeight: 1, padding: '0 4px' }}>→</div>
                  <div style={{ flex: 1, height: 2, background: 'var(--brand)', opacity: .5 }} />
                </div>
                <div style={{ fontSize: 11, color: 'var(--ink-3)', fontWeight: 600 }}>UPI / bank</div>
              </div>

              {/* Receiver */}
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 130, justifyContent: 'flex-end', flexDirection: 'row-reverse' }}>
                <Avatar name={receiver.name} hue={receiver.avatarHue} size={36} />
                <div style={{ textAlign: 'right' }}>
                  <div style={{ fontSize: 13, fontWeight: 700 }}>{receiver.name}</div>
                  <div style={{ fontSize: 11.5, color: 'var(--profit)', fontWeight: 600 }}>Receives</div>
                </div>
              </div>

              {/* Pay action (wraps to its own line) */}
              <div style={{ flexBasis: '100%', display: 'flex', justifyContent: 'flex-end' }}>
                <UpiPay receiver={receiver} payer={payer} amount={t.amount} />
              </div>
            </div>
          );
        })}
      </div>

      {/* Net-position breakdown */}
      <div style={{ borderTop: '1px solid var(--border)', padding: '12px 18px' }}>
        <div style={{ fontSize: 11.5, fontWeight: 700, color: 'var(--ink-3)', textTransform: 'uppercase', letterSpacing: '.04em', marginBottom: 10 }}>Net positions</div>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          {(() => {
            const entries = Object.entries(netPositions).filter(([id]) => D.member(id));
            const maxBar  = Math.max(1, ...entries.map(([, net]) => Math.abs(net)));
            return entries.map(([id, net]) => {
              const m       = D.member(id);
              const isPayer = net > 0;
              const barPct  = Math.abs(net) / maxBar * 100;
              return (
                <div key={id} style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                  <Avatar name={m.name} hue={m.avatarHue} size={28} />
                  <div style={{ width: 100, fontSize: 13, fontWeight: 700, flexShrink: 0 }}>{m.name}</div>
                  <div style={{ flex: 1, height: 6, background: 'var(--border)', borderRadius: 999, overflow: 'hidden' }}>
                    <div style={{ height: '100%', width: barPct + '%', background: isPayer ? 'var(--loss)' : 'var(--profit)', borderRadius: 999 }} />
                  </div>
                  <div className="num" style={{ fontSize: 13, fontWeight: 800, color: isPayer ? 'var(--loss)' : 'var(--profit)', width: 90, textAlign: 'right' }}>
                    {isPayer ? '−' : '+'}{f(Math.abs(net))}
                  </div>
                  <div style={{ fontSize: 11.5, color: 'var(--ink-3)', width: 50, textAlign: 'right', fontWeight: 600 }}>
                    {isPayer ? 'pays' : 'gets'}
                  </div>
                </div>
              );
            });
          })()}
        </div>
        <div style={{ marginTop: 10, fontSize: 12, color: 'var(--ink-3)' }}>{footnote}</div>
      </div>
    </Card>
  );
}

function SettlementLedger({ navigate, id }) {
  const D = window.DB;
  const f = (n, o) => D.fmtINR(n, o);

  // Settled pools are hidden from the working strip by default; a toggle reveals
  // them (shown automatically if every pool is settled).
  const activeTabPools = D.pools.filter(p => p.status !== 'Settled');
  const settledPools   = D.pools.filter(p => p.status === 'Settled');

  // Select IPO (from nav context or default to first ACTIVE pool)
  const [selIpo, setSelIpo] = useState(id || activeTabPools[0]?.ipo || D.pools[0]?.ipo);
  const [showSettled, setShowSettled] = useState(false);
  const effectiveShow = showSettled || activeTabPools.length === 0;
  const visiblePools  = effectiveShow ? [...activeTabPools, ...settledPools] : activeTabPools;
  const pool    = D.pools.find(p => p.ipo === selIpo) || D.pools[0] || null;
  const me      = D.members.find(m => m.you);

  if (!pool) return (
    <Card pad={32} style={{ textAlign: 'center', display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 14 }}>
      <div style={{ width: 52, height: 52, borderRadius: 14, background: 'var(--surface-2)', display: 'grid', placeItems: 'center' }}>
        <Icon name="ledger" size={26} color="var(--ink-3)" />
      </div>
      <div style={{ fontSize: 16, fontWeight: 800 }}>No settlements yet</div>
      <div style={{ fontSize: 13.5, color: 'var(--ink-3)', maxWidth: 360, lineHeight: 1.6 }}>
        Go to <strong>Profit Pool</strong>, review the calculated splits, then click <strong>Finalize payouts</strong> to generate the settlement ledger.
      </div>
      <Button variant="primary" icon="pool" onClick={() => window.__navigate && window.__navigate('pooling')}>Go to Profit Pool</Button>
    </Card>
  );

  const ipo = D.ipo(pool.ipo);
  const combo = D.comboFor ? D.comboFor(selIpo) : null;
  const comboPeers = combo ? (combo.ipoIds || []).map(pid => D.ipo(pid)).filter(Boolean) : [];
  const comboCatSet = new Set(combo && Array.isArray(combo.categories) ? combo.categories : []);

  // Net profit per category — uses the rates captured on the pool at finalize
  // time (falling back to local settings for legacy pools) via the shared
  // PoolMath, so the ledger matches what the Profit Pool screen computed.
  const rates        = window.ratesForIpo(selIpo);
  const stcgRate     = rates.stcg;
  const brokerageAmt = rates.brok;
  const bonusRate    = rates.bonus;
  const ipoAllots    = D.allotsOfIpo(selIpo);
  const CAT_ORDER    = ['SME', 'Retail', 'sHNI', 'bHNI'];
  const categories   = CAT_ORDER.filter(c => ipoAllots.some(a => a.category === c));
  const panToMember  = (panId) => { const p = D.pan(panId); return p ? p.member : null; };
  const catSummaries = categories.map(cat => {
    const ca = ipoAllots.filter(a => a.category === cat);
    const cr = window.ratesForCategory(selIpo, cat);
    const inComboCat = comboCatSet.has(cat) && window.comboCategorySummary;
    const effBrok = (inComboCat && !ca.some(a => a.status === 'allotted')) ? 0 : cr.brok;
    const m  = window.PoolMath.category(ca, cr.stcg, effBrok, cr.bonus);
    const cs = inComboCat ? window.comboCategorySummary(combo, cat) : null;
    return { cat, net: m.net, bonusTotal: m.bonusTotal, perPan: cs ? cs.perApp : m.perPan, total: m.total };
  });
  const totalNet   = catSummaries.reduce((s, d) => s + d.net, 0);
  const totalBonus = catSummaries.reduce((s, d) => s + d.bonusTotal, 0);
  // Per-member bonus, keyed by category, so the ledger row can show the
  // amount split back into pool-share + bonus -- r.amount is the two summed
  // together (see finalizePayouts in screens-pool.jsx), so the PANs column
  // showing only "N × perPan" undercounted whenever a member's bonus was
  // nonzero. Recomputed live from PoolMath, same as catPerPan just above --
  // if allotments changed after finalize the ledgerStale banner already
  // flags it, this doesn't need its own staleness check.
  const catBonusByMember = {};
  categories.forEach(cat => {
    const ca = ipoAllots.filter(a => a.category === cat);
    const cr = window.ratesForCategory(selIpo, cat);
    catBonusByMember[cat] = window.PoolMath.memberBonuses(ca, cr.stcg, cr.brok, cr.bonus, panToMember);
  });
  const myPanIds = D.pans.filter(p => p.member === me?.id).map(p => p.id);
  const isSME    = ipo?.type === 'SME';

  // Your retained share — taken from the SAME payload Finalize writes
  // (buildFinalizePayload is SME-aware: the combined lot/head split for SME,
  // per-category equal for Mainboard), so this band reconciles exactly with the
  // ledger rows below instead of re-deriving per category. amount already folds
  // in your personal allotted-PAN bonus, matching what was settled.
  const finalizePayload = useMemo(
    () => window.buildFinalizePayload(selIpo),
    [selIpo, ipoAllots, stcgRate, brokerageAmt, bonusRate]
  );

  const myCatAmounts = {};
  const livePansByRow = {};
  (finalizePayload.rows || []).forEach(r => {
    livePansByRow[r.memberId + '|' + r.category] = r.pans;
    if (r.memberId === me?.id) {
      myCatAmounts[r.category] = { amount: r.amount, pans: r.pans, bonus: r.bonusAmount || 0 };
    }
  });
  const myShare = Object.keys(myCatAmounts).reduce((s, c) => s + myCatAmounts[c].amount, 0);

  // Settlement rows for this IPO (synced when D.settlements updates via SWR/Realtime)
  const [rows, setRows] = useState(D.settlements.filter(s => s.ipo === selIpo));
  useEffect(() => {
    setRows(D.settlements.filter(s => s.ipo === selIpo));
  }, [D.settlements, selIpo]);

  const ledgerStale = useMemo(() => {
    if (!rows.length) return false;
    const expected = {};
    (finalizePayload.rows || []).forEach(r => { expected[r.memberId + '|' + r.category] = r.amount; });
    const seen = new Set();
    for (const r of rows) {
      const k = r.member + '|' + r.category;
      seen.add(k);
      if (expected[k] === undefined || expected[k] !== r.amount) return true;
    }
    return Object.keys(expected).some(k => !seen.has(k));
  }, [rows, finalizePayload]);

  // ── Net position per member, for ONE IPO's pool (single source for both the
  // transfer plan and the net-position display, so the two can never drift,
  // and shared by the combined-across-pools view further below so it can't
  // compute this any differently either) ─────────────────────────────────────
  //   received = gross gain from their allotted PANs (money already in account)
  //   holdings = received − their pro-rata share of total cost (STCG + brokerage)
  //   owed     = their pooled entitlement (sum of settlement shares)
  //   net = holdings − owed   (+ve → overfunded → PAYER, −ve → RECEIVER)
  // Cost is attributed proportional to gross gain, so Σ net = 0 (payers exactly
  // fund receivers) — unlike a bare (1 − STCG%) which omits brokerage.
  const computeNetPositionsForIpo = (ipoId) => {
    const allots     = D.allotsOfIpo(ipoId);
    const settleRows = D.settlements.filter(s => s.ipo === ipoId);
    const cats       = CAT_ORDER.filter(c => allots.some(a => a.category === c));

    // When payouts haven't been finalized yet (D.settlements has no rows for
    // this IPO), estimate each member's owed share from buildFinalizePayload so
    // the pre-finalize "Estimated transfer plan" computes real transfers.
    const owedRows = settleRows.length > 0
      ? settleRows.map(r => ({ memberId: r.member, amount: r.amount }))
      : (ipoId === selIpo ? (finalizePayload.rows || []) : (window.buildFinalizePayload(ipoId).rows || []));

    const memberOwed = {};
    owedRows.forEach(r => { memberOwed[r.memberId] = (memberOwed[r.memberId] || 0) + r.amount; });

    const memberReceived = {};
    allots.forEach(a => {
      if (a.status !== 'allotted') return;
      const panObj = D.pan(a.pan);
      if (panObj) memberReceived[panObj.member] = (memberReceived[panObj.member] || 0) + (a.gain || 0);
    });

    // Total gross and total cost (STCG + brokerage only) across categories.
    // The allotted-PAN bonus is deliberately NOT counted as a cost here: it is
    // money the allottee keeps for themselves (already folded into `owed` via
    // the settlement amount), not tax/brokerage that reduces what's really
    // available from their gross receipt. Using (gross − net) would double
    // count it as a cost AND as part of owed, throwing off every transfer.
    let grossTotal = 0, costTotal = 0;
    const ipoCombo = D.comboFor ? D.comboFor(ipoId) : null;
    const ipoComboCats = new Set(ipoCombo && Array.isArray(ipoCombo.categories) ? ipoCombo.categories : []);
    cats.forEach(cat => {
      const ca = allots.filter(a => a.category === cat);
      const cr = window.ratesForCategory(ipoId, cat);
      const effBrok = (ipoComboCats.has(cat) && !ca.some(a => a.status === 'allotted')) ? 0 : cr.brok;
      const m = window.PoolMath.category(ca, cr.stcg, effBrok, cr.bonus);
      grossTotal += m.gross; costTotal += (m.stcgAmt + effBrok);
    });

    const ids = new Set([...Object.keys(memberOwed), ...Object.keys(memberReceived)]);
    const out = {};
    ids.forEach(id => {
      const received  = memberReceived[id] || 0;
      const costShare = grossTotal !== 0 ? costTotal * (received / grossTotal) : 0;
      out[id] = Math.round((received - costShare) - (memberOwed[id] || 0));
    });
    return out;
  };
  const netPositions = useMemo(() => {
    if (!combo || !(combo.ipoIds || []).length) return computeNetPositionsForIpo(selIpo);
    const merged = {};
    (combo.ipoIds || []).forEach(pid => {
      const pos = computeNetPositionsForIpo(pid);
      Object.keys(pos).forEach(mid => { merged[mid] = (merged[mid] || 0) + pos[mid]; });
    });
    return merged;
  }, [rows, ipoAllots, categories, stcgRate, brokerageAmt, bonusRate, selIpo, combo]);

  // ── Minimal-transfer plan: greedy debt minimization over a set of net
  // positions. Matches the largest payer against the largest receiver
  // repeatedly -- fewest possible transfers to bring every balance to zero.
  // Shared by the single-IPO and combined-across-pools views.
  const greedyTransferPlan = (netPos) => {
    const entries = Object.entries(netPos)
      .filter(([, net]) => Math.abs(net) > 5)
      .map(([id, net]) => ({ id, net }));

    const payers    = entries.filter(n => n.net > 0).map(n => ({ ...n, bal: n.net  })).sort((a,b) => b.bal - a.bal);
    const receivers = entries.filter(n => n.net < 0).map(n => ({ ...n, bal: -n.net })).sort((a,b) => b.bal - a.bal);

    const transfers = [];
    let pi = 0, ri = 0;
    while (pi < payers.length && ri < receivers.length) {
      const p = payers[pi], r = receivers[ri];
      const amt = Math.min(p.bal, r.bal);
      transfers.push({ from: p.id, to: r.id, amount: amt });
      p.bal -= amt; r.bal -= amt;
      if (p.bal < 5) pi++;
      if (r.bal < 5) ri++;
    }
    return transfers;
  };
  const transferPlan = useMemo(() => greedyTransferPlan(netPositions), [netPositions]);

  const [tab,     setTab]     = useState('All');
  const [marking, setMarking] = useState(null);
  const [inspectMember, setInspectMember] = useState(null);
  const [settleQuery, setSettleQuery] = useState('');
  const [confirmBulk, setConfirmBulk] = useState(null); // null | 'single' | 'combined'

  useEffect(() => {
    if (!confirmBulk) return;
    const onKey = (e) => { if (e.key === 'Escape') setConfirmBulk(null); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [confirmBulk]);

  const pendingRows    = rows.filter(r => r.status === 'Pending');
  const paidRows       = rows.filter(r => r.status === 'Paid');
  const pendingPayout  = pendingRows.reduce((s, r) => s + r.amount, 0);
  const paidPayout     = paidRows.reduce((s, r) => s + r.amount, 0);
  const settledCount   = paidRows.length;
  const settleQ        = settleQuery.trim().toLowerCase();
  const filteredBase   = (tab === 'All' ? rows : tab === 'Pending' ? pendingRows : paidRows).filter(r => {
    if (!settleQ) return true;
    const m = D.member(r.member);
    return String(m?.name || '').toLowerCase().includes(settleQ)
      || String(m?.email || '').toLowerCase().includes(settleQ)
      || String(r.category || '').toLowerCase().includes(settleQ);
  });
  const ledgerCols = [
    { key: 'member',   label: 'Member',   align: 'left',  get: r => (D.member(r.member) || {}).name || '' },
    { key: 'category', label: 'Category', align: 'left',  get: r => r.category || '' },
    { key: 'pans',     label: 'PANs',     align: 'right', get: r => r.pans || 0, defDir: 'desc' },
    { key: 'amount',   label: 'Amount',   align: 'right', get: r => r.amount || 0, defDir: 'desc' },
    { key: 'status',   label: 'Status',   align: 'right', get: r => r.status || '' },
    { key: 'date',     label: 'Date',     align: 'right', get: r => r.date || '', defDir: 'desc' },
  ];
  const [ledgerSort, onLedgerSort] = useSortState(null);
  const filtered       = sortRows(filteredBase, ledgerSort, ledgerCols);

  // Fully settled: the pool is marked Settled, or every generated row is Paid.
  // When settled the ledger is read-only (no mark actions) and a banner shows.
  const isSettled      = pool?.status === 'Settled' || (rows.length > 0 && pendingRows.length === 0);
  const lastPaidDate   = paidRows.map(r => r.date).filter(Boolean).sort().slice(-1)[0] || null;

  // Self-heal: if every row is Paid but the pool still says Distributing (e.g.
  // it was re-finalized after settling, or the settle write once failed), flip
  // it to Settled. Admin-only — RLS would reject the write for anyone else.
  useEffect(() => {
    if (!pool || pool.status === 'Settled' || !D.me?.isAdmin) return;
    if (rows.length === 0 || rows.some(r => r.status !== 'Paid')) return;
    D.mutations.markPoolSettled(pool.ipo).catch(e => console.warn('[IPOPool] auto-settle failed', e));
  }, [pool?.ipo, pool?.status, rows]);

  // Surfaced, not swallowed: markSettlementPaid throws a useful
  // "check admin permissions" message that used to go only to the console,
  // leaving the row silently Pending with no explanation.
  const [payErr, setPayErr] = useState('');

  const markPaid = async (settlementId) => {
    setMarking(settlementId); setPayErr('');
    try {
      await D.mutations.markSettlementPaid(settlementId);
      const updated = D.settlements.filter(s => s.ipo === selIpo);
      setRows(updated);
      if (updated.length > 0 && updated.every(s => s.status === 'Paid')) {
        await D.mutations.markPoolSettled(selIpo);
      }
    } catch(e) { console.error(e); setPayErr(e.message || 'Could not mark this payment as paid.'); }
    setMarking(null);
  };

  const [markingAll, setMarkingAll] = useState(false);
  const markAllPaid = async () => {
    const pending = rows.filter(r => r.status === 'Pending');
    if (!pending.length) return;
    setMarkingAll(true); setPayErr('');
    try {
      for (const r of pending) {
        await D.mutations.markSettlementPaid(r.id);
      }
      const updated = D.settlements.filter(s => s.ipo === selIpo);
      setRows(updated);
      if (updated.length > 0 && updated.every(s => s.status === 'Paid')) {
        await D.mutations.markPoolSettled(selIpo);
      }
    } catch(e) { console.error(e); setPayErr(e.message || 'Could not mark these payments as paid.'); }
    setMarkingAll(false);
  };

  const exportCSV = () => {
    const esc = v => `"${String(v).replace(/"/g,'""')}"`;
    const header = ['Member', 'Category', 'PANs', 'Amount', 'Status', 'Date'];
    const lines = filtered.map(r => {
      const m = D.member(r.member);
      return [m?.name || r.member, r.category, r.pans, r.amount, r.status, r.date || ''].map(esc).join(',');
    });
    const csv = [header.map(esc).join(','), ...lines].join('\n');
    const a = document.createElement('a');
    a.href = 'data:text/csv;charset=utf-8,' + encodeURIComponent(csv);
    a.download = `settlements-${ipo?.short || selIpo}-${tab}.csv`;
    a.click();
  };

  // ── Combined settlement across selected open ("Distributing") pools ───────────
  // Several small IPOs each owing a member ₹15-45 (or offsetting across two
  // IPOs) is common — this lets the admin pick any 2+ active pools (defaulting
  // to all pools with pending rows) and net them into one combined transfer plan
  // + one-tap payment batch instead of repeating transfers per IPO.
  const [combineMode, setCombineMode] = useState(false);
  const [combineTick, setCombineTick] = useState(0);   // eslint-disable-line no-unused-vars
  const [copiedCombinedWa, setCopiedCombinedWa] = useState(false);
  const poolsWithPending = activeTabPools.filter(p => D.settlements.some(s => s.ipo === p.ipo && s.status === 'Pending'));
  const [selectedCombineIpos, setSelectedCombineIpos] = useState(() =>
    (poolsWithPending.length > 0 ? poolsWithPending : activeTabPools).map(p => p.ipo)
  );
  const activePoolIdSet = new Set(activeTabPools.map(p => p.ipo));
  const selectedCombineList = selectedCombineIpos.filter(pid => activePoolIdSet.has(pid));
  const combinePools = selectedCombineList.length > 0
    ? activeTabPools.filter(p => selectedCombineList.includes(p.ipo))
    : (poolsWithPending.length > 0 ? poolsWithPending : activeTabPools);
  const toggleCombineIpo = (ipoId) => {
    setSelectedCombineIpos(prev => {
      const cur = prev.filter(id => activePoolIdSet.has(id));
      if (cur.includes(ipoId)) {
        if (cur.length <= 1) return cur; // keep at least 1 IPO selected
        return cur.filter(id => id !== ipoId);
      }
      return [...cur, ipoId];
    });
  };
  const combinedRows = (() => {
    const poolIds = new Set(combinePools.map(p => p.ipo));
    return D.settlements.filter(s => poolIds.has(s.ipo));
  })();
  const fundingHintFor = (ipoId, memberId, categoryFilter = null) => {
    if (!D.memberIpoBreakdown) return null;
    const bd = D.memberIpoBreakdown(ipoId, memberId);
    if (!bd) return null;
    const backed = (bd.backedSlices || []).filter(b =>
      (!categoryFilter || b.category === categoryFilter) && !b.selfFamily && (b.amount !== 0 || (b.fundedAmount || 0) > 0)
    );
    const sharedOut = (bd.ownApps || []).filter(a =>
      (!categoryFilter || a.category === categoryFilter) && a.fundingMode
    ).flatMap(a => (a.funders || []).filter(fn => !fn.isSelfFamily && (fn.amount !== 0 || (fn.fundedAmount || 0) > 0)));
    if (!backed.length && !sharedOut.length) return null;
    const backedTotal  = backed.reduce((s, b) => s + (b.amount || 0), 0);
    const backedFunded = backed.reduce((s, b) => s + (b.fundedAmount || 0), 0);
    const backedNames  = Array.from(new Set(backed.map(b => b.holderMemberName || b.holderName).filter(Boolean)));
    const sharedTotal  = sharedOut.reduce((s, fn) => s + (fn.amount || 0), 0);
    const sharedFunded = sharedOut.reduce((s, fn) => s + (fn.fundedAmount || 0), 0);
    const sharedNames  = Array.from(new Set(sharedOut.map(fn => fn.memberName || fn.holder).filter(Boolean)));
    return { backedTotal, backedFunded, backedNames, sharedTotal, sharedFunded, sharedNames, hasFunding: backed.length > 0 || sharedOut.length > 0 };
  };
  const fmtBackedLabel = (names, fundedAmt, profitAmt) => {
    const cap = fundedAmt > 0 ? ` · ${f(fundedAmt, { compact: true })} funded` : '';
    const pft = profitAmt !== 0 ? (fundedAmt > 0 ? ` → ${f(profitAmt, { compact: true })} profit` : ` ${f(profitAmt, { compact: true })}`) : '';
    return `Via funding · ${names.join(', ')}${cap}${pft}`;
  };
  const fmtSharedLabel = (names, fundedAmt, profitAmt) => {
    const cap = fundedAmt > 0 ? ` · ${f(fundedAmt, { compact: true })} funded` : '';
    const pft = profitAmt !== 0 && fundedAmt > 0 ? ` → ${f(profitAmt, { compact: true })} profit` : '';
    return `Shared w/ ${names.join(', ')}${cap}${pft}`;
  };
  const combinedPendingGroups = (() => {
    const map = {};
    combinedRows.forEach(r => {
      if (r.status !== 'Pending') return;
      if (!map[r.member]) map[r.member] = { member: r.member, pending: 0, ipoAmounts: {} };
      map[r.member].pending += r.amount;
      map[r.member].ipoAmounts[r.ipo] = (map[r.member].ipoAmounts[r.ipo] || 0) + r.amount;
    });
    return Object.values(map).sort((a, b) => Math.abs(b.pending) - Math.abs(a.pending));
  })();
  const filteredCombinedGroups = settleQ
    ? combinedPendingGroups.filter(g => {
        const m = D.member(g.member);
        return String(m?.name || '').toLowerCase().includes(settleQ) || String(m?.email || '').toLowerCase().includes(settleQ);
      })
    : combinedPendingGroups;
  const combinedTotal   = combinedRows.reduce((s, r) => s + r.amount, 0);
  const combinedPending = combinedRows.filter(r => r.status === 'Pending').reduce((s, r) => s + r.amount, 0);
  const combinedPaid    = combinedRows.filter(r => r.status === 'Paid').reduce((s, r) => s + r.amount, 0);

  // Net positions are additive per member across independent pools, so summing
  // each chosen IPO's own net position (computeNetPositionsForIpo, same math the
  // single-IPO view uses) and running the SAME greedy minimizer once over the
  // combined totals gives the fewest transfers across all chosen IPOs together.
  const combinedNetPositions = (() => {
    const totals = {};
    combinePools.forEach(p => {
      Object.entries(computeNetPositionsForIpo(p.ipo)).forEach(([mid, net]) => {
        totals[mid] = (totals[mid] || 0) + net;
      });
    });
    return totals;
  })();
  const combinedTransferPlan = greedyTransferPlan(combinedNetPositions);

  const settlePoolsIfComplete = async () => {
    for (const p of combinePools) {
      const poolRows = D.settlements.filter(s => s.ipo === p.ipo);
      if (poolRows.length > 0 && poolRows.every(s => s.status === 'Paid')) {
        await D.mutations.markPoolSettled(p.ipo);
      }
    }
  };

  const copyCombinedSummary = async () => {
    const ipoLabel = combinePools.map(p => D.ipo(p.ipo)?.short || p.ipo).join(' + ');
    const lines = [
      `*Combined Settlement · ${ipoLabel}*`,
      `Pending total: ${f(combinedPending)} (${combinedPendingGroups.length} member${combinedPendingGroups.length === 1 ? '' : 's'})`,
      '',
      ...combinedPendingGroups.map(g => {
        const m = D.member(g.member);
        return `• ${m?.name || g.member}: ${f(g.pending)}${m?.upiId && g.pending > 0 ? ` (${m.upiId})` : ''}`;
      }),
    ].join('\n');
    try {
      await navigator.clipboard.writeText(lines);
      setCopiedCombinedWa(true);
      setTimeout(() => setCopiedCombinedWa(false), 1800);
    } catch (e) { window.prompt('Copy combined summary:', lines); }
  };

  const [combineMarking, setCombineMarking] = useState(null);   // memberId being marked, or 'all'
  const markMemberCombinedPaid = async (memberId) => {
    setCombineMarking(memberId); setPayErr('');
    try {
      const pending = combinedRows.filter(r => r.member === memberId && r.status === 'Pending');
      for (const r of pending) await D.mutations.markSettlementPaid(r.id);
      await settlePoolsIfComplete();
      setCombineTick(t => t + 1);
    } catch (e) { console.error(e); setPayErr(e.message || 'Could not mark this payment as paid.'); }
    setCombineMarking(null);
  };
  const markAllCombinedPaid = async () => {
    const pending = combinedRows.filter(r => r.status === 'Pending');
    if (!pending.length) return;
    setCombineMarking('all'); setPayErr('');
    try {
      for (const r of pending) await D.mutations.markSettlementPaid(r.id);
      await settlePoolsIfComplete();
      setCombineTick(t => t + 1);
    } catch (e) { console.error(e); setPayErr(e.message || 'Could not mark these payments as paid.'); }
    setCombineMarking(null);
  };

  const exportCombinedCSV = () => {
    const esc = v => `"${String(v).replace(/"/g,'""')}"`;
    const header = ['Member', 'IPO', 'Category', 'PANs', 'Amount', 'Status', 'Date'];
    const lines = combinedRows.map(r => {
      const m  = D.member(r.member);
      const ip = D.ipo(r.ipo);
      return [m?.name || r.member, ip?.short || r.ipo, r.category, r.pans, r.amount, r.status, r.date || ''].map(esc).join(',');
    });
    const csv = [header.map(esc).join(','), ...lines].join('\n');
    const a = document.createElement('a');
    a.href = 'data:text/csv;charset=utf-8,' + encodeURIComponent(csv);
    a.download = `settlements-combined-${window.localDateStr()}.csv`;
    a.click();
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 18 }}>

      {/* IPO switcher */}
      <div style={{ display: 'flex', gap: 8, overflowX: 'auto', paddingBottom: 2, alignItems: 'center' }}>
        {(poolsWithPending.length > 1 || activeTabPools.length > 1) && (
          <button onClick={() => setCombineMode(true)}
            style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '8px 14px', borderRadius: 'var(--r-md)', flexShrink: 0, border: '1px solid', borderColor: combineMode ? 'var(--brand)' : 'var(--border)', background: combineMode ? 'var(--brand-tint)' : 'var(--surface)', cursor: 'pointer' }}>
            <Icon name="ledger" size={16} color={combineMode ? 'var(--brand)' : 'var(--ink-3)'} />
            <span style={{ fontSize: 13, fontWeight: 700, color: combineMode ? 'var(--brand)' : 'var(--ink)' }}>
              Settle together ({poolsWithPending.length > 0 ? poolsWithPending.length : activeTabPools.length})
            </span>
          </button>
        )}
        {D.pools.length > 8 && (
          <JumpToIpo pools={D.pools} value={combineMode ? '' : selIpo} onChange={ipoId => {
            if (settledPools.some(p => p.ipo === ipoId)) setShowSettled(true);
            setCombineMode(false); setSelIpo(ipoId); setRows(D.settlements.filter(s => s.ipo === ipoId)); setTab('All');
          }} />
        )}
        {stripPools(visiblePools, combineMode ? null : selIpo).map(p => {
          const ip = D.ipo(p.ipo);
          const active = !combineMode && p.ipo === selIpo;
          return (
            <button key={p.ipo} onClick={() => { setCombineMode(false); setSelIpo(p.ipo); setRows(D.settlements.filter(s => s.ipo === p.ipo)); setTab('All'); }}
              style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '8px 14px', borderRadius: 'var(--r-md)', flexShrink: 0, border: '1px solid', borderColor: active ? 'var(--brand)' : 'var(--border)', background: active ? 'var(--brand-tint)' : 'var(--surface)', cursor: 'pointer', opacity: p.status === 'Settled' ? 0.72 : 1 }}>
              <IpoLogo ipo={ip} size={24} />
              <span style={{ fontSize: 13, fontWeight: 700, color: active ? 'var(--brand)' : 'var(--ink)' }}>{ip.short}</span>
              <Badge tone={p.status === 'Settled' ? 'profit' : 'warn'} style={{ fontSize: 10.5 }}>{p.status}</Badge>
            </button>
          );
        })}
        {settledPools.length > 0 && activeTabPools.length > 0 && (
          <Button variant="ghost" size="sm" style={{ flexShrink: 0 }}
            onClick={() => {
              const next = !showSettled;
              setShowSettled(next);
              if (!next && settledPools.some(p => p.ipo === selIpo)) {
                const a = activeTabPools[0]?.ipo;
                if (a) { setSelIpo(a); setRows(D.settlements.filter(s => s.ipo === a)); setTab('All'); }
              }
            }}>
            {effectiveShow ? 'Hide settled' : `Show settled (${settledPools.length})`}
          </Button>
        )}
      </div>

      {/* Payment failure. markSettlementPaid throws a specific reason (usually
          "check admin permissions") that previously reached only the console,
          leaving the row Pending with no explanation on screen. */}
      {payErr && (
        <div style={{ display: 'flex', alignItems: 'center', gap: 12, padding: '13px 20px', background: 'var(--loss-soft)', borderRadius: 'var(--r-lg)', border: '1px solid var(--loss)' }}>
          <Icon name="x" size={18} color="var(--loss)" />
          <div style={{ flex: 1, minWidth: 0, fontSize: 13, fontWeight: 700, color: 'var(--loss)' }}>{payErr}</div>
          <button onClick={() => setPayErr('')} style={{ border: 'none', background: 'none', color: 'var(--ink-3)', fontSize: 13, fontWeight: 700, cursor: 'pointer', flexShrink: 0 }}>Dismiss</button>
        </div>
      )}

      {/* ── Combined settlement across selected open pools ── */}
      {combineMode && (
        <>
          <Card pad={14}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap', marginBottom: 10 }}>
              <div style={{ fontSize: 13, fontWeight: 800 }}>Select IPOs to settle together ({combinePools.length} of {activeTabPools.length})</div>
              <div style={{ display: 'flex', gap: 8 }}>
                {poolsWithPending.length > 0 && (
                  <button type="button" onClick={() => setSelectedCombineIpos(poolsWithPending.map(p => p.ipo))}
                    style={{ border: 'none', background: 'none', color: 'var(--brand)', fontSize: 12, fontWeight: 700, cursor: 'pointer', padding: 0 }}>
                    Pending only ({poolsWithPending.length})
                  </button>
                )}
                <button type="button" onClick={() => setSelectedCombineIpos(activeTabPools.map(p => p.ipo))}
                  style={{ border: 'none', background: 'none', color: 'var(--ink-2)', fontSize: 12, fontWeight: 700, cursor: 'pointer', padding: 0 }}>
                  All active ({activeTabPools.length})
                </button>
              </div>
            </div>
            <div style={{ display: 'flex', gap: 7, flexWrap: 'wrap' }}>
              {activeTabPools.map(p => {
                const ip = D.ipo(p.ipo);
                const checked = combinePools.some(cp => cp.ipo === p.ipo);
                const pPend = D.settlements.filter(s => s.ipo === p.ipo && s.status === 'Pending').reduce((s, r) => s + r.amount, 0);
                return (
                  <button key={p.ipo} type="button" onClick={() => toggleCombineIpo(p.ipo)}
                    style={{
                      display: 'inline-flex', alignItems: 'center', gap: 6, padding: '6px 11px',
                      borderRadius: 999, border: '1px solid', cursor: 'pointer',
                      borderColor: checked ? 'var(--brand)' : 'var(--border)',
                      background: checked ? 'var(--brand-tint)' : 'var(--surface)',
                      color: checked ? 'var(--brand)' : 'var(--ink-2)',
                      fontSize: 12, fontWeight: 700,
                    }}>
                    <span>{checked ? '✓' : '+'} {ip?.short || p.ipo}</span>
                    {pPend !== 0 && <span className="num" style={{ fontSize: 11, opacity: 0.8 }}>{f(pPend, { compact: true })}</span>}
                  </button>
                );
              })}
            </div>
          </Card>

          <div className="kpi-grid" style={{ display: 'grid', gridTemplateColumns: 'repeat(3,1fr)', gap: 14 }}>
            <Card pad={18}>
              <div style={{ fontSize: 12.5, color: 'var(--ink-2)', fontWeight: 600, display: 'flex', alignItems: 'center', gap: 7 }}>
                <Icon name="wallet" size={15} color={combinedTotal >= 0 ? 'var(--profit)' : 'var(--loss)'} /> Total across {combinePools.length} pool{combinePools.length === 1 ? '' : 's'}
              </div>
              <div className="num" style={{ fontSize: 28, fontWeight: 800, color: combinedTotal >= 0 ? 'var(--profit)' : 'var(--loss)', margin: '8px 0 2px' }}>{f(combinedTotal)}</div>
              <div style={{ fontSize: 12, color: 'var(--ink-3)' }}>{combinedRows.length} settlement rows · {combinePools.map(p => D.ipo(p.ipo).short).join(' · ')}</div>
            </Card>
            <Card pad={18}>
              <div style={{ fontSize: 12.5, color: 'var(--ink-2)', fontWeight: 600, display: 'flex', alignItems: 'center', gap: 7 }}>
                <Icon name="clock" size={15} color="var(--warn)" /> Still to transfer
              </div>
              <div className="num" style={{ fontSize: 28, fontWeight: 800, color: 'var(--warn)', margin: '8px 0 2px' }}>{f(combinedPending)}</div>
              <div style={{ fontSize: 12, color: 'var(--ink-3)' }}>{combinedPendingGroups.length} member{combinedPendingGroups.length !== 1 ? 's' : ''} to pay</div>
            </Card>
            <Card pad={18}>
              <div style={{ fontSize: 12.5, color: 'var(--ink-2)', fontWeight: 600, display: 'flex', alignItems: 'center', gap: 7 }}>
                <Icon name="check" size={15} color="var(--brand)" /> Transferred
              </div>
              <div className="num" style={{ fontSize: 28, fontWeight: 800, margin: '8px 0 2px' }}>{f(combinedPaid)}</div>
              <Meter value={combinedRows.filter(r => r.status === 'Paid').length} max={combinedRows.length} color="var(--brand)" style={{ marginTop: 8 }} />
            </Card>
          </div>

          {combinedPendingGroups.length === 0 ? (
            <Card pad={28} style={{ textAlign: 'center', display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 10 }}>
              <Icon name="check" size={26} color="var(--profit)" />
              <div style={{ fontSize: 14.5, fontWeight: 800 }}>Nothing pending across {combinePools.length === 1 ? 'this pool' : `these ${combinePools.length} pools`}</div>
              <div style={{ fontSize: 13, color: 'var(--ink-3)' }}>Every member is already settled in each selected IPO.</div>
            </Card>
          ) : (
            <Card pad={0}>
              <div style={{ padding: '14px 18px', borderBottom: '1px solid var(--border)', display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
                <div>
                  <div style={{ fontSize: 14.5, fontWeight: 800 }}>Combined distribution ledger</div>
                  <div style={{ fontSize: 12, color: 'var(--ink-3)', marginTop: 2 }}>One pending total per member, summed across the selected IPOs</div>
                </div>
                <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
                  <input value={settleQuery} onChange={e => setSettleQuery(e.target.value)} placeholder="Search member…" aria-label="Search member"
                    style={{ width: 170, padding: '6px 10px', borderRadius: 'var(--r-sm)', border: '1px solid var(--border-strong)', background: 'var(--surface)', color: 'var(--ink)', fontSize: 12.5, outline: 'none' }} />
                  <Button variant="soft" size="sm" icon={copiedCombinedWa ? 'check' : 'copy'} onClick={copyCombinedSummary}>
                    {copiedCombinedWa ? 'Copied' : 'Copy summary'}
                  </Button>
                  <Button variant="primary" size="sm" icon="check" onClick={() => setConfirmBulk('combined')}
                    style={{ opacity: combineMarking ? .7 : 1, pointerEvents: combineMarking ? 'none' : 'auto' }}>
                    {combineMarking === 'all' ? 'Marking…' : `Mark all paid (${combinedPendingGroups.length})`}
                  </Button>
                  <Button variant="ghost" size="sm" icon="download" onClick={exportCombinedCSV}>Export</Button>
                </div>
              </div>
              <div style={{ overflowX: 'auto' }}>
                <table style={{ width: '100%', borderCollapse: 'collapse', minWidth: 560 }}>
                  <thead>
                    <tr style={{ fontSize: 11.5, color: 'var(--ink-3)', textTransform: 'uppercase', letterSpacing: '.04em' }}>
                      <th style={{ padding: '11px 18px', textAlign: 'left' }}>Member</th>
                      <th style={{ padding: '11px 18px', textAlign: 'left' }}>IPOs</th>
                      <th style={{ padding: '11px 18px', textAlign: 'right' }}>Amount</th>
                      <th style={{ padding: '11px 18px', textAlign: 'right' }}>Action</th>
                    </tr>
                  </thead>
                  <tbody>
                    {filteredCombinedGroups.map(g => {
                      const m = D.member(g.member);
                      if (!m) return null;
                      const ipoCount = Object.keys(g.ipoAmounts).length;
                      return (
                        <tr key={g.member} style={{ borderTop: '1px solid var(--border)' }}>
                          <td style={{ padding: '12px 18px' }}>
                            <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                              <Avatar name={m.name} hue={m.avatarHue} size={32} />
                              <div>
                                <div style={{ fontSize: 13.5, fontWeight: 700 }}>{m.name}</div>
                                <div style={{ fontSize: 11.5, color: 'var(--ink-3)' }}>{m.email}</div>
                              </div>
                            </div>
                          </td>
                          <td style={{ padding: '12px 18px' }}>
                            <div style={{ fontSize: 12.5, color: 'var(--ink-2)', fontWeight: 600 }}>{ipoCount} IPO{ipoCount === 1 ? '' : 's'}</div>
                            {(() => {
                              const ipoEntries = Object.entries(g.ipoAmounts);
                              const ipoHints = {};
                              let totalBacked = 0, totalBackedFunded = 0;
                              let totalShared = 0, totalSharedFunded = 0;
                              const backedNamesSet = new Set();
                              const sharedNamesSet = new Set();
                              ipoEntries.forEach(([ipoId]) => {
                                const fh = fundingHintFor(ipoId, g.member);
                                if (!fh) return;
                                ipoHints[ipoId] = fh;
                                totalBacked += fh.backedTotal;
                                totalBackedFunded += fh.backedFunded;
                                totalShared += fh.sharedTotal;
                                totalSharedFunded += fh.sharedFunded;
                                fh.backedNames.forEach(n => backedNamesSet.add(n));
                                fh.sharedNames.forEach(n => sharedNamesSet.add(n));
                              });
                              const backedNames = Array.from(backedNamesSet);
                              const sharedNames = Array.from(sharedNamesSet);
                              return (
                                <>
                                  <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginTop: 4 }}>
                                    {ipoEntries.map(([ipoId, amt]) => {
                                      const fh = ipoHints[ipoId];
                                      return (
                                        <button key={ipoId} type="button"
                                          onClick={() => setInspectMember({ ipoId, memberId: g.member, category: null, ledgerAmount: amt })}
                                          title="View individual PANs & funding breakdown"
                                          style={{ border: '1px solid var(--border)', borderRadius: 999, background: 'var(--surface-2)', padding: '2px 8px', fontSize: 11, fontWeight: 600, color: 'var(--ink-2)', cursor: 'pointer', display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                                          <span>{D.ipo(ipoId)?.short}</span>
                                          <span className="num" style={{ fontWeight: 700 }}>{f(amt, { compact: true })}</span>
                                          {fh && fh.hasFunding && <span style={{ color: 'var(--brand)', fontWeight: 700 }}>· funded</span>}
                                          <span>›</span>
                                        </button>
                                      );
                                    })}
                                  </div>
                                  {(backedNames.length > 0 || sharedNames.length > 0) && (
                                    <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginTop: 5, alignItems: 'center' }}>
                                      {backedNames.length > 0 && (
                                        <Badge tone="brand" icon="groups" style={{ fontSize: 10 }}>
                                          {fmtBackedLabel(backedNames, totalBackedFunded, totalBacked)}
                                        </Badge>
                                      )}
                                      {sharedNames.length > 0 && (
                                        <Badge tone="neutral" icon="groups" style={{ fontSize: 10 }}>
                                          {fmtSharedLabel(sharedNames, totalSharedFunded, totalShared)}
                                        </Badge>
                                      )}
                                    </div>
                                  )}
                                </>
                              );
                            })()}
                          </td>
                          <td className="num" style={{ padding: '12px 18px', textAlign: 'right', fontWeight: 800, color: g.pending < 0 ? 'var(--loss)' : 'var(--ink)' }}>{f(g.pending)}</td>
                          <td style={{ padding: '12px 18px', textAlign: 'right' }}>
                            <div style={{ display: 'flex', flexDirection: 'column', gap: 8, alignItems: 'flex-end' }}>
                              {g.pending > 0 && <UpiPay receiver={m} amount={g.pending} note={`IPO settlement · ${ipoCount} pools`} />}
                              <button
                                onClick={() => markMemberCombinedPaid(g.member)}
                                disabled={!!combineMarking}
                                style={{ border: '1px solid var(--profit)', borderRadius: 'var(--r-sm)', padding: '5px 12px', background: 'var(--profit-soft)', color: 'var(--profit)', fontWeight: 700, fontSize: 12.5, cursor: 'pointer', opacity: combineMarking ? .6 : 1 }}>
                                {combineMarking === g.member ? '…' : (g.pending < 0 ? '✓ Mark settled' : '✓ Mark paid')}
                              </button>
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                    {filteredCombinedGroups.length === 0 && (
                      <tr><td colSpan={4} style={{ padding: '24px 18px', textAlign: 'center', color: 'var(--ink-3)', fontSize: 13 }}>No members match “{settleQuery}”.</td></tr>
                    )}
                  </tbody>
                </table>
              </div>
            </Card>
          )}

          {/* Combined minimal transfer plan: net positions summed across every
              open pool, then minimized once -- not the per-IPO plan run N
              times, which can leave the same two people paying each other in
              one IPO and getting paid back in another. */}
          <TransferPlanCard D={D} f={f} transferPlan={combinedTransferPlan} netPositions={combinedNetPositions}
            ipoName={`Combined (${combinePools.map(p => D.ipo(p.ipo).short).join(' + ')})`} fileSlug="combined"
            title="Minimal transfer plan" subtitle={`Fewest transfers to settle all balances across ${combinePools.length} selected pool${combinePools.length === 1 ? '' : 's'}`}
            naiveCount={combinedRows.filter(r => r.amount !== 0).length}
            footnote="Net = allotted gain − STCG − charges − pool share, combined across the selected IPOs (each using its own finalized rates). Positive = owes others; negative = owed by others." />
        </>
      )}

      {/* Stale-ledger warning. Deliberately does NOT rewrite the amounts: some
          of these rows may already have been paid, so correcting them silently
          would be worse than saying so and letting the admin re-finalize. */}
      {!combineMode && ledgerStale && (
        <div style={{ display: 'flex', alignItems: 'center', gap: 12, padding: '13px 20px', background: 'var(--loss-soft)', borderRadius: 'var(--r-lg)', border: '1px solid var(--loss)' }}>
          <Icon name="refresh" size={18} color="var(--loss)" />
          <div style={{ flex: 1, minWidth: 0 }}>
            <div style={{ fontSize: 13.5, fontWeight: 800, color: 'var(--loss)' }}>This ledger is out of date</div>
            <div style={{ fontSize: 12, color: 'var(--ink-3)' }}>
              Allotments for this IPO changed after payouts were finalized, so the amounts below no longer match the profit pool. Re-finalize on the Profit Pool screen to bring them back in step.
            </div>
          </div>
          <Button variant="ghost" size="sm" style={{ flexShrink: 0 }} onClick={() => navigate('pooling', { id: selIpo })}>Profit Pool</Button>
        </div>
      )}

      {!combineMode && (
      <>
      {combo && (
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, padding: '11px 16px', background: 'var(--brand-tint)', borderRadius: 'var(--r-md)', border: '1px solid var(--brand)', flexWrap: 'wrap' }}>
          <div style={{ fontSize: 12.5, color: 'var(--ink-2)', lineHeight: 1.5 }}>
            <strong style={{ color: 'var(--brand)' }}>Linked combo pool{combo.name ? ` · ${combo.name}` : ''}:</strong>{' '}
            The Minimal Transfer Plan below balances payouts across <strong>{comboPeers.map(x => x.short).join(' + ')}</strong> so winners settle all linked applicants together.
          </div>
          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
            {comboPeers.filter(x => x.id !== selIpo && D.pools.some(p => p.ipo === x.id)).map(x => (
              <Button key={x.id} variant="ghost" size="sm" onClick={() => setSelIpo(x.id)}>Open {x.short} ›</Button>
            ))}
          </div>
        </div>
      )}
      {/* Settled completion banner */}
      {isSettled && rows.length > 0 && (
        <div style={{ display: 'flex', alignItems: 'center', gap: 12, padding: '13px 20px', background: 'var(--profit-soft)', borderRadius: 'var(--r-lg)', border: '1px solid var(--profit)' }}>
          <Icon name="check" size={18} color="var(--profit)" />
          <div style={{ flex: 1, minWidth: 0 }}>
            <div style={{ fontSize: 13.5, fontWeight: 800, color: 'var(--profit)' }}>All payouts settled{lastPaidDate ? ` · ${lastPaidDate}` : ''}</div>
            <div style={{ fontSize: 12, color: 'var(--ink-3)' }}>Every transfer for this IPO has been marked paid. The ledger is now read-only.</div>
          </div>
        </div>
      )}

      {/* Your retained share */}
      {myShare > 0 && (
        <div style={{ display: 'flex', alignItems: 'center', gap: 14, padding: '14px 20px', background: 'var(--brand-tint)', borderRadius: 'var(--r-lg)', border: '1.5px solid var(--brand)' }}>
          <Avatar name={me.name} hue={me.avatarHue} size={44} you />
          <div style={{ flex: 1 }}>
            <div style={{ fontSize: 13, fontWeight: 700 }}>Your retained share</div>
            <div style={{ fontSize: 12, color: 'var(--ink-3)' }}>
              {Object.keys(myCatAmounts).map(cat => {
                const r = myCatAmounts[cat];
                return `${cat}: ${r.pans} PAN${r.pans > 1 ? 's' : ''} · ${f(r.amount)}`;
              }).join(' · ')}
              {bonusRate > 0 && <span style={{ color: 'var(--warn)', fontWeight: 700 }}> · includes your allotted-PAN bonus</span>} — already in your account
            </div>
          </div>
          <div className="num" style={{ fontSize: 28, fontWeight: 800, color: 'var(--brand)' }}>{f(myShare)}</div>
        </div>
      )}

      {/* KPI cards — only once payouts exist; before that they'd read ₹0 / 0
          while the estimated transfer plan below shows real amounts. */}
      {rows.length > 0 && <div className="kpi-grid" style={{ display: 'grid', gridTemplateColumns: 'repeat(3,1fr)', gap: 14 }}>
        <Card pad={18}>
          {(() => {
            const totalAmount = rows.reduce((s, r) => s + r.amount, 0);
            const tone = totalAmount >= 0 ? 'var(--profit)' : 'var(--loss)';
            return (
              <>
                <div style={{ fontSize: 12.5, color: 'var(--ink-2)', fontWeight: 600, display: 'flex', alignItems: 'center', gap: 7 }}>
                  <Icon name="wallet" size={15} color={tone} /> {totalAmount >= 0 ? 'Total payout to group' : 'Total owed back to pool'}
                </div>
                <div className="num" style={{ fontSize: 28, fontWeight: 800, color: tone, margin: '8px 0 2px' }}>{f(totalAmount)}</div>
              </>
            );
          })()}
          <div style={{ fontSize: 12, color: 'var(--ink-3)' }}>{rows.length} recipient{rows.length !== 1 ? 's' : ''} · {catSummaries.map(d => isSME ? `${d.cat} ${f(d.net, { compact: true })}` : `${d.cat} ₹${d.perPan.toLocaleString('en-IN')}/PAN`).join(' · ')}</div>
        </Card>
        <Card pad={18}>
          <div style={{ fontSize: 12.5, color: 'var(--ink-2)', fontWeight: 600, display: 'flex', alignItems: 'center', gap: 7 }}>
            <Icon name="clock" size={15} color="var(--warn)" /> Still to transfer
          </div>
          <div className="num" style={{ fontSize: 28, fontWeight: 800, color: 'var(--warn)', margin: '8px 0 2px' }}>{f(pendingPayout)}</div>
          <div style={{ fontSize: 12, color: 'var(--ink-3)' }}>{rows.filter(r => r.status === 'Pending').length} pending transfers</div>
        </Card>
        <Card pad={18}>
          <div style={{ fontSize: 12.5, color: 'var(--ink-2)', fontWeight: 600, display: 'flex', alignItems: 'center', gap: 7 }}>
            <Icon name="check" size={15} color="var(--brand)" /> Transferred
          </div>
          <div className="num" style={{ fontSize: 28, fontWeight: 800, margin: '8px 0 2px' }}>{f(paidPayout)}</div>
          <Meter value={settledCount} max={rows.length} color="var(--brand)" style={{ marginTop: 8 }} />
        </Card>
      </div>}

      {/* Empty state — no settlements generated yet */}
      {rows.length === 0 && (
        <Card pad={28} style={{ textAlign: 'center', display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 12 }}>
          <div style={{ width: 48, height: 48, borderRadius: 14, background: 'var(--surface-2)', display: 'grid', placeItems: 'center', color: 'var(--ink-3)' }}>
            <Icon name="ledger" size={24} />
          </div>
          <div style={{ fontSize: 14.5, fontWeight: 800 }}>No payouts generated yet</div>
          <div style={{ fontSize: 13, color: 'var(--ink-3)', maxWidth: 340 }}>
            Go to the Profit Pool screen, review the calculated splits, then click <strong>Finalize payouts</strong> to generate the settlement ledger.
          </div>
          <Button variant="primary" icon="pool" onClick={() => window.__navigate && window.__navigate('pooling', { id: selIpo })}>Go to Profit Pool</Button>
        </Card>
      )}

      {/* Ledger table */}
      {rows.length > 0 && <Card pad={0}>
        <div style={{ padding: '14px 18px', borderBottom: '1px solid var(--border)', display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
          <div>
            <div style={{ fontSize: 14.5, fontWeight: 800, display: 'flex', alignItems: 'center', gap: 8 }}>
              Distribution ledger
              {isSettled && <Badge tone="profit">🔒 Settled · read-only</Badge>}
            </div>
            <div style={{ fontSize: 12, color: 'var(--ink-3)', marginTop: 2 }}>{ipo.name} · {catSummaries.map(d => `${d.cat}: ${f(d.net, {compact:true})} net`).join(' · ')}</div>
          </div>
          <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
            <input value={settleQuery} onChange={e => setSettleQuery(e.target.value)} placeholder="Search member…" aria-label="Search member"
              style={{ width: 165, padding: '6px 10px', borderRadius: 'var(--r-sm)', border: '1px solid var(--border-strong)', background: 'var(--surface)', color: 'var(--ink)', fontSize: 12.5, outline: 'none' }} />
            <Segmented
              options={[`All (${rows.length})`, `Pending (${pendingRows.length})`, `Paid (${paidRows.length})`]}
              value={tab === 'All' ? `All (${rows.length})` : tab === 'Pending' ? `Pending (${pendingRows.length})` : `Paid (${paidRows.length})`}
              onChange={v => setTab(v.split(' ')[0])}
              size="sm" />
            {pendingRows.length > 0 && !isSettled && (
              <Button variant="primary" size="sm" icon="check"
                onClick={() => setConfirmBulk('single')}
                style={{ opacity: markingAll ? .7 : 1, pointerEvents: markingAll ? 'none' : 'auto' }}>
                {markingAll ? 'Marking…' : `Mark all paid (${pendingRows.length})`}
              </Button>
            )}
            <Button variant="ghost" size="sm" icon="download" onClick={exportCSV}>Export</Button>
          </div>
        </div>
        <div className="table-desktop" style={{ overflowX: 'auto' }}>
          <table style={{ width: '100%', borderCollapse: 'collapse', minWidth: 560 }}>
            <thead>
              <tr style={{ fontSize: 11.5, color: 'var(--ink-3)', textTransform: 'uppercase', letterSpacing: '.04em' }}>
                {ledgerCols.map(c => <SortTh key={c.key} col={c} sort={ledgerSort} onSort={onLedgerSort} style={{ padding: '11px 18px' }} />)}
              </tr>
            </thead>
            <tbody>
              {filtered.map(r => {
                const m    = D.member(r.member);
                if (!m) return null;
                const isPaid = r.status === 'Paid';
                const catMeta = (window.CAT_META || {})[r.category] || { label: r.category || '—', tone: 'neutral' };
                const catPerPan = catSummaries.find(d => d.cat === r.category)?.perPan || 0;
                // Prefer the amount actually persisted at finalize time (frozen,
                // like r.amount itself -- immune to allotments edited afterward,
                // which the ledgerStale banner already flags separately). Only
                // fall back to a live PoolMath recompute for a legacy row from
                // before migration 011 added bonus_amount, where it's always 0.
                const bonus = r.bonusAmount || (catBonusByMember[r.category] || {})[r.member] || 0;
                // Prefer the live PAN-count (counts funding PANs too); fall back
                // to the frozen value for a row the live payload no longer emits.
                const panCount = livePansByRow[r.member + '|' + r.category] ?? r.pans;
                const fh = fundingHintFor(selIpo, r.member, isSME ? null : r.category);
                return (
                  <tr key={r.id} style={{ borderTop: '1px solid var(--border)' }}>
                    <td style={{ padding: '12px 18px' }}>
                      <button type="button"
                        onClick={() => setInspectMember({ ipoId: selIpo, memberId: r.member, category: isSME ? null : r.category, ledgerAmount: r.amount, ledgerStatus: r.status })}
                        title="View individual PANs & funding breakdown"
                        style={{ display: 'flex', alignItems: 'center', gap: 10, border: 'none', background: 'none', padding: 0, cursor: 'pointer', textAlign: 'left' }}>
                        <Avatar name={m.name} hue={m.avatarHue} size={32} />
                        <div>
                          <div style={{ fontSize: 13.5, fontWeight: 700, color: 'var(--ink)', display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                            <span style={{ textDecoration: 'underline', textDecorationColor: 'var(--border-strong)', textUnderlineOffset: 3 }}>{m.name}</span>
                            <span style={{ color: 'var(--ink-3)', fontSize: 11 }}>›</span>
                          </div>
                          <div style={{ fontSize: 11.5, color: 'var(--ink-3)' }}>{m.email}</div>
                          {fh && (fh.backedNames.length > 0 || fh.sharedNames.length > 0) && (
                            <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap', marginTop: 4 }}>
                              {fh.backedNames.length > 0 && (
                                <Badge tone="brand" icon="groups" style={{ fontSize: 10 }}>
                                  {fmtBackedLabel(fh.backedNames, fh.backedFunded, fh.backedTotal)}
                                </Badge>
                              )}
                              {fh.sharedNames.length > 0 && (
                                <Badge tone="neutral" icon="groups" style={{ fontSize: 10 }}>
                                  {fmtSharedLabel(fh.sharedNames, fh.sharedFunded, fh.sharedTotal)}
                                </Badge>
                              )}
                            </div>
                          )}
                        </div>
                      </button>
                    </td>
                    <td style={{ padding: '12px 18px' }}>
                      <Badge tone={catMeta.tone}>{catMeta.label}</Badge>
                    </td>
                    <td style={{ padding: '12px 18px', textAlign: 'right' }}>
                      <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 3 }}>
                        {Array.from({ length: panCount }).map((_, i) => (
                          <div key={i} style={{ width: 9, height: 9, borderRadius: '50%', background: `hsl(${m.avatarHue} 55% 52%)` }} />
                        ))}
                      </div>
                      {bonus !== 0 ? (
                        // Pool share here is r.amount minus this member's own bonus
                        // -- exact, not r.pans × the category's AVERAGE perPan,
                        // which can be a rupee off whenever this member happened
                        // to land on the remainder split. This way the two lines
                        // always sum to the Amount column exactly.
                        <>
                          <div style={{ fontSize: 11, color: 'var(--ink-3)', marginTop: 2, textAlign: 'right' }}>{f(r.amount - bonus)} pool share</div>
                          <div style={{ fontSize: 11, color: 'var(--warn)', marginTop: 1, textAlign: 'right', fontWeight: 700 }}>+{f(bonus)} bonus</div>
                        </>
                      ) : (
                        <div style={{ fontSize: 11, color: 'var(--ink-3)', marginTop: 2, textAlign: 'right' }}>{
                          // "N × perPan" only when it reconciles with the amount (a
                          // straight holder row). Integer remainder splits can drift
                          // by up to a rupee per PAN, so allow that tolerance; a
                          // backer paid through a funding split is off by far more and
                          // falls back to a plain PAN count.
                          (!isSME && catPerPan > 0 && Math.abs(panCount * catPerPan - r.amount) <= panCount)
                            ? `${panCount} × ${f(catPerPan)}`
                            : `${panCount} PAN${panCount !== 1 ? 's' : ''}`
                        }</div>
                      )}
                    </td>
                    <td className="num" style={{ padding: '12px 18px', textAlign: 'right', fontWeight: 800, color: r.amount < 0 ? 'var(--loss)' : 'var(--ink)' }}>{f(r.amount)}</td>
                    <td style={{ padding: '12px 18px', textAlign: 'right' }}>
                      {isPaid ? (
                        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontWeight: 700, fontSize: 13, color: 'var(--profit)' }}>
                          <StatusDot tone="profit" /> Paid
                        </span>
                      ) : isSettled ? (
                        <span style={{ fontSize: 13, color: 'var(--ink-3)', fontWeight: 600 }}>Pending</span>
                      ) : (
                        <div style={{ display: 'flex', flexDirection: 'column', gap: 8, alignItems: 'flex-end' }}>
                          {/* A negative amount is money the MEMBER owes the pool (a
                              pooled loss), not a payout -- UPI-pay only supports
                              admin→member, so it's skipped here and collected
                              outside the app. "Mark paid" doubles as "mark
                              settled" for that direction. */}
                          {r.amount > 0 && <UpiPay receiver={m} amount={r.amount} />}
                          <button
                            onClick={() => markPaid(r.id)}
                            disabled={marking === r.id}
                            style={{ border: '1px solid var(--profit)', borderRadius: 'var(--r-sm)', padding: '5px 12px', background: 'var(--profit-soft)', color: 'var(--profit)', fontWeight: 700, fontSize: 12.5, cursor: 'pointer', opacity: marking === r.id ? .6 : 1 }}>
                            {marking === r.id ? '…' : (r.amount < 0 ? '✓ Mark settled' : '✓ Mark paid')}
                          </button>
                        </div>
                      )}
                    </td>
                    <td className="num" style={{ padding: '12px 18px', textAlign: 'right', color: 'var(--ink-3)', fontSize: 13 }}>{r.date || '—'}</td>
                  </tr>
                );
              })}
              {filtered.length === 0 && (
                <tr><td colSpan={6} style={{ padding: '28px 18px', textAlign: 'center', color: 'var(--ink-3)', fontSize: 13 }}>No entries for this filter.</td></tr>
              )}
            </tbody>
          </table>
        </div>
        {/* Phones: one card per payout — the ledger table is too wide to read on
            a narrow screen, and Pay / Mark paid need comfortable tap targets. */}
        <div className="cards-mobile">
          {filtered.length === 0 && (
            <div style={{ padding: '28px 18px', textAlign: 'center', color: 'var(--ink-3)', fontSize: 13 }}>No entries for this filter.</div>
          )}
          {filtered.map(r => {
            const m = D.member(r.member);
            if (!m) return null;
            const isPaid = r.status === 'Paid';
            const catMeta = (window.CAT_META || {})[r.category] || { label: r.category || '—', tone: 'neutral' };
            const catPerPan = catSummaries.find(d => d.cat === r.category)?.perPan || 0;
            const bonus = r.bonusAmount || (catBonusByMember[r.category] || {})[r.member] || 0;
            const panCount = livePansByRow[r.member + '|' + r.category] ?? r.pans;
            const fh = fundingHintFor(selIpo, r.member, isSME ? null : r.category);
            return (
              <div key={r.id} style={{ borderTop: '1px solid var(--border)', padding: '14px 16px' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 10 }}>
                  <button type="button"
                    onClick={() => setInspectMember({ ipoId: selIpo, memberId: r.member, category: isSME ? null : r.category, ledgerAmount: r.amount, ledgerStatus: r.status })}
                    title="View individual PANs & funding breakdown"
                    style={{ display: 'flex', gap: 10, alignItems: 'center', minWidth: 0, border: 'none', background: 'none', padding: 0, cursor: 'pointer', textAlign: 'left' }}>
                    <Avatar name={m.name} hue={m.avatarHue} size={34} />
                    <div style={{ minWidth: 0 }}>
                      <div style={{ fontSize: 14, fontWeight: 700, color: 'var(--ink)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                        <span style={{ textDecoration: 'underline', textDecorationColor: 'var(--border-strong)', textUnderlineOffset: 3 }}>{m.name}</span>
                        <span style={{ color: 'var(--ink-3)', fontSize: 11, marginLeft: 4 }}>›</span>
                      </div>
                      <div style={{ marginTop: 3, display: 'flex', gap: 4, flexWrap: 'wrap', alignItems: 'center' }}>
                        <Badge tone={catMeta.tone}>{catMeta.label}</Badge>
                        {fh && fh.backedNames.length > 0 && (
                          <Badge tone="brand" icon="groups" style={{ fontSize: 10 }}>
                            {fmtBackedLabel(fh.backedNames, fh.backedFunded, fh.backedTotal)}
                          </Badge>
                        )}
                      </div>
                    </div>
                  </button>
                  <div style={{ textAlign: 'right', flexShrink: 0 }}>
                    <div className="num" style={{ fontSize: 17, fontWeight: 800, color: r.amount < 0 ? 'var(--loss)' : 'var(--ink)' }}>{f(r.amount)}</div>
                    {bonus !== 0 ? (
                      <>
                        <div style={{ fontSize: 11, color: 'var(--ink-3)' }}>{f(r.amount - bonus)} pool</div>
                        <div style={{ fontSize: 11, color: 'var(--warn)', fontWeight: 700 }}>+{f(bonus)} bonus</div>
                      </>
                    ) : (
                      <div style={{ fontSize: 11, color: 'var(--ink-3)' }}>{
                        (!isSME && catPerPan > 0 && Math.abs(panCount * catPerPan - r.amount) <= panCount)
                          ? `${panCount} × ${f(catPerPan)}`
                          : `${panCount} PAN${panCount !== 1 ? 's' : ''}`
                      }</div>
                    )}
                  </div>
                </div>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, marginTop: 12, flexWrap: 'wrap' }}>
                  <span style={{ fontSize: 12, color: 'var(--ink-3)' }}>{r.date || (isPaid ? '' : 'Not paid yet')}</span>
                  <div>
                    {isPaid ? (
                      <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontWeight: 700, fontSize: 13, color: 'var(--profit)' }}>
                        <StatusDot tone="profit" /> Paid
                      </span>
                    ) : isSettled ? (
                      <span style={{ fontSize: 13, color: 'var(--ink-3)', fontWeight: 600 }}>Pending</span>
                    ) : (
                      <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap', justifyContent: 'flex-end' }}>
                        {r.amount > 0 && <UpiPay receiver={m} amount={r.amount} />}
                        <button onClick={() => markPaid(r.id)} disabled={marking === r.id}
                          style={{ border: '1px solid var(--profit)', borderRadius: 'var(--r-sm)', padding: '7px 14px', background: 'var(--profit-soft)', color: 'var(--profit)', fontWeight: 700, fontSize: 13, cursor: 'pointer', opacity: marking === r.id ? .6 : 1 }}>
                          {marking === r.id ? '…' : (r.amount < 0 ? '✓ Mark settled' : '✓ Mark paid')}
                        </button>
                      </div>
                    )}
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      </Card>}

      {/* ── Minimal Transfer Plan ── */}
      <TransferPlanCard D={D} f={f} transferPlan={transferPlan} netPositions={netPositions}
        ipoName={combo ? `${comboPeers.map(x => x.short).join(' + ')} (Combo)` : ipo?.name}
        fileSlug={combo ? comboPeers.map(x => x.short).join('-').toLowerCase() : (ipo?.short || selIpo)}
        title={rows.length === 0 ? 'Estimated transfer plan' : 'Minimal transfer plan'}
        subtitle={combo ? `Fewest transfers across ${comboPeers.map(x => x.short).join(' + ')}` : 'Fewest transfers to settle all balances'}
        estimate={rows.length === 0}
        naiveCount={rows.length > 0
          ? rows.filter(r => r.amount !== 0).length
          : (finalizePayload.rows || []).filter(r => r.amount !== 0).length}
        footnote={`Net = allotted gain − ${stcgRate}% STCG − charges − pool share. Positive = owes others; negative = owed by others.`} />
      </>
      )}

      {confirmBulk && (
        <div className="modal-overlay" onClick={e => { if (e.target === e.currentTarget) setConfirmBulk(null); }}
          style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,.45)', zIndex: 70, display: 'grid', placeItems: 'center', padding: 16 }}>
          <div className="modal-card" style={{ background: 'var(--surface)', borderRadius: 'var(--r-lg)', width: '100%', maxWidth: 410, padding: 24, boxShadow: 'var(--sh-pop)', display: 'flex', flexDirection: 'column', gap: 14, animation: 'popIn .22s cubic-bezier(.2,.7,.3,1)' }}>
            <div style={{ fontSize: 16, fontWeight: 800 }}>
              {confirmBulk === 'combined' ? 'Mark all combined payouts paid?' : 'Mark all pending payouts paid?'}
            </div>
            <div style={{ fontSize: 13.5, color: 'var(--ink-2)', lineHeight: 1.6 }}>
              {confirmBulk === 'combined'
                ? <>This marks <strong>{combinedRows.filter(r => r.status === 'Pending').length} pending entries</strong> across <strong>{combinedPendingGroups.length} member{combinedPendingGroups.length !== 1 ? 's' : ''}</strong> totalling <strong>{f(combinedPending)}</strong> as paid and settles completed pools.</>
                : <>This marks <strong>{pendingRows.length} pending settlement{pendingRows.length !== 1 ? 's' : ''}</strong> for <strong>{ipo?.short || 'this IPO'}</strong> totalling <strong>{f(pendingPayout)}</strong> as paid and marks the pool settled.</>}
            </div>
            <div style={{ display: 'flex', gap: 10, justifyContent: 'flex-end' }}>
              <button type="button" onClick={() => setConfirmBulk(null)}
                style={{ border: '1px solid var(--border)', borderRadius: 'var(--r-md)', padding: '9px 16px', background: 'var(--surface)', color: 'var(--ink)', fontWeight: 700, fontSize: 13.5, cursor: 'pointer' }}>
                Cancel
              </button>
              <button type="button" onClick={async () => {
                const mode = confirmBulk;
                setConfirmBulk(null);
                if (mode === 'combined') await markAllCombinedPaid();
                else await markAllPaid();
              }}
                style={{ border: 'none', borderRadius: 'var(--r-md)', padding: '9px 18px', background: 'var(--brand)', color: '#fff', fontWeight: 700, fontSize: 13.5, cursor: 'pointer' }}>
                Yes, mark all paid
              </button>
            </div>
          </div>
        </div>
      )}

      {inspectMember && window.MemberIpoModal && (
        <window.MemberIpoModal
          ipoId={inspectMember.ipoId || selIpo}
          memberId={inspectMember.memberId}
          category={inspectMember.category}
          ledgerAmount={inspectMember.ledgerAmount}
          ledgerStatus={inspectMember.ledgerStatus}
          onClose={() => setInspectMember(null)} />
      )}
    </div>
  );
}

Object.assign(window, { SettlementLedger });
