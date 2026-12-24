/* ============================================================
   IPO Pool — Supabase data layer
   Exposes window.loadDB() which fetches all tables and
   populates window.DB with the same shape the UI expects.
   Also exposes window.DB.mutations for all admin writes.
   ============================================================ */
(function () {

// ── Shared helpers ────────────────────────────────────────────────────────────

function fmtINR(n, opts) {
  const { compact = false } = opts || {};
  if (n == null || isNaN(n)) return '₹—';
  const neg = n < 0;
  const abs = Math.abs(n);
  let s;
  if (compact && abs >= 10000000)   s = '₹' + (abs / 10000000).toFixed(2).replace(/\.00$/, '') + ' Cr';
  else if (compact && abs >= 100000) s = '₹' + (abs / 100000).toFixed(2).replace(/\.00$/, '') + ' L';
  else s = '₹' + abs.toLocaleString('en-IN');
  return (neg ? '-' : '') + s;
}

function initials(name) {
  return (name || '').trim().split(/\s+/).map(function(w){ return w[0]; }).slice(0, 2).join('').toUpperCase();
}

// ── In-memory cache (rebuilt on every loadDB call) ───────────────────────────

var _members     = [];
var _pans        = [];
var _ipos        = [];
var _allotments  = [];
var _pools       = [];
var _settlements = [];
var _combos      = [];
var _currentUid  = null;

// Lookup indexes over the cache above. Screens and the profit math used to
// find an IPO / PAN / an IPO's applications by scanning the whole array —
// for every row — which grows as IPOs x applications and was already doing
// ~60k comparisons per refresh at 63 IPOs / 1000 applications. Rebuilt by
// rebuildIndexes() whenever one of the arrays changes.
var _ipoById = {}, _panById = {}, _memberById = {}, _poolByIpo = {}, _comboByIpo = {}, _settlementByKey = {}, _allotsByIpo = {}, _allotsByPan = {};
// Internal group pooling (migration 022): application_id -> [{member, amount}],
// and application_id -> 'equal'|'amount'. Populated resiliently in loadDB.
var _contributorsByApp = {}, _fundingModeByApp = {};
// Raw fetched rows kept in memory for SWR caching & scoped per-IPO refreshes.
var _rawSnapshot = null;
function cmpId(a, b) {
  var sa = String(a), sb = String(b);
  return sa < sb ? -1 : sa > sb ? 1 : 0;
}
function rebuildIndexes() {
  _ipoById = {}; _ipos.forEach(function(i){ _ipoById[i.id] = i; });
  _panById = {}; _pans.forEach(function(p){ _panById[p.id] = p; });
  _memberById = {}; _members.forEach(function(m){ _memberById[m.id] = m; });
  _poolByIpo = {}; _pools.forEach(function(p){ _poolByIpo[p.ipo] = p; });
  _comboByIpo = {};
  _combos.forEach(function(c) {
    (c.ipoIds || []).forEach(function(pid){ _comboByIpo[pid] = c; });
  });
  _settlementByKey = {};
  _settlements.forEach(function(s){ _settlementByKey[s.pool + '|' + s.member + '|' + s.category] = s; });
  _allotsByIpo = {}; _allotsByPan = {};
  _allotments.forEach(function(a) {
    (_allotsByIpo[a.ipo] = _allotsByIpo[a.ipo] || []).push(a);
    (_allotsByPan[a.pan] = _allotsByPan[a.pan] || []).push(a);
  });
}
// Copies, so a caller that sorts its result can't reorder the index.
function allotsOfIpo(id) { return (_allotsByIpo[id] || []).slice(); }
function allotsOfPan(id) { return (_allotsByPan[id] || []).slice(); }

// ── Row transformers ─────────────────────────────────────────────────────────

function txMembers(rows) {
  return rows.map(function(r) {
    return {
      id:         r.id,
      name:       r.name,
      email:      r.email  || '',
      phone:      r.phone  || '',
      upiId:      r.upi_id || '',
      avatarHue:  r.avatar_hue || 200,
      isAdmin:    r.is_admin  || false,
      role:       r.is_admin  ? 'Admin' : 'Member',
      you:        r.auth_uid === _currentUid,
    };
  });
}

// True when a Supabase error is "this column isn't in the schema yet" — used to
// retry a write without a column that a not-yet-applied migration would add.
function isMissingColumn(err, col) {
  var m = (err && err.message) || '';
  return new RegExp(col, 'i').test(m) && /(does not exist|schema cache|could not find|not find|column)/i.test(m);
}

function txPans(rows) {
  return rows.map(function(r) {
    return {
      id:         r.id,
      holder:     r.holder_name,
      pan:        r.pan,
      member:     r.member_id,
      relation:   r.relation   || 'Self',
      linkedBank: r.bank       || '',
      bank:       r.bank       || '',
      status:     r.status,
      // SME lot-based pooling: false (default) = opted in. Column may be absent
      // before migration 020, so treat undefined as opted in.
      lotOptOut:  r.lot_split_opt_out === true,
    };
  });
}

function txIpos(rows) {
  return rows.map(function(r) {
    return {
      id:        r.id,
      name:      r.name,
      short:     r.short_name || r.name.split(' ')[0],
      type:      r.type,
      sector:    r.sector     || '',
      status:    r.status,
      band:      r.band_low   ? ('₹' + r.band_low + '–' + r.band_high) : '—',
      bandHigh:  r.band_high  || null,
      lotValue:  r.lot_value  || 0,
      lotSize:   r.lot_size   || null,
      open:      r.open_date,
      close:     r.close_date,
      allotDate: r.allot_date,
      listDate:  r.list_date,
      listPrice: r.list_price,
      listGain:  r.list_gain_pct,
      sub:       r.subscription,
      hue:       r.hue        || 220,
      logo:      r.logo       || '',
      // SME split lot caps (migration 021); null when unset → derived from
      // applicants. Columns may be absent before 021.
      retailLots: r.retail_lots != null ? parseInt(r.retail_lots, 10) : null,
      shniLots:   r.shni_lots   != null ? parseInt(r.shni_lots, 10)   : null,
      createdAt: r.created_at || null,
    };
  });
}

// Sorts a list of transformed IPOs newest-first, in place, for every screen
// that wants "recent IPOs" (dashboard's allotment-history chart, the admin
// IPO list's sort order, etc). NOT the same as the `ipos` table fetch's own
// `.order('open_date', { ascending: false })` -- that alone isn't enough:
// open_date is a nullable column, and Postgres's default null ordering for
// DESC is NULLS FIRST, so any IPO missing an open_date (easy to leave blank
// when adding one quickly, or before the admin has dated it) would jump to
// the very front, ahead of genuinely recent dated IPOs. This re-sorts by the
// best date actually available per IPO, falling back all the way to
// created_at (never null) so an undated IPO still lands by when it was
// added instead of at either extreme.
function sortIposByRecency(ipos) {
  ipos.sort(function(a, b) {
    var da = toDateOrNull(a.listDate || a.allotDate || a.close || a.open || a.createdAt);
    var db = toDateOrNull(b.listDate || b.allotDate || b.close || b.open || b.createdAt);
    if (!da && !db) return 0;
    if (!da) return 1;
    if (!db) return -1;
    return db - da;
  });
  return ipos;
}

// Live IPO status. The stored ipos.status is left at its 'Upcoming' default and
// never maintained, so we compute the real phase from actual activity first
// (allotment results marked or a profit pool exists ⇒ it has listed), then fall
// back to the calendar dates, and only to the stored value when nothing is known.
// IPO dates are stored as plain 'YYYY-MM-DD'. `new Date('2026-10-01')` reads
// that as midnight UTC — 05:30 in India — so comparing it with a local
// midnight put every date-based status a day behind (an IPO showed "Upcoming"
// on its opening day and "Closed" on listing day). Date-only strings are read
// as local midnight instead; anything with a time keeps its own meaning.
function parseLocalDate(s) {
  if (!s) return null;
  var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(s));
  var d = m ? new Date(+m[1], +m[2] - 1, +m[3]) : new Date(s);
  return isNaN(d.getTime()) ? null : d;
}
window.parseLocalDate = parseLocalDate;

// Today's date as 'YYYY-MM-DD' in the device's own time zone.
// toISOString() is UTC, which in India is still "yesterday" until 05:30.
function localDateStr(d) {
  d = d || new Date();
  var mm = String(d.getMonth() + 1).padStart(2, '0'), dd = String(d.getDate()).padStart(2, '0');
  return d.getFullYear() + '-' + mm + '-' + dd;
}
window.localDateStr = localDateStr;

// ── IPO timeline from the close date (SEBI T+3) ─────────────────────────────
// Since 1 Dec 2023 every mainboard and SME IPO follows T+3, counted in
// working days with T = the issue's close date:
//   open      = T-2  (an issue must stay open at least 3 working days)
//   allotment = T+1  (basis of allotment finalised)
//   listing   = T+3
// Working days skip Saturdays, Sundays and market holidays. Three sources:
//   FIXED_HOLIDAYS    same date every year
//   DATED_HOLIDAYS    the exchange's published list for a given year (festivals
//                     move, and NSE only publishes next year's list in December)
//   extra holidays    dates the admin adds in Settings (pool_settings
//                     .market_holidays, migration 027) -- how a new year's list
//                     gets in without a code change
// The filled dates stay editable either way.
var FIXED_HOLIDAYS = {            // 'MM-DD' -> name
  '01-26': 'Republic Day',
  '04-14': 'Dr. Ambedkar Jayanti',
  '05-01': 'Maharashtra Day',
  '08-15': 'Independence Day',
  '10-02': 'Gandhi Jayanti',
  '12-25': 'Christmas',
};
var DATED_HOLIDAYS = {            // 'YYYY-MM-DD' -> name (NSE equity segment, 2026)
  '2026-03-03': 'Holi',
  '2026-03-26': 'Ram Navami',
  '2026-03-31': 'Mahavir Jayanti',
  '2026-04-03': 'Good Friday',
  '2026-05-28': 'Bakri Id',
  '2026-06-26': 'Muharram',
  '2026-09-14': 'Ganesh Chaturthi',
  '2026-10-20': 'Dussehra',
  '2026-11-10': 'Diwali Balipratipada',
  '2026-11-24': 'Guru Nanak Jayanti',
};
// Admin-entered text -> ['YYYY-MM-DD', ...]. Accepts one date per line or any
// mix of commas/spaces, with optional trailing notes; anything that is not a
// real calendar date is dropped.
function parseHolidayList(text) {
  var out = [], seen = {};
  (String(text || '').match(/\d{4}-\d{2}-\d{2}/g) || []).forEach(function(ds) {
    var d = parseLocalDate(ds);
    if (!d || localDateStr(d) !== ds || seen[ds]) return;
    seen[ds] = true; out.push(ds);
  });
  return out.sort();
}
var _extraHolidays = {};          // 'YYYY-MM-DD' -> true
function setExtraHolidays(text) {
  _extraHolidays = {};
  parseHolidayList(text).forEach(function(ds) { _extraHolidays[ds] = true; });
}
function marketHolidayName(dateStr) {
  var ds = String(dateStr).slice(0, 10);
  return FIXED_HOLIDAYS[ds.slice(5, 10)] || DATED_HOLIDAYS[ds] || (_extraHolidays[ds] ? 'market holiday' : null);
}
function isTradingDay(d) {
  var day = d.getDay();
  return day !== 0 && day !== 6 && !marketHolidayName(localDateStr(d));
}
// Move n working days from dateStr (negative n goes back). Returns YYYY-MM-DD.
function addTradingDays(dateStr, n) {
  var d = parseLocalDate(dateStr);
  if (!d) return null;
  var step = n < 0 ? -1 : 1, left = Math.abs(n);
  while (left > 0) {
    d.setDate(d.getDate() + step);
    if (isTradingDay(d)) left--;
  }
  return localDateStr(d);
}
function ipoTimeline(closeStr) {
  var close = parseLocalDate(closeStr);
  if (!close) return null;
  return {
    open:  addTradingDays(closeStr, -2),
    allot: addTradingDays(closeStr, 1),
    list:  addTradingDays(closeStr, 3),
    // A close date on a weekend/holiday is almost certainly a typo.
    closeWarning: isTradingDay(close) ? null
      : (marketHolidayName(closeStr) ? closeStr + ' is a market holiday (' + marketHolidayName(closeStr) + ')' : 'That close date is a weekend'),
  };
}
window.ipoTimeline = ipoTimeline;
window.addTradingDays = addTradingDays;
window.FIXED_HOLIDAYS = FIXED_HOLIDAYS;
window.DATED_HOLIDAYS = DATED_HOLIDAYS;
window.parseHolidayList = parseHolidayList;
window.setExtraHolidays = setExtraHolidays;
window.marketHolidayName = marketHolidayName;

function deriveIpoStatus(ipo, allots, pools, today, poolMap) {
  var hasPool = poolMap ? !!poolMap[ipo.id] : pools.some(function(p){ return p.ipo === ipo.id; });
  var marked  = allots.some(function(a){ return a.ipo === ipo.id && (a.status === 'allotted' || a.status === 'not_allotted'); });
  if (hasPool || marked) return 'Listed';

  var d0 = today || new Date(); if (!today) d0.setHours(0, 0, 0, 0);
  var open = parseLocalDate(ipo.open), close = parseLocalDate(ipo.close), list = parseLocalDate(ipo.listDate);

  if (list  && d0 >= list)  return 'Listed';
  if (close && d0 >  close)  return 'Closed';   // applications closed, awaiting listing
  if (open  && d0 >= open)   return 'Open';      // open for applications
  if (open  && d0 <  open)   return 'Upcoming';
  return ipo.status || 'Upcoming';                  // no dates set — keep the stored value
}

function txAllotments(rows) {
  // rows joined: allotments.*, applications!inner(ipo_id, pan_id, category)
  return rows.map(function(r) {
    var ipoId = r.applications.ipo_id;
    var ipo   = _ipoById[ipoId];
    return {
      id:        r.id,
      appId:     r.application_id,
      ipo:       ipoId,
      pan:       r.applications.pan_id,
      category:  r.applications.category,
      // Lots the member said they applied for. Without this the admin cannot
      // see that an sHNI applied for 14 lots and has to retype every HNI share
      // count by hand.
      lots:      r.applications.lots || 1,
      // Internal group pooling (migration 022): how this application's PAN pool
      // share is split among its funders. Read from a side map so a missing
      // column/table pre-migration can't fail the main allotments fetch.
      fundingMode: (r.applications && r.applications.funding_mode) || _fundingModeByApp[r.application_id] || null,
      status:    r.status,
      shares:    r.shares || 0,
      gain:      r.gain   || 0,
      // Capital actually tied up: the shares allotted at the cut-off price.
      // A flat "one lot" understated every HNI row (an sHNI allotted 14 lots
      // reported one), and multiplying lots applied would overstate a partial
      // allotment, since ASBA releases the unallotted portion. Falls back to
      // one lot's value when shares are not recorded yet.
      invest:    (r.shares > 0 && ipo && ipo.bandHigh)
                   ? Math.round(r.shares * ipo.bandHigh)
                   : (ipo ? (ipo.lotValue || 0) : 0),
      sellPrice: r.sell_price != null ? parseFloat(r.sell_price) : null,
    };
  });
}

function txPools(rows) {
  return rows.map(function(r) {
    return {
      id: r.id, ipo: r.ipo_id, status: r.status,
      stcgRate:  r.stcg_rate  != null ? parseFloat(r.stcg_rate)  : null,
      brokerage: r.brokerage  != null ? parseFloat(r.brokerage)  : null,
      bonusRate: r.bonus_rate != null ? parseFloat(r.bonus_rate) : null,
    };
  });
}

function txSettlements(rows) {
  // rows joined: settlements.*, profit_pools!inner(ipo_id)
  return rows.map(function(r) {
    return {
      id:       r.id,
      pool:     r.pool_id,
      ipo:      r.profit_pools.ipo_id,
      member:   r.member_id,
      category: r.category,
      pans:        r.pans   || 1,
      amount:      r.amount || 0,
      bonusAmount: r.bonus_amount || 0,   // 0 pre-migration-011; part of amount, not on top of it
      status:   r.status,
      date:     r.paid_date || null,
    };
  });
}

// Realised gain for a single allotment row, and the one place that decides it.
//
// Two rules, both learned the hard way:
//  1. A row that is not `allotted` has no gain. The admin flow is "✓ All got"
//     (which fills a sell price on every row) followed by correcting the few
//     PANs that missed out — so a stale sell price left on a "✗" row used to
//     keep producing profit and was distributed to every member.
//  2. The result is NOT clamped at zero. A listing below the issue price is a
//     real loss and has to be visible; flooring it here would report a genuine
//     loss as "no profit". PoolMath.category then shares a pooled loss evenly
//     across applicants exactly as it shares a profit.
function rowGain(status, sellPrice, issuePrice, shares) {
  if (status !== 'allotted') return 0;
  var sp = parseFloat(sellPrice)  || 0;
  var ip = parseFloat(issuePrice) || 0;
  var sh = parseInt(shares, 10)   || 0;
  if (sp <= 0 || ip <= 0 || sh <= 0) return 0;
  return Math.round((sp - ip) * sh);
}
window.rowGain = rowGain;

// Parse allotment results pasted from a registrar, so the admin stops typing
// every row by hand on listing day.
//
// One row per line: the PAN somewhere in the line, and the share count. Any of
// comma / tab / semicolon / pipe / whitespace separates them, since what comes
// off a registrar site or a spreadsheet varies. Lines without a PAN-shaped
// token (5 letters, 4 digits, 1 letter) are ignored, which drops headers and
// blurb without the admin having to clean the text up first. A missing or zero
// share count means "not allotted" — that is the registrar's own convention.
//
// Returns { rows: [{ pan, shares }], skipped: [line] } and never throws; the
// caller previews it before anything is written.
function parseAllotmentPaste(text) {
  var PAN_RE = /\b([A-Z]{5}[0-9]{4}[A-Z])\b/i;
  var rows = [], skipped = [], seen = {};
  String(text || '').split(/\r?\n/).forEach(function(line) {
    var raw = line.trim();
    if (!raw) return;
    var m = raw.match(PAN_RE);
    if (!m) { skipped.push(raw); return; }
    var pan = m[1].toUpperCase();
    // Share count. Strip thousands separators first (1,200 is one number, not
    // two), then prefer a number AFTER the PAN — registrar rows read
    // "<name> <PAN> <shares>", and a leading serial number or date would
    // otherwise win. Fall back to a number before the PAN.
    var norm = function(s) { return s.replace(/(\d),(?=\d\d\d\b)/g, '$1').replace(/[,\t;|]/g, ' '); };
    var after  = norm(raw.slice(m.index + m[1].length)).match(/\d+/);
    var before = norm(raw.slice(0, m.index)).match(/\d+/);
    var num = after || before;
    var shares = num ? parseInt(num[0], 10) : 0;
    if (isNaN(shares) || shares < 0) shares = 0;
    if (seen[pan]) { skipped.push(raw); return; }   // first mention wins
    seen[pan] = true;
    rows.push({ pan: pan, shares: shares });
  });
  return { rows: rows, skipped: skipped };
}
window.parseAllotmentPaste = parseAllotmentPaste;

// Parse IPO details pasted from an IPO listing page (or typed in a chat), so
// the admin reviews a pre-filled form instead of typing every field.
//
// The text is read as "label  value" lines -- "Price Band ₹475 to ₹500 per
// share", "Lot Size 30 Shares", "IPO Close Date Fri, Nov 24, 2023" -- with the
// value allowed on the following line, since copying a web table often splits
// them. Unrecognised lines are ignored. Never throws.
//
// Returns { fields, found }: fields holds only what was recognised, keyed like
// the New IPO form ({ name, type, price, lotSize, openDate, closeDate,
// allotDate, listDate }, dates as YYYY-MM-DD), and found lists those keys.
var IPO_MONTHS = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };
// Every date mentioned in a string, in order, as YYYY-MM-DD. Understands
// "Nov 24, 2023", "24 November 2023", "24-11-2023" / "24/11/2023" (day first,
// the Indian convention) and "2023-11-24". A day+month without a year
// ("22 to 24 Nov, 2023") borrows the year from the next date that has one.
function ipoDatesIn(text) {
  var str = String(text || ''), hits = [];
  var MON = '(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\\.?';
  var push = function(idx, len, y, m, d) {
    y = y ? +y : null; m = +m; d = +d;
    if (y != null && y < 100) y += 2000;
    if (!(m >= 1 && m <= 12 && d >= 1 && d <= 31)) return;
    hits.push({ idx: idx, end: idx + len, y: y, m: m, d: d });
  };
  var m, re;
  re = /\b(\d{4})-(\d{1,2})-(\d{1,2})\b/g;
  while ((m = re.exec(str))) push(m.index, m[0].length, m[1], m[2], m[3]);
  re = /\b(\d{1,2})[\/.-](\d{1,2})[\/.-](\d{2}|\d{4})\b/g;
  while ((m = re.exec(str))) push(m.index, m[0].length, m[3], m[2], m[1]);
  re = new RegExp('\\b' + MON + '\\s+(\\d{1,2})(?!\\d)(?:st|nd|rd|th)?(?:\\s*,?\\s*(\\d{4}))?', 'gi');
  while ((m = re.exec(str))) push(m.index, m[0].length, m[3], IPO_MONTHS[m[1].toLowerCase()], m[2]);
  re = new RegExp('\\b(\\d{1,2})(?:st|nd|rd|th)?[\\s-]+' + MON + '(?:[\\s,-]+(\\d{4}))?', 'gi');
  while ((m = re.exec(str))) push(m.index, m[0].length, m[3], IPO_MONTHS[m[2].toLowerCase()], m[1]);
  // "22 to 24 Nov, 2023": the first day has no month of its own.
  re = new RegExp('\\b(\\d{1,2})\\s*(?:to|-|–|—)\\s*(\\d{1,2})\\s+' + MON + '(?:[\\s,-]+(\\d{4}))?', 'gi');
  while ((m = re.exec(str))) push(m.index, m[1].length, m[4], IPO_MONTHS[m[3].toLowerCase()], m[1]);
  hits.sort(function(a, b) { return a.idx - b.idx; });
  // "24 Nov 2023" is seen by both the day-first and month-first patterns;
  // keep the earliest hit and drop any that start inside it.
  var out = [], lastEnd = -1;
  hits.forEach(function(h) {
    if (h.idx < lastEnd) return;
    lastEnd = h.end;
    out.push(h);
  });
  for (var i = out.length - 1, yr = null; i >= 0; i--) {
    if (out[i].y != null) yr = out[i].y; else out[i].y = yr;
  }
  return out.filter(function(h) { return h.y != null; }).map(function(h) {
    var ds = h.y + '-' + String(h.m).padStart(2, '0') + '-' + String(h.d).padStart(2, '0');
    var d = parseLocalDate(ds);
    return d && localDateStr(d) === ds ? ds : null;
  }).filter(Boolean);
}
// "₹475 to ₹500 per share" -> 500 (the upper band is the cut-off price an
// application is made at); "Rs 100, lot size 1200" -> 100.
function ipoPriceIn(val) {
  var v = String(val || '').replace(/(\d),(?=\d)/g, '$1');
  var first = /\d+(\.\d+)?/.exec(v);
  if (!first) return null;
  var range = /^(\d+(?:\.\d+)?)\s*(?:to|-|–|—)\s*(?:₹|rs\.?|inr)?\s*(\d+(?:\.\d+)?)/i.exec(v.slice(first.index));
  var n = range ? Math.max(parseFloat(range[1]), parseFloat(range[2])) : parseFloat(first[0]);
  return n > 0 ? n : null;
}
function parseIpoPaste(text) {
  var fields = {};
  var lines = String(text || '').split(/\r?\n/).map(function(l) { return l.replace(/\s+/g, ' ').trim(); }).filter(Boolean);
  // Value for a label matched on line i: the rest of that line, else the next line.
  var valueOf = function(i, m) {
    var rest = lines[i].slice(m.index + m[0].length).replace(/^[\s:–—-]+/, '').trim();
    return rest || lines[i + 1] || '';
  };
  var set = function(k, v) { if (fields[k] == null && v != null && v !== '' && !(typeof v === 'number' && isNaN(v))) fields[k] = v; };
  var LABELS = [
    ['range', /^(ipo date|issue period|bidding dates?|subscription (period|dates?)|offer period)\b/i],
    ['open',  /^(ipo |issue |bid(ding)? |offer )?open(s|ing)?( date| on)?\b/i],
    ['close', /^(ipo |issue |bid(ding)? |offer )?clos(e|es|ing)( date| on)?\b/i],
    ['allot', /^(tentative |basis of |finali[sz]ation of basis of )?allotment( date| status)?\b/i],
    ['list',  /^(tentative |ipo |expected )?listing date\b/i],
    ['price', /^(ipo |issue |final |cut[- ]?off )?price( band| range)?\b/i],
    ['lot',   /^(market |bid |minimum )?lot( size)?\b/i],
    ['board', /^(listing at|listing on|listed on|exchanges?|issue type|ipo type|segment)\b/i],
  ];
  lines.forEach(function(line, i) {
    for (var k = 0; k < LABELS.length; k++) {
      var m = LABELS[k][1].exec(line);
      if (!m) continue;
      var key = LABELS[k][0], val = valueOf(i, m), dates;
      if (key === 'range') {
        dates = ipoDatesIn(val);
        if (dates.length >= 2) { set('openDate', dates[0]); set('closeDate', dates[1]); }
      } else if (key === 'open' || key === 'close' || key === 'allot' || key === 'list') {
        dates = ipoDatesIn(val);
        if (dates.length) set(key + 'Date', dates[0]);
      } else if (key === 'price') {
        set('price', ipoPriceIn(val));
      } else if (key === 'lot') {
        var lm = val.replace(/(\d),(?=\d)/g, '$1').match(/\d+/);
        if (lm) set('lotSize', parseInt(lm[0], 10));
      } else if (key === 'board') {
        if (/\bsme\b|emerge/i.test(val)) set('type', 'SME');
        else if (/\b(bse|nse)\b|mainboard|main board/i.test(val)) set('type', 'Mainboard');
      }
      return;
    }
  });
  // Free-form text ("issue price Rs 100, lot size 1200, closes on 14-11-2026"):
  // for anything still missing, look for the label anywhere and read what follows.
  var all = lines.join('\n');
  var after = function(re) { var m = re.exec(all); return m ? all.slice(m.index + m[0].length, m.index + m[0].length + 48).split('\n')[0] : null; };
  var v;
  if (fields.price == null && (v = after(/\b(issue |ipo |final |cut[- ]?off )?price( band| range)?\b/i))) {
    set('price', ipoPriceIn(v));
  }
  if (fields.lotSize == null && (v = after(/\b(market |bid |minimum )?lot( size)?\b/i))) {
    var ln = v.replace(/(\d),(?=\d)/g, '$1').match(/\d+/);
    if (ln) set('lotSize', parseInt(ln[0], 10));
  }
  [['openDate', /\bopen(s|ing)?( date| on)?\b/i], ['closeDate', /\bclos(e|es|ing)( date| on)?\b/i],
   ['allotDate', /\ballotment( date)?\b/i], ['listDate', /\blisting( date| on)?\b/i]].forEach(function(p) {
    if (fields[p[0]] != null) return;
    var d = ipoDatesIn(after(p[1]) || '');
    if (d.length) set(p[0], d[0]);
  });
  // Board, if no labelled line settled it.
  if (fields.type == null && /\b(nse|bse)\s+sme\b|nse\s+emerge|\bsme\s+ipo\b/i.test(lines.join('\n'))) fields.type = 'SME';
  // Name: the first "<Company> IPO" heading.
  for (var i = 0; i < lines.length && fields.name == null; i++) {
    var nm = /^(.{2,80}?)\s+IPO\b/i.exec(lines[i]);
    if (nm && !/^(about|the|upcoming|current|latest|sme|mainboard|apply|what|how|is)\b/i.test(nm[1]) && !LABELS.some(function(l) { return l[1].test(lines[i]); })) {
      fields.name = nm[1].trim();
    }
  }
  return { fields: fields, found: Object.keys(fields) };
}
window.parseIpoPaste = parseIpoPaste;
window.ipoDatesIn = ipoDatesIn;

// Price of one lot = lot size × cut-off price. Derived in the db layer rather
// than in the form, because the form forgetting to send it is exactly how
// lot_value stayed NULL on every IPO and left the dashboard reporting a total
// investment of ₹0 and 0% ROI. Mirrors the fallback buildApplyMessage uses.
function deriveLotValue(lotSize, bandHigh) {
  var ls = parseFloat(lotSize)  || 0;
  var bh = parseFloat(bandHigh) || 0;
  return ls > 0 && bh > 0 ? Math.round(ls * bh) : null;
}
window.deriveLotValue = deriveLotValue;

// ── Shared pool math (single source of truth for profit distribution) ─────────
// Every screen that splits profit — dashboard KPIs, charts, the Profit Pool
// screen and the Settlement ledger — goes through PoolMath so the numbers
// always agree. Net profit is split equally per PAN applied; the rounding
// remainder is distributed one rupee at a time so member shares sum EXACTLY
// to the category's net profit (no unallocated/over-allocated paise).
var PoolMath = {
  // Base math for one category's allotments (same IPO, same category).
  //
  // `gross` counts ONLY allotted rows — an application that got nothing cannot
  // contribute profit. `total` deliberately counts EVERY applicant, allotted or
  // not: pooling exists so the winners' profit is split across everyone who
  // applied. That asymmetry is the point of the pool, not a bug.
  // bonusRate is optional (defaults to 0, i.e. today's behaviour exactly) —
  // an admin-set % kept personally by whoever was allotted, on top of their
  // normal equal pool share. See the "afterTax"/"bonusTotal" comment below.
  category: function(catAllots, stcgRate, brokerageAmt, bonusRate) {
    var gross     = catAllots.reduce(function(s, a){
      return a.status === 'allotted' ? s + (a.gain || 0) : s;
    }, 0);
    // No tax on a loss-making pool.
    var stcgAmt   = gross > 0 ? Math.round(gross * stcgRate / 100) : 0;
    var afterTax  = gross - stcgAmt;
    // The allotted-PAN bonus is carved out of the AGGREGATE after-tax amount
    // (not recomputed per PAN from scratch) so bonusRate=0 reproduces today's
    // net to the rupee, with zero rounding drift. panBonuses below then
    // divides bonusTotal back among allotted PANs pro-rata by their own gain
    // -- the same "distribute a shared total by individual contribution"
    // technique brokerageByCategory already uses, just one level deeper.
    // Guarded on afterTax > 0, so a loss-making category never carves out a
    // bonus -- the allotted-PAN bonus is profit-only by construction.
    var bonusTotal = (bonusRate > 0 && afterTax > 0) ? Math.round(afterTax * bonusRate / 100) : 0;
    // A LOSS is distributed exactly like a profit: split evenly across every
    // applicant (see perPan/remainder below), same as a positive net. Nobody
    // gets an extra bonus cut out of it (bonusTotal is already 0 whenever
    // afterTax <= 0, see above) -- only the equal split applies to a loss.
    var net       = afterTax - bonusTotal - brokerageAmt;
    var total     = catAllots.length;
    var perPan    = total > 0 ? Math.floor(net / total) : 0;
    var remainder = net - perPan * total;   // integer rupees, 0 .. total-1
    var allotted  = catAllots.filter(function(a){ return a.status === 'allotted'; }).length;
    return { gross: gross, stcgAmt: stcgAmt, afterTax: afterTax, bonusTotal: bonusTotal,
             net: net, total: total, perPan: perPan, remainder: remainder, allotted: allotted };
  },

  // Amount per PAN with the remainder distributed deterministically:
  // the first `remainder` PANs (sorted by id) each get one extra rupee.
  panAmounts: function(catAllots, stcgRate, brokerageAmt, bonusRate) {
    var m = this.category(catAllots, stcgRate, brokerageAmt, bonusRate);
    var sorted = catAllots.slice().sort(function(a, b){ return cmpId(a.id, b.id); });
    var out = {};
    for (var i = 0; i < sorted.length; i++) {
      out[sorted[i].id] = m.perPan + (i < m.remainder ? 1 : 0);
    }
    return out;
  },

  // Aggregate per-PAN amounts by member. panToMember(panId) -> memberId | null.
  // Returns { [memberId]: { pans, share } } where the shares sum to net.
  // This is the equal POOL share only — it does NOT include a PAN's personal
  // allotted-PAN bonus; see panBonuses/memberBonuses for that, added on top.
  memberShares: function(catAllots, stcgRate, brokerageAmt, panToMember, bonusRate) {
    var amounts = this.panAmounts(catAllots, stcgRate, brokerageAmt, bonusRate);
    var shares = {};
    catAllots.forEach(function(a) {
      var mid = panToMember(a.pan);
      if (mid == null) return;
      if (!shares[mid]) shares[mid] = { pans: 0, share: 0 };
      shares[mid].pans++;
      shares[mid].share += (amounts[a.id] || 0);
    });
    return shares;
  },

  // Each ALLOTTED PAN's personal share of the category's bonusTotal, pro-rata
  // by their own gain -- someone whose gain was twice another's gets twice the
  // bonus. The last (by id, for determinism) allotted PAN absorbs the
  // rounding remainder, same pattern as brokerageByCategory. Non-allotted
  // PANs, and PANs with a zero/negative gain, get 0 -- there is nothing of
  // theirs to reward.
  panBonuses: function(catAllots, stcgRate, brokerageAmt, bonusRate) {
    var m = this.category(catAllots, stcgRate, brokerageAmt, bonusRate);
    var out = {};
    catAllots.forEach(function(a){ out[a.id] = 0; });
    if (m.bonusTotal <= 0 || m.gross <= 0) return out;
    var eligible = catAllots.filter(function(a){ return a.status === 'allotted' && (a.gain || 0) > 0; });
    if (!eligible.length) return out;
    // Weight by positive gains only (matching panSolo): when a category has
    // both winning and losing allotted PANs, dividing by net m.gross would
    // exceed 100% across earlier winners and push the last winner negative.
    var positiveGross = eligible.reduce(function(s, a){ return s + (a.gain || 0); }, 0);
    if (positiveGross <= 0) return out;
    var sorted = eligible.slice().sort(function(a, b){ return cmpId(a.id, b.id); });
    var assigned = 0;
    sorted.forEach(function(a, i) {
      var share = (i === sorted.length - 1)
        ? m.bonusTotal - assigned
        : Math.round(m.bonusTotal * (a.gain || 0) / positiveGross);
      out[a.id] = share;
      assigned += share;
    });
    return out;
  },

  // What each PAN would have kept WITHOUT pooling -- i.e. if the profit had
  // never been split evenly and everyone had just kept their own allotment
  // luck. A non-allotted PAN gets 0 (ASBA refunds an unallotted application,
  // no gain no loss).
  //
  // Two different deductions, two different bases, deliberately NOT lumped
  // together:
  //  - Brokerage is a flat cost of having sold at all, not a tax on the
  //    profit -- split EQUALLY across every ALLOTTED PAN (gain or loss),
  //    same as the pooled model implicitly does (category() subtracts it
  //    from `net`, which is then divided evenly across every applicant).
  //  - STCG only applies to the PANs that actually profited, pro-rata by
  //    their own gain (same "distribute a shared cost proportionally"
  //    technique panBonuses/brokerageByCategory already use) -- no tax on a
  //    loss, matching the category-level rule.
  //
  // STCG here is computed on the POSITIVE gains only (each solo PAN taxed on
  // its own gain alone), NOT on category.gross like the pooled calc, which
  // nets a loss against other PANs' gains before taxing the remainder --
  // that netting is itself a real benefit of pooling (family-level
  // aggregation), one an actual separate taxpayer going solo couldn't claim
  // against someone else's loss. So the two totals only match exactly when a
  // category has no mixed gains-and-losses; otherwise pooled comes out
  // higher by exactly that tax saving -- which is real, and fine to show as
  // part of "the value of pooling," not a bug to paper over.
  panSolo: function(catAllots, stcgRate, brokerageAmt) {
    var out = {};
    catAllots.forEach(function(a) { out[a.id] = a.status === 'allotted' ? (a.gain || 0) : 0; });
    var allotted = catAllots.filter(function(a){ return a.status === 'allotted'; });
    if (!allotted.length) return out;

    var brok = brokerageAmt || 0;
    if (brok > 0) {
      var sortedAllotted = allotted.slice().sort(function(a, b){ return cmpId(a.id, b.id); });
      var brokAssigned = 0;
      sortedAllotted.forEach(function(a, i) {
        var share = (i === sortedAllotted.length - 1)
          ? brok - brokAssigned
          : Math.round(brok / sortedAllotted.length);
        out[a.id] -= share;
        brokAssigned += share;
      });
    }

    var eligible = allotted.filter(function(a){ return (a.gain || 0) > 0; });
    if (eligible.length) {
      var positiveGross = eligible.reduce(function(s, a){ return s + a.gain; }, 0);
      var stcgAmt = Math.round(positiveGross * stcgRate / 100);
      var sortedEligible = eligible.slice().sort(function(a, b){ return cmpId(a.id, b.id); });
      var stcgAssigned = 0;
      sortedEligible.forEach(function(a, i) {
        var ded = (i === sortedEligible.length - 1)
          ? stcgAmt - stcgAssigned
          : Math.round(stcgAmt * a.gain / positiveGross);
        out[a.id] -= ded;
        stcgAssigned += ded;
      });
    }
    return out;
  },

  // Aggregate panBonuses by member -- the personal bonus a member should
  // receive ON TOP OF their memberShares pool share (added, never substituted).
  memberBonuses: function(catAllots, stcgRate, brokerageAmt, bonusRate, panToMember) {
    var amounts = this.panBonuses(catAllots, stcgRate, brokerageAmt, bonusRate);
    var out = {};
    catAllots.forEach(function(a) {
      var mid = panToMember(a.pan);
      if (mid == null) return;
      out[mid] = (out[mid] || 0) + (amounts[a.id] || 0);
    });
    return out;
  },

  // ── SME lot-cap split ──────────────────────────────────────────────────────
  // SME IPOs pool differently from Mainboard. Each PAN is opted-IN (default) or
  // opted-OUT of lot-based pooling. ONE rule covers every category: profit from
  // an allotment in category C is split across the opted-in pool by
  //   weight = min(PAN's lots applied, C's lot cap)
  // where the cap reflects how much that category's applicants committed:
  //   • Retail (Individual): cap = Retail lots  → everyone caps to it → PER HEAD
  //   • sHNI:                cap = sHNI lots     → Retail < sHNI = bHNI
  //   • bHNI:                cap = ∞ (uncapped)  → PER LOT (full lots applied)
  // Opted-OUT PANs take only the equal share of THEIR OWN category (₹0 if that
  // category was not allotted), carved out first. sHNI now shares the same
  // combined opted-in pool as Retail/bHNI.
  // Returns { [allotmentId]: poolShare } summing to the SME IPO's total net.
  // (The allotted-PAN bonus is unchanged and added on top via panBonuses.)
  // `ratesFor(cat)` -> {stcg,brok,bonus}; `optOut(panId)` -> bool; `capFor(cat)`
  // -> the lot cap for that category (Infinity = uncapped); each row has `.lots`.
  smeShares: function(ipoAllots, ratesFor, optOut, capFor) {
    var out = {};
    ipoAllots.forEach(function(a){ out[a.id] = 0; });

    // Integer-exact distribution of `total` (any sign) across `rows` by
    // weightFn; the first rows (by id) absorb the rounding remainder.
    function distribute(rows, total, weightFn, totalWeight) {
      if (totalWeight <= 0 || !rows.length) return;
      var sorted = rows.slice().sort(function(x, y){ return cmpId(x.id, y.id); });
      var assigned = 0, parts = [];
      sorted.forEach(function(a){ var s = Math.floor(total * weightFn(a) / totalWeight); parts.push(s); assigned += s; });
      var rem = total - assigned;   // 0 .. rows-1 for any sign of total
      for (var i = 0; i < sorted.length; i++) out[sorted[i].id] += parts[i] + (i < rem ? 1 : 0);
    }
    function equalOwn(rows, total) { distribute(rows, total, function(){ return 1; }, rows.length); }

    var byCat = {};
    ipoAllots.forEach(function(a){ (byCat[a.category] = byCat[a.category] || []).push(a); });

    // All SME categories share one combined opted-in pool.
    var CATS = ['Retail', 'SME', 'sHNI', 'bHNI'];
    var optedIn = ipoAllots.filter(function(a){ return CATS.indexOf(a.category) >= 0 && !optOut(a.pan); });

    CATS.forEach(function(cat) {
      var rows = byCat[cat];
      if (!rows || !rows.length) return;
      var r = ratesFor(cat);
      var P = PoolMath.category(rows, r.stcg, r.brok, r.bonus).net;

      // A loss (or break-even) is split equally among this category's own
      // applicants, never pooled by lots across categories.
      if (P <= 0) { equalOwn(rows, P); return; }
      var N = rows.length;

      // 1) Opted-out PANs take the plain equal share of their OWN category.
      var carved = 0;
      var per = Math.floor(P / N);
      rows.forEach(function(a){ if (optOut(a.pan)) { out[a.id] += per; carved += per; } });

      // 2) The remainder goes to the combined opted-in pool, weighted by
      //    min(lots, cap) for THIS category.
      var remaining = P - carved;
      if (!optedIn.length) { equalOwn(rows, remaining); return; }   // everyone opted out
      var cap = capFor ? capFor(cat) : Infinity;
      var w = function(a) { var l = a.lots || 1; return (cap === Infinity) ? l : Math.min(l, cap); };
      var tw = optedIn.reduce(function(s, a){ return s + w(a); }, 0);
      distribute(optedIn, remaining, w, tw);
    });

    return out;
  },
};
window.PoolMath = PoolMath;
// groupNetProfit is exported below, once it is defined.

// Rate resolution used by EVERY profit aggregate. Once a pool is finalized it
// carries the STCG/brokerage rates used at that moment, so the dashboard, ledger
// and leaderboard must all price a pool's profit with those captured rates.
// Unfinalized pools (no row / null rates) fall back to the current local
// settings, matching the Profit Pool screen's pre-finalize preview.
function ratesForIpo(ipoId) {
  var pool = _poolByIpo[ipoId] || _pools.find(function(p){ return p.ipo === ipoId; });
  return {
    stcg:  pool && pool.stcgRate  != null ? pool.stcgRate  : poolSetting('stcg'),
    brok:  pool && pool.brokerage != null ? pool.brokerage : poolSetting('brokerage'),
    bonus: pool && pool.bonusRate != null ? pool.bonusRate : poolSetting('allotBonus'),
  };
}

// Pool-wide settings (migration 019's pool_settings row). They used to live
// only in each browser's localStorage, so two admin devices could show
// different profit for the same un-finalized IPO. Resolution order: the
// shared database value, then this device's old local value (so nothing
// shifts before an admin first saves Settings), then the default.
// STCG defaults to 20%: Budget 2024 raised it from 15% for listed equity
// sold on or after 23 Jul 2024.
var SETTING_DEFAULTS = { stcg: 20, brokerage: 0, allotBonus: 0, idleRate: 2.5 };
var SETTING_COLUMNS  = { stcg: 'stcg_rate', brokerage: 'brokerage', allotBonus: 'bonus_rate', idleRate: 'idle_rate' };
var SETTINGS_CACHE_KEY = 'ipopool_pool_settings';
var _poolSettings = (function() {
  try {
    var raw = localStorage.getItem(SETTINGS_CACHE_KEY);
    return raw ? JSON.parse(raw) : {};
  } catch (e) { return {}; }
})();
var _poolSettingsLoaded = false;
setExtraHolidays(extraHolidaysText());
function poolSetting(key) {
  var v = _poolSettings[SETTING_COLUMNS[key]];
  if (v != null && !isNaN(parseFloat(v))) return parseFloat(v);
  var local = null;
  try { local = localStorage.getItem(key); } catch (e) {}
  if (local != null && local !== '' && !isNaN(parseFloat(local))) return parseFloat(local);
  return SETTING_DEFAULTS[key];
}
window.poolSetting = poolSetting;
async function loadPoolSettings() {
  // Optional: a database without migration 019 just keeps the local values.
  try {
    var res = await window.sb.from('pool_settings').select('*').eq('id', 1);
    if (!res.error && res.data && res.data[0]) {
      _poolSettings = res.data[0];
      _poolSettingsLoaded = true;
      try { localStorage.setItem(SETTINGS_CACHE_KEY, JSON.stringify(_poolSettings)); } catch (e) {}
    } else if (!res.error) {
      _poolSettings = {};
      _poolSettingsLoaded = true;
    }
  } catch (e) {}
  setExtraHolidays(extraHolidaysText());
}
// The admin's extra market holidays: the shared row (027), else this device's
// local copy, same resolution order as the numeric settings.
function extraHolidaysText() {
  if (_poolSettings.market_holidays != null) return String(_poolSettings.market_holidays);
  try { return localStorage.getItem('marketHolidays') || ''; } catch (e) { return ''; }
}
window.extraHolidaysText = extraHolidaysText;

// Brokerage is ONE flat charge per IPO — Settings calls it "flat amount
// deducted per IPO sell" — but profit is pooled per category. The flat amount
// used to be handed to every category in full, so a Mainboard IPO with Retail,
// sHNI and bHNI paid it three times over.
//
// Splitting it pro-rata by each category's gross deducts it exactly once,
// whatever the category count, and charges it where the money actually was.
// The parts sum EXACTLY to the flat amount: the last category absorbs the
// rounding, the same technique panAmounts uses for per-PAN remainders.
function brokerageByCategory(ipoId, brokerageAmt) {
  var brok  = Number(brokerageAmt) || 0;
  var gross = {};
  (_allotsByIpo[ipoId] || []).forEach(function(a) {
    if (gross[a.category] == null) gross[a.category] = 0;
    if (a.status === 'allotted') gross[a.category] += (a.gain || 0);
  });

  var cats = Object.keys(gross);
  var out  = {};
  if (!cats.length) return out;

  // Only categories that actually made money can carry a share of the charge.
  // If none did, spread it evenly — every net floors at 0 either way.
  var basis = cats.filter(function(c){ return gross[c] > 0; });
  if (!basis.length) basis = cats;

  var totalGross = basis.reduce(function(s, c){ return s + Math.max(0, gross[c]); }, 0);
  var assigned   = 0;
  basis.forEach(function(c, i) {
    var share = (i === basis.length - 1)
      ? brok - assigned
      : (totalGross > 0 ? Math.round(brok * gross[c] / totalGross)
                        : Math.floor(brok / basis.length));
    out[c]   = share;
    assigned += share;
  });
  cats.forEach(function(c){ if (out[c] == null) out[c] = 0; });
  return out;
}

// Rates to price ONE category of one IPO: that IPO's STCG rate, plus this
// category's share of its single flat brokerage charge. Every per-category
// PoolMath call should resolve its rates through here rather than passing the
// raw flat brokerage, which is what caused the multiple-charge bug.
//
// bonus (the allotted-PAN bonus %) is passed through unchanged, not split like
// brokerage: it is a PERCENTAGE applied to each category's own after-tax
// gross, not a flat rupee amount shared across categories, so there is
// nothing to divide.
function ratesForCategory(ipoId, category) {
  var r = ratesForIpo(ipoId);
  return { stcg: r.stcg, brok: brokerageByCategory(ipoId, r.brok)[category] || 0, bonus: r.bonus };
}

// Compute combined summary & per-allotment shares for ONE category across all
// IPOs linked in a Combo Pool (`ipo_combos`). Each IPO computes its own tax,
// bonus and sell brokerage first (an IPO with 0 allotments in the category pays
// ₹0 sell brokerage), then the combined net is split equally across every
// application in that category across all linked IPOs.
function comboCategorySummary(combo, category) {
  var peerIds = (combo && combo.ipoIds) ? combo.ipoIds.slice() : [];
  var totalNet = 0, totalGross = 0, totalStcg = 0, totalBrok = 0, totalBonus = 0, totalCapital = 0;
  var allApps = [];
  var perIpo = [];
  peerIds.forEach(function(pid) {
    var catAllots = (_allotsByIpo[pid] || []).filter(function(a){ return a.category === category; });
    var cr = ratesForCategory(pid, category);
    var allottedCnt = catAllots.filter(function(a){ return a.status === 'allotted'; }).length;
    var effBrok = allottedCnt > 0 ? cr.brok : 0;
    var m = PoolMath.category(catAllots, cr.stcg, effBrok, cr.bonus);
    var pidIpo = _ipoById[pid];
    var pidLotVal = (pidIpo && pidIpo.lotValue)
      ? pidIpo.lotValue
      : (pidIpo && pidIpo.lotSize && pidIpo.bandHigh ? Math.round(pidIpo.lotSize * pidIpo.bandHigh) : 0);
    var pidCapital = catAllots.reduce(function(s, a){ return s + pidLotVal * (a.lots || 1); }, 0);
    totalNet     += m.net;
    totalGross   += m.gross;
    totalStcg    += m.stcgAmt;
    totalBrok    += effBrok;
    totalBonus   += m.bonusTotal;
    totalCapital += pidCapital;
    perIpo.push({ ipoId: pid, applied: catAllots.length, allotted: allottedCnt, capital: pidCapital, gross: m.gross, net: m.net, bonus: m.bonusTotal, stcg: m.stcgAmt, brok: effBrok });
    catAllots.forEach(function(a){ allApps.push(a); });
  });
  var totalApps = allApps.length;
  var totalAllotted = perIpo.reduce(function(s, x){ return s + x.allotted; }, 0);
  var perApp = totalApps > 0 ? Math.floor(totalNet / totalApps) : 0;
  var avgCapital = (totalApps > 0 && totalCapital > 0) ? Math.round(totalCapital / totalApps) : 0;
  var perLakh = totalCapital > 0 ? Math.round((totalNet / totalCapital) * 100000) : null;
  var rem = totalNet - perApp * totalApps;
  var sorted = allApps.slice().sort(function(a, b){ return cmpId(a.id, b.id); });
  var amountsByAllotId = {};
  for (var i = 0; i < sorted.length; i++) {
    amountsByAllotId[sorted[i].id] = perApp + (i < rem ? 1 : 0);
  }
  return {
    category: category,
    totalNet: totalNet,
    totalGross: totalGross,
    totalStcg: totalStcg,
    totalBrok: totalBrok,
    totalBonus: totalBonus,
    totalCapital: totalCapital,
    avgCapital: avgCapital,
    perLakh: perLakh,
    totalApps: totalApps,
    totalAllotted: totalAllotted,
    perApp: perApp,
    remainder: rem,
    perIpo: perIpo,
    amountsByAllotId: amountsByAllotId,
  };
}
window.comboCategorySummary = comboCategorySummary;

// Recomputes exactly what Finalize payouts (screens-pool.jsx) would write for
// one IPO right now: family-level settlement rows (rows), the per-PAN
// breakdown (panRows, migration 011's settlement_pans table), and the rates
// used. Extracted here, rather than duplicated in screens-pool.jsx, so the
// live Finalize button and backfillSettlementBreakdown() below (which
// re-finalizes every historical IPO to fill in settlement_pans rows that
// predate migration 011, or a finalize that ran before panRows existed) can
// never compute this differently.
function buildFinalizePayload(ipoId) {
  var ipo        = _ipoById[ipoId];
  var ipoAllots  = allotsOfIpo(ipoId);
  var r0 = ratesForIpo(ipoId);

  // SME-aware pool share (combined lot/head for SME, per-category equal for
  // Mainboard) plus the per-category allotted-PAN bonus on top.
  var pool  = ipoPoolAmounts(ipo, ipoAllots);
  var bonus = ipoBonusAmounts(ipo, ipoAllots);

  // panRows: one row per RECEIVING PAN per category, funding-aware — the pool
  // share a PAN actually RECEIVES (its own slice as a funder of any application
  // it backed, its own application included) plus the allotted-PAN bonus it
  // keeps as holder. Summed per member these reconcile with `rows` (and the
  // settlement ledger), so the member portal's per-PAN breakdown and cashflows
  // match the family total even when a funding group redistributes a share.
  var panAgg = {};
  var panBump = function(panId, cat) {
    var k = panId + '|' + cat;
    if (!panAgg[k]) panAgg[k] = { panId: panId, category: cat, poolShare: 0, bonusAmount: 0 };
    return panAgg[k];
  };
  ipoAllots.forEach(function(a) {
    var hp = _panById[a.pan];
    if (!hp) return;
    var b = bonus[a.id] || 0;
    if (b) panBump(a.pan, a.category).bonusAmount += b;        // bonus → holder PAN
    contributorSlices(a, pool[a.id] || 0, hp.member).forEach(function(s) {
      var pid = s.pan || a.pan;
      if (s.amount) panBump(pid, a.category).poolShare += s.amount;   // slice → funder PAN
    });
  });
  var panRows = Object.keys(panAgg).map(function(k) {
    var r = panAgg[k];
    return { panId: r.panId, category: r.category, poolShare: Math.round(r.poolShare), bonusAmount: Math.round(r.bonusAmount) };
  }).filter(function(r){ return r.poolShare !== 0 || r.bonusAmount !== 0; });

  // rows: bonus goes to the PAN holder; the pool share is split among the
  // application's funding group (holder always included). Aggregated by
  // (member, category) so backers get their own settlement rows.
  var agg = {};
  var bump = function(mid, cat) {
    var k = mid + '|' + cat;
    // panSet collects the DISTINCT PANs that make up this (member, category)
    // payout -- the member's own allotted PAN AND any PAN of theirs that funded
    // another member's application. Counting only the holder's PAN undercounted
    // a backer who is paid purely (or partly) through their funding PANs.
    if (!agg[k]) agg[k] = { memberId: mid, category: cat, panSet: {}, amount: 0, bonusAmount: 0 };
    return agg[k];
  };
  ipoAllots.forEach(function(a) {
    var hp = _panById[a.pan];
    if (!hp) return;
    var b = bonus[a.id] || 0;
    var holderCell = bump(hp.member, a.category);
    holderCell.panSet[a.pan] = true;         // the allotted PAN counts for the holder
    holderCell.amount      += b;             // bonus to the holder
    holderCell.bonusAmount += b;
    contributorSlices(a, pool[a.id] || 0, hp.member).forEach(function(s) {
      var cell = bump(s.memberId, a.category);
      cell.amount += s.amount;               // pool share to funders
      if (s.pan) cell.panSet[s.pan] = true;  // the funding PAN counts for its owner
    });
  });
  // A LOSS (amount < 0) still gets a row; only an exact ₹0 share is skipped.
  var rows = Object.keys(agg).map(function(k){ return agg[k]; })
    .filter(function(r){ return Math.round(r.amount) !== 0; })
    .map(function(r){ return { memberId: r.memberId, category: r.category, pans: Object.keys(r.panSet).length, amount: Math.round(r.amount), bonusAmount: Math.round(r.bonusAmount) }; });

  return { rows: rows, panRows: panRows, rates: { stcgRate: r0.stcg, brokerage: r0.brok, bonusRate: r0.bonus } };
}
window.buildFinalizePayload = buildFinalizePayload;

// Total REALISED profit across a set of allotments, grouped by (ipo,
// category) so STCG and brokerage are applied per category exactly as the
// pool screen does. Each group is priced with its own IPO's finalized rates
// via ratesForCategory.
//
// This is net + bonusTotal, not just net: the allotted-PAN bonus doesn't
// leave the family, it's just paid directly to whoever was allotted instead
// of flowing through the equal pool split. Summing only `net` here would
// make "Total Profit" silently shrink by every bonus paid out, understating
// what the family actually earned by the exact amount that went straight to
// allottees instead of through the pool.
function groupNetProfit(allots) {
  var groups = {};
  allots.forEach(function(a) {
    var key = a.ipo + '|' + a.category;
    (groups[key] = groups[key] || []).push(a);
  });
  return Object.keys(groups).reduce(function(sum, k) {
    var head = groups[k][0];
    var r = ratesForCategory(head.ipo, head.category);
    var combo = _comboByIpo[head.ipo];
    var inComboCat = !!(combo && (combo.categories || []).indexOf(head.category) !== -1);
    var hasAllot = groups[k].some(function(a){ return a.status === 'allotted'; });
    var effBrok = (inComboCat && !hasAllot) ? 0 : r.brok;
    var m = PoolMath.category(groups[k], r.stcg, effBrok, r.bonus);
    return sum + m.net + m.bonusTotal;
  }, 0);
}
window.groupNetProfit     = groupNetProfit;
window.ratesForIpo        = ratesForIpo;
window.ratesForCategory   = ratesForCategory;
window.brokerageByCategory = brokerageByCategory;

// ── Computed aggregates ───────────────────────────────────────────────────────

function computeKpis() {
  var allotted  = _allotments.filter(function(a){ return a.status === 'allotted'; });
  var totalNet   = groupNetProfit(_allotments);
  var grossProfit = allotted.reduce(function(s, a){ return s + (a.gain || 0); }, 0);
  // What the group must keep aside rather than distribute: STCG + brokerage
  // (plus any category whose charges wiped out its gain). It's exactly the gap
  // between gross gains and the distributable net.
  var taxSetAside = Math.max(0, grossProfit - totalNet);
  // Invested = capital actually deployed. Only allotted applications tie up money;
  // non-allotted ASBA applications are refunded, so they don't count. Uses the
  // row's own invest (shares x cut-off price) rather than a flat lot value, so
  // an HNI allotted 14 lots is not counted as one.
  var invested   = allotted.reduce(function(s, a){ return s + (a.invest || 0); }, 0);
  var pendingSettlements = _settlements.filter(function(s){ return s.status === 'Pending'; });
  // Counts are IPO-level, not PAN-level: an IPO counts as "applied" if any PAN
  // applied to it, and as "allotted" if at least one PAN got an allotment there.
  var appliedIpos  = new Set(_allotments.map(function(a){ return a.ipo; }));
  var allottedIpos = new Set(allotted.map(function(a){ return a.ipo; }));
  return {
    applied:       appliedIpos.size,
    applications:  _allotments.length,
    allotments:    allottedIpos.size,
    allotmentRows: allotted.length,
    allotRate:     appliedIpos.size > 0
                     ? +((allottedIpos.size / appliedIpos.size * 100).toFixed(1))
                     : 0,
    invested:      invested,
    profit:        totalNet,
    grossProfit:   grossProfit,
    taxSetAside:   taxSetAside,
    roi:           invested > 0 ? +((totalNet / invested) * 100).toFixed(1) : 0,
    pending:       pendingSettlements.length,
    pendingAmount: pendingSettlements.reduce(function(s, p){ return s + (p.amount || 0); }, 0),
  };
}

function computeCharts() {
  var MONTHS = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];

  // Per-IPO profit breakdown (every IPO the pool applied to, newest first --
  // relies on `_ipos` already being sorted that way; see sortIposByRecency()).
  // Net is summed per (ipo, category) via PoolMath so it matches the pool
  // screen and the settlement ledger exactly.
  var profitByIpo = _ipos
    .map(function(i) {
      var apps     = allotsOfIpo(i.id);
      var allotted = apps.filter(function(a){ return a.status === 'allotted'; });
      var gross    = allotted.reduce(function(s,a){ return s + a.gain; }, 0);
      return {
        id: i.id, name: i.name, short: i.short, type: i.type, status: i.status,
        applied: apps.length, allotted: allotted.length,
        gross: gross, net: groupNetProfit(apps),
        month: i.listDate || i.allotDate || i.close || i.open || null,
      };
    })
    .filter(function(p){ return p.applied > 0; });

  // Monthly profit trend: net profit bucketed by each IPO's listing month.
  // We emit a CONTIGUOUS run of the last 6 calendar months (zero-filling months
  // with no profit) so the chart always renders a real trend line instead of a
  // lone dot or an empty '—'. The window is anchored to the most recent month
  // that actually has profit, falling back to the current month when there's none.
  var byMonth = {};   // 'YYYY-MM' -> net profit
  profitByIpo.forEach(function(p) {
    if (!p.net || !p.month) return;
    byMonth[String(p.month).slice(0, 7)] = (byMonth[String(p.month).slice(0, 7)] || 0) + p.net;
  });
  var keys = Object.keys(byMonth).sort();
  var anchor = keys.length ? keys[keys.length - 1] : localDateStr().slice(0, 7);
  var anchorYear  = parseInt(anchor.slice(0, 4), 10);
  var anchorMonth = parseInt(anchor.slice(5, 7), 10) - 1;   // 0-based
  var monthlyProfit = [];
  for (var back = 5; back >= 0; back--) {
    var d   = new Date(anchorYear, anchorMonth - back, 1);
    var key = d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0');
    monthlyProfit.push({ m: MONTHS[d.getMonth()], v: byMonth[key] || 0 });
  }

  // SME vs Mainboard — split by the IPO's board, not the application's
  // category. Since SEBI's 1 Jul 2025 change SME applications are recorded as
  // Retail/sHNI/bHNI like Mainboard ones; only legacy rows still say 'SME', so
  // splitting on category counted every recent SME IPO's profit as Mainboard.
  // groupNetProfit groups per (IPO, category), so this split never cuts a group.
  var isSmeAllot = function(a) {
    var ipo = _ipoById[a.ipo];
    return ipo ? ipo.type === 'SME' : a.category === 'SME';
  };
  var smeNet  = groupNetProfit(_allotments.filter(isSmeAllot));
  var mainNet = groupNetProfit(_allotments.filter(function(a){ return !isSmeAllot(a); }));

  // Allotment history: last 6 IPOs the pool applied to, oldest → newest
  var allotHistory = profitByIpo.slice(0, 6).reverse().map(function(p) {
    return { m: p.short, applied: p.applied, allot: p.allotted };
  });

  return {
    monthlyProfit: monthlyProfit,
    smeVsMain:     { sme: smeNet, mainboard: mainNet },
    allotHistory:  allotHistory,
    profitByIpo:   profitByIpo,
  };
}

// Per-category breakdown (Retail / sHNI / bHNI / SME) across every IPO, for the
// dashboard's category charts and report. Same PoolMath net as everywhere else
// (grouped per ipo+category via groupNetProfit), so the category nets sum to the
// pool's total profit. Only categories with at least one application appear.
function computeCategoryStats() {
  var CATS = ['Retail', 'sHNI', 'bHNI', 'SME'];
  return CATS.map(function(cat) {
    var apps     = _allotments.filter(function(a){ return a.category === cat; });
    var allotted = apps.filter(function(a){ return a.status === 'allotted'; });
    var ipos     = new Set(apps.map(function(a){ return a.ipo; }));
    var gross    = allotted.reduce(function(s, a){ return s + (a.gain || 0); }, 0);
    var invested = allotted.reduce(function(s, a){ return s + (a.invest || 0); }, 0);
    var net = groupNetProfit(apps);
    return {
      cat:      cat,
      ipos:     ipos.size,
      applied:  apps.length,
      allotted: allotted.length,
      allotRate: apps.length > 0 ? +((allotted.length / apps.length) * 100).toFixed(1) : 0,
      gross:    gross,
      net:      net,
      invested: invested,
      roi:      invested > 0 ? +(((net) / invested) * 100).toFixed(1) : 0,
    };
  }).filter(function(c){ return c.applied > 0; });
}

// The per-category lot cap for an SME IPO's split (see PoolMath.smeShares).
// Retail/sHNI caps come from what the admin set on the IPO; when unset they are
// derived from what that category's (uniform) applicants actually applied — the
// smallest, so an over-applied outlier can't inflate it. bHNI is never capped.
function smeCapFor(ipo, ipoAllots) {
  function derive(cat) {
    var ls = ipoAllots.filter(function(a){ return a.category === cat; }).map(function(a){ return a.lots || 1; });
    return ls.length ? Math.min.apply(null, ls) : 1;
  }
  return function(cat) {
    if (cat === 'bHNI') return Infinity;
    if (cat === 'Retail') return (ipo && ipo.retailLots > 0) ? ipo.retailLots : derive('Retail');
    if (cat === 'sHNI')   return (ipo && ipo.shniLots   > 0) ? ipo.shniLots   : derive('sHNI');
    return 1;   // legacy single-'SME' category → per head
  };
}

// Per-allotment POOL share for a whole IPO (the equal/lot split, EXCLUDING the
// allotted-PAN bonus, which panBonuses adds on top). SME IPOs use the combined
// lot/head split honouring each PAN's opt-out; Mainboard uses the per-category
// equal split. Keyed by allotment id. One source of truth for the leaderboards,
// the member portfolio, the Profit Pool screen and the settlement ledger.
function ipoPoolAmounts(ipo, ipoAllots) {
  var combo = ipo && _comboByIpo[ipo.id];
  var comboCats = {};
  if (combo && Array.isArray(combo.categories)) {
    combo.categories.forEach(function(c){ comboCats[c] = true; });
  }
  var out = {};
  if (ipo && ipo.type === 'SME') {
    var smeOut = PoolMath.smeShares(
      ipoAllots,
      function(cat){ return ratesForCategory(ipo.id, cat); },
      function(panId){ var p = _panById[panId]; return !!(p && p.lotOptOut); },
      smeCapFor(ipo, ipoAllots)
    );
    Object.keys(smeOut).forEach(function(id){ out[id] = smeOut[id]; });
  } else {
    var cats = {};
    ipoAllots.forEach(function(a){
      if (comboCats[a.category]) return;
      (cats[a.category] = cats[a.category] || []).push(a);
    });
    Object.keys(cats).forEach(function(cat) {
      var r = ratesForCategory(ipo.id, cat);
      var amts = PoolMath.panAmounts(cats[cat], r.stcg, r.brok, r.bonus);
      Object.keys(amts).forEach(function(id){ out[id] = amts[id]; });
    });
  }
  if (combo && ipo) {
    Object.keys(comboCats).forEach(function(cat) {
      if (!ipoAllots.some(function(a){ return a.category === cat; })) return;
      var amts = comboCategorySummary(combo, cat).amountsByAllotId;
      ipoAllots.forEach(function(a) {
        if (a.category === cat && amts[a.id] !== undefined) out[a.id] = amts[a.id];
      });
    });
  }
  return out;
}

// Per-allotment allotted-PAN bonus for a whole IPO (added on top of the pool
// share), computed per category exactly as on Mainboard.
function ipoBonusAmounts(ipo, ipoAllots) {
  var out = {};
  var cats = {};
  ipoAllots.forEach(function(a){ (cats[a.category] = cats[a.category] || []).push(a); });
  Object.keys(cats).forEach(function(cat) {
    var r = ratesForCategory(ipo.id, cat);
    var b = PoolMath.panBonuses(cats[cat], r.stcg, r.brok, r.bonus);
    Object.keys(b).forEach(function(id){ out[id] = b[id]; });
  });
  return out;
}

// ── Internal group pooling ────────────────────────────────────────────────────
// A PAN's POOL SHARE (not its allotted-PAN bonus) can be split among the PANs
// that funded that application; each funder's slice is paid to the member who
// OWNS that PAN. The application's own PAN is ALWAYS a funder. Returns
// [{ memberId, amount }] (one per funder row — the same member may appear more
// than once and is summed downstream) totalling EXACTLY poolShare.
function contributorSlices(a, poolShare, holderMember) {
  var stored = _contributorsByApp[a.appId] || [];
  var mode   = a.fundingMode;
  // 'amount' (₹), 'percent' (%) and 'pans' (PAN count) all split proportionally
  // by the stored weight — only the unit the admin typed differs.
  var PROPORTIONAL = { amount: true, percent: true, pans: true };
  if ((mode !== 'equal' && !PROPORTIONAL[mode]) || !stored.length) {
    return [{ memberId: holderMember, amount: poolShare, pan: a.pan }];
  }
  // Each funder is a PAN where present (legacy rows carry only a member); the
  // slice routes to the PAN's owning member. The application's own PAN is
  // always included.
  var list = stored.map(function(c){
    return { pan: c.pan || null, member: (c.pan && _panById[c.pan]) ? _panById[c.pan].member : c.member, amount: c.amount };
  });
  var holderIn = list.some(function(c){ return c.pan ? c.pan === a.pan : c.member === holderMember; });
  if (!holderIn) list.push({ pan: a.pan, member: holderMember, amount: null });

  var weightFn, totalWeight;
  if (PROPORTIONAL[mode]) {
    weightFn = function(c){ return c.amount > 0 ? c.amount : 0; };
    totalWeight = list.reduce(function(s, c){ return s + weightFn(c); }, 0);
    // No one recorded a positive weight → fall back to the holder keeping all.
    if (totalWeight <= 0) return [{ memberId: holderMember, amount: poolShare, pan: a.pan }];
  } else {
    weightFn = function(){ return 1; };
    totalWeight = list.length;
  }

  // Integer-exact split; the first funders (sorted by pan/member id) absorb the
  // rounding remainder.
  var keyOf = function(c){ return String(c.pan || c.member); };
  var sorted = list.slice().sort(function(x, y){ return cmpId(keyOf(x), keyOf(y)); });
  var assigned = 0, parts = [];
  sorted.forEach(function(c){ var s = Math.floor(poolShare * weightFn(c) / totalWeight); parts.push(s); assigned += s; });
  var rem = poolShare - assigned;   // 0 .. list-1 for any sign
  return sorted.map(function(c, i){ return { memberId: c.member, amount: parts[i] + (i < rem ? 1 : 0), pan: c.pan || null }; });
}

// Per-member amounts for a whole IPO, AFTER internal group pooling:
// each allotment's bonus goes to its PAN holder, and its pool share is split
// among the funding group (holder always included). Returns { memberId: amount }.
function ipoMemberAmounts(ipo, ipoAllots) {
  var pool  = ipoPoolAmounts(ipo, ipoAllots);
  var bonus = ipoBonusAmounts(ipo, ipoAllots);
  var out = {};
  var add = function(mid, v){ if (mid != null) out[mid] = (out[mid] || 0) + v; };
  ipoAllots.forEach(function(a) {
    var hp = _panById[a.pan];
    if (!hp) return;
    add(hp.member, bonus[a.id] || 0);   // bonus stays with the holder
    contributorSlices(a, pool[a.id] || 0, hp.member).forEach(function(s){ add(s.memberId, s.amount); });
  });
  return out;
}





// same PoolMath.memberShares split the Profit Pool screen uses, and the same
// rate resolution (finalized pool rates when present, else the local defaults),
// so a member's leaderboard total equals the sum of their pool shares --
// PLUS their personal allotted-PAN bonus (memberBonuses), since that money is
// theirs too, just paid outside the equal pool split.
//
// Also totals soloProfit (PoolMath.panSolo, aggregated by member) -- what this
// family would have kept had they never pooled with anyone else, just their
// own allotment luck. Lets the dashboard show "pooling vs going solo" instead
// of only ever the pooled number.
function buildIpoMathCache() {
  var cache = {};
  _ipos.forEach(function(ipo) {
    var ipoAllots = _allotsByIpo[ipo.id];
    if (!ipoAllots || !ipoAllots.length) return;
    var pool  = ipoPoolAmounts(ipo, ipoAllots);
    var bonus = ipoBonusAmounts(ipo, ipoAllots);
    var cats = {};
    ipoAllots.forEach(function(a){ (cats[a.category] = cats[a.category] || []).push(a); });
    var solo = {};
    Object.keys(cats).forEach(function(cat) {
      var r = ratesForCategory(ipo.id, cat);
      var s = PoolMath.panSolo(cats[cat], r.stcg, r.brok);
      Object.keys(s).forEach(function(id){ solo[id] = s[id]; });
    });
    cache[ipo.id] = { pool: pool, bonus: bonus, solo: solo };
  });
  return cache;
}

function computeMemberProfits(ipoCache) {
  var panToMember = function(panId) {
    var p = _panById[panId];
    return p ? p.member : null;
  };

  var totals = {};   // memberId -> { profit, solo, panSet, iposSet }
  var touch = function(mid) {
    if (!totals[mid]) totals[mid] = { profit: 0, solo: 0, panSet: {}, iposSet: {} };
    return totals[mid];
  };

  _ipos.forEach(function(ipo) {
    var ipoAllots = _allotsByIpo[ipo.id];
    if (!ipoAllots || !ipoAllots.length) return;
    var cached = ipoCache && ipoCache[ipo.id];
    var poolForPans = cached ? cached.pool : ipoPoolAmounts(ipo, ipoAllots);
    var bonusForPans = cached ? cached.bonus : ipoBonusAmounts(ipo, ipoAllots);
    var solos = cached ? cached.solo : null;
    if (!solos) {
      solos = {};
      var cats = {};
      ipoAllots.forEach(function(a){ (cats[a.category] = cats[a.category] || []).push(a); });
      Object.keys(cats).forEach(function(cat) {
        var r = ratesForCategory(ipo.id, cat);
        var s = PoolMath.panSolo(cats[cat], r.stcg, r.brok);
        Object.keys(s).forEach(function(id){ solos[id] = s[id]; });
      });
    }

    ipoAllots.forEach(function(a) {
      var hp = _panById[a.pan];
      if (!hp) return;
      var holderT = touch(hp.member);
      holderT.iposSet[ipo.id] = true;
      holderT.panSet[a.pan] = true;
      holderT.profit += (bonusForPans[a.id] || 0);
      holderT.solo   += (solos[a.id] || 0);
      contributorSlices(a, poolForPans[a.id] || 0, hp.member).forEach(function(s) {
        var mid = s.memberId != null ? s.memberId : panToMember(s.pan);
        if (mid != null) {
          var mt = touch(mid);
          mt.profit += s.amount;
          if (s.pan && s.amount !== 0) mt.panSet[s.pan] = true;
        }
      });
    });
  });

  return _members.map(function(m) {
    var t = totals[m.id] || { profit: 0, solo: 0, panSet: {}, iposSet: {} };
    return { id: m.id, name: m.name, avatarHue: m.avatarHue, you: m.you,
             profit: Math.round(t.profit), soloProfit: Math.round(t.solo), pans: Object.keys(t.panSet).length,
             iposApplied: Object.keys(t.iposSet).length };
  }).sort(function(a, b){ return b.profit - a.profit; });
}

function computePanProfits(ipoCache) {
  var totals = {};   // panId -> { profit, solo, apps, received, backer }
  var touch = function(pid) {
    if (!totals[pid]) totals[pid] = { profit: 0, solo: 0, apps: 0, received: false, backer: false };
    return totals[pid];
  };
  _ipos.forEach(function(ipo) {
    var ipoAllots = _allotsByIpo[ipo.id];
    if (!ipoAllots || !ipoAllots.length) return;
    var cached = ipoCache && ipoCache[ipo.id];
    var poolAmts  = cached ? cached.pool  : ipoPoolAmounts(ipo, ipoAllots);
    var bonusAmts = cached ? cached.bonus : ipoBonusAmounts(ipo, ipoAllots);
    var soloAll   = cached ? cached.solo  : null;
    if (!soloAll) {
      soloAll = {};
      var cats = {};
      ipoAllots.forEach(function(a){ (cats[a.category] = cats[a.category] || []).push(a); });
      Object.keys(cats).forEach(function(cat) {
        var r = ratesForCategory(ipo.id, cat);
        var s = PoolMath.panSolo(cats[cat], r.stcg, r.brok);
        Object.keys(s).forEach(function(id){ soloAll[id] = s[id]; });
      });
    }
    ipoAllots.forEach(function(a) {
      var hp = _panById[a.pan];
      if (!hp) return;
      var holder = touch(a.pan);
      holder.profit += (bonusAmts[a.id] || 0);
      holder.solo   += (soloAll[a.id] || 0);
      holder.apps++;
      contributorSlices(a, poolAmts[a.id] || 0, hp.member).forEach(function(s) {
        var pid = s.pan || a.pan;
        touch(pid).profit += s.amount;
        if (pid !== a.pan) { touch(pid).backer = true; holder.received = true; }
      });
    });
  });

  return _pans.map(function(p) {
    var t = totals[p.id] || { profit: 0, solo: 0, apps: 0, received: false, backer: false };
    var m = _memberById[p.member];
    var hideSolo = t.received || (t.apps === 0 && t.backer);
    return { id: p.id, pan: p.pan, holder: p.holder, memberName: m ? m.name : '',
             avatarHue: m ? m.avatarHue : 200, you: !!(m && m.you),
             profit: Math.round(t.profit), soloProfit: hideSolo ? null : Math.round(t.solo),
             apps: t.apps, receivedFunding: t.received, isBacker: t.apps === 0 && t.backer };
  }).sort(function(a, b){ return b.profit - a.profit; });
}

// Per-IPO earnings for one member: how each IPO the member took part in
// contributed to their net, using the same category PoolMath the pool and
// settlement screens use (so it reconciles exactly). Newest first.
function memberIpoEarnings(memberId) {
  var myPanSet = {};
  _pans.forEach(function(p){ if (p.member === memberId) myPanSet[p.id] = true; });
  var out = [];
  _ipos.forEach(function(ipo) {
    var ipoAllots = allotsOfIpo(ipo.id);
    if (!ipoAllots.length) return;
    var mine = ipoAllots.filter(function(a){ return !!myPanSet[a.pan]; });

    // Net is this member's take for the IPO AFTER internal pooling — their
    // share of their own PANs plus any share from PANs they backed.
    var net = ipoMemberAmounts(ipo, ipoAllots)[memberId] || 0;
    if (!mine.length && net === 0) return;   // not involved at all

    var allottedMine = mine.filter(function(a){ return a.status === 'allotted'; });
    var gross = allottedMine.reduce(function(s, a){ return s + (a.gain || 0); }, 0);

    // Backing breakdown: slices this member earned by funding OTHER members'
    // applications (so the member can see where that money came from). Keyed by
    // the holder PAN so two of their PANs funding the same app read as one line.
    var pool = ipoPoolAmounts(ipo, ipoAllots);
    var backedBy = {};
    ipoAllots.forEach(function(a) {
      var hp = _panById[a.pan];
      if (!hp || hp.member === memberId) return;   // only PANs owned by someone else
      contributorSlices(a, pool[a.id] || 0, hp.member).forEach(function(s) {
        if (s.memberId === memberId && s.amount) {
          var k = a.pan + '|' + a.category;
          if (!backedBy[k]) backedBy[k] = { holder: hp.holder, category: a.category, amount: 0 };
          backedBy[k].amount += s.amount;
        }
      });
    });
    var backed = Object.keys(backedBy).map(function(k) {
      return { holder: backedBy[k].holder, category: backedBy[k].category, amount: Math.round(backedBy[k].amount) };
    }).sort(function(a, b){ return b.amount - a.amount; });

    out.push({
      ipo: ipo.id, short: ipo.short, name: ipo.name, type: ipo.type, status: ipo.status,
      applied: mine.length, allotted: allottedMine.length,
      gross: gross, net: Math.round(net), backed: backed,
      month: ipo.listDate || ipo.allotDate || ipo.close || ipo.open || null,
    });
  });
  return out.sort(function(a, b){ return String(b.month || '').localeCompare(String(a.month || '')); });
}

// Why each member is in an IPO's payout, for the pool-screen badges:
//   allotted — holds a PAN that was allotted (gets the allotted-PAN bonus)
//   applied  — holds a PAN that applied to this IPO (shares the pool)
//   backer   — received a funding slice from a PAN they do NOT own (internal
//              group pooling), i.e. money that came from funding, not their own
//              application.
// Returns { [memberId]: { allotted, applied, backer } }.
function memberPoolRoles(ipoId) {
  var ipo       = _ipoById[ipoId];
  var ipoAllots = allotsOfIpo(ipoId);
  var pool      = ipoPoolAmounts(ipo, ipoAllots);
  var roles = {};
  var roleFor = function(mid){ return (roles[mid] = roles[mid] || { allotted: false, applied: false, backer: false }); };
  ipoAllots.forEach(function(a) {
    var hp = _panById[a.pan];
    if (!hp) return;
    roleFor(hp.member).applied = true;
    if (a.status === 'allotted') roleFor(hp.member).allotted = true;
    contributorSlices(a, pool[a.id] || 0, hp.member).forEach(function(s) {
      if (s.amount && s.memberId != null && s.memberId !== hp.member) roleFor(s.memberId).backer = true;
    });
  });
  return roles;
}
window.memberPoolRoles = memberPoolRoles;

// Per-(ipo, member) breakdown of individual profit sources:
//   ownApps:      each PAN owned by memberId that applied to ipoId, with
//                 its allotment status, funding group info, kept poolShare,
//                 and personal allotted-PAN bonus.
//   backedSlices: each slice earned by funding another PAN's application
//                 (or another PAN of the same member) via internal pooling.
// Reconciles 1:1 with buildFinalizePayload(ipoId) / ProfitPooling / Settlement.
function memberIpoBreakdown(ipoId, memberId) {
  var ipo       = _ipoById[ipoId];
  var ipoAllots = allotsOfIpo(ipoId);
  var pool      = ipoPoolAmounts(ipo, ipoAllots);
  var bonus     = ipoBonusAmounts(ipo, ipoAllots);
  var ownApps = [], backedSlices = [];
  var PROPORTIONAL = { amount: true, percent: true, pans: true };

  ipoAllots.forEach(function(a) {
    var hp = _panById[a.pan];
    if (!hp) return;
    var totalPoolShare = pool[a.id] || 0;
    var b = bonus[a.id] || 0;
    var stored = _contributorsByApp[a.appId] || [];
    var isFunded = !!(stored.length && (a.fundingMode === 'equal' || PROPORTIONAL[a.fundingMode]));
    var slices = contributorSlices(a, totalPoolShare, hp.member);

    // Capital committed by each contributor (in rupees) using stored amount, %,
    // or equal split of the application's lotValue * lots.
    var appCapital = (ipo && ipo.lotValue ? ipo.lotValue : 0) * (a.lots || 1);
    var capByKey = {};
    if (isFunded) {
      var cList = stored.map(function(c){
        return { pan: c.pan || null, member: (c.pan && _panById[c.pan]) ? _panById[c.pan].member : c.member, amount: c.amount };
      });
      if (!cList.some(function(c){ return c.pan ? c.pan === a.pan : c.member === hp.member; })) {
        cList.push({ pan: a.pan, member: hp.member, amount: null });
      }
      var capSumW = (a.fundingMode === 'equal')
        ? cList.length
        : cList.reduce(function(s, c){ return s + (c.amount > 0 ? c.amount : 0); }, 0);
      cList.forEach(function(c) {
        var k = String(c.pan || c.member);
        var cap = 0;
        if (a.fundingMode === 'amount' && c.amount != null) cap = Math.round(c.amount);
        else if (a.fundingMode === 'percent' && appCapital > 0 && c.amount != null) cap = Math.round(appCapital * c.amount / 100);
        else if (appCapital > 0 && capSumW > 0) {
          var w = a.fundingMode === 'equal' ? 1 : (c.amount > 0 ? c.amount : 0);
          cap = Math.round(appCapital * w / capSumW);
        }
        capByKey[k] = (capByKey[k] || 0) + cap;
      });
    }

    if (hp.member === memberId) {
      var holderSlice = 0;
      var holderMatched = false;
      if (!isFunded) {
        holderSlice = totalPoolShare;
      } else {
        slices.forEach(function(s) {
          if (!holderMatched && (s.pan ? s.pan === a.pan : s.memberId === memberId)) {
            holderSlice = s.amount || 0;
            holderMatched = true;
          }
        });
      }
      var funders = isFunded ? slices.map(function(s) {
        var fp = s.pan ? _panById[s.pan] : null;
        var fm = _memberById[s.memberId];
        return {
          panId: s.pan || null,
          holder: fp ? fp.holder : (fm ? fm.name : ''),
          memberId: s.memberId,
          memberName: fm ? fm.name : '',
          isHolderPan: s.pan ? s.pan === a.pan : s.memberId === memberId,
          isSelfFamily: s.memberId === memberId,
          amount: Math.round(s.amount || 0),
          fundedAmount: capByKey[String(s.pan || s.memberId)] || 0,
        };
      }) : [];

      ownApps.push({
        allotmentId: a.id,
        appId: a.appId,
        panId: a.pan,
        holder: hp.holder,
        pan: hp.pan,
        relation: hp.relation || 'Self',
        category: a.category,
        lots: a.lots || 1,
        status: a.status,
        shares: a.shares || 0,
        sellPrice: a.sellPrice,
        gain: a.gain || 0,
        fundingMode: isFunded ? a.fundingMode : null,
        totalPanPoolShare: Math.round(totalPoolShare),
        poolShare: Math.round(holderSlice),
        bonus: Math.round(b),
        total: Math.round(holderSlice + b),
        funders: funders,
      });
    }

    if (isFunded) {
      var holderSeen = false;
      slices.forEach(function(s) {
        var isHolderSlice = (hp.member === memberId) && (s.pan ? s.pan === a.pan : (!holderSeen && s.memberId === memberId));
        if (isHolderSlice) { holderSeen = true; return; }
        if (s.memberId !== memberId) return;
        var fp = s.pan ? _panById[s.pan] : null;
        var hm = _memberById[hp.member];
        backedSlices.push({
          allotmentId: a.id,
          appId: a.appId,
          holderPanId: a.pan,
          holderName: hp.holder,
          holderPan: hp.pan,
          holderMemberId: hp.member,
          holderMemberName: hm ? hm.name : '',
          category: a.category,
          lots: a.lots || 1,
          status: a.status,
          shares: a.shares || 0,
          gain: a.gain || 0,
          fundingMode: a.fundingMode,
          funderPanId: s.pan || null,
          funderHolder: fp ? fp.holder : (_memberById[memberId] ? _memberById[memberId].name : ''),
          amount: Math.round(s.amount || 0),
          fundedAmount: capByKey[String(s.pan || s.memberId)] || 0,
          selfFamily: hp.member === memberId,
        });
      });
    }
  });

  var totalPoolShare = ownApps.reduce(function(s, r){ return s + r.poolShare; }, 0)
    + backedSlices.reduce(function(s, r){ return s + r.amount; }, 0);
  var totalBonus = ownApps.reduce(function(s, r){ return s + r.bonus; }, 0);
  return {
    ipo: ipo || null,
    ownApps: ownApps,
    backedSlices: backedSlices,
    totalPoolShare: totalPoolShare,
    totalBonus: totalBonus,
    total: totalPoolShare + totalBonus,
  };
}
window.memberIpoBreakdown = memberIpoBreakdown;

// The same blocked capital gets reused across many IPOs -- applied, released a
// few days later, applied again -- so a flat profit figure (or even the ROI%
// above) hides how efficiently that capital was recycled. XIRR is the standard
// broker-app answer: treat every capital block/release and every profit payout
// as its own dated cash flow and solve for the single annualised rate that
// discounts them all to zero.

function toDateOrNull(s) {
  if (!s) return null;
  var d = new Date(s);
  return isNaN(d.getTime()) ? null : d;
}

// Generic Newton-Raphson XIRR solver. cashflows: [{ date: Date, amount }].
// Needs at least one negative and one positive amount to have a solution.
// Returns a decimal rate (0.42 = 42%/yr), or null if it can't be solved.
function xirr(cashflows) {
  // Collapse legs sharing the exact same timestamp before solving so pool/member
  // XIRR doesn't evaluate Math.pow across thousands of duplicate-date terms.
  var byTs = {}, merged = [];
  (cashflows || []).forEach(function(c) {
    if (!c || !c.date || !isFinite(c.amount) || c.amount === 0) return;
    var ts = c.date.getTime();
    if (!isFinite(ts)) return;
    if (byTs[ts]) { byTs[ts].amount += c.amount; }
    else { var obj = { date: c.date, ts: ts, amount: c.amount }; byTs[ts] = obj; merged.push(obj); }
  });
  var flows = merged.filter(function(c){ return c.amount !== 0; });
  if (flows.length < 2) return null;
  var hasNeg = flows.some(function(c){ return c.amount < 0; });
  var hasPos = flows.some(function(c){ return c.amount > 0; });
  if (!hasNeg || !hasPos) return null;

  var sorted = flows.sort(function(a, b){ return a.ts - b.ts; });
  var d0 = sorted[0].ts;
  var years = sorted.map(function(c){ return (c.ts - d0) / 86400000 / 365; });

  function npv(rate) {
    var sum = 0;
    for (var i = 0; i < sorted.length; i++) sum += sorted[i].amount / Math.pow(1 + rate, years[i]);
    return sum;
  }
  function dnpv(rate) {
    var sum = 0;
    for (var i = 0; i < sorted.length; i++) {
      if (years[i] === 0) continue;
      sum -= years[i] * sorted[i].amount / Math.pow(1 + rate, years[i] + 1);
    }
    return sum;
  }

  var rate = 0.1;
  var converged = false;
  for (var iter = 0; iter < 100; iter++) {
    var f = npv(rate);
    var fp = dnpv(rate);
    if (Math.abs(fp) < 1e-9) break;
    var next = rate - f / fp;
    if (!isFinite(next) || next <= -0.999999) { next = (rate + -0.999999) / 2; }
    if (Math.abs(next - rate) < 1e-7) { rate = next; converged = true; break; }
    rate = next;
  }

  // Newton failed (e.g. bad seed) -- fall back to bisection over a wide,
  // sane range. NPV is monotonically decreasing in rate whenever there's a
  // real solution, so a sign change brackets it reliably.
  if (!converged || !isFinite(rate)) {
    var lo = -0.999999, hi = 100;
    var flo = npv(lo), fhi = npv(hi);
    if ((flo > 0) === (fhi > 0)) return null;   // no sign change -- can't bracket a root
    for (var b = 0; b < 200; b++) {
      var mid = (lo + hi) / 2;
      var fm = npv(mid);
      if (Math.abs(fm) < 1e-6) { rate = mid; converged = true; break; }
      if ((fm > 0) === (flo > 0)) { lo = mid; flo = fm; } else { hi = mid; }
      rate = mid;
    }
    converged = true;
  }

  return converged && isFinite(rate) ? rate : null;
}
window.xirr = xirr;

// One pass building every dated cash-flow leg used by XIRR, tagged per PAN
// (and the member that PAN belongs to) so callers can group by either.
//
// Money isn't "returned" the instant an IPO lists -- it sits in a bank
// account until it's actually redeployed into the next application (or, if
// never redeployed, until today). An early version of this modeled that
// idle stretch by adding a SEPARATE interest leg on top of an already-
// immediate release -- tested and reverted, because adding a same-signed
// positive leg to an already-fixed set of outflows can only push the solved
// rate UP, never down (a pure zero-gain round trip solves to exactly 0%;
// tack any extra positive leg onto it and it solves above 0%). What actually
// dilutes an otherwise-tiny-and-huge-annualizing cycle is DEFERRING
// recognition of the release itself -- so a same-day (block, release) 8
// days apart doesn't become a same-day (block, release) 8 days apart PLUS a
// bonus; it becomes a (block, release) pair 48 days apart, because that's
// how long the money was actually out of use.
//
// So: blocks are still real, immediate legs (money leaving IS immediate).
// Everything the PAN is owed back -- principal at listing, profit at
// settlement -- is a "contribution" that becomes available on some date but
// isn't emitted as a leg there. Instead, when idleRate > 0, each
// contribution is deferred to that SAME PAN's own next block date (or
// today, if there isn't one), growing at idleRate for the wait; every
// contribution landing on the same checkpoint date is summed into ONE leg.
// When idleRate === 0 (Settings -> "Idle capital interest rate", "set to 0
// to ignore idle time entirely"), contributions are emitted immediately at
// their own date instead -- deferring the date alone, even with zero
// growth, would still change the solved rate, so idleRate === 0 has to skip
// deferral entirely, not just apply a 1.0 growth factor.
function buildXirrLegs(ipoCache) {
  var today = new Date(); today.setHours(0, 0, 0, 0);
  var idleRate = poolSetting('idleRate');

  var panToMember = function(panId) {
    var p = _panById[panId];
    return p ? p.member : null;
  };

  var blocksByPan = {};    // panId -> [{ date, amount, memberId }]  (negative, real legs)
  var contribByPan = {};   // panId -> [{ avail, amount, memberId }] (positive, not-yet-recognized)

  _allotments.forEach(function(a) {
    var ipo = _ipoById[a.ipo];
    var pan = _panById[a.pan];
    var lotVal = ipo ? (ipo.lotValue || deriveLotValue(ipo.lotSize, ipo.bandHigh)) : 0;
    if (!ipo || !pan || !lotVal) return;
    var outDate = parseLocalDate(ipo.close) || parseLocalDate(ipo.open);
    if (!outDate) return;
    var amt = lotVal * (a.lots || 1);
    var listedDate = parseLocalDate(ipo.listDate) || parseLocalDate(ipo.allotDate);
    var availDate = (listedDate && listedDate <= today) ? listedDate : today;
    // The capital for a funded application is put up by its funders, so split
    // the block (and its release) across them exactly as the pool share is
    // split. With no funding this returns the whole amount to the holder, so
    // non-funded applications are unchanged.
    contributorSlices(a, amt, pan.member).forEach(function(s) {
      if (!s.amount) return;
      var pid = s.pan || pan.id;
      var mid = s.memberId != null ? s.memberId : panToMember(pid);
      (blocksByPan[pid]  = blocksByPan[pid]  || []).push({ date: outDate,    amount: -s.amount, memberId: mid });
      (contribByPan[pid] = contribByPan[pid] || []).push({ avail: availDate, amount:  s.amount, memberId: mid });
    });
  });

  _ipos.forEach(function(ipo) {
    var ipoAllots = _allotsByIpo[ipo.id];
    if (!ipoAllots || !ipoAllots.length) return;
    var pool = _poolByIpo[ipo.id];

    var cached = ipoCache && ipoCache[ipo.id];
    var poolAmts  = cached ? cached.pool  : ipoPoolAmounts(ipo, ipoAllots);
    var bonusAmts = cached ? cached.bonus : ipoBonusAmounts(ipo, ipoAllots);

    var settleDateFor = function(memberId, category) {
      var s = pool && _settlementByKey[pool.id + '|' + memberId + '|' + category];
      if (s && s.status === 'Paid') return parseLocalDate(s.date) || today;
      return today;
    };

    ipoAllots.forEach(function(a) {
      var poolShare = poolAmts[a.id] || 0;
      var bonusAmt  = bonusAmts[a.id] || 0;
      var hmid = panToMember(a.pan);
      // Bonus stays with the holder PAN; the pool share is recognised by the
      // funders (holder included), so each backer's own XIRR reflects the
      // capital they put up and the profit they actually received.
      if (bonusAmt) {
        (contribByPan[a.pan] = contribByPan[a.pan] || []).push({ avail: settleDateFor(hmid, a.category), amount: bonusAmt, memberId: hmid });
      }
      if (poolShare) {
        contributorSlices(a, poolShare, hmid).forEach(function(s) {
          if (!s.amount) return;
          var pid = s.pan || a.pan;
          var mid = s.memberId != null ? s.memberId : panToMember(pid);
          (contribByPan[pid] = contribByPan[pid] || []).push({ avail: settleDateFor(mid, a.category), amount: s.amount, memberId: mid });
        });
      }
    });
  });

  var legs = [];   // { panId, memberId, date, amount }
  Object.keys(blocksByPan).forEach(function(panId) {
    var blocks = blocksByPan[panId];
    var contribs = contribByPan[panId] || [];
    blocks.forEach(function(b) { legs.push({ panId: panId, memberId: b.memberId, date: b.date, amount: b.amount }); });

    if (idleRate <= 0) {
      contribs.forEach(function(c) { legs.push({ panId: panId, memberId: c.memberId, date: c.avail, amount: c.amount }); });
      return;
    }

    var blockDates = blocks.map(function(b){ return b.date; }).sort(function(x, y){ return x - y; });
    var checkpoints = {};   // dateMs -> { date, amount, memberId }
    contribs.forEach(function(c) {
      var next = null;
      for (var i = 0; i < blockDates.length; i++) { if (blockDates[i] > c.avail) { next = blockDates[i]; break; } }
      var cpDate = next || today;
      var idleDays = (cpDate - c.avail) / 86400000;
      var grown = idleDays > 0 ? c.amount * (1 + idleRate / 100 * idleDays / 365) : c.amount;
      var key = cpDate.getTime();
      if (!checkpoints[key]) checkpoints[key] = { date: cpDate, amount: 0, memberId: c.memberId };
      checkpoints[key].amount += grown;
    });
    Object.keys(checkpoints).forEach(function(key) {
      var cp = checkpoints[key];
      legs.push({ panId: panId, memberId: cp.memberId, date: cp.date, amount: Math.round(cp.amount) });
    });
  });

  return legs;
}

// Groups buildXirrLegs() once and solves XIRR per member, per PAN, and for
// the pool as a whole. Call once per loadDB() -- everything below reuses it.
// Every leg above is tagged with exactly one PAN, and each PAN's own legs
// already sum to the right member/pool total (panAmounts/panBonuses sum
// exactly to the member aggregate PoolMath itself would give), so byMember
// and pool are plain unions of the relevant PANs' legs -- no separate
// aggregate leg, and nothing to double-count.
function computeXirrData(ipoCache) {
  var legs = buildXirrLegs(ipoCache);
  var byMember = {}, byPan = {};
  legs.forEach(function(l) {
    if (l.memberId != null) (byMember[l.memberId] = byMember[l.memberId] || []).push(l);
    if (l.panId    != null) (byPan[l.panId]       = byPan[l.panId]       || []).push(l);
  });
  var rate = function(arr) { return xirr(arr); };

  var out = { pool: rate(legs), byMember: {}, byPan: {} };
  Object.keys(byMember).forEach(function(mid){ out.byMember[mid] = rate(byMember[mid]); });
  Object.keys(byPan).forEach(function(pid){ out.byPan[pid] = rate(byPan[pid]); });
  return out;
}

// Pools worth showing: a profit pool is only meaningful once at least one PAN is
// actually allotted. Marking an IPO's applicants all "not allotted" still upserts
// a pool row (so the screen can list it), which would otherwise surface as an
// empty "Distributing" pool with ₹0 to distribute. Filter those out everywhere
// the UI reads DB.pools. The raw _pools array is kept for internal rate lookups.
function activePools() {
  return _pools.filter(function(p) {
    if ((_allotsByIpo[p.ipo] || []).some(function(a){ return a.status === 'allotted'; })) return true;
    var combo = _comboByIpo[p.ipo];
    if (!combo) return false;
    return (combo.ipoIds || []).some(function(pid) {
      return (_allotsByIpo[pid] || []).some(function(a){
        return a.status === 'allotted' && (combo.categories || []).indexOf(a.category) !== -1;
      });
    });
  });
}

// ── Main loader ───────────────────────────────────────────────────────────────

// Supabase (PostgREST) caps every response at its max-rows setting — 1000 by
// default — and truncates silently, no error. A single select of a table that
// has grown past that returns an arbitrary subset, which is how an IPO's
// applicants list ended up showing only some of the PANs that applied. Page
// through with .range() until a short page comes back. `build` must return a
// fresh query each call (a builder cannot be re-awaited) with a stable,
// unique ordering so pages neither overlap nor skip rows.
var PAGE_SIZE = 1000;
async function fetchAll(build) {
  var all = [];
  for (var from = 0; ; from += PAGE_SIZE) {
    var res = await build().range(from, from + PAGE_SIZE - 1);
    if (res.error) return res;
    var rows = res.data || [];
    all = all.concat(rows);
    if (rows.length < PAGE_SIZE) return { data: all, error: null };
  }
}

var DB_CACHE_KEY = 'ipopool_db_cache_v1';

function saveDBCache() {
  if (!_currentUid) return;
  try {
    localStorage.setItem(DB_CACHE_KEY, JSON.stringify({
      v: 1,
      uid: _currentUid,
      poolSettings: _poolSettings,
      members: _members,
      pans: _pans,
      ipos: _ipos,
      allotments: _allotments,
      pools: _pools,
      settlements: _settlements,
      combos: _combos,
      contributorsByApp: _contributorsByApp,
      fundingModeByApp: _fundingModeByApp,
    }));
  } catch (e) { /* quota exceeded or private mode — ignore */ }
}

function clearDBCache() {
  try { localStorage.removeItem(DB_CACHE_KEY); } catch (e) {}
}
window.clearDBCache = clearDBCache;

function buildDerivedAndSetDB() {
  rebuildIndexes();
  var today = new Date(); today.setHours(0, 0, 0, 0);
  _ipos = _ipos.map(function(ipo) {
    return Object.assign({}, ipo, { status: deriveIpoStatus(ipo, _allotsByIpo[ipo.id] || [], _pools, today, _poolByIpo) });
  });
  rebuildIndexes();

  var ipoCache = buildIpoMathCache();
  var charts = computeCharts();
  var xirrData = computeXirrData(ipoCache);
  var kpis = computeKpis();
  kpis.xirr = xirrData.pool;
  var memberProfits = computeMemberProfits(ipoCache).map(function(m) {
    return Object.assign({}, m, { xirr: xirrData.byMember[m.id] != null ? xirrData.byMember[m.id] : null });
  });
  var panProfits = computePanProfits(ipoCache).map(function(p) {
    return Object.assign({}, p, { xirr: xirrData.byPan[p.id] != null ? xirrData.byPan[p.id] : null });
  });

  var mutations = window.DB && window.DB.mutations ? window.DB.mutations : {
      // ─── Members ────────────────────────────────────────────────────────────
      async addMember(fields) {
        var { data, error } = await window.sb.from('members').insert({
          name:       fields.name,
          email:      fields.email      || null,
          phone:      fields.phone      || null,
          upi_id:     fields.upiId       || null,
          avatar_hue: fields.avatarHue  || Math.floor(Math.random() * 360),
          is_admin:   fields.isAdmin    || false,
        }).select().single();
        if (error) throw error;
        var added = txMembers([data])[0];
        _members.push(added);
        rebuildIndexes();
        window.DB.members = _members;
        saveDBCache();
        return added;
      },

      async deleteMember(id) {
        var { data, error } = await window.sb.from('members').delete().eq('id', id).select();
        if (error) throw error;
        if (!data || data.length === 0) throw new Error('Delete failed — no rows removed (check admin permissions).');
        _members = _members.filter(function(m){ return m.id !== id; });
        rebuildIndexes();
        window.DB.members = _members;
        saveDBCache();
      },

      async updateMember(id, fields) {
        var { data, error } = await window.sb.from('members')
          .update({ name: fields.name, email: fields.email || null, phone: fields.phone || null, upi_id: fields.upiId || null })
          .eq('id', id).select().single();
        if (error) throw error;
        var idx = _members.findIndex(function(m){ return m.id === id; });
        if (idx !== -1) _members[idx] = Object.assign({}, _members[idx], txMembers([data])[0]);
        rebuildIndexes();
        window.DB.members = _members;
        window.DB.me = _members.find(function(m){ return m.you; }) || null;
        saveDBCache();
      },

      // ─── PANs ────────────────────────────────────────────────────────────────
      async addPan(fields) {
        var base = {
          member_id:   fields.memberId,
          pan:         fields.pan.toUpperCase(),
          holder_name: fields.holderName,
          relation:    fields.relation  || 'Self',
          bank:        fields.bank      || null,
          status:      'Active',
        };
        var res = await window.sb.from('pan_accounts')
          .insert(Object.assign({ lot_split_opt_out: !!fields.lotOptOut }, base)).select().single();
        if (res.error && isMissingColumn(res.error, 'lot_split_opt_out')) {
          res = await window.sb.from('pan_accounts').insert(base).select().single();   // pre-migration-020
        }
        if (res.error) throw res.error;
        var data = res.data;
        var added = txPans([data])[0];
        _pans.push(added);
        window.DB.pans = _pans; rebuildIndexes(); saveDBCache();
        return added;
      },

      async deletePan(id) {
        var { data, error } = await window.sb.from('pan_accounts').delete().eq('id', id).select();
        if (error) throw error;
        if (!data || data.length === 0) throw new Error('Delete failed — no rows removed (check admin permissions).');
        _pans = _pans.filter(function(p){ return p.id !== id; });
        window.DB.pans = _pans; rebuildIndexes(); saveDBCache();
      },

      // ─── Pool settings (migration 019) ───────────────────────────────────
      // vals: { stcg, brokerage, allotBonus, idleRate }. Kept in localStorage
      // too, so a database without 019 still behaves as it always did.
      async saveSettings(vals) {
        Object.keys(SETTING_COLUMNS).forEach(function(k) {
          try { localStorage.setItem(k, String(vals[k])); } catch (e) {}
        });
        var row = { id: 1, updated_at: new Date().toISOString() };
        Object.keys(SETTING_COLUMNS).forEach(function(k) { row[SETTING_COLUMNS[k]] = vals[k]; });
        var holidaysLocalOnly = false;
        if (vals.marketHolidays !== undefined) {
          var holText = parseHolidayList(vals.marketHolidays).join('\n');
          try { localStorage.setItem('marketHolidays', holText); } catch (e) {}
          row.market_holidays = holText;
        }
        var { data, error } = await window.sb.from('pool_settings').upsert(row, { onConflict: 'id' }).select();
        if (error && row.market_holidays !== undefined && isMissingColumn(error, 'market_holidays')) {
          delete row.market_holidays;
          holidaysLocalOnly = true;
          ({ data, error } = await window.sb.from('pool_settings').upsert(row, { onConflict: 'id' }).select());
        }
        if (error) {
          if (/pool_settings/.test(error.message || '') && /(does not exist|schema cache|not find)/i.test(error.message || '')) {
            throw new Error('Saved on this device only. Run migration 019_pool_settings.sql in Supabase to share settings across devices.');
          }
          throw error;
        }
        if (!data || data.length === 0) throw new Error('Save failed — no rows updated (check admin permissions).');
        _poolSettings = data[0] || _poolSettings;
        _poolSettingsLoaded = true;
        try { localStorage.setItem(SETTINGS_CACHE_KEY, JSON.stringify(_poolSettings)); } catch (e) {}
        setExtraHolidays(extraHolidaysText());
        buildDerivedAndSetDB();
        saveDBCache();
        if (holidaysLocalOnly) throw new Error('Settings saved, but the extra market holidays are on this device only. Run migration 027_market_holidays.sql in Supabase to share them.');
      },

      // Clear a PAN's member-portal PIN (migration 028). The member picks a
      // new one at their next login; their devices are logged out.
      async resetMemberPin(panId) {
        var res = await window.sb.rpc('admin_reset_member_pin', { p_pan_id: panId });
        if (res.error) {
          if (memberFnMissing(res.error)) throw new Error('Run migration 028_member_pin_sessions.sql in Supabase to enable member PINs.');
          throw res.error;
        }
      },

      async updatePan(id, fields) {
        var base = { holder_name: fields.holderName, relation: fields.relation || 'Self', bank: fields.bank || null, status: fields.status };
        var upd = Object.assign({}, base);
        if (fields.lotOptOut !== undefined) upd.lot_split_opt_out = !!fields.lotOptOut;
        var res = await window.sb.from('pan_accounts').update(upd).eq('id', id).select().single();
        if (res.error && isMissingColumn(res.error, 'lot_split_opt_out')) {
          res = await window.sb.from('pan_accounts').update(base).eq('id', id).select().single();   // pre-migration-020
        }
        if (res.error) throw res.error;
        var data = res.data;
        var idx = _pans.findIndex(function(p){ return p.id === id; });
        if (idx !== -1) _pans[idx] = Object.assign({}, _pans[idx], txPans([data])[0]);
        window.DB.pans = _pans; rebuildIndexes(); saveDBCache();
      },

      // Move a PAN to either a newly created separate profile or another
      // existing member, updating any group-pooling contributor ownership and
      // re-splitting finalized settlements so all historical profits, Pending
      // payouts, and Paid records follow the PAN cleanly.
      async movePanToMember(panId, opts) {
        opts = opts || {};
        var pan = _panById[panId];
        if (!pan) throw new Error('PAN account not found.');
        var fromMemberId = pan.member;
        var createdMember = null;
        var toMemberId = opts.targetMemberId || null;

        if (opts.newMember) {
          var nm = opts.newMember;
          var nmName = String(nm.name || '').trim();
          if (!nmName) throw new Error('Profile name is required.');
          createdMember = await window.DB.mutations.addMember({
            name:      nmName,
            email:     nm.email ? String(nm.email).trim() : null,
            phone:     nm.phone ? String(nm.phone).trim() : null,
            upiId:     nm.upiId ? String(nm.upiId).trim() : null,
            avatarHue: nm.avatarHue != null ? nm.avatarHue : Math.floor(Math.random() * 360),
            isAdmin:   false,
          });
          toMemberId = createdMember.id;
        }

        if (!toMemberId) throw new Error('Select a destination profile.');
        if (toMemberId === fromMemberId) throw new Error('Choose a different profile.');
        var nextRelation = String(opts.relation || (opts.newMember ? 'Self' : (pan.relation || 'Friend'))).trim() || 'Self';

        try {
          var panRes = await window.sb.from('pan_accounts')
            .update({ member_id: toMemberId, relation: nextRelation })
            .eq('id', panId).select().single();
          if (panRes.error) throw panRes.error;

          try {
            var contribRes = await window.sb.from('application_contributors')
              .update({ member_id: toMemberId })
              .eq('pan_id', panId);
            if (contribRes.error && !isMissingColumn(contribRes.error, 'application_contributors') && !isMissingColumn(contribRes.error, 'pan_id')) {
              throw contribRes.error;
            }
          } catch (ce) {
            if (!isMissingColumn(ce, 'application_contributors') && !isMissingColumn(ce, 'pan_id')) throw ce;
          }

          var pIdx = _pans.findIndex(function(p){ return p.id === panId; });
          if (pIdx !== -1) _pans[pIdx] = Object.assign({}, _pans[pIdx], txPans([panRes.data])[0]);
          Object.keys(_contributorsByApp).forEach(function(appId) {
            (_contributorsByApp[appId] || []).forEach(function(c) {
              if (c.pan === panId) c.member = toMemberId;
            });
          });
          rebuildIndexes();

          // Re-split historical finalized settlements for pools touching this
          // PAN or either member, preserving Paid / Pending status and dates.
          var touchedPools = _pools.filter(function(pool) {
            var allots = _allotsByIpo[pool.ipo] || [];
            var hasPan = allots.some(function(a) {
              if (a.pan === panId) return true;
              return (_contributorsByApp[a.appId] || []).some(function(c){ return c.pan === panId; });
            });
            var hasSettle = _settlements.some(function(s) {
              return s.pool === pool.id && (s.member === fromMemberId || s.member === toMemberId);
            });
            return hasPan || hasSettle;
          });

          var poolsUpdated = 0;
          for (var i = 0; i < touchedPools.length; i++) {
            var pool = touchedPools[i];
            var oldByKey = {};
            _settlements.forEach(function(s) {
              if (s.pool === pool.id && (s.member === fromMemberId || s.member === toMemberId)) {
                oldByKey[s.member + '|' + s.category] = s;
              }
            });
            var payload = buildFinalizePayload(pool.ipo);
            var newByKey = {};
            payload.rows.forEach(function(r) {
              if (r.memberId === fromMemberId || r.memberId === toMemberId) {
                newByKey[r.memberId + '|' + r.category] = r;
              }
            });

            var allKeys = {};
            Object.keys(oldByKey).forEach(function(k){ allKeys[k] = true; });
            Object.keys(newByKey).forEach(function(k){ allKeys[k] = true; });

            var poolChanged = false;
            var keyList = Object.keys(allKeys);
            for (var k = 0; k < keyList.length; k++) {
              var key = keyList[k];
              var sep = key.lastIndexOf('|');
              var mid = key.slice(0, sep);
              var cat = key.slice(sep + 1);
              var oldRow = oldByKey[key];
              var newRow = newByKey[key];

              if (!newRow) {
                if (oldRow) {
                  var delRes = await window.sb.from('settlements').delete().eq('id', oldRow.id);
                  if (delRes.error) throw delRes.error;
                  _settlements = _settlements.filter(function(s){ return s.id !== oldRow.id; });
                  poolChanged = true;
                }
                continue;
              }

              var oldFrom = oldByKey[fromMemberId + '|' + cat];
              var oldTo   = oldByKey[toMemberId + '|' + cat];
              var status = 'Pending', paidDate = null;
              if (mid === fromMemberId) {
                status = (oldFrom && oldFrom.status) || 'Pending';
                paidDate = status === 'Paid' ? ((oldFrom && oldFrom.date) || null) : null;
              } else if (oldTo && oldFrom) {
                status = (oldTo.status === 'Pending' || oldFrom.status === 'Pending') ? 'Pending' : 'Paid';
                paidDate = status === 'Paid' ? (oldTo.date || oldFrom.date || null) : null;
              } else if (oldFrom) {
                status = oldFrom.status || 'Pending';
                paidDate = status === 'Paid' ? (oldFrom.date || null) : null;
              } else if (oldTo) {
                status = oldTo.status || 'Pending';
                paidDate = status === 'Paid' ? (oldTo.date || null) : null;
              }

              var writePayload = {
                pans:         newRow.pans,
                amount:       newRow.amount,
                bonus_amount: newRow.bonusAmount || 0,
                status:       status,
                paid_date:    paidDate,
              };
              var wRes;
              if (oldRow) {
                wRes = await window.sb.from('settlements').update(writePayload).eq('id', oldRow.id).select().single();
              } else {
                wRes = await window.sb.from('settlements').upsert(Object.assign({
                  pool_id: pool.id, member_id: mid, category: cat,
                }, writePayload), { onConflict: 'pool_id,member_id,category' }).select().single();
              }
              if (wRes.error && /bonus_amount/i.test(wRes.error.message || '')) {
                delete writePayload.bonus_amount;
                wRes = oldRow
                  ? await window.sb.from('settlements').update(writePayload).eq('id', oldRow.id).select().single()
                  : await window.sb.from('settlements').upsert(Object.assign({ pool_id: pool.id, member_id: mid, category: cat }, writePayload), { onConflict: 'pool_id,member_id,category' }).select().single();
              }
              if (wRes.error) throw wRes.error;
              if (wRes.data) {
                var updatedRow = txSettlements([Object.assign({}, wRes.data, { profit_pools: { ipo_id: pool.ipo } })])[0];
                var sIdx = _settlements.findIndex(function(s){ return s.id === updatedRow.id || (s.pool === pool.id && s.member === mid && s.category === cat); });
                if (sIdx !== -1) _settlements[sIdx] = updatedRow;
                else _settlements.unshift(updatedRow);
              }
              poolChanged = true;
            }

            if (poolChanged) {
              poolsUpdated++;
              var afterRes = await window.sb.from('settlements').select('status').eq('pool_id', pool.id);
              if (!afterRes.error && afterRes.data) {
                var nextPoolStatus = afterRes.data.length > 0 && afterRes.data.every(function(s){ return s.status === 'Paid'; }) ? 'Settled' : 'Distributing';
                await window.sb.from('profit_pools').update({ status: nextPoolStatus }).eq('id', pool.id);
                var plIdx = _pools.findIndex(function(pl){ return pl.id === pool.id; });
                if (plIdx !== -1) _pools[plIdx].status = nextPoolStatus;
              }
            }
          }

          buildDerivedAndSetDB();
          saveDBCache();
          if (!opts.skipReload) await loadDB({ uid: _currentUid });
          return { panId: panId, fromMemberId: fromMemberId, toMemberId: toMemberId, poolsUpdated: poolsUpdated, targetMember: _memberById[toMemberId] || createdMember };
        } catch (err) {
          if (createdMember && _pans.every(function(p){ return p.id !== panId || p.member !== createdMember.id; })) {
            try { await window.sb.from('members').delete().eq('id', createdMember.id); } catch (_) {}
            _members = _members.filter(function(m){ return m.id !== createdMember.id; });
            rebuildIndexes(); buildDerivedAndSetDB();
          }
          throw err;
        }
      },

      // ─── IPOs ────────────────────────────────────────────────────────────────
      async addIpo(fields) {
        var base = {
          name:          fields.name,
          short_name:    fields.shortName || fields.name.split(' ')[0],
          type:          fields.type,
          sector:        fields.sector    || null,
          status:        fields.status    || 'Upcoming',
          band_low:      fields.bandLow   || null,
          band_high:     fields.bandHigh  || null,
          lot_size:      fields.lotSize   || null,
          lot_value:     fields.lotValue  || deriveLotValue(fields.lotSize, fields.bandHigh),
          open_date:     fields.openDate  || null,
          close_date:    fields.closeDate || null,
          allot_date:    fields.allotDate || null,
          list_date:     fields.listDate  || null,
          list_price:    fields.listPrice || null,
          list_gain_pct: fields.listGain  || null,
          subscription:  fields.sub       || null,
          hue:           fields.hue       || 220,
        };
        var withCaps = Object.assign({ retail_lots: fields.retailLots || null, shni_lots: fields.shniLots || null }, base);
        var res = await window.sb.from('ipos').insert(withCaps).select().single();
        if (res.error && (isMissingColumn(res.error, 'retail_lots') || isMissingColumn(res.error, 'shni_lots'))) {
          res = await window.sb.from('ipos').insert(base).select().single();   // pre-migration-021
        }
        if (res.error) throw res.error;
        var transformed = txIpos([res.data])[0];
        _ipos.unshift(transformed);
        sortIposByRecency(_ipos);
        window.DB.ipos = _ipos; rebuildIndexes(); saveDBCache();
        return transformed;
      },

      async updateIpo(id, fields) {
        var updates = {};
        if (fields.name          != null) updates.name          = fields.name;
        if (fields.shortName     != null) updates.short_name    = fields.shortName;
        if (fields.type          != null) updates.type          = fields.type;
        if (fields.bandHigh      != null) updates.band_high     = fields.bandHigh;
        if (fields.lotSize       != null) updates.lot_size      = fields.lotSize;
        if (fields.lotValue != null) {
          updates.lot_value = fields.lotValue;
        } else if (fields.lotSize != null || fields.bandHigh != null) {
          var cur = _ipoById[id] || {};
          var lv  = deriveLotValue(fields.lotSize  != null ? fields.lotSize  : cur.lotSize,
                                   fields.bandHigh != null ? fields.bandHigh : cur.bandHigh);
          if (lv != null) updates.lot_value = lv;
        }
        if (fields.status        != null) updates.status        = fields.status;
        if (fields.listPrice     != null) updates.list_price    = fields.listPrice;
        if (fields.listGain      != null) updates.list_gain_pct = fields.listGain;
        if (fields.subscription  != null) updates.subscription  = fields.subscription;
        if ('openDate'  in fields) updates.open_date  = fields.openDate  || null;
        if ('closeDate' in fields) updates.close_date = fields.closeDate || null;
        if ('allotDate' in fields) updates.allot_date = fields.allotDate || null;
        if ('listDate'  in fields) updates.list_date  = fields.listDate  || null;
        var capUpdates = {};
        if ('retailLots' in fields) capUpdates.retail_lots = fields.retailLots || null;
        if ('shniLots'   in fields) capUpdates.shni_lots   = fields.shniLots   || null;
        var res = await window.sb.from('ipos').update(Object.assign({}, updates, capUpdates)).eq('id', id).select().single();
        if (res.error && (isMissingColumn(res.error, 'retail_lots') || isMissingColumn(res.error, 'shni_lots'))) {
          res = await window.sb.from('ipos').update(updates).eq('id', id).select().single();   // pre-migration-021
        }
        if (res.error) throw res.error;
        var t = txIpos([res.data])[0];
        _ipos = _ipos.map(function(i){ return i.id === id ? t : i; });
        window.DB.ipos = _ipos; rebuildIndexes(); saveDBCache();
        return t;
      },

      async deleteIpo(id) {
        var { data, error } = await window.sb.from('ipos').delete().eq('id', id).select();
        if (error) throw error;
        if (!data || data.length === 0) throw new Error('Delete failed — no rows removed (check admin permissions).');
        _ipos = _ipos.filter(function(i){ return i.id !== id; });
        window.DB.ipos = _ipos; rebuildIndexes(); saveDBCache();
      },

      // ─── Allotments ──────────────────────────────────────────────────────────
      async addApplications(ipoId, rows) {
        for (var i = 0; i < rows.length; i++) {
          var row = rows[i];
          var { data: app, error: appErr } = await window.sb.from('applications')
            .upsert(
              { ipo_id: ipoId, pan_id: row.panId, category: row.category, lots: row.lots || 1 },
              { onConflict: 'ipo_id,pan_id' }
            ).select().single();
          if (appErr) throw appErr;
          var { error: allotErr } = await window.sb.from('allotments')
            .upsert(
              { application_id: app.id, status: 'pending', shares: 0, gain: 0 },
              { onConflict: 'application_id' }
            );
          if (allotErr) throw allotErr;
        }
        await refreshIpo(ipoId);
      },

      async importAllotments(ipoId, rows) {
        for (var i = 0; i < rows.length; i++) {
          var row = rows[i];
          var { data: app, error: appErr } = await window.sb.from('applications')
            .upsert(
              { ipo_id: ipoId, pan_id: row.panId, category: row.category, lots: row.lots || 1 },
              { onConflict: 'ipo_id,pan_id' }
            ).select().single();
          if (appErr) throw appErr;

          var { error: allotErr } = await window.sb.from('allotments')
            .upsert(
              { application_id: app.id, status: row.status, shares: row.shares || 0, gain: row.gain || 0, checked_at: new Date().toISOString() },
              { onConflict: 'application_id' }
            );
          if (allotErr) throw allotErr;
        }

        if (rows.some(function(r){ return r.status === 'allotted'; })) {
          await window.sb.from('profit_pools')
            .upsert({ ipo_id: ipoId, status: 'Distributing' }, { onConflict: 'ipo_id' });
        }

        await refreshIpo(ipoId);
      },

      async saveAllotmentChanges(changes) {
        for (var li = 0; li < changes.length; li++) {
          var lc = changes[li];
          if (lc.lots == null || !lc.appId) continue;
          var prevL = _allotments.find(function(x){ return x.id === lc.id; });
          if (prevL && prevL.lots === lc.lots) continue;
          var lotRes = await window.sb.from('applications').update({ lots: lc.lots }).eq('id', lc.appId).select();
          if (lotRes.error) throw lotRes.error;
          if (!lotRes.data || lotRes.data.length === 0) throw new Error('Save failed — no rows updated (check admin permissions).');
        }
        var ipoIds = new Set(changes.map(function(c) {
          var a = _allotments.find(function(x){ return x.id === c.id; });
          return a ? a.ipo : null;
        }).filter(Boolean));
        var rpcRows = changes.map(function(c) {
          return { id: c.id, app_id: c.appId, category: c.category, status: c.status,
                   shares: c.shares || 0, gain: c.gain || 0,
                   sell_price: c.sellPrice != null ? c.sellPrice : null };
        });
        var rpc = await window.sb.rpc('save_allotment_changes', { p_rows: rpcRows });
        if (!rpc.error) {
          if (ipoIds.size === 1) await refreshIpo(Array.from(ipoIds)[0]);
          else await loadDB({ uid: _currentUid });
          return;
        }
        var missing = rpc.error.code === 'PGRST202' || /could not find the function/i.test(rpc.error.message || '');
        if (!missing) throw rpc.error;
        for (var i = 0; i < changes.length; i++) {
          var c = changes[i];
          if (c.category != null && c.appId) {
            var prev = _allotments.find(function(x){ return x.id === c.id; });
            if (!prev || prev.category !== c.category) {
              var catRes = await window.sb.from('applications').update({ category: c.category }).eq('id', c.appId).select();
              if (catRes.error) throw catRes.error;
              if (!catRes.data || catRes.data.length === 0) throw new Error('Save failed — no rows updated (check admin permissions).');
            }
          }
          var upd = { status: c.status, shares: c.shares || 0, gain: c.gain || 0, checked_at: new Date().toISOString() };
          if (c.sellPrice != null) upd.sell_price = c.sellPrice;
          var { data, error } = await window.sb.from('allotments').update(upd).eq('id', c.id).select();
          if (error) throw error;
          if (!data || data.length === 0) throw new Error('Save failed — no rows updated (check admin permissions).');
        }
        var changeStatus = {};
        changes.forEach(function(c){ changeStatus[c.id] = c.status; });
        for (var ipoId of ipoIds) {
          var willHaveAllot = _allotments.some(function(a) {
            if (a.ipo !== ipoId) return false;
            var st = changeStatus[a.id] != null ? changeStatus[a.id] : a.status;
            return st === 'allotted';
          });
          if (willHaveAllot) {
            await window.sb.from('profit_pools')
              .upsert({ ipo_id: ipoId, status: 'Distributing' }, { onConflict: 'ipo_id' });
          }
        }
        if (ipoIds.size === 1) await refreshIpo(Array.from(ipoIds)[0]);
        else await loadDB({ uid: _currentUid });
      },

      async removeApplicant(allotmentId) {
        var allot = _allotments.find(function(a) { return a.id === allotmentId; });
        if (!allot) throw new Error('Allotment not found');
        var { data: ad, error: ae } = await window.sb.from('allotments').delete().eq('id', allotmentId).select();
        if (ae) throw ae;
        if (!ad || ad.length === 0) throw new Error('Delete failed — no rows removed (check admin permissions).');
        var { data: apd, error: ape } = await window.sb.from('applications').delete().eq('id', allot.appId).select();
        if (ape) throw ape;
        if (!apd || apd.length === 0) throw new Error('Delete failed — no rows removed (check admin permissions).');
        await refreshIpo(allot.ipo);
      },

      async setFunding(appId, mode, contributors) {
        var { error: modeErr } = await window.sb.from('applications')
          .update({ funding_mode: mode || null }).eq('id', appId);
        if (modeErr) {
          if (isMissingColumn(modeErr, 'funding_mode')) throw new Error('Run migration 022 in Supabase to enable internal group pooling.');
          if (/check constraint|funding_mode_check/i.test(modeErr.message || '')) throw new Error('Run migration 023 in Supabase to enable the % and PAN-count split modes.');
          throw modeErr;
        }
        var { error: delErr } = await window.sb.from('application_contributors').delete().eq('application_id', appId);
        if (delErr && !isMissingColumn(delErr, 'application_contributors')) throw delErr;
        if (mode && contributors && contributors.length) {
          var payload = contributors.map(function(c) {
            return { application_id: appId, pan_id: c.panId || null, member_id: c.memberId,
              amount: (c.amount != null && c.amount !== '') ? parseFloat(c.amount) : null };
          });
          var { error: insErr } = await window.sb.from('application_contributors').insert(payload);
          if (insErr) {
            if (isMissingColumn(insErr, 'application_contributors') || isMissingColumn(insErr, 'pan_id')) throw new Error('Run migrations 022 & 024 in Supabase to enable internal group pooling.');
            throw insErr;
          }
        }
        var allot = _allotments.find(function(a){ return a.appId === appId; });
        if (allot) await refreshIpo(allot.ipo);
        else await loadDB({ uid: _currentUid });
      },

      async createSettlements(ipoId, rows, rates, panRows, opts) {
        var { data: poolData, error: poolErr } = await window.sb.from('profit_pools')
          .upsert({ ipo_id: ipoId }, { onConflict: 'ipo_id' })
          .select().single();
        if (poolErr) throw poolErr;
        var pool = txPools([poolData])[0];

        if (rates) {
          var { error: rateErr } = await window.sb.from('profit_pools')
            .update({ stcg_rate: rates.stcgRate, brokerage: rates.brokerage, bonus_rate: rates.bonusRate })
            .eq('id', pool.id);
          if (rateErr) console.warn('[IPOPool] pool rate columns missing — run migrations 003/009:', rateErr.message);
        }

        var { data: existing, error: exErr } = await window.sb.from('settlements')
          .select('id, member_id, category, status').eq('pool_id', pool.id);
        if (exErr) throw exErr;
        var paid = {};
        (existing || []).forEach(function(s) {
          if (s.status === 'Paid') paid[s.member_id + '|' + s.category] = true;
        });

        var newKeys = {};
        for (var i = 0; i < rows.length; i++) {
          var r = rows[i];
          newKeys[r.memberId + '|' + r.category] = true;
          if (paid[r.memberId + '|' + r.category]) continue;
          var payload = {
            pool_id:      pool.id,
            member_id:    r.memberId,
            category:     r.category,
            pans:         r.pans,
            amount:       r.amount,
            bonus_amount: r.bonusAmount || 0,
            status:       'Pending',
          };
          var { error } = await window.sb.from('settlements').upsert(payload, { onConflict: 'pool_id,member_id,category' });
          if (error && /bonus_amount/i.test(error.message || '')) {
            console.warn('[IPOPool] settlements.bonus_amount column missing — run migration 011:', error.message);
            delete payload.bonus_amount;
            var retry = await window.sb.from('settlements').upsert(payload, { onConflict: 'pool_id,member_id,category' });
            if (retry.error) throw retry.error;
          } else if (error) {
            throw error;
          }
        }

        if (panRows && panRows.length) {
          var panNewKeys = {};
          for (var p = 0; p < panRows.length; p++) {
            var pr = panRows[p];
            panNewKeys[pr.panId + '|' + pr.category] = true;
            var { error: panErr } = await window.sb.from('settlement_pans').upsert({
              pool_id:      pool.id,
              pan_id:       pr.panId,
              category:     pr.category,
              pool_share:   pr.poolShare || 0,
              bonus_amount: pr.bonusAmount || 0,
            }, { onConflict: 'pool_id,pan_id,category' });
            if (panErr) { console.warn('[IPOPool] settlement_pans missing — run migration 011:', panErr.message); break; }
          }
          var { data: existingPans, error: exPanErr } = await window.sb.from('settlement_pans')
            .select('id, pan_id, category').eq('pool_id', pool.id);
          if (!exPanErr) {
            for (var q = 0; q < (existingPans || []).length; q++) {
              var exPan = existingPans[q];
              if (panNewKeys[exPan.pan_id + '|' + exPan.category]) continue;
              await window.sb.from('settlement_pans').delete().eq('id', exPan.id);
            }
          }
        }

        for (var j = 0; j < (existing || []).length; j++) {
          var ex = existing[j];
          if (ex.status === 'Paid') continue;
          if (newKeys[ex.member_id + '|' + ex.category]) continue;
          var { error: delErr } = await window.sb.from('settlements').delete().eq('id', ex.id);
          if (delErr) throw delErr;
        }

        var { data: after, error: afterErr } = await window.sb.from('settlements')
          .select('status').eq('pool_id', pool.id);
        if (!afterErr) {
          var allPaid = (after || []).every(function(s){ return s.status === 'Paid'; });
          await window.sb.from('profit_pools')
            .update({ status: allPaid ? 'Settled' : 'Distributing' }).eq('id', pool.id);
        }
        if (!opts || !opts.skipReload) await refreshIpo(ipoId);
      },

      // Link 2+ overlapping IPOs into one Combo Pool for selected categories
      // (e.g., Day 1 bHNI + Day 2 bHNI = combined net ÷ total applications).
      async saveComboPool(fields) {
        fields = fields || {};
        var ipoIds = Array.from(new Set((fields.ipoIds || []).filter(Boolean)));
        var cats = Array.from(new Set((fields.categories || ['bHNI']).filter(Boolean)));
        if (ipoIds.length < 2) throw new Error('Select at least 2 IPOs to link.');
        if (!cats.length) throw new Error('Select at least one category to combine.');
        var comboId = fields.id || null;
        if (comboId) {
          var upd = await window.sb.from('ipo_combos').update({ name: fields.name || null, categories: cats }).eq('id', comboId).select().single();
          if (upd.error) {
            if (isMissingColumn(upd.error, 'ipo_combos')) throw new Error('Run migration 035 in Supabase to enable Linked IPO Combo Pools.');
            throw upd.error;
          }
          await window.sb.from('ipo_combo_ipos').delete().eq('combo_id', comboId);
        } else {
          var ins = await window.sb.from('ipo_combos').insert({ name: fields.name || null, categories: cats }).select().single();
          if (ins.error) {
            if (isMissingColumn(ins.error, 'ipo_combos')) throw new Error('Run migration 035 in Supabase to enable Linked IPO Combo Pools.');
            throw ins.error;
          }
          comboId = ins.data.id;
        }
        // Detach selected IPOs from any previous combo link (one combo per IPO)
        await window.sb.from('ipo_combo_ipos').delete().in('ipo_id', ipoIds);
        var items = ipoIds.map(function(id){ return { combo_id: comboId, ipo_id: id }; });
        var linkRes = await window.sb.from('ipo_combo_ipos').insert(items);
        if (linkRes.error) throw linkRes.error;
        if (!fields.skipReload) await loadDB({ uid: _currentUid });
        return comboId;
      },

      async deleteComboPool(comboId, opts) {
        var res = await window.sb.from('ipo_combos').delete().eq('id', comboId);
        if (res.error) throw res.error;
        if (!opts || !opts.skipReload) await loadDB({ uid: _currentUid });
      },

      // Finalize all IPOs belonging to a combo pool together so every IPO's
      // settlements & settlement_pans reflect the combined pool shares.
      async finalizeComboPayouts(comboId, opts) {
        var combo = _combos.find(function(c){ return c.id === comboId; });
        if (!combo) throw new Error('Linked combo pool not found.');
        var ids = combo.ipoIds || [];
        for (var i = 0; i < ids.length; i++) {
          var pid = ids[i];
          var payload = buildFinalizePayload(pid);
          await window.DB.mutations.createSettlements(pid, payload.rows, payload.rates, payload.panRows, { skipReload: true });
        }
        if (!opts || !opts.skipReload) await loadDB({ uid: _currentUid });
      },

      async backfillSettlementBreakdown() {
        var ipoIds = Array.from(new Set(_settlements.map(function(s){ return s.ipo; })));
        var result = { total: ipoIds.length, updated: 0, skipped: 0, failed: [] };
        for (var i = 0; i < ipoIds.length; i++) {
          var ipoId = ipoIds[i];
          try {
            var payload = buildFinalizePayload(ipoId);
            if (!payload.rows.length) { result.skipped++; continue; }
            await window.DB.mutations.createSettlements(ipoId, payload.rows, payload.rates, payload.panRows, { skipReload: true });
            result.updated++;
          } catch (e) {
            result.failed.push({ ipo: ipoId, message: (e && e.message) || String(e) });
          }
        }
        await loadDB({ uid: _currentUid });
        return result;
      },

      async markSettlementPaid(settlementId) {
        var today = localDateStr();
        var { data, error } = await window.sb.from('settlements')
          .update({ status: 'Paid', paid_date: today })
          .eq('id', settlementId).select();
        if (error) throw error;
        if (!data || data.length === 0) throw new Error('Save failed — no rows updated (check admin permissions).');
        _settlements = _settlements.map(function(s) {
          return s.id === settlementId ? Object.assign({}, s, { status: 'Paid', date: today }) : s;
        });
        rebuildIndexes();
        window.DB.settlements = _settlements;
        window.DB.kpis        = computeKpis();
        saveDBCache();
      },

      async markPoolSettled(ipoId) {
        var pool = _poolByIpo[ipoId] || _pools.find(function(p){ return p.ipo === ipoId; });
        if (!pool) return;
        var { data, error } = await window.sb.from('profit_pools').update({ status: 'Settled' }).eq('id', pool.id).select();
        if (error) throw error;
        if (!data || data.length === 0) throw new Error('Save failed — no rows updated (check admin permissions).');
        _pools = _pools.map(function(p){ return p.ipo === ipoId ? Object.assign({}, p, { status: 'Settled' }) : p; });
        rebuildIndexes();
        window.DB.pools = activePools();
        saveDBCache();
      },
    };

  if (!mutations.__wrappedWriteTimer) {
    Object.keys(mutations).forEach(function(name) {
      var orig = mutations[name];
      mutations[name] = function() {
        window.__lastLocalWriteAt = Date.now();
        var result = orig.apply(this, arguments);
        if (result && typeof result.then === 'function') {
          result.then(function(){ window.__lastLocalWriteAt = Date.now(); }, function(){});
        }
        return result;
      };
    });
    mutations.__wrappedWriteTimer = true;
  }

  window.DB = {
    fmtINR:       fmtINR,
    initials:     initials,
    members:      _members,
    pans:         _pans,
    ipos:         _ipos,
    allotments:   _allotments,
    pools:        activePools(),
    settlements:  _settlements,
    combos:       _combos,
    kpis:         kpis,
    monthlyProfit: charts.monthlyProfit,
    smeVsMain:    charts.smeVsMain,
    allotHistory: charts.allotHistory,
    profitByIpo:  charts.profitByIpo,
    categoryStats: computeCategoryStats(),
    memberProfits: memberProfits,
    panProfits:   panProfits,

    me:     _members.find(function(m){ return m.you; }) || null,
    ipo:    function(id){ return _ipoById[id]; },
    member: function(id){ return _memberById[id]; },
    pan:    function(id){ return _panById[id]; },
    comboFor: function(ipoId){ return _comboByIpo[ipoId] || null; },
    allotsOfIpo: allotsOfIpo,
    allotsOfPan: allotsOfPan,
    memberIpoEarnings: memberIpoEarnings,
    memberIpoBreakdown: memberIpoBreakdown,
    fundingFor: function(appId) {
      return { mode: _fundingModeByApp[appId] || null, contributors: (_contributorsByApp[appId] || []).slice() };
    },
    mutations: mutations,
  };
}

// Human-readable inline funding summary for Admin screens (Allotments modal &
// IpoDetails): lists the mode + contributing members/holders with amounts/%.
function fmtFundingSummary(appId) {
  if (!appId || !window.DB) return null;
  var fg = window.DB.fundingFor(appId);
  if (!fg || !fg.mode) return null;
  var list = fg.contributors || [];
  var modeLbl = { equal: 'Equal', amount: 'By ₹', percent: 'By %', pans: 'Equal' }[fg.mode] || fg.mode;
  var parts = list.map(function(c) {
    var p = c.pan ? _panById[c.pan] : null;
    var m = p ? _memberById[p.member] : (c.member ? _memberById[c.member] : null);
    var name = p ? p.holder : (m ? m.name : 'Member');
    if (fg.mode === 'amount' && c.amount != null) return name + ' ' + fmtINR(c.amount, { compact: true });
    if (fg.mode === 'percent' && c.amount != null) return name + ' ' + c.amount + '%';
    return name;
  });
  return {
    mode: fg.mode,
    modeLabel: modeLbl,
    count: list.length,
    text: parts.join(' · '),
  };
}
window.fmtFundingSummary = fmtFundingSummary;

function hydrateDBFromCache(uid) {
  if (!uid) return false;
  try {
    var raw = localStorage.getItem(DB_CACHE_KEY);
    if (!raw) return false;
    var snap = JSON.parse(raw);
    if (!snap || snap.v !== 1 || snap.uid !== uid) return false;
    _currentUid        = uid;
    _poolSettings      = snap.poolSettings || _poolSettings || {};
    setExtraHolidays(extraHolidaysText());
    _members           = snap.members || [];
    _pans              = snap.pans || [];
    _ipos              = snap.ipos || [];
    _allotments        = snap.allotments || [];
    _pools             = snap.pools || [];
    _settlements       = snap.settlements || [];
    _combos            = snap.combos || [];
    _contributorsByApp = snap.contributorsByApp || {};
    _fundingModeByApp  = snap.fundingModeByApp || {};
    buildDerivedAndSetDB();
    return true;
  } catch (e) { return false; }
}
window.hydrateDBFromCache = hydrateDBFromCache;

async function fetchAllots(sb, filterFn) {
  var res = await fetchAll(function() {
    var q = sb.from('allotments').select('*, applications!inner(ipo_id, pan_id, category, lots, funding_mode)').order('id');
    return filterFn ? filterFn(q) : q;
  });
  if (res.error && isMissingColumn(res.error, 'funding_mode')) {
    res = await fetchAll(function() {
      var q = sb.from('allotments').select('*, applications!inner(ipo_id, pan_id, category, lots)').order('id');
      return filterFn ? filterFn(q) : q;
    });
  }
  return res;
}

async function refreshIpo(ipoId) {
  if (!ipoId || !window.DB) return loadDB({ uid: _currentUid });
  var sb = window.sb;
  var [ipoRes, allotRes, poolRes, settleRes] = await Promise.all([
    sb.from('ipos').select('*').eq('id', ipoId),
    fetchAllots(sb, function(q){ return q.eq('applications.ipo_id', ipoId); }),
    sb.from('profit_pools').select('*').eq('ipo_id', ipoId),
    sb.from('settlements').select('*, profit_pools!inner(ipo_id)').eq('profit_pools.ipo_id', ipoId).order('created_at', { ascending: false }).order('id'),
  ]);
  var failed = [ipoRes, allotRes, poolRes, settleRes].filter(function(r){ return r.error; });
  if (failed.length) {
    failed.forEach(function(r){ console.error('[IPOPool DB]', r.error.message); });
    throw new Error(failed[0].error.message || 'Failed to refresh IPO.');
  }

  var oldAllots = _allotsByIpo[ipoId] || [];
  var appIdsSet = {};
  oldAllots.forEach(function(a){ if (a.appId) appIdsSet[a.appId] = true; });
  var newAllotRows = allotRes.data || [];
  var fundedAppIds = [];
  newAllotRows.forEach(function(r) {
    appIdsSet[r.application_id] = true;
    delete _contributorsByApp[r.application_id];
    delete _fundingModeByApp[r.application_id];
    if (r.applications && r.applications.funding_mode) {
      _fundingModeByApp[r.application_id] = r.applications.funding_mode;
      fundedAppIds.push(r.application_id);
    }
  });
  oldAllots.forEach(function(a) {
    if (!newAllotRows.some(function(r){ return r.application_id === a.appId; })) {
      delete _contributorsByApp[a.appId];
      delete _fundingModeByApp[a.appId];
    }
  });
  if (fundedAppIds.length) {
    try {
      var contribRes = await sb.from('application_contributors').select('*').in('application_id', fundedAppIds).order('id');
      if (!contribRes.error) (contribRes.data || []).forEach(function(r) {
        (_contributorsByApp[r.application_id] = _contributorsByApp[r.application_id] || [])
          .push({ pan: r.pan_id || null, member: r.member_id, amount: r.amount != null ? parseFloat(r.amount) : null });
      });
    } catch (e) {}
  }

  var newIpos = txIpos(ipoRes.data || []);
  _ipos = _ipos.filter(function(i){ return i.id !== ipoId; }).concat(newIpos);
  sortIposByRecency(_ipos);
  rebuildIndexes();
  _allotments = _allotments.filter(function(a){ return a.ipo !== ipoId; }).concat(txAllotments(newAllotRows));
  _pools = _pools.filter(function(p){ return p.ipo !== ipoId; }).concat(txPools(poolRes.data || []));
  _settlements = _settlements.filter(function(s){ return s.ipo !== ipoId; }).concat(txSettlements(settleRes.data || []));

  buildDerivedAndSetDB();
  saveDBCache();
}
window.refreshIpo = refreshIpo;

async function loadDB(opts) {
  var sb = window.sb;
  var hasUid = opts && opts.uid !== undefined;

  // Fetch user (only if uid wasn't supplied by getSession), settings, and all
  // tables in ONE parallel batch instead of sequential waterfalls.
  var [userRes, , membersRes, pansRes, iposRes, allotRes, poolsRes, settleRes, contribRes, combosRes, comboIposRes] = await Promise.all([
    hasUid ? Promise.resolve({ data: { user: { id: opts.uid } } }) : sb.auth.getUser(),
    loadPoolSettings(),
    fetchAll(function(){ return sb.from('members').select('*').order('name').order('id'); }),
    fetchAll(function(){ return sb.from('pan_accounts').select('*').order('holder_name').order('id'); }),
    fetchAll(function(){ return sb.from('ipos').select('*').order('open_date', { ascending: false }).order('id'); }),
    fetchAllots(sb),
    fetchAll(function(){ return sb.from('profit_pools').select('*').order('id'); }),
    fetchAll(function(){ return sb.from('settlements').select('*, profit_pools!inner(ipo_id)').order('created_at', { ascending: false }).order('id'); }),
    fetchAll(function(){ return sb.from('application_contributors').select('*').order('id'); })
      .catch(function(){ return { data: [], error: null }; }),
    fetchAll(function(){ return sb.from('ipo_combos').select('*').order('created_at', { ascending: false }); })
      .catch(function(){ return { data: [], error: null }; }),
    fetchAll(function(){ return sb.from('ipo_combo_ipos').select('*').order('created_at'); })
      .catch(function(){ return { data: [], error: null }; }),
  ]);

  _currentUid = (userRes && userRes.data && userRes.data.user) ? userRes.data.user.id : null;

  // If ANY core table failed, abort rather than render a confident but partial
  // picture (e.g. IPOs present but allotments silently empty).
  var failed = [membersRes, pansRes, iposRes, allotRes, poolsRes, settleRes]
    .filter(function(r){ return r.error; });
  if (failed.length) {
    failed.forEach(function(r){ console.error('[IPOPool DB]', r.error.message); });
    throw new Error(failed[0].error.message || 'Failed to load pool data.');
  }

  _members     = txMembers    (membersRes.data  || []);
  _pans        = txPans       (pansRes.data     || []);
  _ipos        = sortIposByRecency(txIpos(iposRes.data || []));

  _contributorsByApp = {}; _fundingModeByApp = {};
  if (contribRes && !contribRes.error) {
    (contribRes.data || []).forEach(function(r) {
      (_contributorsByApp[r.application_id] = _contributorsByApp[r.application_id] || [])
        .push({ pan: r.pan_id || null, member: r.member_id, amount: r.amount != null ? parseFloat(r.amount) : null });
    });
  }
  (allotRes.data || []).forEach(function(r) {
    if (r.applications && r.applications.funding_mode) {
      _fundingModeByApp[r.application_id] = r.applications.funding_mode;
    }
  });

  _allotments  = [];
  rebuildIndexes();                                  // txAllotments looks IPOs up
  _allotments  = txAllotments (allotRes.data    || []);
  _pools       = txPools      (poolsRes.data    || []);
  _settlements = txSettlements(settleRes.data   || []);

  _combos = [];
  if (combosRes && !combosRes.error && comboIposRes && !comboIposRes.error) {
    var itemsByCombo = {};
    (comboIposRes.data || []).forEach(function(ci) {
      (itemsByCombo[ci.combo_id] = itemsByCombo[ci.combo_id] || []).push(ci.ipo_id);
    });
    _combos = (combosRes.data || []).map(function(c) {
      return {
        id: c.id,
        name: c.name || '',
        categories: Array.isArray(c.categories) && c.categories.length ? c.categories : ['bHNI'],
        ipoIds: itemsByCombo[c.id] || [],
      };
    }).filter(function(c){ return c.ipoIds.length >= 2; });
  }

  buildDerivedAndSetDB();
  saveDBCache();
}

window.loadDB = loadDB;

// Money formatter exposed globally so the anonymous member portal (which never
// runs loadDB, so has no window.DB) can format rupees the same way.
window.fmtINR = fmtINR;

// ── Settlement payment helpers ────────────────────────────────────────────────
// Build a UPI deep link (upi://pay?...) that pre-fills the payee VPA, name,
// amount and note. Opens GPay / PhonePe / Paytm etc. on a phone. `am` is omitted
// for non-positive amounts (some apps reject am=0). Every value is URL-encoded.
function buildUpiUri(opts) {
  opts = opts || {};
  var vpa = (opts.vpa || '').trim();
  if (!vpa) return '';
  var parts = ['pa=' + encodeURIComponent(vpa)];
  if (opts.name) parts.push('pn=' + encodeURIComponent(opts.name));
  var amt = Number(opts.amount);
  if (amt > 0) parts.push('am=' + encodeURIComponent(amt.toFixed(2)));
  parts.push('cu=INR');
  if (opts.note) parts.push('tn=' + encodeURIComponent(opts.note));
  return 'upi://pay?' + parts.join('&');
}

// Build a WhatsApp click-to-chat link for a phone number with a prefilled text.
// Keeps only digits; assumes a 10-digit Indian number gets a 91 country code.
function waReminder(phone, text) {
  var digits = String(phone || '').replace(/\D/g, '');
  if (!digits) return '';
  if (digits.length === 10) digits = '91' + digits;
  return 'https://wa.me/' + digits + (text ? '?text=' + encodeURIComponent(text) : '');
}

function shortWaName(name, max) {
  var s = String(name == null ? '' : name).trim();
  if (!max || s.length <= max) return s;
  var parts = s.split(/\s+/);
  if (parts.length >= 2) {
    var compact = parts[0] + ' ' + parts[parts.length - 1][0] + '.';
    if (compact.length <= max) return compact;
  }
  return s.slice(0, Math.max(1, max - 1)) + '.';
}

// Format a clean monospace table inside a WhatsApp ```code``` block so
// columns stay aligned on phones (keeps cell lengths bounded via maxCols).
function fmtWaTable(headers, rows, opts) {
  opts = opts || {};
  var aligns = opts.aligns || headers.map(function() { return 'l'; });
  var maxCols = opts.maxCols || [];
  var gap = opts.gap != null ? opts.gap : '  ';
  var clip = function(val, max) {
    return shortWaName(val, max);
  };
  var dataRows = rows.filter(function(r) { return Array.isArray(r); });
  var widths = headers.map(function(h, i) {
    var m = maxCols[i] || 0;
    var w = clip(h, m).length;
    dataRows.forEach(function(r) {
      var len = clip(r[i], m).length;
      if (len > w) w = len;
    });
    return w;
  });
  var fmtRow = function(cells) {
    return cells.map(function(c, i) {
      var s = clip(c, maxCols[i] || 0);
      return aligns[i] === 'r' ? s.padStart(widths[i], ' ') : s.padEnd(widths[i], ' ');
    }).join(gap).replace(/\s+$/, '');
  };
  var lineLen = widths.reduce(function(a, b) { return a + b; }, 0) + gap.length * Math.max(0, widths.length - 1);
  var rule = '-'.repeat(lineLen);
  var out = [fmtRow(headers), rule];
  rows.forEach(function(r) {
    out.push(Array.isArray(r) ? fmtRow(r) : rule);
  });
  return '```\n' + out.join('\n') + '\n```';
}

window.buildUpiUri = buildUpiUri;
window.waReminder  = waReminder;
window.shortWaName = shortWaName;
window.fmtWaTable  = fmtWaTable;

// ── Apply-link share message ──────────────────────────────────────────────────
// Smallest lots that qualify for a category, given one lot's value (lot_size ×
// cut-off price). Kept here so the admin share message and the member apply
// form agree on the numbers.
//
// Mainboard: Retail has no floor (1 lot); the NII entry (sHNI) and the sHNI/bHNI
// split are both VALUE-based — the fewest lots whose combined value crosses the
// SEBI rupee floor for that bucket.
//
// SME, since SEBI's ICDR amendment effective 1 Jul 2025: the Individual/NII
// boundary is a FIXED LOT COUNT, not value-based. Individual (formerly "Retail
// Individual Investor") applications are capped at 2 lots; 3 lots or more is
// NII regardless of what that comes to in rupees. The bHNI split above NII stays
// value-based (₹10L) on both boards — max() with the value floor covers the
// edge case where a low lot value would otherwise cross ₹10L before 3 lots.
var APPLY_CAT_FLOOR = { sHNI: 200000, bHNI: 1000000 };
var SME_NII_MIN_LOTS       = 3;  // SEBI: SME NII applications are 3 lots or more
var SME_INDIVIDUAL_MAX_LOTS = 2; // SEBI: SME Individual Investors apply for up to 2 lots
function catMinLots(cat, lotValue, isSME) {
  if (cat === 'Retail' || cat === 'SME') return 1;
  var valueFloor = function(rupees) {
    return lotValue ? Math.floor(rupees / lotValue) + 1 : 1;
  };
  if (cat === 'sHNI') {
    var floor = valueFloor(APPLY_CAT_FLOOR.sHNI);
    return isSME ? Math.max(SME_NII_MIN_LOTS, floor) : floor;
  }
  if (cat === 'bHNI') return valueFloor(APPLY_CAT_FLOOR.bHNI);
  return 1;
}

// Build the ready-to-send message the admin copies for an IPO: the IPO name,
// price/lot, the number of lots + shares to apply per category (Retail/Individual,
// sHNI, bHNI — same three-way split for SME as Mainboard since SEBI's 1 Jul 2025
// SME rule), and the apply deep link.
function buildApplyMessage(ip) {
  if (!ip) return '';
  var url      = window.applyLinkFor ? window.applyLinkFor(ip.id) : '';
  var name     = ip.name || ip.short || 'IPO';
  var isSME    = ip.type === 'SME';
  var lotSize  = Number(ip.lotSize)  || 0;
  var price    = Number(ip.bandHigh) || 0;
  var lotValue = Number(ip.lotValue) || (lotSize * price) || 0;
  var nf = function (n) { return Number(n).toLocaleString('en-IN'); };

  var lines = [];
  lines.push('📈 ' + name + (ip.type ? ' · ' + ip.type : ''));
  if (price)   lines.push('Price ₹' + nf(price) + (lotSize ? ' · 1 lot = ' + nf(lotSize) + ' shares' : ''));
  lines.push('');

  lines.push('How many to apply per category:');
  ['Retail', 'sHNI', 'bHNI'].forEach(function (cat) {
    var isSmeRetail = isSME && cat === 'Retail';
    // SME's Individual bucket is a fixed 2 lots (SEBI), not a 1-lot floor with
    // no ceiling like Mainboard Retail — show the actual application size, not
    // a misleading 1-lot minimum that wouldn't even cross the ₹2L requirement.
    var m      = isSmeRetail ? SME_INDIVIDUAL_MAX_LOTS : catMinLots(cat, lotValue, isSME);
    var shares = m * lotSize;
    var amt    = m * lotValue;
    var label  = isSmeRetail ? 'Individual' : cat;
    var lotsNote = isSmeRetail ? m + ' lots (fixed)' : m + ' lot' + (m === 1 ? '' : 's');
    lines.push('• ' + label + ' — ' + lotsNote
      + (lotSize ? ' · ' + nf(shares) + ' shares' : '')
      + (amt ? ' (' + fmtINR(amt, { compact: true }) + ')' : ''));
  });
  lines.push('');
  lines.push('👉 Once you apply in your Demat, open this link and fill in your application details:');
  lines.push(url);
  // Members had no way back into the app once an apply link went stale, so
  // hand them a bookmarkable link to their own profits every time.
  if (window.memberHomeLink) {
    lines.push('');
    lines.push('💰 Check your profits any time: ' + window.memberHomeLink());
  }
  return lines.join('\n');
}

// Lots to pre-fill when the admin records an application in a category:
// SME Individual is the fixed 2 lots; every other bucket starts at its minimum.
function defaultLotsFor(cat, ipo) {
  if (!ipo) return 1;
  var isSME = ipo.type === 'SME';
  if (isSME && cat === 'Retail') return SME_INDIVIDUAL_MAX_LOTS;
  var lotValue = Number(ipo.lotValue) || (Number(ipo.lotSize) || 0) * (Number(ipo.bandHigh) || 0);
  return catMinLots(cat, lotValue, isSME);
}
// Soft check shown next to a lots box — the admin can still save, since a
// registrar may report something unusual, but a typo shouldn't pass silently.
function lotsWarning(cat, lots, ipo) {
  lots = parseInt(lots, 10) || 0;
  if (!ipo || lots <= 0) return null;
  var isSME = ipo.type === 'SME';
  var lotValue = Number(ipo.lotValue) || (Number(ipo.lotSize) || 0) * (Number(ipo.bandHigh) || 0);
  if (isSME && cat === 'Retail' && lots !== SME_INDIVIDUAL_MAX_LOTS) return 'SME Individual is ' + SME_INDIVIDUAL_MAX_LOTS + ' lots';
  if (!isSME && cat === 'Retail' && lotValue && lots * lotValue > APPLY_CAT_FLOOR.sHNI) return 'Over ₹2L — that is sHNI';
  if (cat === 'sHNI' || cat === 'bHNI') {
    var min = catMinLots(cat, lotValue, isSME);
    if (lots < min) return cat + ' needs ' + min + '+ lots';
    if (cat === 'sHNI' && lotValue && lots * lotValue > APPLY_CAT_FLOOR.bHNI) return 'Over ₹10L — that is bHNI';
  }
  return null;
}
window.defaultLotsFor = defaultLotsFor;
window.lotsWarning    = lotsWarning;

window.catMinLots            = catMinLots;
window.SME_INDIVIDUAL_MAX_LOTS = SME_INDIVIDUAL_MAX_LOTS;
window.SME_NII_MIN_LOTS        = SME_NII_MIN_LOTS;
window.buildApplyMessage = buildApplyMessage;

// ── Member self-service API (PAN + PIN login, no Supabase session) ───────────
// Thin wrappers over SECURITY DEFINER RPCs. Available WITHOUT loadDB (members
// are anonymous and never load the full admin dataset).
//
// Migration 028 added a PIN and session tokens: login returns a token, and
// every later call sends that token (the *_t functions) instead of the PAN.
// A database that predates 028 has neither, so login falls back to the old
// PAN-only function and calls go to the PAN-taking originals -- that keeps
// the portal working between deploying this code and running the migration.
//
// `auth` is the portal session: { token } after a PIN login, or { loginPan }
// in the pre-028 fallback.
function memberFnMissing(err) {
  var m = (err && err.message) || '';
  return !!err && (err.code === 'PGRST202' || err.code === '42883' || err.status === 404 || /could not find the function/i.test(m) || /function .* does not exist/i.test(m));
}
// The token is unknown/expired, the PAN was deactivated, or (after migration
// 029) a pre-PIN session is calling a function it may no longer use. All mean
// the same thing to the member: log in again.
function memberSessionDead(err) {
  var m = (err && err.message) || '';
  return !!err && (/MEMBER_SESSION_INVALID/.test(m) || err.code === '42501' || /permission denied for function/i.test(m));
}
async function memberCall(auth, tokenFn, legacyFn, args) {
  var useToken = !!(auth && auth.token);
  var res = await window.sb.rpc(useToken ? tokenFn : legacyFn,
    Object.assign(useToken ? { p_token: auth.token } : { p_login_pan: auth && auth.loginPan }, args || {}));
  if (res.error) {
    if (memberSessionDead(res.error)) {
      if (window.MemberAPI.onSessionExpired) window.MemberAPI.onSessionExpired();
      var e = new Error('Your login has expired. Please log in again.');
      e.sessionExpired = true;
      throw e;
    }
    throw res.error;
  }
  return res.data;
}
window.MemberAPI = {
  onSessionExpired: null,   // set by the portal; called when a call finds the session dead
  // login(pan)              -> { status: 'needs_pin_setup' | 'needs_pin' } or null (unknown PAN)
  // login(pan, pin)         -> { status: 'ok', token, member_id, name, pans, ... }
  //                            | { status: 'wrong_pin', attempts_left } | { status: 'locked', retry_seconds }
  // login(pan, null, newPin)-> sets the PIN at first login, then as 'ok'
  // Pre-028 database: { status: 'ok', legacy: true, ...member fields } with no token.
  login: async function (pan, pin, newPin) {
    var res = await window.sb.rpc('member_login_v2', { p_pan: pan, p_pin: pin || null, p_new_pin: newPin || null });
    if (res.error && memberFnMissing(res.error)) {
      var old = await window.sb.rpc('member_login', { p_pan: pan });
      if (old.error) throw old.error;
      return old.data ? Object.assign({ status: 'ok', legacy: true }, old.data) : null;
    }
    if (res.error) throw res.error;
    return res.data;
  },
  logout: async function (auth) {
    if (!auth || !auth.token) return;
    try { await window.sb.rpc('member_logout_t', { p_token: auth.token }); } catch (e) {}
  },
  getApplyIpo: async function (ipoId) {
    var res = await window.sb.rpc('get_apply_ipo', { p_ipo: ipoId });
    if (res.error) throw res.error;
    return res.data;   // { id, name, short, type, status, band_*, lot_*, *_date } or null
  },
  submitApplications: async function (auth, ipoId, rows) {
    // rows: [{ pan_id, category, lots }]
    return memberCall(auth, 'submit_applications_t', 'submit_applications', { p_ipo: ipoId, p_rows: rows });   // { ok:true, count:N }
  },
  summary: async function (auth) {
    var sentRate = poolSetting('idleRate');
    var [, summary] = await Promise.all([
      loadPoolSettings(),
      memberCall(auth, 'member_summary_t', 'member_summary', { p_idle_rate: sentRate }),
    ]);
    var freshRate = poolSetting('idleRate');
    if (freshRate !== sentRate) {
      return memberCall(auth, 'member_summary_t', 'member_summary', { p_idle_rate: freshRate });
    }
    return summary;
  },
  myIpoApplications: async function (auth, ipoId) {
    return (await memberCall(auth, 'my_ipo_applications_t', 'my_ipo_applications', { p_ipo: ipoId })) || [];   // [{ pan_id, category, lots, allot_status }]
  },
  ipoApplicants: async function (auth, ipoId) {
    // [{ pan_id, holder, pan_masked, member_name, category, lots, status, shares, sell_price, gain }]
    return (await memberCall(auth, 'ipo_applicants_t', 'ipo_applicants', { p_ipo: ipoId })) || [];
  },
  ipoDetail: async function (auth, ipoId) {
    return memberCall(auth, 'member_ipo_detail_t', 'member_ipo_detail', { p_ipo_id: ipoId });
  },
  changePin: async function (auth, oldPin, newPin) {
    if (!auth || !auth.token) throw new Error('Sign in with your PIN to change it.');
    try {
      return await memberCall(auth, 'member_change_pin_t', null, { p_old_pin: oldPin, p_new_pin: newPin });
    } catch (e) {
      if (memberFnMissing(e)) throw new Error('PIN change requires the latest database update (migration 033).');
      throw e;
    }
  },
  updateUpi: async function (auth, upiId) {
    if (!auth || !auth.token) throw new Error('Sign in with your PIN to update your UPI ID.');
    try {
      return await memberCall(auth, 'member_update_upi_t', null, { p_upi_id: upiId || null });
    } catch (e) {
      if (memberFnMissing(e)) throw new Error('UPI update requires the latest database update (migration 033).');
      throw e;
    }
  },
  logoutAll: async function (auth, keepCurrent) {
    if (!auth || !auth.token) throw new Error('Sign in with your PIN to manage sessions.');
    try {
      return await memberCall(auth, 'member_logout_all_t', null, { p_keep_current: !!keepCurrent });
    } catch (e) {
      if (memberFnMissing(e)) throw new Error('Device sign-out requires the latest database update (migration 033).');
      throw e;
    }
  },
  syncPans: async function (auth) {
    if (!auth || !auth.token) return null;
    try {
      return await memberCall(auth, 'member_pans_t', null, {});
    } catch (e) {
      if (memberFnMissing(e)) return null;
      throw e;
    }
  },
  poolMembers: async function (auth) {
    if (!auth || !auth.token) return [];
    try {
      return (await memberCall(auth, 'pool_members_t', null, {})) || [];
    } catch (e) {
      if (memberFnMissing(e)) return [];
      throw e;
    }
  },
  adminPreviewSummary: async function (memberId, panId) {
    var sentRate = poolSetting('idleRate');
    var [, res] = await Promise.all([
      loadPoolSettings(),
      window.sb.rpc('admin_member_summary', { p_member_id: memberId, p_pan_id: panId || null, p_idle_rate: sentRate }),
    ]);
    if (res.error) throw res.error;
    var freshRate = poolSetting('idleRate');
    if (freshRate !== sentRate) {
      var res2 = await window.sb.rpc('admin_member_summary', { p_member_id: memberId, p_pan_id: panId || null, p_idle_rate: freshRate });
      if (res2.error) throw res2.error;
      return res2.data;
    }
    return res.data;
  },
  adminPreviewIpoDetail: async function (memberId, ipoId, panId) {
    var res = await window.sb.rpc('admin_member_ipo_detail', { p_member_id: memberId, p_ipo_id: ipoId, p_pan_id: panId || null });
    if (res.error) throw res.error;
    return res.data;
  },
};
window.memberFnMissing = memberFnMissing;
window.memberSessionDead = memberSessionDead;

})();
