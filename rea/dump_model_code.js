const fs = require('fs');
const file = 'C:/Users/Demondra/AppData/Local/Programs/deepai-code-desktop/resources/server.asar';
const kw = process.argv[2];
const before = Number(process.argv[3] || 3000);
const after = Number(process.argv[4] || 9000);
const buf = fs.readFileSync(file);
const start = buf.indexOf(Buffer.from('{"files"'));
let depth = 0, end = -1;
for (let i = start; i < buf.length; i++) {
  const c = buf[i];
  if (c === 0x7b) depth++;
  else if (c === 0x7d) { depth--; if (depth === 0) { end = i + 1; break; } }
}
let base = end;
while (base % 4) base++;
const header = JSON.parse(buf.slice(start, end).toString('utf8'));
const files = [];
(function walk(node, prefix) {
  for (const [name, info] of Object.entries(node.files || {})) {
    const p = prefix ? prefix + '/' + name : name;
    if (info.files) walk(info, p);
    else files.push({ path: p, offset: parseInt(info.offset, 10) || 0, size: parseInt(info.size, 10) || 0, unpacked: !!info.unpacked });
  }
})(header, '');
for (const f of files) {
  if (f.unpacked || f.size > 200 * 1024 * 1024 || !/\.(mjs|cjs|js)$/.test(f.path) || f.path.includes('node_modules')) continue;
  const text = buf.slice(base + f.offset, base + f.offset + f.size).toString('utf8');
  const idx = text.indexOf(kw);
  if (idx < 0) continue;
  process.stdout.write(text.slice(Math.max(0, idx - before), idx + after));
  break;
}
