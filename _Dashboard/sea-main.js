// The script built into the Octapu program (dev/build.js, Node's single executable
// applications). The app's own files sit beside the program in app/, so this loads
// launcher.js from there with an ordinary require, and everything after works as it does
// when run with node.
'use strict';

const path = require('path');
const { createRequire } = require('module');

process.env.OCTAPU_SEA = '1';
const appDir = path.join(path.dirname(process.execPath), 'app');
createRequire(path.join(appDir, 'launcher.js'))('./launcher.js');
