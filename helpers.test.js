const assert = require('node:assert/strict')
const { localOrigin, formatSelection } = require('./helpers')

assert.equal(localOrigin(' 4096 '), 'http://127.0.0.1:4096')
assert.equal(localOrigin('http://localhost:65535/'), 'http://localhost:65535')
for (const bad of ['0','65536','-4','http://localhost:43/pair','http://localhost:43?code=x',
  'http://localhost:80@example.org','https://example.org','123" onclick="','http://0.0.0.0:42']) {
  assert.equal(localOrigin(bad), undefined)
}
const document = { languageId: 'md', getText: () => 'a\n```\n' }
const selection = { start: { line: 2 }, end: { line: 4, character: 0 } }
assert.equal(formatSelection(document, selection, 'x.md'), 'x.md:3-4\n````md\na\n```\n\n````')
