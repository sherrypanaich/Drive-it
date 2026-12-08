// Is this offer worth it? Reading an offer's words from any delivery app, the one-sentence answer, the iPhone address
// that takes a Shortcut's screenshot text, and the assistant tool.
process.env.TZ = 'America/Toronto';
const { test } = require('node:test');
const assert = require('node:assert');
const D = require('../drive.js');

const NOW = new Date('2027-03-14T18:00:00').getTime();
const S = D.settingsOf({}), C = D.costPerKm([], S);   // 7.2 L/100 km at $1.55 + 10¢ wear = 21.2¢ a km; goal $25/h

test('reads an Uber Eats card: total line, today’s earnings left out', () => {
  const o = D.parseOffer('9:41\nToday $85.20\nUber Eats\n$9.50\nincl. expected tip\n23 min (6.2 km) total\nAccept', NOW);
  assert.deepStrictEqual([o.app, o.pay, o.km, o.minutes], ['Uber Eats', 950, 6.2, 23]);
});
test('adds the way to the pickup and the trip when there is no total', () => {
  const o = D.parseOffer('8 mins (2.1 km) away\n15 mins (5.3 km) trip\n$11.40\n+$2.00 Boost', NOW);
  assert.deepStrictEqual([o.pay, o.km, o.minutes], [1140, 7.4, 23], 'the + amount isn’t taken as the pay');
});
test('Instacart: items and units, no minutes, so they are guessed', () => {
  const o = D.parseOffer('Instacart\n$24.83\nShop & Deliver\n18 items (25 units)\n7.4 km', NOW);
  assert.deepStrictEqual([o.app, o.pay, o.km, o.minutes, o.items, o.units, o.shop], ['Instacart', 2483, 7.4, null, 18, 25, true]);
  assert.strictEqual(D.guessMinutes(o), Math.round(7.4 * 2 + 8 + 25 + 4));
  const r = D.offerCheck(o, S, C, NOW);
  assert.strictEqual(r.guessed, true); assert.strictEqual(r.ok, true); assert.match(r.say, /about \d+ min/);
});
test('DoorDash: miles to km and "Deliver by" to minutes', () => {
  const o = D.parseOffer('$7.25 Guaranteed (incl. tips)\n4.1 mi\nDeliver by 6:45 PM', NOW);
  assert.deepStrictEqual([o.app, o.pay, o.km, o.minutes], [null, 725, 6.6, 45]);
  const late = D.parseOffer('$7.25\n4.1 mi\nDeliver by 5:30 PM', NOW);
  assert.strictEqual(late.minutes, null, 'a time already past is tomorrow: too far to be the minutes');
});
test('French Canadian amounts and hours', () => {
  const o = D.parseOffer('24,50 $\n2 commandes\n9,3 km\n1 h 5 min', NOW);
  assert.deepStrictEqual([o.pay, o.km, o.minutes, o.orders], [2450, 9.3, 65, 2]);
});
test('a metre distance and a clock are not read as minutes or km', () => {
  const o = D.parseOffer('9:41\n$12.00\n500 m away\n3.2 km', NOW);
  assert.deepStrictEqual([o.km, o.minutes], [3.2, null]);
});
test('the answer: take it, maybe, skip it, with the reason', () => {
  const take = D.offerCheck('$20.00\n6 km\n30 min', S, C, NOW), maybe = D.offerCheck('$12.00\n6 km\n30 min', S, C, NOW), skip = D.offerCheck('$7.00\n8 km\n40 min', S, C, NOW);
  assert.strictEqual(take.verdict, 'good'); assert.match(take.say, /^Take it: \$37 an hour after gas and wear\. \$19 left for 6 km in 30 min\.$/);
  assert.strictEqual(maybe.verdict, 'ok'); assert.match(maybe.say, /^Maybe: \$21 an hour .* under your \$25 goal/);
  assert.strictEqual(skip.verdict, 'low'); assert.match(skip.say, /^Skip it: .* under minimum wage/);
});
test('nothing to read says what is missing', () => {
  assert.deepStrictEqual([D.offerCheck('', S, C).ok, D.offerCheck('', S, C).say], [false, 'Couldn’t find the pay. Try again with the offer on the screen.']);
  assert.match(D.offerCheck('$30.00 only', S, C).say, /^Found \$30\.00 but not the km/);
  assert.strictEqual(D.offerCheck(null, S, C).ok, false); assert.strictEqual(D.offerCheck({ pay: 900 }, S, C).ok, false);
  assert.strictEqual(D.parseOffer('x'.repeat(100000)).pay, null, 'very long text is cut, not choked on');
});
