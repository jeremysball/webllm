#!/bin/sh
# Rebuild the pinned Xet browser WASM shipped in public/xet/.
#
# Builds upstream wasm/hf_xet_wasm unmodified at the commit pinned in
# public/xet/xet-pin.json. Two deliberate deviations from the upstream
# build_wasm.sh, both required for a plain static PWA host:
#   1. Non-threaded: no atomics/shared-memory rustflags and no
#      `-Z build-std`, so the artifact needs neither COOP/COEP headers
#      nor SharedArrayBuffer.
#   2. Toolchain pinned by date (nightly-2026-12-14) instead of the
#      floating `nightly` in upstream's rust-toolchain.toml.
# wasm-bindgen-cli must be exactly 0.2.121 (matching Cargo.toml).
#
# The clone, toolchain and target dir live outside the repo (XET_BUILD_WORK,
# default: a fresh /tmp dir) because the build needs several GB and must
# never run on a disk-constrained checkout. Only the two generated files
# plus the upstream LICENSE are copied into public/xet/; update
# public/xet/xet-pin.json sha256/bytes from the printed hashes afterwards.
set -eu

PIN_COMMIT=f0188865a973c08038b8a371c2e005239f8e1dc6
TOOLCHAIN=${XET_TOOLCHAIN:-nightly-2026-12-14}
WASM_BINDGEN_VERSION=0.2.121
REPO_ROOT=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
WORK=${XET_BUILD_WORK:-$(mktemp -d /tmp/xetbuild.XXXXXX)}
echo "build work dir: $WORK"

command -v wasm-bindgen >/dev/null 2>&1 || {
  echo "wasm-bindgen-cli $WASM_BINDGEN_VERSION not found on PATH" >&2
  exit 1
}
[ "$(wasm-bindgen --version)" = "wasm-bindgen $WASM_BINDGEN_VERSION" ] || {
  echo "need wasm-bindgen-cli $WASM_BINDGEN_VERSION, got: $(wasm-bindgen --version)" >&2
  exit 1
}

if [ ! -d "$WORK/xet-core" ]; then
  git clone --quiet https://github.com/huggingface/xet-core.git "$WORK/xet-core"
fi
git -C "$WORK/xet-core" checkout --quiet "$PIN_COMMIT"

export RUSTUP_TOOLCHAIN=$TOOLCHAIN
export CARGO_BUILD_JOBS=${CARGO_BUILD_JOBS:-3}
cd "$WORK/xet-core/wasm/hf_xet_wasm"
nice -n 10 env RUSTFLAGS='--cfg getrandom_backend="wasm_js"' \
  cargo build --locked --target wasm32-unknown-unknown --release

mkdir -p pkg
wasm-bindgen target/wasm32-unknown-unknown/release/hf_xet_wasm.wasm \
  --out-dir ./pkg/ --typescript --target web

cp pkg/hf_xet_wasm.js pkg/hf_xet_wasm_bg.wasm "$REPO_ROOT/public/xet/"
cp "$WORK/xet-core/LICENSE" "$REPO_ROOT/public/xet/LICENSE.xet-core"
sha256sum "$REPO_ROOT/public/xet/hf_xet_wasm.js" "$REPO_ROOT/public/xet/hf_xet_wasm_bg.wasm"
echo "now update the sha256/bytes maps in public/xet/xet-pin.json"
