#!/bin/sh
set -eu

cd "$(dirname "$0")/.."
cargo build --locked --release --target wasm32-unknown-unknown \
  --manifest-path retirement-model/Cargo.toml --target-dir retirement-model/target
cp retirement-model/target/wasm32-unknown-unknown/release/retirement_model.wasm \
  static/finance/retirement/retirement.wasm
