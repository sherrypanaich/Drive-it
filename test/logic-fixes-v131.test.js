// Wrong answers in normal use, found by walking through a real driving week and tax year. Run with:
// node --test test/logic-fixes-v131.test.js
'use strict';
process.env.TZ = process.env.TZ || 'America/Toronto';
const { test, before, after } = require('node:test');
const assert = require('node:assert');
const { spawn, spawnSync } = require('child_process');
const fs = require('fs');
const net = require('net');
const os = require('os');
const path = require('path');
const D = require('../drive');

const T = s => new Date(s).getTime();
const none = { shifts: [], batches: [], costs: [], pay: [], trips: [], drives: [], odo: [] };

// ---------- tips inside a bank deposit ----------
test('a deposit from the bank keeps the tips of the batches it paid: they don’t turn into GST/HST sales', () => {
  // 40 weeks of Mon–Fri batches, $100 pay + $60 tips a day, each week paid the Wednesday after (from Budget it: no tips on it)
  const batches = [], pay = []; let day = '2026-01-05';
  for (let w = 0; w < 40; w++) {
    for (let i = 0; i < 5; i++) batches.push({ id: `b${w}_${i}`, at: T(D.addDays(day, i) + 'T19:00:00'), pay: 10000, tip: 6000, km: 10, minutes: 60 });
    pay.push({ id: 'p' + w, date: D.addDays(day, 9), amount: 80000, platform: 'Instacart' });
    day = D.addDays(day, 7);
  }
  const all = { ...none, batches, pay }, s = D.settingsOf({}), now = T('2026-10-20T12:00:00');
  const before = D.gstWatch(D.earningsOf({ ...all, pay: [] }, s), now), after = D.gstWatch(D.earningsOf(all, s), now);
  assert.strictEqual(before.total, 2000000);
  assert.strictEqual(after.total, before.total, 'the same $20,000 of sales once the deposits are in');
  assert.strictEqual(after.state, 'fine', 'not "over $30,000: register"');
  const y = D.yearSummary(2026, all, s, now);
  assert.strictEqual(y.income, 3200000); assert.strictEqual(y.incomeTips, 1200000, 'the year’s tips stay $12,000');
  // tips typed on a deposit are kept as typed
  const typed = D.earningsOf({ ...all, pay: [{ ...pay[0], tips: 1000 }] }, s).find(x => x.id === 'p0');
  assert.strictEqual(typed.tip, 1000);
  // another app's deposit covers no batches, so it takes none of their tips
  const uber = D.earningsOf({ ...all, pay: [{ id: 'u', date: '2026-01-14', amount: 5000, platform: 'Uber Eats' }] }, D.settingsOf({ apps: ['Instacart', 'Uber Eats'] })).find(x => x.id === 'u');
  assert.strictEqual(uber.tip, 0); assert.strictEqual(uber.pay, 5000);
});

// ---------- the week's set-aside ----------
test('the week sets aside CPP as well as the income-tax %, as the year does', () => {
  const batches = [0, 1, 2].map(i => ({ id: 'b' + i, at: T(`2026-10-0${5 + i}T18:00:00`), pay: 20000, tip: 0, minutes: 60 }));
  const all = { ...none, batches };
  const w = D.weekSummary(all, D.settingsOf({}), '2026-10-07');
  assert.strictEqual(w.earned, 60000);
  assert.strictEqual(w.setAside, Math.round(60000 * (0.25 + D.cppFor(2026).rate)), '25% income tax + 11.9% CPP of $600');
  // a job already paying past the first CPP ceiling leaves only CPP2; past the second, none
  const ceil = D.cppFor(2026);
  assert.strictEqual(D.weekSummary(all, D.settingsOf({ jobIncome: ceil.ympe + 1 }), '2026-10-07').setAside, Math.round(60000 * (0.25 + ceil.rate2)));
  assert.strictEqual(D.weekSummary(all, D.settingsOf({ jobIncome: ceil.yampe }), '2026-10-07').setAside, 15000);
});

// ---------- odometer typed at the pump ----------
test('an odometer reading typed with a fill-up counts as one of the year’s readings', () => {
  const s = D.settingsOf({});
  const all = { ...none, batches: [{ id: 'b', at: T('2026-05-02T18:00:00'), pay: 30000, tip: 0, km: 4000, minutes: 60 }],
    costs: [{ id: 'g1', kind: 'gas', amount: 6000, litres: 40, odo: 31000, date: '2026-01-03' }, { id: 'g2', kind: 'gas', amount: 6000, litres: 40, odo: 52000, date: '2026-12-29' },
      { id: 'i', kind: 'insurance', amount: 240000, date: '2026-02-01' }] };
  const y = D.yearSummary(2026, all, s, T('2027-01-10T12:00:00'));
  assert.strictEqual(y.km.total, 21000);
  assert.strictEqual(y.readings.missingStart, false); assert.strictEqual(y.readings.missingEnd, false);
  assert.ok(y.lines.find(l => l.kind === 'insurance').claim > 0, 'car costs count by the business-use %');
  assert.deepStrictEqual(D.readingsIn(2026, all).map(r => r.why), ['fill-up', 'fill-up']);
  assert.strictEqual(D.readingsIn(2026, { ...all, costs: all.costs.map(c => ({ ...c, deletedAt: 1 })) }).length, 0, 'a deleted fill-up isn’t a reading');
});

// ---------- drives logged during a shift ----------
test('a drive the phone logged during a shift counts once, with the shift', () => {
  const s = D.settingsOf({});
  const sh = { id: 's1', start: T('2026-11-03T17:00:00'), end: T('2026-11-03T21:00:00'), odoStart: 20000, odoEnd: 20040 };
  const drives = [{ id: 'd1', start: T('2026-11-03T17:05:00'), end: T('2026-11-03T17:30:00'), odoStart: 20000, odoEnd: 20020, km: 20, shiftId: 's1', kind: 'business' },
    { id: 'd2', start: T('2026-11-03T20:00:00'), end: T('2026-11-03T20:30:00'), odoStart: 20020, odoEnd: 20040, km: 20, shiftId: 's1', kind: 'business' }];
  const all = { ...none, shifts: [sh], drives, batches: [{ id: 'b1', shiftId: 's1', at: T('2026-11-03T18:00:00'), pay: 1500, tip: 800, km: 8, minutes: 50 }] };
  const y = D.yearSummary(2026, all, s, T('2026-12-01T12:00:00'));
  assert.strictEqual(y.km.business, 40, 'not 80 (the shift’s 40 and the same drives’ 40 again)'); assert.strictEqual(y.km.drives, 0);
  const w = D.weekSummary(all, s, '2026-11-03');
  assert.strictEqual(w.businessKm, 40); assert.strictEqual(w.hours, 4, 'the drives’ time is the shift’s time');
  assert.deepStrictEqual(D.logRows(2026, all, s).map(r => [r.kind, r.km]), [['shift', 40]], 'one logbook row');
  // a shift with no odometer readings of its own takes its km from those drives
  const bare = { ...all, shifts: [{ ...sh, odoStart: null, odoEnd: null }] };
  assert.strictEqual(D.yearSummary(2026, bare, s, T('2026-12-01T12:00:00')).km.business, 40);
  // a drive marked personal during the shift stays personal
  const errand = { ...all, drives: [drives[0], { ...drives[1], kind: 'personal' }] };
  assert.strictEqual(D.workPeriods(errand, s).kinds.d2, 'personal');
});

// ---------- an assistant logging a batch by its day ----------
const SERVER = path.join(__dirname, '..', 'server.js');
const DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'drive-it-v131-'));
let PORT, proc, env, key;
const freePort = () => new Promise(res => { const s = net.createServer().listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => res(p)); }); });
const cli = (args, input = '') => { const r = spawnSync(process.execPath, [SERVER, ...args], { env, input, encoding: 'utf8' }); return (r.stdout || '') + (r.stderr || ''); };
const tool = async (name, args = {}) => {
  const r = await fetch(`http://127.0.0.1:${PORT}/mcp`, { method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', Authorization: 'Bearer ' + key },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }) });
  const res = (await r.json()).result; return { text: res.content[0].text, data: res.structuredContent, isError: !!res.isError };
};
before(async () => {
  PORT = await freePort();
  env = { ...process.env, DATA_DIR: path.join(DIR, 'data'), PORT: String(PORT), HOST: '127.0.0.1', TZ: 'America/Toronto', UPDATE_CHECK: '', RESEND_API_KEY: '', GOOGLE_CLIENT_ID: '', GOOGLE_CLIENT_SECRET: '', PUBLIC_URL: '', HOME_IT_URL: '', BUDGET_IT_URL: '' };
  assert.match(cli(['add-user', 'Sherry'], 'sherry-password\n'), /Added/);
  key = /(dik_\S+)/.exec(cli(['mcp-key', 'Sherry']))[1];
  proc = spawn(process.execPath, [SERVER], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  await new Promise((res, rej) => { let out = ''; const t = setTimeout(() => rej(new Error('server did not start: ' + out)), 15000);
    const on = d => { out += d; if (/running at/.test(out)) { clearTimeout(t); res(); } }; proc.stdout.on('data', on); proc.stderr.on('data', on); proc.on('exit', c => rej(new Error('server stopped early (' + c + '): ' + out))); });
});
after(async () => {
  if (proc) { const gone = new Promise(r => proc.on('exit', r)); proc.kill(); await gone; }
  fs.rmSync(DIR, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});
test('log_batch with only a day puts the batch on that day in Toronto, not the evening before', async () => {
  const r = await tool('log_batch', { store: 'Costco', pay: 14.5, tip: 6, km: 9, minutes: 50, time: '2026-11-02' });
  assert.ok(!r.isError, r.text);
  const w = await tool('week_summary', { week_of: '2026-11-02' });
  assert.strictEqual(w.data.start, '2026-11-02');
  assert.strictEqual(w.data.batches, 1, 'Monday November 2 is in its own week: ' + w.text);
  const before = await tool('week_summary', { week_of: '2026-11-01' });
  assert.strictEqual(before.data.batches, 0, 'and not on the Sunday evening of the week before');
  const future = await tool('log_batch', { pay: 10, time: D.addDays(D.dayOf(), 3) });
  assert.ok(future.isError && /future/.test(future.text), 'a day ahead is still refused');
});

// ---------- a week adds up the way its days do ----------
test('a week’s pay per hour matches its work periods: hours are rounded once, not per period', () => {
  const batches = [0, 1, 2].map(i => ({ id: 'b' + i, at: T(`2026-12-0${7 + i}T18:00:00`), pay: 2000, tip: 500, km: 9, minutes: 50 }));
  const all = { ...none, batches }, s = D.settingsOf({});
  const periods = D.workPeriods(all, s).periods.map(p => D.shiftSummary(p, p.batches, s));
  assert.deepStrictEqual(periods.map(x => x.perHour), [2771, 2771, 2771]);
  const w = D.weekSummary(all, s, '2026-12-08');
  assert.strictEqual(w.hours, 2.5, 'three 50-minute periods are 2.5 h, not 2.49');
  assert.strictEqual(w.perHour, 2771, 'the week reads $27.71 an hour, as each of its periods does (it said $27.82)');
});
test('a drive sorted business with where and why still counts in its week, like one tapped plain Business', () => {
  const d = { id: 'd', start: T('2026-12-08T14:00:00'), end: T('2026-12-08T14:30:00'), km: 12, kind: 'business' }, s = D.settingsOf({});
  const plain = D.weekSummary({ ...none, drives: [d] }, s, '2026-12-08');
  const trip = { ...none, drives: [{ ...d, tripId: 't' }], trips: [{ id: 't', date: '2026-12-08', to: 'Staples', reason: 'Bags', km: 12 }] };
  const w = D.weekSummary(trip, s, '2026-12-08');
  assert.deepStrictEqual([w.km, w.businessKm, w.gas, w.wear, w.hours], [plain.km, plain.businessKm, plain.gas, plain.wear, plain.hours]);
  assert.strictEqual(w.businessKm, 12, 'it went to 0 km and $0 of gas');
  assert.strictEqual(D.yearSummary(2026, trip, s).km.business, 12, 'the year counted it all along');
  // a trip typed in with no drive behind it counts its km in its week, and not in the week after
  const typed = { ...none, trips: [{ id: 't2', date: '2026-12-13', to: 'Depot', reason: 'Bags', km: 5 }] };
  assert.strictEqual(D.weekSummary(typed, s, '2026-12-08').businessKm, 5);
  assert.strictEqual(D.weekSummary(typed, s, '2026-12-14').businessKm, 0);
});

// ---------- tax time in January ----------
test('asked in January with no year, the year and the logbook say where last year is, even once a January deposit is in', async () => {
  const dir = path.join(DIR, 'jan'), port = await freePort();
  fs.mkdirSync(dir, { recursive: true });
  // the server's clock set to January 5, 2027 (still ticking)
  const clockFile = path.join(dir, 'clock.js');
  fs.writeFileSync(clockFile, "const R = Date, off = new R('2027-01-05T15:00:00-05:00').getTime() - R.now();\n" +
    'global.Date = class extends R { constructor(...a) { if (a.length) super(...a); else super(R.now() + off); } static now() { return R.now() + off; } };\n');
  const e2 = { ...env, DATA_DIR: path.join(dir, 'data'), PORT: String(port), NODE_OPTIONS: '--require ' + clockFile };
  const run = args => spawnSync(process.execPath, [SERVER, ...args], { env: e2, input: 'sherry-password\n', encoding: 'utf8' }).stdout;
  assert.match(run(['add-user', 'Sherry']), /Added/);
  const k2 = /(dik_\S+)/.exec(run(['mcp-key', 'Sherry']))[1];
  const p2 = spawn(process.execPath, [SERVER], { env: e2, stdio: ['ignore', 'pipe', 'pipe'] });
  try {
    await new Promise((res, rej) => { let out = ''; const t = setTimeout(() => rej(new Error('server did not start: ' + out)), 15000);
      const on = d => { out += d; if (/running at/.test(out)) { clearTimeout(t); res(); } }; p2.stdout.on('data', on); p2.stderr.on('data', on); });
    const t2 = async (name, args = {}) => { const r = await fetch(`http://127.0.0.1:${port}/mcp`, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + k2 },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }) }); const res = (await r.json()).result; return { text: res.content[0].text, isError: !!res.isError }; };
    for (const [name, args] of [['log_batch', { store: 'Costco', pay: 14.5, tip: 6, km: 9, minutes: 50, time: '2026-12-28T18:30' }], ['add_trip', { to: 'Office', reason: 'Bags', km: 14, date: '2026-12-29' }],
      ['add_pay', { amount: 40, date: '2027-01-02' }]]) assert.ok(!(await t2(name, args)).isError, name);   // the deposit for the last week of December lands in January
    const y = await t2('year_summary');
    // the deposit pays for the last week of December, so it is 2026's income (v1.5.0: pay counts in the year it was earned)
    assert.match(y.text, /^2027: income \$0\.00/);
    assert.match(y.text, /Nothing is logged in 2027 yet\. For last year’s taxes, ask for 2026\.$/, y.text);
    assert.match((await t2('year_summary', { year: 2026 })).text, /^2026: income \$40\.00/);
    const log = await t2('mileage_log');
    assert.match(log.text, /For last year’s logbook, ask for 2026\.$/, 'it said "0 newest" and "No odometer readings this year yet", and no more: ' + log.text);
    assert.doesNotMatch((await t2('mileage_log', { year: 2026 })).text, /For last year/, 'not when the year is given');
    assert.doesNotMatch((await t2('year_summary', { year: 2027 })).text, /For last year/);
  } finally { const gone = new Promise(r => p2.on('exit', r)); p2.kill(); await gone; }
});

// ---------- job pay is one year's ----------
test('job pay typed in 2026 doesn’t count for 2027: January sets aside full CPP, and 2026 keeps its own job pay', () => {
  const batches = [5, 6, 7].map(i => ({ id: 'b' + i, at: T(`2027-01-0${i}T19:00:00`), pay: 20000, tip: 0, minutes: 60 }));
  const all = { ...none, batches }, now = T('2027-01-10T12:00:00'), r27 = D.cppFor(2027);
  const set26 = D.settingsOf({ jobIncome: 8000000, jobIncomeYear: 2026 });   // $80,000, past 2026's and 2027's first CPP ceiling
  assert.strictEqual(D.weekSummary(all, set26, '2027-01-05').setAside, Math.round(60000 * (0.25 + r27.rate)), 'it set aside 25% + 8% (CPP2 only), as if the job had paid $80,000 by January 5');
  assert.strictEqual(D.yearSummary(2027, all, set26, now).cpp, 0, 'it counted $48 of CPP2 on $600, under the $3,500 exemption');
  assert.strictEqual(D.taxSaver(2027, all, set26, now).finds.find(f => f.key === 'job').title, 'Add your job pay for 2027');
  // the same job pay still counts for 2026, the year it was typed for, and typed for 2027 it counts there
  const dec = { ...none, batches: [{ id: 'd', at: T('2026-12-02T19:00:00'), pay: 20000, tip: 0, minutes: 60 }] };
  assert.strictEqual(D.weekSummary(dec, set26, '2026-12-02').setAside, Math.round(20000 * (0.25 + D.cppFor(2026).rate2)));
  const set27 = D.settingsOf({ jobIncome: 8200000, jobIncomeYear: 2027, pastJob: { 2026: 8000000 } });
  assert.strictEqual(D.jobPay(set27, 2027), 8200000); assert.strictEqual(D.jobPay(set27, 2026), 8000000, 'last year’s, for tax time');
  assert.strictEqual(D.taxSaver(2027, all, set27, now).finds.find(f => f.key === 'job'), undefined);
  // job pay saved before it carried a year counts for every year, as before
  assert.strictEqual(D.jobPay(D.settingsOf({ jobIncome: 8000000 }), 2027), 8000000);
  // the laptop notes the year when job pay is typed, and keeps the one it replaces for its own year
  process.env.DATA_DIR = path.join(DIR, 'in-process'); const S = require('../server');
  const a = S.stampJob({ gasPrice: 150 }, { gasPrice: 150, jobIncome: 8000000 }, 2026);
  assert.deepStrictEqual([a.jobIncomeYear, a.pastJob], [2026, undefined]);
  const b = S.stampJob(a, { ...a, gasPrice: 160 }, 2027);
  assert.strictEqual(b.jobIncomeYear, 2026, 'changing something else in January doesn’t make 2026’s job pay 2027’s');
  const c = S.stampJob(b, { ...b, jobIncome: 8200000 }, 2027);
  assert.deepStrictEqual([c.jobIncomeYear, c.pastJob], [2027, { 2026: 8000000 }]);
});

test('with the car’s value set and no km total yet, the year says depreciation waits for the odometer, not that the car has no value', async () => {
  assert.match(cli(['add-user', 'Robin'], 'robin-password\n'), /Added/);
  const k = /(dik_\S+)/.exec(cli(['mcp-key', 'Robin']))[1];
  const login = await fetch(`http://127.0.0.1:${PORT}/api/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: 'Robin', password: 'robin-password' }) });
  const cookie = (login.headers.get('set-cookie') || '').split(';')[0], { uid } = await (await fetch(`http://127.0.0.1:${PORT}/api/me`, { headers: { Cookie: cookie } })).json();
  const w = await fetch(`http://127.0.0.1:${PORT}/api/write`, { method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: cookie },
    body: JSON.stringify({ ops: [{ op: 'set', path: 'settings/' + uid, data: { car: { name: 'Car', paid: 'owned', value: 2500000, businessStart: '2026-01-01' } } }] }) });
  assert.strictEqual(w.status, 200);
  const r = await fetch(`http://127.0.0.1:${PORT}/mcp`, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + k },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'year_summary', arguments: { year: 2026 } } }) });
  const text = (await r.json()).result.content[0].text;
  assert.doesNotMatch(text, /no car value/, text);
  assert.match(text, /- CCA \(Class 10\): counts \$0\.00 until the business use is known/);
});

test('the odometer reminder for the new year still comes when the laptop was off on Jan 1, once', async () => {
  const dir = path.join(DIR, 'jan2'), port = await freePort(), sent = path.join(dir, 'sent.log');
  fs.mkdirSync(path.join(dir, 'data'), { recursive: true });
  // the clock set to January 2, 2027 at 10:00, and what would go to the phone written to a file instead
  const clockFile = path.join(dir, 'clock.js');
  fs.writeFileSync(clockFile, "const R = Date, off = new R('2027-01-02T10:00:00-05:00').getTime() - R.now();\n" +
    'global.Date = class extends R { constructor(...a) { if (a.length) super(...a); else super(R.now() + off); } static now() { return R.now() + off; } };\n' +
    "const M = require('module'), load = M._load; M._load = function (req) { const m = load.apply(this, arguments); if (/(^|\\/)push(\\.js)?$/.test(req) && m.sendOne) m.sendOne = async (k, s, msg) => { require('fs').appendFileSync(" + JSON.stringify(sent) + ", msg.title + '\\n'); return 'ok'; }; return m; };\n");
  const e2 = { ...env, DATA_DIR: path.join(dir, 'data'), PORT: String(port), NODE_OPTIONS: '--require ' + clockFile };
  assert.match(spawnSync(process.execPath, [SERVER, 'add-user', 'Robin'], { env: e2, input: 'robin-password\n', encoding: 'utf8' }).stdout, /Added/);
  const uid = Object.keys(JSON.parse(fs.readFileSync(path.join(dir, 'data', 'users.json'), 'utf8')).users)[0];
  fs.writeFileSync(path.join(dir, 'data', 'push.json'), JSON.stringify({ subs: { [uid]: [{ endpoint: 'https://fcm.googleapis.com/fcm/send/x', keys: { p256dh: 'a', auth: 'b' } }] } }));
  const p2 = spawn(process.execPath, [SERVER], { env: e2, stdio: ['ignore', 'pipe', 'pipe'] });
  try {
    await new Promise((res, rej) => { let out = ''; const t = setTimeout(() => rej(new Error('server did not start: ' + out)), 15000);
      const on = d => { out += d; if (/running at/.test(out)) { clearTimeout(t); res(); } }; p2.stdout.on('data', on); p2.stderr.on('data', on); });
    for (let i = 0; i < 40 && !fs.existsSync(sent); i++) await new Promise(r => setTimeout(r, 250));   // the first look is 5 seconds after the start
    assert.deepStrictEqual(fs.existsSync(sent) ? fs.readFileSync(sent, 'utf8').trim().split('\n') : [], ['Odometer for 2027'], 'it was asked on Jan 1 only');
  } finally { const gone = new Promise(r => p2.on('exit', r)); p2.kill(); await gone; }
});

test('"Close to $30,000" doesn’t come back at midnight on New Year’s Day with nothing changed, and waits for 9 AM', async () => {
  const dir = path.join(DIR, 'gst'), port = await freePort(), sent = path.join(dir, 'sent.log');
  fs.mkdirSync(path.join(dir, 'data'), { recursive: true });
  // the clock set by CLOCK_AT, and what would go to the phone written to a file instead
  const clockFile = path.join(dir, 'clock.js');
  fs.writeFileSync(clockFile, "const R = Date, off = new R(process.env.CLOCK_AT).getTime() - R.now();\n" +
    'global.Date = class extends R { constructor(...a) { if (a.length) super(...a); else super(R.now() + off); } static now() { return R.now() + off; } };\n' +
    "const M = require('module'), load = M._load; M._load = function (req) { const m = load.apply(this, arguments); if (/(^|\\/)push(\\.js)?$/.test(req) && m.sendOne) m.sendOne = async (k, s, msg) => { require('fs').appendFileSync(" + JSON.stringify(sent) + ", msg.title + '\\n'); return 'ok'; }; return m; };\n");
  const e2 = at => ({ ...env, DATA_DIR: path.join(dir, 'data'), PORT: String(port), CLOCK_AT: at, NODE_OPTIONS: '--require ' + clockFile });
  assert.match(spawnSync(process.execPath, [SERVER, 'add-user', 'Robin'], { env: e2('2026-12-30T10:00:00-05:00'), input: 'robin-password\n', encoding: 'utf8' }).stdout, /Added/);
  const uid = Object.keys(JSON.parse(fs.readFileSync(path.join(dir, 'data', 'users.json'), 'utf8')).users)[0];
  // $28,600 of pay this fall, and the odometer read Dec 31; told "Close to $30,000" on Dec 30 (the old once-a-year key)
  const docs = { 'odo/a': { at: T('2026-12-31T19:00:00-05:00'), km: 41000, by: uid } };
  for (let i = 0; i < 40; i++) docs['batches/b' + i] = { at: T('2026-11-20T12:00:00-05:00') - i * 864e5, pay: 71500, store: 'X', by: uid };
  fs.writeFileSync(path.join(dir, 'data', 'db.json'), JSON.stringify({ docs }));
  fs.writeFileSync(path.join(dir, 'data', 'push.json'), JSON.stringify({ subs: { [uid]: [{ endpoint: 'https://fcm.googleapis.com/fcm/send/x', keys: { p256dh: 'a', auth: 'b' } }] },
    reminded: { [uid]: { 'gst-near-2026': T('2026-12-30T10:00:05-05:00'), 'odo-end-2026': T('2026-12-31T18:30:00-05:00') } } }));
  const run = async at => {
    const p2 = spawn(process.execPath, [SERVER], { env: e2(at), stdio: ['ignore', 'pipe', 'pipe'] });
    try {
      await new Promise((res, rej) => { let out = ''; const t = setTimeout(() => rej(new Error('server did not start: ' + out)), 15000);
        const on = d => { out += d; if (/running at/.test(out)) { clearTimeout(t); res(); } }; p2.stdout.on('data', on); p2.stderr.on('data', on); });
      await new Promise(r => setTimeout(r, 6500));   // the first look is 5 seconds after the start
    } finally { const gone = new Promise(r => p2.on('exit', r)); p2.kill(); await gone; }
    const s = fs.existsSync(sent) ? fs.readFileSync(sent, 'utf8').trim().split('\n') : []; fs.rmSync(sent, { force: true }); return s;
  };
  assert.deepStrictEqual(await run('2027-01-01T00:02:00-05:00'), [], 'it came again at 12:02 AM on Jan 1');
  assert.deepStrictEqual(await run('2027-01-01T10:00:00-05:00'), ['Odometer for 2027']);
  // pay over the line later is news: told then, in the morning
  const db = JSON.parse(fs.readFileSync(path.join(dir, 'data', 'db.json'), 'utf8'));
  for (let i = 40; i < 50; i++) db.docs['batches/b' + i] = { at: T('2026-12-20T12:00:00-05:00') - (i - 40) * 864e5, pay: 71500, store: 'X', by: uid };
  fs.writeFileSync(path.join(dir, 'data', 'db.json'), JSON.stringify(db));
  assert.deepStrictEqual(await run('2027-01-02T03:00:00-05:00'), [], 'not at 3 AM');
  assert.deepStrictEqual(await run('2027-01-02T09:05:00-05:00'), ['Over $30,000: register for GST/HST']);
});

// ---------- review ----------
test('a week sorts the drives and shifts once: the log asks for every week it shows', () => {
  // A year of shifts with drives. Counting logbook trips in the week sorted every drive a second time, so each week took
  // about twice as long (the page's log works out every week it lists, so a year of weeks took over a second more).
  const all = { ...none, shifts: [], drives: [], batches: [] }, t0 = T('2026-01-01T09:00:00');
  for (let i = 0; i < 340; i++) { const st = t0 + i * 864e5; all.shifts.push({ id: 's' + i, start: st, end: st + 5 * 3600e3 });
    for (let j = 0; j < 6; j++) all.drives.push({ id: `d${i}_${j}`, start: st + j * 3000e3, end: st + j * 3000e3 + 1800e3, km: 7 });
    for (let j = 0; j < 4; j++) all.batches.push({ id: `b${i}_${j}`, shiftId: 's' + i, at: st + (j + 1) * 3600e3, pay: 1500, tip: 500, km: 8, minutes: 40 }); }
  const s = D.settingsOf({}), cpk = D.costPerKm(all.costs, s);
  // (timing is left to a probe: a timed check here would fail now and then on a busy CI machine)
  // and it still counts the same
  const w = D.weekSummary(all, s, '2026-06-01', cpk);
  assert.strictEqual(w.shifts, 7); assert.strictEqual(w.batches, 28);
});
