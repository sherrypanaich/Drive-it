// vault.js: the one secret Drive it has to keep in a form it can read back (the key it uses to ask Home it for the
// car's odometer) is locked before it's written to the data folder. So a copy of users.json by itself, in a backup
// or a screenshot, gives nothing away. (The same file as Home it's, with its own key.)
//
// The key is data/secret.key, made the first time it's needed and readable by this user only. To keep the key
// out of the data folder, set DRIVE_IT_KEY in drive-it.env instead (any long sentence; never change it afterwards).
// Lose the key and Home it has to be linked again (`./apps link` in Home it's all-apps/).
'use strict';
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

module.exports = function vault(dataDir, env = process.env) {
  const keyFile = path.join(dataDir, 'secret.key');
  let key;
  // The key file, or null when there is none yet. One that is there but damaged throws: making a new key in its
  // place would lock away everything the old one sealed.
  function readKeyFile() {
    let raw; try { raw = fs.readFileSync(keyFile, 'utf8'); } catch (e) { if (e.code === 'ENOENT') return null; throw new Error(`Can’t read ${keyFile} (${e.code || e.message})`); }
    const k = Buffer.from(raw.trim(), 'base64');
    if (k.length !== 32 || !/^[A-Za-z0-9+/]+=*$/.test(raw.trim())) throw new Error(`${keyFile} is damaged`);
    return k;
  }
  function getKey() {
    if (key) return key;
    const fromEnv = String(env.DRIVE_IT_KEY || '').trim();
    if (fromEnv) return (key = crypto.createHash('sha256').update(fromEnv).digest());
    const found = readKeyFile(); if (found) return (key = found);
    const fresh = crypto.randomBytes(32);
    fs.mkdirSync(dataDir, { recursive: true });
    // 'wx' never writes over a key that appeared in the meantime
    try { fs.writeFileSync(keyFile, fresh.toString('base64'), { mode: 0o600, flag: 'wx' }); }
    catch (e) { if (e.code === 'EEXIST') return getKey(); throw e; }
    return (key = fresh);
  }
  const isSealed = v => typeof v === 'string' && v.startsWith('v1:');
  function seal(text) {
    const iv = crypto.randomBytes(12), c = crypto.createCipheriv('aes-256-gcm', getKey(), iv);
    const enc = Buffer.concat([c.update(String(text), 'utf8'), c.final()]);
    return 'v1:' + Buffer.concat([iv, c.getAuthTag(), enc]).toString('base64');
  }
  // Throws when the box was changed or was sealed with another key.
  function open(box) {
    const b = Buffer.from(String(box).replace(/^v1:/, ''), 'base64');
    const d = crypto.createDecipheriv('aes-256-gcm', getKey(), b.subarray(0, 12));
    d.setAuthTag(b.subarray(12, 28));
    return Buffer.concat([d.update(b.subarray(28)), d.final()]).toString('utf8');
  }
  return { seal, open, isSealed, keyFile };
};
