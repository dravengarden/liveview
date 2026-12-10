import { defineSpecConfig } from "vasco/dsl";

export default defineSpecConfig({
  version: 1,
  visibility: "public",
  bloatLimits: { maxLines: 300, maxReqs: 25 },
  areas: {
    server: {
      paths: [
        "src/**",
        "Cargo.toml",
        "Cargo.lock",
      ],
      specs: [],
      requireSpec: false,
    },
    web: {
      paths: [
        "web/**",
      ],
      specs: [],
      requireSpec: false,
    },
    native: {
      paths: [
        "app/**",
      ],
      specs: [],
      requireSpec: false,
    },
    plugins: {
      paths: [
        "plugins/**",
      ],
      specs: [],
      requireSpec: false,
    },
    website: {
      paths: [
        "website/**",
      ],
      specs: [],
      requireSpec: false,
    },
    tooling: {
      paths: [
        "tools/**",
        "nix/**",
        "flake.nix",
        "flake.lock",
        "justfile",
        "rust-toolchain.toml",
        "deny.toml",
        "deny-native.toml",
      ],
      specs: [],
      requireSpec: false,
    },
    examples: {
      paths: [
        "examples/**",
      ],
      specs: [],
      requireSpec: false,
    },
    documentation: {
      paths: [
        "docs/**",
        "specs/**",
        "AGENTS.md",
        "CLAUDE.md",
        "CONTRIBUTING.md",
        "README.md",
        "README.zh-CN.md",
        "SECURITY.md",
        "LICENSE",
      ],
      specs: [],
      requireSpec: false,
    },
    workspace: {
      paths: [
        ".agents/**",
        ".github/**",
        ".dockerignore",
        ".gitignore",
      ],
      specs: [],
      requireSpec: false,
    },
  },
});
