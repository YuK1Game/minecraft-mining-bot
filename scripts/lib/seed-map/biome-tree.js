'use strict'
// 気候パラメータ6個から最寄りのバイオームを引く決定木（cubiomes の climateToBiome を移植）。
const fs = require('node:fs')
const path = require('node:path')

function loadTree (file = path.join(__dirname, 'biome-tree.bin')) {
  const b = fs.readFileSync(file)
  let o = 0
  const u32 = () => { const v = b.readUInt32LE(o); o += 4; return v }
  const order = u32(); const stepCount = u32(); const paramCount = u32(); const nodeCount = u32()
  const steps = []
  for (let i = 0; i < stepCount; i++) steps.push(u32())
  const param = new Int32Array(paramCount * 2)
  for (let i = 0; i < paramCount * 2; i++) { param[i] = b.readInt32LE(o); o += 4 }
  // node の下位6バイトは各次元の param 番号、上位2バイトは子の先頭（葉なら 0xFF00|バイオーム）。
  const index = new Uint8Array(nodeCount * 6)
  const inner = new Uint16Array(nodeCount)
  for (let n = 0; n < nodeCount; n++) {
    for (let i = 0; i < 6; i++) index[n * 6 + i] = b[o + i]
    inner[n] = b.readUInt16LE(o + 6)
    o += 8
  }
  return { order, steps, param, index, inner, len: nodeCount }
}

function distance (np, bt, node) {
  let ds = 0
  for (let i = 0; i < 6; i++) {
    const p = bt.index[node * 6 + i] * 2
    const a = np[i] - bt.param[p + 1]
    const b = bt.param[p] - np[i]
    const d = a > 0 ? a : b > 0 ? b : 0
    ds += d * d
  }
  return ds
}

function resultingNode (np, bt, idx, alt, ds, depth) {
  if (bt.steps[depth] === 0) return idx
  let step
  do { step = bt.steps[depth]; depth++ } while (idx + step >= bt.len)
  let inner = bt.inner[idx]
  let leaf = alt
  for (let i = 0; i < bt.order; i++) {
    const dsInner = distance(np, bt, inner)
    if (dsInner < ds) {
      const leaf2 = resultingNode(np, bt, inner, leaf, ds, depth)
      const dsLeaf2 = inner === leaf2 ? dsInner : distance(np, bt, leaf2)
      if (dsLeaf2 < ds) { ds = dsLeaf2; leaf = leaf2 }
    }
    inner += step
    if (inner >= bt.len) break
  }
  return leaf
}

function climateToBiome (bt, np) {
  return bt.inner[resultingNode(np, bt, 0, 0, Infinity, 0)] & 0xff
}

module.exports = { loadTree, climateToBiome }
