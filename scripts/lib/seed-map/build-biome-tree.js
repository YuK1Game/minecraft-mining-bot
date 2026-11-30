'use strict'
// cubiomes（MIT, https://github.com/Cubitect/cubiomes）の tables/btreeXX.h から
// バイオーム決定木を biome-tree.bin へ書き出す開発用ツール。
// 使い方: node scripts/lib/seed-map/build-biome-tree.js <btree21wd.h> [出力先]
const fs = require('node:fs')
const path = require('node:path')

function parseHeader (text) {
  const order = Number(/_order\s*=\s*(\d+)/.exec(text)[1])
  const steps = /_steps\[\]\s*=\s*\{([^}]*)\}/.exec(text)[1].split(',').map(s => s.trim()).filter(Boolean).map(Number)
  const paramBody = /_param\[\]\[2\]\s*=\s*\{([\s\S]*?)\n\};/.exec(text)[1]
  const param = [...paramBody.matchAll(/\{\s*(-?\d+)\s*,\s*(-?\d+)\s*\}/g)].map(m => [Number(m[1]), Number(m[2])])
  const nodeBody = /_nodes\[\]\s*=\s*\{([\s\S]*?)\n\};/.exec(text)[1]
  const nodes = [...nodeBody.matchAll(/0x([0-9A-Fa-f]{16})/g)].map(m => BigInt('0x' + m[1]))
  return { order, steps, param, nodes }
}

function encode ({ order, steps, param, nodes }) {
  const buffer = Buffer.alloc(16 + steps.length * 4 + param.length * 8 + nodes.length * 8)
  let o = 0
  for (const n of [order, steps.length, param.length, nodes.length]) { buffer.writeUInt32LE(n, o); o += 4 }
  for (const s of steps) { buffer.writeUInt32LE(s, o); o += 4 }
  for (const [lo, hi] of param) { buffer.writeInt32LE(lo, o); buffer.writeInt32LE(hi, o + 4); o += 8 }
  for (const n of nodes) { buffer.writeBigUInt64LE(n, o); o += 8 }
  return buffer
}

if (require.main === module) {
  const [input, output = path.join(__dirname, 'biome-tree.bin')] = process.argv.slice(2)
  const tree = parseHeader(fs.readFileSync(input, 'utf8'))
  fs.writeFileSync(output, encode(tree))
  console.log(`order=${tree.order} steps=${tree.steps.length} param=${tree.param.length} nodes=${tree.nodes.length} -> ${output}`)
}

module.exports = { parseHeader, encode }
