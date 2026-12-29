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
      specs: [
        "specs/architecture/server-storage.md",
        "specs/architecture/sign-in.md",
        "specs/domains/publication.md",
        "specs/domains/content-checking.md",
        "specs/domains/library-organization.md",
        "specs/domains/speech-narration.md",
        "specs/domains/interactive-view.md",
      ],
      requireSpec: true,
    },
    web: {
      paths: [
        "web/**",
      ],
      specs: [
        "specs/architecture/content-replica.md",
        "specs/architecture/app-updates.md",
        "specs/architecture/web-modules.md",
        "specs/architecture/sign-in.md",
        "specs/domains/cache-retention.md",
        "specs/domains/playback.md",
        "specs/domains/connectivity.md",
        "specs/domains/interactive-view.md",
        "specs/ui/reader-navigation.md",
        "specs/ui/library-discovery.md",
        "specs/ui/material-motion.md",
        "specs/ui/playback-surfaces.md",
        "specs/ui/download-status.md",
      ],
      requireSpec: true,
    },
    native: {
      paths: [
        "app/**",
      ],
      specs: [
        "specs/architecture/native-host.md",
        "specs/architecture/app-updates.md",
        "specs/architecture/sign-in.md",
        "specs/domains/playback.md",
      ],
      requireSpec: true,
    },
    plugins: {
      paths: [
        "plugins/**",
      ],
      specs: [
        "specs/ui/product-website.md",
      ],
      requireSpec: true,
    },
    website: {
      paths: [
        "website/**",
      ],
      specs: [
        "specs/ui/product-website.md",
        "specs/ui/material-motion.md",
      ],
      requireSpec: true,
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
      specs: [
        "specs/ui/product-website.md",
      ],
      requireSpec: false,
    },
    examples: {
      paths: [
        "examples/**",
      ],
      specs: [
        "specs/domains/content-checking.md",
        "specs/ui/product-website.md",
      ],
      requireSpec: true,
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
      specs: [
        "specs/architecture/server-storage.md",
      ],
      requireSpec: false,
    },
    workspace: {
      paths: [
        ".agents/**",
        ".github/**",
        ".dockerignore",
        ".gitignore",
      ],
      specs: [
        "specs/ui/product-website.md",
      ],
      requireSpec: false,
    },
  },
});
