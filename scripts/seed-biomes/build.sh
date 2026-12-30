#!/bin/sh
# Builds src/modes/seedmap/cubiomes-biomes.wasm: the overworld biome generator of cubiomes (MIT, Cubitect,
# src/modes/seedmap/LICENSE-cubiomes) with the small API of api.c. Needs clang with the wasm32 target, wasm-ld,
# wasi-libc and the wasm32 compiler-rt (Ubuntu: clang wasi-libc libclang-rt-18-dev-wasm32).
set -e
COMMIT=e61f90580cbdd883214a8054670dacae655e59c0
HERE=$(cd "$(dirname "$0")" && pwd)
OUT="$HERE/../../src/modes/seedmap/cubiomes-biomes.wasm"
WORK=$(mktemp -d)
git -C "$WORK" init -q && git -C "$WORK" fetch -q --depth 1 https://github.com/Cubitect/cubiomes.git "$COMMIT" && git -C "$WORK" checkout -q FETCH_HEAD
C="$WORK"
clang --target=wasm32-wasi --sysroot=/usr -O2 -I"$C" -nostartfiles -Wl,--no-entry -Wl,--gc-sections -mexec-model=reactor \
  -o "$OUT" "$HERE/api.c" "$C/generator.c" "$C/biomenoise.c" "$C/biomes.c" "$C/noise.c" "$C/layers.c"
rm -rf "$WORK"
echo "built $OUT"
