'use strict'

// Offline build, from a verified source tree and compiler supplied by the caller.
// Write to an explicit scratch path so a failed build never replaces a live model.
const path = require('node:path')
const fs = require('node:fs')
const { spawnSync } = require('node:child_process')
const { createHash } = require('node:crypto')
const [zig, source, output] = process.argv.slice(2)
if (!zig || !source || !output || path.extname(output) !== '.wasm' || fs.existsSync(output)) {
  throw Error('Expected Zig executable, cubiomes-bedrock directory and a new .wasm output path')
}
const files = ['noise', 'biomes', 'layers', 'biomenoise', 'cave', 'generator', 'finders', 'jigsaw', 'util', 'mt']
const args = [
  'cc', '-target', 'wasm32-wasi', '-Oz', '-std=gnu11', '-include', 'limits.h',
  '-ffunction-sections', '-fdata-sections', '-fwrapv', '-fno-strict-aliasing', '-DNDEBUG',
  '-I', path.resolve(source), '-mexec-model=reactor', '-Wl,--max-memory=8388608',
  '-Wl,-z,stack-size=1048576', '-Wl,--strip-all', '-Wl,--gc-sections',
  '-o', path.resolve(output), path.join(__dirname, 'lookup.c'), ...files.map(f => path.resolve(source, f + '.c'))
]
const result = spawnSync(path.resolve(zig), args, { stdio: 'inherit', windowsHide: true })
if (result.error) throw result.error
if (result.status !== 0) process.exit(result.status || 1)
const hash = file => createHash('sha256').update(fs.readFileSync(file)).digest('hex')
const built = hash(output)
console.log(built)
if (built !== hash(path.join(__dirname, 'strongholds.wasm'))) throw Error('Build differs from the bundled model')
