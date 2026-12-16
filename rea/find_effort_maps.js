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
const count = new Map();
for (const f of files) {
  if (f.unpacked || f.size > 200 * 1024 * 1024 || !/\.(mjs|cjs|js)$/.test(f.path)) continue;
  const text = buf.slice(base + f.offset, base + f.offset + f.size).toString('utf8');
  for (const kw of ['muse-ember', 'glm-5.3', 'deepseek-v4.1-flash']) {
    let from = 0, hits = 0;
    while ((hits = text.indexOf(kw, from)) >= 0) {
      count.set(f.path + ' :: ' + kw, (count.get(f.path + ' :: ' + kw) || 0) + 1);
      from = hits + kw.length;
    }
  }
}
for (const [k, v] of count) console.log(v, k);
