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

test('Settings on/off choices are sliding switches, as in Home it and Split it', () => {
  assert.match(css, /\.switch input\{appearance:none;-webkit-appearance:none;flex:none;width:52px;height:32px;/);
  assert.match(css, /\.switch input:checked\{background:var\(--glow\);border-color:var\(--glow\)\}/);
  assert.match(css, /\.card>\.switch:first-child\{border-top:0;padding-top:0\}/);
});

test('a long explanation sits under its box as one line, never inside the label', () => {
  for (const id of ['bs', 'cv', 'pf', 'jm']) assert.match(PAGE, new RegExp(`id="${id}"[^>]*aria-describedby="${id}H"><p class="hint" id="${id}H">`), id);
  assert.doesNotMatch(PAGE, /<label class="f" for="(bs|cv|pf|jm)">[^<]*<small>/);
});

test('a pop-up on a laptop has no drag handle, as in Split it and Budget it', () => {
  assert.match(css, /@media \(min-width:760px\)\{\.sheet \.grab\{display:none\}\}/);
});

test('a short window keeps every tab in reach: the side bar tightens, drops the logo and scrolls as a last resort', () => {
  const short = css.slice(css.indexOf('@media (min-width:760px) and (max-height:560px){'));
  assert.ok(short.includes("nav.tabs .in2 button.tab{flex:0 1 64px;min-height:40px;padding-block:2px}"));
  assert.ok(short.includes('{overflow-y:auto;scrollbar-width:none}'));
  assert.ok(short.includes("@media (min-width:760px) and (max-height:480px){nav.tabs .in2 .brand{display:none}"));
});

test('a line of dotted details starts level with the text around it, even where the line sets its own spacing', () => {
  assert.match(css, /\.dots\.dots\.dots\{display:flex;flex-wrap:wrap;align-items:center;margin-left:-\.9em!important;clip-path:inset\(0 0 0 \.9em\)\}/);
});

test('the odometer list is one line a day: first and last reading and the km between them', () => {
  assert.match(PAGE, /const days = \[\]; for \(const r of rd\) \{ const d = D\.dayOf\(r\.at\), g = days\[days\.length - 1\];/);
  assert.match(PAGE, /<div class="sec-h">Each day in \$\{S\.year\}<\/div>/);
  assert.match(PAGE, /km\(g\.hi - g\.lo\) \+ ' that day'/);
  assert.doesNotMatch(PAGE, /All readings in/);
});

test('with a mouse a button answers when the pointer is over it, and only where there is a mouse', () => {
  const hov = css.slice(css.indexOf('@media (hover:hover){'));
  assert.ok(hov.includes(".btn:not(.primary):not(.danger):not(:disabled):hover{background:var(--surface-200)}"));
  assert.ok(hov.includes(".btn.primary:not(:disabled):hover{filter:brightness(1.08)}"));
  assert.ok(hov.includes(".btn.danger:not(:disabled):hover{background:var(--alert-soft)}"));
});

test('the join page carries the same tab icon and the same logo as the sign-in page', () => {
  const rd = f => fs.readFileSync(path.join(__dirname, '..', 'public', f), 'utf8');
  const join = rd('join.html'), login = rd('login.html');
  const icons = s => s.split('\n').filter(l => /<link rel="(icon|apple-touch-icon)"/.test(l)).join('\n');
  assert.ok(icons(login).length > 0);
  assert.equal(icons(join), icons(login));
  const mark = s => { const a = s.indexOf('<svg class="appmark"'); return s.slice(a, s.indexOf('</svg>', a) + 6); };
  assert.ok(mark(login).length > 100);
  assert.equal(mark(join), mark(login));
});

test('Drives, Other has a heading with the count and the km; an empty Days list offers Add a batch', () => {
  assert.ok(PAGE.includes('<div class="sec-h">Trips you added <span class="small"'));
  assert.ok(PAGE.includes("${list.length} trip${list.length === 1 ? '' : 's'} · ${km(list.reduce((n, t) => n + (+t.km || 0), 0))}"));
  assert.ok(PAGE.includes('your drives count without them.</div><div class="btns"><button class="btn block" data-act="batch">Add a batch</button></div>'));
});

test('on a laptop an empty view runs down the left column: the intro, its button and the empty note never split across columns', () => {
  const wide = css.slice(css.indexOf('main#main{column-count:2'));
  assert.ok(wide.includes('main#main>.empty,main#main>.empty+.btns,main#main>p.note+.btns,main#main>.seg+p.note{break-before:avoid}'));
  assert.ok(wide.includes('main#main>p.note{break-inside:avoid}'));
});

test('on a laptop Enter in a pop-up box presses its main button; phones are left alone and guarded buttons are never pressed', () => {
  const i = PAGE.indexOf("// On a laptop, Enter in a pop-up's box presses its main button");
  assert.ok(i > 0);
  const h = PAGE.slice(i, PAGE.indexOf('});', i));
  assert.ok(h.includes("!matchMedia('(pointer:fine)').matches"), 'only with a mouse or trackpad');
  assert.ok(h.includes('e.defaultPrevented'), 'a box with its own Enter (a search, add a name) keeps it');
  assert.ok(h.includes("seen.find(b => 'enter' in b.dataset) || (main.length === 1 && !('noenter' in main[0].dataset) ? main[0] : null)"));
  assert.ok(h.includes('!go.disabled'), 'a Save that is switched off stays off');
  assert.ok(PAGE.includes('id="took" data-noenter>Took it</button>'), 'Is a batch worth it: Enter never logs the batch');
  assert.ok(PAGE.includes('id="biz" data-noenter>Business</button>'));
  assert.ok(PAGE.includes('id="trip" data-enter>Save as a business trip</button>'));
});
