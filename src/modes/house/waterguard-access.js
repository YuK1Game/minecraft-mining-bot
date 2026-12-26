'use strict'

// Access follows the blueprint's two-door passage. A sent click, a route
// preview, and elapsed button time never stand in for received block/feet state.
const model = require('./waterguard-blueprint')
const starter = require('./waterguard-starter-blueprint')
const starterAccess = require('./waterguard-starter-access')
const { low } = require('../low-block')
const { hingedDoorShape } = require('../../movement/iron-door-shape')
const { BUTTON, buttonFixer } = require('./door-button-fix')
const AIR = /^minecraft:(?:air|cave_air|void_air)$/
const DELTA = { east: [1, 0], west: [-1, 0], south: [0, 1], north: [0, -1] }
const DOOR_PANEL_WIDTH = 3 / 16
const HALF_WIDTH = 0.3
const read = (getBlock, at) => getBlock(at.x, at.y, at.z)
const bit = value => value?.value ?? value
const centred = at => ({ x: at.x + 0.5, y: at.y, z: at.z + 0.5 })
const plainAir = block => block?.known === true && AIR.test(block.name ?? '') && !block.extra?.length
const plainWater = block => block?.known === true && Array.isArray(block.extra) && !block.extra.length && /^minecraft:(?:flowing_)?water$/.test(block.name ?? '')
const shallowWaterCell = (getBlock, x, y, z) => {
  const b = read(getBlock, { x, y, z })
  // The head cell beside a door may hold its button or pressure-plate-free passable block: empty collision, no liquid.
  const head = read(getBlock, { x, y: y + 1, z })
  const headClear = plainAir(head) || head?.known === true && head.boundingBox === 'empty' && !/water|lava/.test(head.name ?? '') && !head.extra?.length
  return plainWater(b) && Number(b.properties?.liquid_depth) >= 0 && Number(b.properties?.liquid_depth) < 8 && headClear
}
const shallowWaterAt = (getBlock, feet) => {
  if (!feet) return false
  const x = Math.floor(feet.x), y = Math.floor(feet.y + 0.01), z = Math.floor(feet.z)
  if (shallowWaterCell(getBlock, x, y, z)) return true
  // Floating just above shallow water (e.g. feet.y 80.0-80.2 over water at y=79 with air/torch at y=80).
  const b = read(getBlock, { x, y, z })
  const clear = plainAir(b) || b?.known === true && b.boundingBox === 'empty' && !/water|lava/.test(b.name ?? '') && !b.extra?.length
  return feet.y - y <= 0.51 && clear && shallowWaterCell(getBlock, x, y - 1, z)
}
const footprintWet = (getBlock, feet) => !!feet && (shallowWaterAt(getBlock, feet) ||
  [-0.3, 0.3].some(dx => [-0.3, 0.3].some(dz => shallowWaterAt(getBlock, { x: feet.x + dx, y: feet.y, z: feet.z + dz }))))
const porchFlooded = (getBlock, origin) => !!origin && entryFloorCells(origin).some(at => shallowWaterAt(getBlock, { x: at.x + 0.5, y: at.y + 1, z: at.z + 0.5 }))
const near = (a, b, wet = false) => !!a && Math.hypot(a.x - b.x, a.z - b.z) <= 0.65 && Math.abs(a.y - b.y) <= (wet ? 1.2 : 0.25)
const inDoorCell = (door, feet) => {
  const cell = door?.step?.position
  return !!cell && !!feet && Math.floor(feet.x) === cell.x && Math.floor(feet.z) === cell.z && Math.abs(feet.y - cell.y) < 1
}

function openedPanelBoxes (getBlock, step) {
  const cell = step.position
  try {
    const reader = (x, y, z) => {
      const b = getBlock(x, y, z)
      if (b?.known === true && x === cell.x && z === cell.z && (y === cell.y || y === cell.y + 1)) {
        return { ...b, properties: { ...b.properties, open_bit: 1 } }
      }
      return b
    }
    const boxes = hingedDoorShape(reader, cell)
    if (boxes?.length) return boxes
  } catch { /* Hinge unreceived: fall back to both swung sides for this doorway. */ }
  const closedSide = step.expectedCells?.[0]?.state?.closed_plane_side
  if (closedSide === 'east' || closedSide === 'west') {
    return [[0, 0, 0, 1, 1, DOOR_PANEL_WIDTH], [0, 0, 1 - DOOR_PANEL_WIDTH, 1, 1, 1]]
  }
  if (closedSide === 'north' || closedSide === 'south') {
    return [[0, 0, 0, DOOR_PANEL_WIDTH, 1, 1], [1 - DOOR_PANEL_WIDTH, 0, 0, 1, 1, 1]]
  }
  return [[0, 0, 0, 1, 1, 1]]
}

function overlapsOpenedPanel (getBlock, step, feet) {
  if (!feet) return true
  const cell = step.position
  return openedPanelBoxes(getBlock, step).some(box =>
    feet.x + HALF_WIDTH > cell.x + box[0] + 1e-6 && feet.x - HALF_WIDTH < cell.x + box[3] - 1e-6 &&
    feet.z + HALF_WIDTH > cell.z + box[2] + 1e-6 && feet.z - HALF_WIDTH < cell.z + box[5] - 1e-6)
}

function closedPanelBlocks (step, feet, target) {
  if (!feet || !target) return true
  const cell = step.position, side = step.expectedCells?.[0]?.state?.closed_plane_side, skin = 2e-3
  if (side === 'east') {
    const edge = cell.x + 1 - DOOR_PANEL_WIDTH
    return !((feet.x + HALF_WIDTH <= edge + skin || feet.x < edge - skin) && target.x < edge)
  }
  if (side === 'west') {
    const edge = cell.x + DOOR_PANEL_WIDTH
    return !((feet.x - HALF_WIDTH >= edge - skin || feet.x > edge + skin) && target.x > edge)
  }
  if (side === 'north') {
    const edge = cell.z + DOOR_PANEL_WIDTH
    return !((feet.z - HALF_WIDTH >= edge - skin || feet.z > edge + skin) && target.z > edge)
  }
  if (side === 'south') {
    const edge = cell.z + 1 - DOOR_PANEL_WIDTH
    return !((feet.z + HALF_WIDTH <= edge + skin || feet.z < edge - skin) && target.z < edge)
  }
  return true
}

function localFeet (origin, feet) {
  if (!origin || !feet) return null
  const x = feet.x - origin.x - 0.5, z = feet.z - origin.z - 0.5
  const rotated = ({ 0: [x, z], 90: [z, -x], 180: [-x, -z], 270: [-z, x] })[origin.rotation ?? 0]
  return rotated && { x: rotated[0] + 0.5, y: feet.y - origin.y, z: rotated[1] + 0.5 }
}

function waterguardInside (origin, feet) {
  if (starter.isStarter(origin)) return starterAccess.inside(origin, feet)
  const p = localFeet(origin, feet)
  return !!p && p.y >= 0 && p.y < 9 && (p.x >= 0 && p.x < 17 && p.z >= 0 && p.z < 13 || p.x >= 10 && p.x < 17 && p.z >= 13 && p.z < 17)
}

function waterguardRoom (origin, feet) {
  if (starter.isStarter(origin)) return starterAccess.room(origin, feet)
  const p = localFeet(origin, feet)
  return !!p && p.x >= 1 && p.x < 16 && p.z >= 1 && p.z < 11 && p.y >= 1 && p.y < 4
}

function waterguardPorch (origin, feet) {
  const p = localFeet(origin, feet)
  return !!p && p.x >= 10 && p.x < 17 && p.z >= 11 && p.z < 17 && p.y >= 1 && p.y < 4
}

function entryFloorCells (origin) {
  if (starter.isStarter(origin)) return starterAccess.entryFloorCells(origin)
  return [[17, 0, 14], [16, 0, 14], [15, 0, 14], [14, 0, 14], [13, 0, 14], [13, 0, 13], [13, 0, 12], [13, 0, 11], [13, 0, 10]].map(at => model.transform(at, origin))
}

function accessLayout (origin) {
  if (starter.isStarter(origin)) return starterAccess.layout(origin)
  const steps = model.placements(origin)
  const by = id => steps.find(step => step.id === id)
  const door = id => {
    const step = steps.find(step => step.assemblyId === id), assembly = model.assemblies(origin).find(a => a.id === id)
    const [dx, dz] = DELTA[step.expectedCells[0].state.closed_plane_side]
    return { step, outside: centred({ ...step.position, x: step.position.x + dx, z: step.position.z + dz }), inside: centred({ ...step.position, x: step.position.x - dx, z: step.position.z - dz }), buttons: assembly.button_ids.map(by) }
  }
  const outer = door('outer-door'), inner = door('inner-door')
  const ladder = model.BLUEPRINT.access.roof_ladder, column = model.transform(ladder.positions[0], origin)
  return { outer, inner, approach: centred(model.transform(model.BLUEPRINT.access.main_entry.approach, origin)), bottom: centred(model.transform([13, 1, 9], origin)), roof: centred(model.transform(ladder.rooftop_exit, origin)), hatch: by(ladder.hatch_id), column: { x: column.x, z: column.z } }
}

function standKnown (getBlock, feet) {
  const at = { x: Math.floor(feet.x), y: feet.y, z: Math.floor(feet.z) }, floor = read(getBlock, { ...at, y: at.y - 1 })
  return floor?.known === true && floor.boundingBox === 'block' && !low(floor) && plainAir(read(getBlock, at)) && plainAir(read(getBlock, { ...at, y: at.y + 1 }))
}

function entranceStands (getBlock, origin) {
  if (starter.isStarter(origin)) return starterAccess.entranceStands(getBlock, origin)
  const { outer, inner } = accessLayout(origin)
  return { outside: standKnown(getBlock, outer.outside) ? outer.outside : null, entry: standKnown(getBlock, inner.inside) ? inner.inside : null }
}

function doorState (getBlock, step) {
  if (step.cells.every(at => plainAir(read(getBlock, at)))) return 'absent'
  if (!model.standing(step, getBlock)) return 'unknown'
  const open = bit(read(getBlock, step.position).properties?.open_bit)
  return open === true || open === 1 ? 'open' : open === false || open === 0 ? 'closed' : 'unknown'
}

async function waitFor (test, { aborted, now, sleep }, ms = 3000) {
  const end = now() + ms
  for (let tick = 0; tick <= Math.ceil(ms / 50) && !aborted(); tick++) {
    if (test()) return true
    if (now() >= end) break
    await sleep(50)
  }
  return !aborted() && test()
}

async function walkTo (ctx, feet, wet = false) {
  if (ctx.aborted()) return false
  if (near(ctx.getFeet(), feet, wet)) return true
  try { return !!await (wet ? ctx.walk(feet, { allowWater: true }) : ctx.walk(feet)) && !ctx.aborted() && near(ctx.getFeet(), feet, wet) } catch { return false }
}

async function crossDoor (ctx, door, other, entering) {
  // Where a crossing stopped, in the log: a failed crossing said nothing, and from the roofed room the way out could not
  // be told from the way up (live 2026-12-02 16:09-16:13 JST).
  const fail = why => { const at = ctx.getFeet?.(); ctx.log?.(`プレイヤーモード: ${door.step.assemblyId === 'outer-door' ? '外扉' : '内扉'}を${entering ? '入る' : '出る'}向きに通れません（${why}、足元 ${at ? `${Math.floor(at.x)}, ${Math.floor(at.y)}, ${Math.floor(at.z)}` : '?'}）`); return false }
  const from = entering ? door.outside : door.inside, to = entering ? door.inside : door.outside
  // Standing in the door's own cell, shut in beside its panel (a crossing cut short: the behaviour code was reloaded
  // half way through and the button's pulse ran out): no walk is planned from there, so the crossing does not begin by
  // walking to its near side. It presses whichever of the door's buttons it reaches and walks on. Left like that the
  // Bot stood in the inner door's cell (15338.49, 79, 11516.71) and every approach of the build ended there (live
  // 2026-12-02 09:12-09:20 JST, 「The current footprint has no known safe support」, 「NO_BUILD_ROUTE・調べたマス 22」).
  const inDoor = () => inDoorCell(door, ctx.getFeet())
  let shutIn = inDoor()
  // The plain walk digs nothing: shut in a pit of the Bot's own scaffold dirt in the porch, dug out round a stair it
  // waterlogged, every way out was 「手前まで歩けません」 and 「NO_BUILD_ROUTE」 to stands past the shut outer door, 1,700
  // times in five minutes (live 2026-12-02 19:07-19:14 JST, feet (15336.5, 80, 11518.5), dirt east of it). The door's
  // near side is on this side of it, so the dig-and-stack way reaches it.
  const wetWalk = target => shallowWaterAt(ctx.getBlock, target) || footprintWet(ctx.getBlock, ctx.getFeet())
  const stepOut = async () => await walkTo(ctx, to, wetWalk(to)) || (!wetWalk(to) && porchFlooded(ctx.getBlock, ctx.origin) && await walkTo(ctx, to, true))
  const reach = async () => await walkTo(ctx, from, wetWalk(from)) ||
    !wetWalk(from) && porchFlooded(ctx.getBlock, ctx.origin) && await walkTo(ctx, from, true) ||
    typeof ctx.buildWalk === 'function' && !ctx.aborted() && await ctx.buildWalk(from) && await walkTo(ctx, from, wetWalk(from))
  const state = () => doorState(ctx.getBlock, door.step)
  // Shut in the door's cell:
  // - If the closed panel is not between the feet and `to`, walk straight out to `to` without opening the door.
  // - Only step back to `from` when the opening panel would swing onto the feet AND `from` is on this side of the
  //   closed panel (live 2026-12-04 11:19-11:58 JST: off-centre (0.44, 0.62) overlapped the swung panel; live 12:29-12:46
  //   JST: centred (0.45, 0.5) did not overlap it, yet unconditionally walking back into the shallow-water porch stalled
  //   at (15341.4-15341.5, 79, 11519.5) and blocked pressing the button 63 times in 17 minutes).
  if (shutIn && state() === 'closed') {
    if (!closedPanelBlocks(door.step, ctx.getFeet(), to) && await stepOut()) return true
    if (inDoor() && overlapsOpenedPanel(ctx.getBlock, door.step, ctx.getFeet()) && !closedPanelBlocks(door.step, ctx.getFeet(), from) && await walkTo(ctx, from, wetWalk(from))) shutIn = false
  }
  if (!shutIn && !await reach()) return fail('手前まで歩けません')
  if (state() === 'absent') return walkTo(ctx, to, wetWalk(to))
  if (state() === 'unknown' || typeof ctx.useBlock !== 'function') return fail(`扉の状態 ${state()}`)
  // There is never an instruction to open the other door while this one is
  // open. A powered/stuck/unknown opposite door keeps the passage stopped.
  const isolated = () => ['closed', 'absent'].includes(doorState(ctx.getBlock, other.step))
  if (!await waitFor(isolated, ctx)) return fail('もう一方の扉が閉まりません')
  for (let attempt = 0; attempt < 2 && !ctx.aborted(); attempt++) {
    if (state() !== 'open') {
      // Inner: button 1 is in the room. Outer: button 3 is outside.
      const index = door.step.assemblyId === 'outer-door' ? entering ? 0 : 1 : entering ? 1 : 0
      // From the door's own cell either button will do: the one of this side first, then the other.
      // A button of another kind in the drawn cell opens the iron door too (door-button-fix.js puts back a wooden one).
      const pressable = button => !!button && (model.standing(button, ctx.getBlock) || BUTTON.test(read(ctx.getBlock, button.position)?.name ?? ''))
      // This side's button knocked off (a creeper, live 2026-12-07 22:50 JST): put one back before giving up.
      const fix = typeof ctx.fixButton === 'function' ? ctx.fixButton : buttonFixer()
      if (!shutIn && door.buttons[index] && !pressable(door.buttons[index]) && typeof fix === 'function' && !ctx.aborted()) {
        try { await fix(door.buttons[index]) } catch { /* reported as missing below */ }
      }
      const buttons = shutIn ? [door.buttons[index], door.buttons[1 - index]].filter(pressable) : [door.buttons[index]]
      if (!buttons.length || !pressable(buttons[0])) return fail('ボタンがありません')
      let pressed = false
      for (const button of buttons) {
        try { if (await ctx.useBlock({ action: 'toggle', position: button.position, open: true }) !== false) { pressed = true; break } } catch { /* the next button */ }
      }
      if (!pressed) return fail('ボタンを押せません')
      if (!await waitFor(() => state() === 'open', ctx, 1500)) return fail('押しても開きません')
    }
    if (await stepOut()) return waitFor(() => state() === 'closed', ctx)
    if (inDoor()) {
      shutIn = true
      if (state() === 'closed' && !closedPanelBlocks(door.step, ctx.getFeet(), to) && await stepOut()) return true
      continue // in the door's cell: press a button from here on the next attempt
    }
    if (!await walkTo(ctx, from, wetWalk(from)) || !await waitFor(() => state() === 'closed', ctx)) return fail('通り抜けられず、戻れません')
  }
  return fail('通り抜けられません')
}

async function roofAccess (options) {
  if (starter.isStarter(options.origin)) return false
  const ctx = { aborted: () => false, now: Date.now, sleep: ms => new Promise(resolve => setTimeout(resolve, ms)), ...options }
  const { origin, getBlock, getFeet, useBlock, ladderMove, direction = 'up' } = ctx
  if (typeof ladderMove !== 'function' || typeof useBlock !== 'function' || ctx.aborted()) return false
  const layout = accessLayout(origin), up = direction !== 'down', target = up ? layout.roof : layout.bottom
  const landing = up ? layout.bottom : layout.roof
  // Already in the open hatch over the ladder (the dig-and-stack way up ends there once the hatch is placed): down the
  // ladder from where it stands. The walk to the roof landing beside it was refused from that part-supported cell,
  // 669 times in six minutes (「Partial ledge descent lacks bounded known support」, live 2026-12-02 17:18-17:24 JST,
  // feet (15339.52, 84, 11514.43) in the hatch at (15339, 84, 11514)).
  // Also on the shaft top within a block of the roof (Gemini's foot check): the same ladder, no walk to the landing.
  const feet = getFeet()
  const overShaft = !up && !!feet && Math.floor(feet.x) === layout.column.x && Math.floor(feet.z) === layout.column.z
  const inHatch = overShaft && Math.abs(feet.y - layout.hatch.position.y) < 0.75
  const onShaftTop = overShaft && feet.y > layout.bottom.y + 0.2 && feet.y <= layout.roof.y + 1.2
  // Which part of the ladder way failed, in the log (once a minute per part): from the open hatch the way down said
  // nothing at all for an hour, and whether the hatch, its toggle or the ladder move refused could not be told (live
  // 2026-12-02 17:18-18:30 JST, feet (15339.52, 84, 11514.43)).
  const fail = why => {
    const now = Date.now(), key = `${direction}:${why}`
    if (!(roofAccessSaid.get(key) > now - 60000)) { roofAccessSaid.set(key, now); const at = getFeet(); ctx.log?.(`プレイヤーモード: はしごで屋上を${up ? '上がれません' : '下りられません'}（${why}、足元 ${at ? `${Math.floor(at.x)}, ${Math.floor(at.y)}, ${Math.floor(at.z)}` : '?'}）`) }
    return false
  }
  if (!model.standing(layout.hatch, getBlock)) return fail('ハッチを確認できません')
  if (!inHatch && !onShaftTop && !await walkTo(ctx, landing)) return fail('乗り口まで歩けません')
  // The dry collar hides the hatch from the neighbouring ground landing.
  // Its line is visible from the centre of the supported, dry ladder shaft.
  const shaftGround = { x: layout.column.x + 0.5, y: origin.y + 1, z: layout.column.z + 0.5 }
  if (up && !await walkTo(ctx, shaftGround)) return fail('縦穴の下まで歩けません')
  const climbTarget = up ? target : shaftGround
  const hatchIs = open => { const block = read(getBlock, layout.hatch.position); return model.standing(layout.hatch, getBlock) && [open, Number(open)].includes(bit(block.properties?.open_bit)) }
  try {
    if (!hatchIs(true) && await useBlock({ action: 'toggle', position: layout.hatch.position, open: true }) === false) return fail('ハッチを開けられません')
    if (!await waitFor(() => hatchIs(true), ctx)) return fail('ハッチが開いたと確認できません')
    const moved = await ladderMove({ column: layout.column, from: { ...getFeet() }, to: climbTarget })
    if (ctx.aborted()) return false
    if (moved?.status !== 'completed' || moved.serverConfirmed !== true || !near(getFeet(), climbTarget)) return fail(`はしごの移動 ${String(moved?.code ?? moved?.reason ?? moved?.status ?? (moved === undefined ? 'なし' : '?')).slice(0, 80)}`)
    if (!hatchIs(false) && await useBlock({ action: 'toggle', position: layout.hatch.position, open: false }) === false) {
      if (up || !await walkTo(ctx, shaftGround) || await useBlock({ action: 'toggle', position: layout.hatch.position, open: false }) === false) return fail('ハッチを閉められません')
    }
    if (!await waitFor(() => hatchIs(false), ctx)) return fail('ハッチが閉じたと確認できません')
    if (!up && !await walkTo(ctx, target)) return fail('降り口まで歩けません')
    return true
  } catch (error) { return fail(String(error?.code ?? error?.message ?? error).slice(0, 80)) }
}
const roofAccessSaid = new Map()

async function crossWaterguard (options) {
  if (starter.isStarter(options.origin)) return starterAccess.cross(options)
  const ctx = { aborted: () => false, now: Date.now, sleep: ms => new Promise(resolve => setTimeout(resolve, ms)), ...options }
  const { origin, getFeet, direction = 'enter' } = ctx, entering = direction !== 'leave', layout = accessLayout(origin)
  if (typeof ctx.reconcileOrigin === 'function') { try { await ctx.reconcileOrigin() } catch { /* crossed from the working position */ } }
  if (!getFeet() || ctx.aborted()) return false
  if (waterguardInside(origin, getFeet()) && localFeet(origin, getFeet()).y >= 4 && !await roofAccess({ ...ctx, direction: 'down' })) return false
  // Into the porch only (a build stand between the doors): from the room through the inner door, from outside through the outer one.
  if (direction === 'porch') {
    const porch = () => waterguardPorch(origin, getFeet()) && !inDoorCell(layout.outer, getFeet()) && !inDoorCell(layout.inner, getFeet())
    if (porch()) return true
    if (waterguardRoom(origin, getFeet()) || inDoorCell(layout.inner, getFeet())) return await crossDoor(ctx, layout.inner, layout.outer, false) && porch()
    return await crossDoor(ctx, layout.outer, layout.inner, true) && porch()
  }
  if (entering && waterguardRoom(origin, getFeet())) return true
  if (!entering && !waterguardInside(origin, getFeet())) return true
  const inPorch = () => waterguardPorch(origin, getFeet())
  if (entering) {
    if ((!inPorch() || inDoorCell(layout.outer, getFeet())) && !await crossDoor(ctx, layout.outer, layout.inner, true)) return false
    return await crossDoor(ctx, layout.inner, layout.outer, true) && waterguardRoom(origin, getFeet())
  }
  if ((!inPorch() || inDoorCell(layout.inner, getFeet())) && !await crossDoor(ctx, layout.inner, layout.outer, false)) return false
  return await crossDoor(ctx, layout.outer, layout.inner, false) && !waterguardInside(origin, getFeet())
}

module.exports = { accessLayout, entryFloorCells, entranceStands, waterguardInside, waterguardRoom, waterguardPorch, localFeet, crossWaterguard, roofAccess, doorState }
