const fs = require('fs');
const file = 'C:/Users/Demondra/AppData/Local/Programs/deepai-code-desktop/resources/server.asar';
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
const target = files.find(f => f.path === 'apps/server/dist/binCli-8M1oDADW.mjs');
const text = buf.slice(base + target.offset, base + target.offset + target.size).toString('utf8');
const idx = text.indexOf('const DEEPAI_API_ORIGIN');
const out = text.slice(idx - 3000, idx + 14000);
fs.writeFileSync('rea/server_deepai_provider.txt', out);
console.log('written', out.length);
