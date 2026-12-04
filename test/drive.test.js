// The maths Drive it shares between the laptop, the phone page and the assistant connector.
// Run with: node --test test/*.test.js
const { test } = require('node:test');
const assert = require('node:assert');
const D = require('../drive.js');

const s = D.settingsOf({});
const T = iso => Date.parse(iso);
const shift = { id: 's', start: T('2027-03-01T15:00:00Z'), end: T('2027-03-01T19:00:00Z'), odoStart: 1000, odoEnd: 1080, commuteKm: 10 };
const batches = [
  { id: 'a', shiftId: 's', at: shift.start + 3600e3, pay: 1000, tip: 500, km: 20, minutes: 60, store: 'A' },
  { id: 'b', shiftId: 's', at: shift.start + 7200e3, pay: 800, tip: 0, km: 15, minutes: 50, store: 'B' },
];

test('settings fall back to sensible defaults and keep what was typed', () => {
  assert.strictEqual(s.platform, 'Instacart'); assert.strictEqual(s.setAsidePct, 25); assert.strictEqual(s.claimCommute, false);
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
  assert.strictEqual(x.businessKm, 70, 'commuting is not business by default');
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
