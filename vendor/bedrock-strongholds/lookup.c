#include "finders.h"
#include "generator.h"
#include <stdint.h>

static Generator generator;
static StrongholdLayout layout;
static int32_t points[3][5];

static void center(uint64_t seed, int x, int z, int32_t *out) {
    out[0] = x;
    out[1] = z;
    out[2] = x;
    out[3] = -999;
    out[4] = z;
    StrongholdPortalFrame f[12];
    if (getStrongholdLayout(&layout, MC_NEWEST, seed, x >> 4, z >> 4) <= 0 ||
        getStrongholdPortalFrames(f, &layout) != 12)
        return;
    int dx=0, dz=0;
    for (int i=0; i<12; ++i) {
        dx += f[i].pos.x - x;
        dz += f[i].pos.z - z;
    }
    out[2] = x + dx / 12;
    out[3] = f[0].pos.y;
    out[4] = z + dz / 12;
}

__attribute__((export_name("predict")))
int32_t *predict(uint64_t seed) {
    int32_t *out = &points[0][0];
    setupGenerator(&generator, MC_NEWEST, 0);
    applySeed(&generator, DIM_OVERWORLD, seed);
    StrongholdIter it = {0};
    for (int i=0; i<3; ++i) {
        if (nextVillageStronghold(&it, &generator) <= 0) return 0;
        center(seed, it.pos.x, it.pos.z, points[i]);
    }
    return out;
}

__attribute__((export_name("grid")))
int32_t *grid(uint64_t seed, int x, int z) {
    center(seed, x, z, points[0]);
    return &points[0][0];
}
