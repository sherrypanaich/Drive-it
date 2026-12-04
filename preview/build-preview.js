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
  var KEY = 'drive-it-preview-v1', H = 3600e3, now = Date.now(), uid = 'u_sherry';
  var day = function (n) { var d = new Date(now - n * 24 * H); d.setMinutes(d.getMinutes() - d.getTimezoneOffset()); return d.toISOString().slice(0, 10); };
  function sample() {
    var docs = {}, odo = 41150, stores = ['Costco', 'Loblaws', 'Shoppers Drug Mart', 'Real Canadian Superstore', 'Sobeys', 'No Frills'];
    docs['odo/o1'] = { at: new Date(new Date().getFullYear(), 0, 1, 12).getTime(), km: 39020, why: 'year start' };
    for (var d = 20; d >= 1; d--) {
      if (d % 3 === 0) continue;
      var st = now - d * 24 * H - (d % 2 ? 6 : 3) * H, id = 's' + d, n = 3 + (d % 3), kmTot = 0, b;
      for (b = 0; b < n; b++) {
        var k = 6 + ((d * 7 + b * 5) % 9) + 0.5, mins = 30 + ((d + b * 3) % 5) * 6, pay = 700 + ((d * 13 + b * 17) % 10) * 150, tip = ((d + b) % 4) * 250 + 300;
        docs['batches/b' + d + '_' + b] = { by: uid, shiftId: id, at: st + (b + 1) * 52 * 60e3, store: stores[(d + b) % stores.length], pay: pay, tip: tip, km: k, minutes: mins, items: 12 + ((d + b * 5) % 30) };
        kmTot += k + 3.2;
      }
      kmTot = Math.round(kmTot * 10) / 10;
      docs['shifts/' + id] = { by: uid, start: st, end: st + (n + 0.6) * 52 * 60e3, odoStart: odo, odoEnd: Math.round((odo + kmTot + 9) * 10) / 10, odoFrom: 'car', odoEndFrom: 'car', commuteKm: 9, platform: 'Instacart' };
      odo = Math.round((odo + kmTot + 9 + 14) * 10) / 10;
    }
    [[18, 5820, 38.2, 'Petro-Canada'], [13, 6110, 40.1, 'Costco Gas'], [8, 5540, 36.4, 'Esso'], [3, 5980, 39.0, 'Costco Gas']].forEach(function (g, i) {
      docs['costs/g' + i] = { by: uid, kind: 'gas', amount: g[1], date: day(g[0]), litres: g[2], odo: Math.round(odo - 2000 + i * 530), place: g[3] }; });
    docs['costs/c1'] = { by: uid, kind: 'insurance', amount: 18900, date: day(15), note: 'Monthly' };
    docs['costs/c2'] = { by: uid, kind: 'phone', amount: 6500, date: day(10) };
    docs['costs/c3'] = { by: uid, kind: 'maintenance', amount: 8995, date: day(12), place: 'Hyundai dealer', note: 'Oil change' };
    docs['costs/c4'] = { by: uid, kind: 'supplies', amount: 3497, date: day(9), place: 'Canadian Tire', note: 'Insulated bags' };
    docs['trips/t1'] = { by: uid, date: day(9), to: 'Canadian Tire, Brampton', reason: 'Bought insulated bags', km: 14 };
    docs['drives/d1'] = { by: uid, start: now - 26 * H, end: now - 25.6 * H, odoStart: odo - 40, odoEnd: odo - 27.6, km: 12.4 };
    docs['drives/d2'] = { by: uid, start: now - 50 * H, end: now - 49.7 * H, odoStart: odo - 90, odoEnd: odo - 84, km: 6, kind: 'personal' };
    docs['settings/' + uid] = { car: { name: '2022 Hyundai Elantra', paid: 'owned', value: 2100000, businessStart: day(21) }, maint: { oilLast: odo - 6900, rotateLast: odo - 4000 } };
    return { docs: docs, odo: odo };
  }
  var state; try { state = JSON.parse(localStorage.getItem(KEY)); } catch (e) {}
  if (!state || !state.docs) state = sample();
  var save = function () { try { localStorage.setItem(KEY, JSON.stringify(state)); } catch (e) {} };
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
  var reply = function (body) { return Promise.resolve(new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } })); };
  window.fetch = function (url, opt) {
    url = String(url); var m = (opt && opt.method) || 'GET';
    if (url === '/api/me') return reply({ uid: uid, name: 'Sherry', version: '1.0.0', homeLinked: true, isOwner: true, driveHook: hook });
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

const bar = `<div class="wrap noprint" style="display:flex;gap:8px;align-items:center;padding-top:10px"><span class="pill warn">Preview with sample data</span><button class="chip" style="min-height:32px;margin-left:auto" onclick="DRIVE_PREVIEW_RESET()">Start over</button></div>`;

const swap = (a, b) => { if (!html.includes(a)) throw new Error('missing: ' + a); html = html.replace(a, b); };
html = html.replace(/<link rel="(manifest|icon|apple-touch-icon)"[^>]*>\n/g, '').replace(/<meta name="apple-mobile[^>]*>\n/g, '');
swap('<script src="/drive.js"></script>', '<script>\n' + drive + '\n</script>');
swap('<script src="/shim.js"></script><script src="/apps.js" defer></script>', fake);
swap("if ('serviceWorker' in navigator) try { swReg = await navigator.serviceWorker.register('/sw.js'); } catch {}", '');
swap('<main class="wrap" id="main"', bar + '\n<main class="wrap" id="main"');
// links that need the laptop: say so instead of opening a broken page
html = html.replace(/href="\/api\/(export|me\/export|admin\/backup|logout)[^"]*"/g, 'href="#" data-preview-off');
swap('</body>', `<script>document.addEventListener('click', function (e) { var a = e.target.closest('[data-preview-off],[data-apps]'); if (!a) return; e.preventDefault(); e.stopPropagation(); toast(a.hasAttribute('data-apps') ? 'Your apps opens Split it, Budget it and Home it on the laptop.' : 'Files and sign-out work on the laptop, not in the preview.'); }, true);</script>\n</body>`);
html = html.split('await claude.use(').join('await drivePreview.use(');
if (/claude\.use\(/.test(html)) throw new Error('claude.use left in the preview');
fs.writeFileSync(path.join(__dirname, 'index.html'), html);
console.log('Preview written: ' + path.join(__dirname, 'index.html') + ' (' + Math.round(html.length / 1024) + ' KB)');
