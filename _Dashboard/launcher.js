// Starts Octapu System as an installed app: finds the data folder (asking for one the first
// time), starts the server on a free port, and opens it in an app-style browser window. A
// second start just opens a window on the one already running.
//   node _Dashboard/launcher.js [--data <folder>] [--port <n>] [--no-open]
// The built program (dev/build.js) runs this file too. Running server.js directly still works
// as before and never reads the app's settings.
'use strict';

const fs = require('fs');
const path = require('path');
const http = require('http');
const net = require('net');
const { spawn } = require('child_process');
const { readConfig, writeConfig, suggestedDataDir, argValue, hasFlag, folderKind } = require('./appconfig');

const DASHBOARD_DIR = __dirname;
const PUBLIC_DIR = path.join(DASHBOARD_DIR, 'public');
const DEMO_DIR = path.join(DASHBOARD_DIR, 'defaults', 'demo');
const HOST = '127.0.0.1';
const APP_NAME = 'Octapu System';

// The built program passes its own arguments after its path; node passes them after this file's.
const args = process.argv.slice(2);
const FIRST_PORT = Number(argValue(args, 'port') || process.env.PMS_PORT) || 4173;
const PORTS_TO_TRY = 20;

// ---------- ports ----------

const isFree = (port) =>
  new Promise((resolve) => {
    const probe = net.createServer();
    probe.once('error', () => resolve(false));
    probe.once('listening', () => probe.close(() => resolve(true)));
    probe.listen(port, HOST);
  });

// Octapu's answer on a port (its /api/version), or null if something else, or nothing, is there.
const askVersion = (port) =>
  new Promise((resolve) => {
    const req = http.get({ host: HOST, port, path: '/api/version', timeout: 1500 }, (res) => {
      let body = '';
      res.on('data', (chunk) => (body += chunk));
      res.on('end', () => {
        try {
          const json = JSON.parse(body);
          resolve(json && json.app === APP_NAME ? json : null);
        } catch {
          resolve(null);
        }
      });
    });
    req.on('timeout', () => req.destroy());
    req.on('error', () => resolve(null));
  });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// The first free port from FIRST_PORT, or the port Octapu is already running on.
async function choosePort() {
  for (let port = FIRST_PORT; port < FIRST_PORT + PORTS_TO_TRY; port++) {
    if (await isFree(port)) return { port };
    if (await askVersion(port)) return { port, running: true };
  }
  throw new Error(`No free port between ${FIRST_PORT} and ${FIRST_PORT + PORTS_TO_TRY - 1}.`);
}

// After a restart (a new data folder), the old server is still stopping: wait for its port.
async function waitForPort(port) {
  for (let i = 0; i < 60; i++) {
    if (await isFree(port)) return;
    await sleep(250);
  }
  throw new Error(`Port ${port} is still in use.`);
}

// ---------- the window ----------

// The first of these programs that exists: a full path, or a name found on the PATH.
function findProgram(candidates) {
  const dirs = (process.env.PATH || '').split(path.delimiter).filter(Boolean);
  for (const candidate of candidates) {
    if (!candidate) continue;
    if (path.isAbsolute(candidate)) {
      if (fs.existsSync(candidate)) return candidate;
    } else {
      const found = dirs.map((dir) => path.join(dir, candidate)).find((full) => fs.existsSync(full));
      if (found) return found;
    }
  }
  return null;
}

// A browser in app mode, a window with no address bar or tabs: Chromium first, then Google
// Chrome, then Edge (on every Windows 10 and 11, so the usual one there); otherwise the default
// browser.
function openWindow(url) {
  const run = (cmd, list) => spawn(cmd, list, { detached: true, stdio: 'ignore', windowsHide: true }).on('error', () => {}).unref();
  if (process.platform === 'win32') {
    const roots = [process.env.LOCALAPPDATA, process.env.ProgramFiles, process.env['ProgramFiles(x86)']].filter(Boolean);
    const everywhere = (...parts) => roots.map((root) => path.join(root, ...parts));
    const browser = findProgram([
      ...everywhere('Chromium', 'Application', 'chrome.exe'),
      ...everywhere('Google', 'Chrome', 'Application', 'chrome.exe'),
      ...everywhere('Microsoft', 'Edge', 'Application', 'msedge.exe'),
    ]);
    return browser ? run(browser, ['--app=' + url]) : run('cmd', ['/c', 'start', '""', url]);
  }
  if (process.platform === 'darwin') return run('open', [url]);
  const browser = findProgram(['chromium', 'chromium-browser', 'google-chrome', 'google-chrome-stable', 'brave-browser', 'microsoft-edge']);
  return browser ? run(browser, ['--app=' + url]) : run('xdg-open', [url]);
}

// ---------- the data folder ----------

// Copies a folder's files into another, keeping anything already there.
function copyMissing(from, to) {
  fs.mkdirSync(to, { recursive: true });
  for (const entry of fs.readdirSync(from, { withFileTypes: true })) {
    const source = path.join(from, entry.name);
    const target = path.join(to, entry.name);
    if (entry.isDirectory()) copyMissing(source, target);
    else if (!fs.existsSync(target)) fs.copyFileSync(source, target);
  }
}

// A folder with no Octapu setup gets one: an entities.csv naming the user's own organisation,
// which the setup page then asks about, and the Demo one. An existing setup (an entities.csv,
// or one organisation's folders) is used just as it is, and nothing in it is touched.
function prepareDataFolder(dir) {
  const kind = folderKind(dir);
  if (kind === 'entities' || kind === 'single') return kind;
  fs.mkdirSync(dir, { recursive: true });
  const entities = path.join(dir, 'entities.csv');
  fs.writeFileSync(entities, 'Name,Directory\r\nMy Organisation,Organisation\r\nDemo,Demo\r\n', { flag: 'wx' });
  copyMissing(DEMO_DIR, dir);
  return kind;
}

// ---------- first run ----------

// Before there's a data folder, a small page on the port asks for one (public/first-run.html).
// It closes once one is chosen, and the app starts in its place on the same port.
function firstRun(port) {
  const STATIC = { '/': 'first-run.html', '/first-run.html': 'first-run.html', '/js/first-run.js': 'js/first-run.js', '/css/style.css': 'css/style.css', '/favicon.ico': 'favicon.ico', '/manifest.webmanifest': 'manifest.webmanifest', '/img/app-icon-192.png': 'img/app-icon-192.png', '/img/app-icon-512.png': 'img/app-icon-512.png', '/img/app-icon-1024.png': 'img/app-icon-1024.png' };
  const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.ttf': 'font/ttf', '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.png': 'image/png', '.webmanifest': 'application/manifest+json' };
  const send = (res, code, body, type = 'application/json; charset=utf-8') => {
    res.writeHead(code, { 'Content-Type': type, 'Cache-Control': 'no-store' });
    res.end(body);
  };
  const json = (res, code, value) => send(res, code, JSON.stringify(value));
  const sameOrigin = (req) => [`http://${HOST}:${port}`, `http://localhost:${port}`].includes(req.headers.origin || '');

  // Whether a typed folder can be used, and what's in it.
  function checkFolder(folder) {
    if (typeof folder !== 'string' || !folder.trim()) return { error: 'Enter a folder.' };
    if (!path.isAbsolute(folder.trim())) return { error: 'Enter the full path of a folder, starting from the drive or /.' };
    try {
      return { kind: folderKind(path.resolve(folder.trim())) };
    } catch (err) {
      return { error: `That folder can't be opened (${err.code}).` };
    }
  }

  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      const url = new URL(req.url, `http://${HOST}:${port}`);
      if (url.pathname === '/api/version') return json(res, 200, { app: APP_NAME, firstRun: true });
      if (url.pathname === '/api/first-run' && req.method === 'GET') return json(res, 200, { suggested: suggestedDataDir() });
      if (url.pathname === '/api/first-run' && req.method === 'POST') {
        if (!sameOrigin(req)) return json(res, 403, { error: 'Forbidden' });
        let body = '';
        req.on('data', (chunk) => (body += chunk));
        req.on('end', () => {
          let request;
          try {
            request = JSON.parse(body);
          } catch {
            return json(res, 400, { error: 'Invalid request' });
          }
          const result = checkFolder(request.folder);
          if (result.error || request.check) return json(res, result.error ? 400 : 200, result);
          const dir = path.resolve(request.folder.trim());
          writeConfig(Object.assign(readConfig(), { dataDir: dir }));
          json(res, 200, { ok: true, kind: result.kind });
          server.close(() => resolve(dir));
          server.closeAllConnections();
        });
        return;
      }
      // The page's own files, and the theme's colours: nothing else is served yet.
      if (url.pathname === '/api/colours.css') {
        const { parseColours, themeStylesheet } = require('./todos');
        const css = themeStylesheet(parseColours(fs.readFileSync(path.join(DASHBOARD_DIR, 'defaults', 'Colours.csv'), 'utf8')));
        return send(res, 200, css, TYPES['.css']);
      }
      const rel = STATIC[url.pathname] || (/^\/font\/[\w.-]+$/.test(url.pathname) ? url.pathname.slice(1) : null);
      if (!rel) return send(res, 404, 'Not found', 'text/plain');
      fs.readFile(path.join(PUBLIC_DIR, rel), (err, data) => (err ? send(res, 404, 'Not found', 'text/plain') : send(res, 200, data, TYPES[path.extname(rel)] || 'application/octet-stream')));
    });
    server.listen(port, HOST, () => {
      console.log(`Choose a data folder at http://${HOST}:${port}/`);
      if (!hasFlag(args, 'no-open')) openWindow(`http://${HOST}:${port}/`);
    });
  });
}

// ---------- start ----------

async function main() {
  // A restart for a new data folder takes over the same port once the old server lets go.
  let port;
  if (hasFlag(args, 'wait-port')) {
    port = FIRST_PORT;
    await waitForPort(port);
  } else {
    const chosen = await choosePort();
    if (chosen.running) {
      console.log(`${APP_NAME} is already running at http://${HOST}:${chosen.port}/`);
      if (!hasFlag(args, 'no-open')) openWindow(`http://${HOST}:${chosen.port}/`);
      return;
    }
    port = chosen.port;
  }

  // The folder given on the command line or in OCTAPU_DATA, else the one chosen before, else ask.
  const given = argValue(args, 'data') || process.env.OCTAPU_DATA;
  let dataDir = given ? path.resolve(given) : readConfig().dataDir || null;
  if (!dataDir) dataDir = await firstRun(port);
  const kind = prepareDataFolder(dataDir);
  console.log(kind === 'entities' || kind === 'single' ? `Using the Octapu setup in ${dataDir}` : `Started a new Octapu setup in ${dataDir}`);

  // A restart (the About page's new folder) runs the same program again, reading the new
  // folder from the settings, so --data isn't passed on.
  const keep = args.filter((arg, i) => !['--data', '--no-open', '--wait-port'].includes(arg) && args[i - 1] !== '--data' && !arg.startsWith('--data='));
  const sea = process.env.OCTAPU_SEA === '1';
  Object.assign(process.env, {
    OCTAPU_DATA: dataDir,
    PMS_PORT: String(port),
    PMS_HOST: HOST,
    OCTAPU_APP: '1',
    OCTAPU_RESTART_ARGS: JSON.stringify(sea ? keep : [path.join(DASHBOARD_DIR, 'launcher.js'), ...keep]),
  });
  const { ready } = require('./server.js');
  const { port: listening } = await ready;
  const url = `http://${HOST}:${listening}/`;
  console.log(`Keep this window open while you use ${APP_NAME}. Close it, or choose Quit in the menu, to stop.`);
  if (!hasFlag(args, 'no-open')) openWindow(url);
}

main().catch((err) => {
  console.error(`${APP_NAME} couldn't start: ${err.message}`);
  process.exitCode = 1;
});
