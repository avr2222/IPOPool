#!/usr/bin/env node
// Precompile and bundle src/*.jsx into compact route-split bundles under build/
// so the browser avoids Babel-standalone, excessive HTTP round-trips, and
// downloading admin-only screens on the member portal.
//
//   npm ci        (once, to get @babel/core + @babel/preset-react)
//   npm run build (regenerate build/*.js after editing any src/*.jsx)
//
// IMPORTANT: build/*.js is generated — never edit it by hand; edit src/*.jsx
// and re-run the build.
const fs = require('fs');
const path = require('path');
const babel = require('@babel/core');

const SRC = path.join(__dirname, 'src');
const OUT = path.join(__dirname, 'build');

// Route-split bundles:
//   core         always loaded (shared primitives, login, app shell)
//   member       loaded only for #/me, #/apply/<id>, or Member Login
//   admin        loaded only for the admin app
//   tweaks-panel lazy-loaded only if __activate_edit_mode is sent by host
const BUNDLES = {
  core: ['components', 'screens-auth', 'app'],
  member: ['screens-member'],
  admin: [
    'charts', 'screens-dashboard', 'screens-ipo', 'screens-pool',
    'screens-settle', 'screens-manage', 'screens-settings',
  ],
  'tweaks-panel': ['tweaks-panel'],
};

fs.mkdirSync(OUT, { recursive: true });

// Remove obsolete per-file outputs from earlier builds so build/ stays clean.
const expectedFiles = new Set(Object.keys(BUNDLES).map(k => k + '.js'));
for (const existing of fs.readdirSync(OUT)) {
  if (existing.endsWith('.js') && !expectedFiles.has(existing)) {
    fs.unlinkSync(path.join(OUT, existing));
  }
}

let total = 0;
for (const [bundleName, files] of Object.entries(BUNDLES)) {
  const parts = [];
  for (const name of files) {
    const srcPath = path.join(SRC, name + '.jsx');
    const code = fs.readFileSync(srcPath, 'utf8');
    const out = babel.transformSync(code, {
      filename: srcPath,
      presets: [['@babel/preset-react', { runtime: 'classic', useSpread: true }]],
      compact: true,
      comments: false,
      sourceMaps: false,
      // Keep non-ASCII text (₹, ·, …) literal instead of \uXXXX escapes, so the
      // output doesn't churn between Babel versions.
      generatorOpts: { jsescOption: { minimal: true } },
    }).code;
    // Wrap each file in an IIFE so top-level const/let/helpers never collide
    // when concatenated; every module exports via Object.assign(window, ...).
    parts.push('(function(){\n' + out + '\n})();');
  }
  const header = '// GENERATED from src/*.jsx by build.js — do not edit.\n';
  const body = header + parts.join('\n') + '\n';
  const dest = path.join(OUT, bundleName + '.js');
  fs.writeFileSync(dest, body);
  const bytes = Buffer.byteLength(body);
  total += bytes;
  console.log('  ' + files.join(', ').padEnd(48) + ' -> build/' + bundleName + '.js (' + (bytes / 1024).toFixed(1) + 'KB)');
}
console.log('Built ' + Object.keys(BUNDLES).length + ' bundles, ' + (total / 1024).toFixed(0) + 'KB total.');
