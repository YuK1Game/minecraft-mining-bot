'use strict'

const {matches}=require('../dragon-supply-kit')
const {constructionSupplies,builtWork}=require('./mine-needs')
const {isSpentPickaxe}=require('../dig-tool')
const {waterguardKeep}=require('../house/waterguard-carry')
const bare=name=>String(name??'').replace(/^minecraft:/,'')
// What the branch mine digs goes to its chests and is taken out when it is needed (owner 2026-12-05 07:09 JST:
// 「基本的にブランチマイニング時に掘れたものはチェストに預け、必要なときに取り出して使うようにして」), the rock of the
// caves it cuts through included.
const CARGO=/^(?:cobblestone|cobbled_deepslate|stone|deepslate|granite|diorite|andesite|tuff|calcite|dirt|gravel|flint|clay_ball|dripstone_block|pointed_dripstone|smooth_basalt|amethyst_shard|raw_iron|raw_gold|raw_copper|coal|diamond|redstone|lapis_lazuli|emerald)$/
// Coal is kept for the torches: banked with the cargo, every torch refill climbed out, felled a tree and burnt the
// logs to charcoal in a furnace made for it (live 2026-11-26 13:22 JST, one such trip about every 15 minutes).
const RETAIN={cobblestone:64,cobbled_deepslate:16,torch:32,ladder:32,cobblestone_slab:128,cobbled_deepslate_slab:128,stick:16,coal:16,bone:16,bone_meal:32,oak_sapling:16,birch_sapling:16,spruce_sapling:16}
// Collected materials and miscellaneous surface/building extras are useful in storage,
// but are not an underground carry requirement. Capacity relief can also bank confirmed spent pickaxes.
const STORED=/^(?:wheat|carrot|potato|beetroot|melon_slice|apple|sweet_berries|glow_berries|(?:wheat|beetroot|melon|pumpkin)_seeds|beef|porkchop|mutton|chicken|rabbit|cod|salmon|rotten_flesh|poisonous_potato|feather|leather|bone|bone_meal|string|spider_eye|egg|ink_sac|glow_ink_sac|gunpowder|slime_ball|phantom_membrane|rabbit_hide|rabbit_foot|leaf_litter|clay_ball|sand|red_sand|sandstone|netherrack|glass|glass_pane|brick|bricks|bowl|paper|book|vine|lily_pad|sugar_cane|bamboo|cactus|moss_block|moss_carpet|azalea|flowering_azalea|short_grass|tall_grass|fern|large_fern|dead_bush|pink_petals|wildflowers|brown_mushroom|red_mushroom|dandelion|poppy|blue_orchid|allium|azure_bluet|(?:red|orange|white|pink)_tulip|oxeye_daisy|cornflower|lily_of_the_valley|sunflower|lilac|rose_bush|peony|(?:[a-z_]+_)?(?:wool|sapling|leaves|slab|stairs|fence|fence_gate|door|trapdoor|button|pressure_plate|sign|boat|chest_boat|carpet|terracotta|banner))$/
// Arrows are spent in every fight and asked for again: the gravel stays with the Bot for an hour after the last flint need
// (live 2026-12-05 13:16 JST: 8 gravel banked during the food step, the arrows 31/32 at 13:36 with gravel 0).
const FLINT_KEEP_MS=60*60000
const GROUPS=[['planks',32],['log',8],['food',32]]
// Raw meat is the food not yet cooked: it is kept with the food, up to the food's own count, not banked. Banked as an
// extra, 44 pieces lay in the mine's large chest (mutton 17, beef 7, porkchop 9, chicken 11 at (15279, 32, 11552)) while
// the Bot above had nothing to eat for hours, hunger 10, every hunt a miss (live 2026-12-02 01:38-04:56 JST).
const RAW_MEAT=/^(?:beef|porkchop|mutton|chicken|rabbit|cod|salmon)$/

function mainRows(inventory){
  return inventory?.known===true && inventory.uncertain!==true && Array.isArray(inventory.items)
    ? inventory.items.filter(i=>Number.isInteger(i.slot) && i.slot>=0 && i.slot<36 && i.count>0) : null
}
const occupied=inventory=>{const rows=mainRows(inventory);return rows?new Set(rows.map(i=>i.slot)).size:null}
const isCargo=item=>CARGO.test(bare(item.name))

function offered(inventory,keep,capacity){
  const rows=mainRows(inventory)
  if(!rows)return null
  const remaining={...RETAIN,...Object.fromEntries(Object.entries(keep).map(([name,n])=>[bare(name),Math.max(0,n)]))}
  const groups=Object.fromEntries(GROUPS.map(([name,n])=>[name,Math.max(n,remaining[name]??0)])),out=[],spent=[]
  // Fuller stacks hold the same reserve in fewer main slots.
  for(const item of capacity ? [...rows].sort((a,b)=>b.count-a.count || a.slot-b.slot) : rows){
    const name=bare(item.name),group=GROUPS.find(([name])=>matches(name,item))?.[0] ?? (RAW_MEAT.test(name)?'food':undefined)
    if(!isCargo(item) && (!capacity || !(name in remaining) && !group && !STORED.test(name))){
      if(capacity && !(name in remaining) && isSpentPickaxe(item))spent.push({slot:item.slot,name:item.name,count:item.count})
      continue
    }
    const available=name in remaining ? remaining[name] : group ? groups[group] : 0
    const kept=Math.min(item.count,available)
    if(name in remaining)remaining[name]-=kept
    else if(group)groups[group]-=kept
    if(item.count>kept)out.push({slot:item.slot,name:item.name,count:item.count-kept})
  }
  return out.concat(spent)
}

const cargo=(inventory,keep={})=>offered(inventory,keep,false)
const capacityCargo=(inventory,keep={})=>offered(inventory,keep,true)
function constructionKeep(ctx,branch,layer,{waterguard=true}={}){
  const needs=constructionSupplies(branch.plan,layer,{inventory:ctx.runtime.inventory(),getBlock:p=>ctx.getBlock(p.x,p.y,p.z),built:builtWork(branch),branch})??{}
  const keep={...RETAIN,...Object.fromEntries(Object.entries(needs).map(([name,n])=>[name,Math.max(n,RETAIN[name]??0)]))}
  // Gravel is kept while flint is wanted: banked at 12:10 with the cargo, the flint for the last two arrows had nothing
  // to be sifted from (live 2026-12-05 12:10-12:40 JST, flint-sift.js).
  const flintAt=ctx.shared?.flintWantedAt,now=Date.now()
  if(Number.isFinite(flintAt) && now-flintAt<FLINT_KEEP_MS)keep.gravel=Math.max(keep.gravel??0,64)
  return waterguard ? waterguardKeep(ctx.memory?.early?.waterguard,keep) : keep
}
module.exports={cargo,capacityCargo,occupied,isCargo,constructionKeep,RETAIN,GROUPS}
