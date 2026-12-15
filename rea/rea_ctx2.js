const fs = require('fs');
const main = fs.readFileSync('main_extracted.cjs', 'utf8');
const preload = fs.existsSync('preload_extracted.cjs') ? fs.readFileSync('preload_extracted.cjs', 'utf8') : '';

function dump(text, label, needle, before, after, maxHits) {
  let idx = 0, n = 0;
  console.log('\n===== ' + label + ' :: ' + needle + ' =====');
  while (true) {
    const i = text.indexOf(needle, idx);
    if (i < 0) break;
    n++;
    if (n <= (maxHits || 2)) {
      const s = Math.max(0, i - before), e = Math.min(text.length, i + after);
      console.log('--- hit #' + n + ' at ' + i + ' ---');
      console.log(text.slice(s, e));
    }
    idx = i + needle.length;
  }
  console.log('total occurrences: ' + n);
}

dump(main, 'main.cjs', 'createIdentity', 1500, 4000, 1);
dump(main, 'main.cjs', 'async enroll', 800, 4500, 2);
dump(main, 'main.cjs', 'verification_uri', 1500, 3000, 2);
dump(main, 'main.cjs', 'accountRequest', 1200, 2500, 2);
dump(main, 'main.cjs', 'dc_', 900, 1600, 3);
dump(main, 'main.cjs', 'safeStorage', 1500, 2500, 2);
dump(main, 'main.cjs', 'keyring', 1200, 2200, 2);
dump(main, 'main.cjs', 'publishableKey', 1800, 2500, 3);
dump(main, 'main.cjs', 'getToken', 1200, 2200, 2);
dump(main, 'main.cjs', 'DEEPAI_ORIGINS', 1200, 3500, 1);
dump(main, 'main.cjs', 'PRODUCT_CAPABILITIES', 1200, 2500, 2);
dump(preload, 'preload.cjs', 'clerk', 1000, 2000, 2);
dump(preload, 'preload.cjs', 'contextBridge', 800, 2000, 2);
