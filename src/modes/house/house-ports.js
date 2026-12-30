'use strict'

const { createContainerPorts } = require('../return/container-ports')
const { createHouseSmelt } = require('./house-smelt')
const { createFurnaceVisit } = require('./house-furnace-visit')

// The game operations the starter house is built with: ordinary placement on
// any face (operations.interactions.placeHouseBlock), crafting in the inventory
// or at a crafting table, and smelting in a furnace. Everything counts by the
// received inventory and received blocks.
function createHousePorts ({ operations, getBlock, getInventory, memory = null, disposed = () => false, sleep = ms => new Promise(resolve => setTimeout(resolve, ms)), now = Date.now }) {
  const received = () => { const inventory = getInventory(); return inventory && inventory.known !== false && inventory.uncertain !== true ? inventory : null }
  const inventoryReady = () => received()?.known === true
  const items = () => received()?.items ?? []
  const count = test => items().filter(item => item?.count > 0 && test(item.name ?? '')).reduce((sum, item) => sum + item.count, 0)
  const until = async (test, ms) => { const end = now() + ms; while (now() < end && !disposed()) { if (test()) return true; await sleep(50) } return test() }
  let why = null
  const refused = error => { why = String(error?.message ?? error).slice(0, 160); return false }
  async function patient (run, retry = () => true) {
    const end = now() + 10000
    for (;;) {
      try { return await run() } catch (error) {
        if (!retry() || !/待って|待機|使用中|確認しています|停止してから/.test(String(error?.message ?? '')) || now() >= end || disposed()) throw error
        await sleep(100)
      }
    }
  }
  const close = () => { try { operations.crafting.closeContainer() } catch {} }
  // A held stack of `name` into the hotbar (the selected slot), its slot back.
  async function inHand (name) {
    const stacks = () => items().filter(item => item?.name === name && item.count > 0)
    let item = stacks().find(stack => stack.slot <= 8)
    if (!item && stacks().length) { try { await patient(() => operations.inventory.equip(stacks()[0].slot)) } catch (error) { return refused(error) } item = stacks().find(stack => stack.slot <= 8) }
    return item ? item.slot : null
  }
  const geometry = plan => ({ position: plan.position, clicked: plan.clicked, face: plan.face, clickY: plan.clickY,
    clickAcross: plan.clickAcross ?? null, clickX: plan.clickX, clickZ: plan.clickZ, clickHeight: plan.clickHeight, head: plan.head ?? null,
    alignFacing: plan.alignFacing === true, ...(plan.holdSneak === true ? { holdSneak: true } : {}),
    ...(plan.expectedProperties ? { expectedProperties: plan.expectedProperties } : {}),
    ...(plan.extraCells ? { extraCells: plan.extraCells } : {}),
    ...(plan.allowWaterloggedSupport === true ? { allowWaterloggedSupport: true } : {}),
    ...(plan.intoFlow === true ? { intoFlow: true } : {}),
    // Resealing a flooded opener (waterguard-place.js): without this the preview and placement refuse its water.
    ...(plan.intoWater === true ? { intoWater: true } : {}) })
  let placementRetrySafe = true, placementFailure = null, interactionRetrySafe = true, interactionFailure = null
  async function place (name, plan) {
    placementRetrySafe = true; placementFailure = null; why = null
    const slot = await inHand(name)
    if (slot == null || slot === false) { why ??= `${name} を手に持てません`; return false }
    const options = { ...geometry(plan), slot }
    const preview = operations.interactions.previewHouseBlock(options)
    if (preview?.ready !== true) { why = String(preview?.errors?.[0] ?? '設置できません').slice(0, 160); return false }
    try {
      await patient(() => {
        placementRetrySafe = false
        let result
        try { result = operations.interactions.placeHouseBlock(options) } catch (error) { placementRetrySafe = !error?.details?.placementFailure; throw error }
        return Promise.resolve(result).catch(error => {
          const receipt = placementFailure = error?.details?.placementFailure ?? null
          placementRetrySafe = !!receipt && (receipt.serverRejected === true || receipt.notSent === true && receipt.transactionQueued === false && receipt.wireSent === false)
          throw error
        })
      }, () => placementRetrySafe)
    } catch (error) { return refused(error) }
    return true
  }
  const preview = (name, plan) => {
    const item = items().find(stack => stack?.name === name && stack.count > 0)
    if (!item) return false
    const slot = item.slot <= 8 ? item.slot : 0
    if (item.slot > 8) return true
    // The preview's own refusal, so a stand turned down by it says why (「設置の事前確認 6」 at the starter's door told
    // nothing more, live 2026-12-30 19:44 JST).
    const answer = operations.interactions.previewHouseBlock({ ...geometry(plan), slot })
    if (answer?.ready === true) return true
    why = String(answer?.errors?.[0] ?? '設置できません').slice(0, 160)
    return false
  }
  // Water and button/hatch clicks share the same guarded hotbar selection.
  // A failed click that might have reached the server is never sent twice.
  async function useBlock (request) {
    interactionRetrySafe = true; interactionFailure = null; why = null
    if (!inventoryReady() || disposed()) return refused('持ち物の受信を待ちます')
    let slot
    if (request.action === 'waterlog' || request.action === 'refill' || request.action === 'pour') slot = await inHand(request.action === 'refill' ? 'minecraft:bucket' : 'minecraft:water_bucket')
    else {
      const held = items()
      slot = Array.from({ length: 9 }, (_, n) => n).find(n => !held.some(item => item.slot === n && item.count > 0))
      if (slot == null) {
        // A tool first, else an item that does nothing on a block (waterguard-use.js INERT): a full hotbar with no tool
        // left the outer door's button unpressed (live 2026-12-08 14:49-14:55 JST).
        const { TOOLS, INERT } = require('../../actions/waterguard-use')
        const tool = held.find(item => item.count > 0 && TOOLS.test(item.name ?? '')) ?? held.find(item => item.count > 0 && INERT.test(item.name ?? ''))
        slot = tool ? await inHand(tool.name) : null
      }
    }
    if (slot == null || slot === false) return refused('安全に操作するホットバー枠を用意できません')
    const options = { ...request, slot }
    const preview = operations.interactions.previewWaterguardUse?.(options)
    if (preview?.ready !== true) return refused(preview?.errors?.[0] ?? 'ブロック操作を確認できません')
    try {
      await patient(() => {
        interactionRetrySafe = false
        let result
        try { result = operations.interactions.useWaterguardBlock(options) } catch (error) { interactionRetrySafe = !error?.details?.interactionFailure; throw error }
        return Promise.resolve(result).catch(error => {
          const receipt = interactionFailure = error?.details?.interactionFailure ?? null
          interactionRetrySafe = !!receipt && (receipt.serverRejected === true || receipt.notSent === true && receipt.transactionQueued === false && receipt.wireSent === false)
          throw error
        })
      }, () => interactionRetrySafe)
      return true
    } catch (error) { return refused(error) }
  }
  async function craft (output, times, table = null, { fitMaterials = false, materialLimits = null } = {}) {
    const before = count(name => name === output)
    try {
      if (table) await patient(() => operations.interactions.openCraftingTable(table))
      else await patient(() => operations.crafting.openInventory())
      // Re-read reservations after opening/moving: the received inventory
      // may have changed since the construction batch was planned.
      const limits = typeof materialLimits === 'function' ? materialLimits() : materialLimits
      // A batch may contain enough material in total but mix recipe variants
      // (coal/charcoal or wood species). Let the received recipe and concrete
      // stack IDs choose the largest batch that can actually be sent.
      if (fitMaterials && typeof operations.crafting.preview === 'function') {
        while (times > 1 && operations.crafting.preview(output, { times, ...(limits ? { materialLimits: limits } : {}) }).ready !== true) times--
      }
      await operations.crafting.craft(output, { times, ...(limits ? { materialLimits: limits } : {}) })
    } catch (error) { close(); return refused(error) }
    close()
    return until(() => count(name => name === output) > before, 4000)
  }
  const smelting = createHouseSmelt({ operations, items, count, inventoryReady, until, patient, close, refused, disposed })
  const visitFurnace = createFurnaceVisit({ operations, items, count, inventoryReady, until, patient, refused, disposed })
  // The pickaxe every other dig chooses (dig-tool.js) into the hand first: the mining check reads the hand, and the
  // plot's levelling, its cuts and a scaffold block left in a blueprint cell held cobblestone or a sword there, so rock
  // was refused 「適切なツルハシの装備を確認できません」 (the dress rehearsal 2026-11-30; pit-tool.js the same for the pit).
  const pickFor = async cell => {
    const name = getBlock(cell.x, cell.y, cell.z)?.name, { digTool, toolNeeded } = require('../dig-tool')
    if (!name || !toolNeeded(name)) return true
    const tool = digTool(items(), name)
    if (!tool) return refused(`掘るためのツルハシがありません: ${name.replace(/^minecraft:/, '')}`)
    try { await patient(() => operations.inventory.equip(tool.slot)) } catch (error) { return refused(error) }
    return true
  }
  const mine = async (cell, extra = null) => {
    if (!await pickFor(cell)) return false
    try { await patient(() => operations.mining.start([extra ? { ...cell, ...extra } : cell])) } catch (error) { return refused(error) }
    const opener = cell?.waterguardOpener === true || extra?.waterguardOpener === true
    return until(() => {
      const found = getBlock(cell.x, cell.y, cell.z)
      if (found?.known !== true) return false
      if (/air$/.test(found.name ?? '')) return true
      return opener && /^minecraft:(?:flowing_)?water$/.test(found.name ?? '') && !found.extra?.length && Number(found.properties?.liquid_depth) !== 0
    }, 10000)
  }
  const containers = createContainerPorts({ operations, getInventory, disposed, sleep, now, memory })
  return { place, preview, craft, ...smelting, visitFurnace, mine, count, useBlock, inspectChest: containers.inspect,
    chestPair: at => operations.interactions.chestPair?.(at) ?? null,
    placementRetrySafe: () => placementRetrySafe, placementFailure: () => placementFailure,
    interactionRetrySafe: () => interactionRetrySafe, interactionFailure: () => interactionFailure,
    why: () => why, reset: () => { why = null } }
}

module.exports = { createHousePorts }
