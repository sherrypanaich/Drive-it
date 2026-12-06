// safefetch.js: read a web address that someone else chose, without letting it point Split it at this computer or
// the home network. Split it runs at home, next to the router and the other apps, so an address like
// http://192.168.0.1/ or http://localhost:8000/ must not be fetched on someone's say-so. Used for the assistant
// connector's Client ID Metadata Documents (mcp.js), where an assistant's client id is a web address to read.
//
// The name is looked up once, every address it gives is checked, and the connection is then made to exactly that
// checked address (so a name that answers "public" first and "private" a moment later gets nowhere). Redirects
// are followed by hand, at most three, each one checked the same way. `allowPrivate` turns the check off, for an
// assistant that really does live on the home network (CIMD_PRIVATE=yes in drive-it.env).
'use strict';
const dns = require('dns');
const net = require('net');
const http = require('http');
const https = require('https');
const zlib = require('zlib');

const NETS = ['0.0.0.0/8', '10.0.0.0/8', '100.64.0.0/10', '127.0.0.0/8', '169.254.0.0/16', '172.16.0.0/12', '192.0.0.0/24', '192.168.0.0/16', '198.18.0.0/15', '224.0.0.0/3',
  '::/128', '::1/128', '64:ff9b::/96', 'fc00::/7', 'fe80::/10', 'fec0::/10', 'ff00::/8'];
const LIST = new net.BlockList();
for (const x of NETS) { const [a, n] = x.split('/'); LIST.addSubnet(a, +n, net.isIP(a) === 6 ? 'ipv6' : 'ipv4'); }
// True for an address on this computer, the home network, or anywhere else that isn't the open internet.
function internal(addr) {
  let a = String(addr || '').replace(/^\[|\]$/g, '').replace(/%.*$/, '');
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(a); if (mapped) a = mapped[1];
  const f = net.isIP(a); if (!f) return true;
  if (f === 6 && /^::ffff:/i.test(a)) return true;   // any other way of writing an IPv4 address inside IPv6
  return LIST.check(a, f === 6 ? 'ipv6' : 'ipv4');
}
const refuse = msg => Object.assign(new Error(msg), { refused: true });

// Where to connect for this address: { address, family }, checked. Throws when it isn't allowed.
async function resolve(u, allowPrivate) {
  const host = u.hostname.replace(/^\[|\]$/g, '').replace(/\.$/, '').toLowerCase();
  if (net.isIP(host)) { if (!allowPrivate && internal(host)) throw refuse('That address is on this computer or the home network.'); return { address: host, family: net.isIP(host) }; }
  if (!allowPrivate && (host === 'localhost' || host.endsWith('.localhost'))) throw refuse('That address is on this computer or the home network.');
  const found = await dns.promises.lookup(host, { all: true });
  if (!found.length) throw new Error('not found');
  if (!allowPrivate && found.some(f => internal(f.address))) throw refuse('That address is on this computer or the home network.');
  return found[0];
}
function once(u, to, { timeout, max, headers }) {
  return new Promise((done, fail) => {
    const lib = u.protocol === 'https:' ? https : http;
    const req = lib.request(u, { method: 'GET', headers: { 'Accept-Encoding': 'gzip, identity', ...headers },
      // connect to the address that was checked, whatever the name says now
      lookup: (h, o, cb) => (o && o.all ? cb(null, [{ address: to.address, family: to.family }]) : cb(null, to.address, to.family)) }, res => {
      const chunks = []; let n = 0;
      res.on('data', c => { n += c.length; if (n > max) req.destroy(new Error('too big')); else chunks.push(c); });
      res.on('error', fail);
      res.on('end', () => {
        let buf = Buffer.concat(chunks);
        try { if (/gzip/i.test(res.headers['content-encoding'] || '')) buf = zlib.gunzipSync(buf, { maxOutputLength: max }); } catch (e) { return fail(new Error('too big')); }
        done({ status: res.statusCode, location: res.headers.location, text: buf.toString('utf8') });
      });
    });
    const t = setTimeout(() => req.destroy(new Error('timed out')), timeout);
    req.on('close', () => clearTimeout(t));
    req.on('error', fail);
    req.end();
  });
}
// -> { ok, status, text }. Throws when the address isn't allowed (err.refused), can't be reached, or is too big.
async function getText(address, { timeout = 15000, max = 8e6, allowPrivate = false, headers = {}, hops = 3 } = {}) {
  let u = new URL(String(address));
  for (let i = 0; ; i++) {
    if (!/^https?:$/.test(u.protocol) || u.username || u.password) throw refuse('That address doesn’t look right.');
    const r = await once(u, await resolve(u, allowPrivate), { timeout, max, headers });
    if (r.status >= 300 && r.status < 400 && r.location) {
      if (i >= hops) throw new Error('too many redirects');
      u = new URL(r.location, u); continue;
    }
    return { ok: r.status >= 200 && r.status < 300, status: r.status, text: r.text };
  }
}
module.exports = { getText, internal };
