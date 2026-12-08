'use strict'

// Why an ore banked in a mine's chests is mined again instead of fetched: said once for each reason.
// raw_gold 4 lay in the parked mine's upper room (15358,16,11503) while golden_boots waited on raw_gold 0/4 and the Bot
// dug the other mine's lower layer for it (live 2026-12-08 19:05-19:15 JST); no line said which guard held the trip.

const { storedTargets, isChecked, fetchKey } = require('./mine-fetch')

function reasonOf (ctx, name, target, { held = 0, stockFirst, canMineFetch, makingDigger, makingSword } = {}) {
  const targets = storedTargets(ctx, name)
  if (!targets.length) return null
  const total = targets.reduce((n, t) => n + t.stored, 0)
  const parts = targets.map(t => {
    const key = fetchKey(ctx, t.mine, name, t.layer)
    return `${t.isBranch ? 'branch' : 'site'}:${t.layer}:${t.stored}${isChecked(ctx, t.mine, t.isBranch, key, t.layer) ? ':checked' : ''}${t.inside ? ':inside' : ''}`
  })
  const branch = ctx.memory?.early?.mine?.branch
  const flags = [stockFirst ? 'stockFirst' : null, canMineFetch ? 'canFetch' : null, ctx.mineSupplyWork ? 'mineSupplyWork' : null,
    makingDigger ? 'makingDigger' : null, makingSword ? 'makingSword' : null, branch?.segmentTask ? 'segmentTask' : null, branch?.vein ? 'vein' : null,
    ctx.shared?.mineFetch ? `trip:${ctx.shared.mineFetch.name}` : null].filter(Boolean)
  return `${name} は採掘場のチェストに ${total} 個ありますが、取りに行かずに掘ります（持ち物 ${held}・必要 ${target}・${parts.join(',')}・${flags.join(',') || 'no-flags'}）`
}

function sayWhy (ctx, name, target, options) {
  let line = null
  try { line = reasonOf(ctx, name, target, options) } catch { return }
  if (!line || !ctx.shared) return
  ctx.shared.mineFetchWhySaid ??= new Map()
  const key = line.replace(/持ち物 \d+/, '')
  if (ctx.shared.mineFetchWhySaid.get(name) === key) return
  ctx.shared.mineFetchWhySaid.set(name, key)
  ctx.log?.('プレイヤーモード: ' + line)
}

module.exports = { sayWhy, reasonOf }
