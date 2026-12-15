const fs = require('fs');
const path = require('path');

function parseAsar(filePath) {
  const buf = fs.readFileSync(filePath);
  // ASAR: first 8 bytes are pickle sizes; JSON header starts after.
  // Find '{"files"' and brace-match to end of header JSON.
  const start = buf.indexOf('{"files"');
  if (start < 0) throw new Error('header not found in ' + filePath);
  let depth = 0, end = -1;
  for (let i = start; i < buf.length; i++) {
    const c = buf[i];
    if (c === 0x7b) depth++;
    else if (c === 0x7d) { depth--; if (depth === 0) { end = i + 1; break; } }
  }
  const header = JSON.parse(buf.slice(start, end).toString('utf8'));
  // payload base: header end aligned to 4 (asar pads pickle to 4)
  let base = end;
  while (base % 4 !== 0) base++;
  return { buf, header, base, headerStart: start, headerEnd: end };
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
  if (!f) return null;
  if (f.unpacked) return null; // in .unpacked dir
  const start = asar.base + f.offset;
  return asar.buf.slice(start, start + f.size).toString('utf8');
}

const resDir = 'C:/Users/Demondra/AppData/Local/Programs/deepai-code-desktop/resources';
const targets = [
  { label: 'app.asar', file: path.join(resDir, 'app.asar') },
  { label: 'server.asar', file: path.join(resDir, 'server.asar') },
];

const keywords = [
  'deepai.org', 'api.deepai.org', 'api2.deepai.org',
  '/deepai_code/connect/', 'verification_uri', 'user_code', 'device_code',
  'enrollment_id', 'device_secret', 'expires_in',
  'DEEPAI_ORIGINS', 'CONTROL_ORIGIN', 'CONTROL_PREFIX',
  'clerk', 'Clerk', 'publishableKey', 'frontendApi',
  'access_token', 'refresh_token', 'id_token', 'Bearer',
  'Authorization', 'oauth', 'OAuth', 'authorize', 'token_endpoint',
  'passkey', 'WebAuthn', 'keyring', 'safeStorage', 'encryptString',
  'setupAuthorization', 'deepai-code-setup-v1', '/install',
  'expires_in', 'interval', 'poll(', 'grant_type',
];

for (const t of targets) {
  console.log('\n===== ' + t.label + ' =====');
  const asar = parseAsar(t.file);
  const files = listFiles(asar.header, '', []);
  console.log('files: ' + files.length + '  base=' + asar.base + ' header=' + asar.headerStart + '-' + asar.headerEnd);
  const jsFiles = files.filter(f => /\.(js|cjs|mjs)$/.test(f.path) && !f.unpacked);
  console.log('js files (packed): ' + jsFiles.length);
  for (const f of jsFiles) {
    console.log('  ' + f.path + '  size=' + f.size);
  }
  // String scan over whole buffer with file attribution
  const text = asar.buf.toString('latin1');
  const hits = new Map();
  for (const kw of keywords) {
    let from = 0, count = 0;
    while (true) {
      const idx = text.indexOf(kw, from);
      if (idx < 0) break;
      count++;
      from = idx + kw.length;
      // attribute to file containing this offset
      const rel = idx - asar.base;
      let owner = '(header/other)';
      if (rel >= 0) {
        for (const f of files) {
          if (rel >= f.offset && rel < f.offset + f.size) { owner = f.path; break; }
        }
      }
      if (!hits.has(kw)) hits.set(kw, new Map());
      const m = hits.get(kw);
      m.set(owner, (m.get(owner) || 0) + 1);
    }
    if (count > 0) {
      console.log('\nKW "' + kw + '" count=' + count);
      for (const [owner, c] of hits.get(kw)) console.log('    ' + c + 'x in ' + owner);
    }
  }
}
