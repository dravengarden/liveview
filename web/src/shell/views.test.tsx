import assert from "node:assert/strict";
import { test } from "bun:test";
import type { ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { BottomDockView } from "./bottom-dock.view.tsx";
import {
  FloatingActionIsland,
  MobileSheetActionGroup,
  MobileSheetDismissView,
  SheetBodyView,
  SheetDialogView,
  SheetFooterView,
  SheetHeaderView,
} from "./bottom-sheet.view.tsx";
import { DetentSheetView, type DetentSheetViewProps } from "./detent-sheet.view.tsx";
import { ImageLightboxView, type ImageLightboxViewProps } from "./image-lightbox.view.tsx";
import { MobileNavigationDrawerView } from "./mobile-navigation.view.tsx";
import {
  NativeReleaseUpdateView,
  type NativeReleaseUpdateViewProps,
} from "./native-release-update.view.tsx";
import { NavShellBarView, NavShellView, type NavShellViewProps } from "./nav-shell.view.tsx";
import { SettingsBodyView, SettingsGearView, ThemeModeControlView } from "./settings-sheet.view.tsx";
import { StatusBannerView, UpdatePillView } from "./status-banner.view.tsx";
import { TemporaryNavView } from "./temporary-nav.view.tsx";

const noop = (): void => {};
/** Static markup without emotion's inline style tags. */
const render = (element: ReactElement): string =>
  renderToStaticMarkup(element).replace(/<style[^>]*>.*?<\/style>/gs, "");
const has = (html: string, part: string): void =>
  assert.ok(html.includes(part), `missing ${part} in ${html}`);
const lacks = (html: string, part: string): void =>
  assert.ok(!html.includes(part), `unexpected ${part} in ${html}`);
const count = (html: string, pattern: RegExp): number =>
  html.match(pattern)?.length ?? 0;
/** Root props of a View whose MUI Modal portals away and so renders nothing on
 *  the server. */
// oxlint-disable-next-line typescript/no-explicit-any
const rootProps = (element: unknown): any => (element as ReactElement).props;

test("BottomDock stacks strip, accessory and bar in order", () => {
  const html = render(
    <BottomDockView dockRef={null} stripRef={null} accessoryRef={null} lift="0px" bar={<i>bar</i>} />,
  );
  assert.match(html, /data-lv-dock="true".*="strip".*="accessory".*<i>bar<\/i>/s);
});

test("sheet action islands keep hidden slots mounted but inert", () => {
  const html = render(
    <MobileSheetActionGroup
      actions={[
        { key: "a", label: "Apply", icon: "a", onPress: noop },
        { key: "b", label: "Undo", icon: "b", onPress: noop, visible: false },
      ]}
    />,
  );
  assert.equal(count(html, /<button/g), 2);
  assert.equal(count(html, /aria-hidden="true"/g), 1);
  assert.match(html, /tabindex="-1"[^>]*aria-label="Undo"/i);
  has(render(<MobileSheetDismissView onClose={noop} label="Shut" />), 'aria-label="Shut"');
  has(render(<FloatingActionIsland tone="dark">x</FloatingActionIsland>), ">x<");
});

test("sheet header, footer and body render only the controls they are given", () => {
  lacks(render(<SheetHeaderView title="T" onClose={noop} />), "<button");
  has(render(<SheetHeaderView title="T" closeLabel="Shut" onClose={noop} />), 'aria-label="Shut"');
  lacks(render(<SheetHeaderView closeLabel="Shut" onClose={noop} />), "<button");
  lacks(render(<SheetFooterView actions={<b>ok</b>} onClose={noop} />), "<button");
  has(render(<SheetFooterView dismissLabel="Shut" onClose={noop} />), 'aria-label="Shut"');
  has(render(<SheetBodyView>body</SheetBodyView>), ">body<");
});

test("modal Views pass open state and close handler to their dialog", () => {
  const dialog = rootProps(
    SheetDialogView({ open: true, onClose: noop, wide: true, keepMounted: true, children: "x" }),
  );
  assert.deepEqual([dialog.open, dialog.keepMounted, dialog.onClose], [true, true, noop]);
  const drawer = rootProps(MobileNavigationDrawerView({ open: false, onClose: noop, children: "x" }));
  assert.deepEqual([drawer.anchor, drawer.open, drawer.onClose], ["top", false, noop]);
});

test("NativeReleaseUpdate cannot be dismissed when mandatory, nor by the backdrop", () => {
  let dismissed = 0;
  const base: NativeReleaseUpdateViewProps = {
    currentVersion: "1",
    latestVersion: "2",
    mandatory: false,
    openError: false,
    labels: { title: "New", mandatory: "Must", storeHint: "Hint", openFailed: "Oops", later: "Later", open: "Open" },
    onDismiss: () => dismissed += 1,
    onOpen: noop,
  };
  const optional = rootProps(NativeReleaseUpdateView(base));
  optional.onClose({}, "backdropClick");
  assert.equal(dismissed, 0);
  optional.onClose({}, "escapeKeyDown");
  assert.equal(dismissed, 1);
  const mandatory = rootProps(NativeReleaseUpdateView({ ...base, mandatory: true }));
  mandatory.onClose({}, "escapeKeyDown");
  assert.equal(dismissed, 1);
  assert.equal(mandatory.disableEscapeKeyDown, true);
  // The dialog's content is plain markup and renders without the portal.
  const content = render(<>{mandatory.children}</>);
  has(content, "Must");
  lacks(content, "Later");
  has(render(<>{optional.children}</>), "Later");
});

test("DetentSheet is a named dialog that stays inert while retained", () => {
  const base: DetentSheetViewProps = {
    sheetRef: null,
    scrimRef: null,
    open: true,
    keepMounted: false,
    level: 0,
    ariaLabel: "Sheet",
    anchor: "bottom",
    cover: false,
    frosted: false,
    header: <i>head</i>,
    footer: <i>foot</i>,
    footerOverlay: false,
    children: <i>body</i>,
    onDismiss: noop,
    onPointerDown: noop,
    onPointerMove: noop,
    onPointerUp: noop,
    onPointerCancel: noop,
    onTransitionEnd: noop,
  };
  const bottom = render(<DetentSheetView {...base} />);
  assert.match(bottom, /role="dialog" aria-modal="true" aria-label="Sheet"/);
  assert.match(bottom, /head.*body.*foot/s);
  const top = render(<DetentSheetView {...base} anchor="top" />);
  assert.match(top, /body.*head/s);
  lacks(top, "foot");
  lacks(render(<DetentSheetView {...base} keepMounted />), "inert");
  assert.match(render(<DetentSheetView {...base} keepMounted open={false} />), /^<div[^>]*inert=""/);
  // Stacked sheets rise by level.
  has(renderToStaticMarkup(<DetentSheetView {...base} level={2} />), "z-index:1255");
});

test("settings Views name the gear and mark the chosen theme", () => {
  has(render(<SettingsGearView title="Prefs" onOpen={noop} />), 'aria-label="Prefs"');
  has(render(<SettingsBodyView>rows</SettingsBodyView>), ">rows<");
  const html = render(
    <ThemeModeControlView
      heading="Theme"
      labels={{ system: "Auto", light: "Day", dark: "Night" }}
      value="dark"
      onChange={noop}
    />,
  );
  assert.equal(count(html, /aria-pressed="true"/g), 1);
  assert.match(html, /aria-pressed="true"[^>]*value="dark"|value="dark"[^>]*aria-pressed="true"/);
});

test("StatusBanner shows a line or an action, and its failure", () => {
  const down = render(<StatusBannerView kind="down" label="Offline" offlineCapable={false} />);
  has(down, 'role="status"');
  has(down, "<span>Offline</span>");
  has(down, 'role="progressbar"');
  lacks(render(<StatusBannerView kind="down" label="Offline" offlineCapable />), 'role="progressbar"');
  const update = render(
    <StatusBannerView
      kind="update"
      label="line"
      offlineCapable
      action={{ label: "Update", busy: true, onPress: noop }}
      error="Failed"
    />,
  );
  lacks(update, "<span>line</span>");
  assert.match(update, /<button[^>]*disabled=""/);
  has(update, '<span role="alert">Failed</span>');
  has(render(<UpdatePillView label="Update" busy={false} bottomOffset="1px" onPress={noop} />), "Update</button>");
});

test("ImageLightbox shows gallery controls only for a gallery and inverts only fixed-colour art", () => {
  const base: ImageLightboxViewProps = {
    overlayRef: null,
    imgRef: null,
    image: { src: "/a.png", alt: "Figure" },
    index: 0,
    count: 2,
    canPrev: false,
    canNext: true,
    plate: true,
    darkMode: true,
    labels: { imagePreview: "Preview", previousImage: "Prev", nextImage: "Next", zoomIn: "In", zoomOut: "Out", close: "Shut" },
    onPointerDown: noop,
    onPointerMove: noop,
    onPointerEnd: noop,
    onPointerCancel: noop,
    onImageLoad: noop,
    zoomBy: noop,
    goPrev: noop,
    goNext: noop,
    onClose: noop,
  };
  const gallery = render(<ImageLightboxView {...base} />);
  has(gallery, 'role="dialog" aria-modal="true" aria-label="Preview"');
  has(gallery, "1 / 2");
  assert.match(gallery, /<button[^>]*disabled=""[^>]*aria-label="Prev"/);
  has(gallery, "invert(0.9)");
  const single = render(
    <ImageLightboxView {...base} count={1} image={{ src: "/a.svg", alt: "", themed: true }} />,
  );
  lacks(single, 'aria-label="Next"');
  lacks(single, "invert(");
});

test("TemporaryNav names its controls in both presentations", () => {
  const nav = (spatial: boolean, backLabel?: string): string =>
    render(
      <TemporaryNavView
        title="Contents"
        backLabel={backLabel}
        onBack={noop}
        onClose={noop}
        spatial={spatial}
        labels={{ back: "Back", closeNavigation: "Close nav" }}
      >
        <i>body</i>
      </TemporaryNavView>,
    );
  has(nav(true), "data-temporary-nav-actions");
  has(nav(true), 'aria-label="Back"');
  has(nav(true, "Shelf"), 'aria-label="Shelf"');
  has(nav(false), "data-temporary-nav-header");
  for (const html of [nav(true), nav(false)]) has(html, 'aria-label="Close nav"');
});

test("NavShell bar shows back and navigation actions only on desktop", () => {
  const bar = (isMobile: boolean): string =>
    render(
      <NavShellBarView
        barRef={null}
        title="Doc"
        bottom={false}
        isMobile={isMobile}
        sidebarShown={!isMobile}
        toggleLabel="Toggle"
        onToggle={noop}
        backLabel="Shelf"
        onBack={noop}
        actions={<i>act</i>}
        navigationActions={<i>gear</i>}
      />,
    );
  assert.match(bar(false), /^<header/);
  has(bar(false), 'aria-label="Toggle"');
  assert.match(bar(false), /Shelf.*Doc.*act.*gear/s);
  lacks(bar(true), "Shelf");
  lacks(bar(true), "gear");
});

test("NavShell keeps a closed spatial drawer inert and out of the tab order", () => {
  const base: NavShellViewProps = {
    rootRef: null,
    surfaceRef: null,
    drawerRef: null,
    maskRef: null,
    backdropRef: null,
    spatial: true,
    mobileOpen: false,
    sidebarShown: false,
    navWidth: 280,
    navigationLabel: "Contents",
    closeLabel: "Close nav",
    navBody: <i>desktop nav</i>,
    temporaryNavBody: <i>touch nav</i>,
    mobileNavigation: null,
    topBar: <i>top bar</i>,
    spatialAccessory: <i>player</i>,
    onClose: noop,
    children: <i>content</i>,
  };
  const closed = render(<NavShellView {...base} />);
  assert.match(closed, /role="navigation" aria-label="Contents" aria-hidden="true" inert=""/);
  assert.match(closed, /touch nav.*top bar.*content.*player/s);
  lacks(closed, "desktop nav");
  const open = render(<NavShellView {...base} mobileOpen />);
  lacks(open, "inert");
  assert.match(open, /role="button"[^>]*tabindex="0"[^>]*aria-label="Close nav"/i);
  const desktop = render(<NavShellView {...base} spatial={false} sidebarShown />);
  has(desktop, "desktop nav");
  lacks(desktop, "touch nav");
  lacks(desktop, "player");
});
