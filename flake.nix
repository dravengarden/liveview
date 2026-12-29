# liveview flake — pure-Nix build of the `liveview` binary: the React/MUI SPA
# (bun + vite) and the axum daemon that embeds it via include_dir!.
#
# `nix build` produces a binary equivalent to `bun run build` followed by
# `cargo build --release --features embedded`, with no external build
# orchestration (no docker compile sandbox). The SPA uses a dependencies-only
# fixed-output cache plus an offline, content-addressed Vite build.
{
  description = "liveview — book reader (axum + embedded React SPA, SQLite and object files)";

  # Match the NixOS release used by the production host. The frontend's
  # dependency tree is produced through nixpkgs, so the standalone and host
  # builds must use the same release generation for depsHash to stay valid.
  inputs.nixpkgs.url = "github:NixOS/nixpkgs/nixos-26.05";
  inputs.rust-overlay = {
    url = "github:oxalica/rust-overlay";
    inputs.nixpkgs.follows = "nixpkgs";
  };
  inputs.vasco = {
    url = "github:dravengarden/vasco/4ca51a5a41519b153caed73236c70642539f5cd3";
    inputs.nixpkgs.follows = "nixpkgs";
  };
  inputs.crane.url = "github:ipetkov/crane";

  outputs =
    {
      self,
      nixpkgs,
      rust-overlay,
      crane,
      vasco,
    }:
    let
      system = "x86_64-linux";
      pkgs = import nixpkgs {
        inherit system;
        overlays = [ rust-overlay.overlays.default ];
      };
      lib = pkgs.lib;
      version = (builtins.fromTOML (builtins.readFile ./Cargo.toml)).package.version;
      rustToolchain = pkgs.rust-bin.fromRustupToolchainFile ./rust-toolchain.toml;
      craneLib = (crane.mkLib pkgs).overrideToolchain rustToolchain;
      rootRustFilter =
        path: type:
        let
          root = toString ./.;
          pathString = toString path;
          relative = lib.removePrefix "${root}/" pathString;
          excludedTrees = [
            "app"
            "plugins"
          ];
          excluded = lib.any (tree: relative == tree || lib.hasPrefix "${tree}/" relative) excludedTrees;
        in
        pathString == root || (!excluded && craneLib.filterCargoSources path type);
      cargoSrc = lib.cleanSourceWith {
        src = lib.cleanSource ./.;
        filter = rootRustFilter;
        name = "liveview-cargo-source";
      };
      rustSrc = lib.cleanSourceWith {
        src = lib.cleanSource ./.;
        filter =
          path: type:
          rootRustFilter path type
          || (type == "regular" && lib.hasSuffix ".sql" (toString path))
          # Test data that the sources include; the package build runs the tests.
          || (type == "regular" && baseNameOf (dirOf (toString path)) == "testdata");
        name = "liveview-rust-source";
      };
      webBuildSrc = lib.cleanSourceWith {
        src = lib.cleanSource ./.;
        filter =
          path: type:
          let
            root = toString ./.;
            pathString = toString path;
            relative = lib.removePrefix "${root}/" pathString;
            inWeb = relative == "web" || lib.hasPrefix "web/" relative;
            inTools = relative == "tools" || lib.hasPrefix "tools/" relative;
            # The Bun workspace: the reader and the renderer it imports.
            inRenderer = relative == "renderer" || lib.hasPrefix "renderer/" relative;
            isWorkspace = builtins.elem relative [
              "package.json"
              "bun.lock"
              "bunfig.toml"
            ];
          in
          pathString == root || inWeb || inTools || inRenderer || isWorkspace;
        name = "liveview-web-source";
      };

      # Keep the web toolchain self-contained so an anonymous clone has no
      # private flake inputs. nixpkgs trails the upstream Bun release, so pin
      # the official binary through nixpkgs' own packaging; remove this once
      # nixpkgs carries the same Bun.
      bun = pkgs.bun.overrideAttrs (_: rec {
        version = "1.4.3";
        src = pkgs.fetchurl {
          url = "https://github.com/oven-sh/bun/releases/download/bun-v${version}/bun-linux-x64-baseline.zip";
          hash = "sha256-H8LtrIQxApCeOhvh2NmALMYHHPB05n6IIx9P/g+LOXs=";
        };
      });

      # edge-tts remains an optional reference speech adapter. The default
      # package does not depend on it; deployments may select the adapter bundle.
      # The Edge read-aloud service rejects outdated client handshakes with 403,
      # so track upstream releases ahead of nixpkgs when they fix that.
      edgeTts = pkgs.python3Packages.edge-tts.overridePythonAttrs (_: rec {
        version = "7.3.1";
        src = pkgs.fetchFromGitHub {
          owner = "rany2";
          repo = "edge-tts";
          tag = version;
          hash = "sha256-1Ji1IqOC3iB36N00Ud6LRXyAwRbUrm5iFd1MyCxkbVc=";
        };
      });
      kokoroTts = import ./nix/kokoro.nix { inherit pkgs; };
      # Chromium without its window system: about a third of the full package.
      chromium = pkgs.playwright-driver.components.chromium-headless-shell;

      # Vendor only npm dependencies in the fixed-output derivation. Application
      # source is compiled later in a normal derivation, so source changes can
      # never reuse a stale bundle.
      # Until the public archive is available, seed the fixed-output input
      # with nix-store --add-fixed sha256 web/.local/narrakit-web-0.1.0.tgz.
      narrakit = pkgs.requireFile {
        name = "narrakit-web-0.1.0.tgz";
        sha256 = "7021c0614bcab28175c127b064298a6f221a4c493d326c103fce1c70fad2d81e";
        message = "Add the pinned Narrakit development archive to the store.";
      };
      webDeps = pkgs.stdenvNoCC.mkDerivation {
        pname = "liveview-web-deps";
        inherit version;
        src = pkgs.runCommandLocal "liveview-web-deps-src" { } ''
          install -D "${narrakit}" "$out/web/.local/narrakit-web-0.1.0.tgz"
          for f in package.json bun.lock bunfig.toml web/package.json renderer/package.json; do
            install -D "${webBuildSrc}/$f" "$out/$f"
          done
        '';
        nativeBuildInputs = [ bun ];
        dontUnpack = true;
        dontConfigure = true;
        buildPhase = ''
          export HOME=$TMPDIR
          export BUN_INSTALL_CACHE_DIR=$TMPDIR/bun-cache
          export SSL_CERT_FILE=${pkgs.cacert}/etc/ssl/certs/ca-bundle.crt
          cp -RL $src/. .
          chmod -R u+w .
          # Lifecycle scripts stay off: their output is not part of the
          # lockfile's identity. The hoisted linker and plain copies keep the
          # tree free of cache hardlinks and store references.
          bun install --frozen-lockfile --ignore-scripts --linker=hoisted --backend=copyfile --no-progress
          mkdir -p $out
          # A version that only one package of the workspace needs lies beside it.
          cp -R --parents $(find . -maxdepth 2 -name node_modules) $out
        '';
        dontInstall = true;
        dontFixup = true;
        outputHashMode = "recursive";
        outputHashAlgo = "sha256";
        outputHash = "sha256-x2aDmHM87UHeBfdzu29HEDfe7skiPZ93vKjNPAZ92ow=";
      };

      liveview-web = pkgs.stdenvNoCC.mkDerivation {
        pname = "liveview-web";
        inherit version;
        src = webBuildSrc;
        nativeBuildInputs = [ bun ];
        dontConfigure = true;
        buildPhase = ''
          export HOME=$TMPDIR
          cp -R ${webDeps}/. .
          chmod -R u+w .
          # Package bins carry a `/usr/bin/env node` shebang, and the sandbox
          # has neither /usr/bin/env nor node. Point them at the pinned Bun
          # under node's name, which is how Bun selects its node mode.
          mkdir -p $TMPDIR/bin
          ln -s ${bun}/bin/bun $TMPDIR/bin/node
          export PATH=$TMPDIR/bin:$PATH
          patchShebangs node_modules
          cd web
          bun run build
        '';
        installPhase = "cp -R dist $out";
        dontFixup = true;
      };

      # One offline bundle, separate from the reader assets embedded in Rust.
      rendererWorker = pkgs.stdenvNoCC.mkDerivation {
        pname = "liveview-renderer";
        inherit version;
        src = webBuildSrc;
        nativeBuildInputs = [ bun ];
        dontConfigure = true;
        buildPhase = ''
          export HOME=$TMPDIR
          cp -R ${webDeps}/. .
          chmod -R u+w .
          bun web/worker/assets.mjs assets.json
          bun build web/worker/main.ts --minify --target=bun --outfile worker.js
        '';
        installPhase = "install -Dm644 -t $out worker.js assets.json";
      };

      # Compile the locked dependency graph independently from application
      # source. Ordinary Rust edits reuse this derivation; Cargo graph changes
      # invalidate it. The final package below supplies compile-time data and
      # the prebuilt SPA separately.
      cargoArtifacts = craneLib.buildDepsOnly {
        pname = "liveview-deps";
        inherit version;
        src = cargoSrc;
        strictDeps = true;
        cargoExtraArgs = "--locked --features embedded --bin liveview";
        nativeBuildInputs = [ pkgs.pkg-config ];
      };

      # ── liveview: axum daemon, embeds the SPA via include_dir! ────────
      liveview = craneLib.buildPackage {
        pname = "liveview";
        inherit version;
        src = rustSrc;
        inherit cargoArtifacts;
        strictDeps = true;
        cargoExtraArgs = "--locked --features embedded --bin liveview";

        # sqlx compiles its own SQLite. ffmpeg owns format conversion but no speech provider.
        nativeBuildInputs = [
          pkgs.pkg-config
          pkgs.makeWrapper
          pkgs.ffmpeg
        ];

        # Keep only provider-neutral runtime media tooling on PATH.
        postInstall = ''
          wrapProgram $out/bin/liveview --prefix PATH : ${lib.makeBinPath [ pkgs.ffmpeg ]}
          # Exercise the installed runtime, bundle and Rust handshake together.
          echo '# Example' > "$TMPDIR/example.md"
          env -i $out/bin/liveview render "$TMPDIR/example.md" > "$TMPDIR/page.json"
          grep -q '"title":"Example"' "$TMPDIR/page.json"
        '';

        # include_dir!("$CARGO_MANIFEST_DIR/web/dist") is a compile-time
        # lookup — drop the prebuilt SPA there before cargo runs.
        preBuild = ''
          export LIVEVIEW_BUN=${bun}/bin/bun
          export LIVEVIEW_WORKER=${rendererWorker}/worker.js
          export LIVEVIEW_SETPRIV=${pkgs.util-linux}/bin/setpriv
          mkdir -p web/dist
          cp -r ${liveview-web}/. web/dist/
        '';

        # Hermetic tests run during packaging; integration tests that require
        # a live VictoriaLogs are explicitly ignored by the suite.
        doCheck = true;
        cargoTestExtraArgs = "--all-targets";

        meta = with lib; {
          description = "Live-reloading docs previewer (axum + embedded React SPA)";
          mainProgram = "liveview";
          platforms = platforms.linux;
          license = licenses.mit;
        };
      };

      liveviewWithEdgeTts = pkgs.symlinkJoin {
        name = "liveview-with-edge-tts-${version}";
        paths = [ liveview ];
        nativeBuildInputs = [ pkgs.makeWrapper ];
        postBuild = ''
          wrapProgram $out/bin/liveview --prefix PATH : ${lib.makeBinPath [ edgeTts ]}
        '';
        meta = liveview.meta // {
          description = "LiveView with the optional edge-tts speech adapter";
        };
      };
      liveviewWithSpeech = pkgs.symlinkJoin {
        name = "liveview-with-speech-${version}";
        paths = [ liveview ];
        nativeBuildInputs = [ pkgs.makeWrapper ];
        postBuild = ''
          wrapProgram $out/bin/liveview \
            --prefix PATH : ${
              lib.makeBinPath [
                edgeTts
                kokoroTts
              ]
            } \
            --set-default LIVEVIEW_KOKORO_TTS_CMD ${kokoroTts}/bin/liveview-kokoro-tts
        '';
        meta = liveview.meta;
      };
    in
    {
      packages.${system} = {
        inherit liveview liveview-web;
        liveview-with-edge-tts = liveviewWithEdgeTts;
        liveview-with-speech = liveviewWithSpeech;
        kokoro-tts = kokoroTts;
        default = liveview;
      };

      checks.${system} = {
        inherit liveview liveview-web;
      };

      devShells.${system} = {
        default = pkgs.mkShell {
          packages = [
            rustToolchain
            pkgs.sccache
            pkgs.cargo-sweep
            pkgs.cargo-nextest
            pkgs.cargo-deny
            pkgs.cargo-machete
            pkgs.rust-analyzer
            pkgs.just
            pkgs.gnutar # deterministic renderer archive
            pkgs.util-linux
            vasco.packages.${system}.default
            pkgs.jq
            pkgs.nixfmt
            bun
            pkgs.ffmpeg
            pkgs.imagemagick
            pkgs.libicns
            pkgs.pkg-config
            pkgs.sqlite
            edgeTts
          ];
          # `just stories` renders every component story in this browser.
          CHROMIUM = "${chromium}/chrome-headless-shell-linux64/chrome-headless-shell";
          # Tauri's Linux host build compiles the desktop webview backend even
          # though the primary native target is iOS/macOS. Keeping these here lets
          # `just verify` type-check and test the plugin on a clean Linux checkout.
          buildInputs = [
            pkgs.cairo
            pkgs.dbus
            pkgs.gtk3
            pkgs.libsoup_3
            pkgs.webkitgtk_4_1
          ];
        };

        # `just library-gate`: WebKit with its database on disk, as on iOS. Its own
        # shell, because it is large and nothing else needs it.
        webkit = pkgs.mkShell {
          packages = [
            pkgs.just
            bun
          ];
          PLAYWRIGHT_CORE = "${pkgs.playwright-driver}";
          WEBKIT = "${pkgs.playwright-driver.components.webkit}/pw_run.sh";
          # Exercise the actual WebKit media pipeline, including MP3 playback.
          GST_PLUGIN_SYSTEM_PATH_1_0 = pkgs.lib.makeSearchPath "lib/gstreamer-1.0" (
            with pkgs.gst_all_1;
            [
              gstreamer.out
              gst-plugins-base
              gst-plugins-good
              gst-plugins-bad
            ]
          );
          CHROMIUM = "${chromium}/chrome-headless-shell-linux64/chrome-headless-shell";
        };
      };
    };
}
