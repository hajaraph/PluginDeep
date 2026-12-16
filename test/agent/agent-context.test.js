const { test } = require('node:test')
const assert = require('node:assert/strict')
const { mkdir, mkdtemp, writeFile, rm } = require('node:fs/promises')
const { tmpdir } = require('node:os')
const { dirname, join } = require('node:path')
const { normalizeModel } = require('../../src/deepai/deepai-client.ts')
const { sessionHeader, piUserEntry, parsePiSession } = require('../../src/agent/pi-history.ts')
const { executeTool } = require('../../src/agent/tools.ts')
const { profileForModel, profileDir, loadSkills, loadAgentsContext, skillCatalog, expandSkillMentions, loadSkillBlock } = require('../../src/agent/agent-context.ts')

async function fixture(t) {
  const home = await mkdtemp(join(tmpdir(), 'plugin-context-'))
  t.after(() => rm(home, { recursive: true, force: true }))
  const cwd = join(home, 'project', 'child')
  await mkdir(join(home, 'project', '.git'), { recursive: true })
  await mkdir(cwd)
  async function put(path, text) {
    const file = join(home, path)
    await mkdir(dirname(file), { recursive: true })
    await writeFile(file, text)
    return file
  }
  return { home, cwd, put, pi: { home, profile: 'pi', agentDir: join(home, 'pi') },
    dsh: { home, profile: 'dsh', agentDir: join(home, 'dsh') } }
}

test('le catalogue et les deux identifiants Flash sélectionnent le profil DSH', () => {
  assert.equal(profileForModel(normalizeModel({ id: 'custom', harness: 'deepseek' })), 'dsh')
  for (const id of ['deepseek-v4.1-flash', 'deepseek-v4.1-flash-fast', 'deepseek-v4.1-flash-1017']) assert.equal(profileForModel({ id }), 'dsh')
  assert.equal(profileForModel({ id: 'deepseek-other' }), 'pi')
  assert.ok(profileDir('dsh').endsWith(join('deepai', 'dsh')))
  assert.ok(profileDir('pi').endsWith(join('deepai', 'pi', 'deepai')))
})

test('AGENTS.md partagé puis profil actif puis projet, overrides Pi et variantes locales DSH', async t => {
  const { cwd, put, pi, dsh } = await fixture(t)
  await put('.agents/AGENTS.md', 'shared-default')
  await put('pi/AGENTS.md', 'pi-only')
  await put('dsh/AGENTS.md', 'dsh-only')
  await put('project/AGENTS.md', 'root-default')
  await put('project/AGENTS.override.md', 'pi-override')
  await put('project/child/CLAUDE.md', 'leaf-default')
  await put('project/child/AGENTS.local.md', 'leaf-local')
  const a = await loadAgentsContext(cwd, pi)
  assert.match(a, /shared-default.*pi-only.*pi-override.*leaf-default/s)
  assert.doesNotMatch(a, /dsh-only|leaf-local|root-default/)
  const b = await loadAgentsContext(cwd, dsh)
  assert.match(b, /shared-default.*dsh-only.*root-default.*leaf-default.*leaf-local/s)
  assert.doesNotMatch(b, /pi-only|pi-override/)
  await put('dsh/AGENTS.md', 'shared-default')
  assert.equal((await loadAgentsContext(cwd, dsh)).split('shared-default').length, 2)
})

test('Pi découvre les skills sans envoyer leur contenu et développe les mentions explicites une fois', async t => {
  const { put, cwd, pi } = await fixture(t)
  const header = '---\nname: report\ndescription: >-\n  Make a\n  report & chart\n---\n'
  await put('.agents/skills/report/SKILL.md', header + 'global')
  await put('project/.agents/skills/nested/report/SKILL.md', header + 'project-body')
  await put('pi/skills/manual/SKILL.md', '---\ndescription: example\ndisable-model-invocation: true\n---\nmanual-body')
  const ref = await put('pi/skills/manual/ref.md', 'relative-reference')
  const skills = await loadSkills(cwd, pi)
  assert.equal(skills.length, 2)
  const catalog = skillCatalog(skills)
  assert.match(catalog, /Make a report &amp; chart/)
  assert.doesNotMatch(catalog, /project-body|manual/)
  const text = '/skill:report créer $manual $report'
  const expanded = await expandSkillMentions(skills, text)
  assert.match(expanded, /^<skill name="report".*project-body.*créer.*manual-body/s)
  assert.equal(expanded.split('project-body').length, 2)
  assert.doesNotMatch(expanded, /description:|global/)
  assert.equal(await expandSkillMentions(skills, '/report/file $unknown'), '/report/file $unknown')
  assert.match(await executeTool('read_file', { path: ref }, cwd, undefined, skills), /relative-reference/)
  const history = [sessionHeader('abc', cwd), piUserEntry(null, expanded, [], text)]
  const [message] = parsePiSession(history.map(item => JSON.stringify(item)).join('\n')).messages
  assert.equal(message.content, expanded)
  assert.equal(message.displayText, text)
})

test('DSH distingue invocation manuelle et chargement par le modèle', async t => {
  const { put, cwd, dsh } = await fixture(t)
  await put('project/.dsh/skills/check/SKILL.md', '---\nname: check\ndescription: Check\n---\ncheck-body')
  await put('dsh/skills/auto/SKILL.md', '---\nname: auto\ndescription: Auto\nuser-invocable: false\n---\nmodel-only')
  await put('pi/skills/pi/SKILL.md', '---\nname: pi\ndescription: Pi\n---\npi-only')
  const skills = await loadSkills(cwd, dsh)
  assert.deepEqual(skills.map(s => s.name), ['auto', 'check'])
  assert.match(skillCatalog(skills, 'dsh'), /<name>auto<\/name>/)
  assert.equal(await expandSkillMentions(skills, '$auto', 'dsh'), '$auto')
  assert.match(await loadSkillBlock(skills[0], 'dsh'), /<skill_instructions>\nmodel-only/)
  assert.match(await expandSkillMentions(skills, '/check hello', 'dsh'), /<skill_content name="check">.*check-body.*hello/s)
})
