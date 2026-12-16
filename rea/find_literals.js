const fs = require('fs');
const file = process.argv[2];
const keywords = process.argv.slice(3);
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
  if (f.unpacked || f.size > 200 * 1024 * 1024 || !/\.(js|cjs|mjs)$/.test(f.path) || f.path.includes('node_modules')) continue;
  const text = buf.slice(base + f.offset, base + f.offset + f.size).toString('utf8');
  for (const kw of keywords) {
    let from = 0, hits = 0;
    while (hits < 2) {
      const idx = text.indexOf(kw, from);
      if (idx < 0) break;
      hits++;
      console.log(`[${f.path}] ${kw}:\n${text.slice(Math.max(0, idx - 260), idx + 300)}\n~~~`);
      from = idx + kw.length;
    }
  }
}
