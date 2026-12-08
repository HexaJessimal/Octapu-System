// Where the app keeps its own settings and where it finds the user's data, for running as an
// installed app (launcher.js). Node built-ins only, and nothing here touches the data itself.
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');

// The settings file: %APPDATA%\Octapu\config.json on Windows, ~/.config/octapu/config.json
// (or under XDG_CONFIG_HOME) elsewhere.
function configPath(env = process.env) {
  if (process.platform === 'win32') return path.join(env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming'), 'Octapu', 'config.json');
  return path.join(env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config'), 'octapu', 'config.json');
}

// The saved settings, or {} if there are none or they can't be read.
function readConfig(file = configPath()) {
  try {
    const config = JSON.parse(fs.readFileSync(file, 'utf8'));
    return config && typeof config === 'object' ? config : {};
  } catch {
    return {};
  }
}

// Only for this user to read, as it can hold Syncthing's API key.
function writeConfig(config, file = configPath()) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(config, null, 2) + '\n', { encoding: 'utf8', mode: 0o600 });
  fs.chmodSync(file, 0o600); // the mode above only applies to a new file
}

// The folder a new user is offered: Octapu in their Documents.
const suggestedDataDir = () => path.join(os.homedir(), 'Documents', 'Octapu');

// A `--name value` or `--name=value` argument, or null.
function argValue(argv, name) {
  const flag = '--' + name;
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === flag) return argv[i + 1] === undefined ? null : argv[i + 1];
    if (argv[i].startsWith(flag + '=')) return argv[i].slice(flag.length + 1);
  }
  return null;
}
const hasFlag = (argv, name) => argv.includes('--' + name);

// The data folder chosen on the command line or in the environment, or null. Running
// server.js directly only honours these, so an app's saved settings never redirect it.
function dataDirFrom(argv = process.argv, env = process.env) {
  const chosen = argValue(argv, 'data') || env.OCTAPU_DATA || null;
  return chosen ? path.resolve(chosen) : null;
}

// What a folder already holds, so choosing it never overwrites anything:
//   entities: it has an entities.csv, so it's an existing setup with its entities.
//   single:   it has one entity's folders (no entities.csv), used as the one entity.
//   empty:    it doesn't exist yet, or has nothing in it but hidden files.
//   other:    it has other things in it. It can still be used, as a new setup beside them.
function folderKind(dir) {
  let names;
  try {
    names = fs.readdirSync(dir);
  } catch (err) {
    if (err.code === 'ENOENT') return 'empty';
    throw err;
  }
  if (names.some((n) => n.toLowerCase() === 'entities.csv')) return 'entities';
  const ENTITY_SIGNS = ['_options', '_tentacles', '_networking', '_time_management', '_catalogs'];
  if (names.some((n) => ENTITY_SIGNS.includes(n.toLowerCase()))) return 'single';
  return names.some((n) => !n.startsWith('.')) ? 'other' : 'empty';
}

module.exports = { configPath, readConfig, writeConfig, suggestedDataDir, argValue, hasFlag, dataDirFrom, folderKind };
