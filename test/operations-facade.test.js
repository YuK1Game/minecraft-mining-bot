'use strict'

// Every `operations.<section>.<name>` the player mode calls is passed on by the runtime's operations
// (src/runtime/runtime-operations.js). A name missing there is `undefined` live while every test with its own
// operations passes: the Waterguard's bucket uses were never wired and the first refill at the water ended
// 「ブロック操作を確認できません」 (live 2026-12-02 01:49 JST).
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')

const root = path.join(__dirname, '..')

test('the runtime passes on every operation the player mode calls', () => {
  const source = fs.readFileSync(path.join(root, 'src/runtime/runtime-operations.js'), 'utf8')
  const sections = {}
  for (const m of source.matchAll(/\n    (\w+): \{\r?\n([\s\S]*?)\n    \}/g)) sections[m[1]] = new Set([...m[2].matchAll(/^      (\w+):/gm)].map(x => x[1]))
  assert.ok(sections.interactions?.has('useDoor'), 'the interactions section is read')
  const missing = []
  const walk = dir => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const file = path.join(dir, entry.name)
      if (entry.isDirectory()) walk(file)
      else if (file.endsWith('.js')) {
        for (const m of fs.readFileSync(file, 'utf8').matchAll(/operations\.(\w+)\.(\w+)/g)) {
          if (sections[m[1]] && !sections[m[1]].has(m[2])) missing.push(`${m[1]}.${m[2]} (${path.relative(root, file)})`)
        }
      }
    }
  }
  walk(path.join(root, 'src/modes'))
  assert.deepEqual([...new Set(missing)], [])
})
