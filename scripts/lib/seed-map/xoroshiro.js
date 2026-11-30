'use strict'
// Xoroshiro128++（1.18 以降の地形・バイオーム乱数）。初期化専用なので BigInt で素直に書く。
const M64 = (1n << 64n) - 1n
const rotl = (x, b) => ((x << BigInt(b)) | (x >> BigInt(64 - b))) & M64

class Xoroshiro {
  constructor (lo, hi) { this.lo = lo & M64; this.hi = hi & M64 }

  static fromSeed (value) {
    let l = (BigInt.asUintN(64, BigInt(value)) ^ 0x6a09e667f3bcc909n) & M64
    let h = (l + 0x9e3779b97f4a7c15n) & M64
    l = ((l ^ (l >> 30n)) * 0xbf58476d1ce4e5b9n) & M64
    h = ((h ^ (h >> 30n)) * 0xbf58476d1ce4e5b9n) & M64
    l = ((l ^ (l >> 27n)) * 0x94d049bb133111ebn) & M64
    h = ((h ^ (h >> 27n)) * 0x94d049bb133111ebn) & M64
    return new Xoroshiro(l ^ (l >> 31n), h ^ (h >> 31n))
  }

  nextLong () {
    const l = this.lo
    let h = this.hi
    const n = (rotl((l + h) & M64, 17) + l) & M64
    h ^= l
    this.lo = rotl(l, 49) ^ h ^ ((h << 21n) & M64)
    this.hi = rotl(h, 28)
    return n
  }

  nextInt (n) {
    const bn = BigInt(n)
    let r = (this.nextLong() & 0xffffffffn) * bn
    if (Number(r & 0xffffffffn) < n) {
      const bound = Number((((1n << 32n) - bn) & 0xffffffffn) % bn)
      while (Number(r & 0xffffffffn) < bound) r = (this.nextLong() & 0xffffffffn) * bn
    }
    return Number(r >> 32n)
  }

  nextDouble () { return Number(this.nextLong() >> 11n) * 1.1102230246251565E-16 }
}

module.exports = { Xoroshiro }
