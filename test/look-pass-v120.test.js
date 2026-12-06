// v1.2.0 look pass: the laptop layout, found charges on Home and the rows of cost choices.
// These read the page's source, so they run anywhere. Run with: node --test test/look-pass-v120.test.js
'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const PAGE = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8');
const css = PAGE.slice(PAGE.indexOf('<style>'), PAGE.indexOf('</style>'));

test('on a laptop only the heading runs across: the main card leads the left column, as in Budget it and Split it', () => {
  assert.match(css, /main#main>header\.top\{column-span:all\}/);
  assert.doesNotMatch(css, /main#main>\.hero[^{]*\{column-span:all\}/);
});

test('Home shows every found charge when there are one or two more than fit, instead of a button for one row', () => {
  assert.match(PAGE, /const cut = f\.length <= max \+ 2 \? f\.length : max;/);
  assert.match(PAGE, /f\.slice\(0, cut\)\.map\(foundRow\)/);
  assert.match(PAGE, /f\.length > cut \? `<div class="btns"><button class="btn block" data-act="costs">See all/);
});

test('each row of cost choices runs edge to edge', () => {
  assert.match(css, /\.chipgrid button\{flex:1 1 auto\}/);
});
