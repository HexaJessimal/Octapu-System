// The installed app's own controls: stopping it, and moving it to another data folder. They
// only work while launcher.js started the server (OCTAPU_APP), never when server.js is run
// directly, where the terminal is in charge.
'use strict';

const path = require('path');
const { spawn } = require('child_process');
const { readConfig, writeConfig, folderKind } = require('../appconfig');

const isApp = () => process.env.OCTAPU_APP === '1';
const NOT_APP = { code: 404, body: { error: 'Only the installed app can do that.' } };

// Answers first, then stops, so the page can say so.
function quitApp() {
  if (!isApp()) return NOT_APP;
  setTimeout(() => process.exit(0), 200);
  return { code: 200, body: { ok: true } };
}

// Saves the new folder and starts the app again on it (without another window), then stops.
// The launcher decides what to do with the folder: an existing setup is used as it is.
function changeDataFolder({ folder }) {
  if (!isApp()) return NOT_APP;
  const dir = folder.trim();
  if (!dir || !path.isAbsolute(dir)) return { code: 400, body: { error: 'Enter the full path of a folder, such as ' + (process.platform === 'win32' ? 'C:\\Users\\you\\Documents\\Octapu' : '/home/you/Documents/Octapu') + '.' } };
  let kind;
  try {
    kind = folderKind(path.resolve(dir));
  } catch (err) {
    return { code: 400, body: { error: 'That folder can\'t be opened (' + err.code + ').' } };
  }
  writeConfig(Object.assign(readConfig(), { dataDir: path.resolve(dir) }));
  const again = JSON.parse(process.env.OCTAPU_RESTART_ARGS || '[]');
  // Without the folder the launcher handed this server, so the new one reads the saved setting.
  const env = Object.assign({}, process.env);
  ['OCTAPU_DATA', 'OCTAPU_APP', 'OCTAPU_RESTART_ARGS'].forEach((name) => delete env[name]);
  spawn(process.execPath, [...again, '--wait-port', '--no-open'], { detached: true, stdio: 'ignore', env }).unref();
  setTimeout(() => process.exit(0), 300);
  return { code: 200, body: { ok: true, kind, folder: path.resolve(dir) } };
}

module.exports = { isApp, quitApp, changeDataFolder };
