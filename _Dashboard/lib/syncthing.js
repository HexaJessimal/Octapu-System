// This computer's Syncthing, when its address and API key have been saved on the Sync page:
// asking it to send each change straight away, and whether it's up to date. The settings are
// this computer's own, so they're in the app's config.json, never in the synced data.
'use strict';

const http = require('http');
const https = require('https');
const path = require('path');
const { readConfig, writeConfig } = require('../appconfig');
const { ROOT_DIR, isInside, onDiskChange } = require('./context');

const DEFAULT_URL = 'http://127.0.0.1:8384';
const LOOPBACK = new Set(['127.0.0.1', 'localhost', '[::1]']);
const TIMEOUT = 3000;
const SCAN_TIMEOUT = 60 * 1000; // it only answers once it has finished looking
const SCAN_WAIT = 300; // a save writes several files, so they're sent together
const SCAN_BATCH = 50;

let saved = null; // the settings, once read
function settings() {
  if (!saved) saved = Object.assign({ url: DEFAULT_URL, key: '' }, readConfig().syncthing);
  return saved;
}
const isConnected = () => Boolean(settings().key);

// An address on this computer, as "http://127.0.0.1:8384", or null. The key is never sent elsewhere.
function cleanUrl(text) {
  try {
    const url = new URL(text.trim());
    return ['http:', 'https:'].includes(url.protocol) && LOOPBACK.has(url.hostname) ? url.origin : null;
  } catch {
    return null;
  }
}

function request(method, rest, query = []) {
  const { url, key } = settings();
  const target = new URL(`/rest/${rest}`, url);
  query.forEach(([name, value]) => target.searchParams.append(name, value));
  return new Promise((resolve, reject) => {
    // Syncthing signs its own certificate, which is fine as it's on this computer.
    const client = target.protocol === 'https:' ? https : http;
    const req = client.request(target, { method, headers: { 'X-API-Key': key }, timeout: method === 'POST' ? SCAN_TIMEOUT : TIMEOUT, rejectUnauthorized: false }, (res) => {
      const chunks = [];
      res.on('data', (chunk) => chunks.push(chunk));
      res.on('error', reject);
      res.on('end', () => {
        if (res.statusCode === 401 || res.statusCode === 403) return reject(new Error('Syncthing refused the API key.'));
        if (res.statusCode !== 200) return reject(new Error(`Syncthing answered ${res.statusCode}.`));
        const text = Buffer.concat(chunks).toString('utf8').trim();
        try {
          resolve(text ? JSON.parse(text) : null);
        } catch {
          reject(new Error("That address isn't Syncthing's."));
        }
      });
    });
    req.on('timeout', () => req.destroy(new Error('Syncthing took too long to answer.')));
    req.on('error', (err) => reject(err.code === 'ECONNREFUSED' ? new Error("Syncthing isn't running.") : err));
    req.end();
  });
}

// The Syncthing folders that hold the data, or part of it, with their full paths.
let folders = null;
async function readFolders() {
  const [list, status] = await Promise.all([request('GET', 'config/folders'), request('GET', 'system/status')]);
  folders = list
    .map((f) => ({ id: f.id, label: f.label || f.id, paused: f.paused, devices: f.devices.map((d) => d.deviceID).filter((id) => id !== status.myID), dir: path.resolve(f.path.replace(/^~(?=[\\/]|$)/, () => status.tilde || '~')) }))
    .filter((f) => isInside(f.dir, ROOT_DIR) || isInside(ROOT_DIR, f.dir));
  return folders;
}

// ---------- sending changes straight away ----------

const waiting = new Set();
let timer = null;
onDiskChange((paths) => {
  if (!isConnected()) return;
  paths.filter((full) => isInside(ROOT_DIR, full) && !full.endsWith('.tmp')).forEach((full) => waiting.add(full));
  if (waiting.size && !timer) timer = setTimeout(sendWaiting, SCAN_WAIT);
});

// Without this Syncthing notices by itself, only later, so a failure doesn't matter.
async function sendWaiting() {
  const paths = [...waiting];
  waiting.clear();
  timer = null;
  try {
    const known = folders || (await readFolders());
    const subs = new Map();
    paths.forEach((full) => {
      // The innermost folder, when one is shared inside another.
      const folder = known.filter((f) => isInside(f.dir, full)).sort((a, b) => b.dir.length - a.dir.length)[0];
      if (folder) subs.set(folder.id, (subs.get(folder.id) || []).concat(path.relative(folder.dir, full).split(path.sep).join('/')));
    });
    for (const [id, list] of subs) {
      for (let i = 0; i < list.length; i += SCAN_BATCH) await request('POST', 'db/scan', [['folder', id], ...list.slice(i, i + SCAN_BATCH).map((sub) => ['sub', sub])]);
    }
  } catch {
    folders = null;
  }
}

// ---------- is it up to date? ----------

// `state` is off (not set up), error, disconnected, behind (others' changes are still coming),
// sending (they're still getting ours) or ok, and `text` says so.
let latest = { state: 'off', text: '' };
async function checkState() {
  latest = isConnected() ? await readState().catch((err) => ({ state: 'error', text: err.message })) : { state: 'off', text: '' };
  return latest;
}

async function readState() {
  const shared = await readFolders();
  if (!shared.length) return { state: 'error', text: "Syncthing is running, but it doesn't share this data folder." };
  const { connections } = await request('GET', 'system/connections');
  const online = (f) => f.devices.filter((id) => connections[id] && connections[id].connected && !connections[id].paused);
  const paused = shared.find((f) => f.paused);
  if (paused) return { state: 'disconnected', text: `${paused.label} is paused in Syncthing.` };
  if (shared.some((f) => !online(f).length)) return { state: 'disconnected', text: 'No other device is connected, so changes made elsewhere may be missing.' };
  let sending = 0;
  for (const f of shared) {
    const status = await request('GET', 'db/status', [['folder', f.id]]);
    if (status.state === 'error') return { state: 'error', text: `${f.label} has an error in Syncthing.` };
    const needed = status.needTotalItems || 0;
    if (needed) return { state: 'behind', text: `${needed} ${needed === 1 ? 'change is' : 'changes are'} still arriving from another device.` };
    for (const device of online(f)) {
      const done = await request('GET', 'db/completion', [['folder', f.id], ['device', device]]);
      sending += (done.needItems || 0) + (done.needDeletes || 0);
    }
  }
  if (sending) return { state: 'sending', text: 'Other devices are still receiving changes.' };
  return { state: 'ok', text: 'Up to date with every connected device.' };
}

// Saves the address and key, if Syncthing accepts them. A blank key keeps the one saved, and
// `forget` removes them.
async function saveSyncthing({ url, key, forget }) {
  const before = settings();
  const clean = forget ? DEFAULT_URL : cleanUrl(url);
  if (!clean) return { code: 400, body: { error: 'Enter an address on this computer, such as ' + DEFAULT_URL + '.' } };
  const next = { url: clean, key: forget ? '' : key.trim() || before.key };
  if (!forget && !/^[\x21-\x7e]+$/.test(next.key)) return { code: 400, body: { error: 'Enter the API key from Syncthing, under Actions > Settings > General.' } };
  saved = next;
  folders = null;
  if (!forget) {
    try {
      await readFolders();
    } catch (err) {
      saved = before;
      return { code: 400, body: { error: err.message } };
    }
  }
  const config = readConfig();
  if (forget) delete config.syncthing;
  else config.syncthing = next;
  writeConfig(config);
  await checkState();
  return { code: 200, body: { ok: true } };
}

// What pages are told: never the key itself.
const syncthingInfo = () => Object.assign({ connected: isConnected(), url: settings().url }, latest);

module.exports = { cleanUrl, checkState, syncthingInfo, saveSyncthing, isBehind: () => latest.state === 'behind' };
