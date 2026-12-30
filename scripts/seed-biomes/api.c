// API of src/modes/seedmap/cubiomes-biomes.wasm (built by build.sh in this folder).
#include "generator.h"
static Generator g;
__attribute__((export_name("setup"))) void setup(unsigned lo, unsigned hi, int mc) {
  setupGenerator(&g, mc, 0);
  applySeed(&g, DIM_OVERWORLD, ((uint64_t)hi << 32) | lo);
}
__attribute__((export_name("biome4"))) int biome4(int x4, int y4, int z4) { return getBiomeAt(&g, 4, x4, y4, z4); }
__attribute__((export_name("mcNewest"))) int mcNewest(void) { return MC_NEWEST; }
