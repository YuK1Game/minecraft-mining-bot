'use strict'

// The scaffold's hands: ordinary walking, mining and placement through the
// runtime's operations. Every answer comes from received data: a mined cell
// is received air, a placed block a received solid block, the dirt count the
// received inventory, a walk the working position at the target.
const AIR = /^minecraft:(?:air|cave_air|void_air)$/
const DIRT = 'minecraft:dirt'
// What the climb may stand on: dirt first, then the cobblestone it mined on the way. In the nether the rock dug on
// the way is netherrack: the bridge toward the blaze spawner over the fortress's cavern had only the 78 cobblestone
// carried (live 2026-12-10 03:48 JST, (1976, 69, 2098)).
const FILL = [DIRT, 'minecraft:cobblestone', 'minecraft:cobbled_deepslate', 'minecraft:netherrack']
// What is put down first: cobblestone last, it makes pickaxes and swords. Live 2026-12-11 15:24-15:38 JST the climbs
// of the pearl hunt put down cobblestone 23 → 0 with 268 netherrack in the bag, and at 15:40 the tunnel home had no
// pickaxe and nothing to make one of.
const PUT_FIRST = Object.freeze([DIRT, 'minecraft:netherrack', 'minecraft:cobbled_deepslate', 'minecraft:cobblestone'])
const FACES = [[0, -1, 0], [0, 1, 0], [0, 0, -1], [0, 0, 1], [-1, 0, 0], [1, 0, 0]]
const OPENS = /chest|shulker|barrel|furnace|smoker|crafting_table|(?:^minecraft:|_)bed$|door|fence_gate|button|lever|anvil|enchanting_table|brewing_stand|hopper|dispenser|dropper|grindstone|loom|stonecutter|cartography_table|smithing_table|lectern|bell$|note_block|jukebox|beacon|cauldron|composter/
const { low, offGrid } = require('./low-block')
const { adrift, footings, lavaUnderEdge } = require('./ledge-footing')
const { digTool, toolNeeded, premiumSpent } = require('./dig-tool')
const { miningStatus } = require('./mining/mine-observed')
const { toolOf } = require('../quarry/quarry-rules')
const { shutDoorOnWay } = require('./door-on-way')
const { isOpen } = require('../movement/door-cell')
const { snowEdgeCenter } = require('../movement/snow-stance')
const { normalizeFootOrigin } = require('./foot-normalize')

function createScaffoldPorts ({ operations, getBlock, getFeet, getInventory, getMotion, getHealth = () => null, getHeld = () => null, getScope = () => null, pillarStep, noteScaffold = () => {}, disposed = () => false, log = () => {}, sleep = ms => new Promise(resolve => setTimeout(resolve, ms)), now = Date.now }) {
  const block = (x, y, z) => getBlock(x, y, z)
  const air = cell => { const found = block(cell.x, cell.y, cell.z); return found?.known === true && AIR.test(found.name ?? '') }
  const until = async (test, ms) => { const end = now() + ms; while (now() < end && !disposed()) { if (test()) return true; await sleep(50) } return test() }
  const stacks = () => (getInventory()?.items ?? []).filter(item => item?.name === DIRT && item.count > 0)
  const dirt = () => getInventory()?.known === true ? stacks().reduce((sum, item) => sum + item.count, 0) : 0

  // A temporary footing the Bot just placed, written down so that the finished build takes it back (scaffold-ledger.js).
  const noted = at => {
    const found = block(at.x, at.y, at.z)
    if (found?.known === true && found.boundingBox === 'block' && found.name) { try { noteScaffold({ x: at.x, y: at.y, z: at.z }, found.name) } catch { /* the walk goes on */ } }
  }
  const held = name => getInventory()?.known === true ? (getInventory().items ?? []).filter(item => item?.name === name && item.count > 0).reduce((sum, item) => sum + item.count, 0) : 0
  const fill = () => FILL.reduce((sum, name) => sum + held(name), 0)

  let why = null // the last refusal, for the log
  let said = '' // the last refusal's message
  const refused = error => { why = String(error?.code ?? error?.message ?? error); said = String(error?.message ?? error); return false }
  // A start refused only because the previous operation is still ending is
  // tried again for a few seconds (real Realm 2026-11-15: every scaffold job
  // began in the same millisecond as the autonomy's stop and was refused with
  // 「前の操作の終了処理を待ってください。」).
  const WAIT = /待って|待機|使用中|確認しています|停止してから/
  async function begin (start) {
    const end = now() + 10000
    for (;;) {
      try { start(); return true } catch (error) {
        if (!WAIT.test(String(error?.message ?? '')) || now() >= end || disposed()) return refused(error)
        await sleep(100)
      }
    }
  }
  // A walk refused because the body hangs a little above its floor (a step
  // cut short, e.g. by a fight) first lands with the ordinary settle, then is
  // planned again. Nothing else moves the prediction while idle (real Realm
  // 2026-11-16 20:23-20:28 JST: half-way up its own tunnel, every walk, climb
  // and trip was refused with "Wait for a supported landing before planning"
  // for five minutes, until a server position arrived).
  // A walk begun in the air is refused as a low step-down too (navigation tries one from feet off the grid): a jump of
  // the dig-and-stack walk failed mid-air (「No safe one-tick prediction is available」), the input stream stopped with
  // the feet at 80.17 over the edge of a dirt block, and for twenty minutes every walk, step-down and plan was 「Low
  // block step-down lacks bounded known support」 or 「NO_BUILD_ROUTE・調べたマス 2」: nothing let it fall (live
  // 2026-12-02 16:49-17:00 JST, beside the Waterguard porch at (15334.8, 80.17, 11518.3)).
  const waitMotion = async ms => {
    await sleep(50)
    await until(() => !['moving', 'settling'].includes(getMotion()?.phase), ms)
    if (['moving', 'settling'].includes(getMotion()?.phase)) {
      try { operations.movement.stop?.('歩行待機が時間切れになりました。') } catch {}
      await until(() => !['moving', 'settling'].includes(getMotion()?.phase), 1000)
    }
  }
  const LANDING = /supported landing|Low block step-down lacks bounded known support/
  const LAVA_RE = /^(?:minecraft:)?(?:flowing_)?lava$/
  const isLava = found => found?.known === true && (LAVA_RE.test(found.name ?? '') || (Array.isArray(found.extra) && found.extra.some(layer => LAVA_RE.test(layer?.name ?? ''))))
  const lavaAdjacentTo = at => {
    if (!at || ![at.x, at.y, at.z].every(Number.isFinite)) return false
    const cx = Math.floor(at.x), cy = Math.floor(at.y + 0.001), cz = Math.floor(at.z)
    for (const dy of [-2, -1, 0, 1]) {
      for (const [dx, dz] of [[0, 0], [1, 0], [-1, 0], [0, 1], [0, -1]]) {
        if (isLava(block(cx + dx, cy + dy, cz + dz))) return true
      }
    }
    return false
  }
  const underfootCell = at => {
    if (!at || ![at.x, at.y, at.z].every(Number.isFinite)) return null
    const cx = Math.floor(at.x), cy = Math.floor(at.y + 0.001), cz = Math.floor(at.z)
    if (at.y < cy - 0.01) return null
    return { x: cx, y: cy - 1, z: cz }
  }
  // True when the cell directly under the feet is received air with no lava right below or in the body:
  // placing a carried block there turns an airborne/rim perch into a solid floor without stepping toward lava.
  const underfootAir = at => {
    const under = underfootCell(at)
    if (!under) return false
    const found = block(under.x, under.y, under.z)
    if (found?.known !== true || !AIR.test(found.name ?? '') || found.extra?.length) return false
    const below = block(under.x, under.y - 1, under.z)
    if (below?.known !== true || isLava(below) || isLava(block(under.x, under.y + 1, under.z)) || isLava(block(under.x, under.y + 2, under.z))) return false
    return true
  }
  async function land () {
    if (typeof operations.movement.settle !== 'function') return false
    const started = await begin(() => operations.movement.settle({ maxTicks: 40, maxDrop: 1, maxHorizontal: 1 }))
    if (started) {
      await waitMotion(5000)
      if (!offGrid(getFeet())) return true
    }
    // If a stale horizontal prediction velocity drifts into an adjacent lava column during settle,
    // retry once as a stationary vertical drop (zero horizontal velocity) so the body settles straight down.
    if (offGrid(getFeet()) && await begin(() => operations.movement.settle({ maxTicks: 40, maxDrop: 1, maxHorizontal: 1, velocity: { x: 0, y: 0, z: 0 }, onGround: false }))) {
      await waitMotion(5000)
      return !offGrid(getFeet())
    }
    return started
  }
  // Standing on a chest (feet off the half-block grid) no walk can be
  // planned: one step down onto a floor cell beside it first
  // (movement/low-step-down.js, modes/low-block.js).
  async function stepOff (toward = null) {
    const at = getFeet()
    if (!offGrid(at)) return false
    const y = Math.floor(at.y), cx = Math.floor(at.x), cz = Math.floor(at.z), out = []
    // The physics model settles on the 7/8 top of soul sand. Its useful
    // neighbour is often a full block on that layer, not a step down.
    const under = block(cx, y, cz)
    const shallow = Math.abs(at.y - y - 0.875) < 1e-4 && under?.known === true &&
      under.name === 'minecraft:soul_sand' && under.boundingBox === 'block' && !under.extra?.length
    for (let dx = -1; dx <= 1; dx++) for (let dz = -1; dz <= 1; dz++) {
      const x = cx + dx, z = cz + dz, below = block(x, y - 1, z)
      if (shallow && Math.abs(dx) + Math.abs(dz) === 1) {
        const tread = block(x, y, z)
        if (tread?.known && tread.boundingBox === 'block' && !tread.extra?.length && !low(tread) &&
            !/soul_sand|fire|magma|cactus/.test(tread.name) && air({ x, y: y + 1, z }) && air({ x, y: y + 2, z })) {
          out.push({ x: x + 0.5, y: y + 1, z: z + 0.5 })
        }
      }
      if ((dx || dz) && below?.known === true && below.boundingBox === 'block' && !low(below) && air({ x, y, z }) && air({ x, y: y + 1, z })) out.push({ x: x + 0.5, y, z: z + 0.5 })
    }
    const cost = cell => toward ? Math.hypot(cell.x - toward.x, cell.z - toward.z) : Math.hypot(cell.x - at.x, cell.z - at.z)
    const choices = out.sort((a, b) => cost(a) - cost(b)).slice(0, 4)
    const center = snowEdgeCenter(block, at)
    if (center) choices.unshift(center)
    for (const cell of choices) {
      if (disposed()) return false
      if (!await begin(() => operations.movement.start(cell, { lowStepDown: true, maxDistance: 2, maxTicks: 40 }))) continue
      await waitMotion(5000)
      if (!offGrid(getFeet())) return true
    }
    return false
  }
  // On the rim of a block (the body's centre over air, or an edge of it over water one block down: ledge-footing.js)
  // no walk can be planned either: one simulated connector onto a full stand, level or one block lower. It counts
  // when the feet's own cell has a floor and no edge of the body is over water.
  const RIM = /starting footprint has no known safe support/
  async function plugUnderfoot () {
    const under = underfootCell(getFeet())
    if (!under || !underfootAir(getFeet())) return false
    return fillCell(under, '宙づり・縁の足元')
  }
  // A carried block into an air or lava cell beside the feet, against a received full block next to it.
  async function fillCell (under, what) {
    if (typeof operations.interactions?.previewPlaceAgainst !== 'function' || typeof operations.interactions?.placeAgainst !== 'function') return false
    const solid = () => { const found = block(under.x, under.y, under.z); return found?.known === true && found.boundingBox === 'block' }
    if (solid()) return true
    const material = PUT_FIRST.find(name => held(name) > 0)
    if (!material) { why = 'NO_BLOCK'; return false }
    const have = () => (getInventory()?.items ?? []).filter(item => item?.name === material && item.count > 0)
    let item = have().find(stack => stack.slot <= 8)
    if (!item && have().length) { try { await operations.inventory.equip(have()[0].slot) } catch (error) { return refused(error) } item = have().find(stack => stack.slot <= 8) }
    if (!item) { why = 'NO_BLOCK'; return false }
    const supports = [
      { x: under.x, y: under.y - 1, z: under.z },
      { x: under.x, y: under.y, z: under.z - 1 },
      { x: under.x, y: under.y, z: under.z + 1 },
      { x: under.x - 1, y: under.y, z: under.z },
      { x: under.x + 1, y: under.y, z: under.z }
    ]
    // The face the eye sees most squarely first: one seen edge-on is the likeliest to be refused.
    const eye = getFeet(), front = c => (eye.x - c.x - 0.5) * (under.x - c.x) + (eye.y + 1.62 - c.y - 0.5) * (under.y - c.y) + (eye.z - c.z - 0.5) * (under.z - c.z)
    const lava = isLava(block(under.x, under.y, under.z))
    if (lava) supports.sort((a, b) => front(b) - front(a))
    for (const clicked of supports) {
      const face = FACES.findIndex(([dx, dy, dz]) => clicked.x + dx === under.x && clicked.y + dy === under.y && clicked.z + dz === under.z)
      if (face < 0) continue
      const support = block(clicked.x, clicked.y, clicked.z)
      if (support?.known !== true || support.boundingBox !== 'block' || OPENS.test(support.name ?? '')) continue
      const options = { position: under, slot: item.slot, clicked, face }
      let preview = null
      try { preview = operations.interactions.previewPlaceAgainst(options) } catch (error) { refused(error); continue }
      if (preview?.ready !== true) { why = String(preview?.errors?.[0] ?? 'PLACE_REFUSED'); continue }
      let sent = false
      if (!await begin(() => { const run = operations.interactions.placeAgainst(options); sent = true; Promise.resolve(run).catch(refused) })) { if (sent) return false; continue }
      const laid = await until(solid, lava ? 1500 : 5000)
      if (!laid && lava) { why = 'PLACE_UNCONFIRMED'; continue } // another face
      if (laid) {
        noted(under)
        log(`プレイヤーモード: ${what} (${under.x}, ${under.y}, ${under.z}) に足場ブロックを置きました`)
      }
      return laid
    }
    return false
  }
  async function footing (toward = null) {
    let filled = false
    for (const cell of lavaUnderEdge(block, getFeet())) { if (!await fillCell(cell, '体の端がかかった溶岩')) break; filled = true }
    const at = getFeet()
    if (!at) return false
    if (filled && !lavaUnderEdge(block, at).length && !adrift(block, at)) return true
    const onLedge = adrift(block, at)
    const airUnder = underfootAir(at)
    if (!onLedge && !airUnder) return false
    // When hanging off-grid over air or perched on a rim beside lava, secure a solid block directly underfoot
    // before attempting any sideways step that could be refused or slip near lava.
    if (airUnder && (offGrid(at) || lavaAdjacentTo(at))) {
      if (await plugUnderfoot()) {
        if (offGrid(getFeet())) await land()
        const after = getFeet()
        if (after && !offGrid(after) && !adrift(block, after)) return true
      }
    }
    if (adrift(block, getFeet())) {
      for (const stand of footings(block, getFeet(), toward)) {
        if (!await begin(() => operations.movement.start(stand.target, stand.options))) continue
        await waitMotion(5000)
        const after = getFeet()
        if (after && !offGrid(after) && !adrift(block, after)) return true
      }
    }
    if (underfootAir(getFeet()) && await plugUnderfoot()) {
      if (offGrid(getFeet())) await land()
      const after = getFeet()
      if (after && !offGrid(after) && !adrift(block, after)) return true
    }
    return false
  }
  // A closed door on the way is clicked open first (door-on-way.js); it counts as open by its received open_bit.
  async function unlatch (target) {
    const door = shutDoorOnWay(block, getFeet(), target)
    if (!door || typeof operations.interactions?.useDoor !== 'function') return false
    let sent = null
    if (!await begin(() => { sent = operations.interactions.useDoor(door) })) return false
    try { await sent } catch (error) { return refused(error) }
    const open = await until(() => isOpen(block(door.x, door.y, door.z)), 3000)
    if (open) log(`プレイヤーモード: 歩く道の閉じたドア (${door.x}, ${door.y}, ${door.z}) を開けました`)
    return open
  }
  // Leaves or vines in the body's own cells: no walk starts from there (「The current footprint has no known safe
  // support」), and none of the ways above applies. A sapling the Bot planted by its base grew round it, its head in the
  // birch leaves at (15335, 80, 11517), and every walk and every dig-and-build route was refused for thirteen minutes
  // (live 2026-11-30 11:30-11:44 JST, NO_BUILD_ROUTE 610 times). The leaves over the feet are cut away first.
  const BODY = /current footprint has no known safe support/
  const SOFT = /^minecraft:(?:[a-z0-9_]+_leaves|vine|leaf_litter)$/
  async function freeBody () {
    const at = getFeet()
    if (!at) return false
    const x = Math.floor(at.x), y = Math.floor(at.y + 0.001), z = Math.floor(at.z)
    let cut = 0
    for (const cell of [{ x, y: y + 1, z }, { x, y, z }]) {
      const found = block(cell.x, cell.y, cell.z)
      if (found?.known !== true || !SOFT.test(found.name ?? '')) continue
      if (!await begin(() => operations.mining.start([{ ...cell, accessPreparation: 'tree_access', expectedName: found.name }]))) continue
      if (await until(() => air(cell), 5000)) cut++
    }
    if (cut) log(`プレイヤーモード: 体に重なっていた木の葉を ${cut} 個払いました`)
    return cut > 0
  }
  const isWaterBlock = found => found?.known === true && /^minecraft:(?:flowing_)?water$/.test(found.name ?? '')
  const inWater = at => {
    if (!at) return false
    const x = Math.floor(at.x), y = Math.floor(at.y + 0.01), z = Math.floor(at.z)
    const found = block(x, y, z)
    if (isWaterBlock(found)) return true
    // Floating on top of shallow water (e.g. feet.y 80.0-80.2 above water at y=79, cell y=80 is air/torch):
    // still water-buoyant, so dry-only settle/footing must be skipped (live 2026-12-04 10:47-11:00 JST).
    return at.y - y <= 0.51 && found?.known === true && found.boundingBox !== 'block' && isWaterBlock(block(x, y - 1, z))
  }
  // sprint: asked for by a walk away from an enemy; the movement grants it only above six hunger points on a dry route.
  // throughDamage: a walk out of fire, not ended by the burns it walks out of (movement.js).
  const walk = (target, { sprint = false, allowWater = false, throughDamage = false } = {}) => stride(target, false, sprint === true, allowWater === true, 0, throughDamage === true)
  // A dry walk is ended by the movement at every accepted server correction (movement.js continues only wet walks),
  // and on a step up or down the server corrects the landing a few hundredths of a metre. Returned as a refusal, the
  // nether way back chose another cell each time and went to and fro between two cells for over half an hour
  // (live 2026-12-10 07:20-07:57 JST, (1934, 71, 1811), 「WALK_SHORT:Server correction replayed through sent input」
  // ×178). Such a walk is walked on from where the Bot stands while each one comes nearer, up to CORRECTED_MAX times.
  const CORRECTED_MAX = 4
  const corrected = () => /Server correction replayed|Authoritative server (?:update|position)/.test(String(getMotion()?.reason ?? ''))
  const gap = (at, target) => at ? Math.hypot(at.x - target.x, at.z - target.z) + Math.abs(at.y - target.y) : Infinity
  async function stride (target, again, sprint = false, allowWater = false, walkedOn = 0, throughDamage = false) {
    const how = { maxDistance: 16, ...(sprint ? { sprint: true } : {}), ...(allowWater ? { allowWater: true } : {}), ...(throughDamage ? { throughDamage: true } : {}) }
    if (!again) await unlatch(target)
    const from = gap(getFeet(), target)
    // Dry-only settle/stepOff/footing always run with allowWater:false; in water they fail with
    // "Water prediction is experimental and disabled" and overwrite the real walk refusal (live 2026-12-04 10:12-10:25 JST).
    const wetOrigin = allowWater && inWater(getFeet())
    const started = await normalizeFootOrigin({
      target,
      startWalk: () => begin(() => operations.movement.start(target, how)),
      readFailure: () => ({ said, why }),
      getFeet,
      offGrid,
      freeBody,
      footing: wetOrigin ? () => false : footing,
      stepOff: wetOrigin ? () => false : stepOff,
      land: wetOrigin ? () => false : land
    })
    if (!started) return false
    await waitMotion(12000)
    const at = getFeet()
    const there = !!at && Math.hypot(at.x - target.x, at.z - target.z) <= 0.45 && Math.abs(at.y - target.y) <= (allowWater ? 0.85 : 0.2)
    // A walk that began and ended short: how the motion itself ended is the refusal the caller logs (before, `why`
    // kept an older refusal or nothing: real Realm 2026-11-23 17:38:26 and 18:20:41 JST, DOOR_WALK_REFUSED 0.3 s
    // after the walk through the house door began, with no reason in the log).
    if (!there && walkedOn < CORRECTED_MAX && corrected() && gap(at, target) < from - 0.05) return stride(target, true, sprint, allowWater, walkedOn + 1, throughDamage)
    if (!there && !again && await unlatch(target)) return stride(target, true, sprint, allowWater, 0, throughDamage)
    if (!there) { const motion = getMotion(); why = `WALK_SHORT:${String(motion?.reason ?? motion?.phase ?? '?').slice(0, 90)}` }
    return there
  }
  // From farther than one walk reaches: hops of about ten blocks toward the
  // target over received ground (the walk itself plans at most 16 blocks; real
  // Realm 2026-11-15: 「Target lies outside the bounded search area」).
  const open = (x, y, z) => { const found = block(x, y, z); return found?.known === true && found.boundingBox !== 'block' }
  // The stand nearest the wanted height (by default the highest within reach).
  // Search up to ±8 vertically so uphill hops from a lower mine entrance (e.g. Y71 -> Y78-82, live 2026-12-04
  // 05:49-06:03 JST) find the slope instead of returning null with no walk attempted and falling back to build-route.
  const standY = (x, z, near, want = near + 8) => {
    let best = null
    for (let y = near + 8; y >= near - 8; y--) { const below = block(x, y - 1, z); if (below?.known === true && below.boundingBox === 'block' && !low(below) && open(x, y, z) && open(x, y + 1, z) && (best === null || Math.abs(y - want) < Math.abs(best - want))) best = y }
    return best
  }
  // `within`: how near counts as there. With the target's height known, each
  // hop steps toward it as well and the height counts in the distance (real
  // Realm 2026-11-17 11:46 JST: 32 m from the base chest and 7 blocks above
  // it, the hops kept to the highest ground and the trip ended there).
  // `avoid(cell)`: cells no hop ends in (the caller's own ground rule, e.g. the inside of the house for work that is
  // done outside it: house/house-outdoors.js). The target itself is the caller's choice.
  async function approach (target, within = 12, { avoid = null, onHop = null } = {}) {
    const away = at => Math.hypot(target.x - at.x, target.z - at.z, Number.isFinite(target.y) ? target.y - at.y : 0)
    for (let hop = 0; hop < 10 && !disposed(); hop++) {
      const at = getFeet()
      if (!at) return false
      const dx = target.x - at.x, dz = target.z - at.z, far = away(at), flatFar = Math.hypot(dx, dz)
      if (far <= within) return true
      const base = Math.floor(at.y + 0.001), want = Number.isFinite(target.y) ? base + Math.max(-8, Math.min(8, Math.round(target.y - base))) : base + 8
      const reach = Math.max(2, Math.min(10, flatFar - within / 2))
      const reaches = reach > 4 ? [reach, Math.max(3, Math.floor(reach / 2))] : [reach]
      let moved = false
      for (const dist of reaches) {
        for (const turn of [0, 0.5, -0.5, 1, -1]) {
          const angle = Math.atan2(dz, dx) + turn, x = Math.floor(at.x + Math.cos(angle) * dist), z = Math.floor(at.z + Math.sin(angle) * dist), y = standY(x, z, base, want)
          if (y === null || avoid?.({ x, y, z }) === true) continue
          await walk({ x: x + 0.5, y, z: z + 0.5 })
          const after = getFeet()
          if (after && away(after) < far - 2) {
            if (onHop && !disposed() && away(after) > within) await onHop()
            moved = true
            break
          }
        }
        if (moved) break
      }
      if (!moved) return false
    }
    const at = getFeet()
    return !!at && away(at) <= within
  }
  const canMine = cell => { try { return operations.mining.preview([cell])?.ready === true } catch { return false } }
  // With no usable pickaxe left: plain rock by hand (slow, no drop).
  const byHand = cell => ({ x: cell.x, y: cell.y, z: cell.z, accessPreparation: 'hand_dig', ...(cell.climbShaft === true ? { climbShaft: true } : {}) })
  const canDig = cell => { try { return operations.mining.preview([byHand(cell)])?.ready === true } catch { return false } }
  async function waitMined (cell) {
    const read = () => !disposed() && miningStatus(operations)
    const before = getScope()
    let sawActive = read()?.phase === 'mining', handoffLost = false
    const ended = () => {
      const m = read()
      if (!m) return false
      if (m.phase === 'mining') { sawActive = true; return false }
      if (m.phase === 'failed' || m.phase === 'stopped' || (sawActive && m.phase === 'idle')) {
        handoffLost = m.phase === 'failed' && /queued input handoff/i.test(m.reason ?? '')
        if (m.reason) why = `MINE_${String(m.phase).toUpperCase()}:${String(m.reason).slice(0, 90)}`
        return true
      }
      return false
    }
    await until(() => air(cell) || ended(), 35000)
    // The input owner can fail after sending the break. Let the matching
    // block update arrive before the vein fills the stand below the ore.
    if (handoffLost && before != null && !air(cell)) {
      await until(() => getScope() !== before || air(cell), 1200)
      if (disposed() || getScope() !== before) return false
    }
    // A block update may precede the release of the break input. Give the
    // owner time to finish before the next click. Only air proves the cut.
    if (air(cell) && read()?.phase === 'mining') await until(() => read()?.phase !== 'mining', 800)
    return air(cell)
  }
  async function dig (cell) {
    if (air(cell)) return true
    if (!await begin(() => operations.mining.start([byHand(cell)]))) return false
    return waitMined(cell)
  }
  // Why the mining preview refuses a cell, for the log.
  const reason = cell => { try { const preview = operations.mining.preview([cell]); return preview?.ready === true ? null : String(preview?.errors?.[0] ?? preview?.error ?? '').slice(0, 160) || null } catch (error) { return String(error?.message ?? error).slice(0, 160) } }
  async function mine (cell) {
    if (air(cell)) return true
    await ready(cell)
    if (!await begin(() => operations.mining.start([cell]))) return false
    return waitMined(cell)
  }
  // The pillar block under the feet: received air there, then the feet one lower.
  async function descend (cell) {
    const name = block(cell.x, cell.y, cell.z)?.name
    await ready(cell)
    if (!await begin(() => operations.mining.start([{ ...cell, accessPreparation: 'pillar_descent', expectedName: name }]))) return false
    if (!await waitMined(cell)) return false
    return until(() => { const at = getFeet(); return !!at && at.y <= cell.y + 0.05 }, 5000)
  }
  // Why a pillar step failed, for the one who reads the log: where it was asked, where the feet were, and what stood in
  // the column (72 bare 「ASCENT_POSITION_UNCONFIRMED」 in half an hour told nothing: live 2026-12-01 06:53-07:26 JST).
  // Said once per distinct failure.
  let pillarSaid = null
  const pillarWhy = (column, feetY, reason, detail = null) => {
    const feet = getFeet(), names = [-1, 0, 1, 2].map(dy => { const b = block(column.x, Math.floor(feetY) + dy, column.z); return b?.known === true ? String(b.name ?? '').replace('minecraft:', '') + (b.properties?.['minecraft:vertical_half'] ? ':' + b.properties['minecraft:vertical_half'] : '') : '?' })
    const said = JSON.stringify({ reason, column: [column.x, column.z], feetY, feet: feet ? [Number(feet.x.toFixed(3)), Number(feet.y.toFixed(3)), Number(feet.z.toFixed(3))] : null, column_below_to_plus2: names, ...(detail ? { detail } : {}) })
    // The log keeps about 300 characters of a line: the detail goes first, in short form.
    if (said !== pillarSaid) { pillarSaid = said; log(`柱1段NG ${reason} (${column.x},${feetY},${column.z}) 下=${names[0]} ${detail ? JSON.stringify(detail).replace(/"/g, '').slice(0, 190) : ''}`) }
  }
  async function pillar (column, feetY, { any = false } = {}) {
    try {
      const material = any ? PUT_FIRST.find(name => held(name) > 0) : DIRT
      const result = await pillarStep({ jobId: 'player-tree', operationId: `player-tree:${now()}:${feetY}`, column: { x: column.x, z: column.z }, feetY, ...(material && material !== DIRT ? { material } : {}) }, {})
      if (result?.status === 'completed' && result.serverConfirmed === true) { noted({ x: column.x, y: feetY, z: column.z }); return { ok: true } }
      why = result?.checkpoint?.diagnostics?.placementResponse?.reason ?? why
      { const cp = result?.checkpoint, d = cp?.diagnostics ?? {}; pillarWhy(column, feetY, result?.reason ?? 'BLOCKED', { ph: cp?.phase ?? null, trig: d.placementTriggeredAt != null, resp: d.placementResponse ?? null, frame: d.frameFailure?.reason ?? null, det: d.failureDetail ?? null }) }
      return { ok: false, reason: result?.reason ?? 'BLOCKED' }
    } catch (error) {
      pillarWhy(column, feetY, String(error?.code ?? error?.message ?? error), error?.detail ?? null)
      return { ok: false, reason: String(error?.code ?? error?.message ?? error) }
    }
  }
  async function placeStep (cell) {
    const target = block(cell.x, cell.y, cell.z)
    if (!target?.known || !AIR.test(target.name) || target.protected || target.protectionSource || target.extra?.length) return false
    const material = PUT_FIRST.find(name => held(name) > 0)
    const before = material && held(material)
    if (!before || disposed() || getInventory()?.uncertain || !await place(cell, { any: true })) return false
    const found = block(cell.x, cell.y, cell.z)
    const after = getInventory()
    if (disposed() || !found?.known || found.name !== material || found.extra?.length ||
        !after?.known || after.uncertain || held(material) !== before - 1) return false
    noted(cell)
    return true
  }
  async function place (cell, { any = false } = {}) {
    const material = any ? PUT_FIRST.find(name => held(name) > 0) : DIRT
    const have = () => (getInventory()?.items ?? []).filter(item => item?.name === material && item.count > 0)
    let item = have().find(stack => stack.slot <= 8)
    if (!item && have().length) { try { await operations.inventory.equip(have()[0].slot) } catch { return false } item = have().find(stack => stack.slot <= 8) }
    if (!item) return false
    try { await operations.interactions.placeBlock({ position: cell, slot: item.slot }) } catch { return false }
    return until(() => { const found = block(cell.x, cell.y, cell.z); return found?.known === true && found.boundingBox === 'block' }, 5000)
  }
  // A floor block into the gap `cell` beside the feet (modes/player-build-walk.js): the ordinary
  // placement against a side face, the block under the feet first, then a block beside the gap.
  // It counts by the received block; a placement sent and not answered is not sent a second time.
  async function bridge (cell, from) {
    const solid = () => { const found = block(cell.x, cell.y, cell.z); return found?.known === true && found.boundingBox === 'block' }
    if (solid()) return true
    const material = PUT_FIRST.find(name => held(name) > 0)
    const have = () => (getInventory()?.items ?? []).filter(item => item?.name === material && item.count > 0)
    let item = have().find(stack => stack.slot <= 8)
    if (!item && have().length) { try { await operations.inventory.equip(have()[0].slot) } catch (error) { return refused(error) } item = have().find(stack => stack.slot <= 8) }
    if (!item) { why = 'NO_BLOCK'; return false }
    const beside = [[1, 0], [-1, 0], [0, 1], [0, -1]].map(([dx, dz]) => ({ x: cell.x + dx, y: cell.y, z: cell.z + dz }))
    const under = { x: from.x, y: from.y - 1, z: from.z }
    for (const clicked of [under, ...beside.filter(at => !(at.x === under.x && at.z === under.z))]) {
      const face = FACES.findIndex(([dx, dy, dz]) => clicked.x + dx === cell.x && clicked.y + dy === cell.y && clicked.z + dz === cell.z)
      if (face < 0) continue
      // A click on a block that opens (a furnace, a chest, a table, a bed, a door) opens it and places nothing: from the
      // top of the base's furnace the floor block beside it was sent against the furnace's side and never answered,
      // 「t=minecraft:air exp=dirt held=33->33」 eighteen times in seven minutes (live 2026-12-02 07:24-07:31 JST).
      if (OPENS.test(block(clicked.x, clicked.y, clicked.z)?.name ?? '')) { why = 'SUPPORT_OPENS'; continue }
      const options = { position: cell, slot: item.slot, clicked, face }
      let preview = null
      try { preview = operations.interactions.previewPlaceAgainst(options) } catch (error) { refused(error); continue }
      if (preview?.ready !== true) { why = String(preview?.errors?.[0] ?? 'PLACE_REFUSED'); continue }
      let sent = false
      if (!await begin(() => { const run = operations.interactions.placeAgainst(options); sent = true; Promise.resolve(run).catch(refused) })) { if (sent) return false; continue }
      const laid = await until(solid, 5000)
      if (laid) noted(cell)
      return laid
    }
    return false
  }
  // A pickaxe into the hand (the pillar step leaves dirt there; real Realm 2026-11-16 06:41 JST: stone overhead was
  // refused with a sword in hand, 「適切なツルハシの装備を確認できません」).
  // For a block (`cell`): the working pickaxe of the lowest tier that mines it (dig-tool.js), so rock and dirt are
  // not dug with the iron pickaxe while a stone one is carried. With no cell, or a block with no dig rule: the
  // pickaxe with the most uses left, as before.
  const { toolOf } = require('../quarry/quarry-rules')
  const usablePick = item => {
    if (!/_pickaxe$/.test(item?.name ?? '') || !(item.count > 0) || item.durabilityKnown !== true || !Number.isFinite(item.durabilityRemaining)) return false
    const tool = toolOf(item)
    return tool && tool.tier <= 3 ? item.durabilityRemaining >= 0 : item.durabilityRemaining > 2 && !premiumSpent(item)
  }
  const picks = () => (getInventory()?.items ?? []).filter(usablePick).sort((a, b) => b.durabilityRemaining - a.durabilityRemaining)
  const chosen = cell => {
    const name = cell ? block(cell.x, cell.y, cell.z)?.name : null
    return name && digTool(getInventory()?.items ?? [], name, getHeld()) || picks()[0] || null
  }
  async function pick (cell = null) {
    const item = chosen(cell)
    if (!item) return false
    // Through the inventory, into the slot the server has selected: a hotbar
    // selection alone is not confirmed by this server, and the mining check
    // then reads the old hand (real Realm 07:01 JST: refused with the wooden
    // pickaxe selected).
    try {
      const equipFn = typeof operations.inventory.equipForMining === 'function' ? operations.inventory.equipForMining : operations.inventory.equip
      const moved = await equipFn(item.slot)
      if (moved?.phase !== 'completed') return false
      // Already in the hand without a fresh hotbar selection packet: nothing was swapped or sent.
      if (moved.selectedSlotChanged === false && moved.slot === moved.sourceSlot && moved.selectionSent !== true) return true
    } catch (error) { return refused(error) }
    await sleep(250)
    return true
  }
  // Before a block is mined: the pickaxe for that block into the hand. A hand that cannot be changed is left as it
  // is, and the mining check decides as before.
  // A block no tool is needed for (dirt, grass) costs nothing with no tool in the hand: the hand is changed only
  // when it holds a tool of a higher tier than the cheapest pickaxe (the iron pickaxe, with a stone one carried).
  async function ready (cell) {
    const hand = getHeld() ?? null
    const name = block(cell.x, cell.y, cell.z)?.name, tool = name ? digTool(getInventory()?.items ?? [], name, hand) : null
    if (!tool) return
    if (hand && hand.slot === tool.slot && hand.name === tool.name) return
    if (!toolNeeded(name) && !((toolOf(hand)?.tier ?? 0) > tool.tier)) return
    const before = why
    if (!await pick(cell)) why = before
  }
  // Off an edge onto a floor two or three lower in the next cell: the navigation's predicted controlled drop
  // (movement/navigation.js `controlledDrop`). It counts when the feet are received at the lower cell.
  // `fall` over three (the route asked for it, build-route.js `maxFall`) is a jump that costs health.
  async function drop (target, fall = 3) {
    if (!await begin(() => operations.movement.start(target, { controlledDrop: true, dropLimit: Math.min(6, Math.max(3, Math.round(fall))), maxDistance: 2, maxTicks: 80 }))) return false
    await sleep(50)
    await until(() => !['moving', 'settling'].includes(getMotion()?.phase), 6000)
    const at = getFeet()
    return !!at && Math.floor(at.x) === Math.floor(target.x) && Math.floor(at.z) === Math.floor(target.z) && Math.abs(at.y - target.y) < 0.3
  }
  return { freeBody, feet: getFeet, block, dirt, fill, walk, stepOff, footing, plugUnderfoot, land, approach, canMine, mine, canDig, dig, descend, pillar, bridge, drop, health: () => { const value = getHealth(); return Number.isFinite(value) ? value : null }, place, pick, reason, why: () => why,
    placeStep, buildConditions: () => ({ scope: getScope(), inventory: getInventory() }) }
}

module.exports = { createScaffoldPorts, PUT_FIRST }
