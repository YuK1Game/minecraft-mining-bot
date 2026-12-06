'use strict'

const { Physics: PhysicsEngine, PlayerState } = require('prismarine-physics')
const { Vec3 } = require('vec3')
const { upperWaterSlab, wetSolid, sealedLowerSlab, slabShape, intersectsWetSlab, wetLowerSlab } = require('./waterlogged-slab')
const { climbableHatch } = require('./climbable-hatch')
const { hingedDoorShape } = require('./iron-door-shape')

// Prediction only. The dependency is pinned to the MIT-licensed experimental
// Bedrock branch e6181bf79c19db3eafc8a589e984f7ba623556f6 (PR #152).
// The 1.26.60 ground-speed profile is calibrated against same-tick grounded
// walk/sprint evidence from local strict BDS 1.26.60.6. Collision/gravity still
// use the experimental shared model; this is not complete Bedrock parity or
// a claim that a Realm has accepted a predicted position.
const GROUND_CALIBRATION = Object.freeze({ tag: 'bedrock-1.26.60-bds-strict-ground-v1', playerSpeed: 0.1, sprintSpeed: 0.3 })
const EYE_HEIGHT = 1.62
const CONTACT_TOLERANCE = 1e-4
// Feet this little under a surface are on it: the float32 eye height minus 1.62 leaves a few 1e-15, nothing more.
const FLOAT_NOISE = 1e-9
// A received float32 position near x/z 5000 can sit up to ~0.00025 inside a
// wall it touches; a step pushes the body out of overlaps this shallow (live
// 2026-11-18 00:21 JST: z -4924.7 read as -4924.70019531 put the swimmer
// 0.0002 into the ledge, so the water exit passed through it and sank).
const HORIZONTAL_SKIN = 1e-3
const HALF_WIDTH = 0.3
const HEIGHT = 1.8
const CONTROL_NAMES = ['forward', 'back', 'left', 'right', 'jump', 'sprint', 'sneak']
const FLAG_NAMES = ['onGround', 'isInWater', 'isInLava', 'isInWeb', 'isCollidedHorizontally', 'isCollidedVertically']
const nameOf = block => String(block?.name ?? '').replace(/^minecraft:/, '')
const isWater = name => ['water', 'flowing_water'].includes(name)
const isLava = name => ['lava', 'flowing_lava'].includes(name)

function vector (value, label) {
  if (!value || !['x', 'y', 'z'].every(axis => Number.isFinite(value[axis]))) throw new Error(`${label} must have finite x/y/z`)
  return new Vec3(value.x, value.y, value.z)
}

function plainVector (value) { return { x: value.x, y: value.y, z: value.z } }

function stateKey (name, properties) {
  return `${name}:${JSON.stringify(Object.keys(properties).sort().map(key => [key, properties[key]]))}`
}

function canonicalProperties (states) {
  return Object.fromEntries(Object.entries(states ?? {}).map(([key, value]) => [key, value?.value ?? value]))
}

function controlsForStep (controls = {}) {
  for (const [key, value] of Object.entries(controls)) {
    if (!CONTROL_NAMES.includes(key) || typeof value !== 'boolean') throw new Error(`Unsupported control: ${key}`)
  }
  return Object.fromEntries(CONTROL_NAMES.map(key => [key, controls[key] ?? false]))
}

// The table from a block state (name and properties) to its id depends on the
// registry alone and is only read. It is built once for a registry instead of
// once for every physics (about 0.1 s each; a runtime makes three).
const DEFINITIONS = new WeakMap()
// prismarine-registry hands out a new object on every call; one per version is kept so the table above is found again.
const REGISTRIES = new Map()
function registryOf (version) {
  if (!REGISTRIES.has(version)) REGISTRIES.set(version, require('prismarine-registry')(`bedrock_${version}`))
  return REGISTRIES.get(version)
}
function definitionsOf (registry) {
  let definitions = DEFINITIONS.get(registry)
  if (definitions) return definitions
  definitions = new Map()
  for (let stateId = 0; stateId < registry.blockStates.length; stateId++) {
    const state = registry.blockStates[stateId]
    if (!state) continue
    definitions.set(stateKey(nameOf(state), canonicalProperties(state.states)), stateId)
  }
  DEFINITIONS.set(registry, definitions)
  return definitions
}

function createPhysics ({ world, version = '1.26.60', registry, allowWater = false } = {}, prepared = null) {
  if (version !== '1.26.60') throw new Error('Experimental physics is restricted to Bedrock 1.26.60')
  if (typeof world?.getBlock !== 'function') throw new Error('Physics requires a known-block world reader')
  registry ??= registryOf(version)
  if (registry.type !== 'bedrock' || registry.version.minecraftVersion !== version) throw new Error('Physics registry version mismatch')
  const definitions = prepared?.definitions ?? definitionsOf(registry)
  const templates = prepared?.templates ?? new Map()

  function templateFor (raw, waterEnabled) {
    if (!raw?.known) throw new Error(`Unknown terrain: ${raw?.reason ?? 'block not received'}`)
    const name = nameOf(raw)
    if (isLava(name)) throw new Error('Lava traversal is unsupported')
    if (isWater(name) && !waterEnabled) throw new Error('Water prediction is experimental and disabled')
    const properties = raw.properties ?? {}
    const key = stateKey(name, properties)
    if (templates.has(key)) return templates.get(key)
    const definition = registry.blocksByName[name]
    const stateId = definitions.get(key)
    if (!definition || stateId == null) throw new Error(`Unknown or incomplete block state: ${name}`)
    const shapeMapping = registry.blockCollisionShapes?.blocks?.[name]
    const offset = stateId - definition.minStateId
    const shapeId = Array.isArray(shapeMapping) ? shapeMapping[offset] : shapeMapping
    const shapes = registry.blockCollisionShapes?.shapes?.[shapeId]
    if (shapeId == null || !Array.isArray(shapes)) throw new Error(`Unknown collision shape: ${name}`)
    for (const box of shapes) {
      if (!Array.isArray(box) || box.length !== 6 || !box.every(Number.isFinite) || box[0] > box[3] || box[1] > box[4] || box[2] > box[5]) {
        throw new Error(`Invalid collision shape: ${name}`)
      }
    }
    const template = {
      type: definition.id,
      name,
      stateId,
      metadata: isWater(name) ? properties.liquid_depth : offset,
      shapes: shapes.map(box => [...box]),
      properties: { ...properties }
    }
    if (!Number.isInteger(template.metadata)) throw new Error(`Missing block metadata: ${name}`)
    templates.set(key, template)
    return template
  }

  function readBlock (position, waterEnabled, replaced = null) {
    const point = vector(position, 'Block position').floored()
    const raw = replaced ?? world.getBlock(point.x, point.y, point.z)
    let template = templateFor(raw, waterEnabled)
    if ((raw.extra ?? []).some(layer => layer?.known === false)) throw new Error('Unknown terrain: secondary collision layer not received')
    const extras = (raw.extra ?? []).filter(layer => !['air', 'cave_air', 'void_air'].includes(nameOf(layer)))
    const wetSlab = upperWaterSlab(raw, template, extras), wetBlock = !wetSlab && wetSolid(raw, template, extras)
    if (extras.length) {
      if (extras.length !== 1 || !isWater(nameOf(extras[0])) || template.shapes.length && !wetSlab && !wetBlock) throw new Error('Waterlogged/secondary collision layers are unsupported')
      if (wetBlock) templateFor({ ...extras[0], known: true }, true)
      // Non-solid sea plants can share a cell with water. Preserve fluid physics
      // when the primary layer contributes no collision surface.
      if (!wetBlock) {
        const fluid = templateFor({ ...extras[0], known: true }, wetSlab || waterEnabled)
        if (!wetSlab) template = fluid
      }
    }
    const properties = { ...template.properties }
    // Bedrock calls its oak hatch `trapdoor`, absent from the dependency's
    // Java trapdoor list. Preserve its exact collision panel while exposing
    // ladder contact only after the received rung/hinge/support checks.
    const hatch = /trapdoor$/.test(template.name) && climbableHatch((x, y, z) => world.getBlock(x, y, z), point)
    return {
      type: hatch ? registry.blocksByName.ladder.id : template.type,
      name: template.name,
      stateId: template.stateId,
      metadata: template.metadata,
      waterloggedUpperSlab: wetSlab,
      waterloggedSolid: wetBlock,
      // A watered lower slab: its top half is walked through above the slab (waterlogged-slab.js wetLowerSlab).
      waterloggedLowerSlab: wetBlock && wetLowerSlab(raw, template, extras),
      shapes: /_door$/.test(template.name) ? hingedDoorShape((x, y, z) => world.getBlock(x, y, z), point) : template.shapes.map(box => [...box]),
      position: point,
      _properties: properties,
      getProperties: () => ({ ...properties })
    }
  }

  const blockAt = position => readBlock(position, allowWater)
  // The engine's collision broadphase also reads below a solid floor. Reading
  // the empty shape of known water there does not mean the player entered it.
  // Public terrain/navigation queries retain their explicit water opt-in.
  // The broadphase also reads one block below the floor the body stands on.
  // Lava sealed there (a received full block on top of it, its top at least one
  // block under the feet) is read as empty for that tick; the step refuses the
  // result if the body ends inside such a cell. Only for a body standing on the
  // ground at the start of the tick; while falling, and anywhere else, lava still stops
  // the prediction (real Realm 2026-11-16 16:58-17:20 JST: lava under the tuff
  // floor of the next cell, every walk ended with "Navigation made no
  // progress" and the Bot stood for 20 minutes with seven diamonds).
  const EMPTY = { known: true, name: 'minecraft:air', extra: [] }
  let stepFeetY = null, stepInputPos = null, stepStationary = false, sealedLava = [], besideLava = [], wetSlabs = []
  const disjointHorizontally = (pos, point) =>
    point.x + 1 <= pos.x - HALF_WIDTH + 1e-9 || point.x >= pos.x + HALF_WIDTH - 1e-9 ||
    point.z + 1 <= pos.z - HALF_WIDTH + 1e-9 || point.z >= pos.z + HALF_WIDTH - 1e-9
  const fullBlock = raw => { try { const shapes = raw?.known === true && !(raw.extra ?? []).length ? templateFor(raw, true).shapes : []; return shapes.length === 1 && shapes[0].every((value, index) => value === (index < 3 ? 0 : 1)) } catch { return false } }
  // A body hanging less than one block above a received full block (a fall cut
  // short, onGround false) counts as standing for this rule: the full block
  // between it and the lava still seals it (real Realm 2026-11-17 21:27-21:39
  // JST: 0.23 above netherrack with lava two blocks under the feet, every
  // landing and walk was refused with "Lava traversal is unsupported").
  const topSurface = raw => { try { const template = templateFor(raw, true); return fullBlock(raw) || slabShape(template, true) && (Array.isArray(raw.extra) && !raw.extra.length || upperWaterSlab(raw, template, raw.extra ?? [])) } catch { return false } }
  const nearFloor = position => { try { const y = Math.floor(position.y) - 1; return position.y - (y + 1) < 1 && topSurface(world.getBlock(Math.floor(position.x), y, Math.floor(position.z))) } catch { return false } }
  const engineWorld = {
    getBlock: position => {
      if (stepFeetY !== null || stepInputPos !== null) {
        const point = vector(position, 'Block position').floored(), raw = world.getBlock(point.x, point.y, point.z)
        if (raw?.known === true && isLava(nameOf(raw))) {
          if (stepFeetY !== null && point.y + 1 <= stepFeetY - 1 + 1e-9 && fullBlock(world.getBlock(point.x, point.y + 1, point.z))) {
            sealedLava.push(point)
            return readBlock(point, true, EMPTY)
          }
          // Broadphase reads +/-1 cells around the AABB; open lava in a neighbouring column outside the body's
          // horizontal footprint must not abort settling or stepping away from it. Any movement whose swept
          // horizontal footprint enters that column is still rejected after the tick.
          if (stepInputPos !== null && disjointHorizontally(stepInputPos, point)) {
            besideLava.push(point)
            return readBlock(point, true, EMPTY)
          }
          // Stationary aim/shoot on a narrow ledge beside open lava: the body is above the lava
          // (point.y + 1 <= stepFeetY) and sends no movement controls. Treat the underfoot cell as
          // empty for broadphase only; if the body actually enters that cell after the tick, the
          // post-step sealedLava check still rejects it with "Lava prediction is unsupported".
          if (stepStationary && stepFeetY !== null && point.y + 1 <= stepFeetY + 1e-9) {
            sealedLava.push(point)
            return readBlock(point, true, EMPTY)
          }
        }
        if (stepFeetY !== null && raw?.known === true && raw.extra?.length && point.y + 2 <= stepFeetY + 1e-4) {
          const cover = world.getBlock(point.x, point.y + 1, point.z)
          if (cover?.known === true && sealedLowerSlab(raw, templateFor(raw, true), cover, templateFor(cover, true))) {
            templateFor({ ...raw.extra[0], known: true }, true)
            // Kept in the same body-exclusion check as exposed upper slabs.
            wetSlabs.push(point)
            return readBlock(point, true, { ...raw, extra: [] })
          }
        }
      }
      const found = readBlock(position, true)
      if (found.waterloggedUpperSlab || found.waterloggedSolid) wetSlabs.push(found.waterloggedLowerSlab ? { x: found.position.x, y: found.position.y, z: found.position.z, dryFrom: 0.5 } : found.position)
      return found
    }
  }
  const engine = PhysicsEngine(registry, engineWorld)
  // The pinned dependency applies an older Bedrock fit at factory creation.
  // These public constants feed its ground attribute calculation each tick;
  // sprintSpeed is an operation-2 additive multiplier (+30%), not velocity.
  engine.playerSpeed = GROUND_CALIBRATION.playerSpeed
  engine.sprintSpeed = GROUND_CALIBRATION.sprintSpeed
  const capabilities = Object.freeze({
    version,
    model: 'experimental-fitted-bedrock-prismarine-physics',
    calibration: GROUND_CALIBRATION.tag,
    predictionOnly: true,
    serverAcceptanceVerified: false,
    walking: true,
    gravity: true,
    jumping: true,
    collisionShapes: true,
    stepUp: true,
    water: allowWater ? 'experimental-basic-buoyancy-unverified' : 'disabled',
    fastSwimmingPose: false,
    waterloggedSolids: 'collision-only',
    waterloggedUpperSlabSurface: true,
    gearEnchantments: false,
    riding: false,
    elytra: false
  })

  function grounded (feet) {
    // Determine the initial contact geometrically. Never infer it from a blank
    // collision shape or an unreceived neighbouring cell.
    let contact = false
    const y = Math.floor(feet.y - 1e-4)
    for (let x = Math.floor(feet.x - 0.3 + 1e-7); x <= Math.floor(feet.x + 0.3 - 1e-7); x++) {
      for (let z = Math.floor(feet.z - 0.3 + 1e-7); z <= Math.floor(feet.z + 0.3 - 1e-7); z++) {
        const raw = world.getBlock(x, y, z)
        if (raw?.known === true && isLava(nameOf(raw))) continue
        const block = blockAt({ x, y, z })
        if (block.shapes.some(box => Math.abs(block.position.y + box[4] - feet.y) < 1e-4 && feet.x + 0.3 > x + box[0] && feet.x - 0.3 < x + box[3] && feet.z + 0.3 > z + box[2] && feet.z - 0.3 < z + box[5])) contact = true
      }
    }
    return contact
  }

  function supportedContactAdjustment (feet) {
    // Network float32 eye coordinates can put the derived feet a few microns
    // below a real floor. Prismarine's swept AABB does not resolve an initial
    // overlap, so seed its private collision position at the proven surface.
    // This is not a grid snap: every part of the 0.6-wide footprint must have
    // an actual collision shape with the same top, within the contact tolerance.
    const minX = feet.x - HALF_WIDTH
    const maxX = feet.x + HALF_WIDTH
    const minZ = feet.z - HALF_WIDTH
    const maxZ = feet.z + HALF_WIDTH
    const y = Math.floor(feet.y - CONTACT_TOLERANCE)
    let surface = null, partial = false
    for (let x = Math.floor(minX + 1e-9); x <= Math.floor(maxX - 1e-9); x++) {
      for (let z = Math.floor(minZ + 1e-9); z <= Math.floor(maxZ - 1e-9); z++) {
        const raw = world.getBlock(x, y, z)
        if (raw?.known === true && isLava(nameOf(raw))) { partial = true; continue }
        const support = blockAt({ x, y, z })
        const x0 = Math.max(minX, x); const x1 = Math.min(maxX, x + 1)
        const z0 = Math.max(minZ, z); const z1 = Math.min(maxZ, z + 1)
        const shape = support.shapes.find(box => {
          const top = y + box[4]
          return top > feet.y && top - feet.y <= CONTACT_TOLERANCE &&
            x + box[0] <= x0 + 1e-9 && x + box[3] >= x1 - 1e-9 &&
            z + box[2] <= z0 + 1e-9 && z + box[5] >= z1 - 1e-9
        })
        // A cell of the footprint with no such top (a lower step beside the floor, or nothing) does not hold the body;
        // the rest of the footprint may, but then only for feet within FLOAT_NOISE of it (below). Read as "no floor", a
        // body standing on the lip of the stone under the shaft's ladder, most of it over the landing's slab half a block
        // lower, fell through that stone in every prediction, and no walk or ladder move had a first frame (live
        // 2026-12-01 02:57-03:35 and 12:35-12:55 JST, feet (15282.496, 31.999999999999996, 11542.2285)).
        if (!shape) { partial = true; continue }
        const top = y + shape[4]
        if (surface !== null && Math.abs(surface - top) > 1e-9) return null
        surface = top
      }
    }
    if (partial && (surface === null || surface - feet.y > FLOAT_NOISE)) return null
    return surface === null ? null : { fromY: feet.y, toY: surface, deltaY: surface - feet.y, source: partial ? 'known_partial_footprint_shape_contact' : 'known_full_footprint_shape_contact', tolerance: CONTACT_TOLERANCE }
  }

  function bodyGeometry (feet, padding = 0, dry = false) {
    const shapes = []
    for (let x = Math.floor(feet.x - HALF_WIDTH - padding + 1e-9); x <= Math.floor(feet.x + HALF_WIDTH + padding - 1e-9); x++) {
      for (let z = Math.floor(feet.z - HALF_WIDTH - padding + 1e-9); z <= Math.floor(feet.z + HALF_WIDTH + padding - 1e-9); z++) {
        for (let y = Math.floor(feet.y + 1e-9); y <= Math.floor(feet.y + HEIGHT - 1e-9); y++) {
          const block = blockAt({ x, y, z })
          if (dry && isWater(block.name)) throw new Error('Horizontal contact repair requires dry geometry')
          for (const [shapeIndex, box] of block.shapes.entries()) shapes.push({ key: `${x},${y},${z}:${block.stateId}:${shapeIndex}`, position: { x, y, z }, shapeIndex, box: [x + box[0], y + box[1], z + box[2], x + box[3], y + box[4], z + box[5]] })
        }
      }
    }
    return shapes
  }
  function intersectsBody (feet, { box }) {
    return feet.x + HALF_WIDTH > box[0] + 1e-9 && feet.x - HALF_WIDTH < box[3] - 1e-9 && feet.y + HEIGHT > box[1] + 1e-9 && feet.y < box[4] - 1e-9 && feet.z + HALF_WIDTH > box[2] + 1e-9 && feet.z - HALF_WIDTH < box[5] - 1e-9
  }
  function horizontalFaces (feet, shape, tolerance, overlapOnly = false) {
    const { box } = shape
    if (Math.min(feet.y + HEIGHT, box[4]) - Math.max(feet.y, box[1]) <= CONTACT_TOLERANCE) return []
    const faces = []
    for (const [axis, low, high, tangent, tangentLow, tangentHigh] of [['x', 0, 3, 'z', 2, 5], ['z', 2, 5, 'x', 0, 3]]) {
      if (feet[tangent] + HALF_WIDTH <= box[tangentLow] + 1e-9 || feet[tangent] - HALF_WIDTH >= box[tangentHigh] - 1e-9) continue
      for (const sign of [-1, 1]) {
        const face = box[sign > 0 ? high : low]
        const target = face + sign * HALF_WIDTH
        const penetration = sign * (target - feet[axis])
        if (Math.abs(penetration) > tolerance + 1e-12 || overlapOnly && penetration <= 1e-9) continue
        faces.push({ ...shape, axis, sign, face, target, penetration })
      }
    }
    return faces
  }
  function horizontalContactAdjustment (feet) {
    const collisions = bodyGeometry(feet).filter(shape => intersectsBody(feet, shape))
    if (!collisions.length) return null
    const projected = plainVector(feet)
    const targets = new Map()
    for (const shape of collisions) {
      const face = horizontalFaces(feet, shape, HORIZONTAL_SKIN, true).sort((a, b) => a.penetration - b.penetration)[0]
      if (!face || targets.has(face.axis) && Math.abs(targets.get(face.axis) - face.target) > 1e-9) return null
      targets.set(face.axis, face.target)
      projected[face.axis] = face.target
    }
    const delta = { x: projected.x - feet.x, z: projected.z - feet.z }
    if (Math.hypot(delta.x, delta.z) > HORIZONTAL_SKIN || bodyGeometry(projected).some(shape => intersectsBody(projected, shape))) return null
    return { from: { x: feet.x, z: feet.z }, to: { x: projected.x, z: projected.z }, delta, source: 'known_horizontal_shape_contact', tolerance: HORIZONTAL_SKIN }
  }

  function repairHorizontalContact (modelState, rawState, options = {}) {
    try {
      if (!options || typeof options !== 'object' || Array.isArray(options)) return null
      const { maxNormalAdjustment = 0.05, maxDistance = 0.75 } = options
      if (!Number.isFinite(maxNormalAdjustment) || maxNormalAdjustment <= 0 || maxNormalAdjustment > 0.05 || !Number.isFinite(maxDistance) || maxDistance <= 0 || maxDistance > 0.75) return null
      const model = vector(modelState.position, 'Model feet position')
      const raw = vector(rawState.position, 'Raw feet position')
      vector(modelState.velocity, 'Model velocity')
      if (Math.hypot(model.x - raw.x, model.y - raw.y, model.z - raw.z) > maxDistance) return null
      const rawShapes = bodyGeometry(raw, CONTACT_TOLERANCE, true)
      const rawCollisions = rawShapes.filter(shape => intersectsBody(raw, shape))
      if (rawCollisions.some(shape => !horizontalFaces(raw, shape, CONTACT_TOLERANCE, true).length)) return null
      const modelCollisions = bodyGeometry(model, 0, true).filter(shape => intersectsBody(model, shape))
      if (!modelCollisions.length) return null
      const faces = rawShapes.flatMap(shape => horizontalFaces(raw, shape, CONTACT_TOLERANCE)).sort((a, b) => Math.abs(a.penetration) - Math.abs(b.penetration))
      for (const contact of faces) {
        if (!modelCollisions.some(shape => shape.key === contact.key)) continue
        const penetration = contact.sign * (contact.target - model[contact.axis])
        if (penetration <= 1e-9 || penetration > maxNormalAdjustment) continue
        const position = plainVector(model)
        position[contact.axis] = contact.target
        if (bodyGeometry(position, 0, true).some(shape => intersectsBody(position, shape))) continue
        const physicsState = structuredClone(modelState)
        physicsState.position = position
        if (physicsState.velocity[contact.axis] * contact.sign < 0) physicsState.velocity[contact.axis] = 0
        const delta = { x: position.x - model.x, y: 0, z: position.z - model.z }
        return { physicsState, adjustment: { axis: contact.axis, sign: contact.sign, from: plainVector(model), to: { ...position }, delta, source: 'matching_known_raw_wall_contact', rawContact: plainVector(raw), wall: { position: { ...contact.position }, shapeIndex: contact.shapeIndex, face: contact.face }, maxNormalAdjustment, maxDistance } }
      }
      return null
    } catch { return null }
  }

  const NON_BREATHABLE_EMPTY = /(?:water|lava|fire|cactus|magma|campfire|sweet_berry_bush|powder_snow|cobweb|wither_rose|pointed_dripstone|portal|bubble_column)/
  const surfaceClear = block => ['air', 'cave_air', 'void_air'].includes(block.name) ||
    (block.shapes.length === 0 && !block.waterloggedSolid && !block.waterloggedUpperSlab && !NON_BREATHABLE_EMPTY.test(block.name))

  function waterSurface (position) {
    if (!allowWater) return null
    const feet = vector(position, 'Feet position')
    const head = blockAt({ x: feet.x, y: feet.y + EYE_HEIGHT, z: feet.z })
    if (!surfaceClear(head)) return null
    // A player can be a fraction above the water while bobbing or falling.
    // This is route classification only: never lower the real/predicted feet or
    // force isInWater. The dependency recomputes fluid contact each tick.
    for (let y = Math.floor(feet.y + EYE_HEIGHT); y >= Math.floor(feet.y - 0.5); y--) {
      const raw = world.getBlock(Math.floor(feet.x), y, Math.floor(feet.z))
      if (raw?.known === true && isLava(nameOf(raw))) continue
      const block = blockAt({ x: feet.x, y, z: feet.z })
      if (!isWater(block.name)) continue
      if (block.metadata < 0 || block.metadata >= 8) return null
      const surfaceY = y + 1
      if (feet.y > surfaceY + 0.5 + 1e-4 || feet.y < surfaceY - EYE_HEIGHT) return null
      const above = blockAt({ x: feet.x, y: surfaceY, z: feet.z })
      if (!surfaceClear(above)) return null
      return { surfaceY, waterY: y, position: plainVector(feet), aboveSurface: feet.y > surfaceY }
    }
    return null
  }

  function fromServer (snapshot, { velocity, onGround } = {}) {
    const position = vector(snapshot.position, 'Server eye position')
    position.y -= EYE_HEIGHT
    const prediction = snapshot.positionSource === 'client_prediction' ? snapshot.predicted ?? snapshot.workingPrediction : null
    const candidate = prediction?.physicsState ?? prediction
    const candidateFeet = candidate?.feetPosition ?? candidate?.position
    const matches = prediction?.position && ['x', 'y', 'z'].every(axis => Number.isFinite(prediction.position[axis]) && Math.abs(prediction.position[axis] - snapshot.position[axis]) < 1e-4)
    const seed = velocity === undefined && onGround === undefined && matches && candidate?.velocity && ['x', 'y', 'z'].every(axis => Number.isFinite(candidate.velocity[axis])) ? candidate : null
    if (seed && prediction.physicsState && (!candidateFeet || !['x', 'y', 'z'].every(axis => Number.isFinite(candidateFeet[axis]) && Math.abs(candidateFeet[axis] - position[axis]) < 1e-3))) throw new Error('Prediction metadata does not match its working position')
    const yaw = seed?.yaw ?? snapshot.rotation?.yaw ?? 0
    const pitch = seed?.pitch ?? snapshot.rotation?.pitch ?? 0
    if (![yaw, pitch].every(Number.isFinite)) throw new Error('Invalid server rotation')
    const contact = onGround ?? (typeof seed?.onGround === 'boolean' ? seed.onGround : grounded(position))
    // A standing simulation ends each tick with gravity already applied to its
    // next velocity. This is a model seed when no velocity was received.
    const initialVelocity = velocity ?? seed?.velocity ?? { x: 0, y: contact ? -engine.gravity * engine.airdrag : 0, z: 0 }
    const result = {
      position: plainVector(position),
      velocity: plainVector(vector(initialVelocity, 'Velocity')),
      velocitySource: velocity ? 'supplied' : seed ? 'client_prediction' : 'model-initialized',
      yaw,
      pitch,
      gameMode: snapshot.gameMode,
      onGround: contact,
      isInWater: false,
      isInLava: false,
      isInWeb: false,
      isCollidedHorizontally: false,
      isCollidedVertically: false,
      jumpTicks: 0,
      jumpQueued: false,
      controls: controlsForStep(seed?.controls),
      effects: structuredClone(seed?.effects ?? {}),
      attributes: structuredClone(seed?.attributes ?? {})
    }
    for (const flag of FLAG_NAMES) if (flag !== 'onGround' && typeof seed?.[flag] === 'boolean') result[flag] = seed[flag]
    result.jumpTicks = Number.isInteger(seed?.jumpTicks) ? seed.jumpTicks : 0
    result.jumpQueued = seed?.jumpQueued === true
    return result
  }

  function step (input, controls = {}) {
    if (input.gameMode !== 'survival' && input.gameMode !== 0) throw new Error('Only survival prediction is supported')
    if (input.riding || input.elytraFlying || input.flying || input.swimmingPose) throw new Error('Unsupported movement pose')
    const position = vector(input.position, 'Feet position')
    const velocity = vector(input.velocity, 'Velocity')
    if (![input.yaw, input.pitch].every(Number.isFinite)) throw new Error('Invalid player rotation')
    const control = controlsForStep(controls)
    // Keep received observations and the caller's physics state unchanged.
    // A rising trajectory is already leaving contact and needs no adjustment.
    const contactAdjustment = velocity.y <= 0 ? supportedContactAdjustment(position) : null
    if (contactAdjustment) position.y = contactAdjustment.toY
    const horizontalAdjustment = horizontalContactAdjustment(position)
    if (horizontalAdjustment) { position.x = horizontalAdjustment.to.x; position.z = horizontalAdjustment.to.z }
    const bot = {
      version: `bedrock_${version}`,
      registry,
      entity: {
        position,
        velocity,
        // Engine uses Mineflayer radians; public inputs use Bedrock degrees.
        yaw: Math.PI - input.yaw * Math.PI / 180,
        pitch: -input.pitch * Math.PI / 180,
        effects: structuredClone(input.effects ?? {}),
        attributes: structuredClone(input.attributes ?? {}),
        elytraFlying: false
      },
      jumpTicks: Number.isInteger(input.jumpTicks) ? input.jumpTicks : 0,
      jumpQueued: !!input.jumpQueued || (control.jump && !input.controls?.jump),
      fireworkRocketDuration: 0,
      inventory: { slots: new Array(46).fill(null) },
      game: { gameMode: 'survival' }
    }
    for (const name of FLAG_NAMES) bot.entity[name] = !!input[name]
    let simulated
    const stationary = !CONTROL_NAMES.some(key => control[key])
    stepFeetY = input.onGround === true || nearFloor(input.position) || (stationary && grounded(position)) ? position.y : null
    stepInputPos = position
    stepStationary = stationary
    sealedLava = []; besideLava = []; wetSlabs = []
    try { simulated = engine.simulatePlayer(new PlayerState(bot, control), engineWorld) } finally { stepFeetY = null; stepInputPos = null; stepStationary = false }
    if (intersectsWetSlab(wetSlabs, input.position) || intersectsWetSlab(wetSlabs, simulated.pos)) throw new Error('Entering a waterlogged slab is unsupported; only its dry upper surface is modeled')
    if (sealedLava.some(cell => simulated.pos.x + 0.3 > cell.x && simulated.pos.x - 0.3 < cell.x + 1 && simulated.pos.z + 0.3 > cell.z && simulated.pos.z - 0.3 < cell.z + 1 && simulated.pos.y + 1.8 > cell.y && simulated.pos.y < cell.y + 1)) throw new Error('Lava prediction is unsupported')
    if (besideLava.some(cell => {
      const minX = Math.min(input.position.x, position.x, simulated.pos.x) - HALF_WIDTH
      const maxX = Math.max(input.position.x, position.x, simulated.pos.x) + HALF_WIDTH
      const minZ = Math.min(input.position.z, position.z, simulated.pos.z) - HALF_WIDTH
      const maxZ = Math.max(input.position.z, position.z, simulated.pos.z) + HALF_WIDTH
      return maxX > cell.x + 1e-9 && minX < cell.x + 1 - 1e-9 && maxZ > cell.z + 1e-9 && minZ < cell.z + 1 - 1e-9
    })) throw new Error('Lava prediction is unsupported')
    if (![simulated.pos.x, simulated.pos.y, simulated.pos.z, simulated.vel.x, simulated.vel.y, simulated.vel.z].every(Number.isFinite)) throw new Error('Physics produced a non-finite prediction')
    if (simulated.isInLava) throw new Error('Lava prediction is unsupported')
    if (simulated.isInWater && !allowWater) throw new Error('Water prediction is experimental and disabled')
    const output = {
      ...structuredClone(input),
      position: plainVector(simulated.pos),
      velocity: plainVector(simulated.vel),
      jumpTicks: simulated.jumpTicks,
      jumpQueued: simulated.jumpQueued,
      controls: control,
      contactAdjustment,
      horizontalContactAdjustment: horizontalAdjustment
    }
    for (const name of FLAG_NAMES) output[name] = !!simulated[name]
    return output
  }

  function toServerPosition (state) {
    const position = vector(state.position, 'Feet position')
    position.y += EYE_HEIGHT
    return plainVector(position)
  }

  return {
    step, fromServer, toServerPosition, blockAt, waterSurface, repairHorizontalContact, hasSupport: position => grounded(vector(position, 'Feet position')), capabilities,
    // A planning overlay needs its own block reader and engine, while registry
    // definitions and immutable collision templates remain the same model.
    withWorld: (nextWorld, options = {}) => createPhysics({ world: nextWorld, version, registry, allowWater: options.allowWater ?? allowWater }, { definitions, templates }),
    constants: Object.freeze({ gravity: engine.gravity, playerSpeed: engine.playerSpeed, sprintSpeed: engine.sprintSpeed, stepHeight: engine.stepHeight, waterGravity: engine.waterGravity, waterInertia: engine.waterInertia })
  }
}

module.exports = { createPhysics }
