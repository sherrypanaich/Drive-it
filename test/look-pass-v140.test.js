// v1.4.0 look pass: two columns from a small laptop's width. Reads the page's source, so it runs anywhere.
'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const PAGE = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8');

test('from 880px wide the page is two columns with the narrow side bar kept', () => {
  assert.match(PAGE, /@media \(min-width:880px\) and \(max-width:1099\.98px\)\{[^@]*main#main\{column-count:2;column-gap:20px\}/);
  assert.match(PAGE, /@media \(max-width:759\.98px\),\(min-width:880px\)\{\n  \.found\{display:grid/);
});
