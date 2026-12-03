// Makes the program's icons from the app icon, on Windows:
//   node _Dashboard/dev/make-icons.js [picture]
// The picture (packaging/icon.png unless another is named; the menu's white logo would vanish
// on light backgrounds) is scaled onto clear squares of
// 16 to 256 pixels by Windows' own image library (PowerShell's System.Drawing), then:
//   packaging/windows/octapu.ico   every size in one icon, for Octapu.exe, its shortcuts and the installer
//   packaging/linux/octapu.png     the 256 pixel square, for the Linux menu entry
//   public/favicon.ico             the same icon, for the app's window, browser tabs and the taskbar
//   public/img/app-icon-192.png, -512.png and -1024.png, for public/manifest.webmanifest, so a browser
//                                  installing or pinning the app has a large logo to use
// Both are kept in the project, so builds elsewhere (such as GitHub's) don't need to remake them.
// Run it again after changing packaging/icon.png.
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const DASHBOARD_DIR = path.resolve(__dirname, '..');
const SIZES = [16, 24, 32, 48, 64, 128, 192, 256, 512, 1024];
// An .ico holds up to 256 pixels; 192, 512 and 1024 are for the app manifest.
const ICO_SIZES = [16, 24, 32, 48, 64, 128, 256];

// Each size as a PNG, centred on a clear square so a wide logo keeps its shape.
function scaledPngs(source, work) {
  const script = [
    'Add-Type -AssemblyName System.Drawing',
    `$logo = [System.Drawing.Image]::FromFile('${source.replace(/'/g, "''")}')`,
    `foreach ($size in @(${SIZES.join(',')})) {`,
    '  $square = New-Object System.Drawing.Bitmap $size, $size',
    '  $g = [System.Drawing.Graphics]::FromImage($square)',
    '  $g.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic',
    '  $g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::HighQuality',
    '  $g.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality',
    '  $g.Clear([System.Drawing.Color]::Transparent)',
    '  $scale = [Math]::Min($size / $logo.Width, $size / $logo.Height)',
    '  $w = [int][Math]::Round($logo.Width * $scale); $h = [int][Math]::Round($logo.Height * $scale)',
    '  $g.DrawImage($logo, [int](($size - $w) / 2), [int](($size - $h) / 2), $w, $h)',
    `  $square.Save((Join-Path '${work.replace(/'/g, "''")}' "$size.png"), [System.Drawing.Imaging.ImageFormat]::Png)`,
    '  $g.Dispose(); $square.Dispose()',
    '}',
    '$logo.Dispose()',
  ].join('\n');
  execFileSync('powershell', ['-NoProfile', '-NonInteractive', '-Command', script], { stdio: 'inherit' });
  return SIZES.map((size) => ({ size, png: fs.readFileSync(path.join(work, size + '.png')) }));
}

// An .ico holding each PNG as it is, which Windows Vista and later read at every size.
function icoOf(images) {
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0); // reserved
  header.writeUInt16LE(1, 2); // an icon
  header.writeUInt16LE(images.length, 4);
  let offset = 6 + images.length * 16;
  const entries = images.map(({ size, png }) => {
    const entry = Buffer.alloc(16);
    entry.writeUInt8(size >= 256 ? 0 : size, 0); // 0 means 256
    entry.writeUInt8(size >= 256 ? 0 : size, 1);
    entry.writeUInt8(0, 2); // no palette
    entry.writeUInt8(0, 3);
    entry.writeUInt16LE(1, 4); // colour planes
    entry.writeUInt16LE(32, 6); // bits per pixel
    entry.writeUInt32LE(png.length, 8);
    entry.writeUInt32LE(offset, 12);
    offset += png.length;
    return entry;
  });
  return Buffer.concat([header, ...entries, ...images.map((i) => i.png)]);
}

function main() {
  if (process.platform !== 'win32') throw new Error('This uses Windows\' own image library, so run it on Windows.');
  const source = path.resolve(process.argv[2] || path.join(DASHBOARD_DIR, 'packaging', 'icon.png'));
  if (!fs.existsSync(source)) throw new Error('No picture at ' + source);
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'octapu-icons-'));
  try {
    const images = scaledPngs(source, work);
    const ico = path.join(DASHBOARD_DIR, 'packaging', 'windows', 'octapu.ico');
    const png = path.join(DASHBOARD_DIR, 'packaging', 'linux', 'octapu.png');
    const icoImages = images.filter((i) => ICO_SIZES.includes(i.size));
    fs.writeFileSync(ico, icoOf(icoImages));
    fs.writeFileSync(path.join(DASHBOARD_DIR, 'public', 'favicon.ico'), icoOf(icoImages));
    for (const size of [192, 512, 1024]) fs.writeFileSync(path.join(DASHBOARD_DIR, 'public', 'img', `app-icon-${size}.png`), images.find((i) => i.size === size).png);
    fs.writeFileSync(png, images.find((i) => i.size === 256).png);
    console.log('Made ' + path.relative(DASHBOARD_DIR, ico) + ' (' + ICO_SIZES.join(', ') + ' pixels), public/favicon.ico, public/img/app-icon-192.png, -512.png and -1024.png, and ' + path.relative(DASHBOARD_DIR, png));
  } finally {
    fs.rmSync(work, { recursive: true, force: true });
  }
}

try {
  main();
} catch (err) {
  console.error(err.message);
  process.exitCode = 1;
}
