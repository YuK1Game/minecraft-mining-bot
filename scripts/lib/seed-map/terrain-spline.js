'use strict'
// 1.18 以降の地表オフセット（深さ判定用）スプライン。cubiomes（MIT）の biomenoise.c を移植。
// C の float 演算に合わせるため f() で単精度へ丸める。lerp は C 側でも倍精度。
const f = Math.fround
const lerp = (t, a, b) => a + t * (b - a)
const C = 0, E = 1, R = 2 // continentalness / erosion / ridges

const fix = val => ({ len: 1, val: f(val) })
function spline (typ) { return { typ, len: 0, loc: [], val: [], der: [] } }
function add (sp, loc, val, der) { sp.loc.push(f(loc)); sp.val.push(val); sp.der.push(f(der)); sp.len++ }

function offsetValue (weirdness, cont) {
  const f0 = f(1 - f(f(1 - cont) * 0.5))
  const f1 = f(0.5 * f(1 - cont))
  const f2 = f(f(weirdness + f(1.17)) * f(0.46082947))
  const off = f(f(f2 * f0) - f1)
  if (weirdness < f(-0.7)) return off > f(-0.2222) ? off : f(-0.2222)
  return off > 0 ? off : 0
}

function ridgeSpline (cont, bl) {
  cont = f(cont)
  const sp = spline(R)
  const i = offsetValue(-1, cont)
  const k = offsetValue(1, cont)
  let l = f(1 - f(f(1 - cont) * 0.5))
  let u = f(0.5 * f(1 - cont))
  l = f(f(u / f(f(0.46082947) * l)) - f(1.17))
  if (f(-0.65) < l && l < 1) {
    u = offsetValue(f(-0.65), cont)
    const p = offsetValue(f(-0.75), cont)
    const q = f(f(p - i) * 4)
    const r = offsetValue(l, cont)
    const s = f(f(k - r) / f(1 - l))
    add(sp, -1, fix(i), q)
    add(sp, f(-0.75), fix(p), 0)
    add(sp, f(-0.65), fix(u), 0)
    add(sp, f(l - f(0.01)), fix(r), 0)
    add(sp, l, fix(r), s)
    add(sp, 1, fix(k), s)
  } else {
    u = f(f(k - i) * 0.5)
    if (bl) {
      add(sp, -1, fix(i > 0.2 ? i : 0.2), 0)
      add(sp, 0, fix(lerp(0.5, i, k)), u)
    } else add(sp, -1, fix(i), u)
    add(sp, 1, fix(k), u)
  }
  return sp
}

function flatOffsetSpline (a, g, h, i, j, k) {
  [a, g, h, i, j, k] = [a, g, h, i, j, k].map(f)
  const sp = spline(R)
  let l = f(0.5 * f(g - a)); if (l < k) l = k
  const m = f(5 * f(h - g))
  add(sp, -1, fix(a), l)
  add(sp, f(-0.4), fix(g), l < m ? l : m)
  add(sp, 0, fix(h), m)
  add(sp, f(0.4), fix(i), f(2 * f(i - h)))
  add(sp, 1, fix(j), f(f(0.7) * f(j - i)))
  return sp
}

function landSpline (a, g, h, i, j, k, bl) {
  [a, g, h, i, j, k] = [a, g, h, i, j, k].map(f)
  const sp1 = ridgeSpline(lerp(i, f(0.6), f(1.5)), bl)
  const sp2 = ridgeSpline(lerp(i, f(0.6), f(1.0)), bl)
  const sp3 = ridgeSpline(i, bl)
  const ih = f(0.5 * i)
  const sp4 = flatOffsetSpline(f(a - f(0.15)), ih, ih, ih, f(i * f(0.6)), 0.5)
  const sp5 = flatOffsetSpline(a, f(j * i), f(g * i), ih, f(i * f(0.6)), 0.5)
  const sp6 = flatOffsetSpline(a, j, j, g, h, 0.5)
  const sp7 = flatOffsetSpline(a, j, j, g, h, 0.5)
  const sp8 = spline(R)
  add(sp8, -1, fix(a), 0)
  add(sp8, f(-0.4), sp6, 0)
  add(sp8, 0, fix(f(h + f(0.07))), 0)
  const sp9 = flatOffsetSpline(f(-0.02), k, k, g, h, 0)
  const sp = spline(E)
  add(sp, f(-0.85), sp1, 0)
  add(sp, f(-0.7), sp2, 0)
  add(sp, f(-0.4), sp3, 0)
  add(sp, f(-0.35), sp4, 0)
  add(sp, f(-0.1), sp5, 0)
  add(sp, f(0.2), sp6, 0)
  if (bl) {
    add(sp, f(0.4), sp7, 0)
    add(sp, f(0.45), sp8, 0)
    add(sp, f(0.55), sp8, 0)
    add(sp, f(0.58), sp7, 0)
  }
  add(sp, f(0.7), sp9, 0)
  return sp
}

function getSpline (sp, vals) {
  if (sp.len === 1) return sp.val
  const x = vals[sp.typ]
  let i = 0
  while (i < sp.len && !(sp.loc[i] >= x)) i++
  if (i === 0 || i === sp.len) {
    if (i) i--
    return f(getSpline(sp.val[i], vals) + f(sp.der[i] * f(x - sp.loc[i])))
  }
  const g = sp.loc[i - 1]; const h = sp.loc[i]
  const k = f(f(x - g) / f(h - g))
  const l = sp.der[i - 1]; const m = sp.der[i]
  const n = getSpline(sp.val[i - 1], vals); const o = getSpline(sp.val[i], vals)
  const p = f(f(l * f(h - g)) - f(o - n))
  const q = f(f(f(-m) * f(h - g)) + f(o - n))
  return f(lerp(k, n, o) + f(k * f(1 - k)) * lerp(k, p, q))
}

function createTerrainSpline () {
  const sp = spline(C)
  const sp1 = landSpline(-0.15, 0.00, 0.0, 0.1, 0.00, -0.03, false)
  const sp2 = landSpline(-0.10, 0.03, 0.1, 0.1, 0.01, -0.03, false)
  const sp3 = landSpline(-0.10, 0.03, 0.1, 0.7, 0.01, -0.03, true)
  const sp4 = landSpline(-0.05, 0.03, 0.1, 1.0, 0.01, 0.01, true)
  add(sp, f(-1.10), fix(0.044), 0)
  add(sp, f(-1.02), fix(-0.2222), 0)
  add(sp, f(-0.51), fix(-0.2222), 0)
  add(sp, f(-0.44), fix(-0.12), 0)
  add(sp, f(-0.18), fix(-0.12), 0)
  add(sp, f(-0.16), sp1, 0)
  add(sp, f(-0.15), sp1, 0)
  add(sp, f(-0.10), sp2, 0)
  add(sp, f(0.25), sp3, 0)
  add(sp, f(1.00), sp4, 0)
  return sp
}

module.exports = { createTerrainSpline, getSpline }
