// drive.js: the numbers behind Drive it. The server, the page, the assistant connector and the tests all use this
// one file, so a shift adds up the same everywhere. No dependencies, no network, nothing stored here.
//
// Money is in cents (whole numbers). Distances are in km. Times are milliseconds (Date.now()); days are 'YYYY-MM-DD'
// in local time. A "doc" here is what the app stores: shifts, batches, costs, trips and odometer readings.
//
// What it works out:
//   shiftKm, shiftSummary   a shift's km (on batches, between batches, getting there and home) and what it really paid
//   batchCheck              "is this batch worth it?" before accepting: net pay, per hour and per km after gas and wear
//   costPerKm               gas per km from your own fill-ups once there are enough of them, wear per km from Settings
//   minWageFor, shortOf     Ontario's minimum for time on an assignment (Digital Platform Workers' Rights Act, 2022)
//   yearSummary             the year for the T2125 form: income, each car cost, business use %, CCA, net income, CPP
//   gstWatch                sales over the last four calendar quarters, against the $30,000 small-supplier line
//   maintenance             what the car needs next, by km
//   bestTimes, byStore      your own pay per hour by day and hour, and by store
//   logRows, toCsv          the CRA logbook: one row per business trip, plus the odometer readings
//
// None of this is tax advice. The rules and limits below are as published for 2026 (see the sources in README.md);
// each January the new limits go in LIMITS, CPP and MIN_WAGE.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.D = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  // ---------- rules that change by year ----------
  // Finance Canada's automobile limits, by the year the car was bought (or put to business use) or the loan/lease began.
  // ccaCeiling: the most a passenger car can count for depreciation (Class 10.1 above it). Cents, before sales tax.
  const LIMITS = {
    2022: { ccaCeiling: 3400000, interestPerMonth: 30000, leasePerMonth: 90000 },
    2023: { ccaCeiling: 3600000, interestPerMonth: 30000, leasePerMonth: 95000 },
    2024: { ccaCeiling: 3700000, interestPerMonth: 35000, leasePerMonth: 105000 },
    2025: { ccaCeiling: 3800000, interestPerMonth: 35000, leasePerMonth: 110000 },
    2026: { ccaCeiling: 3900000, interestPerMonth: 35000, leasePerMonth: 110000 }
  };
  const nearestYear = (table, y) => { const ys = Object.keys(table).map(Number).sort((a, b) => a - b); y = +y || ys[ys.length - 1];
    return table[Math.min(ys[ys.length - 1], Math.max(ys[0], y))] || table[ys[ys.length - 1]]; };
  const limitsFor = y => nearestYear(LIMITS, y);
  // CPP for the self-employed: both halves. rate on earnings from the exemption to ympe, rate2 (CPP2) from ympe to yampe.
  const CPP = {
    2026: { ympe: 7460000, yampe: 8500000, exempt: 350000, rate: 0.119, rate2: 0.08 },
    2027: { ympe: 7670000, yampe: 8740000, exempt: 350000, rate: 0.115, rate2: 0.08 }
  };
  const cppFor = y => nearestYear(CPP, y);
  // Ontario's general minimum wage, which platforms must pay for time on an assignment (tips don't count toward it).
  const MIN_WAGE = [{ from: '2024-10-01', cents: 1720 }, { from: '2025-10-01', cents: 1760 }, { from: '2026-10-01', cents: 1795 }];
  const GST_LINE = 3000000, GST_NEAR = 2500000;   // small supplier: $30,000 over four calendar quarters
  const CCA_RATE = 0.30;                          // Classes 10 and 10.1

  // ---------- small helpers ----------
  const pad = n => String(n).padStart(2, '0');
  const dayOf = (ms = Date.now()) => { const d = new Date(ms); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };
  const yearOf = x => +(typeof x === 'number' ? dayOf(x) : String(x || '')).slice(0, 4);
  const num = (v, d = 0) => { const n = Number(v); return Number.isFinite(n) ? n : d; };
  const cents = v => Math.round(num(v));
  const km1 = v => Math.round(num(v) * 10) / 10;
  const sum = (list, f) => list.reduce((a, x) => a + num(f(x)), 0);
  const live = list => (list || []).filter(x => x && !x.deletedAt);
  const fmt = new Intl.NumberFormat('en-CA', { style: 'currency', currency: 'CAD' });
  const money = c => fmt.format(cents(c) / 100);
  const pct = x => Math.round(num(x) * 1000) / 10;   // 0.4567 -> 45.7
  // Monday that starts the week of a day
  const weekStart = day => { const d = new Date(day + 'T12:00:00'); d.setDate(d.getDate() - ((d.getDay() + 6) % 7)); return dayOf(d.getTime()); };
  const quarterOf = day => { const y = yearOf(day), m = +String(day).slice(5, 7); return y * 4 + Math.floor((m - 1) / 3); };

  // ---------- settings ----------
  const DEFAULTS = {
    platform: 'Instacart',
    apps: ['Instacart'],      // every app you deliver for; their deposits are picked up from Budget it by these names
    joinMinutes: 15,          // drives with a stop this short between them show as one trip
    setAsidePct: 25,          // income tax set aside, % of net pay (CPP is worked out on top)
    claimBetween: true,       // driving between batches while online counts as business
    claimCommute: true,       // getting to the first store and home again: business when home is the main place of business (no office or depot)
    lPer100: 7.2,             // litres per 100 km, until there are enough fill-ups to know
    gasPrice: 155,            // cents a litre, until the first fill-up
    wearPerKm: 10,            // cents a km for oil, tires, brakes and the car losing value
    goalPerHour: 2500,        // what a good batch pays per hour after gas and wear, in cents
    gstRegistered: false,
    jobIncome: 0,             // pay from a job this year (its CPP is already taken off), cents
    jobIncomeYear: null,      // the year that job pay is for (set by the laptop when it's saved); pastJob: { year: cents } of the years before
    car: { name: '2022 Hyundai Elantra', paid: 'owned', value: 0, businessStart: '' },
    maint: { oilEvery: 8000, oilLast: null, rotateEvery: 10000, rotateLast: null, cabinEvery: 24000, cabinLast: null, brakesEvery: 20000, brakesLast: null },
    stores: [],
    weekGoal: 0,              // what you want each week after gas and wear, in cents (0 = no goal)
    payYear: 'earned',        // 'earned' (Sherry's pick, Dec 13, and the CRA's accrual rule): pay counts in the year it was earned; 'paid': the year it lands in the bank
    instalments: 'auto',      // 'auto': Drive it guesses whether the CRA asks for instalments; 'yes' or 'no' when you know
    points: true,             // points and streaks on Home (and to Home it)
    taxPot: true,             // send each week's set-aside to Budget it's tax pot, when Budget it is linked
    gstFrom: '',              // the day the GST/HST registration took effect
    gstMethod: 'regular',     // 'regular' or 'quick'
    ready: {}                 // ready for driving: items ticked by hand, and hide
  };
  function settingsOf(s) {
    s = s && typeof s === 'object' ? s : {};
    return { ...DEFAULTS, ...s, car: { ...DEFAULTS.car, ...(s.car || {}) }, maint: { ...DEFAULTS.maint, ...(s.maint || {}) }, stores: Array.isArray(s.stores) ? s.stores : [] };
  }

  // ---------- cost per km ----------
  // Gas per km comes from your own fill-ups once there are at least 3 with odometer readings over 300 km or more;
  // until then from Settings (litres per 100 km x the last price paid). Wear per km is the Settings number.
  function costPerKm(costs, settings) {
    const s = settingsOf(settings);
    const fills = live(costs).filter(c => c.kind === 'gas' && num(c.odo) > 0 && cents(c.amount) > 0).sort((a, b) => num(a.odo) - num(b.odo));
    const lastPrice = (() => { const f = live(costs).filter(c => c.kind === 'gas' && num(c.litres) > 0).sort((a, b) => String(b.date).localeCompare(String(a.date)))[0];
      return f ? cents(f.amount) / num(f.litres) : num(s.gasPrice, 155); })();
    let gas = num(s.lPer100, 7.2) * lastPrice / 100, from = 'settings';
    if (fills.length >= 3) {
      const span = num(fills[fills.length - 1].odo) - num(fills[0].odo);
      // a full tank at the start covers the km after it, so the first fill-up's money is left out
      // (a fill-up in between that was saved without its odometer reading still burned on those km: its money counts,
      // or the cost per km comes out too low)
      const first = fills[0], last = fills[fills.length - 1];
      const blind = live(costs).filter(c => c.kind === 'gas' && !(num(c.odo) > 0) && cents(c.amount) > 0 && String(c.date) > String(first.date) && String(c.date) <= String(last.date));
      const spent = sum(fills.slice(1), f => cents(f.amount)) + sum(blind, f => cents(f.amount));
      if (span >= 300 && spent > 0) { gas = spent / span; from = 'fill-ups'; }
    }
    const wear = num(s.wearPerKm, 10);
    return { gas: Math.round(gas * 10) / 10, wear, total: Math.round((gas + wear) * 10) / 10, from, pricePerL: Math.round(lastPrice * 10) / 10 };
  }

  // ---------- shifts ----------
  // A shift's km in three kinds. total comes from the odometer at the start and end (read from the car, or typed).
  // batch: km on batches (from each offer); commute: getting to the first store and home again (typed on the shift);
  // between: the rest (driving between batches, waiting in a better spot).
  function shiftKm(shift, batches) {
    const b = live(batches);
    const batch = km1(sum(b, x => x.km));
    const commute = km1(Math.max(0, num(shift.commuteKm)));
    const fromDrives = !!shift.fromDrives && num(shift.driveKm) > 0;
    const hasOdo = fromDrives || (num(shift.odoStart) > 0 && num(shift.odoEnd) >= num(shift.odoStart));
    // (markedKm: drives inside the period that the person marked by hand, which the odometer span would count again)
    const total = fromDrives ? km1(num(shift.driveKm)) : hasOdo ? km1(Math.max(0, num(shift.odoEnd) - num(shift.odoStart) - num(shift.markedKm))) : km1(batch + commute);
    const between = km1(Math.max(0, total - batch - commute));
    return { total, batch, commute, between, fromOdo: hasOdo, short: hasOdo && batch + commute > total + 0.5 };
  }
  // ---------- work periods, without a shift button ----------
  // The phone logs drives (car Bluetooth on to off); batches say when you were working. A work period runs from the
  // start of the first batch to the end of the last, with no gap over 3 hours. Drives in it are work (on a batch or
  // between batches); drives that end at most 90 minutes before it are getting there, and the drive that starts at
  // most 90 minutes after it (with any that follow within 30 minutes) is getting home. A drive you marked yourself keeps your mark. Shifts typed with a
  // start and end (from an assistant or before this) still count as they are, and their batches stay with them.
  const GAP = 3 * 3600e3, NEAR = 90 * 60e3;
  const batchStart = b => num(b.at) - Math.max(5, num(b.minutes, 30)) * 60e3;
  const driveKmOf = d => num(d.km) > 0 ? km1(num(d.km)) : (num(d.odoStart) > 0 && num(d.odoEnd) >= num(d.odoStart) ? km1(num(d.odoEnd) - num(d.odoStart)) : 0);
  function workPeriods(all, settings) {
    const s = settingsOf(settings), shifts = live(all.shifts), ids = new Set(shifts.map(x => x.id));
    const loose = live(all.batches).filter(b => !b.shiftId || !ids.has(b.shiftId)).sort((a, b) => num(a.at) - num(b.at));
    const periods = shifts.map(sh => ({ ...sh, kind: 'shift', batches: live(all.batches).filter(b => b.shiftId === sh.id).sort((a, b) => num(a.at) - num(b.at)), drives: [] }));
    let cur = null;
    for (const b of loose) {
      if (!cur || batchStart(b) - cur.end > GAP) { cur = { id: 'w:' + b.id, kind: 'work', derived: true, start: batchStart(b), end: num(b.at), batches: [], drives: [] }; periods.push(cur); }
      cur.batches.push(b); cur.start = Math.min(cur.start, batchStart(b)); cur.end = Math.max(cur.end, num(b.at));
    }
    const kinds = {}, drives = live(all.drives || []).filter(d => num(d.start) > 0).sort((a, b) => num(a.start) - num(b.start));
    const work = periods.filter(p => p.derived), tripIds = new Set(live(all.trips || []).map(t => t.id)), marked = [];
    for (const d of drives) {
      const a = num(d.start), z = num(d.end) || a;
      // your tap wins. A drive turned into a logbook trip is counted by that trip, as long as the trip is still there:
      // with the trip deleted the drive counts as what it was marked, so its km don't vanish from the year.
      // A drive the phone logged while a shift was on comes marked business with that shift's id: it is the shift's
      // driving, so it goes with the shift. As a business drive of its own it was counted twice (the shift's odometer
      // km, then the drive's km again, and its time again in the week's hours).
      const own = d.kind === 'business' && !(d.tripId && tripIds.has(d.tripId)) && d.shiftId && periods.find(p => !p.derived && p.id === d.shiftId);
      if (own) { kinds[d.id] = 'shift'; own.drives.push(d); continue; }
      if (d.kind === 'business' || d.kind === 'personal') { kinds[d.id] = d.tripId && tripIds.has(d.tripId) ? 'trip' : d.kind; marked.push(d); continue; }
      const sh = periods.find(p => !p.derived && (d.shiftId === p.id || (a < (num(p.end) || Date.now()) && z > num(p.start))));
      if (sh) { kinds[d.id] = 'shift'; sh.drives.push(d); continue; }
      const w = work.find(p => a < p.end && z > p.start);
      if (w) { kinds[d.id] = 'work'; w.drives.push(d); continue; }
      // getting there: every drive that ends within 90 minutes of the first batch (a stop for gas on the way included)
      const to = work.find(p => z <= p.start && p.start - z <= NEAR);
      if (to) { kinds[d.id] = 'to-work'; to.drives.push({ ...d, role: 'to' }); continue; }
      // getting home: the first drive within 90 minutes of the last batch, then each one that follows it within 30 minutes
      const home = work.find(p => { if (a < p.end) return false; const h = p.drives.filter(x => x.role === 'home'); return h.length ? a - Math.max(...h.map(x => num(x.end) || num(x.start))) <= 30 * 60e3 : a - p.end <= NEAR; });
      if (home) { kinds[d.id] = 'home'; home.drives.push({ ...d, role: 'home' }); continue; }
      kinds[d.id] = d.end ? 'unsorted' : 'driving';
    }
    // a shift with no odometer readings of its own takes its km from its drives, when each has them
    for (const p of periods.filter(x => !x.derived && x.drives.length)) {
      const ownOdo = num(p.odoStart) > 0 && num(p.odoEnd) >= num(p.odoStart);
      if (!ownOdo && !p.fromDrives && p.drives.every(d => driveKmOf(d) > 0)) { p.fromDrives = true; p.driveKm = km1(sum(p.drives, driveKmOf)); }
    }
    for (const p of work) {
      const ds = p.drives;
      p.commuteKm = km1(sum(ds.filter(d => d.role), driveKmOf));
      p.driveKm = km1(sum(ds, driveKmOf));
      p.fromDrives = ds.length > 0 && ds.every(d => driveKmOf(d) > 0);
      const odoS = ds.map(d => num(d.odoStart)).filter(v => v > 0), odoE = ds.map(d => num(d.odoEnd)).filter(v => v > 0);
      p.odoStart = odoS.length ? Math.min(...odoS) : null; p.odoEnd = odoE.length ? Math.max(...odoE) : null;
      // When a drive in the period has no km, the period's km come from the odometer at its first and last drive. A
      // drive in between that the person marked personal (or business, or a logbook trip, which are counted on their
      // own) is inside that span: its km come off, or a personal errand in the middle of work counted as work km.
      if (!p.fromDrives && p.odoStart != null && p.odoEnd != null) {
        const from = Math.min(...ds.map(d => num(d.start))), to = Math.max(...ds.map(d => num(d.end) || num(d.start)));
        p.markedKm = km1(sum(marked.filter(m => num(m.start) >= from && (num(m.end) || num(m.start)) <= to), driveKmOf));
      }
      if (ds.length) { p.start = Math.min(p.start, ...ds.map(d => num(d.start))); p.end = Math.max(p.end, ...ds.map(d => num(d.end) || num(d.start))); }
    }
    return { periods: periods.sort((a, b) => num(a.start) - num(b.start)), kinds };
  }
  // ---------- drives that belong together ----------
  // The phone logs a new drive at every stop (the car off, then on again). Drives on the same day with a stop of at most
  // joinMinutes between them show as one trip, sorted with one tap. You can join two yourself (joinPrev: true on the
  // later one) or split one (joinPrev: false). -> [{ id, drives, start, end, km, stops, kinds }] newest first
  function driveGroups(all, settings, kinds) {
    const s = settingsOf(settings), gap = Math.max(0, num(s.joinMinutes, 15)) * 60e3;
    kinds = kinds || workPeriods(all, s).kinds;
    const ds = live(all.drives || []).filter(d => num(d.start) > 0).sort((a, b) => num(a.start) - num(b.start));
    const groups = []; let g = null;
    for (const d of ds) {
      const prev = g && g.drives[g.drives.length - 1], pEnd = prev ? num(prev.end) || num(prev.start) : 0;
      const sameDay = prev && dayOf(num(prev.start)) === dayOf(num(d.start)) && num(prev.end) > 0;
      const join = sameDay && (d.joinPrev === true || (d.joinPrev !== false && num(d.start) - pEnd <= gap));
      if (join) g.drives.push(d); else { g = { id: d.id, drives: [d] }; groups.push(g); }
    }
    for (const x of groups) {
      const last = x.drives[x.drives.length - 1];
      x.start = num(x.drives[0].start); x.end = num(last.end) || null;
      x.km = km1(sum(x.drives, driveKmOf)); x.stops = x.drives.length - 1;
      x.kinds = [...new Set(x.drives.map(d => kinds[d.id] || 'unsorted'))];
      x.kind = x.kinds.length === 1 ? x.kinds[0] : x.kinds.includes('unsorted') ? 'unsorted' : x.kinds.includes('personal') ? 'mixed' : 'business';
    }
    return groups.reverse();
  }
  // the reason that goes in the logbook for a delivery drive
  const reasonOf = s => { s = settingsOf(s); const a = (s.apps || []).filter(Boolean); return a.length > 1 ? 'Delivery driving (' + a.join(', ') + ')' : `${a[0] || s.platform} deliveries`; };
  // Drives you tapped Business (not turned into a trip with its own where and why)
  const businessDrives = (all, s) => { const { kinds } = workPeriods(all, s); return live(all.drives || []).filter(d => kinds[d.id] === 'business'); };
  // What Instacart paid: batches you added, and pay you added in one sum (a weekly deposit). Tips are kept apart.
  // Pay gets in two ways: batches added one by one, and pay in one sum (a weekly deposit, typed or picked up from the
  // bank through Budget it). For your main app (the first in Settings) both can describe the same money. What reached
  // the bank is the truth, so a batch counts only until its deposit shows up: a batch with a main-app deposit on its
  // day or in the 10 days after it (a week's work is paid the week after) is left out, and the deposit counts instead.
  // Deposits from your other apps cover nothing, because batches are your main app's.
  const COVER_DAYS = 10;
  const mainAppOf = s => String((s.apps || []).filter(Boolean)[0] || s.platform || '').toLowerCase().trim();
  const isMainPay = (o, s) => { const p = String(o.platform || '').toLowerCase().trim(); return !p || p === mainAppOf(s); };
  const tipsIn = o => Math.min(cents(o.tips), cents(o.amount));
  // -> a test for one batch: has a deposit that pays for it come in?
  function coveredBy(pays, settings) {
    const s = settingsOf(settings), days = live(pays || []).filter(o => isMainPay(o, s) && cents(o.amount) > 0).map(o => String(o.date)).sort();
    return b => { const d = dayOf(num(b.at)), until = addDays(d, COVER_DAYS); return days.some(x => x >= d && x <= until); };
  }
  // -> a test for one pay added in one sum: is there no logged batch behind it? Another app's pay, or a main-app deposit
  // with no batch in the days it pays for. Such pay has no hours, so it counts as money but not in an hourly figure.
  function payWithNoTime(all, settings) {
    const s = settingsOf(settings), batchDays = live(all.batches || []).map(b => dayOf(num(b.at)));
    return o => !(isMainPay(o, s) && batchDays.some(d => o.date >= d && o.date <= addDays(d, COVER_DAYS)));
  }
  // batches and pays: the ones to add up (a year's, a week's); cover: every deposit there is (a batch on December 28
  // can be paid on January 5). -> { total (pay and tips that count), tips, sales (total without tips), batchPay,
  // batchTip (every batch), deposits, both: some batches were left out for their deposits }
  function payParts(batches, pays, settings, cover) {
    const b = live(batches), p = live(pays || []), covered = coveredBy(cover || pays, settings), counted = b.filter(x => !covered(x));
    const batchPay = cents(sum(b, x => x.pay)), batchTip = cents(sum(b, x => x.tip));
    const deposits = cents(sum(p, o => o.amount)), depTips = cents(sum(p, tipsIn)), pay = cents(sum(counted, x => x.pay)), tip = cents(sum(counted, x => x.tip));
    return { total: pay + tip + deposits, tips: tip + depTips, sales: pay + deposits - depTips, batchPay, batchTip, deposits, both: counted.length < b.length };
  }
  // A deposit from the bank (Budget it) comes with no tips, but the batches it pays for say what their tips were. Each
  // batch goes with the first main-app deposit on its day or in the 10 days after (the one coveredBy counts instead of
  // it), and a deposit with no tips typed takes theirs. Without this, once the week's deposit came in its tips turned
  // into sales: the GST/HST watch went over $30,000 on tips (which aren't charged GST/HST) and the year's tips went to $0.
  function depositTips(all, settings) {
    const s = settingsOf(settings), pays = live(all.pay || []), main = pays.filter(o => isMainPay(o, s) && cents(o.amount) > 0).sort((a, b) => String(a.date).localeCompare(String(b.date)));
    const got = new Map();
    for (const b of live(all.batches)) {
      const d = dayOf(num(b.at)), until = addDays(d, COVER_DAYS), o = main.find(x => x.date >= d && x.date <= until);
      if (o && o.tips == null) got.set(o, (got.get(o) || 0) + cents(b.tip));
    }
    return pays.map(o => got.has(o) ? { ...o, tips: Math.min(got.get(o), cents(o.amount)) } : o);
  }
  // Everything that was paid, once, as one list for gstWatch: the batches no deposit has paid for yet, and every deposit.
  const earningsOf = (all, settings) => { const covered = coveredBy(all.pay, settings); return [...live(all.batches).filter(b => !covered(b)),
    ...depositTips(all, settings).map(o => ({ id: o.id, at: new Date(o.date + 'T12:00:00').getTime(), pay: Math.max(0, cents(o.amount) - tipsIn(o)), tip: tipsIn(o) }))]; };
  const businessKmOf = (k, s) => km1(k.batch + (s.claimBetween !== false ? k.between : 0) + (s.claimCommute ? k.commute : 0));
  // What to set aside from each dollar of a shift or a week: the income-tax % from Settings plus CPP, which the year
  // counts on top of it (both halves, as self-employed). A week can't know where the year will end, so it takes the CPP
  // rate the next dollar pays after a job's pay (CPP2 above the first ceiling, none above the second). The week used
  // to leave CPP out: 25% a week, while the year asked for 25% plus about 11.9% of the same net pay.
  // Job pay in Settings is one number, "this year's". It counts for the year it was typed in (jobIncomeYear) and not for
  // a later one: in January 2027 the set-aside and the year's CPP were worked out with 2026's job pay, as if the job had
  // already paid past CPP's ceiling for 2027, so each week set aside 8% for CPP instead of 11.5%. A later year counts no
  // job pay until it's typed again. Typed again, last year's is kept for last year (pastJob), for tax time. Job pay saved
  // before it carried a year counts for every year, as it did.
  const jobPay = (s, year) => { const y = +s.jobIncomeYear || 0, past = s.pastJob && typeof s.pastJob === 'object' ? s.pastJob : {};
    if (+year !== y && past[year] != null) return Math.max(0, cents(past[year]));   // typed for a past year (Settings asks which year from January to June)
    if (!y || +year === y) return Math.max(0, cents(s.jobIncome));
    return +year > y ? 0 : Math.max(0, cents((s.pastJob || {})[year])); };
  const asideRate = (s, year) => { const r = cppFor(year), job = jobPay(s, year);
    return num(s.setAsidePct, 25) / 100 + (job >= r.yampe ? 0 : job >= r.ympe ? r.rate2 : r.rate); };
  const hoursOf = (shift, now = Date.now()) => Math.max(0, (num(shift.end) || now) - num(shift.start)) / 3600e3;
  function shiftSummary(shift, batches, settings, cpk) {
    const s = settingsOf(settings), b = live(batches);
    const k = shiftKm(shift, b), business = businessKmOf(k, s), hours = hoursOf(shift);
    const pay = cents(sum(b, x => x.pay)), tip = cents(sum(b, x => x.tip)), earned = pay + tip;
    cpk = cpk || costPerKm([], s);
    const gas = Math.round(k.total * cpk.gas), wear = Math.round(k.total * cpk.wear);
    const net = earned - gas - wear;
    return { km: k, businessKm: business, hours: Math.round(hours * 100) / 100, batches: b.length, pay, tip, earned, gas, wear, net,
      perHour: hours > 0.05 ? Math.round(net / hours) : null, grossPerHour: hours > 0.05 ? Math.round(earned / hours) : null,
      perKm: k.total > 0 ? Math.round(earned / k.total) : null,
      setAside: Math.max(0, Math.round((earned - gas) * asideRate(s, yearOf(num(shift.start) || Date.now())))) };
  }

  // ---------- one batch, before accepting it ----------
  function batchCheck({ pay = 0, tip = 0, km = 0, minutes = 0 } = {}, settings, cpk) {
    const s = settingsOf(settings); cpk = cpk || costPerKm([], s);
    const earned = cents(pay) + cents(tip), car = Math.round(num(km) * cpk.total), net = earned - car;
    const perHour = num(minutes) > 0 ? Math.round(net * 60 / num(minutes)) : null;
    const min = minWageFor(dayOf()).cents;
    const verdict = perHour == null ? (num(km) > 0 && net / num(km) >= 100 ? 'good' : 'unknown') : perHour >= num(s.goalPerHour, 2500) ? 'good' : perHour >= min ? 'ok' : 'low';
    return { earned, car, net, perHour, perKm: num(km) > 0 ? Math.round(earned / num(km)) : null, verdict };
  }

  // ---------- an offer on the phone's screen ----------
  // The words of an offer card (Instacart, Uber Eats, DoorDash, Skip and the like), as an iPhone reads them from a
  // screenshot (Shortcuts "Extract Text from Image") or as pasted: pay, km, minutes, items, how many orders.
  // Read the way the apps lay their cards out in Canada: the biggest dollar amount is the offer (lines about today's
  // or the week's earnings are left out), distances add up (to the store + the trip) unless one says "total", miles
  // become km, and "Deliver by 7:40 PM" gives the minutes when no minutes are shown.
  const OFFER_APPS = [['instacart', 'Instacart'], ['doordash', 'DoorDash'], ['dasher', 'DoorDash'], ['uber', 'Uber Eats'], ['skip', 'Skip'], ['spark', 'Spark'], ['amazon flex', 'Amazon Flex']];
  const NOT_OFFER = /\b(today|tonight|this week|last week|weekly|balance|wallet|cash ?out|so far|earned|goal|quest|challenge)\b/i;
  const numIn = s => parseFloat(String(s).replace(',', '.'));
  function parseOffer(text, now = Date.now()) {
    const t = String(text == null ? '' : text).slice(0, 8000).replace(/[  ]/g, ' ');
    const lines = t.split(/\r?\n|\s{3,}/).map(l => l.trim()).filter(Boolean), low = t.toLowerCase();
    let app = null; for (const [w, n] of OFFER_APPS) if (low.includes(w)) { app = n; break; }
    const amounts = [];
    for (const l of lines) {
      if (NOT_OFFER.test(l)) continue;
      for (const m of l.matchAll(/(\+\s*)?(?:CA\$|C\$|\$)\s?(\d{1,4}(?:[.,]\d{2})?)(?!\d)|(?<![\d.,])(\d{1,4}[.,]\d{2})\s?\$/g)) {
        const v = Math.round(numIn(m[2] || m[3]) * 100);
        if (v > 0 && v < 100000) amounts.push({ v, plus: !!m[1] });
      }
    }
    const mains = amounts.filter(a => !a.plus), pay = (mains.length ? mains : amounts).reduce((a, x) => Math.max(a, x.v), 0) || null;
    // distances and minutes: a line that says "total" wins, otherwise they add up (to the pickup + the trip)
    const pick = (re, val) => {
      const found = []; for (const l of lines) for (const m of l.matchAll(re)) { const v = val(m); if (v > 0) found.push({ v, total: /total/i.test(l) }); }
      if (!found.length) return null;
      const tot = found.find(f => f.total); return tot ? tot.v : found.reduce((a, f) => a + f.v, 0);
    };
    let km = pick(/(\d{1,3}(?:[.,]\d{1,2})?)\s?(km|kilomet(?:er|re)s?|mi|miles?)\b/gi, m => numIn(m[1]) * (/^mi/i.test(m[2]) ? 1.609 : 1));
    if (km != null) km = km1(km);
    let minutes = pick(/(?:(\d{1,2})\s?(?:h|hr|hrs|hours?)\.?\s*)?(\d{1,3})\s?(?:min|mins|minutes)\b|(\d{1,2})\s?(?:h|hr|hrs|hours?)\b(?!\s*\d)/gi,
      m => m[3] ? +m[3] * 60 : (+(m[1] || 0)) * 60 + +m[2]);
    let by = null;
    const bm = t.match(/(?:deliver|drop[- ]?off|arrive)\w*\s+by\s+(\d{1,2}):(\d{2})\s?([ap])?\.?m?\.?/i);
    if (bm) {
      let h = +bm[1] % 12; if (bm[3] && /p/i.test(bm[3])) h += 12; if (!bm[3] && +bm[1] === 12) h = 12;
      const d = new Date(now); d.setHours(h, +bm[2], 0, 0);
      let at = d.getTime(); while (at <= now) at += bm[3] ? 24 * 3600e3 : 12 * 3600e3;
      by = at; if (minutes == null && at - now <= 4 * 3600e3) minutes = Math.round((at - now) / 60e3);
    }
    if (minutes != null && (minutes <= 0 || minutes > 600)) minutes = null;
    const im = low.match(/(\d{1,3})\s?(?:items?|articles?)\b/), um = low.match(/(\d{1,3})\s?units?\b/), om = low.match(/(\d)\s?(?:orders|deliveries|stops|drop-?offs|customers|commandes|livraisons)\b/);
    return { app, pay, km, minutes, items: im ? +im[1] : null, units: um ? +um[1] : null, orders: om ? +om[1] : null,
      shop: !!(im || um) && !/delivery only|deliver only/i.test(t), deliverBy: by };
  }
  // When the card shows no minutes: about 2 minutes a km in town (30 km/h), plus the shop (8 minutes to start and
  // check out and about a minute an item, units when shown) or 5 minutes waiting at a restaurant, plus 4 a drop-off.
  function guessMinutes(o) {
    const orders = Math.max(1, num(o.orders, 1) || 1), items = num(o.units, 0) || num(o.items, 0);
    return Math.round(num(o.km) * 2 + (o.shop || items ? 8 + items : 5) + orders * 4);
  }
  // offerCheck: the offer's words (or what parseOffer read, maybe corrected) -> the batchCheck numbers and one sentence
  // short enough for an iPhone notification or Siri to say. ok false when the pay or the km couldn't be read.
  function offerCheck(input, settings, cpk, now = Date.now()) {
    const o = typeof input === 'object' && input ? { ...input } : parseOffer(input, now), s = settingsOf(settings);
    const whole = c => (c < 0 ? '-$' : '$') + Math.abs(Math.round(c / 100));
    if (!o.pay) return { ...o, ok: false, say: 'Couldn’t find the pay. Try again with the offer on the screen.' };
    if (o.km == null || !(o.km > 0)) return { ...o, ok: false, say: `Found ${money(o.pay)} but not the km. Try again with the whole offer on the screen.` };
    const guessed = !(o.minutes > 0), minutes = guessed ? guessMinutes(o) : o.minutes;
    const r = batchCheck({ pay: o.pay, km: o.km, minutes }, s, cpk);
    const how = `${whole(r.net)} left for ${o.km} km${guessed ? `, about ${minutes} min` : ` in ${minutes} min`}`;
    const say = r.verdict === 'good' ? `Take it: ${whole(r.perHour)} an hour after gas and wear. ${how}.`
      : r.verdict === 'ok' ? `Maybe: ${whole(r.perHour)} an hour after gas and wear, under your ${whole(s.goalPerHour)} goal. ${how}.`
      : `Skip it: ${whole(r.perHour)} an hour after gas and wear, under minimum wage. ${how}.`;
    return { ...o, ok: true, minutes, guessed, ...r, say };
  }

  // ---------- Ontario minimum pay for time on an assignment ----------
  function minWageFor(day) { let w = MIN_WAGE[0]; for (const m of MIN_WAGE) if (String(day) >= m.from) w = m; return w; }
  // How far a batch's pay (tips left out, as the law says) fell under the minimum for its minutes. 0 when it didn't.
  function shortOf(batch) {
    const min = num(batch.minutes); if (!(min > 0)) return 0;
    const need = Math.round(minWageFor(dayOf(num(batch.at) || Date.now())).cents * min / 60);
    return Math.max(0, need - cents(batch.pay));
  }

  // ---------- the year ----------
  // What a cost kind counts as. car: shared with personal driving, so only the business % counts.
  // full: only bought for the work, so all of it counts. own: its own % (a phone: Settings, or the cost's pct).
  const KINDS = {
    gas: { name: 'Gas', car: true }, maintenance: { name: 'Maintenance', car: true }, repair: { name: 'Repairs', car: true },
    tires: { name: 'Tires', car: true }, insurance: { name: 'Insurance', car: true }, registration: { name: 'Licence and registration', car: true },
    interest: { name: 'Car loan interest', car: true }, lease: { name: 'Lease payments', car: true }, carwash: { name: 'Car washes', car: true },
    parking: { name: 'Parking', full: true }, tolls: { name: 'Tolls', full: true }, supplies: { name: 'Bags and supplies', full: true },
    phone: { name: 'Phone and data', own: 50 }, other: { name: 'Other', full: true }
  };
  const costPctOf = c => { const k = KINDS[c.kind] || KINDS.other; return c.pct != null && num(c.pct) >= 0 && num(c.pct) <= 100 ? num(c.pct) / 100 : k.own != null ? k.own / 100 : null; };

  // Odometer readings for a year: the typed ones (year start/end, any day) and every shift's start and end.
  function readingsIn(year, all) {
    const out = [];
    for (const r of live(all.odo)) if (yearOf(num(r.at)) === year && num(r.km) > 0) out.push({ at: num(r.at), km: num(r.km), why: r.why || 'typed' });
    for (const sh of live(all.shifts)) {
      if (yearOf(num(sh.start)) === year && num(sh.odoStart) > 0) out.push({ at: num(sh.start), km: num(sh.odoStart), why: 'shift start' });
      if (sh.end && yearOf(num(sh.end)) === year && num(sh.odoEnd) > 0) out.push({ at: num(sh.end), km: num(sh.odoEnd), why: 'shift end' });
    }
    for (const d of live(all.drives || [])) {
      if (yearOf(num(d.start)) === year && num(d.odoStart) > 0) out.push({ at: num(d.start), km: num(d.odoStart), why: 'drive start' });
      if (d.end && yearOf(num(d.end)) === year && num(d.odoEnd) > 0) out.push({ at: num(d.end), km: num(d.odoEnd), why: 'drive end' });
    }
    // the odometer typed with a fill-up is a reading too (latestOdo counts it already): someone without the car linked
    // who types it at the pump had no total km for the year, so every car cost counted $0
    for (const c of live(all.costs)) if (yearOf(c.date) === year && num(c.odo) > 0) out.push({ at: new Date(c.date + 'T12:00:00').getTime(), km: num(c.odo), why: 'fill-up' });
    return out.sort((a, b) => a.at - b.at);
  }

  // Depreciation (CCA) on the car, Class 10 or 10.1, from the year business use began up to `year`.
  // The car counts at its value when business use began (the lower of cost and value then), capped at the ceiling.
  // Half the rate in the first year. CCA is worked out on the whole car; only the business % is claimed, but the
  // whole amount comes off what is left. Leased cars have no CCA (their lease payments count instead).
  function ccaFor(year, settings, pctByYear) {
    const s = settingsOf(settings), car = s.car, start = yearOf(car.businessStart);
    if (car.paid === 'lease' || !(cents(car.value) > 0) || !start || year < start) return { cca: 0, claim: 0, cls: null, capital: 0, ucc: 0 };
    const ceiling = limitsFor(start).ccaCeiling, capital = Math.min(cents(car.value), ceiling), cls = cents(car.value) > ceiling ? '10.1' : '10';
    let ucc = capital, cca = 0, claim = 0;
    for (let y = start; y <= year; y++) {
      cca = Math.round(ucc * CCA_RATE * (y === start ? 0.5 : 1));
      claim = Math.round(cca * num(pctByYear(y), 0));
      if (y < year) ucc -= cca;
    }
    return { cca, claim, cls, capital, ucc };
  }

  function cppOn(net, year, jobIncome = 0) {
    const r = cppFor(year), job = Math.max(0, cents(jobIncome)), n = Math.max(0, cents(net));
    // what the job already covered comes off the room; the exemption is used once
    const base = Math.max(0, Math.min(job + n, r.ympe) - Math.max(job, r.exempt));
    const second = Math.max(0, Math.min(job + n, r.yampe) - Math.max(job, r.ympe));
    return Math.round(base * r.rate + second * r.rate2);
  }

  function yearSummary(year, all, settings, now = Date.now()) {
    year = +year; const s = settingsOf(settings);
    const shifts = workPeriods(all, s).periods.filter(x => yearOf(num(x.start)) === year);
    const batches = live(all.batches).filter(b => yearOf(num(b.at)) === year);
    const trips = live(all.trips).filter(t => yearOf(t.date) === year);
    const costs = live(all.costs).filter(c => yearOf(c.date) === year);
    let businessKm = 0, batchKm = 0, betweenKm = 0, commuteKm = 0, hours = 0;
    for (const sh of shifts) { const k = shiftKm(sh, sh.batches); businessKm += businessKmOf(k, s); batchKm += k.batch; betweenKm += k.between; commuteKm += k.commute; hours += hoursOf(sh, now); }
    const tripKm = sum(trips, t => t.km), bizDrives = businessDrives(all, s).filter(d => yearOf(num(d.start)) === year), driveKm = kmOfDrives(bizDrives);
    businessKm = km1(businessKm + tripKm + driveKm);
    const readings = readingsIn(year, all);
    const first = readings[0], last = readings[readings.length - 1];
    const totalKm = readings.length >= 2 ? km1(last.km - first.km) : 0;
    const usePct = totalKm > 0 ? Math.min(1, businessKm / totalKm) : 0;
    // CRA wants the odometer at the start and end of the year (or from when business use began)
    const begin = s.car.businessStart && yearOf(s.car.businessStart) === year ? s.car.businessStart : `${year}-01-01`;
    const missingStart = !first || dayOf(first.at) > addDays(begin, 14);
    const yearOver = dayOf(now) > `${year}-12-31`;
    const missingEnd = yearOver && (!last || dayOf(last.at) < `${year}-12-17`);
    // pay in one sum counts in the year it landed, or with payYear 'earned' in the year it was earned (payForYear)
    const pay = cents(sum(batches, b => b.pay)), tip = cents(sum(batches, b => b.tip)), paid = payForYear(year, all, s),
      parts = payParts(batches, paid, s, all.pay), income = parts.total;   // a batch and the deposit that paid for it count once
    const lump = cents(sum(paid.filter(payWithNoTime(all, s)), o => o.amount));   // pay with no logged hours behind it: income, but not in the hourly figure
    // costs, line by line
    const lim = limitsFor(yearOf(s.car.businessStart) || year), months = monthsOfBusiness(year, s);
    const lines = {};
    for (const c of costs) {
      const k = KINDS[c.kind] ? c.kind : 'other', l = lines[k] = lines[k] || { kind: k, name: KINDS[k].name, paid: 0, claim: 0 };
      l.paid += cents(c.amount);
    }
    for (const l of Object.values(lines)) {
      const k = KINDS[l.kind];
      let base = l.paid;
      if (l.kind === 'interest') base = Math.min(base, lim.interestPerMonth * months);
      if (l.kind === 'lease') base = Math.min(base, lim.leasePerMonth * months);
      if (k.car) l.claim = Math.round(base * usePct);
      else if (k.full) l.claim = base;
      else l.claim = Math.round(sum(costs.filter(c => c.kind === l.kind), c => cents(c.amount) * costPctOf(c)));
      l.capped = base < l.paid;
    }
    const useFor = y => y === year ? usePct : num((s.pastUse || {})[y], usePct);
    const cca = ccaFor(year, s, useFor);
    const expenses = sum(Object.values(lines), l => l.claim) + cca.claim;
    const net = income - expenses;
    const cpp = cppOn(net, year, jobPay(s, year));
    const tax = Math.max(0, Math.round(net * num(s.setAsidePct, 25) / 100));
    return { year, shifts: shifts.length, batches: batches.length, hours: Math.round(hours * 10) / 10, pay, tip, income,
      km: { business: businessKm, total: totalKm, batch: km1(batchKm), between: km1(betweenKm), commute: km1(commuteKm), trips: km1(tripKm), drives: driveKm },
      drives: bizDrives.length, deposits: cents(sum(paid, o => o.amount)), incomeTips: parts.tips, countedOnce: parts.both,
      usePct, usePctText: pct(usePct) + '%', readings: { first: first || null, last: last || null, count: readings.length, missingStart, missingEnd },
      lines: Object.values(lines).sort((a, b) => b.claim - a.claim), cca, expenses, net, cpp, tax, setAside: Math.max(0, cpp + tax),
      lump, perHour: hours > 0 ? Math.round((income - lump - sum(Object.values(lines).filter(l => l.kind === 'gas'), l => l.paid)) / hours) : null };
  }
  // ---------- car costs found in the bank (through Budget it) ----------
  // A charge's name -> which cost it is. sure: it is the car's for certain (a gas station, over $15), so it is added by
  // itself; everything else waits for one tap, Work or Not work (insurance could be the apartment's, parking could be personal).
  const COST_RULES = [
    ['gas', true, /\b(petro[- ]?canada|esso|shell|ultramar|pioneer|husky|costco gas|canadian tire gas|gas ?bar|mobil|circle k|irving|sunoco|chevron|on the run|fas gas|macewen|gas station)\b/i],
    ['insurance', false, /\b(insurance|assurance|intact|aviva|desjardins|belair|sonnet|allstate|co-?operators|economical|wawanesa|definity|onlia|echelon|square one|td insur)\b/i],
    ['parking', false, /\b(parking|impark|indigo park|green ?p\b|honk|paybyphone|precise parklink|easypark|parkplus|city of [a-z]+ parking)\b/i],
    ['tolls', false, /\b(407 ?etr|407etr|highway 407)\b/i],
    ['carwash', false, /\b(car ?wash|carwash|autowash|auto spa)\b/i],
    ['maintenance', false, /\b(hyundai|jiffy lube|mr\.? lube|midas|kal tire|fountain tire|active green|speedy auto|great canadian oil|oil change|canadian tire auto|ok tire|monro|meineke|firestone|goodyear|tire ?shop)\b/i],
    ['registration', false, /\b(service ?ontario|serviceontario|licence plate|vehicle permit)\b/i],
    ['phone', false, /\b(rogers|bell mobility|telus|fido|koodo|freedom mobile|virgin plus|chatr|public mobile|lucky mobile)\b/i]
  ];
  function costMatch(name, cents_) {
    const n = String(name || ''), a = Math.abs(cents(cents_));
    if (!(a > 0)) return null;
    for (const [kind, sure, re] of COST_RULES) if (re.test(n)) return { kind, sure: sure && a >= 1500, name: (KINDS[kind] || KINDS.other).name };
    return null;
  }

  // ---------- getting the most back ----------
  // What the write-offs are worth, and what would add to them. The tax saved is the difference between what you'd set
  // aside with no expenses at all and what you set aside now (CPP and your income-tax %). Each find says what it could
  // add, worked out by running the year again with that one thing fixed. -> { saved, writeOffs, usePct, finds: [...] }
  const MONTHLY = [['insurance', 'Insurance'], ['interest', 'Car loan interest'], ['lease', 'Lease payment'], ['phone', 'Phone bill']];
  function taxSaver(year, all, settings, now = Date.now()) {
    year = +year; const s = settingsOf(settings), r = yearSummary(year, all, s, now);
    // a loss from driving comes off your other income (a job), so with job pay it still lowers tax, at your income-tax %
    const jobCents = jobPay(s, year), job = jobCents > 0, pctTax = num(s.setAsidePct, 25) / 100;
    const owed = net => cppOn(net, year, jobCents) + (net > 0 || job ? Math.round(Math.max(net, -jobCents) * pctTax) : 0);
    const saved = Math.max(0, owed(r.income) - owed(r.net));
    // a write-off's worth in tax, at the rate the last dollars are taxed (so it is right even before pay has come in)
    const rate = r.net > 0 ? (owed(r.net) - owed(Math.max(0, r.net - 10000))) / Math.min(10000, r.net) : job ? pctTax : pctTax + cppFor(year).rate;
    const worth = c => Math.max(0, Math.round(c * Math.max(0, Math.min(0.6, rate))));
    const again = (a2, s2) => worth(yearSummary(year, a2, s2 || s, now).expenses - r.expenses);
    const finds = [], today = dayOf(now), thisYear = yearOf(today) === year;
    const add = (key, title, body, act, gain, extra) => finds.push({ key, title, body, act, gain: gain > 0 ? gain : null, ...(extra || {}) });
    // 1. nothing car-related counts without the two odometer readings
    if (r.readings.missingStart) add('odo', 'Add the odometer for the start of the year', 'Car costs only count by your business-use %, and that needs the reading at the start.', 'odo', null, { must: true });
    // 2. drives waiting to be sorted
    const kinds = workPeriods(all, s).kinds, open = live(all.drives || []).filter(d => kinds[d.id] === 'unsorted' && yearOf(num(d.start)) === year);
    if (open.length) {
      const km = km1(sum(open, driveKmOf)), trips = driveGroups(all, s, kinds).filter(g => g.kind === 'unsorted' && yearOf(g.start) === year).length;
      const as = { ...all, drives: (all.drives || []).map(d => kinds[d.id] === 'unsorted' ? { ...d, kind: 'business' } : d) };
      add('sort', `Sort ${trips} trip${trips === 1 ? '' : 's'} (${km} km)`, 'Every work km raises the share of your car costs that counts.', 'drives', again(as), { km, trips });
    }
    // 3. the car's value, for depreciation
    if (s.car.paid !== 'lease' && !(cents(s.car.value) > 0)) add('value', 'Add what the car is worth', 'Depreciation is often the biggest write-off, and it needs the car’s value when you started.', 'settings', null, { must: true });
    // job pay typed for an earlier year doesn't count this year (jobPay): say so, so it can be typed again
    if (thisYear && cents(s.jobIncome) > 0 && +s.jobIncomeYear && +s.jobIncomeYear < year) add('job', `Add your job pay for ${year}`, `The job pay in Settings is for ${s.jobIncomeYear}. Until it’s typed for ${year}, CPP and the set-aside count no job pay.`, 'settings', null);
    if (!s.car.businessStart) add('start', 'Set the day you started driving for work', 'The logbook and depreciation count from then.', 'settings', null, { must: true });
    // 4. bills that come every month and aren't in for this month (one tap adds the same as last time)
    if (thisYear) for (const [kind, name] of MONTHLY) {
      if (kind === 'interest' && s.car.paid !== 'loan') continue; if (kind === 'lease' && s.car.paid !== 'lease') continue;
      const mine = live(all.costs).filter(c => c.kind === kind).sort((a, b) => String(b.date).localeCompare(String(a.date))), last = mine[0];
      if (last && (String(last.date).slice(0, 7) === today.slice(0, 7) || cents(last.amount) >= 60000 && addDays(last.date, 365) > today)) continue;   // in this month, or paid for the year
      if (last && addDays(last.date, 25) > today) continue;
      const amount = last ? cents(last.amount) : 0;
      const gain = amount ? again({ ...all, costs: [...(all.costs || []), { id: '?', kind, amount, date: today }] }) : null;
      add('bill:' + kind, last ? `${name} for ${monthName(today)}` : `Add your ${name.toLowerCase()}`, last ? `Last time ${money(amount)} on ${last.date}. One tap adds the same.` : kind === 'phone' ? 'Half of a phone plan you also use for work counts.' : kind === 'interest' ? 'The interest part of your car payments counts (up to the CRA’s monthly limit).' : 'Your business-use % of it counts.',
        'bill:' + kind, gain, { kind, amount: amount || null, last: last ? last.date : null });
    }
    // 5. gas with no receipts lately, while the work km keep coming
    if (thisYear) {
      const lastGas = live(all.costs).filter(c => c.kind === 'gas').map(c => String(c.date)).sort().pop();
      const recent = km1(sum(live(all.drives || []).filter(d => num(d.start) > now - 14 * 864e5 && ['business', 'work', 'to-work', 'home', 'shift', 'trip'].includes(kinds[d.id])), driveKmOf));
      if (recent >= 100 && (!lastGas || addDays(lastGas, 14) < today)) add('gas', 'Add your gas', `${recent} work km in two weeks and no fill-up added.`, 'gas', worth(Math.round(recent * costPerKm(all.costs, s).gas * r.usePct)) || null);
    }
    // 6. receipts: the CRA can refuse a cost with no receipt
    const bare = live(all.costs).filter(c => yearOf(c.date) === year && !c.photo && cents(c.amount) >= 3000 && c.kind !== 'interest').length;
    if (bare) add('receipts', `${bare} cost${bare === 1 ? ' has' : 's have'} no receipt photo`, 'Keep receipts for six years. A photo here is enough.', 'costs', null, { keep: true });
    finds.sort((a, b) => (b.must ? 1 : 0) - (a.must ? 1 : 0) || (a.keep ? 1 : 0) - (b.keep ? 1 : 0) || (b.gain || 0) - (a.gain || 0));
    return { year, saved, covered: r.net <= 0 && !job && r.income > 0, writeOffs: r.expenses, income: r.income, net: r.net, setAside: r.setAside, usePct: r.usePct, usePctText: r.usePctText, rate: Math.round(rate * 100), more: sum(finds, f => f.gain || 0), finds };
  }
  const monthName = day => new Date(day + 'T12:00:00').toLocaleDateString('en-CA', { month: 'long' });
  const addDays = (day, n) => { const d = new Date(day + 'T12:00:00'); d.setDate(d.getDate() + n); return dayOf(d.getTime()); };
  // months of the year the car was in business use (interest and lease limits are per month)
  function monthsOfBusiness(year, s) {
    const st = s.car.businessStart; if (!st || yearOf(st) < year) return 12; if (yearOf(st) > year) return 0;
    return 12 - (+st.slice(5, 7)) + 1;
  }
  function groupBatches(batches) { const by = {}; for (const b of live(batches)) (by[b.shiftId] = by[b.shiftId] || []).push(b); return by; }

  // ---------- GST/HST: the small-supplier line ----------
  // Instacart pay (tips aren't charged GST/HST) in the current calendar quarter and the three before it.
  function gstWatch(batches, now = Date.now(), registered = false) {
    const q = quarterOf(dayOf(now));
    const total = cents(sum(live(batches).filter(b => { const bq = quarterOf(dayOf(num(b.at))); return bq <= q && bq > q - 4; }), b => b.pay));
    const one = cents(sum(live(batches).filter(b => quarterOf(dayOf(num(b.at))) === q), b => b.pay));
    return { total, quarter: one, line: GST_LINE, left: Math.max(0, GST_LINE - total), registered: !!registered,
      state: registered ? 'registered' : total > GST_LINE || one > GST_LINE ? 'over' : total >= GST_NEAR ? 'near' : 'fine' };
  }

  // ---------- car care, by km ----------
  const CARE = [
    { key: 'oil', name: 'Oil change' }, { key: 'rotate', name: 'Tire rotation' },
    { key: 'cabin', name: 'Cabin air filter' }, { key: 'brakes', name: 'Brake check' }
  ];
  function maintenance(settings, odoNow) {
    const m = settingsOf(settings).maint, now = num(odoNow);
    return CARE.map(c => {
      const every = num(m[c.key + 'Every']), last = m[c.key + 'Last'] == null ? null : num(m[c.key + 'Last']);
      if (!(every > 0)) return null;
      if (last == null || !(now > 0)) return { key: c.key, name: c.name, every, last, due: null, left: null, state: 'unknown' };
      const due = last + every, left = Math.round(due - now);
      return { key: c.key, name: c.name, every, last, due, left, state: left <= 0 ? 'due' : left <= 1000 ? 'soon' : 'fine' };
    }).filter(Boolean);
  }
  // The newest odometer reading anywhere: a shift, a typed reading or a fill-up
  function latestOdo(all) {
    let best = null;
    const see = (at, km) => { if (num(km) > 0 && (!best || num(at) > best.at)) best = { at: num(at), km: num(km) }; };
    for (const r of live(all.odo)) see(r.at, r.km);
    for (const sh of live(all.shifts)) { see(sh.start, sh.odoStart); if (sh.end) see(sh.end, sh.odoEnd); }
    for (const d of live(all.drives || [])) { see(d.start, d.odoStart); if (d.end) see(d.end, d.odoEnd); }
    for (const c of live(all.costs)) if (c.odo) see(new Date(c.date + 'T12:00:00').getTime(), c.odo);
    return best;
  }

  // ---------- when and where it pays ----------
  // Each shift's net pay and hours spread over the hours of the week it ran in: grid[weekday 0=Mon][hour] = { hours, net }.
  function bestTimes(all, settings, cpk) {
    const grid = Array.from({ length: 7 }, () => Array.from({ length: 24 }, () => ({ hours: 0, net: 0 })));
    for (const sh of workPeriods(all, settings).periods) {
      if (!sh.end || !(num(sh.end) > num(sh.start))) continue;
      const sum1 = shiftSummary(sh, sh.batches, settings, cpk), len = num(sh.end) - num(sh.start);
      for (let t = num(sh.start); t < num(sh.end);) {
        const d = new Date(t), next = new Date(d.getFullYear(), d.getMonth(), d.getDate(), d.getHours() + 1).getTime(), part = Math.min(next, num(sh.end)) - t;
        const cell = grid[(d.getDay() + 6) % 7][d.getHours()];
        cell.hours += part / 3600e3; cell.net += sum1.net * part / len;
        t = next;
      }
    }
    for (const row of grid) for (const c of row) { c.hours = Math.round(c.hours * 100) / 100; c.net = Math.round(c.net); c.perHour = c.hours >= 0.5 ? Math.round(c.net / c.hours) : null; }
    return grid;
  }
  function byStore(batches) {
    const m = {};
    for (const b of live(batches)) {
      const k = String(b.store || 'Unknown').trim() || 'Unknown', x = m[k] = m[k] || { store: k, n: 0, pay: 0, tip: 0, km: 0, minutes: 0, timed: 0, driven: 0 };
      const got = cents(b.pay) + cents(b.tip);
      x.n++; x.pay += cents(b.pay); x.tip += cents(b.tip); x.km += num(b.km); x.minutes += num(b.minutes);
      // per hour and per km are worked out from the batches that have a time or a distance: a batch logged without
      // its minutes used to add its pay to the hourly figure and no time (two $20 batches, one of them timed at an
      // hour, read as $40 an hour)
      if (num(b.minutes) > 0) x.timed += got;
      if (num(b.km) > 0) x.driven += got;
    }
    return Object.values(m).map(({ timed, driven, ...x }) => ({ ...x, km: km1(x.km), avg: Math.round((x.pay + x.tip) / x.n), perKm: x.km > 0 ? Math.round(driven / x.km) : null,
      perHour: x.minutes > 0 ? Math.round(timed * 60 / x.minutes) : null })).sort((a, b) => (b.perHour ?? -1) - (a.perHour ?? -1) || b.avg - a.avg);
  }

  // ---------- the CRA logbook ----------
  // One row per business trip: each shift (its business km, the stores it went to) and each other trip typed in.
  function logRows(year, all, settings) {
    const s = settingsOf(settings), rows = [];
    for (const sh of workPeriods(all, s).periods.filter(x => yearOf(num(x.start)) === +year)) {
      const b = sh.batches, k = shiftKm(sh, b), stores = [...new Set(b.map(x => String(x.store || '').trim()).filter(Boolean))];
      rows.push({ date: dayOf(num(sh.start)), kind: sh.derived ? 'work' : 'shift', id: sh.id,
        destination: stores.length ? stores.join(', ') + ' and customers' : 'Customers',
        reason: `${sh.platform ? sh.platform + ' deliveries' : reasonOf(s)} (${b.length} batch${b.length === 1 ? '' : 'es'})`,
        odoStart: num(sh.odoStart) || null, odoEnd: num(sh.odoEnd) || null, km: businessKmOf(k, s), totalKm: k.total,
        batchKm: k.batch, betweenKm: k.between, commuteKm: k.commute });
    }
    // business drives you tapped, one row per trip (drives joined by short stops share a row)
    const kinds = workPeriods(all, s).kinds;
    for (const g of driveGroups(all, s, kinds)) {
      const ds = g.drives.filter(d => kinds[d.id] === 'business' && yearOf(num(d.start)) === +year); if (!ds.length) continue;
      const k = kmOfDrives(ds), first = ds[0], last = ds[ds.length - 1];
      rows.push({ date: dayOf(num(first.start)), kind: 'drive', id: first.id, destination: String(first.to || 'Stores and customers'), reason: String(first.reason || reasonOf(s)),
        odoStart: num(first.odoStart) || null, odoEnd: num(last.odoEnd) || null, km: k, totalKm: k, stops: ds.length - 1, time: num(first.start) });
    }
    for (const t of live(all.trips).filter(x => yearOf(x.date) === +year))
      rows.push({ date: t.date, kind: 'trip', id: t.id, destination: String(t.to || ''), reason: String(t.reason || 'Business'), odoStart: null, odoEnd: null, km: km1(t.km), totalKm: km1(t.km) });
    return rows.sort((a, b) => a.date.localeCompare(b.date) || num(a.time) - num(b.time));
  }
  const csvCell = v => { const t = v == null ? '' : String(v); return /^[=+\-@\t\r]/.test(t) ? `"'${t.replace(/"/g, '""')}"` : /[",\n]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t; };
  const toCsv = (head, rows) => [head, ...rows].map(r => r.map(csvCell).join(',')).join('\r\n') + '\r\n';

  // ---------- weeks ----------
  function weekSummary(all, settings, day = dayOf(), cpk) {
    const start = weekStart(day), end = addDays(start, 7);
    // (worked out once: the log on the page asks for every week it shows, and each call sorts every drive and shift)
    const wp = workPeriods(all, settings), shifts = wp.periods.filter(sh => { const d = dayOf(num(sh.start)); return d >= start && d < end; });
    const t = { start, end: addDays(start, 6), shifts: shifts.length, batches: 0, hours: 0, earned: 0, lump: 0, tip: 0, gas: 0, wear: 0, net: 0, km: 0, businessKm: 0, setAside: 0, short: 0 };
    const set_ = settingsOf(settings), pctAside = asideRate(set_, yearOf(start));
    for (const sh of shifts) {
      const x = shiftSummary(sh, sh.batches, settings, cpk);
      // the hours as they are, rounded once at the end: each period's hours rounded to 0.01 first made three 50-minute
      // periods at $27.71 an hour add up to a week at $27.82 an hour
      t.batches += x.batches; t.hours += hoursOf(sh); t.earned += x.earned; t.tip += x.tip; t.gas += x.gas; t.wear += x.wear; t.net += x.net; t.km += x.km.total; t.businessKm += x.businessKm; t.setAside += x.setAside;
      for (const b of sh.batches) t.short += shortOf(b);
    }
    const c = cpk || costPerKm(all.costs || [], settings);
    const bizDs = live(all.drives || []).filter(x => wp.kinds[x.id] === 'business'), bizKm = countedKm(bizDs);   // businessDrives, with the kinds above; overlapping ones count once
    for (const d of bizDs) {
      const dd = dayOf(num(d.start)); if (dd < start || dd >= end) continue;
      const k = num(bizKm.get(d.id)), gas = Math.round(k * c.gas), wear = Math.round(k * c.wear);
      t.km += k; t.businessKm += k; t.drives = (t.drives || 0) + 1; t.gas += gas; t.wear += wear; t.net -= gas + wear; t.setAside -= Math.round(gas * pctAside);
      t.hours += Math.max(0, (num(d.end) || num(d.start)) - num(d.start)) / 3600e3;
    }
    // Logbook trips (typed in, or a drive sorted business with where and why) count in their week too, as they do in the
    // year. A drive sorted with where and why used to drop out of the week: its km, gas and wear went to $0, while the
    // same drive tapped plain Business counted.
    const tripDrives = live(all.drives || []).filter(d => wp.kinds[d.id] === 'trip');
    for (const tr of live(all.trips || [])) {
      if (!(String(tr.date) >= start && String(tr.date) < end)) continue;
      const k = km1(tr.km), gas = Math.round(k * c.gas), wear = Math.round(k * c.wear);
      t.km += k; t.businessKm += k; t.trips = (t.trips || 0) + 1; t.gas += gas; t.wear += wear; t.net -= gas + wear; t.setAside -= Math.round(gas * pctAside);
      for (const d of tripDrives.filter(x => x.tripId === tr.id)) t.hours += Math.max(0, (num(d.end) || num(d.start)) - num(d.start)) / 3600e3;
    }
    // A week shows the work done in it: its batches, whether or not their deposit has come in. Pay added in one sum counts
    // in the week it came only when no batch stands for it: another app's pay, or a deposit with no batch logged in the
    // days it pays for. (A deposit used to count in the week it landed, on top of that week's batches it had not reached
    // yet, and the batches it paid for dropped out of their own week: with pay every Wednesday, "Last week" on Monday
    // morning read half as much again as was earned, and a week went to $0 once it was paid. The year still counts the
    // deposit and not its batches, see payParts.)
    const noTime = payWithNoTime(all, set_);
    for (const o of live(all.pay || [])) if (o.date >= start && o.date < end && noTime(o)) { t.earned += cents(o.amount); t.lump += cents(o.amount); t.tip += tipsIn(o); t.net += cents(o.amount); t.setAside += Math.round(cents(o.amount) * pctAside); }
    t.setAside = Math.max(0, t.setAside);
    t.hours = Math.round(t.hours * 100) / 100; t.km = km1(t.km); t.businessKm = km1(t.businessKm);
    // An hour's pay is for the hours that were logged. Pay added in one sum has no hours behind it, so it stays out
    // (0.8 h of batches and $300 from another app used to read as $393 an hour).
    t.perHour = t.hours > 0.05 ? Math.round((t.net - t.lump) / t.hours) : null;
    return t;
  }

  // ---------- overlapping drives (km counted once) ----------
  // Two drives that overlap in time are the same driving told twice (a Shortcut that ran twice, a phone and a typed
  // drive). Each run of overlapping drives counts once: from the odometer at its first start to its last end when every
  // drive in it has readings, otherwise the longest of them. -> Map id -> the km that drive counts (0 for the repeats)
  function countedKm(ds) {
    const xs = live(ds).filter(d => num(d.start) > 0).sort((a, b) => num(a.start) - num(b.start)), out = new Map();
    let run = null;
    const close = () => { if (!run) return;
      const span = run.odo && run.hi >= run.lo ? km1(run.hi - run.lo) : null;
      out.set(run.first, run.n > 1 ? (span != null ? span : run.max) : driveKmOf(run.d0)); };
    for (const d of xs) {
      const a = num(d.start), z = num(d.end) || a, k = driveKmOf(d), hasOdo = num(d.odoStart) > 0 && num(d.odoEnd) >= num(d.odoStart);
      if (run && a < run.end) {
        run.n++; run.end = Math.max(run.end, z); run.max = Math.max(run.max, k); run.odo = run.odo && hasOdo;
        if (hasOdo) { run.lo = Math.min(run.lo, num(d.odoStart)); run.hi = Math.max(run.hi, num(d.odoEnd)); }
        out.set(d.id, 0); continue;
      }
      close();
      run = { first: d.id, d0: d, n: 1, end: z, max: k, odo: hasOdo, lo: hasOdo ? num(d.odoStart) : Infinity, hi: hasOdo ? num(d.odoEnd) : -Infinity };
    }
    close();
    return out;
  }
  const kmOfDrives = ds => { const m = countedKm(ds); return km1([...m.values()].reduce((a, v) => a + num(v), 0)); };

  // ---------- ready for January ----------
  // A short list on Home before the first paid drive: each item ticks itself when Drive it can see it done, or by a tap.
  // extra: what only the laptop knows ({ carOk: when the car last answered through Home it }).
  const READY = [
    ['car', 'Your car’s value and how it’s paid for', 'Depreciation, loan interest and lease limits all need it.', 'settings'],
    ['start', 'The day you start driving for work', 'The logbook and depreciation count from that day.', 'settings'],
    ['drive', 'One drive logged by the Bluetooth shortcut', 'Get in the car, drive around the block, and check it shows under Drives.', 'hook'],
    ['odo', 'One odometer reading from the car', 'Read it through Home it once, so every drive gets its km by itself.', 'readcar'],
    ['offer', 'The offer check tried once', 'Double-tap the back of the phone on any offer, or a screenshot of one.', 'offerhook'],
    ['insurer', 'Told your insurer you deliver', 'Most personal car policies don’t cover delivery driving. Ask for delivery or business use. Tap Done once you have.', 'tick']
  ];
  function readyCheck(all, settings, extra = {}) {
    const s = settingsOf(settings), r = s.ready && typeof s.ready === 'object' ? s.ready : {}, ds = live(all.drives || []);
    const auto = {
      car: s.car.paid === 'lease' || cents(s.car.value) > 0,
      start: !!s.car.businessStart,
      drive: ds.some(d => num(d.end) > 0),
      odo: num(extra.carOk) > 0 || ds.some(d => num(d.odoStart) > 0 || num(d.odoEnd) > 0),
      offer: live(all.offers || []).length > 0,
      insurer: false
    };
    const items = READY.map(([key, title, body, act]) => ({ key, title, body, act, done: !!auto[key] || r[key] === true, auto: !!auto[key] }));
    const left = items.filter(i => !i.done).length;
    return { items, left, done: left === 0, hidden: r.hide === true };
  }

  // ---------- tax dates ----------
  // The dates a self-employed person in Canada has (canada.ca, "Tax deadlines for businesses and self-employed
  // individuals", checked Dec 13, 2026): the balance owing is due April 30, the return June 15, and instalments are due
  // March 15, June 15, September 15 and December 15 when net tax owing is over $3,000 this year and in either of the two
  // years before (CRA, "Who has to pay"). A date on a weekend moves to the Monday (the CRA counts the next business day).
  // Drive it's "net tax owing" is the year's set-aside from driving (income tax % and CPP): job pay has its tax taken off.
  const INSTALMENT_LINE = 300000;
  const INSTALMENT_DAYS = ['03-15', '06-15', '09-15', '12-15'];
  const businessDay = day => { let d = day; while ([0, 6].includes(new Date(d + 'T12:00:00').getDay())) d = addDays(d, 1); return d; };
  function owingFor(year, all, s, now) {
    const r = yearSummary(year, all, s, now), today = dayOf(now), y = yearOf(today);
    if (year !== y) return { soFar: r.setAside, year: r.setAside };
    // part of the year gone (at least a tenth, so a good January doesn't look like a fortune)
    const start = new Date(`${year}-01-01T00:00:00`).getTime(), end = new Date(`${year + 1}-01-01T00:00:00`).getTime(), part = Math.max(0.1, Math.min(1, (now - start) / (end - start)));
    return { soFar: r.setAside, year: Math.round(r.setAside / part) };
  }
  function taxDates(all, settings, now = Date.now()) {
    const s = settingsOf(settings), today = dayOf(now), y = yearOf(today), out = [];
    const drove = t => { const r = yearSummary(t, all, s, now); return r.income > 0 || r.km.business > 0 ? r : null; };
    const cur = owingFor(y, all, s, now), prev1 = owingFor(y - 1, all, s, now).year, prev2 = owingFor(y - 2, all, s, now).year;
    const mode = ['yes', 'no'].includes(s.instalments) ? s.instalments : 'auto';
    const need = mode === 'yes' || (mode === 'auto' && cur.year > INSTALMENT_LINE && (prev1 > INSTALMENT_LINE || prev2 > INSTALMENT_LINE));
    const add = (key, day, title, body, amount, kind) => { const d = businessDay(day); if (d >= today) out.push({ key, day: d, title, body, amount: amount > 0 ? amount : null, kind, days: Math.round((new Date(d + 'T12:00:00') - new Date(today + 'T12:00:00')) / 864e5) }); };
    for (const t of [y - 1, y]) {
      const r = drove(t); if (!r) continue;
      add(`balance-${t}`, `${t + 1}-04-30`, `Pay what you owe for ${t}`, `You file later, but the balance is due April 30. Interest starts the day after.${r.setAside > 0 ? ` Drive it’s estimate for your driving: ${money(r.setAside)}.` : ''}`, r.setAside, 'pay');
      add(`return-${t}`, `${t + 1}-06-15`, `File your ${t} return`, 'June 15 for anyone with self-employment income. Take the tax-time pack from Taxes.', null, 'file');
      if (s.gstRegistered) {
        add(`gst-pay-${t}`, `${t + 1}-04-30`, `Pay GST/HST for ${t}`, 'Annual filers with self-employment income pay by April 30.', null, 'gst');
        add(`gst-file-${t}`, `${t + 1}-06-15`, `File GST/HST for ${t}`, 'And file the GST/HST return by June 15.', null, 'gst');
      }
    }
    if (need) for (const md of INSTALMENT_DAYS) add(`inst-${y}-${md}`, `${y}-${md}`, 'Tax instalment', `The CRA asks for instalments when the tax you owe is over $3,000 this year and was in one of the two years before. A quarter of this year’s estimate: ${money(Math.round(cur.year / 4))}.`, Math.round(cur.year / 4), 'instalment');
    out.sort((a, b) => a.day.localeCompare(b.day));
    const heads = !need && mode === 'auto' && cur.year > INSTALMENT_LINE;   // over the line this year: next year the CRA may ask
    return { dates: out, instalments: { need, mode, estimate: cur.year, soFar: cur.soFar, lastYear: prev1, line: INSTALMENT_LINE,
      note: need ? 'The CRA sends a reminder in February and August with the amounts it wants. Its amounts win over Drive it’s.' : heads ? `This year’s tax from driving looks like it will pass $3,000 (about ${money(cur.year)}). If it does, the CRA may ask for instalments next year.` : null } };
  }

  // ---------- best hours, days and apps ----------
  // Your own pay per hour by day of the week and part of the day, after gas and wear. From work periods with batches
  // when there are enough of them; otherwise each week's real pay per hour spread over the hours you drove for work
  // that week (with weekly deposits, a day can't know its own pay). A slot needs 2 hours before it says anything.
  const PARTS = [['morning', 5, 12], ['afternoon', 12, 17], ['evening', 17, 22], ['night', 22, 29]];
  const DAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
  const WORK_KINDS = ['business', 'work', 'to-work', 'home', 'shift', 'trip'];
  const partOf = hour => (PARTS.find(([, a, z]) => (hour >= a && hour < z) || (hour + 24 >= a && hour + 24 < z)) || PARTS[3])[0];
  function bestSlots(all, settings, cpk, now = Date.now()) {
    const s = settingsOf(settings); cpk = cpk || costPerKm(all.costs || [], s);
    const slots = {}, slot = (d, p) => slots[d + '|' + p] = slots[d + '|' + p] || { day: d, part: p, hours: 0, net: 0 };
    const grid = bestTimes(all, s, cpk);
    let hours = 0; for (const row of grid) for (const c of row) hours += c.hours;
    let from = 'batches';
    if (hours >= 5) {
      grid.forEach((row, d) => row.forEach((c, hr) => { if (c.hours) { const x = slot(d, partOf(hr)); x.hours += c.hours; x.net += c.net; } }));
    } else {
      from = 'weeks';
      const wp = workPeriods(all, s), ds = live(all.drives || []).filter(d => num(d.end) > num(d.start) && WORK_KINDS.includes(wp.kinds[d.id]) && num(d.end) <= now);
      const weeks = {}; for (const d of ds) (weeks[weekStart(dayOf(num(d.start)))] = weeks[weekStart(dayOf(num(d.start)))] || []).push(d);
      for (const [wk, list] of Object.entries(weeks)) {
        const w = weekSummary(all, s, wk, cpk), hrs = sum(list, d => (num(d.end) - num(d.start)) / 3600e3);
        if (!(hrs > 0) || !(w.earned > 0)) continue;
        const rate = w.net / hrs;
        for (const d of list) { const t = new Date(num(d.start)), h1 = (num(d.end) - num(d.start)) / 3600e3, x = slot((t.getDay() + 6) % 7, partOf(t.getHours())); x.hours += h1; x.net += rate * h1; }
      }
    }
    const list = Object.values(slots).map(x => ({ ...x, hours: Math.round(x.hours * 10) / 10, net: Math.round(x.net), name: `${DAYS[x.day]} ${x.part}s`, perHour: x.hours >= 2 ? Math.round(x.net / x.hours) : null }))
      .sort((a, b) => (b.perHour ?? -1e9) - (a.perHour ?? -1e9));
    const known = list.filter(x => x.perHour != null), best = known[0] || null, worst = known.length > 1 ? known[known.length - 1] : null;
    // by app: what each app paid this year (pay added in one sum carries its app; batches are your main app's)
    const y = yearOf(dayOf(now)), apps = {};
    for (const o of live(all.pay || []).filter(o => yearOf(o.date) === y)) { const k = String(o.platform || s.apps[0] || s.platform); apps[k] = (apps[k] || 0) + cents(o.amount); }
    const covered = coveredBy(all.pay, s);
    for (const b of live(all.batches).filter(b => yearOf(num(b.at)) === y && !covered(b))) { const k = String(s.apps[0] || s.platform); apps[k] = (apps[k] || 0) + cents(b.pay) + cents(b.tip); }
    const byApp = Object.entries(apps).map(([app, c]) => ({ app, earned: c })).sort((a, b) => b.earned - a.earned);
    const whole = c => '$' + Math.round(c / 100);
    const say = best && worst && best.perHour !== worst.perHour ? `${best.name} pay ${whole(best.perHour)} an hour, ${worst.name} ${whole(worst.perHour)}.`
      : best ? `${best.name} pay ${whole(best.perHour)} an hour so far.` : 'A few weeks of driving first: each day and part of the day needs 2 hours before it says anything.';
    return { slots: list, best, worst, from, byApp, say };
  }

  // ---------- weekly goal ----------
  // "I want $300 this week after gas and wear": how far along the week is, and the hours left at your usual rate (the
  // last 8 weeks you drove, after gas and wear).
  function weekGoal(all, settings, day = dayOf(), cpk) {
    const s = settingsOf(settings), goal = Math.max(0, cents(s.weekGoal)); if (!goal) return null;
    cpk = cpk || costPerKm(all.costs || [], s);
    const w = weekSummary(all, s, day, cpk); let net = 0, hrs = 0;
    // (pay added in one sum counts here: with weekly deposits it is all the pay there is, and over 8 weeks it evens out
    // that each deposit lands the week after the driving it pays for)
    for (let i = 1; i <= 8; i++) { const p = weekSummary(all, s, addDays(w.start, -7 * i), cpk); if (p.hours > 0.05 || p.net > 0) { net += p.net; hrs += p.hours; } }
    const usual = hrs >= 1 ? Math.round(net / hrs) : null, left = Math.max(0, goal - w.net);
    return { goal, net: w.net, left, pct: Math.max(0, Math.min(1, w.net / goal)), reached: w.net >= goal, usual,
      hoursMore: left > 0 && usual > 0 ? Math.round(left / usual * 2) / 2 : null, start: w.start };
  }

  // ---------- pay earned in one year, paid in the next ----------
  // Self-employed income counts in the year it was earned, not the year it was paid (canada.ca, "Accounting methods":
  // all self-employment income except farming, fishing and commission sales uses the accrual method). A weekly deposit
  // pays the week before the week it lands in, so a deposit in early January can be for late-December driving. With
  // payYear 'earned', each deposit is shared out over the days of the week it pays for that had work driving (all
  // seven days when none did), and each year counts its own days. 'paid' (the year it lands) is how it worked before.
  function payShares(o, all, s, kinds) {
    const day = String(o.date), from = addDays(weekStart(day), -7), to = addDays(from, 6), y = yearOf(day);
    if (yearOf(from) === y && yearOf(to) === y) return { [y]: 1 };
    const days = new Set(live(all.drives || []).filter(d => WORK_KINDS.includes(kinds[d.id])).map(d => dayOf(num(d.start))).filter(d => d >= from && d <= to));
    // and the days of the batches this deposit paid for (coveredBy: on its day or in the 10 days before), so a batch
    // that the deposit counts instead of isn't left out of its own year: a Jan 2 deposit covering a Jan 2 batch was
    // put all in December, and January counted neither
    const paidFrom = isMainPay(o, s) ? addDays(day, -COVER_DAYS) : day;
    for (const b of live(all.batches)) { const d = dayOf(num(b.at)); if ((d >= from && d <= to) || (d >= paidFrom && d <= day && isMainPay(o, s))) days.add(d); }
    const list = days.size ? [...days] : Array.from({ length: 7 }, (_, i) => addDays(from, i)), out = {};
    for (const d of list) out[yearOf(d)] = (out[yearOf(d)] || 0) + 1 / list.length;
    return out;
  }
  function payForYear(year, all, s) {
    const pays = depositTips(all, s);
    if (s.payYear === 'paid') return pays.filter(o => yearOf(o.date) === year);
    const kinds = workPeriods(all, s).kinds, out = [];
    for (const o of pays) {
      const share = payShares(o, all, s, kinds)[year] || 0; if (!share) continue;
      if (share >= 0.999) { out.push(o); continue; }
      const amount = Math.round(cents(o.amount) * share);
      out.push({ ...o, amount, ...(o.tips != null ? { tips: Math.min(amount, Math.round(cents(o.tips) * share)) } : {}), part: Math.round(share * 100) / 100 });
    }
    return out;
  }

  // ---------- the T2125 lines ----------
  // The year's numbers on the lines of form T2125 (Statement of Business or Professional Activities) and its Chart A
  // (motor vehicle expenses). Lines as the CRA's guide T4002 names them; parking for work counts in full in Chart A,
  // the other car costs by the business-use %. An estimate to check, not tax advice.
  const CAR_LINES = { gas: 'fuel', interest: 'interest', insurance: 'insurance', registration: 'licence', maintenance: 'repairs', repair: 'repairs', tires: 'repairs', carwash: 'repairs', lease: 'lease' };
  function t2125(year, all, settings) {
    const s = settingsOf(settings), r = yearSummary(year, all, s), claim = k => sum(r.lines.filter(l => l.kind === k), l => l.claim), paidK = k => sum(r.lines.filter(l => l.kind === k), l => l.paid);
    const chart = { fuel: 0, interest: 0, insurance: 0, licence: 0, repairs: 0, lease: 0 }, paid = { ...chart };
    for (const l of r.lines) if (CAR_LINES[l.kind]) { chart[CAR_LINES[l.kind]] += l.claim; paid[CAR_LINES[l.kind]] += l.paid; }
    const carShare = sum(Object.values(chart), v => v), parking = claim('parking'), vehicle = carShare + parking;
    const rows = [
      ['3A', 'Gross sales, commissions or fees', r.income], ['8000', 'Adjusted gross sales', r.income], ['8299', 'Gross business income', r.income],
      ['8811', 'Office stationery and supplies (bags and supplies)', claim('supplies')], ['9220', 'Utilities (phone and data, work part)', claim('phone')],
      ['9281', 'Motor vehicle expenses, not including CCA (Chart A)', vehicle], ['9270', 'Other expenses (tolls and other)', claim('tolls') + claim('other')],
      ['9936', 'Capital cost allowance (CCA) on the car', r.cca.claim], ['9368', 'Total business expenses', r.expenses],
      ['9369', 'Net income (loss) before adjustments', r.net], ['9946', 'Your net income (loss)', r.net]
    ].map(([line, name, amount]) => ({ line, name, amount: Math.round(amount) }));
    const chartA = [
      ['Kilometres driven to earn business income', null, r.km.business], ['Total kilometres driven in the year', null, r.km.total],
      ['Fuel and oil', paid.fuel], ['Interest on the car loan', paid.interest], ['Insurance', paid.insurance], ['Licence and registration', paid.licence],
      ['Maintenance and repairs', paid.repairs], ['Leasing', paid.lease], ['Business use', null, r.usePctText],
      ['Allowable part (business use)', carShare], ['Business parking fees (in full)', parking], ['Line 9281', vehicle]
    ].map(([name, amount, other]) => ({ name, amount: amount == null ? null : Math.round(amount), other: other ?? null }));
    return { year, rows, chartA, summary: r, capped: r.lines.filter(l => l.capped).map(l => l.name), parkingPaid: paidK('parking') };
  }

  // ---------- GST/HST, once registered ----------
  // Ontario HST is 13%. Delivery apps add it on top of your pay once your number is in the app, so a deposit holds it.
  // Regular method: the HST collected less the HST in your work costs (input tax credits: a car cost by the business-use
  // %). Quick method (CRA RC4058, checked Dec 13, 2026): 8.8% of what you were paid including HST for a service business
  // in Ontario, less a 1% credit on the first $30,000 each year, and no credits on everyday costs.
  const HST = 0.13, QUICK_RATE = 0.088, NO_HST = new Set(['insurance', 'interest', 'registration']);
  function gstHelper(year, all, settings) {
    const s = settingsOf(settings); if (!s.gstRegistered) return null;
    const from = /^\d{4}-\d\d-\d\d$/.test(String(s.gstFrom || '')) ? String(s.gstFrom) : `${year}-01-01`, r = yearSummary(year, all, s);
    const sales = cents(sum(earningsOf(all, s).filter(e => yearOf(num(e.at)) === year && dayOf(num(e.at)) >= from), e => e.pay));   // tips have no HST
    const collected = Math.round(sales * HST / (1 + HST));
    let itc = 0;
    for (const c of live(all.costs).filter(c => yearOf(c.date) === year && String(c.date) >= from && !NO_HST.has(c.kind))) {
      const k = KINDS[c.kind] || KINDS.other, share = k.car ? r.usePct : k.full ? 1 : costPctOf(c) ?? 1;
      itc += cents(c.amount) * HST / (1 + HST) * share;
    }
    itc = Math.round(itc);
    const quick = Math.max(0, Math.round(sales * QUICK_RATE - Math.min(sales, 3000000) * 0.01));
    return { year, from, sales, collected, itc, regular: collected - itc, quick, method: s.gstMethod === 'quick' ? 'quick' : 'regular',
      better: quick < collected - itc ? 'quick' : 'regular' };
  }

  // ---------- points and streaks ----------
  // Plain numbers for things Drive it already sees. Points: a trip sorted the day it was driven (10), a receipt photo on
  // a cost (5), a week that reached its goal (50). Streaks: weeks in a row with nothing left to sort when the week ended
  // (Monday counts too), and weeks in a row the goal was reached. A week with no drives to sort doesn't break the first.
  const PTS = { sorted: 10, receipt: 5, goal: 50 };
  function pointsOf(all, settings, now = Date.now()) {
    const s = settingsOf(settings), today = dayOf(now), thisWeek = weekStart(today), cpk = costPerKm(all.costs || [], s);
    const wp = workPeriods(all, s), groups = driveGroups(all, s, wp.kinds), ev = [];
    for (const g of groups) {
      const tapped = g.drives.filter(d => d.kind === 'business' || d.kind === 'personal'); if (!tapped.length || tapped.length < g.drives.length) continue;
      const at = Math.max(...tapped.map(d => num(d.sortedAt))); if (!(at > 0)) continue;
      if (dayOf(at) === dayOf(g.start)) ev.push({ kind: 'sorted', at, points: PTS.sorted });
    }
    for (const c of live(all.costs)) if (c.photo) ev.push({ kind: 'receipt', at: new Date(c.date + 'T12:00:00').getTime(), points: PTS.receipt });
    // the weeks: back from last week to the first week with any record (at most two years)
    const firsts = [...live(all.drives || []).map(d => num(d.start)), ...live(all.batches).map(b => num(b.at)), ...live(all.pay || []).map(o => new Date(o.date + 'T12:00:00').getTime())].filter(x => x > 0);
    const first = firsts.length ? weekStart(dayOf(Math.min(...firsts))) : thisWeek, goal = cents(s.weekGoal);
    let goalRun = 0, goalOpen = true, sortRun = 0, sortOpen = true;
    const unsortedAt = (from, to) => {   // drives of the week that weren't sorted by the end of the Monday after it
      const end = new Date(addDays(to, 2) + 'T00:00:00').getTime(); let need = 0, late = 0;
      for (const d of live(all.drives || [])) {
        const dd = dayOf(num(d.start)); if (dd < from || dd > to || !num(d.end)) continue;
        const k = wp.kinds[d.id];
        if (k === 'unsorted') { need++; late++; }
        else if (d.kind === 'business' || d.kind === 'personal') { need++; if (num(d.sortedAt) > end) late++; }
      }
      return { need, late };
    };
    for (let wk = addDays(thisWeek, -7), n = 0; wk >= first && n < 104; wk = addDays(wk, -7), n++) {
      const to = addDays(wk, 6);
      if (goal) { const w = weekSummary(all, s, wk, cpk), hit = w.net >= goal;
        if (hit) ev.push({ kind: 'goal', at: new Date(to + 'T20:00:00').getTime(), points: PTS.goal });
        if (goalOpen) { if (hit) goalRun++; else goalOpen = false; } }
      if (sortOpen) { const u = unsortedAt(wk, to); if (u.need) { if (u.late) sortOpen = false; else sortRun++; } }
      if (!goal && !sortOpen) break;
    }
    // this week counts toward a streak once it is already won: the goal reached, or (after Sunday) nothing to sort
    const wg = goal ? weekGoal(all, s, today, cpk) : null;
    if (wg && wg.reached) { goalRun++; ev.push({ kind: 'goal', at: now, points: PTS.goal }); }
    const weekFrom = new Date(thisWeek + 'T00:00:00').getTime(), week = sum(ev.filter(e => e.at >= weekFrom), e => e.points), total = sum(ev, e => e.points);
    const streaks = [{ key: 'sorted', name: 'Weeks with nothing left to sort', count: sortRun, unit: 'week' }];
    if (goal) streaks.push({ key: 'goal', name: 'Weeks the goal was reached', count: goalRun, unit: 'week' });
    const best = streaks.reduce((a, x) => x.count > (a ? a.count : 0) ? x : a, null);
    const summary = `Drive it: ${week} point${week === 1 ? '' : 's'} this week${best ? `, ${best.count}-week streak ${best.key === 'goal' ? 'reaching the weekly goal' : 'with nothing left to sort'}` : ''}.`;
    return { summary, app: 'Drive it', hidden: s.points === false, week: { start: thisWeek, points: week }, total, streaks, rules: PTS };
  }

  // ---------- the tax pot (Budget it) ----------
  // The finished weeks whose set-aside goes to Budget it's "Tax for driving" goal: the last 8, so a late deposit or a
  // drive sorted afterwards still reaches it. -> [{ week, year, amount (cents) }]
  function taxPotWeeks(all, settings, now = Date.now()) {
    const s = settingsOf(settings), cpk = costPerKm(all.costs || [], s), out = [], thisWeek = weekStart(dayOf(now));
    for (let i = 1; i <= 8; i++) { const wk = addDays(thisWeek, -7 * i), w = weekSummary(all, s, wk, cpk); out.push({ week: wk, year: yearOf(wk), amount: Math.max(0, Math.round(w.setAside)) }); }
    return out;
  }

  // ---- Names as people say them --------------------------------------------------------------------------------
  // A bank writes "NETFLIX.COM 866-579-7172 ON" or "JANE DOE -40213"; people say "Netflix" and "Jane Doe".
  // nice() is for showing only: what is stored, matched and searched stays the bank's own text.
  // (The same block is in Budget it's budget.js and Drive it's drive.js. Change one, copy it to the other.)
  const NICE_UP = new Set(['TD', 'RBC', 'BMO', 'CIBC', 'LCBO', 'IKEA', 'ATM', 'KFC', 'UPS', 'CAA', 'TTC', 'ETR', 'CRA', 'HST', 'GST', 'NSF', 'IGA', 'BBQ', 'TV', 'USA', 'US', 'UK', 'DQ', 'BC', 'GO', 'PC', 'CN', 'CP', 'BP', 'DHL', 'EQ', 'CPP', 'EI', 'GM', 'BMW', 'VW', 'YMCA', 'TFSA', 'RRSP', 'FHSA', 'RESP', 'GIC', 'USD', 'CAD', 'II', 'III', 'A&W', 'H&M', 'M&M', 'HSBC', 'ING', 'MTO', 'OLG', 'UHAUL', 'AMC', 'CAA', 'EV', 'ID']);
  const NICE_SMALL = new Set(['of', 'and', 'the', 'de', 'du', 'la', 'le', 'at', 'for', 'in', 'on', 'to', 'a', 'by']);
  const NICE_PROV = 'ON|QC|BC|AB|MB|SK|NS|NB|NL|PE|PEI|YT|NT|NU';
  const NICE_CITY = 'toronto|brampton|mississauga|etobicoke|scarborough|north york|vaughan|markham|oakville|burlington|hamilton|ottawa|belleville|kingston|london|windsor|kitchener|waterloo|guelph|oshawa|whitby|ajax|pickering|barrie|trenton|quinte west|caledon|milton|georgetown|richmond hill|newmarket|montreal|vancouver|calgary|edmonton|winnipeg|halifax|cambridge|peterborough|cobourg|napanee|woodbridge|concord|thornhill|bolton|orangeville|niagara falls|st catharines|picton|brighton|stirling|tweed|madoc|deseronto';
  const NICE_BRANDS = [[/\bUBER\s*\*?\s*EATS\b/i, 'Uber Eats'], [/\bUBER\b/i, 'Uber'], [/\bLYFT\b/i, 'Lyft'], [/\bPRIME VIDEO\b/i, 'Prime Video'], [/\bAMZN\b|\bAMAZON\b/i, 'Amazon'],
    [/\bREAL (CDN|CANADIAN) SUPERSTORE\b|\bRCSS\b/i, 'Real Canadian Superstore'], [/\bNO ?FRILLS\b/i, 'No Frills'], [/\bCOSTCO GAS\b/i, 'Costco Gas'], [/\bCOSTCO\b/i, 'Costco'], [/\bWAL-?MART\b/i, 'Walmart'],
    [/\bCDN TIRE\b|\bCANADIAN TIRE\b/i, 'Canadian Tire'], [/\bMAPLEBEAR\b|\bINSTACART\b/i, 'Instacart'], [/\bAIR CAN(ADA)?\b/i, 'Air Canada'], [/\bMCDONALD'?S?\b/i, 'McDonald’s'], [/\bDOORDASH\b/i, 'DoorDash'],
    [/\bSKIP ?THE ?DISHES\b/i, 'SkipTheDishes'], [/\bDISNEY ?(PLUS|\+)/i, 'Disney+'], [/\bAPPLE\.COM\/BILL\b/i, 'Apple'], [/\bLCBO\b/i, 'LCBO'], [/\b407 ?ETR\b/i, '407 ETR'], [/\bYOUTUBE\b/i, 'YouTube'], [/\bPLAYSTATION\b/i, 'PlayStation'],
    [/\bPETRO-?CANADA\b/i, 'Petro-Canada'], [/\bGOODLIFE\b/i, 'GoodLife Fitness'], [/\bSHOPPERS ?DRUG ?MART\b/i, 'Shoppers Drug Mart'], [/\bTIM HORTONS?\b/i, 'Tim Hortons']];
  const niceShouts = s => { const l = s.replace(/[^A-Za-z]/g, ''); return l.length >= 4 && l.replace(/[^A-Z]/g, '').length / l.length > 0.7; };
  const niceWord = (w, first) => {
    const bare = w.replace(/[^A-Za-z&]/g, ''), up = bare.toUpperCase();
    if (NICE_UP.has(up) || /^([A-Z]\.){2,}$/.test(w)) return w.toUpperCase();
    if (!first && NICE_SMALL.has(w.toLowerCase())) return w.toLowerCase();
    if (bare.length >= 2 && bare.length <= 4 && !/[AEIOUY]/i.test(bare)) return w.toUpperCase();   // CDN, QPS: letters, not a word
    return w.toLowerCase().replace(/(^|[-/.&])([a-z])/g, (m, a, b) => a + b.toUpperCase()).replace(/^Mc([a-z])/, (m, a) => 'Mc' + a.toUpperCase()).replace(/'S$/, '’s');
  };
  const niceCase = s => s.split(' ').filter(Boolean).map((w, i) => niceWord(w, i === 0)).join(' ');
  const niceMemo = new Map();
  function nice(raw) {
    const src = String(raw == null ? '' : raw).replace(/\s+/g, ' ').trim();
    if (!src) return '';
    let hit = niceMemo.get(src); if (hit !== undefined) return hit;
    const shouts = niceShouts(src);
    // only the bank's own text is touched: a name someone typed ("Mika's birthday", "Payroll · Northwind Co.") is left alone
    const rawish = shouts || /[#*]\s*\w|\d{3}[- .]\d{3,4}|_[A-Z]\b|\s-\s?\d{3,}$|\b\d{5,}\b|\b(?=[A-Z0-9]*\d)(?=[A-Z0-9]*[A-Z])[A-Z0-9]{6,}\b/i.test(src) || (src.match(/\b[A-Z]{4,}\b/g) || []).length >= 2;
    const done = v => { if (niceMemo.size >= 20000) niceMemo.clear(); niceMemo.set(src, v); return v; };
    if (!rawish) return done(src);
    let s = src;
    // the bank's own words for a movement of money
    if (/\bE-?(TFR|TRANSFER)\b/i.test(s)) {
      const out = /\b(SEND|SENT|TO)\b/i.test(s), back = /\b(RECEIVED?|RECVD|FROM|DEPOSIT|AUTODEPOSIT)\b/i.test(s);
      const who = s.replace(/\b(INTERAC|E-?TFR|E-?TRANSFER|SEND|SENT|TO|RECEIVED?|RECVD|FROM|DEPOSIT|AUTODEPOSIT|FEE|TFR|CA)\b/gi, ' ').replace(/[*]+\w*/g, ' ').replace(/\b\w*\d\w*\b/g, ' ').replace(/[^A-Za-z' .&-]/g, ' ').replace(/(^|\s)[-.]+(?=\s|$)/g, ' ').replace(/\s+/g, ' ').trim();
      return done('e-Transfer' + (who.length > 2 ? (out ? ' to ' : back ? ' from ' : ' · ') + niceCase(who) : out ? ' sent' : back ? ' received' : ''));
    }
    if (/^(TD |RBC |BMO |CIBC |SCOTIA )?(ATM|ABM) (W\/?D|WITHDRAWAL)\b/i.test(s)) return done('ATM withdrawal');
    if (/^(TD |RBC |BMO |CIBC |SCOTIA )?(ATM|ABM) (DEP|DEPOSIT)\b/i.test(s)) return done('ATM deposit');
    if (/PAYMENT\s*-?\s*THANK YOU|PAIEMENT\s*-?\s*MERCI/i.test(s)) return done('Card payment');
    if (/^MONTHLY (ACCOUNT |PLAN )?FEE\b/i.test(s)) return done('Monthly account fee');
    // "PRE-AUTHORIZED DEBIT ...", "... PREAUTHORIZED", "POS PURCHASE ...": how it was paid, not who was paid
    const HOW = '(?:PRE-?AUTHORI[SZ]ED(?: DEBIT| PAYMENT| PMT)?|PAD|POS (?:PURCHASE|W\\/D)|POINT OF SALE PURCHASE|(?:CONTACTLESS )?INTERAC (?:RETAIL )?PURCHASE|IDP PURCHASE|VISA DEBIT (?:RETAIL )?PURCHASE|RECURRING (?:PAYMENT|PYMT)|BILL (?:PAYMENT|PYMT|PMT)|MISC(?:ELLANEOUS)? PAYMENT|ONLINE PURCHASE|DIRECT (?:DEPOSIT|DEBIT)|PAYROLL (?:DEPOSIT|DEP)|EFT (?:CREDIT|DEBIT)|PENDING)';
    const cut = t => t.replace(new RegExp('^' + HOW + '\\s*[-:–]?\\s+', 'i'), '').replace(new RegExp('\\s+[-:–]?\\s*' + HOW + '$', 'i'), '');
    for (let k = 0; k < 2; k++) { const t = cut(s); if (t && t !== s && /[A-Za-z]{2}/.test(t)) s = t; }
    for (const [re, name] of NICE_BRANDS) if (re.test(s)) return done(name);
    // "SQ *CORNER CAFE", "TST* KINKA": the card machine's maker comes first; "CRAVE*CRAVE.CA": the store comes first
    s = s.replace(/^(SQ|SQU|TST|PAYPAL|PP|SP|IC|DD|CKO|FS|ZSK|BT|WPY|TWP|GOOGLE|APL|PAY|PY)\s*\*\s*/i, '');
    if (/\w\s*\*\s*\S/.test(s)) s = s.split(/\s*\*\s*/)[0] || s;
    s = s.replace(/[*x]{2,}\s*\d+/gi, ' ').replace(/\*+\w*/g, ' ')                               // ****0093
      .replace(/\b(?:1[- ]?)?\d{3}[- .]\d{3}[- .]?\d{4}\b/g, ' ').replace(/\b8(?:00|33|44|55|66|77|88)\d{7}\b/g, ' ')   // phone numbers
      .replace(/#\s*[A-Za-z]?\d+\b/g, ' ').replace(/\s-\s?\d{3,}\b/g, ' ').replace(/\s_[A-Z]\b/g, ' ')          // #1520, -40213, _F
      .replace(/\bWWW\./i, '').replace(/\.(COM|CA|NET|ORG|IO|CO)(\/\S*)?(?=(?:ON|QC|BC|AB)?\b)/i, ' ')
      .replace(/\s+/g, ' ').trim();
    const prov = new RegExp('\\s(?:' + NICE_PROV + ')$'), hadProv = prov.test(s);
    s = s.replace(prov, '');
    s = s.split(' ').filter((w, i) => i === 0 || !(/^\d{3,}$/.test(w) || (/\d/.test(w) && /[A-Za-z]/.test(w) && w.replace(/[^A-Za-z0-9]/g, '').length >= 5 && !/[a-z]/.test(w)))).join(' ');
    if (hadProv || shouts) { const t = s.replace(new RegExp('\\s(?:' + NICE_CITY + ')$', 'i'), ''); if (t.split(' ').length >= 1 && t.length >= 3) s = t; }
    s = s.replace(/^[\s\-–,.*/]+|[\s\-–,.*/]+$/g, '').replace(/\s+/g, ' ');
    if (s.replace(/[^A-Za-z]/g, '').length < 2) s = src;
    return done(niceShouts(s) ? niceCase(s) : s);
  }
  // A bank's account name: "TD UNLIMITED CHEQUING ACCOUNT" reads "TD Unlimited Chequing". A name you typed is kept.
  function niceAcct(raw) {
    const src = String(raw == null ? '' : raw).replace(/\s+/g, ' ').trim();
    if (!src || !niceShouts(src)) return src.replace(/[*®™]+/g, '').replace(/\s+/g, ' ').trim() || src;
    const s = src.replace(/[*®™]+/g, ' ').replace(/\s+/g, ' ').trim().replace(/\s+(ACCOUNT|ACCT|CARD)$/i, '');
    return niceCase(s) || src;
  }

  return { LIMITS, CPP, MIN_WAGE, GST_LINE, KINDS, DEFAULTS, limitsFor, cppFor, jobPay, settingsOf, costPerKm, shiftKm, shiftSummary, workPeriods, driveGroups, reasonOf, taxSaver, costMatch, COST_RULES, driveKmOf, businessDrives, earningsOf, batchCheck, parseOffer, guessMinutes, offerCheck, minWageFor, shortOf,
    yearSummary, payParts, ccaFor, cppOn, gstWatch, maintenance, latestOdo, bestTimes, byStore, logRows, toCsv, weekSummary, weekStart, readingsIn, groupBatches,
    dayOf, yearOf, addDays, money, pct, live, nice, niceAcct,
    countedKm, kmOfDrives, READY, readyCheck, taxDates, businessDay, INSTALMENT_LINE, bestSlots, weekGoal, payShares, payForYear, t2125, gstHelper, pointsOf, PTS, taxPotWeeks };
});
