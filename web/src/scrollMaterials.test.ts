import { readFile } from "node:fs/promises";
import { test } from "node:test";

const ROOT = new URL("./", import.meta.url);

async function source(path: string): Promise<string> {
  return await readFile(new URL(path, ROOT), "utf8");
}

/** A surface split across files: every rule below must hold across all of them. */
async function sources(...paths: string[]): Promise<string> {
  return (await Promise.all(paths.map(source))).join("\n");
}

function assertAbsent(
  contents: string,
  pattern: RegExp,
  surface: string,
): void {
  if (pattern.test(contents)) {
    throw new Error(
      `${surface} is a scrolling hot path and must not use ${pattern.source}`,
    );
  }
}

function assertPresent(
  contents: string,
  pattern: RegExp,
  message: string,
): void {
  if (!pattern.test(contents)) throw new Error(message);
}

test("scrolling shelf surfaces avoid live backdrop filters", async () => {
  // The shelf spans the screen and its card component; every shelf rule below
  // must hold across all of its files.
  const landing = [
    await source("library/library.connector.tsx"),
    await source("library/ShelfScreen.view.tsx"),
    await source("library/ShelfGrid.view.tsx"),
    await source("library/SearchResults.view.tsx"),
    await source("library/ContinueReading.view.tsx"),
    await source("library/Directories.view.tsx"),
    await source("library/ShelfToolbar.view.tsx"),
    await source("library/card.domain.ts"),
    await source("ui/ShelfCard.view.tsx"),
    await source("ui/SearchHighlight.view.tsx"),
    await source("ui/SearchField.view.tsx"),
    await source("library/library-sheets.connector.tsx"),
    await source("library/SortFilter.view.tsx"),
    await source("library/Location.view.tsx"),
  ].join("\n");
  const artwork = await sources("playback/shelf-artwork.connector.tsx", "ui/CoverTile.view.tsx");
  const segmented = await source("ui/SegmentedPill.view.tsx");
  const syncIndicator = await source("sync/sync-strip.view.tsx");
  const scrollToTop = await sources(
    "reader/scroll-to-top.connector.tsx",
    "reader/scroll-watch.ts",
    "ui/ScrollToTopButton.view.tsx",
  );
  const nowPlayingRow = await sources(
    "playback/now-playing.connector.tsx",
    "playback/now-playing-row.view.tsx",
  );
  const navShell = await sources(
    "shell/nav-shell.view.tsx",
    "shell/nav-shell.frame.tsx",
    "shell/use-nav-shell.ts",
  );
  const spatialDrawer = await source("shell/spatial-drawer.ts");
  const temporaryNav = await source("shell/temporary-nav.view.tsx");
  const sidebar = await sources("reader/ContentsTree.view.tsx", "reader/ContentsHeader.view.tsx");
  const playbackBar = await sources(
    "playback/transport.connector.tsx",
    "playback/playback-bar.view.tsx",
    "playback/transport-controls.view.tsx",
    "playback/scrubber.view.tsx",
    "ui/ProgressFilament.view.tsx",
  );
  const spatialPlayback = await sources(
    "playback/now-playing.connector.tsx",
    "playback/spatial-playback-preview.view.tsx",
  );
  const detentSheet = await sources(
    "shell/use-detent-sheet.ts",
    "shell/detent-sheet.frame.tsx",
    "shell/detent-sheet.view.tsx",
  );
  const lightboxGestures = await source("shell/image-lightbox-gestures.ts");
  const imageLightbox = await sources(
    "shell/image-lightbox.view.tsx",
    "shell/use-image-lightbox.ts",
    "shell/image-lightbox.frame.tsx",
  );
  const nativeSync = await source("native-sync.ts");
  const apm = await source("apm.ts");
  const preloadDriver = await source("audio/library-sync.ts");
  const nativeAudio = await readFile(
    new URL(
      "../../app/src-tauri/gen/apple/Sources/liveview-app/NativeAudioController.swift",
      ROOT,
    ),
    "utf8",
  );
  const nativeTweaks = await readFile(
    new URL(
      "../../app/src-tauri/gen/apple/Sources/liveview-app/LiveviewNativeTweaks.mm",
      ROOT,
    ),
    "utf8",
  );
  const syncPlugin = await readFile(
    new URL("../../app/src-tauri/src/host.rs", ROOT),
    "utf8",
  );
  const shell = await sources(
    "app/frame.view.tsx",
    "app/frame.connector.tsx",
    "app/reader-stage.connector.tsx",
    "App.tsx",
  );
  const markdownViewer = await sources(
    "reader/MarkdownArticle.view.tsx",
    "reader/article-host.ts",
    "reader/enrich.ts",
    "reader/figures.ts",
  );
  const viteConfig = await source("../vite.config.ts");
  const mobileStyles = await source("styles/index.css");
  const markdownStyles = await source("styles/markdown.css");
  const themeHook = await sources("settings/page-style.ts", "settings/reader-theme.ts");

  assertPresent(
    themeHook,
    /setProperty\("--lv-page-bg", c\.bgDefault\)/,
    "the active theme must publish its page surface for authored reader CSS",
  );
  assertPresent(
    themeHook,
    /case "sepia":[\s\S]{0,300}bgDefault: "#f3ecdf"[\s\S]{0,220}bgPaper: "#f7efe3"[\s\S]{0,220}divider: "#d8c9b2"/,
    "the warm theme must keep a visible paper hierarchy instead of near-white chrome",
  );
  assertPresent(
    themeHook,
    /backgroundColor\s*=\s*c\.bgDefault/,
    "the document safe area must retain the current theme's base surface",
  );
  assertPresent(mobileStyles, /html\[data-lv-spatial-drawer-open\]\s*\{\s*background-color:\s*var\(--lv-nav-bg\) !important/, "contents must override only the root background without an inherited property write");
  assertPresent(
    themeHook,
    /setProperty\("--lv-nav-bg", c\.bgPaper\)[\s\S]{0,300}setProperty\(\s*"--lv-nav-fg", c\.textPrimary\)/,
    "the active theme must publish the contents-rail surface and foreground",
  );
  assertPresent(
    sidebar,
    /var\(--lv-nav-bg,\s*\$\{theme\.palette\.background\.paper\}\)/,
    "the contents rail must consume the active theme instead of a fixed surface",
  );
  assertPresent(
    sidebar,
    /alpha\(\s*theme\.palette\.primary\.main[\s\S]{0,150}theme\.palette\.mode === "dark"/,
    "the selected contents row must use a theme-aware accent contrast",
  );
  assertPresent(
    markdownStyles,
    /background-color:\s*var\(--lv-page-bg,\s*#ffffff\)/,
    "the Markdown column must share the themed page instead of becoming a white card",
  );
  assertPresent(
    mobileStyles,
    /\[data-theme="sepia"\] \.markdown-body \{[^}]*background-color:\s*var\(--lv-page-bg\)/,
    "the warm Markdown column must follow the resolved page canvas",
  );
  assertPresent(
    mobileStyles,
    /\[data-theme="sepia"\] \.markdown-body table tr \{[^}]*background-color:\s*var\(--lv-page-bg\)/,
    "warm tables must not reintroduce the retired page cream",
  );
  assertPresent(
    viteConfig,
    /outputDir = resolve\(config\.root, config\.build\.outDir\)/,
    "post-build plugins must honor the effective Vite output directory used by Nix",
  );
  assertAbsent(
    viteConfig,
    /closeBundle\(\)/,
    "output-mutating Vite plugins must not run before files are guaranteed to be written",
  );
  assertPresent(
    viteConfig,
    /name: "lv-stamp-sw"[\s\S]{0,500}writeBundle\(\)/,
    "service-worker stamping must run only after Vite writes the output bundle",
  );

  for (const theme of ["dark", "night", "plum"]) {
    assertPresent(
      mobileStyles,
      new RegExp(
        `\\[data-theme="${theme}"\\] \\.hljs-addition \\{[^}]*background-color:[^}]*\\}`,
      ),
      `${theme} syntax additions must override the vendored light-theme background`,
    );
    assertPresent(
      mobileStyles,
      new RegExp(
        `\\[data-theme="${theme}"\\] \\.hljs-deletion \\{[^}]*background-color:[^}]*\\}`,
      ),
      `${theme} syntax deletions must override the vendored light-theme background`,
    );
    for (const token of ["regexp", "operator", "punctuation", "subst"]) {
      assertPresent(
        mobileStyles,
        new RegExp(
          `\\[data-theme="${theme}"\\] \\.hljs-${token}(?:,| \\{)`,
        ),
        `${theme} syntax ${token} tokens must not inherit the vendored light-theme color`,
      );
    }
  }

  const backdropFilter = /\b(?:backdropFilter|WebkitBackdropFilter)\s*:/;
  assertAbsent(landing, backdropFilter, "Landing shelf");
  assertAbsent(shell, backdropFilter, "fixed application shell");
  assertAbsent(segmented, backdropFilter, "segmented controls over content");
  assertAbsent(syncIndicator, backdropFilter, "fixed sync indicator");
  assertAbsent(scrollToTop, backdropFilter, "scroll-to-top control");
  assertAbsent(artwork, /\bfilter\s*:/, "shelf backdrop artwork");
  assertAbsent(artwork, /\bmixBlendMode\s*:/, "shelf backdrop artwork");
  assertAbsent(
    artwork,
    /^\s+opacity\s*:/m,
    "shelf backdrop artwork alpha compositing",
  );
  assertPresent(
    artwork,
    /loading="lazy"/,
    "shelf artwork must defer offscreen image fetch and decode to the browser",
  );
  assertPresent(
    artwork,
    /<ShelfCardArtworkView\s+src=\{cardBackdropSrc\(slug\)\}/,
    "shelf cards must use the compact DAG artwork rendition",
  );
  assertPresent(
    artwork,
    /theme\.palette\.mode === "dark" \? 0\.86 : 0\.9[\s\S]{0,420}0\.76 : 0\.8/,
    "shelf artwork must keep a static high-opacity text-protection wash",
  );
  assertPresent(
    nativeSync,
    /\/api\/card-backdrop\?book=/,
    "the compact rendition must have a stable origin URL for native sync",
  );
  assertAbsent(
    nativeSync,
    /image\.src\s*=\s*backdropSrc\(slug\)/,
    "shelf artwork recovery must never decode the full-size hero backdrop",
  );
  assertAbsent(
    landing,
    /inset 0 1px 0/,
    "repeated shelf progress meters must not paint per-card inset shadows",
  );
  assertAbsent(
    landing,
    /<TextField[\s\S]{0,200}\bvalue=\{query\}/,
    "the iOS shelf search must not control the native input and replace IME marked text",
  );
  assertPresent(
    landing,
    /flexWrap: "nowrap",[\s\S]{0,6000}data-lv-shelf-actions/,
    "the library toolbar must stay one row; phone search editing takes the row instead of wrapping",
  );
  assertPresent(
    landing,
    /onCompositionStart[\s\S]{0,500}onCompositionEnd[\s\S]{0,500}nativeEvent\.isComposing/,
    "the shelf search must defer discovery updates until IME composition commits",
  );
  assertPresent(
    landing,
    /const searchEditing = isPhone && searchFocused[\s\S]{0,900}const dismissSearchKeyboard/,
    "phone search must have an explicit focus-owned editing mode",
  );
  assertPresent(
    landing,
    /data-lv-search-field[\s\S]{0,240}onFocus=\{\(\) => onFocusChange\(true\)\}[\s\S]{0,120}onBlur=\{\(\) => onFocusChange\(false\)\}/,
    "phone search must expand on focus and restore the shelf actions on blur",
  );
  assertPresent(
    landing,
    /data-lv-search-clear[\s\S]{0,300}labels\.clear/,
    "expanded phone search must expose a clear action",
  );
  assertPresent(
    landing,
    /<SearchFieldView[\s\S]{0,200}clear: t\("landing\.searchClear"\)/,
    "the clear action must carry its localized name",
  );
  assertPresent(
    landing,
    /data-lv-search-dismiss[\s\S]{0,900}labels\.hideKeyboard/,
    "expanded phone search must expose a keyboard-dismiss action",
  );
  assertPresent(
    landing,
    /<SearchFieldView[\s\S]{0,300}hideKeyboard: t\("landing\.searchHideKeyboard"\)/,
    "the keyboard-dismiss action must carry its localized name",
  );
  assertPresent(
    landing,
    /!searchEditing && \([\s\S]{0,180}data-lv-shelf-actions/,
    "filter and settings actions must yield the phone toolbar while search is editing",
  );
  assertPresent(
    landing,
    /title=\{t\("landing\.sortFilter"\)\}[\s\S]{0,220}floatingActions=\{false\}[\s\S]{0,120}actions=/,
    "the long mobile facet list must reserve a footer instead of hiding chips behind floating actions",
  );
  assertAbsent(
    landing,
    /\bcontain\s*:/,
    "per-card paint containment (WKWebView promotes the artwork cards into an expensive scrolling layer set)",
  );
  assertPresent(
    landing,
    /disableRipple/,
    "shelf cards must not start React ripple work during a vertical pan",
  );
  assertPresent(
    landing,
    /touchAction:\s*"pan-y"/,
    "shelf cards must hand vertical pans directly to the native scroller",
  );
  assertPresent(
    scrollToTop,
    /if \(next === shownRef\.current\) return/,
    "scroll listeners must not enqueue unchanged React state every frame",
  );
  assertPresent(
    nowPlayingRow,
    /const shown = nowPlaying !== null && \(playing \|\| buffering\) && !hidden;[\s\S]{0,200}if \(!shown \|\| !nowPlaying\) return null;/,
    "the now-playing row must show only while playback runs away from its transport",
  );
  assertPresent(
    navShell,
    /const SPATIAL_PHONE_WIDTH = "min\(84%, 360px\)";[\s\S]{0,100}const SPATIAL_TABLET_WIDTH = "min\(64%, 560px\)";[\s\S]{0,14000}data-spatial-drawer[\s\S]{0,500}width: \{ xs: SPATIAL_PHONE_WIDTH, sm: SPATIAL_TABLET_WIDTH \}/,
    "mobile Contents must use Matrix's full-height spatial side navigation proportions",
  );
  assertPresent(
    navShell,
    /spatial && mobileOpen[\s\S]{0,120}setAttribute\("data-lv-spatial-drawer-open", ""\)[\s\S]{0,240}removeAttribute\("data-lv-spatial-drawer-open"\)/,
    "an open spatial drawer must publish both its safe-area surface and a physical repaint boundary",
  );
  assertPresent(
    shell,
    /data-lv-status-bar-material[\s\S]{0,1400}html\[data-lv-spatial-drawer-open\] &[\s\S]{0,80}display:\s*"none"/,
    "the fixed iOS status-bar material must leave the compositor while the spatial drawer owns that edge",
  );
  assertPresent(
    syncIndicator,
    /zIndex: \(th\) => th\.zIndex\.appBar,[\s\S]{0,900}html\[data-lv-spatial-drawer-open\] &[\s\S]{0,60}opacity: 0,[\s\S]{0,20}visibility: "hidden"/,
    "the fixed sync strip must not float over the spatial Contents drawer",
  );
  assertPresent(
    shell,
    /\{slots\.syncStatus\(slug\)\}[\s\S]{0,240}<\/NavShellConnector>/,
    "the reader's sync strip must live inside the translated reader surface so it slides with the drawer gesture",
  );
  assertPresent(
    shell,
    /syncStatus: \(bookSlug\) => <SyncStatusConnector bookSlug=\{bookSlug\} \/>/,
    "the reader's sync strip must fill the slot inside the translated reader surface",
  );
  assertAbsent(
    navShell.match(/data-spatial-drawer[\s\S]{0,700}/)?.[0] ?? "",
    /borderRight/,
    "the Matrix-style spatial rail edge",
  );
  assertPresent(
    temporaryNav,
    /if \(spatial\)[\s\S]{0,900}data-temporary-nav-actions/,
    "mobile spatial navigation must use Matrix-style bottom action islands instead of a header",
  );
  assertPresent(
    temporaryNav,
    /"--temporary-nav-overlay-clearance":[\s\S]{0,80}86px \+ env\(safe-area-inset-bottom/,
    "the spatial navigation scroller must clear its floating bottom actions",
  );
  assertPresent(
    temporaryNav,
    /DrawerActionIsland width=\{54\}[\s\S]{0,220}aria-label=\{backLabel \?\? labels\.back\}/,
    "the spatial navigation back affordance must live in the bottom leading island",
  );
  assertPresent(
    temporaryNav,
    /DrawerActionIsland width=\{actions \? 108 : 54\}[\s\S]{0,600}aria-label=\{labels\.closeNavigation\}[\s\S]{0,800}\{actions\}/,
    "the trailing Matrix-style island must group close with app navigation actions",
  );
  assertAbsent(
    temporaryNav,
    /backdropFilter|WebkitBackdropFilter|\bfilter:/,
    "the fixed drawer actions must keep Matrix geometry without live-filtering scrolling content",
  );
  assertPresent(
    navShell,
    /aria-hidden=\{!mobileOpen\}[\s\S]{0,300}inert=\{!mobileOpen\}[\s\S]{0,40}data-spatial-drawer/,
    "a closed spatial drawer must leave the Tab order, not only the accessibility tree",
  );
  assertPresent(
    navShell,
    /actions=\{navigationActions\}/,
    "settings-like navigation actions must move into the mobile rail and remain in desktop chrome",
  );
  assertPresent(
    navShell,
    /!isMobile && navigationActions/,
    "navigation actions must remain beside reader actions on desktop",
  );
  assertPresent(
    navShell,
    /bgcolor: \(t\) =>[\s\S]{0,220}palette\.common\.black[\s\S]{0,180}opacity: 0/,
    "the trailing reader preview must keep a stable compositor-driven dim tint",
  );
  assertPresent(
    spatialDrawer,
    /backdrop\.style\.opacity = String\(progress\)/,
    "the spatial backdrop must track the drawer's painted progress",
  );
  assertPresent(
    spatialDrawer,
    /backdrop\.style\.transition = `opacity \$\{\s*String\(duration\)/,
    "the spatial backdrop must fade in the same compositor transaction as the drawer",
  );
  assertPresent(
    sidebar,
    /data-liveview-nav-row[\s\S]{0,250}mx: 1,[\s\S]{0,80}my: 0\.25[\s\S]{0,100}borderRadius:/,
    "navigation rows must retain inset selected surfaces",
  );
  assertPresent(
    sidebar,
    /const isSelected = currentPath === node\.path;/,
    "only the viewed chapter may own the navigation selected state",
  );
  assertPresent(
    sidebar,
    /\{isPlaying && \([\s\S]{0,180}<PlayingIcon/,
    "the playing chapter must keep a distinct marker without becoming selected",
  );
  assertPresent(
    sidebar,
    /\[data-spatial-drawer\] &[\s\S]{0,40}display: "none"/,
    "mobile spatial navigation must not render the desktop deploy-time footer seam",
  );
  assertPresent(
    spatialDrawer,
    /requestAnimationFrame\(\(frameAt\)[\s\S]{0,180}predictSpatialDrawerOffset/,
    "the spatial drawer must coalesce direct manipulation into animation frames with bounded prediction",
  );
  assertPresent(
    navShell,
    /onPrepareThreshold:\s*prepareSelectionHaptic[\s\S]{0,100}onThreshold:\s*selectionHaptic/,
    "the spatial drawer must prewarm and fire the native selection generator around its threshold",
  );
  assertPresent(
    navShell,
    /reservedLeadingEdge:\s*onBack \? EDGE_BACK_WIDTH : 0/,
    "the reader must reserve the iOS back-swipe edge instead of letting Contents steal it",
  );
  assertPresent(
    spatialDrawer,
    /!startOpen && touch\.clientX <= reservedLeadingEdge/,
    "a closed spatial drawer must yield its reserved leading edge to host navigation",
  );
  assertPresent(
    spatialDrawer,
    /closest\(\s*"[^"]*\[role='slider'\],\.MuiSlider-root/,
    "the playback scrubber must keep horizontal drags instead of opening Contents",
  );
  assertPresent(
    spatialDrawer,
    /const onTouchStart = \(event: TouchEvent\): void => \{\s*if \(event\.touches\.length > 1\) \{\s*abandonGesture\(\);/,
    "a second finger must release (and settle) the spatial drawer gesture",
  );
  assertPresent(
    spatialDrawer,
    /const abandonGesture = [\s\S]{0,300}if \(abandoned\?\.locked\) \{\s*settle\(abandoned\.startOpen/,
    "an abandoned locked drawer gesture must settle instead of stranding the surface",
  );
  assertPresent(
    nativeTweaks,
    /UISelectionFeedbackGenerator[\s\S]{0,900}prepare-selection[\s\S]{0,300}selectionChanged/,
    "the native shell must retain and prewarm a selection generator for the spatial drawer",
  );
  assertPresent(
    spatialDrawer,
    /predictSpatialDrawerOffset[\s\S]{0,220}pendingThresholdHaptic[\s\S]{0,100}onThreshold\?\.\(\)/,
    "the spatial drawer must align Matrix-style selection haptics with the painted threshold frame",
  );
  assertPresent(
    spatialDrawer,
    /if \(pendingThresholdHaptic\) \{[\s\S]{0,120}requestAnimationFrame\(\(\) => onThreshold\?\.\(\)\)/,
    "the spatial drawer release path must preserve a threshold haptic pending behind the final frame",
  );
  assertPresent(
    spatialDrawer,
    /removeProperty\("will-change"\)/,
    "the spatial drawer must release temporary compositor hints after movement settles",
  );
  assertPresent(
    spatialDrawer,
    /surface\.style\.transform = `translate3d\(\$\{String\(offset\)\}px,0,0\)`/,
    "the reader surface must stay on Matrix's translation-only compositor path",
  );
  assertAbsent(
    spatialDrawer,
    /surface\.style\.(?:borderRadius|boxShadow|opacity)/,
    "the heavy reader surface must not be clipped, shadowed, or faded during drawer motion",
  );
  assertPresent(
    spatialDrawer,
    /drawerMask\.style\.boxShadow[\s\S]{0,120}-1px 0 0/,
    "the empty drawer mask must own the hairline boundary",
  );
  assertPresent(
    spatialDrawer,
    /event\.stopPropagation\(\);[\s\S]{0,180}Math\.abs\(dx\) < 12/,
    "clear vertical intent must release the drawer before its horizontal lock distance",
  );
  assertPresent(
    spatialDrawer,
    /requestIdleCallback\(finish, \{ timeout: 180 \}\)/,
    "drawer compositor hints must release after the settle frame without blocking touch paint",
  );
  assertPresent(
    sidebar,
    /\[data-spatial-drawer-moving\] &[\s\S]{0,80}transform:\s*"none"/,
    "the sidebar must collapse its nested tiled layer during direct drawer manipulation",
  );
  assertPresent(
    shell,
    /mobilePresentation="sidebar"/,
    "the LiveView reader must explicitly opt into side navigation",
  );
  assertPresent(
    playbackBar,
    /data-lv-playback-bar="true"/,
    "the playback transport must expose an app-owned marker for mobile drawer chrome",
  );
  assertPresent(
    navShell,
    /data-lv-spatial-backdrop[\s\S]{0,2200}data-spatial-drawer-ignore[\s\S]{0,100}data-lv-spatial-accessory/,
    "the spatial drawer must keep an explicit backdrop and stationary companion rail",
  );
  assertPresent(
    navShell,
    /component="header"[\s\S]{0,100}data-lv-shell-bar="true"/,
    "the bottom navigation must expose its material for direct spatial manipulation",
  );
  assertPresent(
    navShell,
    /left: \{ xs: SPATIAL_PHONE_WIDTH, sm: SPATIAL_TABLET_WIDTH \}[\s\S]{0,180}bottom: "calc\(var\(--shell-bar-h, 0px\) \+ 12px\)"/,
    "the spatial companion must occupy the visible rail above the bottom navigation",
  );
  assertPresent(
    shell,
    /onStartCurrent = useAtomValue\(readAloud\)[\s\S]*spatialAccessory=\{path[\s\S]{0,260}slots\.spatialPlayback\(\{ onStartCurrent \}\)/,
    "the reader must provide playback in the drawer even before a session is loaded",
  );
  assertPresent(
    shell,
    /spatialPlayback: \(entry\) => <SpatialPlaybackPreviewConnector \{\.\.\.entry\} \/>/,
    "the drawer's playback entry must fill the slot of the reader's screen",
  );
  assertPresent(
    spatialPlayback,
    /const loaded = nowPlaying !== null[\s\S]{0,2400}onClick=\{loaded \? togglePlay : onStartCurrent\}/,
    "the spatial playback control must start an idle reader and pause or resume a loaded session",
  );
  assertPresent(
    spatialPlayback,
    /const wideRail = useMediaQuery\(theme\.breakpoints\.up\("sm"\)\)[\s\S]{0,500}if \(wideRail && loaded\) return null;/,
    "the compact playback control must yield to the complete transport on tablet widths",
  );
  assertAbsent(
    spatialPlayback,
    /backdropFilter|WebkitBackdropFilter|\bfilter:/,
    "the spatial playback companion",
  );
  const bottomDock = await sources(
    "shell/bottom-dock.view.tsx",
    "shell/bottom-dock.frame.tsx",
  );
  assertPresent(
    bottomDock,
    /data-lv-dock[\s\S]{0,700}bgcolor: "background\.default"/,
    "the bottom dock must be one opaque material behind its strip, transport and bar",
  );
  assertAbsent(bottomDock, backdropFilter, "bottom dock");
  assertPresent(
    playbackBar,
    /<DockPortal slot="accessory">[\s\S]{0,120}data-lv-playback-bar="true"/,
    "playback must render inside the dock's shared material, above the bottom navigation",
  );
  assertPresent(
    playbackBar,
    /aria-pressed=\{follow\.following\}[\s\S]{0,300}color: follow\.following \? "primary\.main" : "text\.secondary"[\s\S]{0,160}bgcolor: "transparent"[\s\S]{0,100}boxShadow: "none"/,
    "the active read-along follow control must highlight only its icon",
  );
  assertAbsent(
    mobileStyles,
    /\[data-spatial-drawer\]\[aria-hidden="false"\][\s\S]{0,100}~\s*\[data-spatial-drawer-surface\][\s\S]{0,100}\[data-lv-playback-bar="true"\][\s\S]{0,160}visibility:\s*hidden;[\s\S]{0,80}pointer-events:\s*none;/,
    "the spatial drawer preview must preserve playback chrome",
  );
  assertAbsent(
    mobileStyles,
    /\[data-spatial-drawer-moving\][\s\S]{0,120}\[data-lv-playback-bar="true"\][\s\S]{0,120}visibility:\s*hidden/,
    "direct spatial manipulation must keep the full playback bar attached to the reader",
  );
  assertAbsent(
    mobileStyles,
    /\[data-spatial-drawer-moving\][\s\S]{0,120}\[data-lv-spatial-accessory\][\s\S]{0,120}display:\s*flex/,
    "compact playback must wait for the drawer's committed open state",
  );
  assertPresent(
    navShell,
    /aria-hidden=\{!mobileOpen\}[\s\S]{0,120}data-lv-spatial-accessory[\s\S]{0,1700}display: "flex"[\s\S]{0,80}visibility: "hidden"[\s\S]{0,80}aria-hidden="false"[\s\S]{0,80}visibility: "visible", pointerEvents: "auto"/,
    "the compact playback entry must appear only after the spatial drawer settles open",
  );
  assertAbsent(navShell, /(?:display|pointerEvents|cursor): mobileOpen \?/, "opening contents must use installed state selectors instead of inserting new Emotion rules");
  assertAbsent(navShell, /setProperty\("--lv-safe-area-bg"/, "opening contents must not invalidate inherited styles throughout the article");
  assertPresent(
    detentSheet,
    /pendingYRef\.current = y;/,
    "the DetentSheet drag loop must retain the latest coalesced pointer position",
  );
  assertPresent(
    detentSheet,
    /const finishDrag = useCallback[\s\S]{0,250}flushPendingDragFrame\(\);/,
    "the DetentSheet release path must flush its final coalesced pointer position",
  );
  assertPresent(
    detentSheet,
    /onPointerCancel=\{onPointerCancel\}[\s\S]{0,80}onLostPointerCapture=\{onPointerCancel\}/,
    "the DetentSheet must settle rather than strand a system-cancelled iOS drag",
  );
  assertPresent(
    detentSheet,
    /yRef\.current \+ \(projectVelocity \? vy \* PROJECTION_MS : 0\)/,
    "an interrupted DetentSheet drag must snap from its actual position without stale velocity projection",
  );
  assertPresent(
    detentSheet,
    /new ResizeObserver\([\s\S]{0,400}measureGeometry\(\)/,
    "the DetentSheet must re-measure content-sized detents while open",
  );
  assertPresent(
    detentSheet,
    /dismissTimerRef\.current = globalThis\.setTimeout\(/,
    "the DetentSheet dismiss timer must be tracked so reopen and unmount cancel it",
  );
  assertPresent(
    detentSheet,
    /e\.key === "Escape" && isTopmostDetentSheet\(levelRef\.current\)/,
    "Escape must dismiss only the topmost stacked DetentSheet",
  );
  assertPresent(
    lightboxGestures,
    /g\.current\.lastX = remaining\.x;[\s\S]{0,80}g\.current\.lastY = remaining\.y;/,
    "ending a lightbox pinch must rebase panning to the surviving finger",
  );
  assertPresent(
    lightboxGestures,
    /if \(st\.pinched\) \{[\s\S]{0,500}constrainPan\(\);[\s\S]{0,80}applyTransform\(true, true\);/,
    "a completed lightbox pinch must settle within the viewport instead of becoming a tap",
  );
  assertPresent(
    lightboxGestures,
    /tf\.current\.x \+= midX - st\.pinchMidX;[\s\S]{0,120}tf\.current\.y \+= midY - st\.pinchMidY;/,
    "lightbox pinch translation must follow the moving two-finger midpoint",
  );
  assertPresent(
    lightboxGestures,
    /const centerX = box\.centerX \+ tf\.current\.x;/,
    "lightbox zoom anchoring must use cached geometry plus the live transform",
  );
  assertPresent(
    lightboxGestures,
    /const applyTransform = useCallback[\s\S]{0,220}paintTransform\(animate, panLayer\);/,
    "lightbox gesture painting must not add a frame of input latency",
  );
  assertAbsent(
    lightboxGestures,
    /paintFrame|requestAnimationFrame/,
    "lightbox panning must not queue a second frame after WebKit pointer delivery",
  );
  assertPresent(
    lightboxGestures,
    /st\.panX \+= dx;[\s\S]{0,180}constrainPan\(true\);[\s\S]{0,80}applyTransform\(false, true\);/,
    "zoomed lightbox panning must use elastic edge resistance while the finger is down",
  );
  assertPresent(
    lightboxGestures,
    /const isDoubleTap =[\s\S]{0,300}if \(isDoubleTap\) \{[\s\S]{0,240}(?:reset\(true\)|zoomAt\()/,
    "lightbox image taps must require a deliberate double tap before changing zoom",
  );
  assertPresent(
    lightboxGestures,
    /img\.style\.willChange = scale <= 1 \|\| panLayer \? "transform" : "auto";/,
    "lightbox scaling must re-rasterize while settled panning uses a stable compositor layer",
  );
  assertPresent(
    lightboxGestures,
    /applyTransform\(false, true\);/,
    "zoomed lightbox panning must reuse its sharp settled compositor layer",
  );
  assertPresent(
    lightboxGestures,
    /if \(st\.pinched\) \{[\s\S]{0,700}bakePanLayer\(\);[\s\S]{0,80}constrainPan\(\);[\s\S]{0,80}applyTransform\(true, true\);/,
    "a completed pinch must bake its final scale before release animation",
  );
  assertPresent(
    lightboxGestures,
    /const visualScale = scale \/ bakedScale\.current;[\s\S]{0,160}scale\(\$\{visualScale\}\)/,
    "lightbox transforms must account for scale already baked into CSS dimensions",
  );
  assertPresent(
    lightboxGestures,
    /const bakePanLayer = useCallback[\s\S]{0,500}img\.style\.width = `\$\{box\.imageWidth \* tf\.current\.scale\}px`;[\s\S]{0,220}bakedScale\.current = tf\.current\.scale;[\s\S]{0,80}paintTransform\(false, true\);/,
    "settled lightbox zoom must bake scale into layout before 1:1 panning",
  );
  assertAbsent(
    imageLightbox,
    /willChange:\s*"transform"/,
    "the lightbox image must not be permanently promoted before its zoom scale is known",
  );
  assertPresent(
    lightboxGestures,
    /const onPointerCancel = useCallback[\s\S]{0,600}pointers\.current\.delete\(e\.pointerId\);[\s\S]{0,600}(?:reset\(true\)|constrainPan\(\));/,
    "cancelled lightbox gestures must only clean up and settle",
  );
  assertPresent(
    imageLightbox,
    /onPointerCancel=\{onPointerCancel\}[\s\S]{0,80}onLostPointerCapture=\{onPointerCancel\}/,
    "the lightbox must settle system-cancelled and capture-lost gestures",
  );
  assertPresent(
    lightboxGestures,
    /const settleGeometry = useCallback[\s\S]{0,300}measureGeometry\(\);[\s\S]{0,180}constrainPan\(\);[\s\S]{0,80}applyTransform\(true\);/,
    "lightbox image load and viewport resize must remeasure and settle zoom bounds",
  );
  assertPresent(
    lightboxGestures,
    /addEventListener\("resize", settleGeometry\)[\s\S]{0,120}removeEventListener\("resize", settleGeometry\)/,
    "lightbox viewport changes must invoke geometry settling and clean up the listener",
  );
  assertPresent(
    `${lightboxGestures}\n${imageLightbox}`,
    /onImageLoad: settleGeometry[\s\S]{0,12000}onLoad=\{onImageLoad\}/,
    "lightbox image decode must refresh cached geometry before gestures",
  );
  const bottomSheet = await sources(
    "shell/bottom-sheet.view.tsx",
    "shell/bottom-sheet.frame.tsx",
  );
  assertPresent(
    imageLightbox,
    /<FloatingActionIsland maxWidth="100%" tone="dark">/,
    "the lightbox controls must use an on-scrim tone instead of inheriting the reader theme",
  );
  assertPresent(
    bottomSheet,
    /const darkTone = tone === "dark";[\s\S]{0,2200}bgcolor: darkTone[\s\S]{0,120}"rgba\(24, 24, 28, 0\.9\)"/,
    "the on-scrim island must stay dark",
  );
  const actionIsland = bottomSheet.match(
    /export function FloatingActionIsland[\s\S]*?\n}\n/,
  )?.[0];
  if (!actionIsland) {
    throw new Error("FloatingActionIsland must remain discoverable");
  }
  assertAbsent(
    actionIsland,
    /backdropFilter|WebkitBackdropFilter|\bfilter\s*:|mixBlendMode/,
    "the sheet action island floating over a scrolling sheet body",
  );
  assertAbsent(
    markdownStyles,
    /\.lv-svg-figure[^{}]*\{[^}]*\bfilter\s*:/,
    "standalone SVG figures in the scrolling reader",
  );
  assertPresent(
    imageLightbox,
    /const ctrlBtnSx:[\s\S]{0,500}color: "inherit"[\s\S]{0,360}"&\.Mui-disabled": \{ color: "rgba\(255, 255, 255, 0\.3\)" \}/,
    "lightbox controls must keep light foreground contrast in every reader theme",
  );
  assertPresent(
    markdownViewer,
    /for \(const attr of \[\.\.\.node\.attributes\]\)[\s\S]{0,240}node\.setAttribute\(attr\.name, replaceFont\(attr\.value\)\)[\s\S]{0,500}new XMLSerializer\(\)\.serializeToString\(clone\)/,
    "diagram font substitution must occur on the SVG DOM before XML serialization",
  );
  assertAbsent(
    markdownViewer,
    /serializeToString\(clone\)[\s\S]{0,600}\.replaceAll\("var\(--lv-reading-font\)"/,
    "serialized SVG attributes must not receive unescaped font-family quotes",
  );
  const mermaidContrastRuns = markdownViewer.match(
    /adaptMermaidLabelContrast\(divs\);/g,
  ) ?? [];
  if (mermaidContrastRuns.length !== 2) {
    throw new Error(
      "initial and theme-toggle Mermaid renders must both repair low-contrast node labels",
    );
  }
  assertPresent(
    shell,
    /shown = useAtomValue\(openSlug\) === null[\s\S]*<ShelfLayerView shown=\{shown\}>/,
    "the mounted bookshelf must leave layout and paint while a reader is open",
  );
  assertPresent(
    shell,
    /display: shown \? "flex" : "none"/,
    "the mounted bookshelf must leave layout and paint while a reader is open",
  );
  assertAbsent(
    shell,
    /opacity: shown \? 1 : 0/,
    "the hidden bookshelf must not retain thousands of painted nodes behind the reader",
  );
  assertAbsent(
    `${mobileStyles}\n${markdownStyles}`,
    /\.markdown-body[^{}]*(?:table|th|td)[^{}]*\{[^}]*(?:overflow-wrap:\s*anywhere|word-break:\s*break-all|hyphens:\s*auto)/s,
    "markdown tables and cells (terms must not be split inside words)",
  );
  assertPresent(
    markdownStyles,
    /\.markdown-body table\s*\{[^}]*width:\s*max-content;[^}]*max-width:\s*100%;[^}]*overflow-x:\s*auto;[^}]*overflow-y:\s*hidden;[^}]*-webkit-overflow-scrolling:\s*touch;/s,
    "wide markdown tables must scroll horizontally with iOS momentum without capturing vertical overflow",
  );
  assertAbsent(
    markdownViewer,
    /onScroll=\{handleScroll\}/,
    "the reader must not use React scroll bookkeeping",
  );
  assertAbsent(
    markdownViewer,
    /--lv-read-progress/,
    "scrolling must not invalidate an inherited progress variable",
  );
  assertAbsent(
    markdownViewer,
    /scrollTimelineName: "--lv-reader-scroll"/,
    "the reader must not run a scroll-linked animation while moving",
  );
  assertPresent(
    markdownViewer,
    /Reflect\.has\(el, "onscrollend"\)/,
    "current WebKit must persist progress only after scrolling ends",
  );
  assertPresent(
    await source("reader/content.connector.tsx"),
    /useAudioTime\(active\)/,
    "an unrelated audio clock must not re-render the reader while scrolling",
  );
  const playbackSheet = await sources(
    "playback/transport.connector.tsx",
    "playback/playback-sheet.view.tsx",
    "playback/scrubber.view.tsx",
  );
  for (
    const [surface, contents] of [
      ["transport", playbackBar],
      ["playback sheet", playbackSheet],
    ] as const
  ) {
    assertPresent(
      contents,
      /onChange=\{scrub\.onChange\}\s*onChangeCommitted=\{scrub\.onChangeCommitted\}/,
      `the ${surface} scrubber must seek once on commit, not on every drag frame`,
    );
  }
  assertPresent(
    playbackSheet,
    /useAudioTime\(open\)/,
    "a closed playback sheet must not re-render on the playback clock",
  );
  assertPresent(
    nowPlayingRow,
    /useAudioTime\(shown\)/,
    "a hidden now-playing row must not re-render on the playback clock",
  );
  assertAbsent(
    await source("playback/transport.connector.tsx"),
    /export function AudiobookPlayer[\s\S]*useAudioTime\(\)/,
    "the read-along page must not re-render its sentence list on the playback clock",
  );
  assertAbsent(
    apm,
    /nativeAudioStats/,
    "APM must share pushed native network state instead of polling audio stats",
  );
  assertAbsent(
    preloadDriver,
    /nativeAudioStats/,
    "background preload must not enumerate the native audio cache on a timer",
  );
  assertAbsent(
    preloadDriver,
    /setInterval/,
    "audio synchronization must be lifecycle and Merkle-root driven",
  );
  assertAbsent(
    await source("native-audio.ts"),
    /kind: "preload"/,
    "the bridge must not expose the old unbounded resource-array command",
  );
  assertPresent(
    await source("audio/cache.ts"),
    /enqueueFetch\(job\.hash/,
    "TS persists the audio worklist before dispatch to the payload store",
  );
  assertAbsent(
    await source("audio/book-preload.ts"),
    /setInterval/,
    "book preloading wakes on completion, retry deadlines and lifecycle events",
  );
  assertPresent(
    nativeAudio,
    /hashSetQueue\.async/,
    "native hash-set rebuild and legacy export must stay off the main thread",
  );
  assertAbsent(
    nativeAudio,
    /kind == "pin"|case "pin"|case "reconcile"|case "audioStats"|case "setCap"/,
    "native must not keep LiveView-store pin/reconcile/stats commands",
  );
  assertPresent(
    nativeAudio,
    /private static let dlMaxInflight = dlSessionCount/,
    "bulk audio must keep a bounded number of real URLSession tasks",
  );
  assertPresent(
    nativeAudio,
    /let item = dlQueue\[dlQueueHead\]/,
    "bulk audio dequeue must use an O(1) cursor",
  );
  assertAbsent(
    nativeAudio,
    /dlQueue\.removeFirst\(\)/,
    "an O(n) audio queue shift per download",
  );
  assertPresent(
    nativeAudio,
    /delegateQueue\.qualityOfService = \.utility/,
    "bulk audio delegate work must not compete at interactive QoS",
  );
  assertAbsent(
    nativeAudio,
    /let cached: \[String\] = store\?\.allKeys\(\)/,
    "a full audio-key enumeration in the bridge stats response",
  );
  assertAbsent(
    nativeAudio,
    /"cached": cached/,
    "thousands of audio keys serialized through WKWebView stats",
  );
  assertPresent(
    syncPlugin,
    /"\/" \| "\/index\.html" \| "\/app" \| "\/app\/" => Some\("index\.html"\)/,
    "native release startup aliases must always resolve to the embedded SPA",
  );
});

test("focusing a text field never triggers the iOS page zoom", async () => {
  const theme = await source("settings/reader-theme.ts");
  assertPresent(
    theme,
    /MuiInputBase:[\s\S]{0,200}pointer: coarse[\s\S]{0,60}max\(16px, 1rem\)/,
    "touch text fields must stay at 16px or larger, however the app font scale is set",
  );
  assertPresent(
    theme,
    /pointer: coarse[\s\S]{0,40}"&:is\(input, textarea\)": \{ fontSize: "max\(16px, 1rem\)" \}/,
    "a Select's value display is not a text field and must follow the app font scale",
  );
  const organizer = await source("library/LibraryOrganizer.view.tsx");
  assertPresent(
    organizer,
    /component="select"[\s\S]{0,600}pointer: coarse[\s\S]{0,40}max\(16px, 1rem\)/,
    "the native directory select must stay at 16px or larger on touch devices",
  );
});

test("search highlighting stays a flat tint", async () => {
  const highlight = await sources(
    "library/card.domain.ts",
    "ui/SearchHighlight.view.tsx",
  );
  assertAbsent(
    highlight,
    /backdrop-filter|backdropFilter|mixBlendMode|filter:/,
    "search highlights inside the scrolling shelf",
  );
});
