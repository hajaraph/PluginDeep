const assert = require('node:assert/strict')
const { formatSelection } = require('../../src/shared/helpers.ts')

const document = { languageId: 'md', getText: () => 'a\n```\n' }
const selection = { start: { line: 2 }, end: { line: 4, character: 0 } }
assert.equal(formatSelection(document, selection, 'x.md'), 'x.md:3-4\n````md\na\n```\n\n````')
