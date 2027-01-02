// The maths Drive it shares between the laptop, the phone page and the assistant connector.
// Run with: node --test test/*.test.js
const { test } = require('node:test');
const assert = require('node:assert');
const D = require('../drive.js');

// The older numbers below leave the drive there and home out; the default (it counts) is checked on its own.
const s = D.settingsOf({ claimCommute: false });
const T = iso => Date.parse(iso);
const shift = { id: 's', start: T('2027-03-01T15:00:00Z'), end: T('2027-03-01T19:00:00Z'), odoStart: 1000, odoEnd: 1080, commuteKm: 10 };
const batches = [
  { id: 'a', shiftId: 's', at: shift.start + 3600e3, pay: 1000, tip: 500, km: 20, minutes: 60, store: 'A' },
  { id: 'b', shiftId: 's', at: shift.start + 7200e3, pay: 800, tip: 0, km: 15, minutes: 50, store: 'B' },
];

test('settings fall back to sensible defaults and keep what was typed', () => {
  const d = D.settingsOf({}); assert.strictEqual(d.platform, 'Instacart'); assert.strictEqual(d.setAsidePct, 25); assert.strictEqual(d.claimCommute, true, 'home is the place of business: the drive there and home counts');
  const mine = D.settingsOf({ setAsidePct: 30, car: { name: 'Elantra' }, maint: { oilEvery: 6000 } });
  assert.strictEqual(mine.setAsidePct, 30); assert.strictEqual(mine.car.name, 'Elantra'); assert.strictEqual(mine.car.paid, 'owned');
  assert.strictEqual(mine.maint.oilEvery, 6000); assert.strictEqual(mine.maint.rotateEvery, 10000);
});

test('gas per km is an estimate until three fill-ups with litres and odometer exist', () => {
  const est = D.costPerKm([], s);
  assert.strictEqual(est.from, 'settings'); assert.strictEqual(est.gas, 11.2); assert.strictEqual(est.total, 21.2);
  const fills = [
    { kind: 'gas', amount: 6000, litres: 40, odo: 1000, date: '2027-01-05' },
    { kind: 'gas', amount: 6000, litres: 40, odo: 1500, date: '2027-01-12' },
    { kind: 'gas', amount: 6400, litres: 40, odo: 2000, date: '2027-01-19' },
  ];
  const real = D.costPerKm(fills, s);
  assert.strictEqual(real.from, 'fill-ups');
  assert.ok(real.gas > 11 && real.gas < 14, 'about 12 cents a km: ' + real.gas);
  assert.strictEqual(D.costPerKm(fills.slice(0, 2), s).from, 'settings');
  assert.strictEqual(D.costPerKm([...fills.slice(0, 2), { ...fills[2], deletedAt: 1 }], s).from, 'settings', 'a deleted fill-up does not count');
});

test('a shift splits its km into batches, between batches and getting there and home', () => {
  const k = D.shiftKm(shift, batches);
  assert.deepStrictEqual(k, { total: 80, batch: 35, commute: 10, between: 35, fromOdo: true, short: false });
});
test('with no odometer the km come from the batches alone', () => {
  const k = D.shiftKm({ ...shift, odoStart: null, odoEnd: null }, batches);
  assert.strictEqual(k.fromOdo, false); assert.strictEqual(k.batch, 35); assert.strictEqual(k.between, 0);
});
test('batches adding up to more than the odometer are flagged, never counted as negative km', () => {
  const k = D.shiftKm({ ...shift, odoEnd: 1030 }, batches);
  assert.strictEqual(k.short, true); assert.ok(k.between >= 0);
});

test('a shift summary: money in, the car’s share out, real pay per hour', () => {
  const x = D.shiftSummary(shift, batches, s, D.costPerKm([], s));
  assert.strictEqual(x.earned, 2300); assert.strictEqual(x.tip, 500); assert.strictEqual(x.hours, 4); assert.strictEqual(x.batches, 2);
  assert.strictEqual(x.businessKm, 70, 'with the drive there and home switched off');
  assert.strictEqual(D.shiftSummary(shift, batches, D.settingsOf({}), D.costPerKm([], s)).businessKm, 80, 'by default it counts');
  assert.strictEqual(x.gas + x.wear, 1696); assert.strictEqual(x.net, 604); assert.strictEqual(x.perHour, 151); assert.strictEqual(x.grossPerHour, 575);
});
test('business km follow the two switches in Settings', () => {
  const c = D.costPerKm([], s);
  assert.strictEqual(D.shiftSummary(shift, batches, { ...s, claimCommute: true }, c).businessKm, 80);
  assert.strictEqual(D.shiftSummary(shift, batches, { ...s, claimBetween: false }, c).businessKm, 35);
});
test('a shift still running is measured up to now', () => {
  const x = D.shiftSummary({ ...shift, start: Date.now() - 2 * 3600e3, end: null }, batches, s, D.costPerKm([], s));
  assert.ok(Math.abs(x.hours - 2) < 0.01);
});

test('the batch check takes gas and wear off and gives a verdict', () => {
  const c = D.costPerKm([], s);
  const low = D.batchCheck({ pay: 1000, tip: 500, km: 20, minutes: 60 }, s, c);
  assert.strictEqual(low.earned, 1500); assert.strictEqual(low.car, 424); assert.strictEqual(low.net, 1076); assert.strictEqual(low.verdict, 'low');
  assert.strictEqual(D.batchCheck({ pay: 2500, tip: 1500, km: 10, minutes: 45 }, s, c).verdict, 'good');
  assert.strictEqual(D.batchCheck({ pay: 1500, tip: 600, km: 10, minutes: 55 }, s, c).verdict, 'ok');
  assert.strictEqual(D.batchCheck({ pay: 1500, tip: 0, km: 10, minutes: 0 }, s, c).verdict, 'good', 'no time given: $1 a km or more after car costs is good');
  assert.strictEqual(D.batchCheck({ pay: 500, tip: 0, km: 10, minutes: 0 }, s, c).verdict, 'unknown');
});

test('Ontario’s minimum wage by date, and pay under it for time on a batch (tips never count)', () => {
  assert.strictEqual(D.minWageFor('2027-03-01').cents, 1795);
  assert.strictEqual(D.minWageFor('2026-09-01').cents, 1760);
  assert.strictEqual(D.shortOf(batches[1]), 696, '50 min at $17.95 is $14.96; paid $8');
  assert.strictEqual(D.shortOf({ ...batches[0], pay: 1000, tip: 5000 }), 795, 'a big tip does not make up for low pay');
  assert.strictEqual(D.shortOf({ at: batches[0].at, pay: 2500, minutes: 60 }), 0);
  assert.strictEqual(D.shortOf({ at: batches[0].at, pay: 100 }), 0, 'no minutes, no claim');
});

const all = {
  shifts: [shift], batches,
  costs: [{ kind: 'gas', amount: 5000, date: '2027-03-01' }, { kind: 'phone', amount: 6000, date: '2027-03-02' }, { kind: 'parking', amount: 500, date: '2027-03-02' }, { kind: 'gas', amount: 9999, date: '2026-12-30' }],
  trips: [{ id: 't', date: '2027-03-03', to: 'Canadian Tire', reason: 'Insulated bags', km: 5 }],
  odo: [{ at: T('2027-01-01T12:00:00Z'), km: 900, why: 'year start' }, { at: T('2027-12-31T12:00:00Z'), km: 1300 }],
};
test('the year: business-use % from the odometer, car costs shared, work-only costs in full', () => {
  const y = D.yearSummary(2027, all, s);
  assert.strictEqual(y.income, 2300); assert.strictEqual(y.km.business, 75); assert.strictEqual(y.km.total, 400);
  assert.strictEqual(y.usePct, 0.1875); assert.strictEqual(y.usePctText, '18.8%');
  const line = k => y.lines.find(l => l.kind === k);
  assert.strictEqual(line('gas').paid, 5000, 'last year’s gas stays in last year'); assert.strictEqual(line('gas').claim, 938);
  assert.strictEqual(line('phone').claim, 3000); assert.strictEqual(line('parking').claim, 500);
  assert.strictEqual(y.expenses, 938 + 3000 + 500); assert.strictEqual(y.net, 2300 - 4438);
  assert.strictEqual(y.readings.missingStart, false); assert.strictEqual(y.readings.missingEnd, false);
});
test('the year says when the start or end odometer reading is missing', () => {
  const y = D.yearSummary(2027, { ...all, odo: [] }, s, T('2028-02-01T00:00:00Z'));
  assert.strictEqual(y.readings.missingStart, true); assert.strictEqual(y.readings.missingEnd, true);
});
test('deleted records never reach the year', () => {
  const y = D.yearSummary(2027, { ...all, batches: batches.map(b => ({ ...b, deletedAt: 1 })) }, s);
  assert.strictEqual(y.income, 0); assert.strictEqual(y.batches, 0);
});

test('depreciation: Class 10 at 30%, half in the first year, and the Class 10.1 ceiling', () => {
  const car = v => ({ ...s, car: { ...s.car, value: v, businessStart: '2027-01-01' } });
  const y = D.yearSummary(2027, all, car(2000000));
  assert.strictEqual(y.cca.cls, '10'); assert.strictEqual(y.cca.cca, 300000); assert.strictEqual(y.cca.claim, 56250);
  const dear = D.yearSummary(2027, all, car(5500000));
  assert.strictEqual(dear.cca.cls, '10.1'); assert.strictEqual(dear.cca.capital, D.LIMITS[2026].ccaCeiling, 'capped at the ceiling');
  const none = D.yearSummary(2027, all, s); assert.strictEqual(none.cca.claim, 0);
  const second = D.yearSummary(2028, { ...all, odo: [] }, car(2000000));
  assert.ok(second.cca.ucc < 2000000, 'the second year starts from what is left');
});

test('CPP for the self-employed: nothing under the exemption, both halves above, capped at the top', () => {
  assert.strictEqual(D.cppOn(300000, 2027), 0);
  const mid = D.cppOn(3000000, 2027);
  assert.ok(mid > 300000 && mid < 320000, '11.5% of ($30,000 - $3,500): ' + mid);
  const top = D.cppOn(20000000, 2027), more = D.cppOn(40000000, 2027);
  assert.strictEqual(top, more, 'no CPP past the second ceiling');
  assert.ok(D.cppOn(3000000, 2027, 7000000) < mid, 'a job that already paid CPP leaves less to pay');
});

test('GST/HST watch: pay over four quarters against $30,000, tips left out', () => {
  const now = T('2027-06-15T12:00:00Z'), b = (pay, at) => ({ pay, tip: 99999, at: T(at) });
  assert.strictEqual(D.gstWatch([b(1000000, '2027-05-01T12:00:00Z')], now, false).state, 'fine');
  assert.strictEqual(D.gstWatch([b(2700000, '2027-05-01T12:00:00Z')], now, false).state, 'near');
  const over = D.gstWatch([b(2000000, '2026-10-01T12:00:00Z'), b(1100000, '2027-05-01T12:00:00Z')], now, false);
  assert.strictEqual(over.state, 'over'); assert.strictEqual(over.total, 3100000);
  assert.strictEqual(D.gstWatch([b(3100000, '2025-01-01T12:00:00Z')], now, false).state, 'fine', 'older than four quarters');
  assert.strictEqual(D.gstWatch([b(3100000, '2027-05-01T12:00:00Z')], now, true).registered, true);
});

test('car care counts down from the last time it was done', () => {
  const m = D.maintenance({ ...s, maint: { ...s.maint, oilLast: 1000, rotateLast: 1000, brakesLast: 0 } }, 8500), by = k => m.find(x => x.key === k);
  assert.strictEqual(by('oil').left, 500); assert.strictEqual(by('oil').state, 'soon');
  assert.strictEqual(by('rotate').state, 'fine'); assert.strictEqual(by('cabin').state, 'unknown');
  assert.strictEqual(D.maintenance({ ...s, maint: { ...s.maint, oilLast: 1000 } }, 9200).find(x => x.key === 'oil').state, 'due');
});

test('the latest odometer comes from shifts, fill-ups and typed readings alike', () => {
  assert.strictEqual(D.latestOdo(all).km, 1300);
  assert.strictEqual(D.latestOdo({ shifts: [shift], batches: [], costs: [], trips: [], odo: [] }).km, 1080);
  assert.strictEqual(D.latestOdo({ shifts: [], batches: [], costs: [], trips: [], odo: [] }), null);
});

test('the CRA logbook has one row per shift and trip: date, destination, reason, km', () => {
  const rows = D.logRows(2027, all, s);
  assert.strictEqual(rows.length, 2);
  assert.deepStrictEqual([rows[0].date, rows[0].km, rows[0].odoStart, rows[0].odoEnd], ['2027-03-01', 70, 1000, 1080]);
  assert.match(rows[0].destination, /A, B/); assert.match(rows[0].reason, /2 batches/);
  assert.deepStrictEqual([rows[1].kind, rows[1].destination, rows[1].reason, rows[1].km], ['trip', 'Canadian Tire', 'Insulated bags', 5]);
  assert.strictEqual(D.logRows(2026, all, s).length, 0);
});

test('spreadsheet files quote commas and defuse formulas', () => {
  const csv = D.toCsv(['a', 'b'], [['x,y', '=1+1'], ['say "hi"', '-5']]);
  assert.strictEqual(csv, 'a,b\r\n"x,y","\'=1+1"\r\n"say ""hi""","\'-5"\r\n');
});

test('a week runs Monday to Sunday and adds its shifts up', () => {
  assert.strictEqual(D.weekStart('2027-03-03'), '2027-03-01'); assert.strictEqual(D.weekStart('2027-03-07'), '2027-03-01'); assert.strictEqual(D.weekStart('2027-03-08'), '2027-03-08');
  const w = D.weekSummary(all, s, '2027-03-04', D.costPerKm([], s));
  assert.strictEqual(w.shifts, 1); assert.strictEqual(w.earned, 2300); assert.strictEqual(w.short, 795 + 696);
  assert.strictEqual(D.weekSummary(all, s, '2027-03-10', D.costPerKm([], s)).shifts, 0);
});

test('stores are ranked by what they pay per hour', () => {
  const st = D.byStore(batches);
  assert.strictEqual(st.length, 2); assert.strictEqual(st[0].store, 'A'); assert.strictEqual(st[0].n, 1);
  assert.ok(st[0].perHour > st[1].perHour);
});

test('best times is a 7 by 24 grid with pay where there was driving', () => {
  const g = D.bestTimes(all, s, D.costPerKm([], s));
  assert.strictEqual(g.length, 7); assert.strictEqual(g[0].length, 24);
  assert.ok(g.flat().some(c => c.perHour != null));
});

test('money is written the Canadian way', () => {
  assert.strictEqual(D.money(123456), '$1,234.56'); assert.strictEqual(D.money(0), '$0.00'); assert.match(D.money(-50), /0\.50/);
});

// ---------- no shift button: work periods from batches, and the phone's drives ----------
const M = iso => Date.parse(iso);
const day = {
  batches: [
    { id: 'p1', at: M('2027-03-02T15:00:00Z'), minutes: 40, pay: 1200, tip: 500, km: 10, store: 'Costco' },
    { id: 'p2', at: M('2027-03-02T16:00:00Z'), minutes: 45, pay: 1000, tip: 300, km: 12, store: 'Loblaws' },
    { id: 'p3', at: M('2027-03-02T23:30:00Z'), minutes: 30, pay: 900, tip: 0, km: 6, store: 'No Frills' },
  ],
  drives: [
    { id: 'd0', start: M('2027-03-02T13:50:00Z'), end: M('2027-03-02T14:10:00Z'), odoStart: 5000, odoEnd: 5009 },    // home to the first store
    { id: 'd1', start: M('2027-03-02T14:25:00Z'), end: M('2027-03-02T14:55:00Z'), odoStart: 5009, odoEnd: 5021 },    // on a batch
    { id: 'd2', start: M('2027-03-02T15:05:00Z'), end: M('2027-03-02T15:55:00Z'), odoStart: 5021, odoEnd: 5040 },    // between and on the next
    { id: 'd3', start: M('2027-03-02T16:20:00Z'), end: M('2027-03-02T16:40:00Z'), odoStart: 5040, odoEnd: 5051 },    // home again
    { id: 'd4', start: M('2027-03-02T19:00:00Z'), end: M('2027-03-02T19:30:00Z'), odoStart: 5051, odoEnd: 5060 },    // the mall: nobody knows
    { id: 'd5', start: M('2027-03-02T20:00:00Z'), end: M('2027-03-02T20:20:00Z'), odoStart: 5060, odoEnd: 5068, kind: 'personal' },
    { id: 'd6', start: M('2027-03-03T12:00:00Z'), end: null, odoStart: 5068 },
  ],
  shifts: [], costs: [], trips: [], odo: [],
};
test('batches make work periods by themselves, split by a gap over three hours', () => {
  const { periods } = D.workPeriods(day, D.settingsOf({}));
  assert.strictEqual(periods.length, 2);
  assert.deepStrictEqual(periods[0].batches.map(b => b.id), ['p1', 'p2']); assert.deepStrictEqual(periods[1].batches.map(b => b.id), ['p3']);
  assert.ok(periods.every(p => p.derived));
});
test('drives during, between, just before and just after batches are work; the rest wait to be sorted', () => {
  const { periods, kinds } = D.workPeriods(day, D.settingsOf({}));
  assert.deepStrictEqual(kinds, { d0: 'to-work', d1: 'work', d2: 'work', d3: 'home', d4: 'unsorted', d5: 'personal', d6: 'driving' });
  const k = D.shiftKm(periods[0], periods[0].batches);
  assert.deepStrictEqual([k.total, k.batch, k.commute, k.between, k.fromOdo], [51, 22, 20, 9, true]);
  assert.strictEqual(D.shiftSummary(periods[0], periods[0].batches, D.settingsOf({})).businessKm, 51, 'all of it counts by default');
  assert.strictEqual(D.shiftSummary(periods[0], periods[0].batches, D.settingsOf({ claimCommute: false })).businessKm, 31);
  assert.ok(periods[0].start <= day.drives[0].start && periods[0].end >= day.drives[3].end, 'the day runs from leaving home to getting back');
});
test('a drive marked business goes in the logbook as its trip, once', () => {
  const all = { ...day, drives: day.drives.map(d => d.id === 'd4' ? { ...d, kind: 'business', tripId: 't9' } : d), trips: [{ id: 't9', date: '2027-03-02', to: 'Bulk Barn', reason: 'Bags', km: 9 }] };
  assert.strictEqual(D.workPeriods(all, D.settingsOf({})).kinds.d4, 'trip');
  const y = D.yearSummary(2027, all, D.settingsOf({}));
  assert.strictEqual(y.km.trips, 9);
  assert.strictEqual(y.km.business, 51 + 6 + 9, 'day one from the drives, the evening batch from its own km, and the trip');
});
test('the year counts the drives’ odometer readings, and the week adds up work periods', () => {
  const y = D.yearSummary(2027, day, D.settingsOf({}));
  assert.strictEqual(y.readings.first.km, 5000); assert.strictEqual(y.km.total, 68);
  assert.strictEqual(y.shifts, 2); assert.strictEqual(y.income, 3900);
  const w = D.weekSummary(day, D.settingsOf({}), '2027-03-02');
  assert.strictEqual(w.shifts, 2); assert.strictEqual(w.batches, 3); assert.strictEqual(w.earned, 3900);
  assert.strictEqual(D.latestOdo(day).km, 5068);
});
test('a typed shift still keeps its own batches and drives', () => {
  const all = { ...day, shifts: [{ id: 'sx', start: M('2027-03-02T14:00:00Z'), end: M('2027-03-02T17:00:00Z'), odoStart: 5009, odoEnd: 5051 }],
    batches: day.batches.map(b => b.id === 'p3' ? b : { ...b, shiftId: 'sx' }) };
  const { periods, kinds } = D.workPeriods(all, D.settingsOf({}));
  assert.strictEqual(periods.length, 2); assert.strictEqual(periods.find(p => p.id === 'sx').batches.length, 2);
  assert.strictEqual(kinds.d1, 'shift'); assert.strictEqual(kinds.d2, 'shift');
});
test('a stop on the way home (gas, a coffee) still counts as getting home; a drive much later does not', () => {
  const all = { ...day, drives: [...day.drives.filter(d => d.id !== 'd4' && d.id !== 'd5'),
    { id: 'g1', start: M('2027-03-02T16:55:00Z'), end: M('2027-03-02T17:05:00Z'), odoStart: 5051, odoEnd: 5055 },
    { id: 'g2', start: M('2027-03-02T21:00:00Z'), end: M('2027-03-02T21:10:00Z'), odoStart: 5055, odoEnd: 5058 }] };
  const { kinds } = D.workPeriods(all, D.settingsOf({}));
  assert.strictEqual(kinds.d3, 'home'); assert.strictEqual(kinds.g1, 'home'); assert.strictEqual(kinds.g2, 'unsorted');
});
test('drives tapped business count in the year, the week and the logbook; weekly pay counts as income, tips kept apart', () => {
  const all = { shifts: [], batches: [], costs: [], trips: [], odo: [{ at: M('2027-01-01T12:00:00Z'), km: 1000 }, { at: M('2027-12-31T12:00:00Z'), km: 1100 }],
    drives: [{ id: 'a', start: M('2027-04-06T14:00:00Z'), end: M('2027-04-06T14:20:00Z'), km: 12, kind: 'business' }, { id: 'b', start: M('2027-04-06T20:00:00Z'), end: M('2027-04-06T20:20:00Z'), km: 8, kind: 'personal' }],
    pay: [{ id: 'p', date: '2027-04-07', amount: 50000, tips: 12000 }] };
  const y = D.yearSummary(2027, all, D.settingsOf({}));
  assert.strictEqual(y.km.drives, 12); assert.strictEqual(y.km.business, 12); assert.strictEqual(y.income, 50000); assert.strictEqual(y.usePct, 0.12);
  const w = D.weekSummary(all, D.settingsOf({}), '2027-04-06');
  assert.strictEqual(w.earned, 50000); assert.strictEqual(w.businessKm, 12); assert.strictEqual(w.drives, 1);
  const rows = D.logRows(2027, all, D.settingsOf({}));
  assert.deepStrictEqual(rows.map(r => [r.kind, r.km, r.reason]), [['drive', 12, 'Instacart deliveries']]);
  assert.strictEqual(D.gstWatch(D.earningsOf(all), M('2027-05-01T12:00:00Z')).total, 38000, 'tips don’t count toward $30,000');
});

test('drives with short stops are one trip; joins and splits you make win; the logbook has one line per trip', () => {
  const at = m => M('2027-04-06T14:00:00Z') + m * 60e3;
  const all = { shifts: [], batches: [], costs: [], trips: [], odo: [],
    drives: [{ id: 'a', start: at(0), end: at(10), km: 4, kind: 'business' }, { id: 'b', start: at(20), end: at(30), km: 3, kind: 'business' },
      { id: 'c', start: at(60), end: at(70), km: 5 }, { id: 'd', start: at(72), end: at(80), km: 2, joinPrev: false }, { id: 'e', start: at(200), end: at(210), km: 6, joinPrev: true }] };
  const s = D.settingsOf({});
  let g = D.driveGroups(all, s).reverse();
  assert.deepStrictEqual(g.map(x => x.drives.map(d => d.id).join('')), ['ab', 'c', 'de']);
  assert.deepStrictEqual(g.map(x => [x.km, x.stops, x.kind]), [[7, 1, 'business'], [5, 0, 'unsorted'], [8, 1, 'unsorted']]);
  g = D.driveGroups(all, D.settingsOf({ joinMinutes: 5 })).reverse();
  assert.deepStrictEqual(g.map(x => x.drives.map(d => d.id).join('')), ['a', 'b', 'c', 'de'], 'a shorter stop setting splits more');
  const rows = D.logRows(2027, all, s);
  assert.deepStrictEqual(rows.map(r => [r.kind, r.km, r.stops]), [['drive', 7, 1]]);
  assert.strictEqual(D.reasonOf(D.settingsOf({ apps: ['Instacart', 'Uber Eats'] })), 'Delivery driving (Instacart, Uber Eats)');
});

test('the tax saver: what write-offs saved, and what each missing thing would add', () => {
  const all = { shifts: [], batches: [], trips: [], odo: [{ at: M('2027-01-01T12:00:00Z'), km: 1000 }, { at: M('2027-06-30T12:00:00Z'), km: 6000 }],
    drives: [{ id: 'a', start: M('2027-04-06T14:00:00Z'), end: M('2027-04-06T14:20:00Z'), km: 2000, kind: 'business' }, { id: 'b', start: M('2027-06-06T20:00:00Z'), end: M('2027-06-06T20:20:00Z'), km: 500 }],
    pay: [{ id: 'p', date: '2027-04-07', amount: 1500000 }], costs: [{ id: 'i', kind: 'insurance', amount: 18900, date: '2027-05-02' }, { id: 'g', kind: 'gas', amount: 60000, date: '2027-05-20', photo: 'x' }] };
  const s = D.settingsOf({ car: { paid: 'loan', value: 1950000, businessStart: '2027-01-01' } }), now = M('2027-06-30T12:00:00Z');
  const t = D.taxSaver(2027, all, s, now), y = D.yearSummary(2027, all, s, now);
  assert.strictEqual(t.writeOffs, y.expenses); assert.ok(t.saved > 0 && t.saved < t.writeOffs, 'saved is the tax on the write-offs, not the write-offs');
  const keys = t.finds.map(f => f.key);
  assert.deepStrictEqual(keys, ['sort', 'bill:insurance', 'bill:interest', 'bill:phone', 'receipts']);
  const ins = t.finds.find(f => f.key === 'bill:insurance'); assert.strictEqual(ins.amount, 18900); assert.strictEqual(ins.last, '2027-05-02');
  assert.ok(Math.abs(ins.gain - 18900 * 0.4 * t.rate / 100) < 60, '40% work use of the bill, at the rate the last dollars are taxed');
  assert.ok(t.finds[0].gain > ins.gain, 'sorting 500 km as work is worth more than one bill');
  // once this month's bill is in, it stops asking; a paid-off car has no interest; no value means no depreciation
  const t2 = D.taxSaver(2027, { ...all, costs: [...all.costs, { id: 'j', kind: 'insurance', amount: 18900, date: '2027-06-28', photo: 'x' }] }, D.settingsOf({ car: { paid: 'owned', businessStart: '2027-01-01' } }), now);
  assert.ok(!t2.finds.some(f => f.key === 'bill:insurance' || f.key === 'bill:interest')); assert.strictEqual(t2.finds[0].key, 'value');
  assert.strictEqual(D.taxSaver(2027, { ...all, odo: [] }, s, now).finds[0].key, 'odo', 'no odometer at the start: nothing car-related counts');
});

test('bank charges that are car costs: gas stations for sure, the rest asks', () => {
  assert.deepStrictEqual(D.costMatch('PETRO-CANADA 1234', -5400), { kind: 'gas', sure: true, name: 'Gas' });
  assert.strictEqual(D.costMatch('SHELL C0451', -450).sure, false, 'a $4.50 snack at the station is not sure');
  assert.strictEqual(D.costMatch('INTACT INSURANCE', -18900).kind, 'insurance'); assert.strictEqual(D.costMatch('INTACT INSURANCE', -18900).sure, false);
  assert.strictEqual(D.costMatch('407 ETR', -1462).kind, 'tolls'); assert.strictEqual(D.costMatch('MR. LUBE #12', -8999).kind, 'maintenance');
  assert.strictEqual(D.costMatch('COSTCO WHOLESALE', -20000), null); assert.strictEqual(D.costMatch('UBER TRIP', -2000), null);
});
test('a driving loss: with job pay it still lowers tax; without, the pay is just covered', () => {
  const all = { shifts: [], batches: [], trips: [], drives: [], odo: [{ at: M('2027-01-01T12:00:00Z'), km: 1000 }, { at: M('2027-06-30T12:00:00Z'), km: 2000 }],
    pay: [{ id: 'p', date: '2027-04-07', amount: 50000 }], costs: [{ id: 'x', kind: 'supplies', amount: 80000, date: '2027-05-02' }] };
  const now = M('2027-06-30T12:00:00Z');
  const alone = D.taxSaver(2027, all, D.settingsOf({ car: { businessStart: '2027-01-01' } }), now);
  assert.strictEqual(alone.covered, true); assert.strictEqual(alone.saved, Math.round(50000 * 0.25), 'no more than the tax on the pay');
  const job = D.taxSaver(2027, all, D.settingsOf({ jobIncome: 4000000, car: { businessStart: '2027-01-01' } }), now);
  assert.strictEqual(job.covered, false); assert.ok(job.saved > alone.saved, 'the $300 loss comes off the job pay too');
});

// ---------- v1.0.1: the same money is counted once ----------
test('a batch and the deposit that paid for it count once; a batch with no deposit yet still counts', () => {
  const set = { apps: ['Instacart', 'Uber Eats'] }, now = T('2027-03-20T12:00:00');
  const all = { shifts: [], costs: [], trips: [], odo: [], drives: [],
    batches: [{ id: 'jan', at: T('2027-01-10T18:00:00'), pay: 7000, tip: 0 },                       // no deposit ever came in for it (Budget it wasn't linked yet)
      { id: 'mar', at: T('2027-03-02T18:00:00'), pay: 5000, tip: 1000, km: 10, minutes: 60 }],     // paid by the deposit on March 10
    pay: [{ id: 'p1', date: '2027-03-10', amount: 6000, tips: 1000, platform: 'Instacart' }, { id: 'p2', date: '2027-03-10', amount: 2000, platform: 'Uber Eats' }] };
  const y = D.yearSummary(2027, all, set, now);
  assert.strictEqual(y.income, 15000, 'January’s batch + the Instacart deposit + the Uber Eats deposit; March’s batch is in the deposit');
  assert.strictEqual(y.countedOnce, true); assert.strictEqual(y.incomeTips, 1000);
  assert.strictEqual(D.gstWatch(D.earningsOf(all, set), now).total, 14000, 'the $30,000 line sees each dollar once, without tips');
  // a week shows the work done in it (v1.1.1): the batch in its own week, and in the week the deposits came only the
  // other app's pay, because the Instacart deposit is the March batch's money
  assert.strictEqual(D.weekSummary(all, set, '2027-03-10').earned, 2000, 'the week the deposits came in: only the pay no batch stands for');
  assert.strictEqual(D.weekSummary(all, set, '2027-03-02').earned, 6000, 'the week of the batch keeps its money once it is paid');
  assert.strictEqual(D.weekSummary(all, set, '2027-01-10').earned, 7000);
  // a deposit from another app pays for none of the main app's batches
  const other = { ...all, pay: [all.pay[1]] };
  assert.strictEqual(D.yearSummary(2027, other, set, now).income, 15000, 'both batches and the Uber Eats deposit');
  // with no batches at all nothing changes: deposits are the income
  assert.strictEqual(D.yearSummary(2027, { ...all, batches: [] }, set, now).income, 8000);
  // a batch at the end of December paid in January is next year's deposit, not this year's batch
  const edge = { ...all, batches: [{ id: 'dec', at: T('2026-12-29T18:00:00'), pay: 4000, tip: 0 }], pay: [{ id: 'p3', date: '2027-01-06', amount: 4000 }] };
  // pay counts in the year it was earned (v1.5.0, the CRA's accrual rule): the January 6 deposit pays the week of Dec 28, driven on Dec 29
  assert.strictEqual(D.yearSummary(2026, edge, set, now).income, 4000); assert.strictEqual(D.yearSummary(2027, edge, set, now).income, 0);
  // in the year it reached the bank, as before, when that is chosen in Settings
  const paid = { ...set, payYear: 'paid' };
  assert.strictEqual(D.yearSummary(2026, edge, paid, now).income, 0); assert.strictEqual(D.yearSummary(2027, edge, paid, now).income, 4000);
});
test('a business drive keeps counting when the logbook trip made from it is deleted', () => {
  const d = { id: 'd', start: T('2027-04-01T14:00:00'), end: T('2027-04-01T14:30:00'), km: 12, kind: 'business', tripId: 't' };
  const base = { shifts: [], batches: [], costs: [], odo: [], pay: [], drives: [d] };
  const withTrip = { ...base, trips: [{ id: 't', date: '2027-04-01', to: 'Staples', reason: 'Receipt book', km: 12 }] };
  assert.strictEqual(D.workPeriods(withTrip, {}).kinds.d, 'trip'); assert.strictEqual(D.yearSummary(2027, withTrip, {}).km.business, 12, 'counted once, by the trip');
  const gone = { ...base, trips: [] };
  assert.strictEqual(D.workPeriods(gone, {}).kinds.d, 'business'); assert.strictEqual(D.yearSummary(2027, gone, {}).km.business, 12, 'still business km, as it was marked');
  assert.strictEqual(D.yearSummary(2027, { ...base, trips: [{ ...withTrip.trips[0], deletedAt: 1 }] }, {}).km.business, 12);
});

// ---------- v1.1.1: a week shows the work done in it ----------
test('with pay every Wednesday, each week shows what was earned in it, on any day you look', () => {
  const set = D.settingsOf({ apps: ['Instacart', 'Uber Eats'] }), L = iso => new Date(iso).getTime();
  const all = { shifts: [], costs: [], trips: [], odo: [], drives: [], batches: [], pay: [] };
  // four weeks from Monday March 1, 2027: Monday to Saturday, two batches a day ($40 + $10 tip each = $600 a week), paid the Wednesday after
  let n = 0;
  for (let w = 0; w < 4; w++) {
    for (let d = 0; d < 6; d++) for (const hh of ['12:30', '16:00']) all.batches.push({ id: 'b' + (++n), at: L(D.addDays('2027-03-01', w * 7 + d) + 'T' + hh + ':00'), pay: 4000, tip: 1000, km: 20, minutes: 150 });
    all.pay.push({ id: 'p' + w, date: D.addDays('2027-03-01', w * 7 + 9), amount: 60000, tips: 12000, platform: 'Instacart' });
  }
  const seenOn = day => ({ ...all, pay: all.pay.filter(p => p.date <= day), batches: all.batches.filter(b => D.dayOf(b.at) <= day) });
  // Monday morning's "Last week": it read $900 (last week's Thursday to Saturday on top of the deposit for the week before)
  assert.strictEqual(D.weekSummary(seenOn('2027-03-15'), set, '2027-03-08').earned, 60000);
  assert.strictEqual(D.weekSummary(seenOn('2027-03-22'), set, '2027-03-15').earned, 60000);
  // the same week later on, once it has been paid: still its own $600 (and its tips), not $0
  const later = D.weekSummary(seenOn('2027-04-10'), set, '2027-03-15');
  assert.strictEqual(later.earned, 60000); assert.strictEqual(later.tip, 12000);
  // part-way through a week: what has been earned so far, without the deposit for the week before
  assert.strictEqual(D.weekSummary(seenOn('2027-03-18'), set, '2027-03-15').earned, 40000);
  // every week comes to the same per hour and set-aside, because every week was the same work
  const weeks = ['2027-03-01', '2027-03-08', '2027-03-15', '2027-03-22'].map(d => D.weekSummary(seenOn('2027-04-10'), set, d));
  assert.strictEqual(new Set(weeks.map(w => w.perHour)).size, 1); assert.strictEqual(new Set(weeks.map(w => w.setAside)).size, 1);
  // the year still counts each dollar once: the four deposits, not the batches they paid for
  assert.strictEqual(D.yearSummary(2027, all, set, L('2027-04-10T12:00:00')).income, 240000);
  // pay in one sum with no batch logged for it still shows in the week it came, and so does another app's pay
  const sums = { ...all, batches: [], pay: [{ id: 'q1', date: '2027-03-10', amount: 55000, platform: 'Instacart' }] };
  assert.strictEqual(D.weekSummary(sums, set, '2027-03-10').earned, 55000);
  const two = { ...all, pay: [...all.pay, { id: 'u1', date: '2027-03-10', amount: 9000, platform: 'Uber Eats' }] };
  assert.strictEqual(D.weekSummary(two, set, '2027-03-08').earned, 69000);
});
test('pay added in one sum has no hours behind it, so it stays out of the hourly figure', () => {
  // v1.1.1: a 2-hour shift that earned $50 and $300 from another app the same week used to read as about $175 an hour
  const set = { apps: ['Instacart', 'Uber Eats'], claimCommute: false }, now = T('2027-03-20T12:00:00');
  const sh = { id: 's', start: T('2027-03-02T16:00:00'), end: T('2027-03-02T18:00:00') };
  const base = { shifts: [sh], costs: [], trips: [], odo: [], drives: [], batches: [{ id: 'b', shiftId: 's', at: T('2027-03-02T17:00:00'), pay: 4000, tip: 1000, minutes: 60 }], pay: [] };
  const plain = D.weekSummary(base, set, '2027-03-02');
  assert.strictEqual(plain.earned, 5000); assert.strictEqual(plain.lump, 0); assert.strictEqual(plain.perHour, 2500);
  const other = { ...base, pay: [{ id: 'p', date: '2027-03-03', amount: 30000, platform: 'Uber Eats' }] };
  const w = D.weekSummary(other, set, '2027-03-02');
  assert.strictEqual(w.earned, 35000, 'the money counts'); assert.strictEqual(w.lump, 30000); assert.strictEqual(w.net, 35000);
  assert.strictEqual(w.perHour, 2500, 'the hourly figure is for the hours that were logged');
  // the year: the same
  const y0 = D.yearSummary(2027, base, set, now), y = D.yearSummary(2027, other, set, now);
  assert.strictEqual(y.income, 35000); assert.strictEqual(y.lump, 30000); assert.strictEqual(y.perHour, y0.perHour); assert.strictEqual(y0.perHour, 2500);
  // a main-app deposit that pays for the batch is not "one sum with no hours": the week and its hourly figure don't change
  const paid = { ...base, pay: [{ id: 'p', date: '2027-03-10', amount: 5000, tips: 1000, platform: 'Instacart' }] };
  assert.strictEqual(D.weekSummary(paid, set, '2027-03-02').perHour, 2500); assert.strictEqual(D.weekSummary(paid, set, '2027-03-10').earned, 0);
  assert.strictEqual(D.yearSummary(2027, paid, set, now).perHour, 2500); assert.strictEqual(D.yearSummary(2027, paid, set, now).lump, 0);
});
test('a store’s pay per hour and per km use only the batches that have a time or a distance', () => {
  // v1.1.1: two $20 batches at one store, one timed at an hour and one logged without its minutes, read as $40 an hour
  const st = D.byStore([{ id: 'a', store: 'Costco', pay: 1500, tip: 500, km: 10, minutes: 60 }, { id: 'b', store: 'Costco', pay: 2000, tip: 0 }])[0];
  assert.strictEqual(st.n, 2); assert.strictEqual(st.avg, 2000); assert.strictEqual(st.perHour, 2000); assert.strictEqual(st.perKm, 200);
  assert.strictEqual(st.timed, undefined);
  // every batch timed: nothing changes
  const all = D.byStore([{ id: 'a', store: 'Costco', pay: 1500, tip: 500, km: 10, minutes: 60 }, { id: 'b', store: 'Costco', pay: 2000, tip: 0, km: 10, minutes: 30 }])[0];
  assert.strictEqual(all.perHour, Math.round(4000 * 60 / 90)); assert.strictEqual(all.perKm, 200);
  // none timed: no hourly figure
  assert.strictEqual(D.byStore([{ id: 'a', store: 'Costco', pay: 1500, tip: 500 }])[0].perHour, null);
});
test('a fill-up saved without its odometer reading still counts in the gas cost per km', () => {
  // v1.1.1: its money was left out, so three fill-ups with a fourth in between read as cheaper driving than it was
  const fills = [
    { kind: 'gas', amount: 6000, litres: 40, odo: 1000, date: '2027-01-05' },
    { kind: 'gas', amount: 6000, litres: 40, odo: 1500, date: '2027-01-12' },
    { kind: 'gas', amount: 6000, litres: 40, date: '2027-01-15' },                // no odometer typed
    { kind: 'gas', amount: 6000, litres: 40, odo: 2500, date: '2027-01-26' },
  ];
  assert.strictEqual(D.costPerKm(fills, s).gas, 12, '$180 over 1,500 km');
  assert.strictEqual(D.costPerKm(fills.filter(f => f.odo), s).gas, 8, 'without the one in between');
  // one from before the first reading, or after the last, is outside the stretch and stays out
  assert.strictEqual(D.costPerKm([{ kind: 'gas', amount: 9000, date: '2027-01-02' }, ...fills, { kind: 'gas', amount: 9000, date: '2027-02-02' }], s).gas, 12);
});

test('a personal errand in the middle of work is not work km, also when the km come from the odometer span', () => {
  const t = hm => Date.parse('2027-05-04T' + hm + ':00Z');
  const mk = errand => ({ shifts: [], trips: [], costs: [], pay: [],
    batches: [{ id: 'b1', at: t('14:30'), minutes: 30, pay: 1500, tip: 0, km: 8 }, { id: 'b2', at: t('16:10'), minutes: 40, pay: 1800, tip: 0, km: 9 }],
    drives: [{ id: 'd1', start: t('13:50'), end: t('14:20'), odoStart: 100, odoEnd: 110 },
      { id: 'd2', start: t('14:35'), end: t('14:55'), odoStart: 110, odoEnd: 125, ...errand },
      { id: 'd3', start: t('15:00'), end: t('15:30'), odoStart: 125 },   // the car's reading at the end didn't come through
      { id: 'd4', start: t('15:40'), end: t('16:10'), odoStart: 140, odoEnd: 150 }] });
  const kmOf = all => { const { periods } = D.workPeriods(all, D.settingsOf({})); return D.shiftKm(periods[0], periods[0].batches).total; };
  assert.strictEqual(kmOf(mk({})), 50, 'nothing marked: the whole span');
  // marked personal, it was still inside the span from 100 to 150 and counted as work
  assert.strictEqual(kmOf(mk({ kind: 'personal' })), 35);
  // marked business it is counted on its own (businessDrives), so it comes off the span too and isn't counted twice
  const biz = mk({ kind: 'business' }); assert.strictEqual(kmOf(biz), 35); assert.strictEqual(D.businessDrives(biz, D.settingsOf({})).length, 1);
  // with every drive's km known nothing changes: the period is the sum of its own drives
  const full = mk({ kind: 'personal' }); full.drives[2].odoEnd = 140; assert.strictEqual(kmOf(full), 35);
});
