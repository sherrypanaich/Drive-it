// v2.0.0, copper and ice. Reads the page's source, so it runs anywhere.
'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const P = f => path.join(__dirname, '..', f), rd = f => fs.readFileSync(P(f), 'utf8');
const PAGE = rd('public/index.html');

test('every font the pages name is a file the app carries, and nothing asks Google for one', () => {
  for (const f of ['public/index.html', 'public/login.html', 'public/join.html']) {
    const s = rd(f), fonts = [...s.matchAll(/url\((\/ds\/fonts\/[^)]+)\)/g)].map(m => m[1]);
    assert.ok(fonts.length >= 3, f);
    for (const u of fonts) { assert.match(u, /^\/ds\/fonts\/[A-Za-z0-9-]+\.woff2$/, 'a name the server serves: ' + u); assert.ok(fs.existsSync(P('public' + u)), u); }
    assert.doesNotMatch(s, /fonts\.(googleapis|gstatic)\.com/, f);
  }
  assert.match(rd('public/sw.js'), /BeVietnamPro-/, 'kept on the phone, so the page opens the same away from wifi');
});

test('Hide amounts: a button in the top line, remembered on this device, dots instead of digits', () => {
  assert.match(PAGE, /data-act="hide"/);
  assert.match(PAGE, /di-hide/);
  assert.match(PAGE, /function maskAmounts\(/);
});

test('one copper card on Home: the tax pot', () => {
  const css = PAGE.slice(PAGE.indexOf('<style>'), PAGE.indexOf('</style>'));
  assert.match(css, /\.c\.pot\{[^}]*background:var\(--sv\)/);
});

test('the tax pot card adds up this year only, and says 0 before anything was sent', () => {
  // loading the server writes its users file: a folder of its own, so it never meets another test file doing the same
  const dir = fs.mkdtempSync(path.join(require('os').tmpdir(), 'di-look-')); process.env.DATA_DIR = dir;
  process.on('exit', () => fs.rmSync(dir, { recursive: true, force: true }));
  const { inTaxPot } = require('../server.js'), now = Date.parse('2027-03-18T12:00:00-04:00');
  const weeks = { '2026-12-21': 9000, '2027-02-01': 6000, '2027-03-08': 2500 };
  assert.deepEqual(inTaxPot({ taxPotSent: weeks }, now), { weeks, inPot: 8500 });
  assert.deepEqual(inTaxPot({}, now), { weeks: {}, inPot: 0 });
});

test('an empty amount is missing, not $0', () => {
  const line = PAGE.split('\n').find(l => l.startsWith('const cents = '));
  const cents = new Function(line + '; return cents;')();
  assert.equal(cents(''), null); assert.equal(cents(null), null); assert.equal(cents('12.50'), 1250); assert.equal(cents('$1,200'), 120000); assert.equal(cents('0'), 0);
});
