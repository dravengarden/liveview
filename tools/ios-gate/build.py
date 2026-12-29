"""Pinned tools and resumable builds, all under the cache directory.

Every build step is keyed by a hash of its inputs and leaves a marker when it
is finished. A step that runs out of time is stopped; Cargo and Xcode keep
their partial results, so the next call continues instead of starting over.
"""
import hashlib
import json
import os
import re
import shutil
import subprocess
import time

from proc import OutOfBudget

HERE = os.path.dirname(os.path.abspath(__file__))
CHECKOUT = os.path.dirname(os.path.dirname(HERE))
OLD_REVISION = "ba5a39b002d9d667580ce6f468afc7d48506dc63"
REPOSITORY = "https://github.com/dravengarden/liveview"
ORIGIN = "http://127.0.0.1:4160"
IOS_MINIMUM = "15.0"
RUST = "1.95.0"
RUST_URL = "https://static.rust-lang.org/dist"
QUIET = {"stdin": subprocess.DEVNULL}

# name: (url, sha256, directory levels to drop, member to extract or None)
PINS = {
    "rustc": (
        f"{RUST_URL}/rustc-{RUST}-aarch64-apple-darwin.tar.xz",
        "149e85a285b6eba58eb6c8bdf7deb1b93763890598e62cb635a712e3a8454f04",
        2,
        f"rustc-{RUST}-aarch64-apple-darwin/rustc",
    ),
    "cargo": (
        f"{RUST_URL}/cargo-{RUST}-aarch64-apple-darwin.tar.xz",
        "6c2ffed8e1ac9cf4dc9e80f282a869a6b237a153e7c55cca039d33de29d80aaf",
        2,
        f"cargo-{RUST}-aarch64-apple-darwin/cargo",
    ),
    "rust-std-macos": (
        f"{RUST_URL}/rust-std-{RUST}-aarch64-apple-darwin.tar.xz",
        "9b30089b0f767cb91b2190ffec55a9beeb2a21a1405d8da0f664d7e09d08e6d8",
        2,
        f"rust-std-{RUST}-aarch64-apple-darwin/rust-std-aarch64-apple-darwin",
    ),
    "rust-std-simulator": (
        f"{RUST_URL}/rust-std-{RUST}-aarch64-apple-ios-sim.tar.xz",
        "4bfe5b0c74c10d121a8ac60f1833c7714b963f9130f6256ca313d94405267deb",
        2,
        f"rust-std-{RUST}-aarch64-apple-ios-sim/rust-std-aarch64-apple-ios-sim",
    ),
    "bun": (
        "https://github.com/oven-sh/bun/releases/download/bun-v1.4.3/"
        "bun-darwin-aarch64.zip",
        "80afd4c069b46a6fa8f3ec520bebc750a7843e4a8d5b9583d29ad436c00a3403",
        1,
        None,
    ),
    "xcodegen": (
        "https://github.com/yonaskolb/XcodeGen/releases/download/2.49.1/xcodegen.zip",
        "85a9fc411a8d0c1679093b9cd56f6cc4d6b360758eb8a0819cc730e10730f63b",
        1,
        None,
    ),
    "postgresql": (
        "https://github.com/theseus-rs/postgresql-binaries/releases/download/18.7.0/"
        "postgresql-18.7.0-aarch64-apple-darwin.tar.gz",
        "86456c0ed99d2466524eaa074db6580cf7d748b91042e252c83eaca9a9d216e7",
        1,
        None,
    ),
}
VERSIONS = {
    "rust": RUST,
    "bun": "1.4.3",
    "xcodegen": "2.49.1",
    "postgresql": "18.7.0",
}
SYSROOT = ("rustc", "cargo", "rust-std-macos", "rust-std-simulator")
WEB_PATHS = ("web", "tools")
MODELS = {  # in the app's sources: their test
    "NativePlaybackQueue.swift": "native-playback.swift",
    "SnapshotHold.swift": "snapshot-hold.swift",
    "SessionRoute.swift": "session-route.swift",
}
SERVER_PATHS = ("src", "Cargo.toml", "Cargo.lock", "rust-toolchain.toml")
GENERATED = {
    "node_modules", "dist", "dist-app", "stories-site", "target", "Externals",
    "build", "__pycache__", "schemas",
}  # fmt: skip


def sha256(path):
    digest = hashlib.sha256()
    with open(path, "rb") as source:
        for block in iter(lambda: source.read(1 << 20), b""):
            digest.update(block)
    return digest.hexdigest()


def walk(root, paths):
    """Relative names of the source files below `paths`, in a fixed order."""
    for path in paths:
        full = os.path.join(root, path)
        if os.path.isfile(full):
            yield path
        for directory, names, files in os.walk(full):
            names[:] = sorted(name for name in names if name not in GENERATED)
            for name in sorted(files):
                yield os.path.relpath(os.path.join(directory, name), root)


def key_of(root, paths, *extra):
    digest = hashlib.sha256(json.dumps(extra).encode())
    for name in walk(root, paths):
        digest.update(f"{name}\0{sha256(os.path.join(root, name))}\0".encode())
    return digest.hexdigest()[:20]


def mirror(source, target, paths):
    """Copy sources, touching only files that changed, so builds stay warm."""
    wanted = set()
    for name in walk(source, paths):
        wanted.add(name)
        origin, copy = os.path.join(source, name), os.path.join(target, name)
        if os.path.isfile(copy) and sha256(copy) == sha256(origin):
            continue
        os.makedirs(os.path.dirname(copy), exist_ok=True)
        shutil.copyfile(origin, copy)
        shutil.copymode(origin, copy)
    for name in list(walk(target, paths)):
        if name not in wanted:
            os.unlink(os.path.join(target, name))


class Builder:
    def __init__(self, cache, log_dir, children, clock):
        """`clock.left()` is the time this call may still spend on work."""
        self.cache = cache
        self.log_dir = log_dir
        self.children = children
        self.clock = clock
        self.tools = os.path.join(cache, "tools")
        self.steps = os.path.join(cache, "steps")
        self.out = os.path.join(cache, "out")
        self.src = os.path.join(cache, "src")
        self.new = {}
        for directory in (self.tools, self.steps, self.out, self.src):
            os.makedirs(directory, exist_ok=True)

    # -- helpers --------------------------------------------------------------

    def log(self, name):
        return os.path.join(self.log_dir, f"build-{name}.log")

    def run(self, command, log, env=None, cwd=None):
        left = self.clock.left()
        if left < 15:
            raise OutOfBudget(log)
        self.children.run(command, self.log(log), left, env=env, cwd=cwd)

    def done(self, name, key):
        marker = os.path.join(self.steps, name)
        if not os.path.exists(marker):
            return False
        with open(marker, encoding="utf-8") as source:
            return source.read() == key

    def finish(self, name, key):
        marker = os.path.join(self.steps, name)
        with open(marker + ".new", "w", encoding="utf-8") as out:
            out.write(key)
        os.replace(marker + ".new", marker)

    def environment(self, **extra):
        """A clean environment: only the system and the pinned tools."""
        environment = {
            name: os.environ[name]
            for name in ("HOME", "USER", "LOGNAME", "TMPDIR", "DEVELOPER_DIR")
            if name in os.environ
        }
        environment.update(
            PATH=":".join(
                [
                    os.path.join(self.tools, "rust", "bin"),
                    os.path.join(self.tools, "bun"),
                    os.path.join(self.tools, "xcodegen", "bin"),
                    "/usr/bin:/bin:/usr/sbin:/sbin",
                ]
            ),
            LANG="en_US.UTF-8",
            CI="1",
            CARGO_HOME=os.path.join(self.cache, "cargo-home"),
            BUN_INSTALL_CACHE_DIR=os.path.join(self.cache, "bun-cache"),
            CARGO_TERM_COLOR="never",
        )
        environment.update(extra)
        return environment

    # -- tools ----------------------------------------------------------------

    def fetch(self, name):
        url, digest, drop, member = PINS[name]
        home = "rust" if name in SYSROOT else name
        if self.done(f"tool-{name}", digest):
            return
        archive = os.path.join(self.cache, "downloads", os.path.basename(url))
        os.makedirs(os.path.dirname(archive), exist_ok=True)
        if not (os.path.exists(archive) and sha256(archive) == digest):
            part = archive + ".part"
            if not (os.path.exists(part) and sha256(part) == digest):
                self.run(
                    [
                        "/usr/bin/curl", "-fsSL", "--retry", "3", "-C", "-",
                        "-o", part, url,
                    ],
                    "tools", env=self.environment(),
                )  # fmt: skip
            found = sha256(part)
            if found != digest:
                os.unlink(part)
                raise RuntimeError(f"{name}: checksum {found} is not the pinned one")
            os.replace(part, archive)
        target = os.path.join(self.tools, home)
        if name not in SYSROOT:
            shutil.rmtree(target, ignore_errors=True)
        os.makedirs(target, exist_ok=True)
        # macOS tar also reads zip files and keeps the executable bits.
        self.run(
            [
                "/usr/bin/tar", "-xf", archive, "-C", target,
                "--strip-components", str(drop), *([member] if member else []),
            ],
            "tools", env=self.environment(),
        )  # fmt: skip
        self.finish(f"tool-{name}", digest)
        os.unlink(archive)

    def fetch_tools(self):
        for name in PINS:
            self.fetch(name)

    # -- sources --------------------------------------------------------------

    def old_source(self):
        """The old revision, fetched by its full hash without credentials."""
        target = os.path.join(self.src, "old")
        if self.done("source-old", OLD_REVISION):
            return target
        work = os.path.join(self.src, "old.git")
        shutil.rmtree(work, ignore_errors=True)
        shutil.rmtree(target, ignore_errors=True)
        environment = self.environment(
            GIT_CONFIG_GLOBAL="/dev/null", GIT_CONFIG_SYSTEM="/dev/null",
            GIT_TERMINAL_PROMPT="0",
        )  # fmt: skip
        git = ["git", "-c", "credential.helper="]
        self.run([*git, "init", "-q", work], "source", env=environment)
        self.run(
            [*git, "-C", work, "fetch", "-q", "--depth", "1", REPOSITORY, OLD_REVISION],
            "source", env=environment,
        )  # fmt: skip
        found = subprocess.run(
            [*git, "-C", work, "rev-parse", "FETCH_HEAD"],
            capture_output=True, text=True, env=environment, check=True, **QUIET,
        ).stdout.strip()  # fmt: skip
        if found != OLD_REVISION:
            raise RuntimeError(f"fetched {found} instead of the old revision")
        archive = os.path.join(self.src, "old.tar")
        self.run(
            [*git, "-C", work, "archive", "-o", archive, "FETCH_HEAD"],
            "source", env=environment,
        )  # fmt: skip
        os.makedirs(target, exist_ok=True)
        self.run(["tar", "-xf", archive, "-C", target], "source", env=environment)
        os.unlink(archive)
        shutil.rmtree(work, ignore_errors=True)
        self.finish("source-old", OLD_REVISION)
        return target

    # -- the web bundles ------------------------------------------------------

    def web_key(self, side):
        root = CHECKOUT if side == "new" else self.old_source()
        # tools/ios-gate is the gate itself; it is no input of the web build.
        # The files at the root make the workspace; the old revision has none.
        workspace = ["package.json", "bun.lock", "bunfig.toml", "renderer"]
        paths = ["web", *workspace] + [
            name
            for name in walk(root, ["tools"])
            if not name.startswith(os.path.join("tools", "ios-gate"))
        ]
        return root, paths, key_of(root, paths, VERSIONS["bun"], ORIGIN)

    def web(self, side):
        """Build one web bundle; returns the directory the app embeds."""
        root, paths, key = self.web_key(side)
        output = os.path.join(self.out, f"web-{side}")
        if self.done(f"web-{side}", key):
            return output
        tree = os.path.join(self.src, f"web-{side}")
        mirror(root, tree, paths)
        environment = self.environment(VITE_LIVEVIEW_ORIGINS=ORIGIN)
        bun = os.path.join(self.tools, "bun", "bun")
        web = os.path.join(tree, "web")
        log = f"web-{side}"
        self.run([bun, "install", "--frozen-lockfile"], log, env=environment, cwd=web)
        self.run([bun, "run", "build"], log, env=environment, cwd=web)
        shutil.rmtree(output, ignore_errors=True)
        shutil.copytree(os.path.join(web, "dist-app"), output)
        self.finish(f"web-{side}", key)
        return output

    # -- the server -----------------------------------------------------------

    def server(self):
        key = key_of(CHECKOUT, SERVER_PATHS, RUST)
        output = os.path.join(self.out, "liveview")
        if self.done("server", key):
            return output
        tree = os.path.join(self.src, "server")
        mirror(CHECKOUT, tree, SERVER_PATHS)
        self.run(
            ["cargo", "build", "--locked", "--bin", "liveview"],
            "server",
            env=self.environment(
                CARGO_TARGET_DIR=os.path.join(self.cache, "target-server"),
                CARGO_PROFILE_DEV_DEBUG="0",
                CARGO_PROFILE_DEV_OPT_LEVEL="1",
            ),
            cwd=tree,
        )
        built = os.path.join(self.cache, "target-server", "debug", "liveview")
        shutil.copyfile(built, output + ".new")
        os.chmod(output + ".new", 0o755)
        os.replace(output + ".new", output)
        self.finish("server", key)
        return output

    # -- the app --------------------------------------------------------------

    def app(self):
        """The simulator app with the OLD bundle inside.

        Rust's debug assertions are off: with them the shell ignores web
        updates, so neither an update nor the bundle under test would load.
        Xcode's debug configuration keeps the loopback bridge the gate uses.
        """
        embedded = self.web("old")
        key = key_of(CHECKOUT, ["app"], RUST, self.web_key("old")[2], ORIGIN)
        output = os.path.join(self.out, "LiveView.app")
        if self.done("app", key):
            return output
        tree = os.path.join(self.src, "app")
        mirror(CHECKOUT, tree, ["app"])
        bundle = os.path.join(tree, "web", "dist-app")
        shutil.rmtree(bundle, ignore_errors=True)
        shutil.copytree(embedded, bundle)
        crate = os.path.join(tree, "app", "src-tauri")
        apple = os.path.join(crate, "gen", "apple")
        target = os.path.join(self.cache, "target-app")
        if not self.done("app-rust", key):
            # What `cargo tauri ios xcode-script` compiles, without the Tauri
            # CLI: that needs an options server started by a graphical session.
            self.run(
                [
                    "cargo", "rustc", "--locked", "--lib", "--crate-type", "staticlib",
                    "--target", "aarch64-apple-ios-sim",
                    "--features", "tauri/custom-protocol",
                ],
                "app-rust",
                env=self.environment(
                    CARGO_TARGET_DIR=target,
                    CARGO_PROFILE_DEV_DEBUG_ASSERTIONS="false",
                    CARGO_PROFILE_DEV_DEBUG="0",
                    IPHONEOS_DEPLOYMENT_TARGET=IOS_MINIMUM,
                    LIVEVIEW_REMOTE_ORIGINS=ORIGIN,
                ),
                cwd=crate,
            )  # fmt: skip
            self.finish("app-rust", key)
        library = os.path.join(
            target, "aarch64-apple-ios-sim", "debug", "libliveview_app_lib.a"
        )
        external = os.path.join(apple, "Externals", "arm64", "debug")
        os.makedirs(external, exist_ok=True)
        os.makedirs(os.path.join(apple, "assets"), exist_ok=True)
        shutil.copyfile(library, os.path.join(external, "libapp.a"))
        project = os.path.join(apple, "project.yml")
        with open(project, encoding="utf-8") as source:
            text = source.read()
        # Not a bare `true`: XcodeGen writes that as YES, and on macOS's
        # case-insensitive file system YES runs `yes`, which never ends.
        text, count = re.subn(
            r"- script: cargo tauri ios xcode-script[^\n]*",
            "- script: /usr/bin/true",
            text,
        )
        if count != 1:
            raise RuntimeError("project.yml builds Rust in a way the gate does not know")
        with open(project, "w", encoding="utf-8") as out:
            out.write(text)
        environment = self.environment(
            LIVEVIEW_REMOTE_ORIGINS=ORIGIN, LIVEVIEW_WIDGET_SERVER_URL=ORIGIN
        )
        self.run(["xcodegen", "generate"], "app-xcode", env=environment, cwd=apple)
        derived = os.path.join(self.cache, "xcode-app")
        self.run(
            [
                "xcodebuild", "-project", "liveview-app.xcodeproj",
                "-scheme", "liveview-app_iOS", "-configuration", "debug",
                "-sdk", "iphonesimulator",
                "-destination", "generic/platform=iOS Simulator",
                "-derivedDataPath", derived,
                "ARCHS=arm64", "CODE_SIGNING_ALLOWED=NO", "build",
            ],
            "app-xcode", env=environment, cwd=apple,
        )  # fmt: skip
        built = os.path.join(
            derived, "Build", "Products", "debug-iphonesimulator", "LiveView.app"
        )
        if not os.path.exists(os.path.join(built, "LiveView")):
            raise RuntimeError("Xcode did not produce LiveView.app")
        shutil.rmtree(output, ignore_errors=True)
        shutil.copytree(built, output, symlinks=True)
        self.finish("app", key)
        return output

    # -- the touch runner -----------------------------------------------------

    def touch(self):
        """Build the UI test that performs touches; returns its .xctestrun."""
        key = key_of(HERE, ["touch"])
        products = os.path.join(self.cache, "xcode-touch", "Build", "Products")

        def found():
            names = [n for n in os.listdir(products) if n.endswith(".xctestrun")]
            return os.path.join(products, sorted(names)[-1]) if names else None

        if self.done("touch", key) and os.path.isdir(products) and found():
            return found()
        tree = os.path.join(self.src, "touch-runner")
        mirror(HERE, tree, ["touch"])
        project = os.path.join(tree, "touch")
        environment = self.environment()
        self.run(["xcodegen", "generate"], "touch", env=environment, cwd=project)
        self.run(
            [
                "xcodebuild", "-project", "GateTouch.xcodeproj",
                "-scheme", "GateTouch", "-sdk", "iphonesimulator",
                "-destination", "generic/platform=iOS Simulator",
                "-derivedDataPath", os.path.join(self.cache, "xcode-touch"),
                "ARCHS=arm64", "build-for-testing",
            ],
            "touch", env=environment, cwd=project,
        )  # fmt: skip
        if not found():
            raise RuntimeError("Xcode did not produce the touch runner")
        self.finish("touch", key)
        return found()

    # -- the app's Swift models -----------------------------------------------

    def models(self):
        """Run the tests of the app's Swift models on this toolchain."""
        crate = os.path.join(CHECKOUT, "app", "src-tauri")
        sources = os.path.join(crate, "gen", "apple", "Sources", "liveview-app")
        for model, test in MODELS.items():
            files = [os.path.join(sources, model), os.path.join(crate, "tests", test)]
            name = f"model-{os.path.splitext(test)[0]}"
            key = key_of(CHECKOUT, [os.path.relpath(path, CHECKOUT) for path in files])
            if self.done(name, key):
                continue
            output = os.path.join(self.out, name)
            command = ["/usr/bin/xcrun", "--sdk", "macosx", "swiftc", *files, "-o", output]
            self.run(command, "models", env=self.environment())
            self.run([output], "models", env=self.environment())
            self.finish(name, key)

    # -- everything -----------------------------------------------------------

    def everything(self, progress):
        """Run the missing steps in order; returns what the suites need."""
        steps = (
            ("tools", self.fetch_tools),
            ("old source", self.old_source),
            ("old web bundle", lambda: self.web("old")),
            ("new web bundle", lambda: self.web("new")),
            ("server", self.server),
            ("Swift models", self.models),
            ("app", self.app),
            ("touch runner", self.touch),
        )
        results = {}
        for name, step in steps:
            begun = time.monotonic()
            progress(f"build: {name}")
            results[name] = step()
            spent = time.monotonic() - begun
            if spent > 2:
                progress(f"build: {name} took {spent:.0f} s", done=True)
        return results
