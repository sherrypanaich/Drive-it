// Makes preview/index.html: Drive it's phone page with sample driving and no server behind it, in one file.
//   node preview/build-preview.js
// Everything is kept in this browser (localStorage), so taps stick. "Start over" puts the sample back.
const fs = require('fs'), path = require('path');
const root = path.join(__dirname, '..');
let html = fs.readFileSync(path.join(root, 'public', 'index.html'), 'utf8');
const drive = fs.readFileSync(path.join(root, 'drive.js'), 'utf8');

const fake = `<script>
(function () {
  'use strict';
  var KEY = 'drive-it-preview-v8', H = 3600e3, now = Date.now(), uid = 'u_sherry';
  var day = function (n) { var d = new Date(now - n * 24 * H); d.setMinutes(d.getMinutes() - d.getTimezoneOffset()); return d.toISOString().slice(0, 10); };
  function sample() {
    var docs = {}, odo = 40380, stores = ['Costco', 'Loblaws', 'Shoppers Drug Mart', 'Real Canadian Superstore', 'Sobeys', 'No Frills'];
    docs['odo/o1'] = { at: new Date(new Date().getFullYear(), 0, 1, 12).getTime(), km: 40350, why: 'year start' };
    var ID = 0, drive = function (a, z, km, extra) { var x = { by: uid, start: a, end: z, odoStart: odo, odoEnd: Math.round((odo + km) * 10) / 10, km: km }; for (var k in extra || {}) x[k] = extra[k]; docs['drives/v' + (++ID)] = x; odo = x.odoEnd; };
    // a delivery day: lots of short drives (store, customer, next store), then home. Older days are already sorted.
    for (var d = 76; d >= 0; d--) {
      if (d % 3 === 0 && d > 0) { if (d % 2) drive(now - d * 24 * H - 6 * H, now - d * 24 * H - 5.6 * H, 11.4, { kind: 'personal' }); continue; }
      var t = now - d * 24 * H - (d % 2 ? 7 : 4) * H, n = 6 + (d % 4), mark = d > 1 ? { kind: 'business' } : null;
      if (d === 0) { t = now - 3.5 * H; n = 5; }
      for (var b = 0; b < n; b++) { var k = Math.round((3 + ((d * 7 + b * 5) % 9) + 0.5) * 10) / 10, m = 8 + ((d + b * 3) % 5) * 4; drive(t, t + m * 60e3, k, mark); t += (m + 12 + (b % 2) * 15) * 60e3; }
      if (d % 4 === 1) drive(t + 2 * H, t + 2.3 * H, 6.2, d > 1 ? { kind: 'personal' } : null);   // to the mall later
    }
    // the weekly deposits from Instacart
    for (var w = 10; w >= 1; w--) docs['pay/w' + w] = { by: uid, date: day(w * 7 - 3), amount: 69000 + (w * 37 % 11) * 3150, platform: 'Instacart', txn: 'tx' + w, note: 'From Budget it: MAPLEBEAR INC' };
    docs['pay/dd1'] = { by: uid, date: day(12), amount: 8640, platform: 'DoorDash', txn: 'tx9', note: 'From Budget it: DOORDASH CANADA' };
    var odoAt = function (n) { var best = 40380; for (var k in docs) if (k.indexOf('drives/') === 0 && docs[k].start < now - n * 24 * H) best = Math.max(best, docs[k].odoEnd); return Math.round(best); };
    [[18, 5820, 38.2, 'Petro-Canada'], [13, 6110, 40.1, 'Costco Gas'], [8, 5540, 36.4, 'Esso'], [3, 5980, 39.0, 'Costco Gas']].forEach(function (g, i) {
      docs['costs/g' + i] = { by: uid, kind: 'gas', amount: g[1], date: day(g[0]), litres: g[2], odo: odoAt(g[0]), place: g[3] }; });
    docs['costs/c1'] = { by: uid, kind: 'insurance', amount: 18900, date: day(33), note: 'Monthly', photo: 'a'.repeat(24) };
    docs['costs/c5'] = { by: uid, kind: 'interest', amount: 7240, date: day(31), note: 'Car loan, interest part' };
    docs['costs/c2'] = { by: uid, kind: 'phone', amount: 6500, date: day(10) };
    docs['costs/c3'] = { by: uid, kind: 'maintenance', amount: 8995, date: day(12), place: 'Hyundai dealer', note: 'Oil change' };
    docs['costs/c4'] = { by: uid, kind: 'supplies', amount: 3497, date: day(9), place: 'Canadian Tire', note: 'Insulated bags' };
    docs['batches/b1'] = { by: uid, at: now - 48 * H, store: 'Costco', pay: 1840, tip: 650, km: 9.2, minutes: 52, items: 31 };
    docs['batches/b2'] = { by: uid, at: now - 46.5 * H, store: 'Loblaws', pay: 1125, tip: 400, km: 6.1, minutes: 44, items: 18 };
    docs['trips/t1'] = { by: uid, date: day(9), to: 'Canadian Tire, Brampton', reason: 'Bought insulated bags', km: 14 };
    docs['settings/' + uid] = { apps: ['Instacart', 'Uber Eats', 'DoorDash'], platform: 'Instacart', car: { name: '2022 Hyundai Elantra', paid: 'loan', value: 1950000, businessStart: day(77) }, maint: { oilLast: odo - 6900, rotateLast: odo - 4000 } };
    var found = [['f1', 1, 'INTACT INSURANCE', 'insurance', 18900], ['f2', 2, 'IMPARK 00412 TORONTO', 'parking', 900], ['f3', 4, '407 ETR', 'tolls', 1462], ['f4', 6, 'ROGERS WIRELESS', 'phone', 6500], ['f5', 9, 'PETRO-CANADA CAR WASH', 'carwash', 1400]]
      .map(function (f) { return { h: f[0], date: day(f[1]), name: f[2], kind: f[3], amount: f[4], txn: 'tx' + f[0] }; });
    docs['costs/bg1'] = { by: uid, kind: 'gas', amount: 5410, date: day(1), place: 'PETRO-CANADA 1234', note: 'From the bank (Budget it)', txn: 'txg1' };
    return { docs: docs, odo: odo, found: found };
  }
  var state; try { state = JSON.parse(localStorage.getItem(KEY)); } catch (e) {}
  if (!state || !state.docs) state = sample();
  var save = function () { try { localStorage.setItem(KEY, JSON.stringify(state)); } catch (e) {} };
  // what the iPhone Shortcut does when the phone joins (car on) or leaves (car off) the car's Bluetooth
  window.DRIVE_PREVIEW_DRIVE = function () {
    var open = null, k; for (k in state.docs) if (k.indexOf('drives/') === 0 && state.docs[k].end == null && !state.docs[k].deletedAt) open = k;
    var top = 0; for (k in state.docs) { var x = state.docs[k]; if (!x.deletedAt) [x.odoEnd, x.odoStart].forEach(function (v) { if (v > top) top = v; }); }
    if (open) { var d = state.docs[open], km = Math.round((4 + Math.random() * 9) * 10) / 10; d.end = Date.now(); d.odoEnd = Math.round((d.odoStart + km) * 10) / 10; d.km = km; fire(); toast('Car off: drive saved, ' + km + ' km.'); }
    else { state.docs['drives/p' + Date.now().toString(36)] = { by: uid, start: Date.now(), end: null, odoStart: top }; fire(); toast('Car on: drive started.'); }
    var b = document.getElementById('pvDrive'); if (b) b.textContent = open ? 'Car on' : 'Car off';
  };
  window.DRIVE_PREVIEW_RESET = function () { try { localStorage.removeItem(KEY); } catch (e) {} location.reload(); };

  var listeners = [];
  function snap(name) { var out = []; for (var k in state.docs) { var s = k.split('/'); if (s[0] === name && s.length === 2 && !state.docs[k].deletedAt) out.push({ id: s[1], data: (function (v) { return function () { return JSON.parse(JSON.stringify(v)); }; })(state.docs[k]) }); } return { docs: out }; }
  function fire() { save(); listeners.forEach(function (l) { try { l.doc ? l.cb({ exists: !!state.docs[l.path], data: function () { return JSON.parse(JSON.stringify(state.docs[l.path] || {})); } }) : l.cb(snap(l.name)); } catch (e) { console.error(e); } }); }
  function apply(op, path, data) {
    if (op === 'delete') { if (state.docs[path]) state.docs[path] = Object.assign({}, state.docs[path], { deletedAt: Date.now() }); return; }
    var base = op === 'update' ? (state.docs[path] || {}) : {};
    var next = Object.assign({}, base, data, path.indexOf('settings/') === 0 ? {} : { by: uid });
    if (path.indexOf('shifts/') === 0 && next.end == null) for (var k in state.docs) if (k.indexOf('shifts/') === 0 && k !== path && state.docs[k].end == null && !state.docs[k].deletedAt) throw new Error('A shift is already running. End it first.');
    state.docs[path] = next;
  }
  var db = {
    collection: function (name) { return {
      onSnapshot: function (cb) { listeners.push({ name: name, cb: cb }); setTimeout(function () { cb(snap(name)); }, 0); return function () {}; },
      doc: function (id) { var p = name + '/' + id; return {
        set: function (d) { apply('set', p, d); fire(); return Promise.resolve(); },
        update: function (d) { apply('update', p, d); fire(); return Promise.resolve(); },
        delete: function () { apply('delete', p); fire(); return Promise.resolve(); } }; } }; },
    doc: function (p) { return { onSnapshot: function (cb) { var l = { doc: true, path: p, cb: cb }; listeners.push(l); setTimeout(function () { cb({ exists: !!state.docs[p], data: function () { return JSON.parse(JSON.stringify(state.docs[p] || {})); } }); }, 0); } }; },
    batch: function () { var ops = []; return { set: function (p, d) { ops.push(['set', p, d]); }, update: function (p, d) { ops.push(['update', p, d]); }, delete: function (p) { ops.push(['delete', p]); },
      commit: function () { var keep = JSON.stringify(state.docs); try { ops.forEach(function (o) { apply(o[0], o[1], o[2]); }); } catch (e) { state.docs = JSON.parse(keep); return Promise.reject(e); } fire(); return Promise.resolve(); } }; }
  };
  window.drivePreview = { use: function (what) { return Promise.resolve(what === 'db' ? db : { id: function () { return Promise.resolve(uid); } }); } };

  var hook = false;
  // the weeks already in Budget it's tax pot: all but the last six, until Send weeks
  var potAll = false, pot = function () {
    var all = { shifts: [], batches: [], costs: [], trips: [], odo: [], drives: [], pay: [] }, k, w = {}, sum = 0;
    for (k in state.docs) { var c = k.split('/')[0]; if (all[c] && !state.docs[k].deletedAt) all[c].push(Object.assign({ id: k.split('/')[1] }, state.docs[k])); }
    D.taxPotWeeks(all, state.docs['settings/' + uid]).forEach(function (x, i) { if (x.amount && (potAll || i > 5)) { w[x.week] = x.amount; if (x.year === new Date().getFullYear()) sum += x.amount; } });
    return { weeks: w, inPot: sum };
  };
  var reply = function (body) { return Promise.resolve(new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } })); };
  window.fetch = function (url, opt) {
    url = String(url); var m = (opt && opt.method) || 'GET';
    if (url === '/api/me') return reply({ uid: uid, name: 'Sherry', version: '2.0.0', taxPot: pot(), homeLinked: true, budgetLinked: true, paySync: now - 2 * H, found: state.found || [], isOwner: true, driveHook: true });
    if (url === '/api/tax-pot') { potAll = true; return reply(Object.assign({ sent: 2, said: null, error: null }, pot())); }
    if (url === '/api/found' && m === 'GET') return reply({ found: state.found || [] });
    if (url === '/api/found') { var b = JSON.parse(opt.body || '{}'), x = (state.found || []).filter(function (f) { return f.h === b.h; })[0];
      if (!x) return reply({ error: 'That charge isn’t waiting any more.' });
      state.found = state.found.filter(function (f) { return f !== x; });
      if (b.work) state.docs['costs/bc' + x.h] = { by: uid, kind: x.kind, amount: x.amount, date: x.date, place: x.name, note: 'From the bank (Budget it)', txn: x.txn };
      fire(); return reply({ ok: true, waiting: state.found.length }); }
    if (url === '/api/pay/from-budget') { var added = []; if (!state.docs['pay/ue1']) { state.docs['pay/ue1'] = { by: uid, date: day(1), amount: 6275, platform: 'Uber Eats', txn: 'tx10', note: 'From Budget it: UBER CANADA EATS' }; fire(); added.push({ date: day(1), amount: 6275, platform: 'Uber Eats' }); } return reply({ linked: true, added: added, checked: 5 }); }
    if (url.indexOf('/api/car') === 0) { var km = 0; for (var k in state.docs) { var d = state.docs[k]; if (d.deletedAt) continue; [d.odoEnd, d.odoStart, d.km && k.indexOf('odo/') === 0 ? d.km : null].forEach(function (v) { if (v > km) km = v; }); }
      return new Promise(function (r) { setTimeout(function () { r(new Response(JSON.stringify({ linked: true, km: Math.round(km + 3), fuel: 42, range: 286, lowFuel: false, at: Date.now() }), { headers: { 'Content-Type': 'application/json' } })); }, 900); }); }
    if (url === '/api/drive-hook' && m === 'POST') { hook = true; return reply({ on: 'https://drive.your-address.ca/hook/drive/sample-address-only-in-the-preview?event=on', off: 'https://drive.your-address.ca/hook/drive/sample-address-only-in-the-preview?event=off' }); }
    if (url === '/api/drive-hook') { hook = false; return reply({ ok: true }); }
    if (url === '/api/assistants') return reply({ url: 'https://drive.your-address.ca/mcp', list: [], prompts: [
      { title: 'Here are my Instacart batches', description: 'Reads screenshots of the pay details and logs each batch, after you confirm.', text: 'Here are screenshots of my Instacart batches from today. Read each one (store, pay, tip, km, minutes) and log them in Drive it with log_batch after showing me the list.' },
      { title: 'Sunday money check-in', description: 'How the week went and what to set aside.', text: 'Use week_summary and what_needs_me from Drive it and tell me how my driving week went and what to set aside.' } ] });
    if (url === '/api/photo' && m === 'POST') return reply({ id: 'a'.repeat(24) });
    return Promise.resolve(new Response(JSON.stringify({ error: 'Not in the preview: this works on the laptop.' }), { status: 404, headers: { 'Content-Type': 'application/json' } }));
  };
})();
</script>`;

const bar = `<div class="wrap noprint pvbar" style="display:flex;gap:8px;align-items:center;padding:8px 8px 0"><span class="pill warn">Sample data</span><button class="chip" style="margin-left:auto" id="pvDrive" onclick="DRIVE_PREVIEW_DRIVE()">Car on</button><button class="chip" onclick="DRIVE_PREVIEW_RESET()">Start over</button></div>`;

const swap = (a, b) => { if (!html.includes(a)) throw new Error('missing: ' + a); html = html.replace(a, () => b); };   // a function, so a "$" in the code is not read as a pattern
html = html.replace(/<link rel="(manifest|icon|apple-touch-icon)"[^>]*>\n/g, '').replace(/<meta name="apple-mobile[^>]*>\n/g, '');
swap('<script src="/drive.js"></script>', '<script>\n' + drive + '\n</script>');
swap('<script src="/shim.js"></script><script src="/apps.js" defer></script>', fake);
swap("if ('serviceWorker' in navigator) try { swReg = await navigator.serviceWorker.register('/sw.js'); } catch {}", '');
swap('<main class="wrap" id="main"', bar + '\n<main class="wrap" id="main"');
// the font, inlined: the preview is one file
html = html.replace(/<link rel="preload"[^>]*>\n/g, '').replace(/@font-face\{[^}]*BeVietnamPro-ext[^}]*\}\n/g, '').replace(/url\(\/ds\/fonts\/(BeVietnamPro-\d+\.woff2)\)/g, (m, f) => 'url(data:font/woff2;base64,' + fs.readFileSync(path.join(root, 'public', 'ds', 'fonts', f)).toString('base64') + ')');
// links that need the laptop: say so instead of opening a broken page
html = html.replace(/href="\/api\/(export|me\/export|admin\/backup|logout)[^"]*"/g, 'href="#" data-preview-off');
swap('</body>', `<script>document.addEventListener('click', function (e) { var a = e.target.closest('[data-preview-off],[data-apps]'); if (!a) return; e.preventDefault(); e.stopPropagation(); toast(a.hasAttribute('data-apps') ? 'Your apps opens Split it, Budget it and Home it on the laptop.' : 'Files and sign-out work on the laptop, not in the preview.'); }, true);</script>\n</body>`);
html = html.split('await claude.use(').join('await drivePreview.use(');
if (/claude\.use\(/.test(html)) throw new Error('claude.use left in the preview');
fs.writeFileSync(path.join(__dirname, 'index.html'), html);
console.log('Preview written: ' + path.join(__dirname, 'index.html') + ' (' + Math.round(html.length / 1024) + ' KB)');
