FROM node:24.15.0-bookworm@sha256:f22d6a1f082c02f292e86929b5b0442ac2e5eaf438a5dea9b1566601c3e05940

RUN apt-get update && apt-get install -y --no-install-recommends \
      bzip2 ca-certificates clang curl git make pkg-config python3 unzip xz-utils \
    && rm -rf /var/lib/apt/lists/*

ENV RUSTUP_HOME=/opt/rustup \
    WASI_SDK_PATH=/opt/wasi-sdk \
    PATH=/opt/rustup-bin/bin:$PATH

RUN set -eu; \
    curl -fsSL -o /tmp/bun.zip https://github.com/oven-sh/bun/releases/download/bun-v1.4.5/bun-linux-x64-baseline.zip; \
    echo 'dcb23a18a1c2fff12d57bcef696dbbb42eb67fde29f43816ecb595459a24c463  /tmp/bun.zip' | sha256sum -c; \
    unzip -q /tmp/bun.zip -d /tmp/bun; \
    install /tmp/bun/bun-linux-x64-baseline/bun /usr/local/bin/bun; \
    curl -fsSL -o /tmp/wasi.tgz https://github.com/WebAssembly/wasi-sdk/releases/download/wasi-sdk-27/wasi-sdk-27.0-x86_64-linux.tar.gz; \
    echo 'b7d4d944c88503e4f21d84af07ac293e3440b1b6210bfd7fe78e0afd92c23bc2  /tmp/wasi.tgz' | sha256sum -c; \
    mkdir "$WASI_SDK_PATH"; \
    tar xzf /tmp/wasi.tgz -C "$WASI_SDK_PATH" --strip-components=1; \
    curl -fsSL -o /tmp/rustup-init https://static.rust-lang.org/rustup/archive/1.29.0/x86_64-unknown-linux-gnu/rustup-init; \
    echo '4acc9acc76d5079515b46346a485974457b5a79893cfb01112423c89aeb5aa10  /tmp/rustup-init' | sha256sum -c; \
    chmod +x /tmp/rustup-init; \
    CARGO_HOME=/opt/rustup-bin /tmp/rustup-init -y --no-modify-path --profile minimal \
      --default-toolchain nightly-2026-11-08 \
      --target wasm32-unknown-unknown --target wasm32-wasip1; \
    rm -rf /tmp/bun /tmp/bun.zip /tmp/wasi.tgz /tmp/rustup-init

WORKDIR /project
