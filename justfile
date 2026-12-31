set shell := ["bash", "-euo", "pipefail", "-c"]

native-target-dir := "target/native"

# Show the available project commands.
default:
  @just --list

toolchain-check:
  actual="$(rustc --version --verbose | awk '/^release:/ { print $2 }')"; for manifest in Cargo.toml app/src-tauri/Cargo.toml; do required="$(cargo metadata --manifest-path "$manifest" --no-deps --format-version 1 | jq -r '.packages[0].rust_version')"; test "$required" = "$actual" || { echo "$manifest rust-version $required does not match pinned rustc $actual" >&2; exit 1; }; done

# Verify the repository-owned UI primitives are present.
shell:
  @test -f web/src/shell/mod.ts

# Verify the standalone product website's metadata, anchors, and local assets.
website-check:
  bun tools/check-website.ts

# Start the frontend and backend development servers.
dev: shell
  #!/usr/bin/env bash
  set -euo pipefail
  echo "Starting development servers..."
  echo "Frontend: http://localhost:5173"
  echo "Backend: http://localhost:4159"
  just dev-web &
  web_pid=$!
  just dev-server &
  server_pid=$!
  trap 'kill "$web_pid" "$server_pid" 2>/dev/null || true' EXIT INT TERM
  wait -n "$web_pid" "$server_pid"

# Start only the frontend development server.
dev-web:
  cd web && bun install --frozen-lockfile && bun run dev

# Serve the web component stories from their sources (development only).
stories-dev:
  cd web && bun install --frozen-lockfile && bun run stories

# Start only the backend development server.
dev-server:
  LIVEVIEW_STORE_DIR="${LIVEVIEW_STORE_DIR:-target/dev-store}" cargo run --locked -- --port 4159

# Build the frontend SPA and native bundle.
build-web: shell
  cd web && bun install --frozen-lockfile && bun run build

# Standalone sibling of the Cargo binary. Nix ships the JS with its pinned Bun.
build-worker:
  bun install --frozen-lockfile
  bun web/worker/assets.mjs "${CARGO_TARGET_DIR:-target}/release/liveview-renderer.json"
  bun build web/worker/main.ts --minify --compile --outfile "${CARGO_TARGET_DIR:-target}/release/liveview-renderer"

# Build the release binary with the embedded SPA.
build: build-web build-worker
  cargo build --release --features embedded --locked

# Install the embedded release binary with Cargo.
install: build-web build-worker
  cargo install --locked --path . --features embedded
  install -m755 "${CARGO_TARGET_DIR:-target}/release/liveview-renderer" "${CARGO_INSTALL_ROOT:-${CARGO_HOME:-$HOME/.cargo}}/bin/liveview-renderer"
  install -m644 "${CARGO_TARGET_DIR:-target}/release/liveview-renderer.json" "${CARGO_INSTALL_ROOT:-${CARGO_HOME:-$HOME/.cargo}}/bin/liveview-renderer.json"

# Uninstall the Cargo binary.
uninstall:
  cargo uninstall liveview
  rm -f "${CARGO_INSTALL_ROOT:-${CARGO_HOME:-$HOME/.cargo}}/bin/liveview-renderer"
  rm -f "${CARGO_INSTALL_ROOT:-${CARGO_HOME:-$HOME/.cargo}}/bin/liveview-renderer.json"

# Format all Rust workspaces.
fmt:
  cargo fmt
  cargo fmt --manifest-path app/src-tauri/Cargo.toml
  nixfmt flake.nix

# Validate Living Specs and the documentation graph.
spec-check:
  vasco check --strict --require-specs --allow-warning=STALE_CHANGE

# Run formatting, linting, and type checks.
check: shell website-check spec-check
  cargo fmt --check
  cargo clippy --locked --all-targets -- -D warnings
  cargo fmt --manifest-path app/src-tauri/Cargo.toml --check
  CARGO_TARGET_DIR={{native-target-dir}} cargo clippy --locked --manifest-path app/src-tauri/Cargo.toml --all-targets -- -D warnings
  nixfmt --check flake.nix
  cd web && bun install --frozen-lockfile && bun run typecheck
  cd web && bun run lint
  cd web && bun run authoring

# Check the shared renderer alone: types, lint, layers, imports, tests and budgets.
renderer-check:
  cd renderer && bun install --frozen-lockfile && bun run typecheck
  cd renderer && bun run catalog --check
  cd renderer && bun run lint
  cd renderer && bun run authoring
  cd renderer && bun run test
  cd renderer && bun tools/pack.ts --check

# Prepare the local release archive, file sizes and SHA-256 checksums.
renderer-pack:
  cd renderer && bun install --frozen-lockfile && bun run catalog --check
  cd renderer && bun test test/code.test.ts test/blocks.test.ts test/boundaries.test.ts
  cd renderer && bun tools/pack.ts

# Render a Markdown file to one HTML page outside the repository and print its path.
[positional-arguments]
renderer-page file *options:
  cd renderer && bun install --frozen-lockfile >&2
  cd {{quote(invocation_directory())}} && bun {{quote(justfile_directory() / "renderer/tools/page.ts")}} "$@"

# Audit each independently locked Rust workspace that can be resolved on Linux.
dependencies:
  cargo deny check
  cargo machete --with-metadata
  cargo deny --manifest-path app/src-tauri/Cargo.toml check --config deny-native.toml
  cargo machete --with-metadata app/src-tauri

# Run all Rust and web tests.
test: build-worker
  python3 -B tools/test_kokoro_timing.py
  python3 -B tools/ios-gate/test_gate.py
  cargo test --locked --all-targets
  CARGO_TARGET_DIR={{native-target-dir}} cargo test --locked --manifest-path app/src-tauri/Cargo.toml --all-targets
  cd web && bun install --frozen-lockfile && bun run test

# Build every web component story and render it in the dev shell's Chromium.
stories:
  cd web && bun install --frozen-lockfile && bun run stories:build
  cd web && bun run stories:check --chromium "${CHROMIUM:?run just through nix develop}"

# Open chapters of a large made-up library during an update, in WebKit, with this
# source or with the bundle that --dist names. Needs `nix develop .#webkit` and a quiet machine.
library-gate *flags: build-web
  bun tools/large-library/reader.ts {{flags}}
  bun tools/large-library/gate.ts {{flags}}

# Only the tests of the store and of publishing; they need no service.
test-store: build-worker
  cargo test --locked --bin liveview -- store:: sync::

# Check the native dependency graph without requiring an Apple toolchain.
native-metadata:
  cargo tree --locked --manifest-path app/src-tauri/Cargo.toml --depth 0 >/dev/null

# Faster inner loop; the complete gate retains cargo test for doctests.
check-fast:
  cargo check --locked --bin liveview

test-fast:
  cargo nextest run --locked --all-targets
  CARGO_TARGET_DIR={{native-target-dir}} cargo nextest run --locked --manifest-path app/src-tauri/Cargo.toml --all-targets

# Opt-in clean-rebuild cache until representative A/B measurements justify a
# default wrapper for this repository.
build-cached:
  CC='sccache cc' CXX='sccache c++' RUSTC_WRAPPER=sccache CARGO_INCREMENTAL=0 cargo build --locked --all-targets

cache-stats:
  sccache --show-stats

# Preview bounded local artifact cleanup while preserving recently used builds.
cache-prune-dry root-max="20GB" workspace-max="4GB":
  cargo sweep --dry-run --maxsize {{root-max}} .
  cargo sweep --dry-run --maxsize {{workspace-max}} app/src-tauri

# Bound long-lived local artifact caches without forcing a complete rebuild.
cache-prune root-max="20GB" workspace-max="4GB":
  cargo sweep --maxsize {{root-max}} .
  cargo sweep --maxsize {{workspace-max}} app/src-tauri

# Verify the installed iOS Simulator bridge plugin.
plugin-check:
  bash tools/check-ios-simulator-plugin.sh

# Run the complete local quality gate.
verify: toolchain-check check renderer-check dependencies test stories build native-metadata plugin-check cloudflare-test

# Remove generated Rust and web build output.
clean:
  cargo clean
  cargo clean --manifest-path app/src-tauri/Cargo.toml
  rm -rf web/dist web/stories-site node_modules web/node_modules renderer/node_modules

# Exercise the Cloudflare service entirely in local workerd.
cloudflare-test: build
  cd worker && bun install --frozen-lockfile && bun run check
  cd worker && bun build.ts --test && bun test/run.ts
  cd worker && bun ../tests/remote.ts
  cd worker && bun ../tests/journey.ts
  cd worker && bun build.ts

# Load a read-only copy into persistent local D1 and R2.
cloudflare-import directory *args: build-web
  cd worker && bun install --frozen-lockfile && bun build.ts
  cd worker && bun import.ts "{{absolute_path(directory)}}" {{args}}
