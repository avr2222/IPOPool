// Money invariants for src/db.js. Run with:  node test/poolmath.test.js
//
// The app has no build step and no test runner, so this is deliberately plain
// Node with zero dependencies: it evaluates db.js in a VM context with a stub
// `window` (nothing hits the network at load time -- loadDB is only called
// explicitly, against a stubbed Supabase client) and asserts the properties
// that, when they broke, silently paid members the wrong amount.
//
// Exits non-zero on any failure.
const fs = require('fs');
const vm = require('vm');
const path = require('path');

const win = { localStorage: { getItem: () => null, setItem: () => {} } };
const sandbox = { window: win, localStorage: win.localStorage, console, document: { addEventListener(){} } };
sandbox.globalThis = sandbox;
vm.createContext(sandbox);
vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'src', 'db.js'), 'utf8'), sandbox, { filename: 'db.js' });

const { PoolMath, rowGain } = win;

let failures = 0;
function check(name, cond, detail) {
  if (cond) { console.log('  PASS  ' + name); }
  else { failures++; console.log('  FAIL  ' + name + (detail ? '\n        ' + detail : '')); }
}
function section(s) { console.log('\n' + s); }

const row = (id, status, gain) => ({ id, status, gain, category: 'Retail', ipo: 'i1', pan: 'p' + id });

// ── 1.1  not_allotted rows must not contribute profit ────────────────────────
section('1.1  phantom profit from not_allotted rows');
{
  // The exact reported flow: "All got" filled a sell price on 4 rows, then the
  // admin corrected one PAN to not_allotted but its gain survived in the data.
  const cats = [row(1,'allotted',10000), row(2,'allotted',10000),
                row(3,'allotted',10000), row(4,'not_allotted',10000)];
  const m = PoolMath.category(cats, 0, 0);
  check('gross counts only allotted rows', m.gross === 30000, 'gross=' + m.gross + ' expected 30000');
  check('divisor still counts every applicant', m.total === 4, 'total=' + m.total);
  check('perPan splits winners across all applicants', m.perPan === 7500, 'perPan=' + m.perPan);

  const allNone = [row(1,'not_allotted',10000), row(2,'not_allotted',5000)];
  check('nobody allotted => zero pool', PoolMath.category(allNone, 15, 0).net === 0);
}

// ── remainder invariant (pre-existing guarantee — must not regress) ──────────
section('remainder distribution (must not regress)');
{
  for (const [n, gross] of [[3, 10000], [7, 12345], [18, 99999], [11, 1]]) {
    const rows = Array.from({ length: n }, (_, i) => row(i + 1, 'allotted', i === 0 ? gross : 0));
    const m = PoolMath.category(rows, 15, 0);
    const amounts = PoolMath.panAmounts(rows, 15, 0);
    const sum = Object.values(amounts).reduce((a, b) => a + b, 0);
    check(`n=${n} gross=${gross}: per-PAN amounts sum exactly to net (${m.net})`, sum === m.net,
      'sum=' + sum + ' net=' + m.net);
    const spread = Math.max(...Object.values(amounts)) - Math.min(...Object.values(amounts));
    check(`n=${n}: no PAN differs by more than 1 rupee`, spread <= 1, 'spread=' + spread);
  }
}

// ── IPO dates from the close date (SEBI T+3, NSE holidays) ──────────────────
section('IPO timeline from close date');
{
  const t = (c) => win.ipoTimeline(c);
  const a = t('2026-10-01');   // Thu; Fri 2 Oct is Gandhi Jayanti
  check('close Thu 1 Oct 2026 -> open Tue 29 Sep', a.open === '2026-09-29', JSON.stringify(a));
  check('allotment skips Gandhi Jayanti + weekend -> Mon 5 Oct', a.allot === '2026-10-05', JSON.stringify(a));
  check('listing is T+3 -> Wed 7 Oct', a.list === '2026-10-07', JSON.stringify(a));
  const b = t('2026-08-13');   // Thu; Sat 15 Aug Independence Day is a weekend anyway
  check('weekend-only gap -> allot Fri 14 Aug, list Tue 18 Aug', b.allot === '2026-08-14' && b.list === '2026-08-18', JSON.stringify(b));
  const c = t('2027-01-27');   // Wed; Tue 26 Jan 2027 Republic Day inside the window
  check('fixed-date holiday any year: open skips 26 Jan 2027 -> Fri 22 Jan', c.open === '2027-01-22', JSON.stringify(c));
  const d = t('2026-10-16');   // Fri; Dussehra Tue 20 Oct 2026 is in the published list
  check('published festival holiday is skipped -> list Thu 22 Oct', d.allot === '2026-10-19' && d.list === '2026-10-22', JSON.stringify(d));
  check('a festival close date is flagged', /Dussehra/.test(t('2026-10-20').closeWarning || ''));
  const e0 = t('2027-10-28');  // Thu; nothing known for 2027 beyond fixed dates
  check('unknown year: festivals not assumed', e0.allot === '2027-10-29' && e0.list === '2027-11-02', JSON.stringify(e0));
  win.setExtraHolidays('2027-10-29 Diwali\nnot a date\n2027-02-30\n2027-10-29');
  const e1 = t('2027-10-28');
  check('admin-added holiday is skipped', e1.allot === '2027-11-01' && e1.list === '2027-11-03', JSON.stringify(e1));
  check('holiday list parser keeps only real, unique dates',
    JSON.stringify(win.parseHolidayList('2027-10-29 Diwali, 2027-02-30\n2027-03-22 2027-10-29')) === '["2027-03-22","2027-10-29"]');
  win.setExtraHolidays('');
  check('clearing extra holidays restores the default', t('2027-10-28').allot === '2027-10-29');
  check('a holiday close date is flagged', !!t('2026-10-02').closeWarning);
  check('a normal close date is not flagged', t('2026-10-01').closeWarning === null);
  check('a bad date gives no timeline', t('not-a-date') === null && t('') === null);
}

// ── IPO details pasted into the New IPO form ────────────────────────────────
section('IPO paste parser');
{
  const P = (t) => win.parseIpoPaste(t).fields;
  const eq = (name, got, want) => check(name, JSON.stringify(got) === JSON.stringify(want), 'got ' + JSON.stringify(got));
  const main = P([
    'Tata Technologies IPO Details',
    'IPO Date\tNovember 22, 2023 to November 24, 2023',
    'Listing Date\tNovember 30, 2023',
    'Face Value\t₹2 per share',
    'Price Band\t₹475 to ₹500 per share',
    'Lot Size\t30 Shares',
    'Total Issue Size\t6,08,50,278 shares (aggregating up to ₹3,042.51 Cr)',
    'Listing At\tBSE, NSE',
    'IPO Open Date\tWednesday, November 22, 2023',
    'IPO Close Date\tFriday, November 24, 2023',
    'Basis of Allotment\tThursday, November 30, 2023',
  ].join('\n'));
  eq('mainboard table: every field', main, { openDate: '2023-11-22', closeDate: '2023-11-24', listDate: '2023-11-30',
    price: 500, lotSize: 30, type: 'Mainboard', allotDate: '2023-11-30', name: 'Tata Technologies' });
  const sme = P('Shreeji Global FMCG Ltd. IPO\nIPO Date\n4 to 7 Nov, 2025\nListing Date\n[.]\nPrice Band\n₹120 to ₹125 per share\nLot Size\n1,000 Shares\nListing At\nNSE SME\nTentative Allotment\nMon, Nov 10, 2025\nTentative Listing Date\nWed, Nov 12, 2025');
  check('SME, value on the next line, day range, thousands comma',
    sme.type === 'SME' && sme.openDate === '2025-11-04' && sme.closeDate === '2025-11-07' && sme.price === 125 &&
    sme.lotSize === 1000 && sme.allotDate === '2025-11-10' && sme.listDate === '2025-11-12', JSON.stringify(sme));
  const free = P('XYZ Infra IPO: issue price Rs 100, lot size 1200, closes on 14-11-2026, BSE SME');
  check('free-form sentence, day-first numeric date', free.price === 100 && free.lotSize === 1200 && free.closeDate === '2026-11-14' && free.type === 'SME' && free.name === 'XYZ Infra', JSON.stringify(free));
  check('face value is not mistaken for the price', P('Face Value ₹10 per share\nIssue Price ₹210 per share').price === 210);
  eq('unrelated text finds nothing', P('hello there\nnothing useful 123'), {});
  eq('empty and null input', [P(''), P(null)], [{}, {}]);
  eq('impossible dates are dropped', win.ipoDatesIn('31 Feb 2026, 30 Feb 2026'), []);
}

// ── Lots pre-filled per category ────────────────────────────────────────────
section('default lots per category');
{
  const sme  = { type: 'SME', lotSize: 1600, bandHigh: 85 };         // 1 lot = ₹1,36,000
  const main = { type: 'Mainboard', lotSize: 111, bandHigh: 134 };   // 1 lot = ₹14,874
  check('SME Individual defaults to 2 lots', win.defaultLotsFor('Retail', sme) === 2);
  check('SME sHNI defaults to 3 lots', win.defaultLotsFor('sHNI', sme) === 3);
  check('SME bHNI defaults to the ₹10L floor (8 lots)', win.defaultLotsFor('bHNI', sme) === 8, 'got ' + win.defaultLotsFor('bHNI', sme));
  check('Mainboard Retail defaults to 1 lot', win.defaultLotsFor('Retail', main) === 1);
  check('Mainboard sHNI defaults to the ₹2L floor (14 lots)', win.defaultLotsFor('sHNI', main) === 14, 'got ' + win.defaultLotsFor('sHNI', main));
  check('SME Individual with 1 lot is flagged', !!win.lotsWarning('Retail', 1, sme));
  check('SME Individual with 2 lots is fine', win.lotsWarning('Retail', 2, sme) === null);
  check('sHNI below its minimum is flagged', !!win.lotsWarning('sHNI', 2, sme));
  check('Mainboard Retail over ₹2L is flagged', !!win.lotsWarning('Retail', 14, main));
  check('Mainboard Retail at 13 lots is fine', win.lotsWarning('Retail', 13, main) === null);
}

// ── 1.5  losses are visible per PAN and shared like a profit ────────────────
// A pooled loss is split evenly across every applicant the same way a profit
// is (b1340ac "Share pooled losses the same way profits are shared") -- it
// used to be floored at zero, which made the loss silently vanish.
section('1.5  loss handling');
{
  check('rowGain reports a real loss', rowGain('allotted', 90, 100, 50) === -500,
    'got ' + rowGain('allotted', 90, 100, 50));
  check('rowGain is zero for a not_allotted row with a stale sell price',
    rowGain('not_allotted', 150, 100, 50) === 0);
  check('rowGain is zero for a pending row', rowGain('pending', 150, 100, 50) === 0);
  check('rowGain rounds a fractional sell price', rowGain('allotted', 100.5, 100, 3) === 2,
    'got ' + rowGain('allotted', 100.5, 100, 3));

  const losing = [row(1,'allotted',-5000), row(2,'allotted',-3000)];
  const m = PoolMath.category(losing, 15, 0);
  check('a losing pool reports its true gross', m.gross === -8000, 'gross=' + m.gross);
  check('a losing pool distributes its whole loss', m.net === -8000, 'net=' + m.net);
  check('no STCG is charged on a loss', m.stcgAmt === 0, 'stcg=' + m.stcgAmt);
  check('no bonus is carved out of a loss', m.bonusTotal === 0,
    'bonus=' + PoolMath.category(losing, 15, 0, 10).bonusTotal);
  const amounts = PoolMath.panAmounts(losing, 15, 0);
  const vals = Object.values(amounts);
  check('the loss is split evenly across every PAN', vals.every(v => v === -4000), JSON.stringify(amounts));
  // Odd loss: per-PAN shares still sum exactly to net and differ by <= 1 rupee.
  const odd = [row(1,'allotted',-1000), row(2,'not_allotted',0), row(3,'allotted',0)];
  const om = PoolMath.category(odd, 15, 0);
  const oa = Object.values(PoolMath.panAmounts(odd, 15, 0));
  check('an uneven loss still sums exactly to net', oa.reduce((a, b) => a + b, 0) === om.net,
    'sum=' + oa.reduce((a, b) => a + b, 0) + ' net=' + om.net);
  check('an uneven loss differs by at most 1 rupee per PAN', Math.max(...oa) - Math.min(...oa) <= 1, JSON.stringify(oa));
}

// ── STCG still applies normally on a profit ─────────────────────────────────
section('STCG on a profitable pool');
{
  const m = PoolMath.category([row(1,'allotted',100000), row(2,'allotted',0)], 15, 0);
  check('15% STCG on 100000 gross', m.stcgAmt === 15000, 'stcg=' + m.stcgAmt);
  check('net = gross - stcg', m.net === 85000, 'net=' + m.net);
}

// ── allotted-PAN bonus (kept personally, on top of the equal pool share) ────
section('allotted-PAN bonus');
{
  const panToMember = (panId) => ({ p1: 'm1', p2: 'm2', p3: 'm3' })[panId];

  // Backward compatibility: omitting bonusRate, or passing 0, must reproduce
  // today's numbers exactly -- this is the default and must never regress.
  const rows0 = [row(1, 'allotted', 2250), row(2, 'allotted', 31500), row(3, 'not_allotted', 0)];
  const noArg  = PoolMath.category(rows0, 15, 0);
  const zero   = PoolMath.category(rows0, 15, 0, 0);
  check('omitting bonusRate matches explicit 0', noArg.net === zero.net,
    'noArg.net=' + noArg.net + ' zero.net=' + zero.net);
  check('bonusRate=0 sets bonusTotal=0', zero.bonusTotal === 0);

  // The exact worked example: ₹100 gross, 20% STCG -> ₹80 after tax, 5% of
  // that (₹4) kept by the allottee, ₹76 into the pool.
  const hundred = [row(1, 'allotted', 100)];
  const worked = PoolMath.category(hundred, 20, 0, 5);
  check('worked example: afterTax=80', worked.afterTax === 80, 'got ' + worked.afterTax);
  check('worked example: bonusTotal=4 (5% of 80)', worked.bonusTotal === 4, 'got ' + worked.bonusTotal);
  check('worked example: net=76 (goes to the pool)', worked.net === 76, 'got ' + worked.net);

  // Multi-PAN worked example (Kalyani Steel numbers from this session):
  // Rao ₹2,250, Spouse ₹31,500 allotted; Father not allotted. STCG 20%, bonus 5%.
  const kalyani = [row(1, 'allotted', 2250), row(2, 'allotted', 31500), row(3, 'not_allotted', 0)];
  const km = PoolMath.category(kalyani, 20, 0, 5);
  check('gross=33750',   km.gross === 33750,   'got ' + km.gross);
  check('afterTax=27000 (20% STCG)', km.afterTax === 27000, 'got ' + km.afterTax);
  check('bonusTotal=1350 (5% of 27000)', km.bonusTotal === 1350, 'got ' + km.bonusTotal);
  check('net=25650 (goes to the pool)', km.net === 25650, 'got ' + km.net);

  const bonuses = PoolMath.panBonuses(kalyani, 20, 0, 5);
  check('bonus pro-rata by gain: Rao ~90',    bonuses[1] === 90,   'got ' + bonuses[1]);
  check('bonus pro-rata by gain: Spouse ~1260', bonuses[2] === 1260, 'got ' + bonuses[2]);
  check('not-allotted PAN gets no bonus', bonuses[3] === 0, 'got ' + bonuses[3]);
  check('bonuses sum EXACTLY to bonusTotal (largest-remainder guarantee)',
    Object.values(bonuses).reduce((a, b) => a + b, 0) === km.bonusTotal,
    'sum=' + Object.values(bonuses).reduce((a, b) => a + b, 0) + ' bonusTotal=' + km.bonusTotal);

  const memberBonuses = PoolMath.memberBonuses(kalyani, 20, 0, 5, panToMember);
  check('memberBonuses aggregates by member correctly',
    memberBonuses.m1 === 90 && memberBonuses.m2 === 1260 && memberBonuses.m3 === 0,
    JSON.stringify(memberBonuses));

  // The pool split (net) must still sum exactly across all applicants,
  // remainder rounding unaffected by the bonus carve-out.
  const amounts = PoolMath.panAmounts(kalyani, 20, 0, 5);
  check('per-PAN pool amounts still sum exactly to net',
    Object.values(amounts).reduce((a, b) => a + b, 0) === km.net,
    'sum=' + Object.values(amounts).reduce((a, b) => a + b, 0) + ' net=' + km.net);

  // A losing category must never produce a positive bonus.
  const losing = [row(1, 'allotted', -5000)];
  const lm = PoolMath.category(losing, 15, 0, 5);
  check('a losing pool has no bonus (afterTax floors at 0)', lm.bonusTotal === 0, 'got ' + lm.bonusTotal);

  // Many small PANs: bonus proportions must still sum exactly (largest-
  // remainder correctness at scale, not just a 2-PAN toy example).
  const many = Array.from({ length: 7 }, (_, i) => row(i + 1, 'allotted', (i + 1) * 137));
  const mm = PoolMath.category(many, 12.5, 0, 5);
  const manyBonuses = PoolMath.panBonuses(many, 12.5, 0, 5);
  check('7-PAN bonus split sums exactly to bonusTotal',
    Object.values(manyBonuses).reduce((a, b) => a + b, 0) === mm.bonusTotal,
    'sum=' + Object.values(manyBonuses).reduce((a, b) => a + b, 0) + ' bonusTotal=' + mm.bonusTotal);

  // Mixed gains and losses in the same category: bonus weights must use
  // positiveGross, never net m.gross (which can push the last winner negative).
  const mixed = [row(1, 'allotted', 15000), row(2, 'allotted', 5000), row(3, 'allotted', -10000)];
  const mx = PoolMath.category(mixed, 20, 0, 10);   // gross=10000, afterTax=8000, bonusTotal=800
  const mxBonuses = PoolMath.panBonuses(mixed, 20, 0, 10);
  check('mixed gain/loss: bonus weighted by positive gains (600, 200, 0)',
    mxBonuses[1] === 600 && mxBonuses[2] === 200 && mxBonuses[3] === 0,
    JSON.stringify(mxBonuses));
  check('mixed gain/loss: bonuses stay non-negative and sum to bonusTotal',
    Object.values(mxBonuses).every(v => v >= 0) && Object.values(mxBonuses).reduce((a, b) => a + b, 0) === mx.bonusTotal,
    JSON.stringify(mxBonuses) + ' bonusTotal=' + mx.bonusTotal);
}

// ── SME lot-cap split (PoolMath.smeShares) ──────────────────────────────────
section('SME lot-cap split & opt-out');
{
  const smeRows = [
    { id: 'r1', pan: 'p1', category: 'Retail', lots: 2, status: 'not_allotted', gain: 0 },
    { id: 's1', pan: 'p2', category: 'sHNI',   lots: 3, status: 'not_allotted', gain: 0 },
    { id: 'b1', pan: 'p3', category: 'bHNI',   lots: 9, status: 'allotted',     gain: 100000 },
    { id: 'o1', pan: 'p4', category: 'Retail', lots: 2, status: 'not_allotted', gain: 0 },
  ];
  const rates = () => ({ stcg: 20, brok: 0, bonus: 0 });
  const optOut = (pid) => pid === 'p4';   // p4 opted out of lot-based pooling
  const capFor = (cat) => (cat === 'bHNI' ? Infinity : cat === 'sHNI' ? 3 : 2);
  const shares = PoolMath.smeShares(smeRows, rates, optOut, capFor);
  // bHNI net = 80000; opted-in = p1 (9 lots capped? no, bHNI cap=Infinity → weights 2, 3, 9 = 14).
  // p4 opted out in Retail (which made ₹0) → gets ₹0.
  const sum = Object.values(shares).reduce((a, b) => a + b, 0);
  check('SME shares sum exactly to category net (80000)', sum === 80000, 'sum=' + sum);
  check('opted-out PAN in non-allotted category gets 0', shares.o1 === 0, 'o1=' + shares.o1);
  check('bHNI shares flow to opted-in Retail & sHNI weighted by lots',
    shares.r1 > 0 && shares.s1 > shares.r1 && shares.b1 > shares.s1,
    JSON.stringify(shares));
}

// ── registrar paste parser ──────────────────────────────────────────────────
section('parseAllotmentPaste (bulk allotment import)');
{
  const p = win.parseAllotmentPaste;
  const eq = (a, b) => JSON.stringify(a) === JSON.stringify(b);

  check('tab-separated, header ignored',
    eq(p('PAN\tShares\nABCDE1234F\t30\nFGHIJ5678K\t0').rows,
       [{ pan: 'ABCDE1234F', shares: 30 }, { pan: 'FGHIJ5678K', shares: 0 }]));
  check('comma-separated', eq(p('ABCDE1234F,30').rows, [{ pan: 'ABCDE1234F', shares: 30 }]));
  check('pipe-separated',  eq(p('ABCDE1234F|30|allotted').rows, [{ pan: 'ABCDE1234F', shares: 30 }]));
  check('lower-case PAN is normalised',
    eq(p('abcde1234f 15').rows, [{ pan: 'ABCDE1234F', shares: 15 }]));
  check('thousands separator is one number, not two',
    eq(p('Rao ABCDE1234F 1,200 Allotted').rows, [{ pan: 'ABCDE1234F', shares: 1200 }]));
  check('a leading serial or date does not win over the share count',
    eq(p('1  12/05/2026  ABCDE1234F  1,200').rows, [{ pan: 'ABCDE1234F', shares: 1200 }]));
  check('shares before the PAN still parse',
    eq(p('30 ABCDE1234F').rows, [{ pan: 'ABCDE1234F', shares: 30 }]));
  check('no number means not allotted',
    eq(p('ABCDE1234F Not Allotted').rows, [{ pan: 'ABCDE1234F', shares: 0 }]));
  check('lines without a PAN are skipped, not guessed at',
    eq(p('Allotment Status\n\nABCDE1234F 30\nTotal: 30 shares').rows,
       [{ pan: 'ABCDE1234F', shares: 30 }]));
  check('a repeated PAN is reported once (first wins)',
    eq(p('ABCDE1234F 30\nABCDE1234F 60').rows, [{ pan: 'ABCDE1234F', shares: 30 }]));
  check('empty input is empty output', eq(p('').rows, []) && eq(p(null).rows, []));
}

// ── 1.4  brokerage is charged exactly once per IPO ──────────────────────────
section('1.4  brokerage charged once per IPO, not once per category');
{
  // brokerageByCategory reads the module-level _allotments, so drive it through
  // the real loader path: stub Supabase with a Mainboard IPO spanning all three
  // categories, then load.
  const seedIpo = { id: 'i1', name: 'Kalyani Steel', short_name: 'Kalyani', type: 'Mainboard',
                    status: 'Listed', band_high: 496, lot_size: 30, lot_value: 14880 };
  const seedSme = { id: 'i2', name: 'Vimal Agro', short_name: 'Vimal', type: 'SME',
                    status: 'Listed', band_high: 145, lot_size: 1000, lot_value: 145000 };
  const apps = [
    { id: 'a1', ipo_id: 'i1', pan_id: 'p1', category: 'Retail', lots: 1 },
    { id: 'a2', ipo_id: 'i1', pan_id: 'p2', category: 'sHNI',   lots: 14 },
    { id: 'a3', ipo_id: 'i1', pan_id: 'p3', category: 'bHNI',   lots: 68 },
    { id: 'a4', ipo_id: 'i2', pan_id: 'p1', category: 'SME',    lots: 1 },
    // A post-July-2025 SME IPO: its applications carry Retail, not 'SME'.
    { id: 'a5', ipo_id: 'i3', pan_id: 'p2', category: 'Retail', lots: 2 },
  ];
  const seedSmeNew = { id: 'i3', name: 'Vans Electro', short_name: 'Vans', type: 'SME',
                       status: 'Listed', band_high: 118, lot_size: 1200, lot_value: 141600 };
  const allots = [
    { id: 'al1', application_id: 'a1', status: 'allotted', shares: 30,   gain: 30000, sell_price: 1496, applications: apps[0] },
    { id: 'al2', application_id: 'a2', status: 'allotted', shares: 420,  gain: 50000, sell_price: 1496, applications: apps[1] },
    { id: 'al3', application_id: 'a3', status: 'allotted', shares: 2040, gain: 20000, sell_price: 1496, applications: apps[2] },
    { id: 'al4', application_id: 'a4', status: 'allotted', shares: 1000, gain: 40000, sell_price: 185,  applications: apps[3] },
    { id: 'al5', application_id: 'a5', status: 'allotted', shares: 2400, gain: 24000, sell_price: 128,  applications: apps[4] },
  ];
  const tables = {
    members: [{ id: 'm1', name: 'A', is_admin: true }],
    pan_accounts: [{ id: 'p1', member_id: 'm1', pan: 'AAAAA1111A', holder: 'A' },
                   { id: 'p2', member_id: 'm1', pan: 'AAAAA2222A', holder: 'B' },
                   { id: 'p3', member_id: 'm1', pan: 'AAAAA3333A', holder: 'C' }],
    ipos: [seedIpo, seedSme, seedSmeNew], applications: apps, allotments: allots,
    profit_pools: [], settlements: [],
  };
  const qb = (name) => {
    const p = Promise.resolve({ data: tables[name] || [], error: null });
    p.select = () => qb(name); p.order = () => qb(name); p.eq = () => qb(name);
    p.in = () => qb(name); p.limit = () => qb(name);
    // loadDB pages every table (Supabase caps a response at 1000 rows).
    p.range = (from, to) => Promise.resolve({ data: (tables[name] || []).slice(from, to + 1), error: null });
    return p;
  };
  win.sb = { from: qb, auth: { getUser: async () => ({ data: { user: null } }) } };

  return win.loadDB().then(() => {
    const BROK = 900;
    win.localStorage.getItem = (k) => (k === 'brokerage' ? String(BROK) : k === 'stcg' ? '15' : null);

    const split = win.brokerageByCategory('i1', BROK);
    const parts = Object.values(split);
    check('split covers all three categories', Object.keys(split).length === 3,
      JSON.stringify(split));
    check('the parts sum to exactly one flat charge',
      parts.reduce((a, b) => a + b, 0) === BROK, JSON.stringify(split));
    check('the biggest-gross category carries the biggest share',
      split.sHNI > split.Retail && split.Retail > split.bHNI, JSON.stringify(split));

    // Total cost across the IPO must equal STCG + exactly one brokerage.
    const cats = ['Retail', 'sHNI', 'bHNI'];
    let gross = 0, net = 0;
    cats.forEach(c => {
      const rows = win.DB.allotments.filter(a => a.ipo === 'i1' && a.category === c);
      const r = win.ratesForCategory('i1', c);
      const m = PoolMath.category(rows, r.stcg, r.brok);
      gross += m.gross; net += m.net;
    });
    const cost = gross - net;
    const expected = Math.round(30000 * 0.15) + Math.round(50000 * 0.15) + Math.round(20000 * 0.15) + BROK;
    check('total cost = STCG + ONE brokerage (was 3x before)', cost === expected,
      'cost=' + cost + ' expected=' + expected + ' (3x brokerage would be ' + (expected + 2 * BROK) + ')');

    const i1Allots = win.DB.allotments.filter(a => a.ipo === 'i1');
    check('groupNetProfit agrees with the per-category sum',
      win.groupNetProfit(i1Allots) === net,
      'groupNetProfit=' + win.groupNetProfit(i1Allots) + ' perCategorySum=' + net);

    // The dashboard's category charts slice by category ACROSS IPOs; those
    // slices must still add up to the whole-book total, or the report and the
    // KPI row disagree.
    const whole = win.groupNetProfit(win.DB.allotments);
    const bySlice = ['Retail', 'sHNI', 'bHNI', 'SME']
      .reduce((s, c) => s + win.groupNetProfit(win.DB.allotments.filter(a => a.category === c)), 0);
    check('per-category slices sum to the whole-book net', whole === bySlice,
      'whole=' + whole + ' slices=' + bySlice);

    // A single-category (SME) IPO must be unaffected, and the split must scope
    // to one IPO rather than bleeding across them.
    const smeSplit = win.brokerageByCategory('i2', BROK);
    check('single-category IPO bears the whole flat charge',
      Object.keys(smeSplit).length === 1 && smeSplit.SME === BROK, JSON.stringify(smeSplit));
    check('the split is scoped to one IPO', split.SME === undefined && smeSplit.Retail === undefined,
      JSON.stringify({ i1: split, i2: smeSplit }));

    // ── SME category split (SEBI ICDR amendment, effective 1 Jul 2025) ──────
    // SME IPOs now split applicants into Individual/S-HNI/B-HNI exactly like
    // Mainboard, but the Individual/NII boundary is a FIXED lot count (2 lots
    // max / 3 lots min), not value-based like Mainboard's Retail/NII boundary.
    // Verified against a real SME lot-size table: lot value ₹1,20,400 gives
    // Individual=2 lots (₹2,40,800), S-HNI 3-8 lots (₹3,61,200-₹9,63,200),
    // B-HNI from 9 lots (₹10,83,600) -- the ₹10L bHNI split stays value-based.
    section('SME category thresholds (SEBI, 1 Jul 2025)');
    const smeLotValue = 120400;
    check('SME sHNI floor is the fixed 3-lot minimum, not the value-based 2',
      win.catMinLots('sHNI', smeLotValue, true) === 3,
      'got ' + win.catMinLots('sHNI', smeLotValue, true));
    check('Mainboard sHNI floor stays value-based (2 lots here)',
      win.catMinLots('sHNI', smeLotValue, false) === 2,
      'got ' + win.catMinLots('sHNI', smeLotValue, false));
    check('bHNI floor is identical on both boards (value-based, ₹10L)',
      win.catMinLots('bHNI', smeLotValue, true) === 9 && win.catMinLots('bHNI', smeLotValue, true) === win.catMinLots('bHNI', smeLotValue, false),
      'sme=' + win.catMinLots('bHNI', smeLotValue, true) + ' mainboard=' + win.catMinLots('bHNI', smeLotValue, false));
    check('Retail/SME never carries a floor', win.catMinLots('Retail', smeLotValue, true) === 1 && win.catMinLots('SME', smeLotValue, true) === 1);
    // A low-lot-value edge case: the value floor for sHNI could exceed 3 lots;
    // SME must still take the LARGER of the fixed floor and the value floor,
    // never let a cheap lot slip into NII below the ₹2L SEBI requirement.
    check('SME sHNI floor never drops below the value floor either',
      win.catMinLots('sHNI', 50000, true) === Math.max(3, Math.floor(200000/50000)+1),
      'got ' + win.catMinLots('sHNI', 50000, true));

    // Reload so the dashboard figures are computed with the rates set above.
    section('SME vs Mainboard chart');
    return win.loadDB().then(() => {
      const whole = win.groupNetProfit(win.DB.allotments);
      // The SME vs Mainboard chart splits by the IPO's board: an SME IPO whose
      // applications are Retail/sHNI/bHNI (every SME IPO since Jul 2025) is SME.
      const byBoard = (t) => win.groupNetProfit(win.DB.allotments.filter(a => win.DB.ipo(a.ipo).type === t));
      const svm = win.DB.smeVsMain;
      check('SME vs Mainboard counts a Retail-category SME IPO as SME',
        svm.sme === byBoard('SME') && svm.mainboard === byBoard('Mainboard'),
        JSON.stringify(svm) + ' expected sme=' + byBoard('SME') + ' main=' + byBoard('Mainboard'));
      check('SME vs Mainboard still adds up to the whole book', svm.sme + svm.mainboard === whole,
        JSON.stringify(svm) + ' whole=' + whole);

      // ── SME XIRR uses ipoPoolAmounts (PoolMath.smeShares), not per-category equal split
      section('SME XIRR reflects lot-based pooling');
      tables.members = [
        { id: 'm1', name: 'Retail Member', is_admin: true },
        { id: 'm2', name: 'bHNI Member',   is_admin: false },
      ];
      tables.pan_accounts = [
        { id: 'p1', member_id: 'm1', pan: 'AAAAA1111A', holder_name: 'R', status: 'Active' },
        { id: 'p2', member_id: 'm2', pan: 'BBBBB2222B', holder_name: 'B', status: 'Active' },
      ];
      tables.ipos = [
        { id: 'sme1', name: 'SME Test IPO', short_name: 'SMETest', type: 'SME', status: 'Listed',
          band_high: 100, lot_size: 1000, lot_value: 100000,
          open_date: '2026-01-01', close_date: '2026-01-03', allot_date: '2026-01-05', list_date: '2026-01-07' },
      ];
      tables.applications = [
        { id: 'app1', ipo_id: 'sme1', pan_id: 'p1', category: 'Retail', lots: 2 },
        { id: 'app2', ipo_id: 'sme1', pan_id: 'p2', category: 'bHNI',   lots: 10 },
      ];
      tables.allotments = [
        { id: 'al1', application_id: 'app1', status: 'not_allotted', shares: 0,     gain: 0,      sell_price: null, applications: tables.applications[0] },
        { id: 'al2', application_id: 'app2', status: 'allotted',     shares: 10000, gain: 240000, sell_price: 124,  applications: tables.applications[1] },
      ];
      tables.profit_pools = [{ id: 'pl1', ipo_id: 'sme1', status: 'Settled', stcg_rate: 20, brokerage: 0, bonus_rate: 0 }];
      tables.settlements = [
        { id: 's1', pool_id: 'pl1', member_id: 'm1', category: 'bHNI', pans: 1, amount: 32000,  bonus_amount: 0, status: 'Paid', paid_date: '2026-01-08', profit_pools: { ipo_id: 'sme1' } },
        { id: 's2', pool_id: 'pl1', member_id: 'm2', category: 'bHNI', pans: 1, amount: 160000, bonus_amount: 0, status: 'Paid', paid_date: '2026-01-08', profit_pools: { ipo_id: 'sme1' } },
      ];
      win.localStorage.getItem = (k) => (k === 'idleRate' ? '0' : null);

      return win.loadDB().then(() => {
        const retailPan = win.DB.panProfits.find(p => p.id === 'p1');
        const bhniPan   = win.DB.panProfits.find(p => p.id === 'p2');
        check('SME Retail PAN shares bHNI profit (32000) and gets positive XIRR',
          retailPan && retailPan.profit === 32000 && retailPan.xirr != null && retailPan.xirr > 0,
          JSON.stringify(retailPan));
        check('SME bHNI PAN retains its 10/12 share (160000) and gets positive XIRR',
          bhniPan && bhniPan.profit === 160000 && bhniPan.xirr != null && bhniPan.xirr > 0,
          JSON.stringify(bhniPan));

        // ── memberIpoBreakdown: own PANs, group funding, bonus & reconciliation
        section('memberIpoBreakdown reconciliation');
        tables.members = [
          { id: 'm1', name: 'Alice', is_admin: true },
          { id: 'm2', name: 'Bob',   is_admin: false },
        ];
        tables.pan_accounts = [
          { id: 'p1', member_id: 'm1', pan: 'AAAAA1111A', holder_name: 'Alice Self', relation: 'Self', status: 'Active' },
          { id: 'p2', member_id: 'm2', pan: 'BBBBB2222B', holder_name: 'Bob Self',   relation: 'Self', status: 'Active' },
        ];
        tables.ipos = [
          { id: 'mb1', name: 'Mainboard Test', short_name: 'MBTest', type: 'Mainboard', status: 'Listed',
            band_high: 100, lot_size: 100, lot_value: 10000,
            open_date: '2026-02-01', close_date: '2026-02-03', allot_date: '2026-02-05', list_date: '2026-02-07' },
        ];
        tables.applications = [
          { id: 'a1', ipo_id: 'mb1', pan_id: 'p1', category: 'Retail', lots: 1, funding_mode: null },
          { id: 'a2', ipo_id: 'mb1', pan_id: 'p2', category: 'Retail', lots: 1, funding_mode: 'equal' },
        ];
        tables.allotments = [
          { id: 'al1', application_id: 'a1', status: 'not_allotted', shares: 0,   gain: 0,     sell_price: null, applications: tables.applications[0] },
          { id: 'al2', application_id: 'a2', status: 'allotted',     shares: 100, gain: 10000, sell_price: 200,  applications: tables.applications[1] },
        ];
        tables.application_contributors = [
          { id: 'c1', application_id: 'a2', pan_id: 'p1', member_id: 'm1', amount: null },
        ];
        tables.profit_pools = [{ id: 'pl2', ipo_id: 'mb1', status: 'Distributing', stcg_rate: 20, brokerage: 0, bonus_rate: 10 }];
        tables.settlements = [];

        return win.loadDB().then(() => {
          // Gross = 10000 -> after 20% STCG = 8000 -> 10% bonus = 800 (Bob) -> net = 7200 -> 3600/PAN.
          // Bob's p2 is equally funded with Alice's p1 -> Bob keeps 1800 pool + 800 bonus = 2600; Alice gets 3600 own + 1800 backed = 5400.
          const aliceB = win.DB.memberIpoBreakdown('mb1', 'm1');
          const bobB   = win.DB.memberIpoBreakdown('mb1', 'm2');
          check('Alice has 1 own app (not_allotted) + 1 backed slice (1800)',
            aliceB.ownApps.length === 1 && aliceB.ownApps[0].status === 'not_allotted' && aliceB.ownApps[0].poolShare === 3600
            && aliceB.backedSlices.length === 1 && aliceB.backedSlices[0].amount === 1800 && aliceB.backedSlices[0].status === 'allotted',
            JSON.stringify(aliceB));
          check('Alice total reconciles to 5400', aliceB.total === 5400, 'got ' + aliceB.total);
          check('Bob has 1 own group-funded app keeping 1800 pool + 800 bonus = 2600',
            bobB.ownApps.length === 1 && bobB.ownApps[0].fundingMode === 'equal' && bobB.ownApps[0].poolShare === 1800
            && bobB.ownApps[0].bonus === 800 && bobB.total === 2600 && bobB.backedSlices.length === 0,
            JSON.stringify(bobB));
          const payload = win.buildFinalizePayload('mb1');
          const pAlice = payload.rows.find(r => r.memberId === 'm1')?.amount;
          const pBob   = payload.rows.find(r => r.memberId === 'm2')?.amount;
          check('breakdown totals match buildFinalizePayload exactly',
            aliceB.total === pAlice && bobB.total === pBob,
            JSON.stringify({ aliceB: aliceB.total, pAlice, bobB: bobB.total, pBob }));

          console.log('\n' + (failures ? failures + ' FAILURE(S)' : 'all invariants hold'));
          process.exit(failures ? 1 : 0);
        });
      });
    });
  });
}
