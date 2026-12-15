const fs = require('fs');
const path = require('path');

function parseAsar(filePath) {
  const buf = fs.readFileSync(filePath);
  const start = buf.indexOf('{"files"');
  let depth = 0, end = -1;
  for (let i = start; i < buf.length; i++) {
    const c = buf[i];
    if (c === 0x7b) depth++;
    else if (c === 0x7d) { depth--; if (depth === 0) { end = i + 1; break; } }
  }
  const header = JSON.parse(buf.slice(start, end).toString('utf8'));
  let base = end;
  while (base % 4 !== 0) base++;
  return { buf, header, base };
}
function listFiles(node, prefix, out) {
  for (const [name, info] of Object.entries(node.files || {})) {
    const p = prefix ? prefix + '/' + name : name;
    if (info.files) listFiles(info, p, out);
    else out.push({ path: p, offset: parseInt(info.offset, 10) || 0, size: parseInt(info.size, 10) || 0, unpacked: !!info.unpacked });
  }
  return out;
}
function readFile(asar, filePath) {
  const files = listFiles(asar.header, '', []);
  const f = files.find(x => x.path === filePath);
  if (!f) throw new Error('not found ' + filePath);
  const s = asar.base + f.offset;
  return asar.buf.slice(s, s + f.size).toString('utf8');
}

const appAsar = parseAsar('C:/Users/Demondra/AppData/Local/Programs/deepai-code-desktop/resources/app.asar');
const main = readFile(appAsar, 'apps/desktop/dist-electron/main.cjs');
fs.writeFileSync('main_extracted.cjs', main);
console.log('main.cjs chars:', main.length);

try {
  const preload = readFile(appAsar, 'apps/desktop/dist-electron/preload.cjs');
  fs.writeFileSync('preload_extracted.cjs', preload);
  console.log('preload.cjs chars:', preload.length);
} catch (e) { console.log('preload err', e.message); }

try {
  const boot = readFile(appAsar, 'apps/desktop/dist-electron/boot.cjs');
  console.log('\n===== boot.cjs =====\n' + boot.slice(0, 4000));
} catch (e) { console.log('boot err', e.message); }

// Dump regions around markers
const markers = [
  'managed/control.ts', 'managed/setup.ts', 'deepAIFetch.ts',
  'CONTROL_ORIGIN', 'enrollment_id', 'verification_uri',
  'publishableKey', 'frontendApi', 'setupAuthorization',
  'deepai-code-setup-v1', 'signingPrivateKey',
];
for (const mk of markers) {
  let idx = 0, n = 0;
  while (true) {
    const i = main.indexOf(mk, idx);
    if (i < 0) break;
    n++;
    if (n <= 2) {
      const s = Math.max(0, i - 1200), e = Math.min(main.length, i + 3500);
      fs.writeFileSync('ctx_' + mk.replace(/[^a-zA-Z0-9]/g, '_') + '_' + n + '.txt', main.slice(s, e));
    }
    idx = i + mk.length;
  }
  console.log(mk + ' occurrences=' + n);
}
console.log('done');
