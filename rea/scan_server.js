const fs = require('fs');
const file = 'C:/Users/Demondra/AppData/Local/Programs/deepai-code-desktop/resources/server.asar';
const keywords = process.argv.slice(2);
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
const js = files.filter(x => /\.(js|cjs|mjs)$/.test(x.path) && !x.unpacked && !x.path.includes('node_modules') &&
  !x.path.includes('/client/assets/') && !x.path.includes('/client/') && x.size > 500000);
for (const f of js) {
  console.log('server bundle:', f.path, f.size);
  const text = buf.slice(base + f.offset, base + f.offset + f.size).toString('utf8');
  for (const kw of keywords) {
    let from = 0, hits = 0;
    const snippets = [];
    while (hits < 3) {
      const idx = text.indexOf(kw, from);
      if (idx < 0) break;
      hits++;
      snippets.push(text.slice(Math.max(0, idx - 220), idx + 300));
      from = idx + kw.length;
    }
    if (hits) console.log(`\n--- ${kw} x${hits} ---\n` + snippets.join('\n~~~\n'));
  }
}
