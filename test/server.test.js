// The whole server, started for real on a spare port with an empty data folder:
// sign-in, each person seeing only their own driving, the record rules, the tax numbers, spreadsheet files, backups and the assistant connector.
// Run with: node --test test/*.test.js
const { test, before, after } = require('node:test');
const assert = require('node:assert');
const { spawn, spawnSync } = require('child_process');
const fs = require('fs');
const net = require('net');
const os = require('os');
const path = require('path');

const SERVER = path.join(__dirname, '..', 'server.js');
const DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'drive-it-test-'));
const DATA = path.join(DIR, 'data');
let PORT, proc, env, addr = 0;

const freePort = () => new Promise(res => { const s = net.createServer().listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => res(p)); }); });
const cli = (args, input = '') => { const r = spawnSync(process.execPath, [SERVER, ...args], { env, input, encoding: 'utf8' }); return (r.stdout || '') + (r.stderr || ''); };
function browser() {
  const from = `10.9.${++addr >> 8}.${addr & 255}`; let cookie = '';
  const call = async (method, url, body, raw) => {
    const r = await fetch(`http://127.0.0.1:${PORT}${url}`, { method, redirect: 'manual',
      headers: { 'X-Forwarded-For': from, ...(cookie ? { Cookie: cookie } : {}), ...(body !== undefined ? { 'Content-Type': raw || 'application/json' } : {}) },
      body: body === undefined ? undefined : raw ? body : JSON.stringify(body) });
    const set = r.headers.get('set-cookie'); if (set) cookie = set.split(';')[0];
    const buf = Buffer.from(await r.arrayBuffer()); let data = null; try { data = JSON.parse(buf.toString('utf8')); } catch {}
    return { status: r.status, data, buf, text: buf.toString('utf8'), type: r.headers.get('content-type') || '' };
  };
  const me = {
    get: url => call('GET', url), post: (url, body) => call('POST', url, body === undefined ? {} : body), upload: (url, buf, type) => call('POST', url, buf, type),
    signIn: (name, password) => me.post('/api/login', { name, password }),
    write: (...ops) => me.post('/api/write', { ops }), set: (p, data) => me.write({ op: 'set', path: p, data }), update: (p, data) => me.write({ op: 'update', path: p, data }), del: p => me.write({ op: 'delete', path: p }),
    doc: p => me.get('/api/doc?path=' + encodeURIComponent(p)), col: p => me.get('/api/col?path=' + encodeURIComponent(p)),
  };
  return me;
}
async function as(name) { const b = browser(); const r = await b.signIn(name, name.toLowerCase() + '-password'); assert.strictEqual(r.status, 200, `${name} signs in`); b.uid = (await b.get('/api/me')).data.uid; return b; }
const mcpCall = async (key, method, params) => {
  const r = await fetch(`http://127.0.0.1:${PORT}/mcp`, { method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', Authorization: 'Bearer ' + key }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) });
  return { status: r.status, data: await r.json().catch(() => null) };
};
const tool = async (key, name, args = {}) => { const r = await mcpCall(key, 'tools/call', { name, arguments: args }); const res = r.data.result, sc = res.structuredContent;
  // since v1.3.2 the sentence comes first in the numbers too (summary), word for word; the checks look at the rest
  if (sc) { assert.equal(Object.keys(sc)[0], 'summary', name); assert.equal(sc.summary, res.content[0].text, name); }
  const { summary, ...data } = sc || {};
  return { text: res.content[0].text, data: sc ? data : undefined, isError: !!res.isError }; };

let ana, ben;
const T = iso => Date.parse(iso);
const S1 = { start: T('2027-03-01T15:00:00Z'), end: T('2027-03-01T19:00:00Z'), odoStart: 1000, odoEnd: 1080, commuteKm: 10, platform: 'Instacart' };

before(async () => {
  PORT = await freePort();
  env = { ...process.env, DATA_DIR: DATA, PORT: String(PORT), HOST: '127.0.0.1', TZ: 'America/Toronto', UPDATE_CHECK: '', RESEND_API_KEY: '', GOOGLE_CLIENT_ID: '', GOOGLE_CLIENT_SECRET: '', PUBLIC_URL: '', HOME_IT_URL: '', ODO_AGAIN_MINUTES: '0.01,0.03' };
  for (const name of ['Ana', 'Ben']) assert.match(cli(['add-user', name], name.toLowerCase() + '-password\n'), /Added/);
  proc = spawn(process.execPath, [SERVER], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  await new Promise((res, rej) => { let out = ''; const t = setTimeout(() => rej(new Error('server did not start: ' + out)), 15000);
    const on = d => { out += d; if (/running at/.test(out)) { clearTimeout(t); res(); } }; proc.stdout.on('data', on); proc.stderr.on('data', on); proc.on('exit', c => rej(new Error('server stopped early (' + c + '): ' + out))); });
  ana = await as('Ana'); ben = await as('Ben');
});
after(async () => {
  if (proc) { const gone = new Promise(r => proc.on('exit', r)); proc.kill(); await gone; }
  fs.rmSync(DIR, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

// ---------- signing in ----------
test('a wrong password is refused, and nothing answers without a sign-in', async () => {
  const b = browser();
  assert.strictEqual((await b.signIn('Ana', 'not-her-password')).status, 401);
  for (const url of ['/api/me', '/api/col?path=shifts', '/api/summary?year=2027', '/api/export/log-2027.csv', '/api/car', '/api/me/export']) assert.strictEqual((await b.get(url)).status, 401, url);
  assert.strictEqual((await b.write({ op: 'set', path: 'shifts/x', data: S1 })).status, 401);
});
test('the page, the maths file and the app icon are served; data files are not', async () => {
  const b = browser();
  const page = await ana.get('/'); assert.strictEqual(page.status, 200); assert.match(page.text, /Drive it/);
  for (const url of ['/manifest.webmanifest', '/icon.svg', '/sw.js', '/login']) assert.strictEqual((await b.get(url)).status, 200, url);
  for (const url of ['/drive.js', '/shim.js']) assert.strictEqual((await ana.get(url)).status, 200, url);
  for (const url of ['/data/db.json', '/server.js', '/../server.js', '/users.json']) assert.notStrictEqual((await ana.get(url)).status, 200, url);
});
test('/api/me says who you are and that Home it is not linked yet', async () => {
  const me = (await ana.get('/api/me')).data;
  assert.strictEqual(me.name, 'Ana'); assert.strictEqual(me.homeLinked, false); assert.match(me.version, /^\d+\.\d+\.\d+$/);
});

// ---------- your driving is yours ----------
test('a shift and its batches are saved, stamped with their owner', async () => {
  assert.strictEqual((await ana.set('shifts/s1', S1)).status, 200);
  assert.strictEqual((await ana.write(
    { op: 'set', path: 'batches/b1', data: { shiftId: 's1', at: S1.start + 3600e3, store: 'Costco', pay: 1000, tip: 500, km: 20, minutes: 60 } },
    { op: 'set', path: 'batches/b2', data: { shiftId: 's1', at: S1.start + 7200e3, store: 'Loblaws', pay: 800, tip: 0, km: 15, minutes: 50 } })).status, 200);
  const d = (await ana.doc('shifts/s1')).data;
  assert.strictEqual(d.data.by, ana.uid); assert.strictEqual(d.data.odoStart, 1000);
  assert.strictEqual((await ana.col('batches')).data.docs.length, 2);
});
test('someone else sees none of it, and can’t read, change or delete it', async () => {
  assert.strictEqual((await ben.col('shifts')).data.docs.length, 0);
  assert.strictEqual((await ben.col('batches')).data.docs.length, 0);
  const d = await ben.doc('shifts/s1'); assert.ok(d.status === 404 || d.status === 403 || (d.data && !d.data.exists), 'not readable: ' + d.status);
  assert.notStrictEqual((await ben.update('shifts/s1', { odoEnd: 5000 })).status, 200);
  assert.notStrictEqual((await ben.del('shifts/s1')).status, 200);
  assert.notStrictEqual((await ben.set('shifts/s1', S1)).status, 200, 'nor take the id over');
  assert.strictEqual((await ana.doc('shifts/s1')).data.data.odoEnd, 1080);
});
test('nobody can save a record in another person’s name', async () => {
  await ben.set('trips/tb', { date: '2027-03-02', to: 'Depot', reason: 'Bags', km: 4, by: ana.uid });
  const mine = (await ben.col('trips')).data.docs, hers = (await ana.col('trips')).data.docs;
  assert.ok(hers.every(d => d.id !== 'tb'), 'it never lands with Ana');
  if (mine.length) assert.strictEqual(mine[0].data.by, ben.uid);
});
test('settings are one page per person', async () => {
  assert.strictEqual((await ana.set('settings/' + ana.uid, { setAsidePct: 30, claimCommute: false, car: { name: 'Elantra', paid: 'owned', value: 2000000, businessStart: '2027-01-01' } })).status, 200);
  assert.notStrictEqual((await ben.set('settings/' + ana.uid, { setAsidePct: 1 })).status, 200);
  const d = await ben.doc('settings/' + ana.uid); assert.ok(d.status !== 200 || !d.data.exists);
});

// ---------- the record rules ----------
test('records that make no sense are refused with a plain reason', async () => {
  const bad = [
    ['shifts/x1', { start: 'yesterday' }], ['shifts/x2', { ...S1, end: S1.start - 1 }], ['shifts/x3', { ...S1, odoEnd: 900 }], ['shifts/x4', { ...S1, odoStart: -5 }],
    ['batches/x1', { shiftId: 's1', at: S1.start, pay: -100 }], ['batches/x2', { shiftId: 's1', at: S1.start, pay: 12.5 }], ['batches/x3', { shiftId: 'nope', at: S1.start, pay: 100 }], ['batches/x4', { shiftId: 's1', at: S1.start, pay: 100, km: 99999 }],
    ['costs/x1', { kind: 'bribes', amount: 100, date: '2027-03-01' }], ['costs/x2', { kind: 'gas', amount: 100, date: 'March 1' }], ['costs/x3', { kind: 'gas', amount: 0, date: '2027-03-01' }],
    ['trips/x1', { date: '2027-03-01', to: '', reason: 'Bags', km: 4 }], ['trips/x2', { date: '2027-03-01', to: 'Depot', reason: '', km: 4 }], ['trips/x3', { date: '2027-03-01', to: 'Depot', reason: 'Bags', km: 0 }],
    ['odo/x1', { at: S1.start, km: -1 }], ['secrets/x1', { a: 1 }],
  ];
  for (const [p, data] of bad) { const r = await ana.set(p, data); assert.ok(r.status >= 400 && r.status < 500, `${p} ${JSON.stringify(data)} -> ${r.status}`); assert.ok(r.data && r.data.error, p + ' says why'); }
  assert.strictEqual((await ana.col('shifts')).data.docs.length, 1);
});
test('a batch of writes is all or nothing', async () => {
  const r = await ana.write({ op: 'set', path: 'trips/ok1', data: { date: '2027-03-03', to: 'Canadian Tire', reason: 'Insulated bags', km: 5 } }, { op: 'set', path: 'trips/bad1', data: { date: 'nope', to: 'x', reason: 'y', km: 1 } });
  assert.notStrictEqual(r.status, 200);
  assert.strictEqual((await ana.col('trips')).data.docs.length, 0);
  assert.strictEqual((await ana.set('trips/t1', { date: '2027-03-03', to: 'Canadian Tire', reason: 'Insulated bags', km: 5 })).status, 200);
});
test('only one shift runs at a time', async () => {
  assert.strictEqual((await ana.set('shifts/run1', { start: Date.now() - 3600e3, end: null, platform: 'Instacart' })).status, 200);
  assert.notStrictEqual((await ana.set('shifts/run2', { start: Date.now(), end: null, platform: 'Instacart' })).status, 200);
  assert.strictEqual((await ana.del('shifts/run1')).status, 200);
});

// ---------- the numbers ----------
test('costs, odometer readings and the year summary for taxes', async () => {
  assert.strictEqual((await ana.write(
    { op: 'set', path: 'costs/c1', data: { kind: 'gas', amount: 5000, date: '2027-03-01', litres: 32.5, odo: 1040, place: 'Esso' } },
    { op: 'set', path: 'costs/c2', data: { kind: 'phone', amount: 6000, date: '2027-03-02' } },
    { op: 'set', path: 'costs/c3', data: { kind: 'parking', amount: 500, date: '2027-03-02' } },
    { op: 'set', path: 'odo/o1', data: { at: T('2027-01-01T17:00:00Z'), km: 900, why: 'year start' } },
    { op: 'set', path: 'odo/o2', data: { at: T('2027-12-31T17:00:00Z'), km: 1300, why: 'year end' } })).status, 200);
  const y = (await ana.get('/api/summary?year=2027')).data.summary;
  assert.strictEqual(y.income, 2300); assert.strictEqual(y.km.business, 75); assert.strictEqual(y.km.total, 400); assert.strictEqual(y.usePctText, '18.8%');
  assert.strictEqual(y.lines.find(l => l.kind === 'gas').claim, 938); assert.strictEqual(y.lines.find(l => l.kind === 'phone').claim, 3000);
  assert.strictEqual(y.cca.cls, '10'); assert.strictEqual(y.cca.claim, 56250);
  const his = (await ben.get('/api/summary?year=2027')).data.summary; assert.strictEqual(his.income, 0); assert.ok(his.km.business < 10, 'none of Ana’s km');
  assert.ok((await ana.get('/api/summary?year=banana')).data.year > 2000, 'a silly year falls back to this one');
});
test('the logbook, costs and batches come out as spreadsheet files, yours only', async () => {
  const log = await ana.get('/api/export/log-2027.csv');
  assert.strictEqual(log.status, 200); assert.match(log.type, /text\/csv/);
  assert.match(log.text, /2027-03-01/); assert.match(log.text, /Costco/); assert.match(log.text, /Canadian Tire/); assert.match(log.text, /Insulated bags/); assert.match(log.text, /1000/); assert.match(log.text, /1080/);
  const costs = await ana.get('/api/export/costs-2027.csv'); assert.match(costs.text, /Esso/); assert.match(costs.text, /50\.00/);
  const bat = await ana.get('/api/export/batches-2027.csv'); assert.match(bat.text, /Loblaws/);
  const his = await ben.get('/api/export/log-2027.csv'); assert.doesNotMatch(his.text, /Costco|Canadian Tire/);
  assert.notStrictEqual((await ana.get('/api/export/secrets-2027.csv')).status, 200);
});
test('a deleted batch leaves the numbers', async () => {
  assert.strictEqual((await ana.set('batches/b3', { shiftId: 's1', at: S1.start + 9000e3, store: 'Extra', pay: 5000, tip: 0, km: 1, minutes: 10 })).status, 200);
  assert.strictEqual((await ana.get('/api/summary?year=2027')).data.summary.income, 7300);
  assert.strictEqual((await ana.del('batches/b3')).status, 200);
  assert.strictEqual((await ana.get('/api/summary?year=2027')).data.summary.income, 2300);
});

// ---------- receipts ----------
test('a receipt photo is kept for its owner only, and only JPEGs are taken', async () => {
  const jpg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(200, 1), Buffer.from([0xff, 0xd9])]);
  const up = await ana.upload('/api/photo', jpg, 'image/jpeg');
  assert.strictEqual(up.status, 200); assert.ok(up.data.id);
  const got = await ana.get('/api/photo/' + up.data.id); assert.strictEqual(got.status, 200); assert.match(got.type, /image\/jpeg/); assert.ok(got.buf.equals(jpg));
  assert.notStrictEqual((await ben.get('/api/photo/' + up.data.id)).status, 200);
  assert.notStrictEqual((await ana.upload('/api/photo', Buffer.from('<html><script>alert(1)</script>'), 'image/jpeg')).status, 200);
  assert.notStrictEqual((await ana.get('/api/photo/..%2F..%2Fusers.json')).status, 200);
});

// ---------- the car ----------
test('with Home it not linked, the car answers "not linked" and never errors', async () => {
  const r = await ana.get('/api/car'); assert.strictEqual(r.status, 200); assert.strictEqual(r.data.linked, false);
});

// ---------- drives the phone notices ----------
test('the phone’s drive address logs a drive, for its owner only, and can be turned off', async () => {
  const mk = await ana.post('/api/drive-hook'); assert.strictEqual(mk.status, 200);
  assert.match(mk.data.on, /\/hook\/drive\/[A-Za-z0-9_-]{30,}\?event=on$/);
  const path = u => new URL(u).pathname + new URL(u).search;
  const hook = (u, extra = '') => fetch(`http://127.0.0.1:${PORT}` + path(u) + extra, { method: 'POST' }).then(async r => ({ status: r.status, data: await r.json().catch(() => null) }));
  assert.strictEqual((await ana.get('/api/me')).data.driveHook, true);
  assert.strictEqual((await hook(mk.data.on)).status, 200);
  assert.match((await hook(mk.data.on)).data.said, /Already/);
  const on = (await ana.col('drives')).data.docs; assert.strictEqual(on.length, 1); assert.strictEqual(on[0].data.end, null); assert.strictEqual(on[0].data.by, ana.uid);
  assert.strictEqual((await hook(mk.data.off)).status, 200);
  const off = (await ana.col('drives')).data.docs; assert.ok(off[0].data.end >= off[0].data.start);
  assert.strictEqual((await ben.col('drives')).data.docs.length, 0, 'Ben sees none of it');
  assert.strictEqual((await hook(mk.data.on.replace(/drive\/[^?]+/, 'drive/' + 'x'.repeat(32)))).status, 404, 'a made-up address does nothing');
  assert.strictEqual((await hook(mk.data.on.replace('event=on', 'event=sideways'))).status, 400);
  // marking it business turns it into a trip in the logbook
  const id = off[0].id;
  assert.strictEqual((await ana.write({ op: 'set', path: 'trips/td', data: { date: '2027-03-04', to: 'Bulk Barn', reason: 'Bags', km: 7 } }, { op: 'update', path: 'drives/' + id, data: { kind: 'business', tripId: 'td' } })).status, 200);
  assert.notStrictEqual((await ana.update('drives/' + id, { kind: 'maybe' })).status, 200);
  const again = await ana.post('/api/drive-hook'); assert.notStrictEqual(again.data.on, mk.data.on);
  assert.strictEqual((await hook(mk.data.on)).status, 404, 'a new address stops the old one');
});

test('two calls at once make one drive, and the odometer is read again after a drive because the car reports late', async () => {
  const http = require('http'); let odometer = 5000, asked = 0;
  // a stand-in for Home it's car_report: slow enough that two calls overlap
  const fake = http.createServer((req, res) => { let b = ''; req.on('data', c => b += c); req.on('end', () => setTimeout(() => {
    asked++; res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ jsonrpc: '2.0', id: 1, result: { content: [{ type: 'text', text: 'Odometer' }], structuredContent: { odometer, at: Date.now() } } })); }, 150)); });
  await new Promise(r => fake.listen(0, '127.0.0.1', r));
  const mk = await ben.post('/api/drive-hook'), path = u => new URL(u).pathname + new URL(u).search;
  const hook = u => fetch(`http://127.0.0.1:${PORT}` + path(u), { method: 'POST' }).then(async r => ({ status: r.status, data: await r.json().catch(() => null) }));
  const mine = async () => (await ben.col('drives')).data.docs.filter(d => d.data.odoStart >= 5000);
  try {
    assert.match(spawnSync(process.execPath, [SERVER, 'link-home', 'Ben'], { env: { ...env, APP_URL: `http://127.0.0.1:${fake.address().port}`, APP_KEY: 'hik_test' }, encoding: 'utf8' }).stdout, /Home it is linked/);
    const both = await Promise.all([hook(mk.data.on), hook(mk.data.on)]);
    assert.deepStrictEqual(both.map(r => r.status), [200, 200]);
    assert.strictEqual((await mine()).length, 1, 'one drive, not two');
    assert.ok(both.some(r => /Already/.test(r.data.said)));
    // the phone leaves the car: Hyundai still has the reading from before the drive
    const off = await hook(mk.data.off); assert.match(off.data.said, /0 km/);
    let d = (await mine())[0]; assert.strictEqual(d.data.km, 0); assert.strictEqual(d.data.odoEnd, 5000);
    // a little later the car's report has arrived
    odometer = 5012;
    for (let i = 0; i < 40 && (await mine())[0].data.km === 0; i++) await new Promise(r => setTimeout(r, 100));
    d = (await mine())[0]; assert.strictEqual(d.data.odoEnd, 5012); assert.strictEqual(d.data.km, 12, 'the end reading and the km were corrected');
    assert.ok(asked >= 3);
  } finally { fake.close(); cli(['unlink-home', 'Ben']); }
});

// ---------- the assistant connector ----------
test('an assistant needs a key, and sees the seventeen tools (no shift to start)', async () => {
  assert.strictEqual((await mcpCall('dik_wrong', 'tools/list')).status, 401);
  const key = /(dik_\S+)/.exec(cli(['mcp-key', 'Ana']))[1];
  const list = (await mcpCall(key, 'tools/list')).data.result.tools.map(t => t.name).sort();
  assert.deepStrictEqual(list, ['add_cost', 'add_pay', 'add_trip', 'best_times', 'car_care', 'check_batch', 'drive_status', 'drives_to_sort', 'found_in_bank', 'get_from_budget_it', 'join_drives', 'log_batch', 'mark_found', 'mileage_log', 'my_points', 'ready_check', 'set_week_goal', 'sort_drive', 'tax_dates', 'week_summary', 'what_needs_me', 'year_summary']);
  const init = (await mcpCall(key, 'initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '1' } })).data.result;
  assert.strictEqual(init.serverInfo.name, 'drive-it');
});
test('an assistant logs batches with no shift, and sorts a drive the phone logged', async () => {
  const key = /(dik_\S+)/.exec(cli(['mcp-key', 'Ben']))[1];
  const b = await tool(key, 'log_batch', { store: 'Costco', pay: 14.5, tip: 6, km: 12, minutes: 40 }); assert.strictEqual(b.isError, false, b.text);
  assert.strictEqual((await tool(key, 'log_batch', { store: 'Costco', pay: -3 })).isError, true);
  // text has to be text before a tool runs (a store sent as an object would be saved as "[object Object]")
  const odd = await tool(key, 'log_batch', { store: { a: 1 }, pay: 5 }); assert.strictEqual(odd.isError, true); assert.strictEqual(odd.text, 'store has to be text.');
  assert.strictEqual((await tool(key, 'log_batch', { store: 'Costco', pay: [5] })).text, 'pay has to be a number.');
  const docs = (await ben.col('batches')).data.docs; assert.strictEqual(docs.length, 1); assert.strictEqual(docs[0].data.pay, 1450); assert.strictEqual(docs[0].data.by, ben.uid); assert.strictEqual(docs[0].data.shiftId, undefined);
  assert.strictEqual((await ana.col('batches')).data.docs.filter(d => !d.data.deletedAt).length, 2, 'Ana’s are untouched');
  const st = await tool(key, 'drive_status'); assert.match(st.text, /Today: .*1 batch/);
  // a drive far from any batch waits to be sorted
  const t0 = Date.now() - 20 * 3600e3;
  assert.strictEqual((await ben.set('drives/far', { start: t0, end: t0 + 1800e3, odoStart: 100, odoEnd: 114 })).status, 200);
  const list = await tool(key, 'drives_to_sort'); assert.match(list.text, /far: .*14 km/);
  assert.match((await tool(key, 'what_needs_me')).text, /1 drive to mark/);
  assert.strictEqual((await tool(key, 'sort_drive', { id: 'far', kind: 'business', to: 'Bulk Barn' })).isError, true, 'the logbook needs why');
  const ok = await tool(key, 'sort_drive', { id: 'far', kind: 'business', to: 'Bulk Barn', reason: 'Insulated bags' }); assert.strictEqual(ok.isError, false, ok.text);
  assert.match((await tool(key, 'drives_to_sort')).text, /No drives to sort/);
  assert.ok((await ben.col('trips')).data.docs.some(d => d.data.to === 'Bulk Barn' && d.data.km === 14));
  assert.strictEqual((await tool(key, 'sort_drive', { id: 'nope', kind: 'personal' })).isError, true);
  const y = await tool(key, 'year_summary', { year: new Date().getFullYear() }); assert.match(y.text, /20\.50/);
  // one tap: business with no words is a delivery drive, counted straight into the logbook
  const t1 = Date.now() - 30 * 3600e3;
  assert.strictEqual((await ben.set('drives/tap', { start: t1, end: t1 + 900e3, odoStart: 200, odoEnd: 209.5 })).status, 200);
  assert.match((await tool(key, 'sort_drive', { id: 'tap', kind: 'business' })).text, /business/);
  const log = await tool(key, 'mileage_log', { year: new Date(t1).getFullYear() }); assert.match(log.text, /Stores and customers; Instacart deliveries; 9\.5 business km/);
  // pay in one sum counts as income
  assert.strictEqual((await tool(key, 'add_pay', { amount: 412.5, tips: 96 })).isError, false);
  assert.strictEqual((await tool(key, 'add_pay', { amount: 10, tips: 20 })).isError, true, 'tips can’t be more than the pay');
  // the batch above ($20.50) is from the same days as this deposit, so the deposit counts and the batch doesn't count again
  const yr = await tool(key, 'year_summary', { year: new Date().getFullYear() });
  assert.match(yr.text, /income \$412\.50, of it tips \$96\.00/); assert.match(yr.text, /counted by the deposit, not twice/); assert.doesNotMatch(yr.text, /433\.00/);
  // sorting a logbook trip again as personal takes its trip out of the logbook, so its km stop counting as business
  assert.match((await tool(key, 'sort_drive', { id: 'far', kind: 'personal' })).text, /personal/);
  assert.ok(!(await ben.col('trips')).data.docs.some(d => d.data.to === 'Bulk Barn'), 'the trip went with it');
  assert.strictEqual((await ben.doc('drives/far')).data.data.tripId, null);
  // a year with drives or pay but no batches still hears about the missing odometer reading. The fixtures above put a
  // reading on Jan 1 2027, and in a year's first two weeks the drives just logged count as its start reading, so then
  // the reading is there and nothing is asked (this failed from Jan 1 2027 on, with no change to the app)
  const yNow = new Date().getFullYear(), early = Date.now() < new Date(yNow, 0, 16).getTime() || yNow === 2027;
  assert[early ? 'doesNotMatch' : 'match']((await tool(key, 'what_needs_me')).text, /odometer reading for the start/);
});
test('a trip of several drives goes in the logbook whole when an assistant gives where and why', async () => {
  const key = /(dik_\S+)/.exec(cli(['mcp-key', 'Ben']))[1];
  const t0 = new Date(); t0.setDate(t0.getDate() - 5); t0.setHours(9, 0, 0, 0); const at = m => t0.getTime() + m * 60e3;
  for (const [id, a, z, k] of [['g1', 0, 10, 4], ['g2', 14, 24, 3.5]]) assert.strictEqual((await ben.set('drives/' + id, { start: at(a), end: at(z), km: k })).status, 200);
  const r = await tool(key, 'sort_drive', { id: 'g2', kind: 'business', to: 'Staples', reason: 'Receipt book' }); assert.strictEqual(r.isError, false, r.text);
  assert.match(r.text, /7\.5 km to Staples/);
  const trip = (await ben.col('trips')).data.docs.find(d => d.data.to === 'Staples'); assert.strictEqual(trip.data.km, 7.5);
  for (const id of ['g1', 'g2']) assert.strictEqual((await ben.doc('drives/' + id)).data.data.tripId, trip.id, 'both drives belong to the one logbook row');
});
test('drives with a short stop between them are one trip: one tap sorts them all, and they can be split or joined', async () => {
  const key = /(dik_\S+)/.exec(cli(['mcp-key', 'Ana']))[1];
  const t0 = new Date(); t0.setDate(t0.getDate() - 3); t0.setHours(10, 0, 0, 0); const at = m => t0.getTime() + m * 60e3;
  for (const [id, a, z, k] of [['j1', 0, 10, 4], ['j2', 15, 25, 3], ['j3', 32, 40, 5], ['j4', 120, 130, 6]])
    assert.strictEqual((await ana.set('drives/' + id, { start: at(a), end: at(z), km: k })).status, 200);
  let list = await tool(key, 'drives_to_sort');
  assert.strictEqual(list.data.drives.filter(d => ['j1', 'j4'].includes(d.id)).length, 2, 'two trips: three drives with short stops, and one later');
  assert.strictEqual(list.data.drives.find(d => d.id === 'j1').stops, 2); assert.strictEqual(list.data.drives.find(d => d.id === 'j1').km, 12);
  assert.match((await tool(key, 'sort_drive', { id: 'j2', kind: 'business' })).text, /3 drives/);
  for (const id of ['j1', 'j2', 'j3']) assert.strictEqual((await ana.doc('drives/' + id)).data.data.kind, 'business');
  assert.strictEqual((await ana.doc('drives/j4')).data.data.kind, undefined);
  assert.strictEqual((await tool(key, 'join_drives', { id: 'j4', join: true })).isError, false);
  list = await tool(key, 'drives_to_sort'); assert.ok(!list.data.drives.some(d => d.id === 'j4'), 'joined to a sorted trip, it takes part in that trip');
  assert.strictEqual((await tool(key, 'join_drives', { id: 'j4', join: false })).isError, false);
  assert.ok((await tool(key, 'drives_to_sort')).data.drives.some(d => d.id === 'j4'));
  assert.strictEqual((await ana.update('drives/j4', { joinPrev: 'yes' })).status, 422);
});
test('deposits from the delivery apps come in from Budget it once each', async () => {
  const http = require('http'); let calls = 0;
  // the lines as Budget it really writes them: the name in quotes, and a charge filed in a smaller category (Gas,
  // Parking, Insurance) only comes when that category is asked for, not with Transport or Home & bills
  // (an Instacart refund for groceries you ordered is filed under Groceries: it isn't pay; nor is anything before you
  // started driving for work)
  const lines = { maplebear: 'tx1 | 2027-03-05 | "MAPLEBEAR INC" | $412.50 | Income\ntx2 | 2027-03-12 | "MAPLEBEAR INC" | $380.00 | Income | pending\ntx14 | 2026-11-20 | "MAPLEBEAR INC" | $90.00 | Income', instacart: 'tx3 | 2027-03-06 | "INSTACART GROCERY" | -$54.10 | Groceries\ntx13 | 2027-03-07 | "INSTACART GROCERY" | $12.40 | Groceries',
    doordash: 'tx4 | 2027-03-07 | "DOORDASH CANADA" | $1,120.25 | Income | #work',
    transport: 'tx7 | 2027-03-09 | "UBER TRIP" | -$20.00 | Transport',
    gas: 'tx5 | 2027-03-08 | "PETRO-CANADA 1234" | -$54.10 | Gas\ntx8 | 2027-03-10 | "SHELL C0451" | -$4.50 | Gas\ntx10 | 2027-03-11 | "ESSO" | -$40.00 | Gas | pending',
    parking: 'tx6 | 2027-03-09 | "IMPARK 00412" | -$9.00 | Parking',
    insurance: 'tx9 | 2027-03-02 | "INTACT INSURANCE" | -$189.00 | Insurance',
    home: 'tx11 | 2027-03-03 | "TORONTO HYDRO" | -$80.00 | Home & bills\ntx12 | 2027-03-04 | "ESSO | CIRCLE K" | -$30.00 (US$22.00) | Home & bills | note: "road trip"' };
  const fake = http.createServer((req, res) => { let b = ''; req.on('data', c => b += c); req.on('end', () => {
    calls++; if (req.headers.authorization !== 'Bearer bik_test') { res.writeHead(401); return res.end(); }
    const a = JSON.parse(b).params.arguments; res.writeHead(200, { 'Content-Type': 'application/json' });
    const known = ['transport', 'gas', 'parking', 'home', 'insurance', 'phone', 'shopping', 'income', 'transfer'];   // this Budget it has no "carcare"
    if (a.category && !known.includes(a.category)) return res.end(JSON.stringify({ jsonrpc: '2.0', id: 1, result: { isError: true, content: [{ type: 'text', text: 'Unknown category.' }] } }));
    // a search with a category gives only the lines in that category (Income, Transfer), as Budget it does
    const pick = a.search ? (lines[a.search] || '').split('\n').filter(l => !a.category || new RegExp('\\| ' + a.category + '\\b', 'i').test(l)).join('\n') : lines[a.category];
    res.end(JSON.stringify({ jsonrpc: '2.0', id: 1, result: { content: [{ type: 'text', text: pick || 'No transactions match.' }] } })); }); });
  await new Promise(r => fake.listen(0, '127.0.0.1', r));
  try {
    assert.strictEqual((await ana.post('/api/pay/from-budget')).data.linked, false);
    // the key goes in on standard input, the way ./apps link sends it, so it is never on a command line
    const out = spawnSync(process.execPath, [SERVER, 'link-budget', 'Ana'], { env: { ...env, APP_URL: `http://127.0.0.1:${fake.address().port}`, APP_KEY: '' }, input: 'bik_test\n', encoding: 'utf8' });
    assert.match(out.stdout, /Budget it is linked/);
    assert.match(spawnSync(process.execPath, [SERVER, 'link-budget', 'Ana'], { env: { ...env, APP_URL: `http://127.0.0.1:${fake.address().port}`, APP_KEY: '' }, input: '\n', encoding: 'utf8' }).stdout, /or type the key when asked/);
    assert.strictEqual((await ana.set('settings/' + ana.uid, { apps: ['Instacart', 'DoorDash'], platform: 'Instacart', car: { businessStart: '2027-01-04' } })).status, 200);
    const r = await ana.post('/api/pay/from-budget'); assert.strictEqual(r.data.error, undefined, r.data.error);
    assert.deepStrictEqual(r.data.added.map(x => [x.date, x.amount, x.platform]).sort(), [['2027-03-05', 41250, 'Instacart'], ['2027-03-07', 112025, 'DoorDash']], 'money in only, not pending, not grocery shopping, not a refund, not before driving started');
    const pays = (await ana.col('pay')).data.docs.filter(d => d.data.txn); assert.strictEqual(pays.length, 2);
    assert.strictEqual((await ana.del('pay/' + pays[0].id)).status, 200);
    assert.strictEqual((await ana.post('/api/pay/from-budget')).data.added.length, 0, 'once each, even after a delete');
    // car costs: a fill-up over $15 is added by itself; insurance, parking and a small station charge wait for a tap
    assert.deepStrictEqual(r.data.costs.added.sort((a, b) => a.date.localeCompare(b.date)), [{ date: '2027-03-04', amount: 3000, kind: 'gas' }, { date: '2027-03-08', amount: 5410, kind: 'gas' }], 'a name with a bar in it and an amount from another currency are still read');
    const found = (await ana.get('/api/found')).data.found;
    assert.deepStrictEqual(found.map(f => [f.name, f.kind, f.amount]).sort(), [['IMPARK 00412', 'parking', 900], ['INTACT INSURANCE', 'insurance', 18900], ['SHELL C0451', 'gas', 450]], 'not Uber, hydro, or a pending charge; names without the quotes');
    assert.ok((await ana.col('costs')).data.docs.some(d => d.data.place === 'PETRO-CANADA 1234'), 'the place has no quotes around it');
    assert.ok((await ana.col('pay')).data.docs.some(d => /^From Budget it: (MAPLEBEAR INC|DOORDASH CANADA)$/.test(d.data.note)), 'and so does the note on a deposit');
    const ins = found.find(f => f.kind === 'insurance'), park = found.find(f => f.kind === 'parking');
    assert.strictEqual((await ana.post('/api/found', { h: ins.h, work: true })).status, 200);
    assert.strictEqual((await ana.post('/api/found', { h: park.h, work: false })).status, 200);
    assert.strictEqual((await ana.post('/api/found', { h: park.h, work: true })).status, 404);
    const costs = (await ana.col('costs')).data.docs.filter(d => d.data.txn).map(d => [d.data.kind, d.data.amount]).sort();
    assert.deepStrictEqual(costs, [['gas', 3000], ['gas', 5410], ['insurance', 18900]]);
    const again = await ana.post('/api/pay/from-budget'); assert.strictEqual(again.data.costs.added.length, 0); assert.strictEqual(again.data.costs.waiting, 1, 'each charge is looked at once');
    assert.strictEqual((await ana.get('/api/me')).data.budgetLinked, true);
    assert.ok(calls >= 3);
  } finally { fake.close(); cli(['unlink-budget', 'Ana']); }
});
test('an assistant can check a batch, add a cost and a trip, and read the logbook', async () => {
  const key = /(dik_\S+)/.exec(cli(['mcp-key', 'Ben']))[1];
  const c = await tool(key, 'check_batch', { pay: 25, tip: 15, km: 10, minutes: 45 }); assert.strictEqual(c.isError, false); assert.match(c.text, /worth|good/i);
  assert.strictEqual((await tool(key, 'add_cost', { kind: 'gas', amount: 54.2, litres: 35.1, odometer: 50040 })).isError, false);
  assert.strictEqual((await tool(key, 'add_cost', { kind: 'yacht', amount: 5 })).isError, true);
  assert.strictEqual((await tool(key, 'add_trip', { to: 'Canadian Tire', reason: 'Bags', km: 14 })).isError, false);
  assert.strictEqual((await tool(key, 'add_trip', { to: 'Canadian Tire', km: 14 })).isError, true, 'the logbook needs a reason');
  const log = await tool(key, 'mileage_log', { year: new Date().getFullYear() }); assert.match(log.text, /Canadian Tire/); assert.match(log.text, /Costco/);
  for (const name of ['drive_status', 'week_summary', 'car_care', 'what_needs_me']) assert.strictEqual((await tool(key, name)).isError, false, name);
  assert.strictEqual((await ben.col('costs')).data.docs[0].data.amount, 5420);
});
test('a revoked key stops working', async () => {
  const key = /(dik_\S+)/.exec(cli(['mcp-key', 'Ben']))[1];
  assert.strictEqual((await mcpCall(key, 'tools/list')).status, 200);
  cli(['mcp-revoke', 'Ben']);
  assert.strictEqual((await mcpCall(key, 'tools/list')).status, 401);
});

// ---------- your data ----------
test('"download everything" holds your records and nobody else’s', async () => {
  const r = await ana.get('/api/me/export'); assert.strictEqual(r.status, 200);
  assert.match(r.text, /Loblaws/); assert.match(r.text, /Insulated bags/); assert.doesNotMatch(r.text, new RegExp(ben.uid));
});
test('a day that is not on the calendar is refused, in the app and for an assistant (v1.1.1)', async () => {
  for (const date of ['2027-02-30', '2027-04-31', '2027-02-29', '2027-13-01', '2027-00-10'])
    for (const [p, data] of [['trips/nd1', { date, to: 'Depot', reason: 'Bags', km: 4 }], ['costs/nd1', { date, kind: 'gas', amount: 5000 }], ['pay/nd1', { date, amount: 5000 }]])
      assert.strictEqual((await ana.set(p, data)).status, 422, p + ' on ' + date);
  assert.strictEqual((await ana.set('trips/nd2', { date: '2024-02-29', to: 'Depot', reason: 'Bags', km: 4 })).status, 200, 'a leap day is a day');
  await ana.del('trips/nd2');
  const key = /(dik_\S+)/.exec(cli(['mcp-key', 'Ana']))[1];
  for (const [name, args] of [['add_trip', { date: '2027-02-30', to: 'Depot', reason: 'Bags', km: 4 }], ['add_cost', { kind: 'gas', amount: 50, date: '2027-04-31' }], ['add_pay', { amount: 50, date: '2027-06-31' }], ['week_summary', { week_of: '2027-02-30' }]]) {
    const r = await tool(key, name, args); assert.ok(r.isError, name); assert.match(r.text, /Dates are a real day as YYYY-MM-DD/, name);
  }
  // "today" and "yesterday" are worked out by the app (an assistant doesn't always know the date)
  const tor = new Date().toLocaleDateString('en-CA', { timeZone: 'America/Toronto' }), yd = new Date(Date.parse(tor + 'T12:00:00Z') - 864e5).toISOString().slice(0, 10);   // the server runs on Toronto time
  let w = await tool(key, 'add_trip', { date: 'Yesterday', to: 'Yesterdays depot', reason: 'Bags for the week', km: 3.3 }); assert.strictEqual(w.isError, false, w.text);
  assert.match((await tool(key, 'mileage_log', { year: +yd.slice(0, 4), limit: 200 })).text, new RegExp('- ' + yd + ': Yesterdays depot'), 'saved on yesterday’s date');
  w = await tool(key, 'week_summary', { week_of: 'last week' }); assert.strictEqual(w.isError, false, w.text);
  w = await tool(key, 'add_cost', { kind: 'parking', amount: 3, date: 'the other day' }); assert.ok(w.isError); assert.match(w.text, /or “today” or “yesterday”/);
});
test('the same add sent twice by an assistant is saved once', async () => {
  // an assistant that didn't get its answer sends the call again: the batch, pay, cost or trip used to be saved twice
  const key = /(dik_\S+)/.exec(cli(['mcp-key', 'Ana']))[1];
  const count = async col => (await ana.col(col)).data.docs.length;
  for (const [name, col, args] of [['log_batch', 'batches', { store: 'Retry Mart', pay: 11.11, km: 3, minutes: 20 }], ['add_pay', 'pay', { amount: 222.22, date: '2027-03-02' }],
    ['add_cost', 'costs', { kind: 'parking', amount: 4.44, date: '2027-03-03' }], ['add_trip', 'trips', { date: '2027-03-04', to: 'Depot', reason: 'Bags', km: 6 }]]) {
    const n = await count(col);
    let r = await tool(key, name, args); assert.strictEqual(r.isError, false, name + ': ' + r.text); assert.strictEqual(await count(col), n + 1, name);
    r = await tool(key, name, args); assert.match(r.text, /^Already added a moment ago: .*Nothing new was added/, name); assert.strictEqual(await count(col), n + 1, name + ' again');
    r = await tool(key, name, { ...args, again: true }); assert.doesNotMatch(r.text, /Already added/, name); assert.strictEqual(await count(col), n + 2, name + ' with again: true');
  }
  // something different is not a retry, and a call that failed doesn't count as added
  let r = await tool(key, 'add_pay', { amount: 222.23, date: '2027-03-02' }); assert.doesNotMatch(r.text, /Already added/);
  r = await tool(key, 'add_cost', { kind: 'gas', amount: 50, date: '2027-04-31' }); assert.ok(r.isError);
  r = await tool(key, 'add_cost', { kind: 'gas', amount: 50, date: '2027-04-31' }); assert.ok(r.isError, 'still the date error, not "already added"');
});
test('a cost, trip or pay in a year that can’t be meant is refused', async () => {
  const key = /(dik_\S+)/.exec(cli(['mcp-key', 'Ana']))[1], y = new Date().getFullYear();
  for (const [name, args] of [['add_cost', { kind: 'parking', amount: 4, date: '2062-12-06' }], ['add_pay', { amount: 40, date: '0206-12-06' }], ['add_trip', { date: (y + 2) + '-01-05', to: 'Depot', reason: 'Bags', km: 5 }]]) {
    const r = await tool(key, name, args); assert.ok(r.isError, name + ': ' + r.text); assert.match(r.text, /The year \d{4} doesn’t look right/, name);
  }
  const r = await tool(key, 'add_cost', { kind: 'parking', amount: 4.01, date: (y + 1) + '-01-05' }); assert.strictEqual(r.isError, false, r.text);   // next year is fine
  // yes or no is true or false: the word "false" is read as no, anything else is refused
  const m = await tool(key, 'mark_found', { id: 'nothing', work: 'maybe' }); assert.ok(m.isError); assert.match(m.text, /work has to be true or false/);
  const g = await tool(key, 'add_cost', { kind: 'parking', amount: 4.01, date: (y + 1) + '-01-05', again: 'false' }); assert.match(g.text, /^Already added a moment ago/);
});
test('the year for taxes, asked in a new year with nothing in it yet, points at last year', async () => {
  assert.match(cli(['add-user', 'Yara'], 'yara-password\n'), /Added/);
  const key = /(dik_\S+)/.exec(cli(['mcp-key', 'Yara']))[1], y = new Date().getFullYear();
  let r = await tool(key, 'year_summary'); assert.doesNotMatch(r.text, /For last year/, 'nothing anywhere: no hint');
  r = await tool(key, 'add_pay', { amount: 310.25, date: (y - 1) + '-12-15' }); assert.strictEqual(r.isError, false, r.text);
  r = await tool(key, 'year_summary'); assert.match(r.text, new RegExp('Nothing is logged in ' + y + ' yet\\. For last year’s taxes, ask for ' + (y - 1) + '\\.'));
  r = await tool(key, 'year_summary', { year: y - 1 }); assert.match(r.text, /310\.25/); assert.doesNotMatch(r.text, /For last year/);
  // (mid-January: a deposit on Jan 2 pays the last week of December, which counts for last year since v1.5.0)
  r = await tool(key, 'add_pay', { amount: 50, date: y + '-01-14' }); assert.strictEqual(r.isError, false, r.text);
  r = await tool(key, 'year_summary');
  // this year has something now: up to June 15 (tax time) it still says where last year is, after that it doesn't
  const md = new Date(), taxTime = String(md.getMonth() + 1).padStart(2, '0') + '-' + String(md.getDate()).padStart(2, '0') <= '06-15';
  if (taxTime) assert.match(r.text, new RegExp('This is ' + y + ' so far\\. For last year’s taxes, ask for ' + (y - 1))); else assert.doesNotMatch(r.text, /For last year/, 'this year has something now');
  // with no odometer total yet it doesn't say "0% business use", as if none of the driving was for work
  assert.match(r.text, /The total for the year isn’t known yet \(it comes from the odometer\)/); assert.doesNotMatch(r.text, /0% business use/);
});
test('a backup file can be made on the laptop and holds the data', async () => {
  const file = path.join(DIR, 'copy.zip');
  const out = cli(['backup', file]); assert.ok(fs.existsSync(file), out); assert.ok(fs.statSync(file).size > 200);
});

// ---------- is this offer worth it? from the phone ----------
test('the offer address reads a Shortcut’s screenshot text and answers in one sentence, for its owner only', async () => {
  const mk = await ben.post('/api/offer-hook'); assert.strictEqual(mk.status, 200);
  assert.match(mk.data.url, /\/hook\/offer\/[A-Za-z0-9_-]{30,}$/);
  assert.strictEqual((await ben.get('/api/me')).data.offerHook, true);
  const url = `http://127.0.0.1:${PORT}` + new URL(mk.data.url).pathname;
  const send = (body, type = 'application/json', u = url) => fetch(u, { method: 'POST', headers: { 'Content-Type': type, 'X-Forwarded-For': '10.77.0.1' }, body }).then(async r => ({ status: r.status, text: await r.text(), type: r.headers.get('content-type') }));
  const a = await send(JSON.stringify({ text: 'Instacart\n$24.83\n18 items\n7.4 km' }));
  assert.strictEqual(a.status, 200); assert.match(a.type, /text\/plain/); assert.match(a.text, /^(Take it|Maybe|Skip it): \$\d+ an hour after gas and wear/);
  assert.match((await send('$9.50\n23 min (6.2 km) total', 'text/plain')).text, /in 23 min/, 'plain words work too');
  assert.match((await send(JSON.stringify({ text: 'nothing here' }))).text, /Couldn’t find the pay/);
  const kept = (await ben.col('offers')).data.docs.map(d => d.data);
  assert.strictEqual(kept.length, 2, 'only offers that could be read are kept'); assert.ok(kept.every(o => o.by === ben.uid && ['good', 'ok', 'low'].includes(o.verdict)));
  assert.strictEqual(kept.find(o => o.items === 18).app, 'Instacart');
  assert.strictEqual((await ana.col('offers')).data.docs.length, 0, 'Ana sees none of it');
  assert.strictEqual((await send('{}', 'application/json', url.replace(/offer\/.+$/, 'offer/' + 'y'.repeat(32)))).status, 404);
  assert.strictEqual((await ana.set('offers/bad', { at: Date.now(), pay: 500, km: 3, minutes: 20, verdict: 'great' })).status, 422, 'record rules apply');
  // the assistant reads the same words
  const key = /(dik_\S+)/.exec(cli(['mcp-key', 'Ben']))[1];
  const t = await tool(key, 'check_batch', { text: '$20.00 · 6 km · 30 min' });
  assert.strictEqual(t.isError, false); assert.match(t.text, /^Take it: \$37 an hour/); assert.strictEqual(t.data.km, 6);
  assert.strictEqual((await tool(key, 'check_batch', { text: '' })).isError, true);
  assert.strictEqual((await tool(key, 'check_batch', {})).isError, true);
  // a new address stops the old one; off stops it all
  const again = await ben.post('/api/offer-hook'); assert.notStrictEqual(again.data.url, mk.data.url);
  assert.strictEqual((await send('$5 2 km')).status, 404);
  const del = await fetch(`http://127.0.0.1:${PORT}/api/offer-hook`, { method: 'DELETE', headers: { Cookie: '' } });
  assert.notStrictEqual(del.status, 200, 'turning it off needs a sign-in');
});

// ---------- v1.5.0: the card inside the assistant, points, the tax-time pack ----------
test('the assistant gets a card for the week, points in the shape Home it reads, and the tax-time pack is one zip', async () => {
  const key = /(dik_\S+)/.exec(cli(['mcp-key', 'Ana']))[1];
  const init = (await mcpCall(key, 'initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '1' } })).data.result;
  assert.ok(init.capabilities.resources && init.capabilities.extensions['io.modelcontextprotocol/ui']);
  const tools = (await mcpCall(key, 'tools/list')).data.result.tools, ds = tools.find(t => t.name === 'drive_status');
  assert.strictEqual(ds._meta.ui.resourceUri, 'ui://drive-it/week.html');
  const res = (await mcpCall(key, 'resources/read', { uri: 'ui://drive-it/week.html' })).data.result.contents[0];
  assert.strictEqual(res.mimeType, 'text/html;profile=mcp-app'); assert.match(res.text, /ui\/initialize/); assert.doesNotMatch(res.text, /https?:\/\/(?!www\.w3)/, 'nothing from the internet');
  assert.ok((await mcpCall(key, 'resources/read', { uri: 'ui://nope' })).data.error);
  const p = await tool(key, 'my_points');
  assert.deepStrictEqual(Object.keys(p.data).slice(0, 6), ['app', 'hidden', 'week', 'total', 'streaks', 'rules']);
  assert.strictEqual(p.data.app, 'Drive it'); assert.strictEqual(typeof p.data.week.points, 'number');
  for (const name of ['tax_dates', 'best_times', 'ready_check']) assert.strictEqual((await tool(key, name)).isError, false, name);
  const g = await tool(key, 'set_week_goal', { amount: 300 }); assert.strictEqual(g.isError, false, g.text); assert.match(g.text, /Weekly goal \$300\.00/);
  assert.strictEqual((await tool(key, 'set_week_goal', { amount: -5 })).isError, true);
  // the pack: the lines, the logbook and the rest, for Ana only
  const y = new Date().getFullYear(), z = await ana.get(`/api/export/pack-${y}.zip`);
  assert.strictEqual(z.status, 200); assert.match(z.type, /zip/);
  const files = Object.keys(require('../server.js').zipRead(z.buf));
  for (const f of ['README.txt', 't2125.csv', 'logbook.csv', 'costs.csv', 'pay.csv', 'batches.csv']) assert.ok(files.includes(f), f);
  assert.match(require('../server.js').zipRead(z.buf)['t2125.csv'].toString(), /9281,"Motor vehicle expenses/);
  // the tax pot needs Budget it
  assert.deepStrictEqual((await ana.post('/api/tax-pot')).data, { linked: false });
  const me = (await ana.get('/api/me')).data; assert.ok('carOk' in me && me.taxPot);
});
