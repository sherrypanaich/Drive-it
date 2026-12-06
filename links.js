// links.js: Split it, Budget it, Home it and Drive it know where the others are, so each one can open the others.
// The same file is in all four apps. Set the addresses in the app's .env file (no slash at the end):
//
//   SPLIT_IT_URL=http://localhost:8080    BUDGET_IT_URL=http://localhost:8090    HOME_IT_URL=http://localhost:8100
//   DRIVE_IT_URL=http://localhost:8110
//
// Use the address people open (https://... when you have one). An app that isn't set isn't shown.
//
// Opening another app already signed in (the "hand-over"): an app that holds a linked-apps key for the other
// one (made by `apps link NAME`, see all-apps/ in Home it) asks it for a one-time address. That address works
// once, within a minute, and signs that browser in as the key's person, like a sign-in link from an email.
'use strict';
const crypto = require('crypto');

const FAMILY = [
  { id: 'split', name: 'Split it', env: 'SPLIT_IT_URL', what: 'Shared bills' },
  { id: 'budget', name: 'Budget it', env: 'BUDGET_IT_URL', what: 'Your money' },
  { id: 'home', name: 'Home it', env: 'HOME_IT_URL', what: 'Your day' },
  { id: 'drive', name: 'Drive it', env: 'DRIVE_IT_URL', what: 'Your car and deliveries' }
];
const TICKET_MS = 60e3;
const sha = s => crypto.createHash('sha256').update(String(s)).digest('hex');
const origin = v => { try { const u = new URL(String(v || '').trim()); return /^https?:$/.test(u.protocol) && !u.username && !u.password ? u.origin : ''; } catch { return ''; } };
const isLoopback = host => /^(localhost|127(\.\d+){3}|\[::1\])$/i.test(String(host || '').replace(/:\d+$/, ''));

module.exports = function links(here, env = process.env) {
  const apps = FAMILY.map(a => ({ id: a.id, name: a.name, what: a.what, url: a.id === here ? '' : origin(env[a.env]), here: a.id === here }));
  const others = apps.filter(a => !a.here && a.url);
  const byId = id => others.find(a => a.id === id) || null;

  // One-time hand-over addresses, kept in memory only (a restart forgets them, which is fine for a minute-long ticket)
  const tickets = new Map();
  function ticket(uid) {
    const now = Date.now();
    for (const [k, v] of tickets) if (v.exp < now) tickets.delete(k);
    if (tickets.size > 500) tickets.clear();
    const t = crypto.randomBytes(24).toString('base64url');
    tickets.set(sha(t), { uid, exp: now + TICKET_MS });
    return t;
  }
  function redeem(t) {
    const k = sha(t || ''), v = tickets.get(k);
    tickets.delete(k);
    return v && v.exp >= Date.now() ? v.uid : null;
  }

  return {
    here, others, byId, ticket, redeem, origin, isLoopback, FAMILY,
    // What the app switcher shows (GET /api/apps). Only when at least one other app is set.
    view: () => ({ here, apps: others.length ? apps.filter(a => a.here || a.url).map(a => ({ id: a.id, name: a.name, what: a.what, url: a.url, here: a.here })) : [] }),
    // The other apps may show this one inside themselves (Home it does, on the bedroom screen): add them to frame-ancestors
    frameAncestors: others.map(a => a.url).join(' '),
    frameSrc: others.map(a => a.url).join(' ')
  };
};
module.exports.FAMILY = FAMILY;
