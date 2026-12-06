// Names read in plain words, not the bank's raw text, and a fixed Day or Night look leaves every tap working.
// Run with: node --test test/plain-names.test.js
'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const D = require('../drive.js');
const PAGE = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8');

test('bank text becomes a plain name, and a name someone typed is left alone', () => {
  for (const [raw, want] of [['PETRO-CANADA 1234', 'Petro-Canada'], ['IMPARK 00412 TORONTO', 'Impark'], ['MAPLEBEAR INC', 'Instacart'], ['DOORDASH CANADA', 'DoorDash'],
    ['INTACT INSURANCE', 'Intact Insurance'], ['407 ETR', '407 ETR'], ['ROGERS WIRELESS', 'Rogers Wireless'], ['SHELL C01234 BELLEVILLE ON', 'Shell'],
    ['Costco Gas', 'Costco Gas'], ['Canadian Tire', 'Canadian Tire'], ['Hyundai dealer', 'Hyundai dealer'], ['', '']]) {
    assert.strictEqual(D.nice(raw), want, raw);
    assert.strictEqual(D.nice(want), want, 'twice: ' + want);
  }
});

test('the page shows the plain name for costs, charges found in the bank and pay from Budget it', () => {
  assert.match(PAGE, /const tidyName = n => D\.nice\(n\)/);
  assert.match(PAGE, /esc\(D\.nice\(x\.place\)\)/);
  assert.match(PAGE, /esc\(payNote\(o\.note\)\)/);
});

test('a fixed look does not swallow taps: only the Look buttons set the look', () => {
  // <html data-look="dark"> is an ancestor of everything, so closest('[data-look]') matched on every tap
  assert.match(PAGE, /e\.target\.closest\('button\[data-look\]'\)/);
  assert.doesNotMatch(PAGE, /e\.target\.closest\('\[data-look\]'\)/);
});

test('nothing is cut off: row titles wrap, amounts stay on one line, dots never hang', () => {
  const css = PAGE.slice(PAGE.indexOf('<style>'), PAGE.indexOf('</style>'));
  assert.match(css, /\.row \.t b\{white-space:normal;display:-webkit-box;-webkit-line-clamp:2/);
  assert.match(css, /\.kv>:last-child,table\.lines td:not\(:first-child\)\{white-space:nowrap/);
  assert.match(css, /\.dots\.dots\.dots\{display:flex;flex-wrap:wrap/);
  assert.match(PAGE, /function dotify\(root\)/);
  // the preview builder pastes drive.js in as text: a "$" in it must not be read as a replace pattern
  assert.match(fs.readFileSync(path.join(__dirname, '..', 'preview', 'build-preview.js'), 'utf8'), /html\.replace\(a, \(\) => b\)/);
});

test('Cancel and Add stay at the bottom of a long form, so Add gas never needs a scroll to save', () => {
  const css = PAGE.slice(PAGE.indexOf('<style>'), PAGE.indexOf('</style>'));
  assert.match(css, /\.sheet \.foot\{position:sticky;bottom:0;[^}]*background:var\(--surface-100\)/);
  assert.match(css, /\.sheet:has\(>\.foot\)\{padding-bottom:0\}/);   // the bar carries the sheet's bottom space itself, so a short form looks as before
});
