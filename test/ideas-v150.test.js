// v1.5.0: ready for driving, tax dates, best times, the weekly goal, pay in the year it was earned, the T2125 lines,
// GST/HST once registered, points and streaks, the tax pot weeks, overlapping drives, and job pay typed for last year.
// Run with: node --test test/*.test.js (CI runs it with no TZ set: the tests that need Toronto time set it here)
process.env.TZ = 'America/Toronto';
const { test } = require('node:test');
const assert = require('node:assert');
const D = require('../drive.js');
const S = require('../server.js');

const T = iso => new Date(iso).getTime();
const empty = () => ({ shifts: [], batches: [], costs: [], trips: [], odo: [], drives: [], pay: [], offers: [] });

test('drives that overlap in time count their km once', () => {
  const a = { id: 'a', start: T('2027-03-01T10:00:00'), end: T('2027-03-01T10:40:00'), km: 20 };
  const b = { id: 'b', start: T('2027-03-01T10:05:00'), end: T('2027-03-01T10:30:00'), km: 12 };   // the same driving, logged twice
  const c = { id: 'c', start: T('2027-03-01T12:00:00'), end: T('2027-03-01T12:20:00'), km: 8 };
  assert.strictEqual(D.kmOfDrives([a, b, c]), 28, 'the longest of the overlapping two, then the third');
  const withOdo = [{ ...a, odoStart: 100, odoEnd: 120 }, { ...b, odoStart: 104, odoEnd: 125 }];
  assert.strictEqual(D.kmOfDrives(withOdo), 25, 'with readings on both: first start to last end');
  // in the year: two business drives that overlap were 32 km, now 20
  const all = { ...empty(), drives: [{ ...a, kind: 'business' }, { ...b, kind: 'business' }] };
  assert.strictEqual(D.yearSummary(2027, all, {}).km.drives, 20);
  assert.strictEqual(D.weekSummary(all, {}, '2027-03-01').businessKm, 20);
  assert.strictEqual(D.logRows(2027, all, {}).reduce((x, r) => x + r.km, 0), 20);
});

test('ready for driving ticks itself from what Drive it sees, and the insurer by a tap', () => {
  let r = D.readyCheck(empty(), {});
  assert.strictEqual(r.left, 6); assert.strictEqual(r.done, false);
  const all = { ...empty(), drives: [{ id: 'd', start: T('2026-12-20T10:00:00'), end: T('2026-12-20T10:20:00'), odoStart: 41000, odoEnd: 41012 }], offers: [{ id: 'o', at: T('2026-12-20T11:00:00') }] };
  r = D.readyCheck(all, { car: { value: 1800000, businessStart: '2027-01-02' } });
  assert.deepStrictEqual(r.items.filter(i => !i.done).map(i => i.key), ['insurer']);
  r = D.readyCheck(all, { car: { value: 1800000, businessStart: '2027-01-02' }, ready: { insurer: true } });
  assert.strictEqual(r.done, true);
  // a leased car needs no value; the car answering through Home it counts as the odometer reading
  r = D.readyCheck(empty(), { car: { paid: 'lease' } }, { carOk: Date.now() });
  assert.ok(r.items.find(i => i.key === 'car').done); assert.ok(r.items.find(i => i.key === 'odo').done);
});

test('tax dates: April 30 and June 15 after a year with driving, moved off weekends, and instalments only when owed', () => {
  const pay = [{ id: 'p', date: '2027-03-10', amount: 2000000 }];   // $20,000 of driving pay in 2027
  const all = { ...empty(), pay };
  let t = D.taxDates(all, {}, T('2027-03-20T12:00:00'));
  const balance = t.dates.find(d => d.key === 'balance-2027'), ret = t.dates.find(d => d.key === 'return-2027');
  assert.strictEqual(balance.day, '2028-05-01', 'April 30, 2028 is a Sunday: the Monday');
  assert.strictEqual(ret.day, '2028-06-15');
  assert.ok(balance.amount > 0);
  assert.strictEqual(t.instalments.need, false, 'no driving in 2025 or 2026: the CRA doesn’t ask yet');
  assert.match(t.instalments.note, /may ask for instalments next year/);
  // a year later, after a year over $3,000: the four instalment dates come
  const two = { ...all, pay: [...pay, { id: 'q', date: '2028-03-08', amount: 2000000 }] };
  t = D.taxDates(two, {}, T('2028-03-20T12:00:00'));
  assert.strictEqual(t.instalments.need, true);
  assert.deepStrictEqual(t.dates.filter(d => d.kind === 'instalment').map(d => d.day), ['2028-06-15', '2028-09-15', '2028-12-15'], 'March 15 is past');
  assert.ok(t.dates.find(d => d.key === 'balance-2027' && d.day === '2028-05-01'));
  // "I don't pay them" wins; nothing logged = no dates
  assert.strictEqual(D.taxDates(two, { instalments: 'no' }, T('2028-03-20T12:00:00')).instalments.need, false);
  assert.strictEqual(D.taxDates(empty(), {}, T('2027-03-20T12:00:00')).dates.length, 0);
  // GST/HST dates once registered
  assert.ok(D.taxDates(all, { gstRegistered: true }, T('2027-03-20T12:00:00')).dates.some(d => d.kind === 'gst'));
});

test('best times: per hour by day and part of the day, from each week when there are no batches', () => {
  // three weeks of Saturday mornings that paid well, then three weeks of Tuesday evenings that paid less
  const drives = [], pay = [];
  for (let w = 0; w < 3; w++) {
    const sat = D.addDays('2027-03-06', 7 * w), tue = D.addDays('2027-03-23', 7 * w);
    drives.push({ id: 's' + w, start: T(sat + 'T08:00:00'), end: T(sat + 'T11:00:00'), km: 30, kind: 'business' });
    drives.push({ id: 't' + w, start: T(tue + 'T18:00:00'), end: T(tue + 'T19:00:00'), km: 10, kind: 'business' });
    pay.push({ id: 'p' + w, date: D.addDays(sat, -1), amount: 12000 }, { id: 'q' + w, date: D.addDays(tue, 1), amount: 2000 });
  }
  const b = D.bestSlots({ ...empty(), drives, pay }, {}, null, T('2027-04-20T12:00:00'));
  assert.strictEqual(b.from, 'weeks');
  assert.ok(b.best && b.best.name === 'Saturday mornings', JSON.stringify(b.best));
  assert.ok(b.worst && b.worst.name === 'Tuesday evenings');
  assert.match(b.say, /^Saturday mornings pay \$\d+ an hour, Tuesday evenings \$\d+\.$/);
  // pay per app this year
  const apps = D.bestSlots({ ...empty(), pay: [{ id: 'a', date: '2027-03-03', amount: 5000, platform: 'Instacart' }, { id: 'b', date: '2027-03-04', amount: 2000, platform: 'Uber Eats' }] }, { apps: ['Instacart', 'Uber Eats'] }, null, T('2027-04-01T12:00:00'));
  assert.deepStrictEqual(apps.byApp.map(x => x.app), ['Instacart', 'Uber Eats']);
  assert.match(D.bestSlots(empty(), {}).say, /few weeks/);
});

test('the weekly goal: how far along, and the hours left at the usual rate', () => {
  assert.strictEqual(D.weekGoal(empty(), {}), null, 'no goal, no bar');
  const drives = [], pay = [];
  // last week: 10 hours of business drives, $250 paid (no gas: km 0)
  for (let i = 0; i < 5; i++) drives.push({ id: 'l' + i, start: T(`2027-03-0${1 + i}T10:00:00`), end: T(`2027-03-0${1 + i}T12:00:00`), km: 0, kind: 'business' });
  pay.push({ id: 'p', date: '2027-03-05', amount: 25000 });
  const g = D.weekGoal({ ...empty(), drives, pay }, { weekGoal: 30000 }, '2027-03-10');
  assert.strictEqual(g.goal, 30000); assert.strictEqual(g.net, 0); assert.strictEqual(g.usual, 2500);
  assert.strictEqual(g.hoursMore, 12, '$300 at $25 an hour');
  assert.strictEqual(g.reached, false);
});

test('pay in the year it was earned: a January deposit for the last week of December counts by the days driven', () => {
  const drives = [{ id: 'a', start: T('2027-12-29T10:00:00'), end: T('2027-12-29T14:00:00'), km: 40, kind: 'business' },
    { id: 'b', start: T('2027-12-30T10:00:00'), end: T('2027-12-30T14:00:00'), km: 40, kind: 'business' },
    { id: 'c', start: T('2028-01-02T10:00:00'), end: T('2028-01-02T14:00:00'), km: 40, kind: 'business' }];
  const pay = [{ id: 'p', date: '2028-01-05', amount: 30000, tips: 3000 }];   // pays Dec 27 to Jan 2
  const all = { ...empty(), drives, pay };
  assert.strictEqual(D.settingsOf({}).payYear, 'earned', 'the default since v1.5.0');
  assert.strictEqual(D.yearSummary(2027, all, {}).income, 20000, 'two of the three days are in 2027');
  assert.strictEqual(D.yearSummary(2028, all, {}).income, 10000);
  assert.strictEqual(D.yearSummary(2027, all, {}).incomeTips, 2000);
  assert.strictEqual(D.yearSummary(2027, all, { payYear: 'paid' }).income, 0, 'in the year it reached the bank, when chosen');
  // a deposit whose week is all in one year is untouched
  assert.deepStrictEqual(D.payShares({ date: '2027-06-09' }, all, D.settingsOf({}), {}), { 2027: 1 });
  // a deposit that pays for a batch on its own day counts that day too, so the batch's year gets its share
  const jan = { ...empty(), pay: [{ id: 'q', date: '2028-01-02', amount: 41250, tips: 9600 }], batches: [{ id: 'b1', at: T('2028-01-02T11:00:00'), pay: 1450, tip: 600 }] };
  assert.strictEqual(D.yearSummary(2028, jan, {}).income, 41250, 'the Jan 2 batch was paid by the Jan 2 deposit');
  assert.strictEqual(D.yearSummary(2027, jan, {}).income, 0);
});

test('the T2125 lines add up to the year', () => {
  const all = { ...empty(), pay: [{ id: 'p', date: '2027-05-05', amount: 1000000 }],
    odo: [{ id: 'o1', at: T('2027-01-02T09:00:00'), km: 40000 }, { id: 'o2', at: T('2027-12-30T09:00:00'), km: 50000 }],
    trips: [{ id: 't', date: '2027-05-01', to: 'Stores', reason: 'Deliveries', km: 5000 }],
    costs: [{ id: 'g', kind: 'gas', amount: 100000, date: '2027-05-01' }, { id: 'pk', kind: 'parking', amount: 5000, date: '2027-05-01' },
      { id: 'ph', kind: 'phone', amount: 60000, date: '2027-05-01' }, { id: 'su', kind: 'supplies', amount: 4000, date: '2027-05-01' }, { id: 'to', kind: 'tolls', amount: 3000, date: '2027-05-01' }] };
  const t = D.t2125(2027, all, {}), line = n => t.rows.find(r => r.line === n).amount;
  assert.strictEqual(line('8299'), 1000000);
  assert.strictEqual(line('9281'), 50000 + 5000, 'gas at 50% business use, parking in full');
  assert.strictEqual(line('9220'), 30000, 'half the phone');
  assert.strictEqual(line('8811'), 4000); assert.strictEqual(line('9270'), 3000);
  assert.strictEqual(line('9368'), line('8811') + line('9220') + line('9281') + line('9270') + line('9936'));
  assert.strictEqual(line('9946'), 1000000 - line('9368'));
  assert.strictEqual(t.chartA.find(r => r.name === 'Fuel and oil').amount, 100000);
});

test('GST/HST once registered: collected, claimed back, and the two methods', () => {
  assert.strictEqual(D.gstHelper(2027, empty(), {}), null);
  const all = { ...empty(), pay: [{ id: 'p', date: '2027-05-05', amount: 113000 }], costs: [{ id: 'pk', kind: 'parking', amount: 11300, date: '2027-05-01' }, { id: 'i', kind: 'insurance', amount: 20000, date: '2027-05-01' }] };
  const g = D.gstHelper(2027, all, { gstRegistered: true, gstFrom: '2027-04-01' });
  assert.strictEqual(g.sales, 113000); assert.strictEqual(g.collected, 13000);
  assert.strictEqual(g.itc, 1300, 'parking has HST; insurance has none');
  assert.strictEqual(g.regular, 11700);
  assert.strictEqual(g.quick, Math.round(113000 * 0.088 - 113000 * 0.01));
  assert.strictEqual(D.gstHelper(2027, all, { gstRegistered: true, gstFrom: '2027-06-01' }).sales, 0, 'pay before the registration has no HST');
});

test('points and streaks count what Drive it sees, in plain numbers', () => {
  const now = T('2027-03-17T12:00:00');   // a Wednesday
  const drives = [
    // last week: sorted the same day (10 points), and nothing left to sort when the week ended
    { id: 'a', start: T('2027-03-09T10:00:00'), end: T('2027-03-09T10:30:00'), km: 10, kind: 'business', sortedAt: T('2027-03-09T20:00:00') },
    // the week before: sorted late (the Wednesday after): no streak that week
    { id: 'b', start: T('2027-03-02T10:00:00'), end: T('2027-03-02T10:30:00'), km: 10, kind: 'personal', sortedAt: T('2027-03-10T09:00:00') },
    // this week, sorted today
    { id: 'c', start: T('2027-03-17T09:00:00'), end: T('2027-03-17T09:20:00'), km: 5, kind: 'business', sortedAt: T('2027-03-17T11:00:00') }];
  const costs = [{ id: 'r', kind: 'gas', amount: 4000, date: '2027-03-16', photo: 'a'.repeat(24) }];
  const p = D.pointsOf({ ...empty(), drives, costs }, {}, now);
  assert.strictEqual(p.app, 'Drive it'); assert.strictEqual(p.hidden, false);
  assert.strictEqual(p.week.start, '2027-03-15'); assert.strictEqual(p.week.points, 10 + 5);
  assert.strictEqual(p.total, 10 + 10 + 5);
  assert.deepStrictEqual(p.streaks.map(x => [x.key, x.count]), [['sorted', 1]]);
  assert.match(p.summary, /^Drive it: 15 points this week, 1-week streak with nothing left to sort\.$/);
  assert.strictEqual(D.pointsOf(empty(), { points: false }, now).hidden, true);
  // the goal: 50 a week it was reached, and its own streak
  const pay = [{ id: 'p1', date: '2027-03-03', amount: 40000 }, { id: 'p2', date: '2027-03-10', amount: 40000 }];
  const g = D.pointsOf({ ...empty(), pay }, { weekGoal: 30000 }, now);
  assert.deepStrictEqual(g.streaks.find(x => x.key === 'goal').count, 2);
  assert.strictEqual(g.total, 100);
});

test('the tax pot sends the last 8 finished weeks', () => {
  const all = { ...empty(), pay: [{ id: 'p', date: '2027-03-10', amount: 100000 }] };
  const w = D.taxPotWeeks(all, {}, T('2027-03-17T12:00:00'));
  assert.strictEqual(w.length, 8); assert.strictEqual(w[0].week, '2027-03-08');
  assert.ok(w[0].amount > 25000, 'income tax and CPP: ' + w[0].amount);
  assert.ok(w.slice(1).every(x => x.amount === 0));
});

test('job pay typed from January to June can be last year’s', () => {
  const was = { jobIncome: 8000000, jobIncomeYear: 2027 };
  const a = S.stampJob(was, { ...was, jobIncome: 7500000, jobFor: 2027 }, 2028);
  assert.strictEqual(a.pastJob[2027], 7500000, 'kept for 2027');
  assert.strictEqual(a.jobIncome, 0, 'the box was 2027’s: it starts again for 2028'); assert.strictEqual(a.jobIncomeYear, 2028); assert.ok(!('jobFor' in a));
  const kept = S.stampJob({ jobIncome: 1000000, jobIncomeYear: 2028 }, { jobIncome: 7500000, jobIncomeYear: 2028, jobFor: 2027 }, 2028);
  assert.strictEqual(kept.jobIncome, 1000000, 'this year’s already typed stays'); assert.strictEqual(kept.pastJob[2027], 7500000);
  assert.strictEqual(D.jobPay(D.settingsOf(a), 2027), 7500000, 'last year’s T4 wins for last year');
  assert.strictEqual(D.jobPay(D.settingsOf(a), 2028), 0, 'and nothing counts for this year until typed');
  // typed for this year, it is stamped with this year as before
  const b = S.stampJob(was, { ...was, jobIncome: 9000000, jobFor: 2028 }, 2028);
  assert.strictEqual(b.jobIncomeYear, 2028); assert.strictEqual(b.pastJob[2027], 8000000);
});
