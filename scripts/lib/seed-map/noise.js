'use strict'
// 1.18 以降の気候ノイズ（Perlin → Octave → DoublePerlin）。cubiomes（MIT）の noise.c を移植。
const { Xoroshiro } = require('./xoroshiro')

function grad (idx, a, b, c) {
  switch (idx & 15) {
    case 0: return a + b
    case 1: return -a + b
    case 2: return a - b
    case 3: return -a - b
    case 4: return a + c
    case 5: return -a + c
    case 6: return a - c
    case 7: return -a - c
    case 8: return b + c
    case 9: return -b + c
    case 10: return b - c
    case 11: return -b - c
    case 12: return a + b
    case 13: return -b + c
    case 14: return -a + b
    default: return -b - c
  }
}
const fade = d => d * d * d * (d * (d * 6 - 15) + 10)
const lerp = (t, a, b) => a + t * (b - a)

function perlin (xr) {
  const p = { a: xr.nextDouble() * 256, b: xr.nextDouble() * 256, c: xr.nextDouble() * 256, amplitude: 1, lacunarity: 1, d: new Uint8Array(257) }
  for (let i = 0; i < 256; i++) p.d[i] = i
  for (let i = 0; i < 256; i++) { const j = xr.nextInt(256 - i) + i; const n = p.d[i]; p.d[i] = p.d[j]; p.d[j] = n }
  p.d[256] = p.d[0]
  const i2 = Math.floor(p.b)
  p.h2 = i2 & 255; p.d2 = p.b - i2; p.t2 = fade(p.d2)
  return p
}

function samplePerlin (p, d1, d2, d3) {
  let h2, t2
  if (d2 === 0) { d2 = p.d2; h2 = p.h2; t2 = p.t2 } else { d2 += p.b; const i2 = Math.floor(d2); d2 -= i2; h2 = i2 & 255; t2 = fade(d2) }
  d1 += p.a; d3 += p.c
  const i1 = Math.floor(d1); const i3 = Math.floor(d3)
  d1 -= i1; d3 -= i3
  const h1 = i1 & 255; const h3 = i3 & 255
  const t1 = fade(d1); const t3 = fade(d3)
  const idx = p.d
  const a1 = (idx[h1] + h2) & 255; const b1 = (idx[h1 + 1] + h2) & 255
  const a2 = (idx[a1] + h3) & 255; const b2 = (idx[a1 + 1] + h3) & 255
  const a3 = (idx[b1] + h3) & 255; const b3 = (idx[b1 + 1] + h3) & 255
  let l1 = grad(idx[a2], d1, d2, d3)
  const l5 = grad(idx[a2 + 1], d1, d2, d3 - 1)
  const l2 = grad(idx[a3], d1 - 1, d2, d3)
  const l6 = grad(idx[a3 + 1], d1 - 1, d2, d3 - 1)
  let l3 = grad(idx[b2], d1, d2 - 1, d3)
  const l7 = grad(idx[b2 + 1], d1, d2 - 1, d3 - 1)
  const l4 = grad(idx[b3], d1 - 1, d2 - 1, d3)
  const l8 = grad(idx[b3 + 1], d1 - 1, d2 - 1, d3 - 1)
  l1 = lerp(t1, l1, l2); l3 = lerp(t1, l3, l4)
  let m5 = lerp(t1, l5, l6); const m7 = lerp(t1, l7, l8)
  l1 = lerp(t2, l1, l3); m5 = lerp(t2, m5, m7)
  return lerp(t3, l1, m5)
}

// md5("octave_-12" … "octave_0") の上位・下位64ビット。
const OCTAVE_MD5 = [
  [0xb198de63a8012672n, 0x7b84cad43ef7b5a8n], [0x0fd787bfbc403ec3n, 0x74a4a31ca21b48b8n],
  [0x36d326eed40efeb2n, 0x5be9ce18223c636an], [0x082fe255f8be6631n, 0x4e96119e22dedc81n],
  [0x0ef68ec68504005en, 0x48b6bf93a2789640n], [0xf11268128982754fn, 0x257a1d670430b0aan],
  [0xe51c98ce7d1de664n, 0x5f9478a733040c45n], [0x6d7b49e7e429850an, 0x2e3063c622a24777n],
  [0xbd90d5377ba1b762n, 0xc07317d419a7548dn], [0x53d39c6752dac858n, 0xbcd1c5a80ab65b3en],
  [0xb4a24d7a84e7677bn, 0x023ff9668e89b5c4n], [0xdffa22b534c5f608n, 0xb9b67517d3665ca9n],
  [0xd50708086cef4d7cn, 0x6e1651ecc7f43309n]
]
const PERSIST = [0, 1, 2 / 3, 4 / 7, 8 / 15, 16 / 31, 32 / 63, 64 / 127, 128 / 255, 256 / 511]
const AMP = [0, 5 / 6, 10 / 9, 15 / 12, 20 / 15, 25 / 18, 30 / 21, 35 / 24, 40 / 27, 45 / 30]

function octave (xr, amplitudes, omin, len) {
  let lacuna = 2 ** omin
  let persist = PERSIST[len]
  const xlo = xr.nextLong(); const xhi = xr.nextLong()
  const octaves = []
  for (let i = 0; i < len; i++, lacuna *= 2, persist *= 0.5) {
    if (amplitudes[i] === 0) continue
    const [lo, hi] = OCTAVE_MD5[12 + omin + i]
    const p = perlin(new Xoroshiro(xlo ^ lo, xhi ^ hi))
    p.amplitude = amplitudes[i] * persist
    p.lacunarity = lacuna
    octaves.push(p)
  }
  return octaves
}

function sampleOctave (octaves, x, y, z) {
  let v = 0
  for (const p of octaves) { const lf = p.lacunarity; v += p.amplitude * samplePerlin(p, x * lf, y * lf, z * lf) }
  return v
}

function doublePerlin (xr, amplitudes, omin, len) {
  const octA = octave(xr, amplitudes, omin, len)
  const octB = octave(xr, amplitudes, omin, len)
  let n = len
  for (let i = len - 1; i >= 0 && amplitudes[i] === 0; i--) n--
  for (let i = 0; amplitudes[i] === 0; i++) n--
  return { octA, octB, amplitude: AMP[n] }
}

const DP_FACTOR = 337 / 331
function sampleDoublePerlin (dp, x, y, z) {
  return (sampleOctave(dp.octA, x, y, z) + sampleOctave(dp.octB, x * DP_FACTOR, y * DP_FACTOR, z * DP_FACTOR)) * dp.amplitude
}

module.exports = { doublePerlin, sampleDoublePerlin }
