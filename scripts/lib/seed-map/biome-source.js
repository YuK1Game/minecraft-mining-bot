'use strict'
// シード値からオーバーワールドのバイオームを求める（Java/統合版 1.18 以降の共通方式）。
// cubiomes（MIT）の setBiomeSeed / sampleBiomeNoise を移植。座標は 1:4（クォート）単位。
const { Xoroshiro } = require('./xoroshiro')
const { doublePerlin, sampleDoublePerlin } = require('./noise')
const { createTerrainSpline, getSpline } = require('./terrain-spline')
const { loadTree, climateToBiome } = require('./biome-tree')

const f = Math.fround
// [md5 lo, md5 hi, amplitudes, omin]（"minecraft:offset" ほか）
const CLIMATE = {
  shift: [0x080518cf6af25384n, 0x3f3dfb40a54febd5n, [1, 1, 1, 0], -3],
  temperature: [0x5c7e6b29735f0d7fn, 0xf7d86f1bbc734988n, [1.5, 0, 1, 0, 0, 0], -10],
  humidity: [0x81bb4d22e8dc168en, 0xf1c8b4bea16303cdn, [1, 1, 0, 0, 0, 0], -8],
  continentalness: [0x83886c9d0ae3a662n, 0xafa638a61b42e8adn, [1, 1, 2, 2, 2, 1, 1, 1, 1], -9],
  erosion: [0xd02491e6058f6fd8n, 0x4792512c94c17a80n, [1, 1, 0, 1, 1], -9],
  weirdness: [0xefc8ef4d36102b34n, 0x1beeeb324a0f24ean, [1, 2, 1, 0, 0, 0], -7]
}

let sharedTree = null
let sharedSpline = null

function createBiomeSource (seed, { tree } = {}) {
  sharedTree ||= loadTree()
  sharedSpline ||= createTerrainSpline()
  const bt = tree || sharedTree
  const xr = Xoroshiro.fromSeed(seed)
  const xlo = xr.nextLong(); const xhi = xr.nextLong()
  const noise = {}
  for (const [name, [lo, hi, amp, omin]] of Object.entries(CLIMATE)) noise[name] = doublePerlin(new Xoroshiro(xlo ^ lo, xhi ^ hi), amp, omin, amp.length)
  const np = [0, 0, 0, 0, 0, 0]

  // x, y, z はクォート座標（ブロック座標 >> 2）。y が null なら地表（深さ 0）として引く。
  function biomeAt (x, y, z) {
    const px = x + sampleDoublePerlin(noise.shift, x, 0, z) * 4
    const pz = z + sampleDoublePerlin(noise.shift, z, x, 0) * 4
    const c = f(sampleDoublePerlin(noise.continentalness, px, 0, pz))
    const e = f(sampleDoublePerlin(noise.erosion, px, 0, pz))
    const w = f(sampleDoublePerlin(noise.weirdness, px, 0, pz))
    let d = 0
    if (y !== null) {
      const ridges = f(f(-3) * f(f(Math.abs(f(Math.abs(w) - f(0.6666667)))) - f(0.33333334)))
      const off = f(getSpline(sharedSpline, [c, e, ridges, w]) + f(0.015))
      d = f(1.0 - (y * 4) / 128.0 - 83.0 / 160.0 + off)
    }
    const t = f(sampleDoublePerlin(noise.temperature, px, 0, pz))
    const h = f(sampleDoublePerlin(noise.humidity, px, 0, pz))
    np[0] = Math.trunc(f(10000 * t)); np[1] = Math.trunc(f(10000 * h)); np[2] = Math.trunc(f(10000 * c))
    np[3] = Math.trunc(f(10000 * e)); np[4] = Math.trunc(f(10000 * d)); np[5] = Math.trunc(f(10000 * w))
    return climateToBiome(bt, np)
  }
  return { biomeAt, surfaceBiomeAt: (x, z) => biomeAt(x, null, z) }
}

module.exports = { createBiomeSource }
