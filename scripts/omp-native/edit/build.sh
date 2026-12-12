#!/usr/bin/env bash
set -euo pipefail
: "${OMP_UPSTREAM_VERSION:?set OMP_UPSTREAM_VERSION to the verified OMP release}"
: "${OMP_V19_SOURCE:?set OMP_V19_SOURCE to the verified OMP source}"
: "${WASI_SDK_PATH:?set WASI_SDK_PATH to the WASI SDK 27.0 directory}"
target_dir=${1:?usage: bash scripts/omp-native/edit/build.sh TARGET_DIR}
export WASI_SDK_PATH=$(realpath "$WASI_SDK_PATH")
export OMP_V19_SOURCE=$(realpath "$OMP_V19_SOURCE")
export CC_wasm32_wasip1="$WASI_SDK_PATH/bin/clang"
export AR_wasm32_wasip1="$WASI_SDK_PATH/bin/llvm-ar"
IFS= read -r sdk_version < "$WASI_SDK_PATH/VERSION"
if [[ $sdk_version != 27.0 || ! -x $CC_wasm32_wasip1 || \
  ! -x $AR_wasm32_wasip1 || ! -d $WASI_SDK_PATH/share/wasi-sysroot ]]; then
  echo "WASI_SDK_PATH must point at a complete WASI SDK 27.0 release" >&2
  exit 1
fi
export RUSTC_BOOTSTRAP=xutf
exec cargo build --locked --release --target wasm32-wasip1 \
  --target-dir "$target_dir" --manifest-path "$(dirname "$0")/Cargo.toml"
