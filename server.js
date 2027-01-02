#!/usr/bin/env node
// Drive it server. No dependencies, needs Node 22 or newer.
// Drive it keeps a gig driver's shifts, batches, car costs and kilometres, and turns them into a CRA logbook,
// real pay after gas and wear, and the numbers for tax time. Each person's records are theirs alone.
//
//   node server.js                 start the app (PORT, HOST, DATA_DIR env vars are optional)
//   node server.js add-user NAME   add someone (asks for a password); or send an invite link from the app
//   node server.js set-password NAME
//   node server.js list-users
//   node server.js remove-user NAME   (signs them out everywhere and deletes their records)
//   node server.js code-off NAME      turn off someone's sign-in code (they lost their phone)
//   node server.js backup FILE.zip    write a full backup (data, sign-ins, receipt photos) to a zip file (locked when BACKUP_PASSPHRASE is set)
//   node server.js restore FILE       put a backup back (.zip, .locked or a daily db .json), from a file on this computer
// These work while the app is running: the command hands the job to the running app.
'use strict';
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const readline = require('readline');
const zlib = require('zlib');
const net = require('net');
const push = require('./push');
// Phone notifications only go to public https addresses (push.js). PUSH_ALLOW names others to allow, split by commas.
const PUSH_ALLOW = (process.env.PUSH_ALLOW || '').split(',').map(x => { try { return new URL(x.trim()).origin; } catch { return ''; } }).filter(Boolean);
const D = require('./drive');
const { sessionKey, sessionGet, sessionDrop, migrateSessions, slideSession } = require('./accounts');

const VERSION = '2.0.0';
const STARTED = Date.now();

// Optional settings file next to this one: KEY=value per line (see drive-it.env.example).
try {
  for (const line of fs.readFileSync(path.join(__dirname, 'drive-it.env'), 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z_][A-Z0-9_]*)\s*=\s*(.*?)\s*$/);
    if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^(['"])(.*)\1$/, '$2');
  }
} catch (e) { if (e.code !== 'ENOENT') console.error('Couldn’t read drive-it.env:', e.message); }
const PORT = +process.env.PORT || 8110;
const HOST = process.env.HOST || '127.0.0.1';
const DATA_DIR = path.resolve(process.env.DATA_DIR || path.join(__dirname, 'data'));
const PUBLIC = path.join(__dirname, 'public');
const DB_FILE = path.join(DATA_DIR, 'db.json');
const USERS_FILE = path.join(DATA_DIR, 'users.json');
const BACKUP_DIR = path.join(DATA_DIR, 'backups');
const PHOTO_DIR = path.join(DATA_DIR, 'photos');
const freshPhotos = new Map();   // photo id -> who took it, until it is saved on a cost
const PUSH_FILE = path.join(DATA_DIR, 'push.json');
const PUSH_KEYS_FILE = path.join(DATA_DIR, 'push-keys.json');
const PUSH_CONTACT = process.env.PUSH_CONTACT || 'mailto:drive-it@example.com';
// A second place for backups that isn't this laptop's data folder: a USB drive, or a folder a sync app
// (Dropbox, Syncthing, Nextcloud...) sends elsewhere. The records go there every 6 hours (one file a day, 14 days kept),
// and each receipt photo is copied into its photos/ folder once. Keep these: the CRA can ask for six years of logbook.
const BACKUP_COPY_DIR = (process.env.BACKUP_COPY_DIR || '').trim() ? path.resolve(process.env.BACKUP_COPY_DIR.trim()) : null;
// With BACKUP_PASSPHRASE set, those copies (and downloads, if asked) are locked with it, the same way Split it and Budget it do.
const BACKUP_PASSPHRASE = process.env.BACKUP_PASSPHRASE || '';
const KEEP_COPIES = 14;
const KEEP_BACKUPS = 30;          // daily copies
const KEEP_WEEKLY = 52;           // Sunday copies, kept a year
const KEEP_RECENT = 12;           // the 6-hourly and at-start copies (about 3 days)
const SNAPSHOT_HOURS = 6;
// "Today" on the server. Every date the server works out (reminders, backup names) uses local time,
// which is the TZ setting (TZ=America/Toronto). Never new Date().toISOString().slice(0, 10): that is UTC.
const pad2 = n => String(n).padStart(2, '0');
const localDay = (d = new Date()) => `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
const localStamp = (d = new Date()) => `${localDay(d)}-${pad2(d.getHours())}${pad2(d.getMinutes())}`;
const serverZone = () => { try { return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'; } catch { return 'UTC'; } };
const SESSION_DAYS = 90;
const PHOTOS_PER_DAY = 40;        // per person
const PHOTO_KEEP_DELETED_DAYS = 7 * 365;   // receipts stay as long as the CRA can ask for them

fs.mkdirSync(BACKUP_DIR, { recursive: true });
fs.mkdirSync(PHOTO_DIR, { recursive: true });
// Uploads being restored and downloads being made sit here for a moment; anything left from a crash goes when the app starts.
const WORK_DIR = path.join(BACKUP_DIR, 'work');
fs.mkdirSync(WORK_DIR, { recursive: true, mode: 0o700 });
const workFile = kind => path.join(WORK_DIR, `${kind}-${process.pid}-${crypto.randomBytes(6).toString('hex')}.part`);

// ---------- storage: plain JSON files, written atomically ----------
// A missing file means a fresh start. A damaged one never does: we fall back to the newest good
// copy (users.json.bak, or the latest backup of db.json), and refuse to start if there is none,
// so a bad file can't quietly be replaced by an empty logbook. When that happens the owner is told
// (which copy, and when it was taken) until they dismiss it: see ownerAlerts().
const RECOVERED_FILE = path.join(DATA_DIR, 'recovered.json');
let recovered = []; try { recovered = JSON.parse(fs.readFileSync(RECOVERED_FILE, 'utf8')); if (!Array.isArray(recovered)) recovered = []; } catch {}
function load(file, empty, fallbacks = [], looksRight = () => true) {
  let text;
  try { text = fs.readFileSync(file, 'utf8'); } catch (e) { if (e.code === 'ENOENT') return empty; throw e; }
  let why;
  try { const data = JSON.parse(text); if (looksRight(data)) return data; why = 'it parses, but isn’t shaped like Drive it data'; } catch (e) { why = e.message; }
  console.error(`${path.basename(file)} is damaged (${why}).`);
  for (const fb of fallbacks) {
    try {
      const data = JSON.parse(fs.readFileSync(fb, 'utf8'));
      if (!looksRight(data)) continue;
      const copyAt = fs.statSync(fb).mtimeMs;
      const keep = file + '.damaged-' + Date.now();
      fs.renameSync(file, keep);
      fs.copyFileSync(fb, file);
      console.error(`Restored it from ${path.basename(fb)}. The damaged file was kept as ${path.basename(keep)}.`);
      recovered.push({ file: path.basename(file), from: path.basename(fb), copyAt, at: Date.now(), kept: path.basename(keep) });
      try { fs.writeFileSync(RECOVERED_FILE, JSON.stringify(recovered)); } catch {}
      return data;
    } catch {}
  }
  console.error(`No good copy found. Drive it won't start, so nothing gets overwritten. Fix or replace ${file}, then start it again.`);
  process.exit(1);
}
const isPlainObject = o => !!o && typeof o === 'object' && !Array.isArray(o);
// What a db.json has to look like before it may replace what's here. Strict for a restore, loose at start.
function dataProblem(d, strict = true) {
  if (!isPlainObject(d)) return 'it isn’t Drive it data';
  if (!isPlainObject(d.docs)) return 'it has no list of records (“docs”)';
  if (strict) for (const [k, v] of Object.entries(d.docs)) {
    if (!/^[A-Za-z0-9_\-.~:@+]+(\/[A-Za-z0-9_\-.~:@+]+)*$/.test(k) || k.split('/').length % 2) return `it has a record with an odd name (${k.slice(0, 60)})`;
    if (!isPlainObject(v)) return `the record ${k.slice(0, 60)} is empty or broken`;
  }
  return null;
}
function usersProblem(u) {
  if (!isPlainObject(u) || !isPlainObject(u.users)) return 'it has no list of people';
  for (const [id, x] of Object.entries(u.users)) if (!isPlainObject(x) || typeof x.name !== 'string') return `the person ${String(id).slice(0, 40)} is broken`;
  return null;
}
const newestBackups = () => { try { return fs.readdirSync(BACKUP_DIR).filter(f => /^db-(weekly-)?\d{4}-\d\d-\d\d(-\d{4})?\.json$/.test(f))
  .sort((a, b) => { const k = f => f.replace('weekly-', '').replace(/\.json$/, '').padEnd(18, '0'); return k(b).localeCompare(k(a)); })
  .map(f => path.join(BACKUP_DIR, f)); } catch { return []; } };
// A write that fails (the disk is full, the drive went read-only) never stops the app. It keeps serving what it has
// in memory, refuses new changes with a clear message (status 507), tries again, and the owner sees a warning.
const storage = { failing: {}, retryAt: 0 };   // file name -> { code, message, at, obj }
const diskMessage = e => e && (e.code === 'ENOSPC' || e.code === 'EDQUOT')
  ? 'The laptop’s disk is full, so this wasn’t saved. Nothing already saved is lost. Free some space on the laptop, then try again.'
  : `Drive it couldn’t write to its data folder${e && e.code ? ` (${e.code})` : ''}, so this wasn’t saved. Try again in a moment.`;
const diskError = e => { if (e && typeof e === 'object' && !e.storage) { e.storage = true; e.storageMessage = diskMessage(e); } return e; };
const save = (file, obj) => {
  const tmp = file + '.tmp', name = path.basename(file);
  try {
    const fd = fs.openSync(tmp, 'w', 0o600);   // readable by this computer's user only: sign-ins, emails and everyone's records
    try { fs.writeSync(fd, JSON.stringify(obj)); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
    fs.renameSync(tmp, file);   // on disk before it replaces the old file, so a power cut leaves one good copy
  } catch (e) {
    try { fs.unlinkSync(tmp); } catch {}
    diskError(e);
    if (!storage.failing[name]) console.error(`Couldn’t save ${name}:`, e.message);
    storage.failing[name] = { code: e.code || null, message: e.storageMessage, at: storage.failing[name]?.at || Date.now(), file, obj };
    throw e;
  }
  delete storage.failing[name];
};
// The reason writes are refused right now, or null. Tries the failed saves again (at most every 3 seconds) first.
function storageProblem() {
  if (!Object.keys(storage.failing).length) return null;
  if (Date.now() >= storage.retryAt) {
    storage.retryAt = Date.now() + 3e3;
    for (const [name, f] of Object.entries(storage.failing)) {
      if (name === 'db.json') { if (dbDirty) flushDb(); else delete storage.failing[name]; }
      else try { save(f.file, f.obj); } catch {}
    }
  }
  const f = Object.values(storage.failing)[0]; return f ? f.message : null;
}
let db = load(DB_FILE, { docs: {} }, newestBackups(), d => !dataProblem(d, false));          // { docs: { "shifts/abc": {...} } }
let users = load(USERS_FILE, { users: {}, sessions: {} }, [USERS_FILE + '.bak'], u => isPlainObject(u) && isPlainObject(u.users));
let pushes = load(PUSH_FILE, { subs: {}, remindedOn: null }, [PUSH_FILE + '.bak']);   // subs: { uid: [subscription, ...] }
// db.json is the big one, so quick bursts of writes are batched into one save a moment later.
// Records (shifts, batches, costs, trips, readings) are the exception: they're on disk before the phone hears "saved" (commitDb).
let dbTimer = null, dbDirty = false, dbRetry = null;
const flushDb = () => {   // -> true when what's in memory is on disk
  if (dbTimer) { clearTimeout(dbTimer); dbTimer = null; }
  if (!dbDirty) return true;
  try { save(DB_FILE, db); dbDirty = false; return true; }
  catch { if (!dbRetry) { dbRetry = setTimeout(() => { dbRetry = null; flushDb(); }, 30e3); dbRetry.unref?.(); } return false; }
};
const saveDb = () => { dbDirty = true; if (!dbTimer) dbTimer = setTimeout(flushDb, 600); };
const isMoneyPath = p => /^(shifts|batches|costs|trips|odo)\/[^/]+$/.test(String(p || ''));
// After a change to db: written now when it touches a record, a moment later otherwise. -> false when the disk refused it.
function commitDb(paths = []) {
  if (paths.some(isMoneyPath)) { dbDirty = true; return flushDb(); }
  saveDb(); return !storage.failing['db.json'];
}
const saveUsers = () => save(USERS_FILE, users);
const savePushes = () => save(PUSH_FILE, pushes);
if (migrateSessions(users)) saveUsers();   // sign-in tokens are kept hashed now; older files are converted once, nobody is signed out
// job pay saved before it carried its year (v1.3.1) is taken as this year's, from now on (stampJob)
for (const [k, d] of Object.entries(db.docs)) if (k.startsWith('settings/') && d && Number(d.jobIncome) > 0 && d.jobIncomeYear == null) { d.jobIncomeYear = +localDay().slice(0, 4); saveDb(); }
for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(sig, () => { flushDb(); dropLock(); process.exit(0); });
process.on('beforeExit', () => { flushDb(); });

// Look people up by id without ever landing on a built-in like "constructor" or "__proto__".
const userOf = id => typeof id === 'string' && Object.hasOwn(users.users, id) ? users.users[id] : undefined;
const subsOf = id => typeof id === 'string' && Object.hasOwn(pushes.subs, id) && Array.isArray(pushes.subs[id]) ? pushes.subs[id] : [];

// ---------- passwords ----------
const hashPw = (pw, salt = crypto.randomBytes(16).toString('hex')) =>
  ({ salt, hash: crypto.scryptSync(pw, salt, 64).toString('hex') });
const checkPw = (pw, u) => {
  if (!u.hash || !u.salt) return false;   // signs in with Google or email only
  const h = Buffer.from(crypto.scryptSync(pw, u.salt, 64).toString('hex'));
  const want = Buffer.from(u.hash);
  return h.length === want.length && crypto.timingSafeEqual(h, want);
};
const findUser = who => {   // by name, or by a checked email
  const x = String(who || '').trim().toLowerCase();
  if (!x) return undefined;
  return Object.entries(users.users).find(([, u]) => u.name.toLowerCase() === x)
    || Object.entries(users.users).find(([, u]) => u.emailVerified && u.email === x);
};
// Taking someone out: signs them out everywhere, turns off their phones, revokes assistants.
function removeUser(id) {
  const u = userOf(id); if (!u) return null;
  mcp.revoke(id);
  let n = 0;
  for (const [t, sess] of Object.entries(users.sessions)) if (sess.uid === id) { delete users.sessions[t]; n++; }
  delete users.users[id];
  users.former = users.former || {}; users.former[id] = users.former[id] || Date.now();
  saveUsers();
  const subs = subsOf(id).length;
  delete pushes.subs[id]; savePushes();
  for (const [res, uid] of listeners) if (uid === id) { try { res.end(); } catch {} listeners.delete(res); }
  return { sessions: n, subs };
}
const onlyOwner = id => userOf(id)?.owner && Object.values(users.users).filter(x => x.owner).length === 1 && Object.keys(users.users).length > 1;

// ---------- command line ----------
const ask = (q) => new Promise(res => {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  rl.question(q, a => { rl.close(); res(a); });
});
async function cli([cmd, ...rest]) {
  const name = rest.join(' ').trim();
  if (mcp.cli(cmd, name)) return;
  if (cmd === 'list-users') {
    for (const [id, u] of Object.entries(users.users)) console.log(`${u.name}${u.owner ? ' (owner)' : ''}  ${id}`);
    return;
  }
  if (cmd === 'backup') {
    const pass = BACKUP_PASSPHRASE, file = name || `drive-it-backup-${localDay()}.${pass ? 'locked' : 'zip'}`;
    try { writeBackup(file, { pass }); } catch (e) { return console.log(`Couldn’t write ${file}: ${e.storage ? e.storageMessage : e.message}`); }
    return console.log(`Wrote ${file} (${(fs.statSync(file).size / 1e6).toFixed(1)} MB)${pass ? ', locked with BACKUP_PASSPHRASE. Without it nobody can open it, you included' : ''}.`);
  }
  if (cmd === 'restore') {   // reads a file on this computer, so a big backup never has to go through the website
    if (!name || !fs.existsSync(name)) return console.log('Usage: node server.js restore FILE  (a .zip or .locked backup, or a daily db-....json)');
    const file = path.resolve(name), job = { cmd: 'restore', file, pass: '' };
    if (isLockedFile(file)) job.pass = BACKUP_PASSPHRASE || await ask('Passphrase for this backup: ');
    console.log(`Restoring ${path.basename(file)}…`);
    // A running app does it itself, so what it holds in memory can't be written back over the restore.
    const answer = await askServer(job, 30 * 60e3);
    if (answer && answer.text) return console.log(answer.text);
    if (answer) return console.log('The app is running but didn’t answer in time. It may still be restoring: look at the owner’s page in a minute.');
    return console.log(localCommand(job).text);
  }
  if (['link-home', 'unlink-home', 'link-budget', 'unlink-budget'].includes(cmd)) {   // the keys Drive it uses to ask Home it for the car's odometer and Budget it for pay (./apps link does this)
    const app = cmd.endsWith('home') ? 'Home it' : 'Budget it';
    if (!name) return console.log(`Usage: APP_URL=http://localhost:${app === 'Home it' ? 8100 : 8090} APP_KEY=... node server.js ${cmd} NAME`);
    const job = { cmd, name, url: process.env.APP_URL || '', key: process.env.APP_KEY || '' };
    // The key can come on standard input, so it never sits on a command line that other programs on the computer
    // could read (./apps link sends it that way). APP_KEY still works.
    if (cmd.startsWith('link') && /^https?:\/\//.test(job.url) && !job.key) job.key = (await ask(`${app} key (from "node server.js mcp-key NAME" in ${app}): `)).trim();
    if (cmd.startsWith('link') && (!/^https?:\/\//.test(job.url) || !job.key)) return console.log(`Set APP_URL (${app}’s address) and APP_KEY (a key from \`node server.js mcp-key NAME\` in ${app}), or type the key when asked.`);
    const answer = await askServer(job); if (answer && answer.text) return console.log(answer.text);
    const r = localCommand(job); flushDb(); return console.log(r.text);
  }
  if (!['add-user', 'set-password', 'remove-user', 'code-off'].includes(cmd)) return console.log('Commands: add-user NAME, set-password NAME, remove-user NAME, code-off NAME, list-users, backup FILE.zip, restore FILE, mcp-key NAME, mcp-revoke NAME, link-home NAME, unlink-home NAME, link-budget NAME, unlink-budget NAME');
  if (!name) return console.log(`Usage: node server.js ${cmd} NAME`);
  const found = findUser(name), job = { cmd, name };
  if (cmd === 'add-user' && found) return console.log(`${name} already exists. Use set-password to change it.`);
  if (cmd !== 'add-user' && !found) return console.log(`No user called ${name}.`);
  if (cmd === 'remove-user') {
    if (onlyOwner(found[0])) return console.log(`${found[1].name} is the owner. Make someone else the owner first, or remove the others.`);
    const ok = await ask(`Remove ${found[1].name}? They can’t sign in again, and their records are deleted. Type yes: `);
    if (ok.trim().toLowerCase() !== 'yes') return console.log('Nothing changed.');
  }
  if (cmd === 'add-user' || cmd === 'set-password') {
    job.password = await ask(`Password for ${name} (8+ characters): `);
    if (job.password.length < 8) return console.log('Too short, nothing saved.');
  }
  // A running app keeps sign-ins in memory and would write its own copy back over ours, so it does the job itself.
  const answer = await askServer(job);
  if (answer && answer.text) return console.log(answer.text);
  console.log(localCommand(job).text + (answer ? ' The app is running but didn’t answer, so restart it to pick this up.' : ''));
}
// What those commands do. Used here when the app is stopped, and by the running app when it is asked (see /api/local/cli).
function localCommand({ cmd, name, password, file, pass, url, key }) {
  if (cmd === 'restore') {
    try {
      const r = restoreFile(String(file || ''), String(pass || ''), { photosDir: path.join(path.dirname(String(file || '')), 'photos') });
      return { text: `Restored ${r.docs} records${r.users != null ? `, ${r.users} people` : ''} and ${r.photos} receipt photo${r.photos === 1 ? '' : 's'}. What was there before is kept in ${BACKUP_DIR} (before-restore-...).` };
    } catch (e) { return { text: `Nothing was restored. ${e.storage ? e.storageMessage : e.message}${e.locked && BACKUP_PASSPHRASE ? ' (BACKUP_PASSPHRASE was tried. To type another one: BACKUP_PASSPHRASE= node server.js restore FILE)' : ''}` }; }
  }
  const found = findUser(name || '');
  if (['link-home', 'unlink-home', 'link-budget', 'unlink-budget'].includes(cmd)) {
    if (!found) return { text: `No user called ${name}.` };
    const u = found[1], which = cmd.endsWith('home') ? 'home' : 'budget', app = which === 'home' ? 'Home it' : 'Budget it'; u.apps = u.apps || {};
    if (cmd.startsWith('unlink')) delete u.apps[which]; else u.apps[which] = { url: String(url).replace(/\/+$/, ''), key: vault.seal(String(key)) };
    carCache.delete(found[0]); saveUsers();
    return { text: cmd.startsWith('unlink') ? `${app} is no longer linked for ${u.name}.` : `${app} is linked for ${u.name}. ${which === 'home' ? 'Drive it can read the car’s odometer now.' : 'Pay from your delivery apps comes in from the bank now.'}` };
  }
  if (cmd === 'add-user') {
    if (found) return { text: `${name} already exists. Use set-password to change it.` };
    if (String(password || '').length < 8) return { text: 'Too short, nothing saved.' };
    const clean = String(name).trim().replace(/\s+/g, ' ').slice(0, 30);
    users.users['u_' + crypto.randomBytes(11).toString('hex')] = { name: clean, owner: !Object.keys(users.users).length, createdAt: Date.now(), ...hashPw(String(password)) };
    saveUsers(); accounts.ensureTags();
    return { text: `Added ${clean}. They can sign in now.` };
  }
  if (!found) return { text: `No user called ${name}.` };
  const [id, u] = found;
  if (cmd === 'set-password') {
    if (String(password || '').length < 8) return { text: 'Too short, nothing saved.' };
    Object.assign(u, hashPw(String(password)));
    const n = endSessions(id, { assistants: true });
    return { text: `New password saved for ${u.name}. Signed out ${n} session${n === 1 ? '' : 's'} and any AI assistant.` };
  }
  if (cmd === 'remove-user') {
    if (onlyOwner(id)) return { text: `${u.name} is the owner. Make someone else the owner first, or remove the others.` };
    const r = forgetPerson(id);
    return { text: `Removed ${u.name} and their ${r.removed} record${r.removed === 1 ? '' : 's'}.` };
  }
  if (cmd === 'code-off') return { text: accounts.codeOff(id) ? `Sign-in code turned off for ${u.name}. They can sign in with just their password and turn it on again.` : `${u.name} didn’t have a sign-in code on.` };
  return { text: 'Unknown command.' };
}
// The running app writes data/server.lock: where it listens and a secret only this computer's user can read.
const LOCK_FILE = path.join(DATA_DIR, 'server.lock');
let localToken = null;
function claimLock() {
  localToken = crypto.randomBytes(24).toString('hex');
  fs.writeFileSync(LOCK_FILE, JSON.stringify({ pid: process.pid, port: PORT, token: localToken }), { mode: 0o600 });
}
const dropLock = () => { try { if (JSON.parse(fs.readFileSync(LOCK_FILE, 'utf8')).pid === process.pid) fs.unlinkSync(LOCK_FILE); } catch {} };
async function askServer(job, wait = 8000) {   // -> the running app's answer, null when none is running, {} when it didn't answer
  let lock; try { lock = JSON.parse(fs.readFileSync(LOCK_FILE, 'utf8')); process.kill(lock.pid, 0); } catch { return null; }
  try {
    const r = await fetch(`http://127.0.0.1:${lock.port}/api/local/cli`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Local-Token': lock.token },
      body: JSON.stringify(job), signal: AbortSignal.timeout(wait) });
    return r.ok ? await r.json() : {};
  } catch { return {}; }
}
// ---------- sessions ----------
const unesc = v => { try { return decodeURIComponent(v); } catch { return v; } };   // another app's odd cookie must not break sign-in
const cookies = req => Object.fromEntries((req.headers.cookie || '').split(';')
  .map(c => c.trim().split('=')).filter(p => p[0]).map(([k, ...v]) => [k, unesc(v.join('='))]));
function sessionUid(req) {
  const s = sessionGet(users, cookies(req).di);
  if (!s || s.exp < Date.now() || !userOf(s.uid)) return null;
  return s.uid;
}
// A sign-in that is used keeps going: at most once a day it's pushed to SESSION_DAYS from now, and the cookie with it.
function keepSession(req, res) {
  const t = cookies(req).di, s = sessionGet(users, t);
  if (!s || !userOf(s.uid) || !slideSession(s, SESSION_DAYS)) return;
  try { saveUsers(); } catch { return; }   // a full disk mustn't turn the page into an error; it's saved with the next change
  setCookie(req, res, t, SESSION_DAYS * 86400);
}
const pruneSessions = () => { let n = 0; for (const [t, s] of Object.entries(users.sessions)) if (s.exp < Date.now() || !userOf(s.uid)) { delete users.sessions[t]; n++; } if (n) saveUsers(); };
const secure = req => req.headers['x-forwarded-proto'] === 'https' || req.socket.encrypted;
const setCookie = (req, res, val, maxAge) => res.setHeader('Set-Cookie',
  [...[].concat(res.getHeader('Set-Cookie') || []).filter(c => !String(c).startsWith('di=')),
    `di=${val}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${secure(req) ? '; Secure' : ''}`]);

// ---------- who is asking: the real address, also behind a proxy ----------
// Behind Docker, Traefik, Coolify or a Cloudflare tunnel every request reaches the app from the proxy's address,
// so the visitor's own address comes from the headers the proxy adds. Those are only believed when the request
// itself comes from a proxy we trust: by default this computer or a private/Docker network address.
// TRUSTED_PROXY (addresses or ranges, comma separated, e.g. 10.0.2.6,172.18.0.0/16) replaces that list; "none" never trusts them.
function ipBytes(a) {   // any written form of an address -> 16 bytes (IPv4 as ::ffff:a.b.c.d), or null
  a = String(a || '').trim().replace(/^\[([^\]]+)\](:\d+)?$/, '$1').replace(/%.*$/, '');
  const v4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})(:\d+)?$/.exec(a);
  if (v4) { const b = v4.slice(1, 5).map(Number); return b.some(x => x > 255) ? null : Buffer.from([0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 255, 255, ...b]); }
  if (!net.isIPv6(a)) return null;
  let tail = null;
  const m = /^(.*:)(\d+\.\d+\.\d+\.\d+)$/.exec(a);
  if (m) { tail = ipBytes(m[2]); if (!tail) return null; a = m[1] + '0:0'; }
  const [l, r] = a.split('::'), L = l ? l.split(':') : [], R = r === undefined ? null : r ? r.split(':') : [];
  const g = R === null ? L : [...L, ...Array(Math.max(0, 8 - L.length - R.length)).fill('0'), ...R];
  if (g.length !== 8) return null;
  const buf = Buffer.alloc(16); g.forEach((x, i) => buf.writeUInt16BE(parseInt(x, 16) || 0, i * 2));
  if (tail) tail.copy(buf, 12, 12);
  return buf;
}
function parseRange(s) {   // "10.0.0.0/8", "fc00::/7", "10.0.2.6" -> { b, bits }
  const [ip, n] = String(s).trim().split('/'), b = ipBytes(ip);
  if (!b) return null;
  const v4 = /^\d+\.\d+\.\d+\.\d+$/.test(ip.trim()), bits = n === undefined ? 128 : Number(n) + (v4 ? 96 : 0);
  return Number.isInteger(bits) && bits >= 0 && bits <= 128 ? { b, bits } : null;
}
const inRange = (b, { b: r, bits }) => { for (let i = 0; i < 16 && bits > 0; i++, bits -= 8) { const mask = bits >= 8 ? 255 : (0xff << (8 - bits)) & 255; if ((b[i] & mask) !== (r[i] & mask)) return false; } return true; };
const PRIVATE_NETS = ['127.0.0.0/8', '10.0.0.0/8', '172.16.0.0/12', '192.168.0.0/16', '::1/128', 'fc00::/7'];
function trustList(spec) {   // TRUSTED_PROXY -> ranges ([] for "none", the private networks when unset)
  spec = String(spec ?? '').trim();
  if (/^none$/i.test(spec)) return [];
  if (!spec) return PRIVATE_NETS.map(parseRange);
  return spec.split(',').map(x => x.trim()).filter(Boolean).map(x => { const r = parseRange(x); if (!r) console.error(`TRUSTED_PROXY: "${x}" isn’t an address or range, so it is left out.`); return r; }).filter(Boolean);
}
function makeClientIp(ranges) {
  const trusted = a => { const b = ipBytes(a); return !!b && ranges.some(r => inRange(b, r)); };
  return req => {
    const peer = req.socket.remoteAddress || '';
    if (!trusted(peer)) return peer;
    const cf = String(req.headers['cf-connecting-ip'] || '').trim();
    if (cf && ipBytes(cf)) return cf;
    // Each proxy adds the address it heard from on the right, so the first one from the right we don't trust is the visitor.
    const hops = String(req.headers['x-forwarded-for'] || '').split(',').map(x => x.trim()).filter(x => ipBytes(x));
    for (let i = hops.length - 1; i >= 0; i--) if (!trusted(hops[i])) return hops[i];
    return hops[0] || peer;   // everyone on the way is on a private network: the first one is the device itself
  };
}
const clientIp = makeClientIp(trustList(process.env.TRUSTED_PROXY));
// This computer or the home network (not the internet). Used by HANDOFF_FROM=local: with it set, the one-time sign-in
// another app can ask for (/api/handoff) is only given to an app asking from here, so a linked-apps key that leaked
// is no use from anywhere else. Leave it unset when your other apps reach this one through its public address.
const HOME_NETS = PRIVATE_NETS.concat(['169.254.0.0/16', 'fe80::/10']).map(parseRange);
const isHomeAddress = a => { const b = ipBytes(a); return !!b && HOME_NETS.some(r => inRange(b, r)); };
const HANDOFF_LOCAL = /^local$/i.test((process.env.HANDOFF_FROM || '').trim());
const LOOPBACK = ['127.0.0.0/8', '::1/128'].map(parseRange);
const FORWARD_HEADERS = ['x-forwarded-for', 'x-forwarded-host', 'x-real-ip', 'forwarded', 'cf-connecting-ip'];
// Straight from this computer, not passed on by a proxy or tunnel running on it.
const isLocalReq = req => { const b = ipBytes(req.socket.remoteAddress); return !!b && LOOPBACK.some(r => inRange(b, r)) && !FORWARD_HEADERS.some(k => req.headers[k] !== undefined); };

// Slow down password guessing: 5 misses per address, then a 15 minute wait.
const misses = new Map();
const recent = k => { const m = misses.get(k); return m && Date.now() - m.at < 15 * 60e3 ? m.n : 0; };
const bump = k => { misses.set(k, { n: recent(k) + 1, at: Date.now() }); if (misses.size > 5000) for (const [key, m] of misses) if (Date.now() - m.at > 15 * 60e3) misses.delete(key); };
const noteMiss = (req, uid) => { bump(clientIp(req)); if (uid) bump('acct:' + uid); };
// Only the address is ever locked out. Misses aimed at one account (from anywhere) slow that account down instead,
// so guessing from many addresses stays slow but nobody can keep someone else out by typing their name.
const tooManyTries = req => recent(clientIp(req)) >= 5 ? 'Too many tries. Wait 15 minutes.' : null;
const slowFor = uid => { const n = uid ? recent('acct:' + uid) : 0; return n < 10 ? 0 : Math.min(10e3, 1000 * 2 ** (n - 10)); };
const slowDown = uid => { const ms = slowFor(uid); return ms ? new Promise(r => setTimeout(r, ms)) : null; };
async function checkLogin(req, name, password) {   // returns the uid, or null (and counts the miss)
  const found = findUser(name || '');
  if (found && !tooManyTries(req)) { await slowDown(found[0]); if (checkPw(String(password || ''), found[1])) { misses.delete(clientIp(req)); return found[0]; } }
  noteMiss(req, found && found[0]);
  return null;
}

// ---------- where a request comes from ----------
// A page on another site must not be able to make a signed-in browser change things here. Writes to /api/ and
// the sign-in endpoints must come from this app's own pages when the browser says where they come from.
// Assistants (/mcp, /oauth/token, /oauth/register) use their own keys and are left alone; so are laptop scripts that say nothing.
const WRITE_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);
function fromElsewhere(req, p) {
  if (!WRITE_METHODS.has(req.method) || !(p.startsWith('/api/') || p.startsWith('/auth/') || p === '/oauth/authorize')) return false;
  let from = req.headers.origin;
  if (from === undefined && req.headers.referer) from = req.headers.referer;
  if (from === undefined) return false;
  let host; try { host = new URL(String(from)).host.toLowerCase(); } catch { return true; }   // "null" or junk
  if (!host) return true;
  const ok = [req.headers.host];
  if (clientIp(req) !== (req.socket.remoteAddress || '')) ok.push(String(req.headers['x-forwarded-host'] || '').split(',')[0]);   // through a trusted proxy
  try { if (process.env.PUBLIC_URL) ok.push(new URL(process.env.PUBLIC_URL).host); } catch {}
  return !ok.some(x => x && String(x).trim().toLowerCase() === host);
}

// ---------- access rules ----------
const segs = p => String(p || '').split('/').filter(Boolean);
const validPath = p => /^[A-Za-z0-9_\-.~:@+]+(\/[A-Za-z0-9_\-.~:@+]+)*$/.test(p) && !segs(p).some(s => s === '.' || s === '..');
// Everything in Drive it is private: each record carries `by`, the person it belongs to, and only they can see or
// change it. Settings live at settings/{your id}. Only these collections exist, so the data folder can't be used as a
// dumping ground.
const COLLECTIONS = new Set(['shifts', 'batches', 'costs', 'trips', 'odo', 'drives', 'pay', 'offers']);
function knownPath(p) {
  const s = segs(p);
  if (s[0] === 'settings') return s.length <= 2;
  return COLLECTIONS.has(s[0]) && s.length <= 2;
}
// doc: the document as it is (or was, for a delete). Leave it out to use what is stored now.
function canRead(uid, p, doc) {
  const s = segs(p);
  if (!knownPath(p)) return false;
  if (s[0] === 'settings') return s.length === 1 || s[1] === uid;
  if (s.length === 1) return true;   // a collection: the list shows only your own
  const d = doc === undefined ? db.docs[p] : doc;
  return d == null || d.by === uid;
}
function canWrite(uid, p, after) {
  if (!canRead(uid, p)) return false;
  if (after != null && segs(p)[0] !== 'settings' && after.by !== uid) return false;   // always saved under the person who saves it
  return true;
}

// ---------- what a record may hold, checked on every save ----------
// The page already keeps to these. Checking here too means nothing odd gets into the logbook by talking to the server directly.
// A real day on the calendar. February 30 used to pass: the date maths quietly reads it as March 2, so a trip or a cost
// saved on it was listed on a day that doesn't exist and counted in the wrong week.
const isDay = v => { if (typeof v !== 'string' || !/^\d{4}-\d\d-\d\d$/.test(v)) return false; const t = Date.parse(v + 'T12:00:00Z'); return !isNaN(t) && new Date(t).toISOString().slice(0, 10) === v; };
const isTime = v => Number.isFinite(v) && v > 1.5e12 && v < 4.2e12;   // 2017 to 2103
// A year that can be meant. 2062 or 0206 for 2026 is a slip of the finger (or an assistant's): the cost was saved and
// then counted in a tax year nobody will ever open.
const oddYear = v => +v.slice(0, 4) < 2020 || +v.slice(0, 4) > new Date().getFullYear() + 1 ? `The year ${v.slice(0, 4)} doesn’t look right. Check the date.` : '';
const within = (v, lo, hi) => Number.isFinite(v) && v >= lo && v <= hi;
const isCents = (v, hi) => Number.isSafeInteger(v) && v >= 0 && v <= hi;
const shortText = (v, n) => v == null || (typeof v === 'string' && v.length <= n);
const optional = (v, ok) => v == null || ok(v);
function recordProblem(uid, p, after) {   // -> what's wrong in plain words, or null
  if (after == null) return null;
  const s = segs(p);
  if (s[0] === 'settings') return null;   // size is checked below; D.settingsOf fills in anything missing or odd
  if (after.deletedAt != null && !isTime(after.deletedAt)) return 'That isn’t a time.';
  if (!shortText(after.note, 500)) return 'Keep the note under 500 characters.';
  switch (s[0]) {
    case 'shifts':
      if (!isTime(after.start)) return 'A shift needs the time it started.';
      if (after.end == null && !after.deletedAt && Object.entries(db.docs).some(([k, d]) => k.startsWith('shifts/') && k !== p && d && d.by === uid && d.end == null && !d.deletedAt)) return 'A shift is already running. End it first.';
      if (after.end != null && (!isTime(after.end) || after.end < after.start)) return 'A shift ends after it starts.';
      if (after.end != null && after.end - after.start > 24 * 3600e3) return 'A shift can’t be longer than 24 hours.';
      if (!optional(after.odoStart, v => within(v, 0, 2e6)) || !optional(after.odoEnd, v => within(v, 0, 2e6))) return 'An odometer reading is a number of km.';
      if (after.odoStart != null && after.odoEnd != null && after.odoEnd < after.odoStart) return 'The odometer at the end has to be more than at the start.';
      if (after.odoStart != null && after.odoEnd != null && after.odoEnd - after.odoStart > 2000) return 'That’s more than 2,000 km in one shift. Check the odometer readings.';
      if (!optional(after.commuteKm, v => within(v, 0, 2000))) return 'Getting there and home is a number of km.';
      if (!shortText(after.platform, 40)) return 'That app name is too long.';
      return null;
    case 'batches':
      if (after.shiftId != null) { const sh = typeof after.shiftId === 'string' && db.docs['shifts/' + after.shiftId]; if (!sh || sh.by !== uid) return 'That shift isn’t one of yours.'; }
      if (!isTime(after.at)) return 'A batch needs a time.';
      if (!isCents(after.pay ?? 0, 100000) || !isCents(after.tip ?? 0, 100000)) return 'Pay and tip are amounts under $1,000.';
      if (!optional(after.km, v => within(v, 0, 1000))) return 'A batch’s km is a number under 1,000.';
      if (!optional(after.minutes, v => within(v, 0, 1440))) return 'A batch’s minutes is a number under 1,440.';
      if (!optional(after.items, v => within(v, 0, 1000))) return 'Items is a number.';
      if (!shortText(after.store, 80)) return 'Keep the store name under 80 characters.';
      return null;
    case 'costs':
      if (!isDay(after.date)) return 'A cost needs a date.';
      if (oddYear(after.date) && (db.docs[p] == null || db.docs[p].date !== after.date)) return oddYear(after.date);
      if (!Object.hasOwn(D.KINDS, after.kind)) return 'Pick what the cost was for.';
      if (!isCents(after.amount, 10000000) || after.amount <= 0) return 'The amount has to be more than $0 and under $100,000.';
      if (!optional(after.litres, v => within(v, 0, 300))) return 'Litres is a number under 300.';
      if (!optional(after.odo, v => within(v, 0, 2e6))) return 'An odometer reading is a number of km.';
      if (!optional(after.pct, v => within(v, 0, 100))) return 'The business share is between 0 and 100%.';
      if (!optional(after.photo, v => typeof v === 'string' && /^[a-f0-9]{24}$/.test(v))) return 'That photo isn’t one of yours.';
      if (!shortText(after.place, 80)) return 'Keep the place under 80 characters.';
      if (!shortText(after.txn, 80)) return 'That bank charge id is too long.';
      return null;
    case 'trips':
      if (!isDay(after.date)) return 'A trip needs a date.';
      if (oddYear(after.date) && (db.docs[p] == null || db.docs[p].date !== after.date)) return oddYear(after.date);
      if (!within(after.km, 0.1, 2000)) return 'A trip is between 0.1 and 2,000 km.';
      if (!shortText(after.to, 120) || !shortText(after.reason, 120)) return 'Keep where and why under 120 characters.';
      if (!after.to || !after.reason) return 'The logbook needs where you went and why.';
      return null;
    case 'drives':   // a drive the phone noticed (joined and left the car's Bluetooth)
      if (!isTime(after.start)) return 'A drive needs the time it started.';
      if (after.end != null && (!isTime(after.end) || after.end < after.start)) return 'A drive ends after it starts.';
      if (!optional(after.odoStart, v => within(v, 0, 2e6)) || !optional(after.odoEnd, v => within(v, 0, 2e6))) return 'An odometer reading is a number of km.';
      if (after.odoStart != null && after.odoEnd != null && after.odoEnd < after.odoStart) return 'The odometer at the end has to be more than at the start.';
      if (!optional(after.km, v => within(v, 0, 2000))) return 'A drive is under 2,000 km.';
      if (after.kind != null && !['business', 'personal'].includes(after.kind)) return 'A drive is business or personal.';
      if (!optional(after.tripId, v => typeof v === 'string' && v.length <= 40)) return 'That trip isn’t one of yours.';
      if (!shortText(after.to, 120) || !shortText(after.reason, 120)) return 'Keep where and why under 120 characters.';
      if (after.joinPrev != null && typeof after.joinPrev !== 'boolean') return 'Joining drives is yes or no.';
      if (after.sortedAt != null && !isTime(after.sortedAt)) return 'That isn’t a time.';
      return null;
    case 'pay':   // pay from the app in one sum, like a weekly deposit
      if (!isDay(after.date)) return 'Pay needs a date.';
      if (oddYear(after.date) && (db.docs[p] == null || db.docs[p].date !== after.date)) return oddYear(after.date);
      if (!isCents(after.amount, 10000000) || after.amount <= 0) return 'The amount has to be more than $0 and under $100,000.';
      if (!optional(after.tips, v => isCents(v, 10000000) && v <= after.amount)) return 'Tips are part of the amount, so they can’t be more than it.';
      if (!shortText(after.platform, 40) || !shortText(after.note, 120) || !shortText(after.txn, 80)) return 'Keep the app name and note short.';
      return null;
    case 'offers':   // an offer checked before taking it (the phone's double tap, or Is it worth it?)
      if (!isTime(after.at)) return 'An offer needs a time.';
      if (!isCents(after.pay, 100000) || after.pay <= 0) return 'An offer’s pay is an amount under $1,000.';
      if (!within(after.km, 0, 1000) || !within(after.minutes, 0, 1440)) return 'An offer’s km and minutes are numbers.';
      if (!optional(after.items, v => within(v, 0, 1000)) || !optional(after.perHour, v => Number.isSafeInteger(v) && Math.abs(v) <= 1e7)) return 'Items and pay per hour are numbers.';
      if (!['good', 'ok', 'low'].includes(after.verdict)) return 'An offer is good, okay or low.';
      if (!shortText(after.app, 40)) return 'That app name is too long.';
      if (after.guessed != null && typeof after.guessed !== 'boolean') return 'Guessed is yes or no.';
      return null;
    case 'odo':
      if (!isTime(after.at)) return 'A reading needs a time.';
      if (!within(after.km, 0, 2e6)) return 'An odometer reading is a number of km.';
      if (!shortText(after.why, 30)) return 'Keep the label short.';
      return null;
  }
  return null;
}

// ---------- limits on what one person can store ----------
const MAX_DOC_BYTES = 64 * 1024;
const MAX_DOCS = +process.env.MAX_DOCS_PER_PERSON || 50000;   // per person, per collection
const parentOf = p => segs(p).slice(0, -1).join('/');
function docCount(uid, parent) {
  let n = 0; const prefix = parent + '/';
  for (const [k, d] of Object.entries(db.docs)) if (k.startsWith(prefix) && !k.slice(prefix.length).includes('/') && d != null && d.by === uid) n++;
  return n;
}

// Job pay in Settings is for one year (drive.js jobPay): it carries the year it was typed in. Typed again in a later
// year, the one it replaces is kept for its own year (pastJob), so last year's tax numbers don't change at tax time.
// From January to June the job pay being typed is often last year's (the T4 comes in February), so Settings asks which
// year it is for and sends jobFor. Last year's goes straight to pastJob and this year's job pay stays as it was: it used
// to be stamped with the new year, so last year's T4 counted as this year's pay and last year had none.
function stampJob(before, after, year = +localDay().slice(0, 4)) {
  const was = before || {}, job = v => Math.max(0, Math.round(Number(v) || 0));
  if (!after.pastJob && was.pastJob) after.pastJob = was.pastJob;
  const jobFor = after.jobFor; delete after.jobFor;
  if (+jobFor === year - 1) {
    after.pastJob = { ...(after.pastJob || {}), [year - 1]: job(after.jobIncome) };
    // the box keeps this year's job pay; when what it held was last year's (or had no year), it starts again at $0 for this year
    const keep = +was.jobIncomeYear === year;
    after.jobIncome = keep ? job(was.jobIncome) : 0; after.jobIncomeYear = year;
    return after;
  }
  if (job(after.jobIncome) === job(was.jobIncome)) { const y = was.jobIncomeYear ?? after.jobIncomeYear; if (y != null) after.jobIncomeYear = y; return after; }
  if (+was.jobIncomeYear && +was.jobIncomeYear < year && job(was.jobIncome) > 0) after.pastJob = { ...(after.pastJob || {}), [was.jobIncomeYear]: job(was.jobIncome) };
  after.jobIncomeYear = year;
  return after;
}

// ---------- every change from a phone comes through here ----------
// All or nothing: each change is checked (who may, what it holds, size) before any is saved.
function writeOps(uid, ops) {   // -> { status, body }
  const no = (status, error, extra) => ({ status, body: { error, ...(extra || {}) } });
  const sp = storageProblem();   // the laptop's disk is full (storage section)
  if (sp) return no(507, sp);
  if (!Array.isArray(ops) || !ops.length || ops.length > 200) return no(400, 'bad ops');
  const plan = [], staged = {}, counted = new Map();
  const cur = p => Object.hasOwn(staged, p) ? staged[p] : db.docs[p];
  for (const o of ops) {
    if (!o || !['set', 'update', 'delete'].includes(o.op)) return no(400, 'bad ops');
    if (!validPath(o.path) || segs(o.path).length !== 2) return no(400, 'bad path');
    if (o.op !== 'delete' && (typeof o.data !== 'object' || !o.data || Array.isArray(o.data))) return no(400, 'bad data');
    const before = cur(o.path);
    if (o.op === 'update' && before == null) return no(404, 'not found: ' + o.path);
    if (!canRead(uid, o.path, before)) return no(403, 'not allowed');
    let after = o.op === 'set' ? { ...o.data } : o.op === 'update' ? { ...before, ...o.data } : null;
    if (after && segs(o.path)[0] === 'settings') stampJob(before, after);
    if (after && segs(o.path)[0] !== 'settings') {
      if (before != null && o.data.by !== undefined && o.data.by !== before.by) return no(403, 'not allowed');
      after.by = uid;   // a new record is the saver's; an old one stays its owner's (checked just above)
    }
    if (!canWrite(uid, o.path, after)) return no(403, 'not allowed');
    if (after) {
      // a batch's shift may be one saved in this same change
      const sh = segs(o.path)[0] === 'batches' && after.shiftId ? cur('shifts/' + after.shiftId) : null;
      const saved = sh && !db.docs['shifts/' + after.shiftId] ? (db.docs['shifts/' + after.shiftId] = sh, true) : false;
      const wrong = recordProblem(uid, o.path, after);
      if (saved) delete db.docs['shifts/' + after.shiftId];
      if (wrong) return no(422, wrong);
      if (Buffer.byteLength(JSON.stringify(after)) > MAX_DOC_BYTES) return no(413, 'That’s too big to save. Try a shorter note.');
    }
    if (before == null && after != null) {
      const parent = parentOf(o.path), n = counted.has(parent) ? counted.get(parent) : docCount(uid, parent);
      if (n >= MAX_DOCS) return no(429, 'That’s more than one person can keep here. Tidy up some old ones first.');
      counted.set(parent, n + 1);
    }
    staged[o.path] = after;
    plan.push({ path: o.path, after });
  }
  const before = {};
  for (const x of plan) if (!Object.hasOwn(before, x.path)) before[x.path] = db.docs[x.path];
  for (const x of plan) { if (x.after == null) delete db.docs[x.path]; else db.docs[x.path] = x.after; }
  const paths = [...new Set(plan.map(x => x.path))];
  if (!commitDb(paths)) {
    for (const [p, d] of Object.entries(before)) { if (d === undefined) delete db.docs[p]; else db.docs[p] = d; }
    return no(507, storageProblem() || 'Couldn’t save to the laptop’s disk.');
  }
  broadcast(paths, null, before);
  return { status: 200, body: { ok: true } };
}

// ---------- live updates ----------
// Every open page keeps one event stream. A change carries the documents themselves,
// so phones patch them in place instead of downloading whole collections again.
const listeners = new Map(); // res -> uid
const streamToken = new Map(); // res -> the session it was opened with (its hashed key)
// Sign a person out: their sessions (all, or all but `keep`, a hashed session key), the live streams those sessions opened,
// and, when `assistants` is set, any AI assistant they connected. Used by reset, sign out everywhere and the owner tools.
function endSessions(uid, { keep = null, assistants = false } = {}) {
  let n = 0;
  for (const [t, s] of Object.entries(users.sessions)) if (s.uid === uid && t !== keep) { delete users.sessions[t]; n++; }
  saveUsers();
  for (const [res, who] of listeners) if (who === uid && streamToken.get(res) !== keep) { try { res.end(); } catch {} listeners.delete(res); streamToken.delete(res); }
  if (assistants) mcp.revoke(uid);
  return n;
}
function broadcast(paths, extra, before = {}) {
  for (const [res, uid] of listeners) {
    const visible = paths.filter(p => canRead(uid, p, db.docs[p] ?? before[p] ?? null) && (db.docs[p] ?? before[p]) !== undefined);
    if (!visible.length && !extra) continue;
    const docs = {}; for (const p of visible) docs[p] = db.docs[p] ?? null;
    res.write(`event: change\ndata: ${JSON.stringify({ paths: visible, docs, ...(extra || {}) })}\n\n`);
  }
}
const tellEveryone = (event, data) => { for (const res of listeners.keys()) res.write(`event: ${event}\ndata: ${JSON.stringify(data || {})}\n\n`); };

// ---------- backups ----------
// In data/backups: a copy of db.json every 6 hours and at every start (so each update starts with one), 12 kept;
// the first one of each day (30 kept); and one each Sunday (a year kept). Runs hourly. A failure (full disk) is
// caught, logged and shown to the owner; the app carries on.
let lastBackupAt = null, lastSnapshotAt = 0;
const backupState = { error: null, at: null };
try { const n = newestBackups()[0]; if (n) lastBackupAt = fs.statSync(n).mtimeMs; } catch {}
function backup(atStart) {
  try {
    if (!flushDb()) throw diskError(Object.assign(new Error('db.json couldn’t be saved'), { code: storage.failing['db.json']?.code }));
    if (!fs.existsSync(DB_FILE)) save(DB_FILE, db);   // a brand-new install: the first copy still has something to copy
    const now = new Date(), day = localDay(now);
    {
      const daily = path.join(BACKUP_DIR, `db-${day}.json`);
      if (!fs.existsSync(daily)) { fs.copyFileSync(DB_FILE, daily); lastBackupAt = Date.now(); }
      const weekly = path.join(BACKUP_DIR, `db-weekly-${day}.json`);
      if (now.getDay() === 0 && !fs.existsSync(weekly)) fs.copyFileSync(DB_FILE, weekly);
      if (atStart || Date.now() - lastSnapshotAt >= SNAPSHOT_HOURS * 3600e3) {
        lastSnapshotAt = Date.now();
        const recent = fs.readdirSync(BACKUP_DIR).filter(f => /^db-\d{4}-\d\d-\d\d-\d{4}\.json$/.test(f)).sort().pop();
        const same = recent && fs.readFileSync(path.join(BACKUP_DIR, recent)).equals(fs.readFileSync(DB_FILE));   // nothing changed since: no new copy
        if (!same) fs.copyFileSync(DB_FILE, path.join(BACKUP_DIR, `db-${localStamp(now)}.json`));
        lastBackupAt = Date.now();
      }
    }
    const trim = (re, keep) => { const old = fs.readdirSync(BACKUP_DIR).filter(f => re.test(f)).sort();
      for (const f of old.slice(0, Math.max(0, old.length - keep))) fs.unlinkSync(path.join(BACKUP_DIR, f)); };
    trim(/^db-\d{4}-\d\d-\d\d\.json$/, KEEP_BACKUPS);
    trim(/^db-weekly-\d{4}-\d\d-\d\d\.json$/, KEEP_WEEKLY);
    trim(/^db-\d{4}-\d\d-\d\d-\d{4}\.json$/, KEEP_RECENT);
    for (const f of [USERS_FILE, PUSH_FILE]) try { JSON.parse(fs.readFileSync(f, 'utf8')); fs.copyFileSync(f, f + '.bak'); } catch {}
    pruneSessions();
    prunePhotos();
    backupState.error = null; backupState.at = Date.now();
  } catch (e) {
    diskError(e);
    backupState.error = e.code === 'ENOSPC' || e.code === 'EDQUOT' ? 'The laptop’s disk is full, so no backup could be made.' : `The backup didn’t work: ${e.message}`;
    console.error('Backup:', e.message);
  }
  copyOut(false, atStart);
}
// The copy that survives this laptop's disk, in BACKUP_COPY_DIR: today's records (db.json, users.json, oauth.json) in one
// file, refreshed every 6 hours, 14 days kept; and photos/, where each receipt photo is copied once, the first time it's seen.
// With BACKUP_PASSPHRASE the day's file is a .locked one, and so is each photo.
const copyState = { at: null, error: null };
const copyRe = /^drive-it-backup-\d{4}-\d\d-\d\d\.(zip|locked)$/;
const copyName = day => `drive-it-backup-${day}.${BACKUP_PASSPHRASE ? 'locked' : 'zip'}`;
function copyOut(force, atStart) {
  if (!BACKUP_COPY_DIR) return null;
  try {
    const mine = () => fs.readdirSync(BACKUP_COPY_DIR).filter(f => copyRe.test(f)).sort();
    const file = path.join(BACKUP_COPY_DIR, copyName(localDay()));
    const age = fs.existsSync(file) ? Date.now() - fs.statSync(file).mtimeMs : Infinity;
    // hourly, the copy is only made when today's is missing or 6 hours old, or the last try failed (a drive unplugged)
    if (!force && !atStart && age < SNAPSHOT_HOURS * 3600e3 && !copyState.error) return copyState;
    fs.mkdirSync(BACKUP_COPY_DIR, { recursive: true });
    const key = BACKUP_PASSPHRASE ? lockSession(BACKUP_PASSPHRASE) : null;   // one slow key per run, for the file and every photo
    writeBackup(file, { photos: false, pass: BACKUP_PASSPHRASE, key });
    copyPhotosOut(key);
    const all = mine(); for (const f of all.slice(0, Math.max(0, all.length - KEEP_COPIES))) fs.unlinkSync(path.join(BACKUP_COPY_DIR, f));
    copyState.at = fs.statSync(path.join(BACKUP_COPY_DIR, mine().pop())).mtimeMs; copyState.error = null;
  } catch (e) {
    copyState.error = e.code === 'ENOENT' || e.code === 'EACCES' || e.code === 'EROFS' ? `Can’t write to ${BACKUP_COPY_DIR}. Is the drive plugged in?`
      : e.code === 'ENOSPC' || e.code === 'EDQUOT' ? `The backup drive (${BACKUP_COPY_DIR}) is full.` : e.message;
    console.error('Backup copy:', e.message);
  }
  return copyState;
}
// Receipt photos never change (a new photo gets a new name), so each goes to the copy folder once.
function copyPhotosOut(key) {
  const dir = path.join(BACKUP_COPY_DIR, 'photos'); fs.mkdirSync(dir, { recursive: true });
  for (const f of fs.readdirSync(PHOTO_DIR)) {
    if (!/^[a-f0-9]{24}\.jpg$/.test(f)) continue;
    const plain = path.join(dir, f), locked = plain + '.locked';
    if (key) {
      if (fs.existsSync(locked)) continue;
      const tmp = locked + '.part'; fs.writeFileSync(tmp, lockBuf(fs.readFileSync(path.join(PHOTO_DIR, f)), key), { mode: 0o600 }); fs.renameSync(tmp, locked);
      try { fs.unlinkSync(plain); } catch {}   // a passphrase was set later: the unlocked copy goes once the locked one is there
    } else if (!fs.existsSync(plain) && !fs.existsSync(locked)) {
      const tmp = plain + '.part'; fs.copyFileSync(path.join(PHOTO_DIR, f), tmp); fs.renameSync(tmp, plain);
    }
  }
}
const backupList = () => fs.readdirSync(BACKUP_DIR).filter(f => /^db-(weekly-)?\d{4}-\d\d-\d\d(-\d{4})?\.json$/.test(f))
  .sort((a, b) => { const k = f => f.replace('weekly-', '').replace(/\.json$/, '').padEnd(18, '0'); return k(b).localeCompare(k(a)); })
  .map(f => { const st = fs.statSync(path.join(BACKUP_DIR, f)); return { file: f, bytes: st.size, at: st.mtimeMs }; });
// How full the data folder's disk is, and what the owner should hear about now (shown on their page and as a banner).
const diskUse = () => { try { const st = fs.statfsSync(DATA_DIR), total = st.blocks * st.bsize, free = st.bavail * st.bsize; return { free, total, used: total ? 1 - free / total : 0 }; } catch { return null; } };
const whenText = t => new Date(t).toLocaleString('en-CA', { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
function ownerAlerts() {
  const out = [], sp = storageProblem(), d = diskUse();
  if (sp) out.push({ kind: 'disk', text: `Changes can’t be saved right now. ${sp}` });
  else if (d && d.used >= 0.9) out.push({ kind: 'disk', text: `The laptop’s disk is ${Math.round(d.used * 100)}% full (${(d.free / 1e9).toFixed(1)} GB left). When it’s full, Drive it can’t save anything new. Free some space soon.` });
  for (const r of recovered) out.push({ kind: 'recovered', dismiss: true, text: `${r.file} was damaged when Drive it started on ${whenText(r.at)}, so it was put back from the copy ${r.from}, taken ${whenText(r.copyAt)}. Anything added after that copy is missing: check recent shifts and costs and add them again. The damaged file was kept as ${r.kept}.` });
  if (backupState.error) out.push({ kind: 'backup', text: backupState.error });
  return out;
}
// Receipt photos stay as long as their cost does. Once a cost has been deleted for seven years, its photo goes too.
function prunePhotos() {
  const cutoff = Date.now() - PHOTO_KEEP_DELETED_DAYS * 864e5; let n = 0;
  for (const [k, e] of Object.entries(db.docs)) {
    if (!e || !e.photo || !e.deletedAt || e.deletedAt > cutoff || segs(k)[0] !== 'costs') continue;
    try { fs.unlinkSync(path.join(PHOTO_DIR, e.photo + '.jpg')); } catch {}
    db.docs[k] = { ...e, photo: null }; n++;
  }
  if (n) saveDb();
}

// ---------- zip files (store only, no compression library needed) ----------
const CRC_TABLE = (() => { const t = new Int32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; t[n] = c; } return t; })();
const crc32 = buf => { let c = -1; for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xFF] ^ (c >>> 8); return (c ^ -1) >>> 0; };
// Writes a zip one entry at a time into a sink ({ write(buf), end() }), so a backup never sits whole in memory:
// only one file (one photo) at a time. Store only. Plain zip, so it stops at 4 GB and 65535 files.
function zipStream(sink) {
  const central = []; let off = 0, count = 0;
  const d = new Date(), dosTime = (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1), dosDate = ((d.getFullYear() - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate();
  return {
    add(name, data) {
      const n = Buffer.from(name, 'utf8'), crc = crc32(data);
      if (off + 30 + n.length + data.length > 0xFFFFFFFF || count >= 0xFFFF) throw new Error('The backup is bigger than a zip can hold (4 GB). Copy the data folder by hand instead.');
      const local = Buffer.alloc(30); local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(20, 4); local.writeUInt16LE(0x800, 6); local.writeUInt16LE(0, 8);
      local.writeUInt16LE(dosTime, 10); local.writeUInt16LE(dosDate, 12); local.writeUInt32LE(crc, 14); local.writeUInt32LE(data.length, 18); local.writeUInt32LE(data.length, 22); local.writeUInt16LE(n.length, 26); local.writeUInt16LE(0, 28);
      const c = Buffer.alloc(46); c.writeUInt32LE(0x02014b50, 0); c.writeUInt16LE(20, 4); c.writeUInt16LE(20, 6); c.writeUInt16LE(0x800, 8); c.writeUInt16LE(0, 10);
      c.writeUInt16LE(dosTime, 12); c.writeUInt16LE(dosDate, 14); c.writeUInt32LE(crc, 16); c.writeUInt32LE(data.length, 20); c.writeUInt32LE(data.length, 24); c.writeUInt16LE(n.length, 28);
      c.writeUInt16LE(0, 30); c.writeUInt16LE(0, 32); c.writeUInt16LE(0, 34); c.writeUInt16LE(0, 36); c.writeUInt32LE(0, 38); c.writeUInt32LE(off, 42);
      sink.write(local); sink.write(n); sink.write(data); central.push(c, n); off += local.length + n.length + data.length; count++;
    },
    end() {
      const cd = Buffer.concat(central), end = Buffer.alloc(22);
      end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(0, 4); end.writeUInt16LE(0, 6); end.writeUInt16LE(count, 8); end.writeUInt16LE(count, 10); end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(off, 16); end.writeUInt16LE(0, 20);
      sink.write(cd); sink.write(end); sink.end();
    },
  };
}
function zipWrite(entries) {   // entries: [{name, data: Buffer}] -> the zip in memory (small things and the tests)
  const parts = [], z = zipStream({ write: b => parts.push(b), end() {} });
  for (const { name, data } of entries) z.add(name, data);
  z.end(); return Buffer.concat(parts);
}
function zipRead(buf) {   // -> { name: Buffer }, understands stored and deflated entries
  let i = buf.length - 22; while (i >= 0 && buf.readUInt32LE(i) !== 0x06054b50) i--;
  if (i < 0) throw new Error('not a zip file');
  const count = buf.readUInt16LE(i + 10); let p = buf.readUInt32LE(i + 16); const out = {};
  for (let k = 0; k < count; k++) {
    if (buf.readUInt32LE(p) !== 0x02014b50) throw new Error('bad zip');
    const method = buf.readUInt16LE(p + 10), csize = buf.readUInt32LE(p + 20), nlen = buf.readUInt16LE(p + 28), xlen = buf.readUInt16LE(p + 30), clen = buf.readUInt16LE(p + 32), lo = buf.readUInt32LE(p + 42);
    const name = buf.slice(p + 46, p + 46 + nlen).toString('utf8');
    const ln = buf.readUInt16LE(lo + 26), lx = buf.readUInt16LE(lo + 28), start = lo + 30 + ln + lx, raw = buf.slice(start, start + csize);
    if (!name.endsWith('/')) out[name] = method === 8 ? zlib.inflateRawSync(raw) : method === 0 ? raw : (() => { throw new Error('unsupported zip entry ' + name); })();
    p += 46 + nlen + xlen + clen;
  }
  return out;
}
// ---------- locked backups ----------
// The same layout Budget it uses: a 6-byte mark, 16 bytes of salt, a 12-byte nonce, a 16-byte seal, then the zip encrypted
// with AES-256-GCM. The key comes from the passphrase through scrypt, so guessing is slow. Drive it's mark is DIBK1,
// Budget it's is BIBK1, so a backup of one app put into the other gets a plain answer.
const LOCK_MAGIC = Buffer.from('DIBK1\n'), BUDGET_MAGIC = Buffer.from('BIBK1\n'), SPLIT_MAGIC = Buffer.from('SIBK1\n'), LOCK_HEAD = 6 + 16 + 12 + 16;
const lockKey = (pass, salt) => crypto.scryptSync(String(pass), salt, 32, { N: 1 << 15, r: 8, p: 1, maxmem: 96 * 1024 * 1024 });
const lockSession = pass => { const salt = crypto.randomBytes(16); return { salt, key: lockKey(pass, salt) }; };
const lockedError = msg => Object.assign(new Error(msg), { locked: true });
function lockBuf(buf, k) {   // k: a lockSession
  const iv = crypto.randomBytes(12), c = crypto.createCipheriv('aes-256-gcm', k.key, iv);
  const enc = Buffer.concat([c.update(buf), c.final()]);
  return Buffer.concat([LOCK_MAGIC, k.salt, iv, c.getAuthTag(), enc]);
}
const isLocked = buf => buf.length > LOCK_HEAD && buf.subarray(0, 6).equals(LOCK_MAGIC);
function unlockBuf(buf, pass, keys = new Map()) {   // keys: salt -> key, so files locked in one run cost one scrypt
  if (!pass) throw lockedError('This backup is locked. Enter its passphrase.');
  const salt = buf.subarray(6, 22), id = salt.toString('hex');
  if (!keys.has(id)) keys.set(id, lockKey(pass, salt));
  const d = crypto.createDecipheriv('aes-256-gcm', keys.get(id), buf.subarray(22, 34)); d.setAuthTag(buf.subarray(34, 50));
  try { return Buffer.concat([d.update(buf.subarray(LOCK_HEAD)), d.final()]); } catch { throw lockedError('That passphrase doesn’t open this backup.'); }
}
const readAt = (fd, len, pos) => { const b = Buffer.alloc(len); let got = 0; while (got < len) { const n = fs.readSync(fd, b, got, len - got, pos + got); if (!n) break; got += n; } return got === len ? b : b.subarray(0, got); };
const fileHead = (file, n) => { const fd = fs.openSync(file, 'r'); try { return readAt(fd, n, 0); } finally { fs.closeSync(fd); } };
const isLockedFile = file => { try { return fileHead(file, 6).equals(LOCK_MAGIC); } catch { return false; } };
// Where a backup is written: straight to a file, locked on the way when there's a passphrase. The seal is only known
// at the end, so its place in the header is filled in last.
function fileSink(file, pass, k) {
  const fd = fs.openSync(file, 'w', 0o600);
  const raw = buf => { let o = 0; while (o < buf.length) o += fs.writeSync(fd, buf, o, buf.length - o); };
  let cipher = null;
  if (pass) { k = k || lockSession(pass); const iv = crypto.randomBytes(12); cipher = crypto.createCipheriv('aes-256-gcm', k.key, iv); raw(Buffer.concat([LOCK_MAGIC, k.salt, iv, Buffer.alloc(16)])); }
  return {
    write(buf) { const b = cipher ? cipher.update(buf) : buf; if (b.length) raw(b); },
    end() { if (cipher) { const f = cipher.final(); if (f.length) raw(f); fs.writeSync(fd, cipher.getAuthTag(), 0, 16, 34); } fs.fsyncSync(fd); fs.closeSync(fd); },
    abort() { try { fs.closeSync(fd); } catch {} try { fs.unlinkSync(file); } catch {} },
  };
}
// What a backup holds. Left out on purpose: sign-ins (sessions) and open invite links, which could be used to get in,
// one-time assistant sign-in codes, and phone notification subscriptions and their sending key (phones turn
// notifications on again after a move). A restore keeps the ones this laptop has now.
const BACKUP_FILES = ['db.json', 'users.json', 'oauth.json'];
function backupBytes(name) {
  const fp = path.join(DATA_DIR, name); if (!fs.existsSync(fp)) return null;
  const buf = fs.readFileSync(fp);
  try {
    if (name === 'users.json') { const u = JSON.parse(buf.toString('utf8')); u.sessions = {}; delete u.invites; return Buffer.from(JSON.stringify(u)); }
    if (name === 'oauth.json') { const o = JSON.parse(buf.toString('utf8')); if (o && o.codes) o.codes = {}; return Buffer.from(JSON.stringify(o)); }
  } catch {}
  return buf;
}
// A full backup written to a file as it's made (photos one at a time), then put in place. Throws on a full disk.
function writeBackup(file, { photos = true, pass = '', key = null } = {}) {
  if (!flushDb()) throw diskError(Object.assign(new Error('db.json couldn’t be saved'), { code: storage.failing['db.json']?.code }));
  if (!fs.existsSync(DB_FILE)) save(DB_FILE, db);   // a brand-new install: a backup still holds a (nearly empty) records file
  const tmp = file + '.part', sink = fileSink(tmp, pass, key);
  try {
    const z = zipStream(sink);
    for (const f of BACKUP_FILES) { const b = backupBytes(f); if (b) z.add(f, b); }
    let n = 0;
    if (photos) for (const f of fs.readdirSync(PHOTO_DIR)) if (/^[a-f0-9]{24}\.jpg$/.test(f)) { z.add('photos/' + f, fs.readFileSync(path.join(PHOTO_DIR, f))); n++; }
    z.add('README.txt', Buffer.from(`Drive it backup, ${new Date().toString()}\n`
      + (photos ? '' : 'Receipt photos are not in this file: they are in the photos folder next to it, each copied once.\n')
      + 'To restore: on the laptop, run  node server.js restore THIS-FILE  (it finds the photos folder next to it by itself),\n'
      + 'or in the app: tap your picture, People, backups and health, Restore a backup.\n'
      + 'Sign-ins are not in a backup, so after a restore on a new laptop everyone signs in again with their password.\n'));
    z.end();
    fs.renameSync(tmp, file);
    return { photos: n };
  } catch (e) { sink.abort(); throw diskError(e); }
}

// ---------- restoring ----------
// Reads a zip from a file without loading all of it: the list first, then one entry at a time.
function zipOpen(fd) {
  const size = fs.fstatSync(fd).size, tailLen = Math.min(size, 22 + 65535), tail = readAt(fd, tailLen, size - tailLen);
  let i = tail.length - 22; while (i >= 0 && tail.readUInt32LE(i) !== 0x06054b50) i--;
  if (i < 0) throw new Error('That file isn’t a Drive it backup (it isn’t a zip).');
  const count = tail.readUInt16LE(i + 10), cdSize = tail.readUInt32LE(i + 12), cdOff = tail.readUInt32LE(i + 16);
  if (cdOff + cdSize > size) throw new Error('That backup is cut short or damaged.');
  const cd = readAt(fd, cdSize, cdOff), entries = new Map(); let p = 0;
  for (let k = 0; k < count; k++) {
    if (p + 46 > cd.length || cd.readUInt32LE(p) !== 0x02014b50) throw new Error('That backup is damaged.');
    const method = cd.readUInt16LE(p + 10), csize = cd.readUInt32LE(p + 20), nlen = cd.readUInt16LE(p + 28), xlen = cd.readUInt16LE(p + 30), clen = cd.readUInt16LE(p + 32), lo = cd.readUInt32LE(p + 42);
    const name = cd.subarray(p + 46, p + 46 + nlen).toString('utf8');
    if (!name.endsWith('/')) entries.set(name, { method, csize, lo });
    p += 46 + nlen + xlen + clen;
  }
  const read = name => {
    const e = entries.get(name); if (!e) return null;
    const h = readAt(fd, 30, e.lo); if (h.length < 30 || h.readUInt32LE(0) !== 0x04034b50) throw new Error('That backup is damaged.');
    const raw = readAt(fd, e.csize, e.lo + 30 + h.readUInt16LE(26) + h.readUInt16LE(28));
    if (e.method === 8) return zlib.inflateRawSync(raw);
    if (e.method === 0) return raw;
    throw new Error('That zip uses a kind of compression this can’t read.');
  };
  return { names: [...entries.keys()], read };
}
// A locked file, unlocked into a work file a piece at a time. Nothing is used unless the seal checks out at the end.
function unlockFile(src, pass, dest) {
  const fd = fs.openSync(src, 'r');
  try {
    const head = readAt(fd, LOCK_HEAD, 0);
    if (!pass) throw lockedError('This backup is locked. Enter its passphrase.');
    const d = crypto.createDecipheriv('aes-256-gcm', lockKey(pass, head.subarray(6, 22)), head.subarray(22, 34)); d.setAuthTag(head.subarray(34, 50));
    const out = fs.openSync(dest, 'w', 0o600);
    try {
      const write = b => { let o = 0; while (o < b.length) o += fs.writeSync(out, b, o, b.length - o); };
      for (let pos = LOCK_HEAD; ;) { const chunk = readAt(fd, 1 << 20, pos); if (!chunk.length) break; write(d.update(chunk)); pos += chunk.length; }
      try { write(d.final()); } catch { throw lockedError('That passphrase doesn’t open this backup.'); }
    } finally { fs.closeSync(out); }
  } finally { fs.closeSync(fd); }
}
// Put a backup back: a full zip, a locked one, or a plain db.json (one of the daily copies). Everything is read and
// checked first, and what is here now is kept in data/backups (before-restore-...), so a restore can itself be undone.
// photosDir: a folder of photos to bring back too (the photos/ folder next to a copy off the laptop).
function restoreFile(file, pass = '', { photosDir = null } = {}) {
  let src = file, tmp = null, fd = null;
  try {
    const head = fileHead(file, 8);
    if (head.subarray(0, 6).equals(BUDGET_MAGIC)) throw new Error('That’s a Budget it backup, not a Drive it one.');
    if (head.subarray(0, 6).equals(SPLIT_MAGIC)) throw new Error('That’s a Split it backup, not a Drive it one.');
    if (head.subarray(0, 6).equals(LOCK_MAGIC)) { if (!pass) throw lockedError('This backup is locked. Enter its passphrase.'); tmp = workFile('unlocked'); unlockFile(file, pass, tmp); src = tmp; }
    const got = {};
    const parse = (name, buf) => { try { return JSON.parse(buf.toString('utf8').replace(/^﻿/, '')); } catch { throw new Error(`${name} in that backup is damaged, so nothing was changed.`); } };
    let zip = null;
    if (/^\s*[{[]/.test(fileHead(src, 8).toString('utf8').replace(/^﻿/, ''))) got.db = parse('That file', fs.readFileSync(src));   // a plain db.json
    else {
      fd = fs.openSync(src, 'r'); zip = zipOpen(fd);
      const d = zip.read('db.json'); if (!d) throw new Error('That backup has no db.json in it, so nothing was changed.');
      got.db = parse('db.json', d);
      const u = zip.read('users.json'); if (u) got.users = parse('users.json', u);
      const o = zip.read('oauth.json'); if (o) { parse('oauth.json', o); got.oauth = o; }
      const pk = zip.read('push-keys.json'); if (pk) try { const k = JSON.parse(pk.toString('utf8')); if (k.publicKey && k.privateJwk) got.pushKeys = pk; } catch {}
      const pj = zip.read('push.json'); if (pj) try { const x = JSON.parse(pj.toString('utf8')); if (isPlainObject(x)) got.push = x; } catch {}
    }
    const bad = dataProblem(got.db); if (bad) throw new Error(`That can’t be restored: ${bad}. Nothing was changed.`);
    const badU = got.users && usersProblem(got.users); if (badU) throw new Error(`That can’t be restored: in users.json ${badU}. Nothing was changed.`);
    // keep what we have first (if the disk is full this fails here, before anything is replaced)
    if (!flushDb()) throw diskError(Object.assign(new Error('db.json couldn’t be saved'), { code: storage.failing['db.json']?.code }));
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    try { for (const f of ['db.json', 'users.json', 'push.json', 'oauth.json']) { const fp = path.join(DATA_DIR, f); if (fs.existsSync(fp)) fs.copyFileSync(fp, path.join(BACKUP_DIR, `before-restore-${stamp}-${f}`)); } }
    catch (e) { throw diskError(e); }
    const was = db; db = got.db; dbDirty = true;
    if (!flushDb()) { db = was; dbDirty = false; throw diskError(Object.assign(new Error('db.json couldn’t be saved'), { code: storage.failing['db.json']?.code })); }
    // Sign-ins and open invites are not in a backup: the ones here now keep working if that person is still there.
    if (got.users) { const now = users; users = got.users; users.sessions = {}; users.sessionsHashed = true;
      for (const [t, s] of Object.entries(now.sessions || {})) if (userOf(s.uid)) users.sessions[t] = s;
      if (!users.invites && now.invites) users.invites = now.invites;
      saveUsers(); }
    if (got.pushKeys) { fs.writeFileSync(PUSH_KEYS_FILE, got.pushKeys, { mode: 0o600 }); pushKeys = push.loadKeys(PUSH_KEYS_FILE); }
    if (got.push) { pushes = { subs: {}, ...got.push }; savePushes(); }
    // Assistant sign-ins work like the people's: the ones this laptop has now stay as they are, so an assistant that was
    // disconnected since the backup (or after a password reset) isn't let back in. A laptop with none takes the backup's.
    if (got.oauth) {
      const fp = path.join(DATA_DIR, 'oauth.json'); let cur = null, o = got.oauth;
      try { cur = JSON.parse(fs.readFileSync(fp, 'utf8')); } catch {}
      if (isPlainObject(cur) && isPlainObject(cur.tokens) && Object.keys(cur.tokens).length) {
        const b = JSON.parse(o.toString('utf8')) || {};
        o = Buffer.from(JSON.stringify({ ...b, clients: { ...(isPlainObject(b.clients) ? b.clients : {}), ...(isPlainObject(cur.clients) ? cur.clients : {}) }, tokens: cur.tokens, codes: {} }));
      }
      fs.writeFileSync(fp, o, { mode: 0o600 });
    }
    let photos = 0;
    if (zip) for (const name of zip.names) if (/^photos\/[a-f0-9]{24}\.jpg$/.test(name)) { fs.writeFileSync(path.join(PHOTO_DIR, name.slice(7)), zip.read(name), { mode: 0o600 }); photos++; }
    if (photosDir && fs.existsSync(photosDir)) {
      const keys = new Map();
      for (const f of fs.readdirSync(photosDir)) {
        const m = f.match(/^([a-f0-9]{24}\.jpg)(\.locked)?$/); if (!m) continue;
        const to = path.join(PHOTO_DIR, m[1]); if (fs.existsSync(to)) continue;
        try { const b = fs.readFileSync(path.join(photosDir, f)); fs.writeFileSync(to, m[2] ? unlockBuf(b, pass, keys) : b, { mode: 0o600 }); photos++; }
        catch (e) { if (!e.locked) throw e; }   // a photo locked with another passphrase is skipped
      }
    }
    tellEveryone('reload', { why: 'restore' });
    return { docs: Object.keys(db.docs).length, users: got.users ? Object.keys(got.users.users).length : null, photos };
  } finally {
    if (fd != null) try { fs.closeSync(fd); } catch {}
    if (tmp) try { fs.unlinkSync(tmp); } catch {}
  }
}

// ---------- is there a newer Drive it? ----------
// Asked only when the owner opens their page, at most twice a day. It reads the public release list on GitHub
// and sends nothing about this house. UPDATE_CHECK=off turns it off.
const RELEASES_URL = process.env.RELEASES_URL || 'https://api.github.com/repos/sherrypanaich/Drive-it/releases/latest';
const newerThan = (a, b) => { const x = String(a).replace(/^v/, '').split('.').map(Number), y = String(b).replace(/^v/, '').split('.').map(Number);
  for (let i = 0; i < 3; i++) { if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) > (y[i] || 0); } return false; };
let release = { at: 0, data: { current: VERSION, latest: null, newer: false, url: null } };
async function latestRelease() {
  if ((process.env.UPDATE_CHECK || '').toLowerCase() === 'off') return { ...release.data, off: true };
  if (Date.now() - release.at < 12 * 3600e3) return release.data;
  release.at = Date.now();
  try {
    const r = await fetch(RELEASES_URL, { headers: { 'User-Agent': 'drive-it', Accept: 'application/vnd.github+json' }, signal: AbortSignal.timeout(6000) });
    const d = r.ok ? await r.json() : null;
    if (d && /^v?\d+\.\d+\.\d+$/.test(d.tag_name || '')) release.data = { current: VERSION, latest: String(d.tag_name).replace(/^v/, ''), newer: newerThan(d.tag_name, VERSION),
      url: /^https:\/\/github\.com\//.test(d.html_url || '') ? d.html_url : null, name: String(d.name || '').slice(0, 120) };
  } catch {}
  return release.data;
}


// ---------- phone notifications ----------
let pushKeys = push.loadKeys(PUSH_KEYS_FILE);
const cad = cents => D.money(cents);
const nameFor = id => userOf(id)?.name || 'Someone';
async function notify(uids, message) {
  let sent = 0, changed = false;
  for (const id of new Set(uids)) {
    for (const sub of [...subsOf(id)]) {
      const r = await push.sendOne(pushKeys, sub, { url: '/', ...message }, PUSH_CONTACT);
      if (r === 'ok') sent++;
      if (r === 'gone') { pushes.subs[id] = pushes.subs[id].filter(s => s !== sub); changed = true; }
    }
  }
  if (changed) savePushes();
  return sent;
}

// ---------- one person's records ----------
// Everything Drive it keeps for someone, in the shape drive.js works with.
function recordsOf(uid) {
  const all = { shifts: [], batches: [], costs: [], trips: [], odo: [], drives: [], pay: [], offers: [] };
  for (const [k, d] of Object.entries(db.docs)) {
    if (!d || d.by !== uid) continue;
    const s = segs(k); if (s.length === 2 && all[s[0]]) all[s[0]].push({ ...d, id: s[1] });
  }
  return all;
}
const settingsFor = uid => D.settingsOf(db.docs['settings/' + uid]);
const openShift = (uid, all = recordsOf(uid)) => D.live(all.shifts).filter(s => !s.end).sort((a, b) => b.start - a.start)[0] || null;
const newId = () => Date.now().toString(36) + crypto.randomBytes(5).toString('hex');
// Saves records for someone through the same checks as the page (used by the assistant connector and by the car readings).
const saveFor = (uid, ops) => writeOps(uid, ops);

// ---------- the car's odometer, from Home it ----------
// Home it already holds the car's Bluelink sign-in, so the car is added once, there. Drive it asks Home it for the
// car's last report (which doesn't wake the car) the way an assistant would: its /mcp address with a key made in
// Home it (`node server.js mcp-key NAME` there), linked here with `node server.js link-home NAME` (or `./apps link`).
const vault = require('./vault')(DATA_DIR);
const linkKey = link => { if (!vault.isSealed(link.key)) return String(link.key || ''); try { return vault.open(link.key); } catch { return ''; } };
const homeLink = uid => userOf(uid)?.apps?.home || null;
const budgetLink = uid => userOf(uid)?.apps?.budget || null;
const carCache = new Map();   // uid -> { at, data }
async function askHome(uid, tool, args = {}) {
  const link = homeLink(uid);
  if (!link) throw Object.assign(new Error('Home it isn’t linked yet, so the odometer can’t be read from the car. Type it in, or link Home it (see Settings).'), { code: 'nolink' });
  let r;
  try {
    r = await fetch(link.url.replace(/\/+$/, '') + '/mcp', { method: 'POST', signal: AbortSignal.timeout(15000),
      headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', Authorization: 'Bearer ' + linkKey(link) },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: tool, arguments: args } }) });
  } catch { throw Object.assign(new Error('Home it didn’t answer. Type the odometer in for now.'), { code: 'down' }); }
  if (r.status === 401) throw Object.assign(new Error('Home it didn’t accept Drive it’s key. Link them again (see Settings).'), { code: 'key' });
  if (!r.ok) throw Object.assign(new Error('Home it answered ' + r.status + '. Type the odometer in for now.'), { code: 'down' });
  const j = await r.json().catch(() => ({})), outp = j.result;
  if (!outp || outp.isError) throw Object.assign(new Error(outp?.content?.[0]?.text || j.error?.message || 'Home it had no answer.'), { code: 'car' });
  return { text: String(outp.content?.[0]?.text || ''), data: outp.structuredContent && typeof outp.structuredContent === 'object' ? outp.structuredContent : null };
}
// ---------- pay from Budget it ----------
// Budget it already sees the bank, so the weekly deposits from Instacart and the other apps come in from there:
// Drive it asks Budget it's list_transactions (read only) for money in whose name has one of your apps' names.
// Each deposit is added once, even if you delete it here later. Linked with `node server.js link-budget NAME`.
async function askBudget(uid, tool, args = {}) {
  const link = budgetLink(uid);
  if (!link) throw Object.assign(new Error('Budget it isn’t linked yet. Add pay yourself, or link Budget it (see Settings).'), { code: 'nolink' });
  let r;
  try {
    r = await fetch(link.url.replace(/\/+$/, '') + '/mcp', { method: 'POST', signal: AbortSignal.timeout(20000),
      headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', Authorization: 'Bearer ' + linkKey(link) },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: tool, arguments: args } }) });
  } catch { throw Object.assign(new Error('Budget it didn’t answer. Try again later.'), { code: 'down' }); }
  if (r.status === 401) throw Object.assign(new Error('Budget it didn’t accept Drive it’s key. Link them again (see Settings).'), { code: 'key' });
  if (!r.ok) throw Object.assign(new Error('Budget it answered ' + r.status + '.'), { code: 'down' });
  const j = await r.json().catch(() => ({})), outp = j.result;
  if (!outp || outp.isError) throw Object.assign(new Error(outp?.content?.[0]?.text || j.error?.message || 'Budget it had no answer.'), { code: 'budget' });
  return String(outp.content?.[0]?.text || '');
}
// the words a deposit from each app carries on a bank statement (Instacart pays as Maplebear, its company name)
const PAY_WORDS = { instacart: ['instacart', 'maplebear'], 'uber eats': ['uber'], uber: ['uber'], doordash: ['doordash'], skipthedishes: ['skipthedishes', 'skip the dishes'], skip: ['skipthedishes', 'skip the dishes'] };
const payWords = app => PAY_WORDS[String(app).toLowerCase().trim()] || [String(app).toLowerCase().trim()];
// Budget it's lines: `id | 2027-03-14 | "MAPLEBEAR INC" | $412.50 | Income | pending`. The name comes in quotes (it is
// the bank's text, written so it can't be mistaken for anything else); they come off here, so a cost's place reads
// PETRO-CANADA 1234 and not "PETRO-CANADA 1234". A name can hold " | " itself, so the amount is found from the right:
// it is the first field after the name that reads as money.
const unquote = v => { const t = String(v).trim(); if (!/^".*"$/s.test(t)) return t; try { return String(JSON.parse(t)).trim(); } catch { return t.slice(1, -1).trim(); } };
function budgetTxns(text) {
  const out = [];
  for (const line of String(text).split('\n')) {
    const f = line.split(' | '); if (f.length < 4 || !/^\d{4}-\d{2}-\d{2}$/.test(f[1])) continue;
    let at = 3, m = null;
    for (; at < f.length; at++) { m = f[at].trim().match(/^(-?)\$([\d,]+\.\d{2})(?: \(.*\))?$/); if (m) break; }
    if (!m) continue;
    const amount = Math.round(Number(m[2].replace(/,/g, '')) * 100) * (m[1] ? -1 : 1);
    out.push({ id: f[0].trim(), date: f[1], name: unquote(f.slice(2, at).join(' | ')), amount, pending: f.slice(at + 1).some(x => x.trim() === 'pending'), hidden: f.slice(at + 1).some(x => x.startsWith('hidden')) });
  }
  return out;
}
const txnSha = id => crypto.createHash('sha256').update('pay-txn|' + id).digest('hex').slice(0, 24);
async function payFromBudget(uid) {   // -> { added: [{ date, amount, platform }], checked }
  const s = settingsFor(uid), apps = (Array.isArray(s.apps) && s.apps.length ? s.apps : [s.platform]).filter(Boolean).slice(0, 8);
  const found = new Map();
  // Only money Budget it files as Income or Transfer (the smaller categories inside them too) is pay: a refund from
  // Instacart or Uber Eats for an order you placed goes back under Groceries or Takeout, and it isn't pay. Nothing from
  // before the day you started driving for work is pay either.
  const from = s.car && s.car.businessStart || '';
  for (const app of apps) for (const w of payWords(app)) for (const category of ['income', 'transfer']) {
    for (const x of budgetTxns(await askBudget(uid, 'list_transactions', { search: w, category, limit: 200 })))
      if (x.amount > 0 && !x.pending && !x.hidden && x.name.toLowerCase().includes(w) && !(from && x.date < from) && !found.has(x.id)) found.set(x.id, { ...x, app });
  }
  const u = users.users[uid], seen = new Set(u.payTxns || []), ops = [], added = [];
  for (const x of found.values()) {
    const h = txnSha(x.id); if (seen.has(h)) continue;
    seen.add(h); added.push({ date: x.date, amount: x.amount, platform: x.app });
    ops.push({ op: 'set', path: 'pay/bi' + h.slice(0, 20), data: { date: x.date, amount: x.amount, platform: x.app, note: ('From Budget it: ' + x.name).slice(0, 120), txn: x.id.slice(0, 80) } });
  }
  if (ops.length) { const r = saveFor(uid, ops); if (r.status !== 200) throw new Error(r.body.error || 'The pay couldn’t be saved.'); }
  u.payTxns = [...seen].slice(-3000); u.paySync = Date.now(); saveUsers();
  const costs = await costsFromBudget(uid);
  return { added, checked: found.size, costs };
}
// Car costs in the bank: Budget it's Transport, Home & bills and Shopping charges (and the smaller categories inside them), matched by name (drive.js costMatch).
// A sure one (a fill-up at a gas station) is added as a cost by itself; the rest wait in "Found in your bank" for one
// tap, Work or Not work. Each charge is looked at once. Charges from before business driving started are left alone.
async function costsFromBudget(uid) {   // -> { added: [{ date, amount, kind }], waiting }
  const s = settingsFor(uid), from = s.car && s.car.businessStart || '', found = new Map();
  // Budget it files most car costs in a smaller category inside a main one (Gas, Parking and Car care inside Transport;
  // Insurance and Phone & internet inside Home & bills), and asking for a main one doesn't always bring the smaller ones
  // with it. So each is asked for by name; one this Budget it doesn't have is skipped.
  for (const category of ['transport', 'gas', 'parking', 'carcare', 'home', 'insurance', 'phone', 'shopping']) {
    let text = ''; try { text = await askBudget(uid, 'list_transactions', { category, limit: 200 }); } catch (e) { if (e.code !== 'budget') throw e; continue; }
    for (const x of budgetTxns(text)) {
      if (!(x.amount < 0) || x.pending || x.hidden || (from && x.date < from) || found.has(x.id)) continue;
      const m = D.costMatch(x.name, x.amount); if (m) found.set(x.id, { ...x, kind: m.kind, sure: m.sure, amount: -x.amount });
    }
  }
  const u = users.users[uid], seen = new Set(u.costTxns || []), waiting = Array.isArray(u.costFinds) ? u.costFinds : [], ops = [], added = [];
  for (const x of found.values()) {
    const h = txnSha(x.id); if (seen.has(h)) continue; seen.add(h);
    if (x.sure) { added.push({ date: x.date, amount: x.amount, kind: x.kind }); ops.push({ op: 'set', path: 'costs/bc' + h.slice(0, 20), data: { kind: x.kind, amount: x.amount, date: x.date, place: x.name.slice(0, 80), note: 'From the bank (Budget it)', txn: x.id.slice(0, 80) } }); }
    else waiting.push({ h: h.slice(0, 20), date: x.date, amount: x.amount, kind: x.kind, name: x.name.slice(0, 80), txn: x.id.slice(0, 80) });
  }
  if (ops.length) { const r = saveFor(uid, ops); if (r.status !== 200) throw new Error(r.body.error || 'The costs couldn’t be saved.'); }
  u.costTxns = [...seen].slice(-5000); u.costFinds = waiting.sort((a, b) => b.date.localeCompare(a.date)).slice(0, 200); saveUsers();
  return { added, waiting: u.costFinds.length };
}
// one tap on a charge found in the bank: work (it becomes a cost, kind can be changed) or not work (it goes away)
function takeFound(uid, h, work, kind) {
  const u = users.users[uid], list = Array.isArray(u.costFinds) ? u.costFinds : [], x = list.find(f => f.h === String(h || ''));
  if (!x) return { status: 404, body: { error: 'That charge isn’t waiting any more.' } };
  if (work) {
    const k = Object.hasOwn(D.KINDS, kind) ? kind : x.kind;
    const r = saveFor(uid, [{ op: 'set', path: 'costs/bc' + x.h, data: { kind: k, amount: x.amount, date: x.date, place: x.name, note: 'From the bank (Budget it)', txn: x.txn } }]);
    if (r.status !== 200) return r;
  }
  u.costFinds = list.filter(f => f !== x); saveUsers();
  return { status: 200, body: { ok: true, waiting: u.costFinds.length } };
}
async function payFromBudgetAll() {
  for (const uid of Object.keys(users.users)) if (budgetLink(uid)) {
    await payFromBudget(uid).catch(e => console.error('From Budget it:', e.message));
    await taxPotSync(uid).catch(e => console.error('Tax pot:', e.message));
  }
}
// ---------- the tax pot in Budget it ----------
// Each finished week's set-aside (income tax % and CPP) goes to Budget it's tax_pot, which keeps a "Tax for driving"
// goal and holds that money back from safe to spend. One call per week, and the same week sent again replaces it, so
// the last 8 weeks are looked at each time and only a week whose amount changed (a late deposit, a drive sorted
// afterwards) is sent again. An older Budget it without tax_pot gets nothing and Settings says to update it.
async function taxPotSync(uid, now = Date.now()) {
  const s = settingsFor(uid), u = users.users[uid];
  if (!u || !budgetLink(uid) || s.taxPot === false) return { sent: 0, off: true };
  const sent = u.taxPotSent && typeof u.taxPotSent === 'object' ? u.taxPotSent : {}, from = s.car && s.car.businessStart || '';
  let n = 0, said = null;
  try {
    for (const w of D.taxPotWeeks(recordsOf(uid), s, now)) {
      if (from && D.addDays(w.week, 6) < from) continue;
      if ((sent[w.week] ?? 0) === w.amount) continue;
      said = await askBudget(uid, 'tax_pot', { from: 'Drive it', year: w.year, week: w.week, amount: w.amount / 100 });
      if (w.amount) sent[w.week] = w.amount; else delete sent[w.week];
      n++;
    }
    u.taxPotError = null;
  } catch (e) {
    u.taxPotError = /unknown tool/i.test(e.message) ? 'Update Budget it to use the tax pot.' : e.message;
  }
  // this year's weeks and last year's stay, so Home can say how much of the year's tax is in the pot
  for (const k of Object.keys(sent)) if (D.yearOf(k) < D.yearOf(D.dayOf(now)) - 1) delete sent[k];
  u.taxPotSent = sent; u.taxPotAt = now; if (said) u.taxPotSaid = String(said).slice(0, 300);
  try { saveUsers(); } catch {}
  return { sent: n, said: u.taxPotSaid || null, error: u.taxPotError, ...inTaxPot(u, now) };
}
// What Budget it's tax pot holds from here: each week's amount (cents), and this year's in one sum
function inTaxPot(u, now = Date.now()) {
  const weeks = u.taxPotSent && typeof u.taxPotSent === 'object' ? u.taxPotSent : {}, y = D.yearOf(D.dayOf(now));
  return { weeks, inPot: Object.entries(weeks).reduce((n, [w, c]) => n + (D.yearOf(w) === y ? c : 0), 0) };
}
// -> { km, fuel, range, lowFuel, at } from the car's last report, or throws with a message to show
async function carReading(uid, maxAge = 2 * 60e3) {
  const hit = carCache.get(uid);
  if (hit && Date.now() - hit.at < maxAge) return hit.data;
  const r = await askHome(uid, 'car_report', { fresh: true });
  const d = r.data || {};
  if (!(Number(d.odometer) > 0)) throw Object.assign(new Error(d.why || 'The car didn’t report its odometer. Type it in for now.'), { code: 'noodo' });
  const data = { km: Math.round(Number(d.odometer) * 10) / 10, fuel: d.fuel ?? null, range: d.range ?? null, lowFuel: !!d.lowFuel, at: d.at || Date.now(), seen: d.seen || null };
  carCache.set(uid, { at: Date.now(), data });
  const u = users.users[uid]; if (u && !(Date.now() - (u.carOk || 0) < 864e5)) { u.carOk = Date.now(); try { saveUsers(); } catch {} }   // "ready for January": the car has answered once
  return data;
}

// ---------- drives the phone notices ----------
// An iPhone Shortcut (or an Android automation) calls the person's own address when the phone joins the car's
// Bluetooth (event=on) and when it leaves (event=off). Each pair becomes a drive with the time and, with Home it
// linked, the odometer at both ends. Which drives were work is worked out from the batches (drive.js workPeriods);
// the rest wait in the Logbook to be marked business (it becomes a trip) or personal. The address is a secret like a password.
const hookSha = t => crypto.createHash('sha256').update('drive-hook|' + t).digest('hex');
function hookOwner(token) {
  const want = hookSha(token);
  for (const [uid, u] of Object.entries(users.users)) if (u.hook && u.hook.length === want.length && crypto.timingSafeEqual(Buffer.from(u.hook), Buffer.from(want))) return uid;
  return null;
}
function newHook(uid) {
  const t = crypto.randomBytes(24).toString('base64url');
  users.users[uid].hook = hookSha(t); saveUsers();
  return t;
}
const hookHits = new Map();   // address -> recent calls, so a wrong address can't be guessed at speed
async function driveHook(req, res, token, event) {
  if (!['POST', 'GET'].includes(req.method)) return send(res, 405, { error: 'POST' });
  const ip = clientIp(req), n = (hookHits.get(ip) || []).filter(t => Date.now() - t < 60e3);
  if (n.length >= 20) return send(res, 429, { error: 'Too many. Try again in a minute.' });
  n.push(Date.now()); hookHits.set(ip, n); if (hookHits.size > 1000) hookHits.clear();
  const uid = hookOwner(token);
  if (!uid) return send(res, 404, { error: 'not found' });
  if (event !== 'on' && event !== 'off') return send(res, 400, { error: 'Add ?event=on (joined the car) or ?event=off (left it).' });
  const now = Date.now();
  const odo = async () => { if (!homeLink(uid)) return null; try { return (await carReading(uid, 0)).km; } catch { return null; } };
  // The odometer is asked of Home it, which can take seconds. A phone that calls twice in that time (a Shortcut that
  // runs again, Bluetooth dropping and coming back) must not end up with two drives, so the drive that is running is
  // looked up again after the answer, and one call per person is worked on at a time.
  const running = () => D.live(recordsOf(uid).drives).filter(d => d.end == null).sort((a, b) => b.start - a.start);
  const turn = (hookTurn.get(uid) || Promise.resolve()).catch(() => {}).then(async () => {
    const open = running()[0];
    if (event === 'on') {
      if (open && now - open.start < 12 * 3600e3) return send(res, 200, { ok: true, said: 'Already driving.' });
      const km = await odo(), still = running(), shift = openShift(uid), ops = [];
      if (still[0] && now - still[0].start < 12 * 3600e3) return send(res, 200, { ok: true, said: 'Already driving.' });
      for (const d of still) ops.push({ op: 'update', path: 'drives/' + d.id, data: { end: d.start } });   // a drive that never heard "off"
      const id = newId();
      ops.push({ op: 'set', path: 'drives/' + id, data: { start: now, end: null, ...(km != null ? { odoStart: km } : {}), ...(shift ? { shiftId: shift.id, kind: 'business' } : {}) } });
      const r = saveFor(uid, ops); if (r.status !== 200) return send(res, r.status, r.body);
      return send(res, 200, { ok: true, said: shift ? 'Drive added to your shift.' : 'Drive started.' });
    }
    if (!open) return send(res, 200, { ok: true, said: 'No drive was running.' });
    const km = await odo(), cur = running().find(d => d.id === open.id);
    if (!cur) return send(res, 200, { ok: true, said: 'No drive was running.' });   // ended by another call meanwhile
    const patch = { end: now };
    if (km != null && (cur.odoStart == null || km >= cur.odoStart)) patch.odoEnd = km;
    if (patch.odoEnd != null && cur.odoStart != null) patch.km = Math.round((patch.odoEnd - cur.odoStart) * 10) / 10;
    const shift = cur.shiftId ? null : openShift(uid);
    if (shift) { patch.shiftId = shift.id; patch.kind = 'business'; }
    const r = saveFor(uid, [{ op: 'update', path: 'drives/' + cur.id, data: patch }]);
    if (r.status !== 200) return send(res, r.status, r.body);
    if (homeLink(uid)) for (const wait of ODO_AGAIN) setTimeout(() => odoAgain(uid, cur.id).catch(() => {}), wait).unref();
    return send(res, 200, { ok: true, said: patch.km != null ? `Drive saved: ${patch.km} km.` : 'Drive saved.' });
  });
  hookTurn.set(uid, turn); turn.finally(() => { if (hookTurn.get(uid) === turn) hookTurn.delete(uid); }).catch(() => {});
  return turn;
}
const hookTurn = new Map();   // uid -> the call being worked on

// ---------- is this offer worth it? from the phone ----------
// An iPhone Shortcut (run by Back Tap, a double tap on the back of the phone, or by asking Siri) takes a screenshot of
// the delivery app, reads its words on the phone (Extract Text from Image: the picture never leaves the phone) and
// sends only the words here. The answer is one sentence the Shortcut shows or says: take it, maybe, or skip it, after
// gas and wear. Each check is kept under offers, so "Took it" can turn it into a batch later. Its own private address,
// apart from the drives one, so either can be replaced without the other.
const offerSha = t => crypto.createHash('sha256').update('offer-hook|' + t).digest('hex');
function offerOwner(token) {
  const want = offerSha(token);
  for (const [uid, u] of Object.entries(users.users)) if (u.offerHook && u.offerHook.length === want.length && crypto.timingSafeEqual(Buffer.from(u.offerHook), Buffer.from(want))) return uid;
  return null;
}
function newOfferHook(uid) {
  const t = crypto.randomBytes(24).toString('base64url');
  users.users[uid].offerHook = offerSha(t); saveUsers();
  return t;
}
const OFFERS_KEPT = 200;   // the newest checks per person; older ones are dropped
function keepOffer(uid, r, now = Date.now()) {
  const data = { at: now, pay: r.pay, km: r.km, minutes: r.minutes, perHour: r.perHour, verdict: r.verdict, guessed: !!r.guessed,
    ...(r.app ? { app: String(r.app).slice(0, 40) } : {}), ...(r.items != null ? { items: r.items } : {}) };
  const old = D.live(recordsOf(uid).offers).sort((a, b) => b.at - a.at).slice(OFFERS_KEPT - 1);
  return saveFor(uid, [{ op: 'set', path: 'offers/' + newId(), data }, ...old.map(o => ({ op: 'delete', path: 'offers/' + o.id }))]);
}
function checkOfferText(uid, text, now = Date.now()) {
  const all = recordsOf(uid), s = settingsFor(uid);
  const r = D.offerCheck(String(text || ''), s, D.costPerKm(all.costs, s), now);
  if (!r.app && s.apps && s.apps.length === 1) r.app = s.apps[0];
  if (r.ok) keepOffer(uid, r, now);
  return r;
}
async function offerHook(req, res, token) {
  if (!['POST', 'GET'].includes(req.method)) return send(res, 405, 'Send the offer’s words with POST.', 'text/plain; charset=utf-8');
  const ip = clientIp(req), n = (hookHits.get(ip) || []).filter(t => Date.now() - t < 60e3);
  if (n.length >= 20) return send(res, 429, 'Too many checks. Try again in a minute.', 'text/plain; charset=utf-8');
  n.push(Date.now()); hookHits.set(ip, n); if (hookHits.size > 1000) hookHits.clear();
  const uid = offerOwner(token);
  if (!uid || !userOf(uid)) return send(res, 404, 'This address doesn’t work any more. Make a new one in Drive it, Settings.', 'text/plain; charset=utf-8');
  // the Shortcut sends JSON {"text": ...}; plain words or ?text= work too
  let text = new URL(req.url, 'http://x').searchParams.get('text') || '';
  if (req.method === 'POST') {
    const raw = (await readRaw(req, 64 * 1024)).toString('utf8');
    try { const j = JSON.parse(raw); text = j && typeof j === 'object' ? (typeof j.text === 'string' ? j.text : Array.isArray(j.text) ? j.text.join('\n') : '') : String(j); } catch { text = raw || text; }
  }
  const r = checkOfferText(uid, text);
  return send(res, 200, r.say, 'text/plain; charset=utf-8');
}
// The car tells Hyundai its odometer when it is switched off, and that can reach Home it a few minutes after the
// phone has left the car. So the reading at the end of a drive is asked for again a little later: if it went up and
// no other drive has started since (the car can't have moved), the drive's end reading and km are corrected.
const ODO_AGAIN = String(process.env.ODO_AGAIN_MINUTES || '4,12').split(',').map(x => Number(x) * 60e3).filter(x => x > 0 && x <= 3600e3).slice(0, 4);
async function odoAgain(uid, id) {
  if (!userOf(uid) || !homeLink(uid)) return false;
  const before = db.docs['drives/' + id]; if (!before || before.by !== uid || before.deletedAt || before.end == null) return false;
  const later = d => d && d.by === uid && !d.deletedAt && d.start > before.start;
  if (Object.entries(db.docs).some(([k, d]) => k.startsWith('drives/') && later(d))) return false;
  let km; try { km = (await carReading(uid, 0)).km; } catch { return false; }
  const d = db.docs['drives/' + id]; if (!d || d.by !== uid || d.deletedAt || d.end == null) return false;
  if (Object.entries(db.docs).some(([k, x]) => k.startsWith('drives/') && later(x))) return false;
  if (!(km > (d.odoEnd ?? d.odoStart ?? Infinity)) || km - (d.odoStart ?? km) > 2000) return false;   // only ever up, and never from a reading that makes no sense
  const patch = { odoEnd: km }; if (d.odoStart != null) patch.km = Math.round((km - d.odoStart) * 10) / 10;
  return saveFor(uid, [{ op: 'update', path: 'drives/' + id, data: patch }]).status === 200;
}

// ---------- reminders, checked every 10 minutes ----------
// Each one goes once (remembered in push.json): the weekly summary, odometer readings at the turn of the year,
// car care coming due, the GST/HST line, and a shift left running.
const remindedKey = (uid, key) => { pushes.reminded = pushes.reminded || {}; const r = pushes.reminded[uid] = pushes.reminded[uid] || {}; if (r[key]) return false; r[key] = Date.now(); return true; };
async function reminders(now = new Date()) {
  const day = localDay(now), hour = now.getHours();
  let dirty = false;
  for (const uid of Object.keys(users.users)) {
    if (!subsOf(uid).length) continue;
    const all = recordsOf(uid), s = settingsFor(uid), cpk = D.costPerKm(all.costs, s), say = [];
    // a shift still running after 14 hours
    const open = openShift(uid, all);
    if (open && Date.now() - open.start > 14 * 3600e3 && remindedKey(uid, 'open-' + open.id)) say.push({ title: 'Is your shift still on?', body: 'A shift has been running for over 14 hours. Open Drive it to end it.', tag: 'open' });
    // Monday morning: how last week went
    if (now.getDay() === 1 && hour >= 9) {
      const w = D.weekSummary(all, s, D.addDays(day, -7), cpk);
      // a week counts when anything happened in it: batches, business drives the phone logged, or pay that came in
      if ((w.shifts || w.drives || w.earned) && remindedKey(uid, 'week-' + w.start)) say.push({ title: `Last week: ${cad(w.earned)}`, tag: 'week',
        body: `${w.shifts ? `${w.shifts} work period${w.shifts === 1 ? '' : 's'}, ` : ''}${w.hours.toFixed(1)} h, ${w.km} km. After gas and wear ${w.perHour != null ? cad(w.perHour) + ' an hour' : cad(w.net)}. Set aside ${cad(w.setAside)} for tax.` });
    }
    // the odometer at the turn of the year: CRA asks for both readings
    if (day.slice(5) === '12-31' && hour >= 18 && remindedKey(uid, 'odo-end-' + day.slice(0, 4))) say.push({ title: 'Year-end odometer', body: 'Read the odometer tonight (or open Drive it and tap Read from car). The CRA logbook needs it.', tag: 'odo' });
    // From Jan 1 at 10 to Jan 14, once: the year's first reading counts up to two weeks in (drive.js yearSummary). It used
    // to be asked on Jan 1 only, so with the laptop off on New Year's Day the reminder never came.
    if (day.slice(5) <= '01-14' && hour >= 10) {
      const y = +day.slice(0, 4), has = D.readingsIn(y, all).length;
      if (!has && remindedKey(uid, 'odo-start-' + y)) say.push({ title: `Odometer for ${y}`, body: 'Start the year’s logbook with an odometer reading. Open Drive it and tap Read from car.', tag: 'odo' });
    }
    // car care, once each time it comes due
    const odo = D.latestOdo(all);
    for (const m of D.maintenance(s, odo && odo.km)) if (m.state === 'due' && remindedKey(uid, `care-${m.key}-${m.due}`)) say.push({ title: `${m.name} due`, body: `${m.name} was due at ${Math.round(m.due).toLocaleString('en-CA')} km. Log it in Drive it when it’s done.`, tag: 'care-' + m.key });
    // the GST/HST line: once each time pay gets near it or over it, after 9 in the morning, and again a year on if it's
    // still so. It was once a calendar year, so the same "Close to $30,000" came back at 12:02 AM on New Year's Day
    // with nothing changed (and pay brought in from Budget it at 3 AM sent it then). The old yearly keys still count.
    const g = D.gstWatch(D.earningsOf(all, s), Date.now(), s.gstRegistered), y0 = +day.slice(0, 4);
    const told = pushes.reminded?.[uid] || {}, gk = 'gst-' + g.state;
    if (g.state !== 'near' && g.state !== 'over' && (told['gst-near'] || told['gst-over'])) { delete told['gst-near']; delete told['gst-over']; dirty = true; }
    const toldAt = Math.max(told[gk] || 0, told[gk + '-' + y0] || 0, told[gk + '-' + (y0 - 1)] || 0);
    if ((g.state === 'near' || g.state === 'over') && hour >= 9 && Date.now() - toldAt > 365 * 864e5 && (delete told[gk], remindedKey(uid, gk))) say.push({ title: g.state === 'over' ? 'Over $30,000: register for GST/HST' : 'Close to $30,000 in sales',
      body: g.state === 'over' ? 'Your pay over four quarters passed $30,000. You have to register for GST/HST within 29 days. Open Drive it for what to do.' : `Your pay over four quarters is ${cad(g.total)}. At $30,000 you have to register for GST/HST.`, tag: 'gst' });
    // tax dates: two weeks before and two days before each one (drive.js taxDates)
    for (const t of D.taxDates(all, s, now.getTime()).dates) if (hour >= 9 && (t.days === 14 || t.days === 2) && remindedKey(uid, `tax-${t.key}-${t.days}`))
      say.push({ title: `${t.title}: ${t.days === 2 ? 'in 2 days' : 'in 2 weeks'}`, body: `${t.body} Due ${t.day}.`, tag: 'tax-' + t.key });
    // ready for January: from Dec 20, once, while something on the list is left
    if (day.slice(5) >= '12-20' && hour >= 10) { const r = D.readyCheck(all, s, { carOk: users.users[uid].carOk });
      if (r.left && !r.hidden && remindedKey(uid, 'ready-' + day.slice(0, 4))) say.push({ title: `Ready for January: ${r.left} thing${r.left === 1 ? '' : 's'} left`, body: r.items.filter(i => !i.done).map(i => i.title).join('. ') + '.', tag: 'ready' }); }
    for (const m of say) { await notify([uid], m).catch(e => console.error(e)); dirty = true; }
  }
  if (dirty) try { savePushes(); } catch {}
}

// ---------- download my data, delete my data ----------
function myData(uid) {
  const u = userOf(uid) || {}, docs = {};
  for (const [k, d] of Object.entries(db.docs)) if (d != null && (d.by === uid || k === 'settings/' + uid)) docs[k] = d;
  return { app: 'Drive it', version: VERSION, exportedAt: new Date().toISOString(),
    account: { id: uid, name: u.name, email: u.email || null, emailChecked: !!u.emailVerified, owner: !!u.owner, createdAt: u.createdAt || null, lastSeen: u.lastSeen || null, google: !!u.google },
    docs };
}
// Everything someone keeps here goes, then the account. Their receipt photos go too.
function forgetPerson(uid) {
  let removed = 0; const changed = [], before = {};
  users.former = users.former || {}; users.former[uid] = Date.now();
  try { saveUsers(); } catch (e) { delete users.former[uid]; throw e; }
  for (const [k, d] of Object.entries(db.docs)) {
    if (!(d && d.by === uid) && k !== 'settings/' + uid) continue;
    if (d && d.photo) try { fs.unlinkSync(path.join(PHOTO_DIR, d.photo + '.jpg')); } catch {}
    before[k] = d; delete db.docs[k]; changed.push(k); removed++;
  }
  removeUser(uid);
  dbDirty = true; flushDb(); broadcast(changed, null, before);
  return { removed };
}

// ---------- the logbook and the year, as files ----------
function logCsv(uid, year) {
  const all = recordsOf(uid), s = settingsFor(uid), rows = D.logRows(year, all, s), sum = D.yearSummary(year, all, s);
  const out = rows.map(r => [r.date, r.destination, r.reason, r.odoStart ?? '', r.odoEnd ?? '', r.km, r.totalKm]);
  const head = ['Date', 'Destination', 'Reason', 'Odometer start (km)', 'Odometer end (km)', 'Business km', 'Total km on the trip'];
  const tail = [[], ['Odometer readings for the year'], ...D.readingsIn(year, all).map(x => [D.dayOf(x.at), x.why, '', '', '', '', x.km]),
    [], ['Business km', sum.km.business], ['Total km (odometer)', sum.km.total], ['Business use', sum.usePctText]];
  return D.toCsv(head, [...out, ...tail]);
}
function costsCsv(uid, year) {
  const all = recordsOf(uid), rows = D.live(all.costs).filter(c => D.yearOf(c.date) === +year).sort((a, b) => a.date.localeCompare(b.date));
  return D.toCsv(['Date', 'What', 'Where', 'Amount', 'Litres', 'Odometer (km)', 'Note'],
    rows.map(c => [c.date, (D.KINDS[c.kind] || D.KINDS.other).name, c.place || '', (c.amount / 100).toFixed(2), c.litres ?? '', c.odo ?? '', c.note || '']));
}
function batchesCsv(uid, year) {
  const all = recordsOf(uid), rows = D.live(all.batches).filter(b => D.yearOf(b.at) === +year).sort((a, b) => a.at - b.at);
  return D.toCsv(['Date', 'Time', 'Store', 'Pay', 'Tip', 'Km', 'Minutes', 'Items', 'Under minimum by'],
    rows.map(b => { const d = new Date(b.at); return [D.dayOf(b.at), `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`, b.store || '', ((b.pay || 0) / 100).toFixed(2), ((b.tip || 0) / 100).toFixed(2), b.km ?? '', b.minutes ?? '', b.items ?? '', D.shortOf(b) ? (D.shortOf(b) / 100).toFixed(2) : '']; }));
}

function payCsv(uid, year) {
  const s = settingsFor(uid), rows = D.live(recordsOf(uid).pay).filter(o => D.yearOf(o.date) === +year).sort((a, b) => a.date.localeCompare(b.date));
  return D.toCsv(['Date', 'App', 'Amount', 'Tips in it', 'Note'], rows.map(o => [o.date, o.platform || s.platform, (o.amount / 100).toFixed(2), o.tips != null ? (o.tips / 100).toFixed(2) : '', o.note || '']));
}
// ---------- the tax-time pack ----------
// One zip for the person or an accountant: the T2125 lines and Chart A, the logbook, the costs, the pay, the batches
// and every receipt photo of the year, named by date, kind and amount.
function taxPack(uid, year) {
  const all = recordsOf(uid), s = settingsFor(uid), t = D.t2125(year, all, s), r = t.summary, money = c => (c / 100).toFixed(2), entries = [];
  const linesCsv = D.toCsv(['Line', 'What', 'Amount'], [...t.rows.map(x => [x.line, x.name, money(x.amount)]), [], ['Chart A', 'Motor vehicle expenses', ''],
    ...t.chartA.map(x => ['', x.name, x.amount != null ? money(x.amount) : x.other])]);
  const pays = D.payForYear(year, all, s), split = pays.filter(o => o.part);
  const readme = [`Drive it: taxes for ${year}`, `Made ${localDay()} by Drive it ${VERSION}. Estimates to check with your tax software or an accountant. Not tax advice.`, '',
    `Gross income ${cad(r.income)} (tips ${cad(r.incomeTips)}). Expenses ${cad(r.expenses)}. Net income ${cad(r.net)}.`,
    `Business km ${r.km.business} of ${r.km.total} total = ${r.usePctText} business use.${r.readings.missingStart ? ' The odometer reading for the start of the year is missing.' : ''}${r.readings.missingEnd ? ' The year-end odometer reading is missing.' : ''}`,
    s.payYear === 'earned' ? `Pay counts in the year it was earned.${split.length ? ` ${split.length} deposit${split.length === 1 ? ' was' : 's were'} shared between ${year - 1}, ${year} and ${year + 1} by the days driven.` : ''}` : 'Pay counts in the year it reached the bank.',
    t.capped.length ? `Capped by the CRA's limits: ${t.capped.join(', ')}.` : '', '',
    't2125.csv     the form lines and Chart A (motor vehicle expenses)', 'logbook.csv   every business trip and the odometer readings', 'costs.csv     every cost', 'pay.csv       pay added in one sum (weekly deposits)', 'batches.csv   batches, when you added them', 'receipts/     receipt photos', '',
    'Keep all of it for six years.'].filter((x, i, a) => x !== '' || a[i - 1] !== '').join('\r\n');
  entries.push({ name: 'README.txt', data: Buffer.from(readme) });
  entries.push({ name: 't2125.csv', data: Buffer.from('\ufeff' + linesCsv) });
  entries.push({ name: 'logbook.csv', data: Buffer.from('\ufeff' + logCsv(uid, year)) });
  entries.push({ name: 'costs.csv', data: Buffer.from('\ufeff' + costsCsv(uid, year)) });
  entries.push({ name: 'pay.csv', data: Buffer.from('\ufeff' + payCsv(uid, year)) });
  entries.push({ name: 'batches.csv', data: Buffer.from('\ufeff' + batchesCsv(uid, year)) });
  const used = new Set();
  for (const c of D.live(all.costs).filter(c => D.yearOf(c.date) === year && c.photo).sort((a, b) => a.date.localeCompare(b.date))) {
    let data; try { data = fs.readFileSync(path.join(PHOTO_DIR, c.photo + '.jpg')); } catch { continue; }
    let name = `receipts/${c.date} ${(D.KINDS[c.kind] || D.KINDS.other).name} ${money(c.amount)}`.replace(/[^\w .$-]/g, ''), n = name, i = 2;
    while (used.has(n)) n = `${name} (${i++})`; used.add(n);
    entries.push({ name: n + '.jpg', data });
  }
  return zipWrite(entries);
}

// ---------- http ----------
const gzOk = req => /\bgzip\b/.test(req?.headers?.['accept-encoding'] || '');
const compressible = type => /json|text|javascript|xml|svg|calendar|manifest/.test(type);
// Split it, Budget it and Home it, when they're set (SPLIT_IT_URL, BUDGET_IT_URL, HOME_IT_URL): the "Your apps" button (links.js)
const links = require('./links')('drive');
const SECURITY = {
  'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'same-origin',
  // Home it's bedroom screen may show Drive it inside itself; nobody else may
  ...(links.frameAncestors ? {} : { 'X-Frame-Options': 'SAMEORIGIN' }),
  'Content-Security-Policy': "default-src 'self'; script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval' blob:; style-src 'self' 'unsafe-inline'; font-src 'self' data:; img-src 'self' data: blob:; connect-src 'self'; worker-src 'self' blob:; frame-ancestors 'self'" + (links.frameAncestors ? ' ' + links.frameAncestors : '') + "; base-uri 'self'; form-action 'self' https://accounts.google.com"
};
// One place that sends bytes: gzip when the phone accepts it, plus the security headers.
function out(res, code, headers, body) {
  const req = res.req, h = { ...SECURITY, ...headers };
  // Reached over https: the browser keeps to https for this address from now on, for half a year
  if (req && secure(req)) h['Strict-Transport-Security'] = 'max-age=15552000';
  let buf = Buffer.isBuffer(body) ? body : Buffer.from(body == null ? '' : String(body));
  if (buf.length > 800 && !h['Content-Encoding'] && compressible(h['Content-Type'] || '') && gzOk(req)) { buf = zlib.gzipSync(buf, { level: 6 }); h['Content-Encoding'] = 'gzip'; h.Vary = 'Accept-Encoding'; }
  h['Content-Length'] = buf.length;
  res.writeHead(code, h);
  res.end(req && req.method === 'HEAD' ? undefined : buf);
}
const send = (res, code, body, type = 'application/json') =>
  out(res, code, { 'Content-Type': type, 'Cache-Control': 'no-store' }, typeof body === 'string' ? body : JSON.stringify(body));
const readBody = req => new Promise((res, rej) => {
  let n = 0; const chunks = [];
  req.on('data', c => { n += c.length; if (n > 2e6) { rej(new Error('too big')); req.destroy(); } else chunks.push(c); });
  // Junk that isn't JSON is the sender's mistake (400, see the server's catch-all); JSON that isn't an object (null, 5) reads as {}.
  req.on('end', () => { try { const v = JSON.parse(Buffer.concat(chunks).toString() || '{}'); res(v && typeof v === 'object' ? v : {}); } catch (e) { rej(Object.assign(e, { badRequest: true })); } });
});
const readRaw = (req, limit) => new Promise((res, rej) => {
  let n = 0; const chunks = [];
  req.on('data', c => { n += c.length; if (n > limit) { rej(new Error('too big')); req.destroy(); } else chunks.push(c); });
  req.on('end', () => res(Buffer.concat(chunks)));
});
// A request body written straight to a file (backups to restore can be hundreds of MB).
const receiveToFile = (req, file, limit) => new Promise((res, rej) => {
  let n = 0, done = false; const ws = fs.createWriteStream(file, { mode: 0o600 });
  const fail = e => { if (done) return; done = true; ws.destroy(); req.resume(); rej(e); };
  ws.on('error', fail); req.on('error', fail);
  req.on('data', c => { if (done) return; n += c.length;
    if (n > limit) return fail(Object.assign(new Error('That file is too big to send through the website. Use  node server.js restore FILE  on the laptop.'), { tooBig: true }));
    if (!ws.write(c)) { req.pause(); ws.once('drain', () => req.resume()); } });
  req.on('end', () => { if (done) return; ws.end(); ws.on('close', () => { if (!done) { done = true; res(n); } }); });
});
// Files from public/, cached in memory and sent with an ETag so a phone that already has them gets a tiny 304.
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.webmanifest': 'application/manifest+json',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.webp': 'image/webp', '.jpg': 'image/jpeg', '.ico': 'image/x-icon', '.woff2': 'font/woff2', '.txt': 'text/plain; charset=utf-8' };
const fileCache = new Map();
function staticFile(name) {
  const fp = path.join(PUBLIC, name);
  if (!fp.startsWith(PUBLIC + path.sep) || !fs.existsSync(fp) || !fs.statSync(fp).isFile()) return null;
  const mtime = fs.statSync(fp).mtimeMs, hit = fileCache.get(name);
  if (hit && hit.mtime === mtime) return hit;
  const data = fs.readFileSync(fp);
  const etag = '"' + crypto.createHash('sha1').update(data).digest('base64url').slice(0, 20) + '"';
  const entry = { data, etag, mtime, type: TYPES[path.extname(name).toLowerCase()] || 'application/octet-stream' };
  fileCache.set(name, entry); return entry;
}
function file(res, name, type, cache) {
  const f = staticFile(name); if (!f) return send(res, 404, { error: 'not found' });
  const h = { 'Content-Type': type || f.type, 'Cache-Control': cache || 'no-cache', ETag: f.etag };
  if (res.req.headers['if-none-match'] === f.etag) { res.writeHead(304, { ...SECURITY, ETag: f.etag, 'Cache-Control': h['Cache-Control'] }); return res.end(); }
  // Big files are compressed once and kept, not on every request.
  if (f.data.length > 1e6 && compressible(h['Content-Type']) && gzOk(res.req)) {
    f.gz = f.gz || zlib.gzipSync(f.data, { level: 6 });
    return out(res, 200, { ...h, 'Content-Encoding': 'gzip', Vary: 'Accept-Encoding' }, f.gz);
  }
  out(res, 200, h, f.data);
}
// Files anyone can fetch without signing in: what the phone needs to install the app.
const PUBLIC_FILES = new Set(['/manifest.webmanifest', '/sw.js', '/icon.svg', '/icon-192.png', '/icon-512.png', '/icon-maskable-512.png', '/apple-touch-icon.png', '/offline.html']);
const photoCount = new Map();   // uid|day -> uploads today

const isOwner = uid => !!userOf(uid)?.owner;
async function handle(req, res) {
  // Laptop commands (node server.js set-password NAME ...) reach the running app here. Only from this computer,
  // never through a tunnel or proxy, and only with the secret from data/server.lock.
  if (req.url === '/api/local/cli') {
    const tok = Buffer.from(String(req.headers['x-local-token'] || '')), want = Buffer.from(localToken || '');
    const direct = isLocalReq(req);
    if (req.method !== 'POST' || !direct || !want.length || tok.length !== want.length || !crypto.timingSafeEqual(tok, want)) return send(res, 404, { error: 'not found' });
    return send(res, 200, localCommand(await readBody(req)));
  }
  const url = new URL(req.url, 'http://x');
  const p = url.pathname;
  if (fromElsewhere(req, p)) return send(res, 403, { error: 'That came from another website, so it was stopped. Open Drive it itself and try again.' });
  if (await mcp.handle(req, res)) return;   // AI assistant connector (mcp.js)
  const hk = p.match(/^\/hook\/drive\/([A-Za-z0-9_-]{20,80})$/);
  if (hk) return driveHook(req, res, hk[1], url.searchParams.get('event'));
  const oh = p.match(/^\/hook\/offer\/([A-Za-z0-9_-]{20,80})$/);
  if (oh) return offerHook(req, res, oh[1]);
  const uid = sessionUid(req);
  if (uid && !p.startsWith('/auth/')) keepSession(req, res);

  if (PUBLIC_FILES.has(p)) return file(res, p.slice(1), null, p === '/sw.js' ? 'no-cache' : 'public, max-age=86400');
  // the app's own font, for the sign-in page too
  if (/^\/ds\/fonts\/[A-Za-z0-9-]+\.woff2$/.test(p)) return file(res, p.slice(1), null, 'public, max-age=2592000, immutable');
  // Opening Drive it from Home it, Split it or Budget it already signed in (links.js). The other app holds a linked-apps key
  // (mcp-key NAME --apps) and asks for a one-time address; that address signs this browser in once, within a minute.
  if (p === '/api/handoff' && req.method === 'POST') {
    // HANDOFF_FROM=local: only an app asking from this computer or the home network gets one, whatever key it holds
    if (HANDOFF_LOCAL && !isHomeAddress(clientIp(req))) return send(res, 403, { error: 'This Drive it only hands a sign-in to apps on its own computer or home network.' });
    const who = mcp.appsKeyOwner(req); if (!who) return send(res, 401, { error: 'That needs a linked-apps key.' });
    return send(res, 200, { path: '/handoff?t=' + links.ticket(who) });
  }
  if (p === '/handoff' && req.method === 'GET') {
    const who = links.redeem(url.searchParams.get('t'));
    if (!who || !userOf(who)) { res.writeHead(302, { Location: uid ? '/' : '/login' }); return res.end(); }
    // A handed-over sign-in lasts a day and can't change how people get in or use the owner's tools (accounts.js)
    if (who !== uid) accounts.startSession(req, res, who, { handoff: true });
    res.writeHead(302, { Location: '/' }); return res.end();
  }
  if (p === '/login' && req.method === 'GET') return file(res, 'login.html');
  if (p === '/api/login' && req.method === 'POST') {
    const { name, password } = await readBody(req);
    const found = findUser(name || '');
    const wait = tooManyTries(req); if (wait) return send(res, 429, { error: wait });
    if (found) await slowDown(found[0]);
    if (!found || !checkPw(String(password || ''), found[1])) {
      noteMiss(req, found && found[0]);
      return send(res, 401, { error: 'That name and password don’t match.' });
    }
    misses.delete(clientIp(req));
    // a sign-in code is on for this person: the password was step one, the code is step two (accounts.js)
    if (accounts.needsCode(found[0])) return send(res, 200, { need: 'code', ticket: accounts.codeTicket(found[0]) });
    accounts.startSession(req, res, found[0]);
    return send(res, 200, { ok: true });
  }
  if (p === '/api/logout') {
    if (sessionDrop(users, cookies(req).di)) try { saveUsers(); } catch {}   // gone from memory either way; the disk catches up later
    setCookie(req, res, '', 0);
    res.writeHead(302, { Location: '/login' }); return res.end();
  }

  if (await accounts(req, res, url, uid)) return;   // invites, email, Google, password reset (accounts.js)

  if (!uid) {
    if (p.startsWith('/api/')) return send(res, 401, { error: 'signed out' });
    res.writeHead(302, { Location: '/login' }); return res.end();
  }
  const me = userOf(uid);
  if (!me.lastSeen || Date.now() - me.lastSeen > 3600e3) { me.lastSeen = Date.now(); try { saveUsers(); } catch {} }   // a full disk mustn't stop reading
  // A sign-in handed over by another app can use Drive it, but not run it, delete the account or hand out keys (accounts.js)
  if ((p.startsWith('/api/admin/') || p === '/api/me/delete' || (p.startsWith('/api/assistants/') && req.method !== 'GET')) && accounts.handedOver(req))
    return send(res, 403, { error: accounts.handedMsg, need: 'signin' });

  if (p === '/' || p === '/index.html') return file(res, 'index.html', null, 'private, no-cache');
  if (p === '/shim.js') return file(res, 'shim.js', null, 'private, no-cache');
  if (p === '/apps.js') return file(res, 'apps.js', null, 'private, no-cache');
  if (p === '/drive.js') return out(res, 200, { 'Content-Type': 'text/javascript; charset=utf-8', 'Cache-Control': 'private, no-cache' }, DRIVE_JS);
  // The "Your apps" button: where the other apps are, and opening one of them (links.js)
  if (p === '/api/apps' && req.method === 'GET') return send(res, 200, links.view());
  if (p === '/api/apps/open' && req.method === 'POST') {
    const a = links.byId(String((await readBody(req)).id || '')); if (!a) return send(res, 404, { error: 'That app isn’t set up here.' });
    return send(res, 200, { url: a.url });
  }
  if (p === '/qr.js') return file(res, 'qr.js', null, 'private, max-age=86400');
  // ---------- receipt photos ----------
  if (p === '/api/photo' && req.method === 'POST') {
    if (!/^image\/jpeg/.test(req.headers['content-type'] || '')) return send(res, 400, { error: 'jpeg only' });
    const key = uid + '|' + localDay(), n = photoCount.get(key) || 0;
    if (n >= PHOTOS_PER_DAY) return send(res, 429, { error: `That’s ${PHOTOS_PER_DAY} photos today. Try again tomorrow.` });
    const buf = await readRaw(req, 6e6);
    if (buf.length < 100 || buf[0] !== 0xff || buf[1] !== 0xd8) return send(res, 400, { error: 'not a jpeg' });
    const id = crypto.randomBytes(12).toString('hex');
    try { fs.writeFileSync(path.join(PHOTO_DIR, id + '.jpg'), buf, { mode: 0o600 }); }
    catch (e) { try { fs.unlinkSync(path.join(PHOTO_DIR, id + '.jpg')); } catch {} return send(res, 507, { error: diskMessage(e) }); }
    photoCount.set(key, n + 1); if (photoCount.size > 500) photoCount.clear();
    freshPhotos.set(id, uid); if (freshPhotos.size > 2000) freshPhotos.delete(freshPhotos.keys().next().value);
    return send(res, 200, { id });
  }
  const ph = p.match(/^\/api\/photo\/([a-f0-9]{24})$/);
  if (ph) {
    const f = path.join(PHOTO_DIR, ph[1] + '.jpg');
    // only the person whose cost it is; a photo not on any cost yet belongs to whoever just took it
    const owner = Object.values(db.docs).find(d => d && d.photo === ph[1]);
    if ((owner ? owner.by : freshPhotos.get(ph[1])) !== uid || !fs.existsSync(f)) return send(res, 404, { error: 'not found' });
    return out(res, 200, { 'Content-Type': 'image/jpeg', 'Cache-Control': 'private, max-age=31536000, immutable' }, fs.readFileSync(f));
  }

  // ---------- phone notifications ----------
  if (p === '/api/push/key') return send(res, 200, { key: pushKeys.publicKey });
  if (p === '/api/push/who') return send(res, 200, { uids: Object.keys(pushes.subs).filter(id => pushes.subs[id].length) });
  if (p === '/api/push/subscribe' && req.method === 'POST') {
    const sub = await readBody(req);
    if (!sub || typeof sub.endpoint !== 'string' || !push.okEndpoint(sub.endpoint, PUSH_ALLOW) || typeof sub.keys?.p256dh !== 'string' || typeof sub.keys?.auth !== 'string' || sub.keys.p256dh.length > 200 || sub.keys.auth.length > 100)
      return send(res, 400, { error: 'bad subscription' });
    for (const id in pushes.subs) pushes.subs[id] = pushes.subs[id].filter(s => s.endpoint !== sub.endpoint);
    const list = pushes.subs[uid] = pushes.subs[uid] || [];
    list.push({ endpoint: sub.endpoint, keys: { p256dh: sub.keys.p256dh, auth: sub.keys.auth } });
    if (list.length > 10) list.splice(0, list.length - 10);   // a phone's old subscriptions, long replaced
    savePushes();
    return send(res, 200, { ok: true });
  }
  if (p === '/api/push/unsubscribe' && req.method === 'POST') {
    const { endpoint } = await readBody(req);
    if (pushes.subs[uid]) { pushes.subs[uid] = pushes.subs[uid].filter(s => s.endpoint !== endpoint); savePushes(); }
    return send(res, 200, { ok: true });
  }
  if (p === '/api/push/test' && req.method === 'POST') {
    const n = await notify([uid], { title: 'Drive it', body: 'Notifications are on. You’ll hear about your week, the odometer at the turn of the year and car care here.', tag: 'test' });
    return send(res, 200, { sent: n });
  }
  // ---------- your own AI assistants: the link, keys you make, and disconnecting them (see mcp.js) ----------
  if (p === '/api/assistants' && req.method === 'GET') return send(res, 200, { url: mcp.address(req), list: mcp.mine(uid), prompts: mcp.prompts() });
  if (p === '/api/assistants/key' && req.method === 'POST') {
    const { name } = await readBody(req);
    try { return send(res, 200, { key: mcp.makeKey(uid, name), url: mcp.address(req) }); } catch (e) { return send(res, 400, { error: e.message }); }
  }
  if (p === '/api/assistants/remove' && req.method === 'POST') {
    const { id } = await readBody(req);
    if (typeof id !== 'string' || !id) return send(res, 400, { error: 'Pick an assistant.' });
    return send(res, 200, { ok: true, removed: mcp.removeMine(uid, id) });
  }
  // ---------- Drive it: the car, the year and the files for tax time ----------
  if (p === '/api/drive-hook' && req.method === 'POST') {   // make (or replace) the address the phone calls
    const t = newHook(uid), base = (process.env.PUBLIC_URL || `http://${req.headers.host}`).replace(/\/+$/, '');
    return send(res, 200, { on: `${base}/hook/drive/${t}?event=on`, off: `${base}/hook/drive/${t}?event=off` });
  }
  if (p === '/api/offer-hook' && req.method === 'POST') {   // make (or replace) the address the offer Shortcut calls
    const t = newOfferHook(uid), base = (process.env.PUBLIC_URL || `http://${req.headers.host}`).replace(/\/+$/, '');
    return send(res, 200, { url: `${base}/hook/offer/${t}` });
  }
  if (p === '/api/offer-hook' && req.method === 'DELETE') { delete users.users[uid].offerHook; saveUsers(); return send(res, 200, { ok: true }); }
  if (p === '/api/drive-hook' && req.method === 'DELETE') { delete users.users[uid].hook; saveUsers(); return send(res, 200, { ok: true }); }
  if (p === '/api/car' && req.method === 'GET') {   // the car's odometer and fuel, from Home it
    if (!homeLink(uid)) return send(res, 200, { linked: false });
    try { return send(res, 200, { linked: true, ...(await carReading(uid, url.searchParams.get('fresh') === '1' ? 0 : 2 * 60e3)) }); }
    catch (e) { return send(res, 200, { linked: true, error: e.message, code: e.code || null }); }
  }
  if (p === '/api/pay/from-budget' && req.method === 'POST') {   // pick up new deposits from the delivery apps now
    if (!budgetLink(uid)) return send(res, 200, { linked: false });
    try { return send(res, 200, { linked: true, ...(await payFromBudget(uid)) }); }
    catch (e) { return send(res, 200, { linked: true, error: e.message, code: e.code || null }); }
  }
  if (p === '/api/found' && req.method === 'GET') return send(res, 200, { found: Array.isArray(me.costFinds) ? me.costFinds : [] });
  if (p === '/api/found' && req.method === 'POST') { const b = await readBody(req); const r = takeFound(uid, b.h, b.work === true, String(b.kind || '')); return send(res, r.status, r.body); }
  if (p === '/api/summary' && req.method === 'GET') {
    const y = +url.searchParams.get('year') || new Date().getFullYear();
    const all = recordsOf(uid), s = settingsFor(uid);
    return send(res, 200, { year: y, summary: D.yearSummary(y, all, s), gst: D.gstWatch(D.earningsOf(all, s), Date.now(), s.gstRegistered) });
  }
  if (p === '/api/tax-pot' && req.method === 'POST') {   // send the set-aside to Budget it now
    if (!budgetLink(uid)) return send(res, 200, { linked: false });
    return send(res, 200, { linked: true, ...(await taxPotSync(uid)) });
  }
  const pk = p.match(/^\/api\/export\/pack-(\d{4})\.zip$/);
  if (pk) {
    const buf = taxPack(uid, +pk[1]);
    return out(res, 200, { 'Content-Type': 'application/zip', 'Content-Disposition': `attachment; filename="drive-it-taxes-${pk[1]}.zip"`, 'Cache-Control': 'no-store' }, buf);
  }
  const csv = p.match(/^\/api\/export\/(log|costs|batches)-(\d{4})\.csv$/);
  if (csv) {
    const body = (csv[1] === 'log' ? logCsv : csv[1] === 'costs' ? costsCsv : batchesCsv)(uid, +csv[2]);
    return out(res, 200, { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="drive-it-${csv[1]}-${csv[2]}.csv"`, 'Cache-Control': 'no-store' }, '\ufeff' + body);
  }

  // ---------- running it: the owner's admin tools ----------
  if (p.startsWith('/api/admin/')) {
    if (!isOwner(uid)) return send(res, 403, { error: 'Only the owner can do that.' });
    if (p === '/api/admin/overview') {
      flushDb();
      const pushOn = id => subsOf(id).length;
      const sessions = {}; for (const s of Object.values(users.sessions)) if (s.exp > Date.now()) sessions[s.uid] = (sessions[s.uid] || 0) + 1;
      const people = Object.entries(users.users).map(([id, u]) => ({ id, name: u.name, owner: !!u.owner, email: u.emailVerified ? u.email : null,
        hasPassword: !!u.hash, google: !!u.google, code: accounts.needsCode(id), createdAt: u.createdAt || null, lastSeen: u.lastSeen || null, push: pushOn(id), sessions: sessions[id] || 0, mcp: mcp.connected(id) }));
      let photos = 0, photoBytes = 0; for (const f of fs.readdirSync(PHOTO_DIR)) { try { photoBytes += fs.statSync(path.join(PHOTO_DIR, f)).size; photos++; } catch {} }
      const disk = diskUse();
      const invites = Object.values(users.invites || {}).filter(v => !v.used && v.exp > Date.now()).length;
      return send(res, 200, { people, backups: backupList().slice(0, 40), invites, alerts: ownerAlerts(),
        health: { version: VERSION, node: process.version, uptime: Date.now() - STARTED, dbBytes: fs.existsSync(DB_FILE) ? fs.statSync(DB_FILE).size : 0, docs: Object.keys(db.docs).length,
          photos, photoBytes, disk, lastBackupAt, backupError: backupState.error, copyDir: BACKUP_COPY_DIR, copyAt: copyState.at, copyError: copyState.error, copyLocked: !!BACKUP_PASSPHRASE,
          timeZone: serverZone(), tzSet: !!process.env.TZ, serverTime: localStamp(), publicUrl: process.env.PUBLIC_URL || null, email: !!process.env.RESEND_API_KEY, google: !!process.env.GOOGLE_CLIENT_ID, listeners: listeners.size, dataDir: DATA_DIR } });
    }
    if (p === '/api/admin/reset-link' && req.method === 'POST') {
      const { id } = await readBody(req); if (!userOf(id)) return send(res, 404, { error: 'No such person.' });
      return send(res, 200, { url: accounts.resetLink(req, id), name: userOf(id).name });
    }
    if (p === '/api/admin/remove' && req.method === 'POST') {
      const { id } = await readBody(req); if (!userOf(id)) return send(res, 404, { error: 'No such person.' });
      if (id === uid) return send(res, 400, { error: 'You can’t remove yourself. Make someone else the owner first.' });
      const r = removeUser(id);
      return send(res, 200, { ok: true, ...r });
    }
    if (p === '/api/admin/owner' && req.method === 'POST') {
      const { id, owner } = await readBody(req); if (!userOf(id)) return send(res, 404, { error: 'No such person.' });
      if (!owner && userOf(id).owner && Object.values(users.users).filter(x => x.owner).length === 1) return send(res, 400, { error: 'Drive it needs at least one owner.' });
      users.users[id].owner = !!owner; saveUsers();
      return send(res, 200, { ok: true });
    }
    if (p === '/api/admin/rename' && req.method === 'POST') {
      const { id, name } = await readBody(req); const n = String(name || '').trim().replace(/\s+/g, ' ').slice(0, 30);
      if (!userOf(id) || !n) return send(res, 400, { error: 'Give a name.' });
      const taken = findUser(n); if (taken && taken[0] !== id) return send(res, 400, { error: 'Someone already has that name.' });
      users.users[id].name = n; saveUsers();
      return send(res, 200, { ok: true });
    }
    if (p === '/api/admin/signout' && req.method === 'POST') {
      const { id } = await readBody(req);
      return send(res, 200, { ok: true, sessions: endSessions(id, { assistants: true }) });
    }
    if (p === '/api/admin/code-off' && req.method === 'POST') {   // someone lost the phone with their authenticator app
      const { id } = await readBody(req); if (!userOf(id)) return send(res, 404, { error: 'No such person.' });
      return send(res, 200, { ok: true, was: accounts.codeOff(id) });
    }
    if (p === '/api/admin/copy-now' && req.method === 'POST') {
      if (!BACKUP_COPY_DIR) return send(res, 400, { error: 'No second backup place is set. Add BACKUP_COPY_DIR to drive-it.env and restart.' });
      const st = copyOut(true);
      return st.error ? send(res, 500, { error: st.error }) : send(res, 200, { ok: true, at: st.at });
    }
    if (p === '/api/admin/update') return send(res, 200, await latestRelease());
    if (p === '/api/admin/alerts' && req.method === 'GET') return send(res, 200, { alerts: ownerAlerts() });
    if (p === '/api/admin/alerts/dismiss' && req.method === 'POST') { recovered = []; try { fs.unlinkSync(RECOVERED_FILE); } catch {} return send(res, 200, { ok: true }); }
    if (p === '/api/admin/backup' && (req.method === 'GET' || req.method === 'POST')) {
      // GET ?lock=1 locks it with BACKUP_PASSPHRASE; POST {passphrase} locks it with one typed in. Written to disk, then sent.
      let pass = '';
      if (req.method === 'POST') { const { passphrase } = await readBody(req); pass = String(passphrase || ''); if (pass.length < 8) return send(res, 400, { error: 'Use at least 8 characters for the passphrase.' }); }
      else if (url.searchParams.get('lock') === '1') { if (!BACKUP_PASSPHRASE) return send(res, 400, { error: 'No BACKUP_PASSPHRASE is set.' }); pass = BACKUP_PASSPHRASE; }
      const tmp = workFile('download');
      try { writeBackup(tmp, { pass }); } catch (e) { return send(res, e.storage && /^E(NOSPC|DQUOT|ROFS|IO)$/.test(e.code || '') ? 507 : 500, { error: e.storage ? e.storageMessage : e.message }); }
      res.writeHead(200, { ...SECURITY, 'Content-Type': pass ? 'application/octet-stream' : 'application/zip', 'Content-Length': fs.statSync(tmp).size,
        'Content-Disposition': `attachment; filename="drive-it-backup-${localDay()}.${pass ? 'locked' : 'zip'}"`, 'Cache-Control': 'no-store' });
      const rs = fs.createReadStream(tmp), gone = () => fs.rm(tmp, { force: true }, () => {});
      rs.on('error', () => res.destroy()); res.on('close', gone); rs.pipe(res);
      return;
    }
    const bk = p.match(/^\/api\/admin\/backup\/(db(?:-weekly)?-\d{4}-\d\d-\d\d(?:-\d{4})?\.json)$/);
    if (bk) { const fp = path.join(BACKUP_DIR, bk[1]); if (!fs.existsSync(fp)) return send(res, 404, { error: 'not found' });
      return out(res, 200, { 'Content-Type': 'application/json', 'Content-Disposition': `attachment; filename="${bk[1]}"`, 'Cache-Control': 'no-store' }, fs.readFileSync(fp)); }
    if (p === '/api/admin/restore' && req.method === 'POST') {
      // The upload goes to a work file as it arrives, then restoreFile checks all of it before anything is replaced.
      let pass = ''; try { pass = decodeURIComponent(String(req.headers['x-backup-passphrase'] || '')); } catch {}
      const tmp = workFile('upload');
      try {
        try { await receiveToFile(req, tmp, 400e6); } catch (e) { return send(res, e.tooBig ? 413 : 507, { error: e.tooBig ? e.message : diskMessage(e) }); }
        const r = restoreFile(tmp, pass);
        return send(res, 200, { ok: true, ...r });
      } catch (e) {
        if (e.locked) return send(res, 401, { error: e.message, locked: true });
        if (e.storage || /^E(NOSPC|DQUOT|ROFS|IO)$/.test(e.code || '')) return send(res, 507, { error: diskMessage(e) });
        return send(res, 400, { error: e.message || 'Couldn’t restore that.' });
      } finally { fs.rm(tmp, { force: true }, () => {}); }
    }
    if (p === '/api/admin/test-push' && req.method === 'POST') { const n = await notify(Object.keys(users.users), { title: 'Drive it check', body: `${nameFor(uid)} is checking that notifications work.`, tag: 'admin-test' }); return send(res, 200, { sent: n }); }
    return send(res, 404, { error: 'not found' });
  }

  // ---------- your own data: take a copy, or delete it ----------
  if (p === '/api/me/export') {
    const stamp = localDay();
    return out(res, 200, { 'Content-Type': 'application/json', 'Content-Disposition': `attachment; filename="drive-it-my-data-${stamp}.json"`, 'Cache-Control': 'no-store' }, JSON.stringify(myData(uid), null, 2));
  }
  if (p === '/api/me/delete' && req.method === 'POST') {
    const { password, confirm } = await readBody(req);
    const wait = tooManyTries(req, uid); if (wait) return send(res, 429, { error: wait });
    if (me.hash ? !checkPw(String(password || ''), me) : String(confirm || '').trim().toLowerCase() !== me.name.toLowerCase()) {
      noteMiss(req, uid);
      return send(res, 401, { error: me.hash ? 'That password isn’t right.' : 'Type your sign-in name to confirm.' });
    }
    if (onlyOwner(uid)) return send(res, 400, { error: 'You’re the only owner. Make someone else the owner first.' });
    const r = forgetPerson(uid);
    setCookie(req, res, '', 0);
    return send(res, 200, { ok: true, ...r });
  }
  if (p === '/api/me') return send(res, 200, { uid, name: me.name, isOwner: !!me.owner, version: VERSION, homeLinked: !!homeLink(uid), budgetLinked: !!budgetLink(uid), paySync: me.paySync || null, found: Array.isArray(me.costFinds) ? me.costFinds : [], driveHook: !!(me.hook), offerHook: !!(me.offerHook),
    carOk: me.carOk || null, taxPot: { at: me.taxPotAt || null, said: me.taxPotSaid || null, error: me.taxPotError || null, ...inTaxPot(me) } });
  if (p === '/api/doc') {
    const dp = url.searchParams.get('path');
    if (!validPath(dp) || segs(dp).length % 2) return send(res, 400, { error: 'bad path' });
    if (!canRead(uid, dp)) return send(res, 403, { error: 'not allowed' });
    return send(res, 200, { data: db.docs[dp] ?? null });
  }
  if (p === '/api/col') {
    const cp = url.searchParams.get('path');
    if (!validPath(cp) || !(segs(cp).length % 2)) return send(res, 400, { error: 'bad path' });
    if (!canRead(uid, cp)) return send(res, 403, { error: 'not allowed' });
    const prefix = cp + '/', docs = [];
    for (const [k, v] of Object.entries(db.docs))
      if (k.startsWith(prefix) && !k.slice(prefix.length).includes('/') && canRead(uid, k)) docs.push({ id: k.slice(prefix.length), data: v });
    return send(res, 200, { docs });
  }
  // One change, or several that belong together (a shift and its batches): either all of them are saved or none.
  if ((p === '/api/write' || p === '/api/batch') && req.method === 'POST') {
    const { ops } = await readBody(req);
    const r = writeOps(uid, ops);
    return send(res, r.status, r.body);
  }
  if (p === '/api/events') {
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
    res.write(`: hi\nevent: hello\ndata: ${JSON.stringify({ version: VERSION })}\n\n`);
    listeners.set(res, uid); streamToken.set(res, cookies(req).di ? sessionKey(cookies(req).di) : null);
    req.on('close', () => { listeners.delete(res); streamToken.delete(res); });
    return;
  }
  send(res, 404, { error: 'not found' });
}

// a friend request or a hand-over for someone: their open pages look at what's waiting right away, not at the next check
const inboxFor = uids => { for (const [res, who] of listeners) if (uids.includes(who)) res.write('event: inbox\ndata: {}\n\n'); };
const accounts = require('./accounts')({ appName: 'Drive it', envFile: 'drive-it.env', cookieName: 'di', tagline: 'by Budget it',
  users: () => users, saveUsers, endSessions, docs: () => db.docs, saveDb, broadcast, hashPw, findUser,
  setCookie, cookies, clientIp, misses, noteMiss, tooManyTries, slowDown, nameFor, readBody, send, file, secure, SESSION_DAYS,
  notify: (uids, msg) => { inboxFor(uids); return notify(uids, msg); } });

// The numbers (drive.js) as the page loads them: the same file the server uses.
const DRIVE_JS = fs.readFileSync(path.join(__dirname, 'drive.js'));

// AI assistant connector (Muse, Claude...): see mcp.js
const mcp = require('./mcp')({ DATA_DIR, db: () => db, users: () => users, saveDb, broadcast, writeOps, saveFor, recordsOf, settingsFor, openShift, newId, carReading, homeLink, budgetLink, payFromBudget, takeFound, checkOfferText,
  nameFor, cad, segs, secure, findUser, tooManyTries, checkLogin, noteMiss, slowDown, clientIp, version: VERSION, localDay,
  needsCode: uid => accounts.needsCode(uid), checkCode: (uid, code) => accounts.checkCode(uid, code),
  // who is signed in to the app in this browser, for one-tap "Allow" on the connect page
  // a handed-over sign-in (s.ho) can't approve an assistant with one tap: the page asks for the name and password instead
  session: req => { const t = cookies(req).di, s = sessionGet(users, t); return s && !s.ho && s.exp > Date.now() && userOf(s.uid) ? { uid: s.uid, key: sessionKey(t), name: users.users[s.uid].name } : null; } });

// For the tests (node --test test/*.test.js).
module.exports = { taxPack, taxPotSync, inTaxPot, stampJob, ipBytes, trustList, makeClientIp, isLocalReq, fromElsewhere, zipWrite, zipRead, crc32, newerThan, lockBuf, lockSession, unlockBuf, isLocked, dataProblem, localDay, recordProblem };

if (require.main === module) {
  if (process.argv[2]) {
    cli(process.argv.slice(2));
  } else {
    if (!Object.keys(users.users).length) console.log('No users yet. Add one with: node server.js add-user YOURNAME');
    if (+process.versions.node.split('.')[0] < 22) console.log(`Heads-up: this is Node ${process.version}. Drive it is tested on Node 22 and 24; older ones no longer get security fixes.`);
    claimLock(); process.on('exit', dropLock);
    for (const f of fs.readdirSync(WORK_DIR)) fs.rm(path.join(WORK_DIR, f), { force: true }, () => {});   // left by a crash
    if (process.env.TZ === undefined && serverZone() === 'UTC') console.log('Heads-up: the clock here is on UTC. Set TZ (for example TZ=America/Toronto) so shifts, reminders and "today" follow your time.');
    backup(true); setInterval(() => backup(false), 60 * 60e3);   // a copy at every start, then every 6 hours
    setInterval(() => reminders().catch(e => console.error(e)), 10 * 60e3);
    setInterval(() => payFromBudgetAll().catch(e => console.error(e)), 6 * 3600e3); setTimeout(() => payFromBudgetAll().catch(e => console.error(e)), 60e3); setTimeout(() => reminders().catch(e => console.error(e)), 5000);
    setInterval(() => { for (const res of listeners.keys()) res.write(': ping\n\n'); }, 25000);
    http.createServer((req, res) => handle(req, res).catch(e => { if (e && e.badRequest) { if (!res.headersSent) send(res, 400, { error: 'That request wasn’t readable.' }); return; }
      console.error(e); if (!res.headersSent) e && e.storage ? send(res, 507, { error: e.storageMessage }) : send(res, 500, { error: 'server error' }); }))
      .listen(PORT, HOST, () => console.log(`Drive it ${VERSION} running at http://${HOST}:${PORT}`));
  }
}
