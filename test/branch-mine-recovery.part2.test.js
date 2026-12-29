'use strict'

const test=require('node:test'),assert=require('node:assert/strict')
const {createMineWorld}=require('./helpers/branch-mine-world')
const {createMineGeometry,mineSteps,stepCells}=require('../src/modes/mining/mine-geometry')
const {createMineState}=require('../src/modes/mining/mine-state')
const {requestMine}=require('../src/modes/mining/mine-controller')
const {workVein}=require('../src/modes/mining/mine-veins')
const {createDragonSupplies}=require('../src/modes/dragon-supplies')
const {held,upper}=require('./helpers/branch-mine-recovery')

test('a synchronous iron survey reads the bag and connection once, then refreshes before the next survey', async t => {
  const { sectionOre } = require('../src/modes/mining/mine-veins')
  const w = createMineWorld(t)
  await upper(w)
  const { ctx, branch } = w
  ctx.shared.expeditionStarterOnly = true
  ctx.memory.stage = 'stronghold'
  ctx.memory.nether = { roundTrip: true }
  branch.request = { resource: 'raw_iron', layer: 'upper', requester: 'stronghold' }
  const sections = mineSteps(w.plan, { layer: 'upper' }).slice(0, branch.progress.upper.cursor)
    .filter(step => step.kind === 'main').map(step => stepCells(w.plan, step))
  const { raw, inventory } = ctx.runtime
  let snapshots = 0, bags = 0
  ctx.runtime.raw = () => { snapshots++; return raw() }
  ctx.runtime.inventory = () => { bags++; return inventory() }
  const look = () => sectionOre(ctx, branch, sections, branch.request, { allOres: true })
  assert.equal(look(), null)
  assert.deepEqual([snapshots, bags], [1, 1])
  w.put({ x: 9, y: 66, z: 7 }, 'coal_ore')
  assert.ok(look())
  w.give('coal', 16)
  assert.equal(look(), null)
  assert.equal(snapshots, 3)
})

test('side-wall coal and copper ores are harvested and refilled during an iron request, while unharvestable high-tier ores are skipped', async t => {
  const w = createMineWorld(t)
  await upper(w)
  w.setFeet({ x: 9.5, y: 65.5, z: 6.5 })
  w.branch.request = { resource: 'raw_iron', targetHeld: 10, layer: 'upper', requester: 'side-ore-test' }
  // Remove iron pickaxe so only stone_pickaxe (tier 2) is held: coal/copper/iron are harvestable, diamond (tier 3) is not.
  for (const item of w.items) if (item.name === 'minecraft:iron_pickaxe') item.count = 0
  const coalWall = { x: 9, y: 66, z: 7 }
  const copperWall = { x: 9, y: 67, z: 8 }
  const diamondWall = { x: 9, y: 66, z: 9 }
  w.put(coalWall, 'coal_ore')
  w.put(copperWall, 'copper_ore')
  w.put(diamondWall, 'diamond_ore')
  const cells = stepCells(w.plan, mineSteps(w.plan, { layer: 'upper' }).filter(p => p.kind === 'main')[1])
  for (let i = 0; i < 10; i++) {
    const out = await workVein(w.ctx, w.branch, i === 0 ? cells : null)
    if (out.code === 'MINE_VEIN_CLOSED') break
    assert.equal(out.code, 'MINE_VEIN_ADVANCED', JSON.stringify(out))
  }
  assert.equal(w.branch.vein, undefined)
  assert.ok(held(w, 'coal') >= 1, 'side-wall coal_ore must be harvested')
  assert.ok(held(w, 'raw_copper') >= 1, 'side-wall copper_ore must be harvested')
  assert.equal(held(w, 'diamond'), 0, 'diamond_ore must not be broken with only a stone pickaxe')
  assert.equal(w.getBlock(diamondWall.x, diamondWall.y, diamondWall.z).name, 'minecraft:diamond_ore')
  assert.equal(w.getBlock(coalWall.x, coalWall.y, coalWall.z).name, 'minecraft:cobblestone')
  assert.equal(w.getBlock(copperWall.x, copperWall.y, copperWall.z).name, 'minecraft:cobblestone')
})

test('the pre-departure diamond order reserves the iron pick for diamonds and restores the opened pocket', async t => {
  const w = createMineWorld(t)
  await upper(w)
  w.setFeet({ x: 9.5, y: 65.5, z: 6.5 })
  Object.assign(w.ctx.memory, { stage: 'stronghold', stronghold: {} })
  w.ctx.shared.expeditionStarterOnly = true
  w.branch.request = { resource: 'diamond', targetHeld: 3, layer: 'upper', requester: 'stronghold' }
  const wall = { x: 9, y: 66, z: 7 }
  const cells = stepCells(w.plan, mineSteps(w.plan, { layer: 'upper' }).filter(p => p.kind === 'main')[1])
  for (const name of ['redstone_ore', 'deepslate_redstone_ore', 'copper_ore']) {
    w.put(wall, name)
    assert.equal((await workVein(w.ctx, w.branch, cells)).code, 'MINE_NO_VEIN')
    assert.equal(w.getBlock(wall.x, wall.y, wall.z).name, 'minecraft:' + name)
  }
  w.put(wall, 'diamond_ore')
  assert.equal((await workVein(w.ctx, w.branch, cells)).code, 'MINE_VEIN_ADVANCED')
  for (let i = 0; i < 10 && w.branch.vein; i++) await workVein(w.ctx, w.branch)
  assert.equal(w.getBlock(wall.x, wall.y, wall.z).name, 'minecraft:cobblestone')
  assert.ok(held(w, 'diamond') > 0)
})

for (const stage of ['nether', 'stronghold']) test(stage + ' refit leaves side copper and surplus fuel in place while harvesting iron and refilling the pocket', async t => {
  const w = createMineWorld(t)
  await upper(w)
  w.setFeet({ x: 9.5, y: 65.5, z: 6.5 })
  Object.assign(w.ctx.memory, { stage: 'nether', nether: { roundTrip: true } })
  w.ctx.shared.expeditionStarterOnly = true
  w.ctx.memory.stage = stage
  w.branch.request = { resource: 'raw_iron', targetHeld: 20, layer: 'upper', requester: stage }
  const wall = { x: 9, y: 66, z: 7 }
  const cells = stepCells(w.plan, mineSteps(w.plan, { layer: 'upper' }).filter(p => p.kind === 'main')[1])
  w.give('coal', 16)
  for (const name of ['coal_ore', 'copper_ore']) {
    w.put(wall, name)
    assert.equal((await workVein(w.ctx, w.branch, cells)).code, 'MINE_NO_VEIN')
    assert.equal(w.getBlock(wall.x, wall.y, wall.z).name, 'minecraft:' + name)
  }
  for (const item of w.items) if (item.name === 'minecraft:coal') item.count = 0
  for (const name of ['coal_ore', 'iron_ore']) {
    w.put(wall, name)
    assert.equal((await workVein(w.ctx, w.branch, cells)).code, 'MINE_VEIN_ADVANCED')
    for (let i = 0; i < 10 && w.branch.vein; i++) await workVein(w.ctx, w.branch)
    assert.equal(w.getBlock(wall.x, wall.y, wall.z).name, 'minecraft:cobblestone')
  }
  assert.ok(held(w, 'coal') > 0)
  assert.ok(held(w, 'raw_iron') > 0)
})

test('a dig refused for a hazard beside the target seals and skips the branch, a reach or tool refusal does not', () => {
  const { hazardRefusal } = require('../src/modes/mining/mine-controller')
  assert.equal(hazardRefusal({ code: 'MINE_DIG_REFUSED', detail: '9753,17,10228: 対象の隣に液体・落下ブロックなどがあります。' }), true)
  assert.equal(hazardRefusal({ code: 'MINE_DIG_REFUSED', detail: 'このブロックは自動採掘の対象外です: bedrock' }), true)
  assert.equal(hazardRefusal({ code: 'MINE_DIG_REFUSED', detail: '確認済みの足場から採掘面に届きません。' }), false)
  assert.equal(hazardRefusal({ code: 'MINE_DIG_REFUSED', detail: '適切なツルハシの装備を確認できません: iron_ore' }), false)
})
test('with the armed-entry rule on, an unarmed Bot outside the mine is not taken down; with a sword it is', async t => {
  const w = createMineWorld(t)
  await upper(w)
  w.setFeet({ x: 6.5, y: 70, z: 0.5 })
  w.ctx.shared.mineArmedEntry = true
  w.items.splice(0, w.items.length, { slot: 0, name: 'minecraft:stone_pickaxe', count: 1 })
  const out = await requestMine(w.ctx, { resource: 'raw_iron', targetHeld: 4 })
  assert.equal(out.result.code, 'MINE_UNARMED')
  w.items.push({ slot: 1, name: 'minecraft:stone_sword', count: 1 })
  const armed = await requestMine(w.ctx, { resource: 'raw_iron', targetHeld: 4 })
  assert.notEqual(armed.result?.code, 'MINE_UNARMED')
})

test('supplies.acquire falls back to stone_sword acquisition when planned mining refuses MINE_UNARMED (live 2026-11-27 20:30 JST)', async t => {
  const { createDragonSupplies } = require('../src/modes/dragon-supplies')
  const w = createMineWorld(t)
  await upper(w)
  w.setFeet({ x: 6.5, y: 70, z: 0.5 })
  w.ctx.shared.mineArmedEntry = true
  w.items.splice(0, w.items.length,
    { slot: 0, name: 'minecraft:cobblestone', count: 16 },
    { slot: 1, name: 'minecraft:stone_pickaxe', count: 1 }
  )
  const seen = []
  const supplies = createDragonSupplies({
    ...w.ctx,
    judge: { need: name => { seen.push(name); return () => {} } },
    travelTo: async () => { seen.push('travelTo') }
  })
  const out = await supplies.acquire('raw_iron', 1)
  assert.equal(out.done, false)
  assert.notEqual(out.result?.code, 'MINE_UNARMED')
  assert.ok(seen.includes('stone_sword'), JSON.stringify(seen))
})

test('bare-handed respawn with pending mine segmentTask falls back to stone_sword without infinite recursion (live 2026-11-27 21:41 JST)', async t => {
  const { createDragonSupplies } = require('../src/modes/dragon-supplies')
  const w = createMineWorld(t)
  await upper(w)
  w.setFeet({ x: 6.5, y: 70, z: 0.5 })
  w.ctx.shared.mineArmedEntry = true
  // Pending mine segment triggers finishMineWork -> MINE_UNARMED; bare bag has 0 cobblestone/wood/tools.
  w.branch.segmentTask = { layer: 'upper', stepId: 'upper:lobby:0', cursor: 0, lobbyOnly: true }
  w.items.splice(0, w.items.length)
  const seen = []
  const supplies = createDragonSupplies({
    ...w.ctx,
    judge: { need: name => { seen.push(name); return () => {} } },
    travelTo: async () => { seen.push('travelTo') }
  })
  const out = await supplies.acquire('iron_pickaxe', 1)
  assert.equal(out.done, false)
  assert.notEqual(out.result?.code, 'MINE_UNARMED')
  assert.ok(seen.includes('stone_sword'), JSON.stringify(seen))
  assert.ok(seen.includes('cobblestone'), JSON.stringify(seen))
  assert.ok(seen.filter(x => x === 'stone_sword').length === 1, 'stone_sword must not recurse: ' + JSON.stringify(seen))
})

// Live 2026-12-01 18:08 JST: of 75 iron ores touching the upper layer's corridors and caves 39 lay in the row over them
// and 8 in the walls; only the walls were looked at, and the corridors brought some five iron an hour.
test('an ore in the ceiling over the corridor is dug from under it and its cell filled again', async t => {
  const w = createMineWorld(t)
  await upper(w)
  w.setFeet({ x: 9.5, y: 65.5, z: 6.5 })
  w.branch.request = { resource: 'raw_iron', targetHeld: 10, layer: 'upper', requester: 'ceiling-ore-test' }
  const cells = stepCells(w.plan, mineSteps(w.plan, { layer: 'upper' }).filter(p => p.kind === 'main')[1])
  const column = cells.clear.find(p => p.y === 66), top = Math.max(...cells.clear.filter(p => p.x === column.x && p.z === column.z).map(p => p.y))
  const ceiling = { x: column.x, y: top + 1, z: column.z }, before = held(w, 'raw_iron')
  w.put(ceiling, 'iron_ore')
  let out
  for (let i = 0; i < 10; i++) {
    out = await workVein(w.ctx, w.branch, i === 0 ? cells : null)
    if (out.code === 'MINE_VEIN_CLOSED' || out.code === 'MINE_NO_VEIN') break
    assert.equal(out.code, 'MINE_VEIN_ADVANCED', JSON.stringify(out))
  }
  assert.equal(out.code, 'MINE_VEIN_CLOSED', JSON.stringify(out))
  assert.equal(w.branch.vein, undefined)
  assert.equal(held(w, 'raw_iron'), before + 1)
  assert.equal(w.getBlock(ceiling.x, ceiling.y, ceiling.z).name, 'minecraft:cobblestone')
  // The floor's row beside the corridor: the pocket over the ore is opened, the ore dug and picked up, floor and
  // pocket filled again. Before: left where it lay (28 of the 75 ores touching the live corridors).
  const { classifyMineCell } = require('../src/modes/mining/mine-geometry')
  const wall = { x: 9, z: 7 } // the wall the side-ore tests open their pocket in, beside the stand (9.5, 65.5, 6.5)
  assert.deepEqual([65, 66, 67].map(y => classifyMineCell(w.plan, { ...wall, y }).role), ['vein_candidate', 'vein_candidate', 'vein_candidate'])
  const floor = { ...wall, y: 65 }, had = held(w, 'raw_iron')
  w.put(floor, 'iron_ore')
  let last
  for (let i = 0; i < 12; i++) {
    last = await workVein(w.ctx, w.branch, i === 0 ? cells : null)
    if (last.code === 'MINE_VEIN_CLOSED' || last.code === 'MINE_NO_VEIN') break
    assert.equal(last.code, 'MINE_VEIN_ADVANCED', JSON.stringify(last))
  }
  assert.equal(last.code, 'MINE_VEIN_CLOSED', JSON.stringify(last))
  assert.equal(w.branch.vein, undefined)
  assert.equal(held(w, 'raw_iron'), had + 1)
  for (const y of [65, 66, 67]) assert.equal(w.getBlock(floor.x, y, floor.z).name, 'minecraft:cobblestone', `closed at y ${y}`)
  assert.ok(Math.abs(w.feet().x - (column.x + 0.5)) < 1.6 && w.feet().y >= 65.4, JSON.stringify(w.feet()))
  // The corridor's own floor is never a vein's.
  w.put({ x: column.x, y: 65, z: column.z }, 'iron_ore')
  assert.equal((await workVein(w.ctx, w.branch, cells)).code, 'MINE_NO_VEIN')
})

// Live 2026-12-01 20:21-20:52 JST: the main had been closed for a hazard and filled; the next step's stand lay in that
// cobblestone, the walk to it answered MINE_ROUTE_UNKNOWN on every look, and the Bot stood for half an hour.
test('a step whose approach stand is filled rock is skipped, not walked to for ever', async t => {
  const w=createMineWorld(t),plan=createMineGeometry({scope:w.plan.scope,anchor:{x:0,z:0},direction:'east',surfaceY:70,upperY:66,lowerY:60,width:12,length:32})
  w.branch.plan=plan;w.branch.progress={upper:createMineState(plan,{layer:'upper'}),lower:createMineState(plan,{layer:'lower'})}
  await upper(w,plan)
  const steps=mineSteps(plan,{layer:'upper'}),mainEnd=steps.findIndex(p=>p.kind==='branch')
  for(let i=0;i<30 && w.branch.progress.upper.cursor<mainEnd;i++)await requestMine(w.ctx,{resource:'raw_iron',targetHeld:2})
  assert.equal(w.branch.progress.upper.cursor,mainEnd)
  // The first branch whose stand is far from the Bot: its approach cell is filled, as a closed main leaves it.
  const far=steps.findIndex((p,i)=>i>=mainEnd && p.kind==='branch' && Math.hypot(stepCells(plan,p).approach.x-w.feet().x,stepCells(plan,p).approach.z-w.feet().z)>6)
  assert.ok(far>=mainEnd)
  w.branch.progress.upper={...w.branch.progress.upper,cursor:far}
  const approach=stepCells(plan,steps[far]).approach,cell={x:Math.floor(approach.x),z:Math.floor(approach.z)}
  w.put({...cell,y:66},'cobblestone');w.put({...cell,y:67},'cobblestone')
  const segment=steps[far].segmentId
  const out=await requestMine(w.ctx,{resource:'raw_iron',targetHeld:2})
  assert.equal(out.result?.code,'MINE_SEGMENT_CLOSED',JSON.stringify(out))
  assert.ok(w.branch.progress.upper.cursor>far)
  assert.notEqual(steps[w.branch.progress.upper.cursor]?.segmentId,segment)
  assert.equal(w.branch.progress.upper.blocked.at(-1).code,'MINE_APPROACH_SEALED')
  assert.ok(w.lines.some(line=>/届かないため、掘らずに次へ/.test(line)),w.lines.slice(-3).join(' | '))
})

// Live 2026-12-05 22:17-22:37 JST: the walk to the next step answered 「target received but not a stand」 on every look
// and the Bot stood at the shaft foot. A step the walk misses three times in a row is skipped.
for (const begun of [false, true]) test(`a step whose approach the walk misses three times in a row is skipped${begun ? ', also once begun' : ''}`, async t => {
  const w=createMineWorld(t),plan=createMineGeometry({scope:w.plan.scope,anchor:{x:0,z:0},direction:'east',surfaceY:70,upperY:66,lowerY:60,width:12,length:32})
  w.branch.plan=plan;w.branch.progress={upper:createMineState(plan,{layer:'upper'}),lower:createMineState(plan,{layer:'lower'})}
  await upper(w,plan)
  const steps=mineSteps(plan,{layer:'upper'}),mainEnd=steps.findIndex(p=>p.kind==='branch')
  for(let i=0;i<30 && w.branch.progress.upper.cursor<mainEnd;i++)await requestMine(w.ctx,{resource:'raw_iron',targetHeld:2})
  const far=steps.findIndex((p,i)=>i>=mainEnd && p.kind==='branch' && Math.hypot(stepCells(plan,p).approach.x-w.feet().x,stepCells(plan,p).approach.z-w.feet().z)>6)
  w.branch.progress.upper={...w.branch.progress.upper,cursor:far}
  const approach=stepCells(plan,steps[far]).approach,cell={x:Math.floor(approach.x),z:Math.floor(approach.z)}
  // The floor is water: no stand, and no hole to fill.
  for(const y of [66,67])w.put({...cell,y},'air')
  w.put({...cell,y:65},'water')
  // Begun: the finish (floor, light, seal) walked to a stand that was filled (live 2026-12-05 22:17-22:58 JST).
  if(begun)w.branch.segmentTask={layer:'upper',stepId:steps[far].id,cursor:far,lobbyOnly:false}
  const codes=[]
  for(let i=0;i<3;i++){const out=await requestMine(w.ctx,{resource:'raw_iron',targetHeld:2});codes.push(out.result?.code??out.code)}
  assert.equal(codes.at(-1),'MINE_SEGMENT_CLOSED',JSON.stringify(codes))
  assert.ok(w.branch.progress.upper.cursor>far)
  assert.equal(w.branch.progress.upper.blocked.at(-1).code,'MINE_APPROACH_UNREACHED')
  assert.ok(w.lines.some(line=>/3 回続けて歩けなかったため、掘らずに次へ/.test(line)),w.lines.slice(-3).join(' | '))
  assert.equal(w.branch.approachMiss,undefined)
  assert.equal(w.branch.segmentTask,undefined)
})

// Live 2026-12-05 07:07 JST: four diamond ores in the wall of the lower corridor at (15331,-55,11505) were passed by.
// Below Y0 every block mined is cobbled deepslate; the veins counted cobblestone alone (0) and never opened a pocket.
test('in the deepslate a vein is worked and closed with cobbled deepslate when no cobblestone is held',async t=>{
  const w=createMineWorld(t);await upper(w)
  for(const row of w.items)if(row.name==='minecraft:cobblestone')row.name='minecraft:cobbled_deepslate'
  assert.equal(held(w,'cobblestone'),0)
  assert.ok(held(w,'cobbled_deepslate')>=4)
  w.setFeet({x:9.5,y:65.5,z:6.5})
  w.branch.request={resource:'raw_iron',targetHeld:10,layer:'upper',requester:'deepslate-test'}
  w.put({x:9,y:66,z:7},'iron_ore');w.put({x:9,y:66,z:8},'iron_ore')
  const cells=stepCells(w.plan,mineSteps(w.plan,{layer:'upper'}).filter(p=>p.kind==='main')[1])
  assert.equal((await workVein(w.ctx,w.branch,cells)).code,'MINE_VEIN_ADVANCED')
  let out
  for(let i=0;i<8 && w.branch.vein;i++)out=await workVein(w.ctx,w.branch,cells)
  assert.equal(w.branch.vein,undefined,JSON.stringify(out))
  assert.equal(w.getBlock(9,66,7).name==='minecraft:iron_ore',false)
})

// Owner 2026-12-05 07:36 JST: 「まだ露出してるダイヤ5個くらい残ってるけどこれが回収されない原因は？」. Sections further than
// the near look from the Bot were never looked over again; the far ones are swept a few at a time from inside the layer.
test('a wall ore of a far finished section is found by the rotating sweep from inside the layer, for the ore asked for only',async t=>{
  const {observedVeinStep,FAR_SECTIONS}=require('../src/modes/mining/mine-veins')
  const w=createMineWorld(t);await upper(w)
  const steps=mineSteps(w.plan,{layer:'upper'}),progress=w.branch.progress.upper
  const sections=steps.slice(0,progress.cursor).filter(s=>s.kind!=='storage').map(s=>stepCells(w.plan,s))
  // A wall cell of the second main section, beside its open corridor.
  const wall={x:9,y:66,z:7}
  assert.equal(w.getBlock(wall.x,wall.y,wall.z).name,'minecraft:stone')
  w.put(wall,'diamond_ore')
  w.branch.request={resource:'iron_ingot',targetHeld:1,layer:'upper',requester:'far-test'}
  const landing=w.plan.shaft.landings.find(p=>p.layer==='upper').stand
  w.setFeet(landing)
  const look=()=>{for(let i=0;i<=Math.ceil(sections.length/FAR_SECTIONS)+1;i++){const out=observedVeinStep(w.ctx,w.branch,steps,progress,{near:-1});if(out)return out}return null}
  assert.equal(look(),null,'another ore than the one asked for is not walked to from far')
  w.branch.request.resource='diamond'
  const found=look()
  assert.ok(found,'the diamond is found within one round of the sweep')
  assert.deepEqual({x:found.ore.x,y:found.ore.y,z:found.ore.z},wall)
  w.setFeet({x:landing.x,y:landing.y+20,z:landing.z})
  w.ctx.shared.mineFarVeinSweep=0
  assert.equal(look(),null,'not from outside the layer')
})

// Owner 2026-12-05 07:36 JST: two diamonds at (15332,-55/-54,11520) stood behind the torch of lower:branch-29-left; the
// torch's wall was the lighting's and no pocket was opened. The ore is taken with the torch and the torch put back.
test('an ore a corridor torch hangs on is taken and the torch is put back when the pocket is closed',async t=>{
  const {torchSupportOf}=require('../src/modes/mining/mine-geometry')
  const w=createMineWorld(t);await upper(w)
  const steps=mineSteps(w.plan,{layer:'upper'}),progress=w.branch.progress.upper
  let lit=null
  for(const step of steps.slice(0,progress.cursor).filter(s=>s.kind==='main'))for(const torch of stepCells(w.plan,step).torch)if(!lit && w.getBlock(torch.position.x,torch.position.y,torch.position.z).name==='minecraft:torch')lit={step,torch,cells:stepCells(w.plan,step)}
  assert.ok(lit,'a placed corridor torch')
  const support=lit.torch.support,base={...support,y:support.y-1}
  assert.equal(torchSupportOf(w.plan,support).stepId,lit.step.id)
  w.put(support,'diamond_ore');w.put(base,'diamond_ore')
  w.onMine(p=>{if(p.x===support.x && p.y===support.y && p.z===support.z)w.put(lit.torch.position,'air')})
  w.branch.request={resource:'diamond',targetHeld:5,layer:'upper',requester:'torch-test'}
  w.setFeet(lit.cells.stand)
  let out=await workVein(w.ctx,w.branch,lit.cells)
  for(let i=0;i<12 && w.branch.vein;i++)out=await workVein(w.ctx,w.branch,lit.cells)
  assert.equal(w.branch.vein,undefined,JSON.stringify({out,last:w.lines.slice(-4)}))
  assert.ok(held(w,'diamond')>=2,String(held(w,'diamond')))
  for(const p of [support,base])assert.ok(['minecraft:cobblestone','minecraft:cobbled_deepslate'].includes(w.getBlock(p.x,p.y,p.z).name),w.getBlock(p.x,p.y,p.z).name)
  assert.equal(w.getBlock(lit.torch.position.x,lit.torch.position.y,lit.torch.position.z).name,'minecraft:torch')
})

// Live 2026-12-05 09:45 JST: a diamond in the floor row under a refilled torch wall had no pocket to be dug from
// (「掘れる立ち位置が見つからない」 at (15332,-56,11520)).
test('a floor ore under the refilled wall a corridor torch hangs on is taken and the torch is put back',async t=>{
  const w=createMineWorld(t);await upper(w)
  const steps=mineSteps(w.plan,{layer:'upper'}),progress=w.branch.progress.upper
  let lit=null
  for(const step of steps.slice(0,progress.cursor).filter(s=>s.kind==='main'))for(const torch of stepCells(w.plan,step).torch)if(!lit && w.getBlock(torch.position.x,torch.position.y,torch.position.z).name==='minecraft:torch')lit={step,torch,cells:stepCells(w.plan,step)}
  assert.ok(lit,'a placed corridor torch')
  const support=lit.torch.support,base={...support,y:support.y-1},ore={...support,y:support.y-2}
  w.put(support,'cobblestone');w.put(base,'cobblestone');w.put(ore,'diamond_ore')
  w.onMine(p=>{if(p.x===support.x && p.y===support.y && p.z===support.z)w.put(lit.torch.position,'air')})
  w.branch.request={resource:'diamond',targetHeld:5,layer:'upper',requester:'torch-floor-test'}
  w.setFeet(lit.cells.stand)
  let out=await workVein(w.ctx,w.branch,lit.cells)
  for(let i=0;i<12 && w.branch.vein;i++)out=await workVein(w.ctx,w.branch,lit.cells)
  assert.equal(w.branch.vein,undefined,JSON.stringify({out,last:w.lines.slice(-4)}))
  assert.equal(held(w,'diamond'),1,JSON.stringify(w.lines.slice(-4)))
  assert.equal(w.getBlock(lit.torch.position.x,lit.torch.position.y,lit.torch.position.z).name,'minecraft:torch')
})

// Owner 2026-12-05 08:06 JST (via the coordinator): the exposed diamonds under the Bot's own blocks are taken too, each
// own block lifted only when it holds nothing back, and put back after.
test('a floor ore under a refilled pocket is taken through the fill, which holds nothing back',async t=>{
  const w=createMineWorld(t);await upper(w)
  const cells=stepCells(w.plan,mineSteps(w.plan,{layer:'upper'}).filter(p=>p.kind==='main')[1])
  w.put({x:9,y:66,z:7},'cobblestone');w.put({x:9,y:65,z:7},'diamond_ore')
  w.branch.request={resource:'diamond',targetHeld:5,layer:'upper',requester:'fill-test'}
  w.setFeet({x:9.5,y:65.5,z:6.5})
  let out=await workVein(w.ctx,w.branch,cells)
  for(let i=0;i<12 && w.branch.vein;i++)out=await workVein(w.ctx,w.branch,cells)
  assert.equal(w.branch.vein,undefined,JSON.stringify({out,last:w.lines.slice(-4)}))
  assert.equal(held(w,'diamond'),1)
  for(const y of [65,66])assert.ok(['minecraft:cobblestone','minecraft:cobbled_deepslate'].includes(w.getBlock(9,y,7).name),w.getBlock(9,y,7).name)
})

test('a fill that seals a cave is not lifted for the ore under it',async t=>{
  const w=createMineWorld(t);await upper(w)
  const cells=stepCells(w.plan,mineSteps(w.plan,{layer:'upper'}).filter(p=>p.kind==='main')[1])
  w.put({x:9,y:66,z:7},'cobblestone');w.put({x:9,y:65,z:7},'diamond_ore');w.put({x:9,y:66,z:8},'air')
  w.branch.request={resource:'diamond',targetHeld:5,layer:'upper',requester:'cave-test'}
  w.setFeet({x:9.5,y:65.5,z:6.5})
  for(let i=0;i<6;i++)await workVein(w.ctx,w.branch,cells)
  assert.equal(w.getBlock(9,66,7).name,'minecraft:cobblestone')
  assert.equal(w.getBlock(9,65,7).name,'minecraft:diamond_ore')
})

test('an ore under a finished corridor floor slab is taken; the cell is filled and the slab laid again',async t=>{
  const w=createMineWorld(t);await upper(w)
  const cells=stepCells(w.plan,mineSteps(w.plan,{layer:'upper'}).filter(p=>p.kind==='main')[1])
  const floor={x:10,y:65,z:6},ore={x:10,y:64,z:6}
  assert.equal(w.getBlock(floor.x,floor.y,floor.z).name,'minecraft:cobblestone_slab')
  w.put(ore,'diamond_ore')
  w.branch.request={resource:'diamond',targetHeld:5,layer:'upper',requester:'slab-test'}
  w.setFeet({x:9.5,y:65.5,z:6.5})
  let out=await workVein(w.ctx,w.branch,cells)
  for(let i=0;i<12 && w.branch.vein;i++)out=await workVein(w.ctx,w.branch,cells)
  assert.equal(w.branch.vein,undefined,JSON.stringify({out,last:w.lines.slice(-4)}))
  assert.equal(held(w,'diamond'),1)
  assert.ok(['minecraft:cobblestone','minecraft:cobbled_deepslate'].includes(w.getBlock(ore.x,ore.y,ore.z).name),w.getBlock(ore.x,ore.y,ore.z).name)
  assert.equal(w.getBlock(floor.x,floor.y,floor.z).name,'minecraft:cobblestone_slab')
  // The mining check digs no slab unless asked for this one by name (live 2026-12-05 08:26-08:41 JST).
  const lifted=w.digs.findLast(d=>d.target.x===floor.x && d.target.y===floor.y && d.target.z===floor.z)
  assert.equal(lifted?.target.accessPreparation,'mine_floor')
  assert.equal(lifted?.target.expectedName,'minecraft:cobblestone_slab')
})
