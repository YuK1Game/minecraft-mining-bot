'use strict'

// Where the nearest nether fortress should be, from the world seed alone (Bedrock 1.16+ placement: 30x30-chunk
// regions, offset nextInt(26), salt 30084232, a fortress when the third draw nextInt(6) < 2; the rest are bastions).
// Same constants as /mnt/project-files/seed-tools/bedrock-structures.js, checked against BedrockUtil's test values.
// A guess to walk toward, never a find: the fortress counts only once its bricks are received.

class MT {
  constructor (seed) {
    const s = this.s = new Uint32Array(624)
    s[0] = seed >>> 0
    for (let i = 1; i < 624; i++) s[i] = (Math.imul(1812433253, s[i - 1] ^ (s[i - 1] >>> 30)) + i) >>> 0
    this.i = 624
  }

  next () {
    const s = this.s
    if (this.i >= 624) {
      for (let k = 0; k < 624; k++) {
        const y = (s[k] & 0x80000000) | (s[(k + 1) % 624] & 0x7fffffff)
        s[k] = s[(k + 397) % 624] ^ (y >>> 1) ^ ((y & 1) ? 0x9908b0df : 0)
      }
      this.i = 0
    }
    let y = s[this.i++]
    y ^= y >>> 11; y ^= (y << 7) & 0x9d2c5680; y ^= (y << 15) & 0xefc60000; y ^= y >>> 18
    return y >>> 0
  }

  int (n) { return this.next() % n }

  float () { return Math.fround(this.next() * 2.3283064365386963e-10) }
}

const low32 = seed => Number(BigInt.asIntN(32, BigInt(seed)))

function netherRegion (seed, rx, rz) {
  const mt = new MT((Math.imul(rx, -1724254968) + Math.imul(rz, -245998635) + low32(seed) + 30084232) | 0)
  const cx = rx * 30 + mt.int(26), cz = rz * 30 + mt.int(26)
  return { cx, cz, fortress: mt.int(6) < 2 }
}

// Nether-coordinate fortress centres nearest to `at` (nether coordinates), nearest first.
function predictedFortresses (seed, at, count = 3) {
  if (seed == null || !Number.isFinite(at?.x) || !Number.isFinite(at?.z)) return []
  let low
  try { low = low32(seed) } catch { return [] }
  const rcx = Math.floor((Math.floor(at.x) >> 4) / 30), rcz = Math.floor((Math.floor(at.z) >> 4) / 30)
  const found = []
  for (let rx = rcx - 4; rx <= rcx + 4; rx++) for (let rz = rcz - 4; rz <= rcz + 4; rz++) {
    const r = netherRegion(low, rx, rz)
    if (r.fortress) found.push({ x: r.cx * 16 + 8, z: r.cz * 16 + 8 })
  }
  return found.sort((a, b) => Math.hypot(a.x - at.x, a.z - at.z) - Math.hypot(b.x - at.x, b.z - at.z)).slice(0, count)
}

module.exports = { predictedFortresses, netherRegion, low32, MT }
