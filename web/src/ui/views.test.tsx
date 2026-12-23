import assert from "node:assert/strict";
import { test } from "bun:test";
import type { ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { BrandMark } from "./BrandMark.view.tsx";
import { ChapterPagerView } from "./ChapterPager.view.tsx";
import { CoverTileView, ShelfCardArtworkView } from "./CoverTile.view.tsx";
import { ProgressFilament } from "./ProgressFilament.view.tsx";
import { ScrollToTopButtonView } from "./ScrollToTopButton.view.tsx";
import { SearchFieldView } from "./SearchField.view.tsx";
import { SearchHighlight } from "./SearchHighlight.view.tsx";
import { SegmentedPill } from "./SegmentedPill.view.tsx";
import { SelectChip, SelectChipValue, SleepTimerValue } from "./SelectChip.view.tsx";
import { SettingRow } from "./SettingRow.view.tsx";
import { ShelfCardView } from "./ShelfCard.view.tsx";
import { Forward15Icon, Replay15Icon } from "./Skip15Icons.view.tsx";

const noop = (): void => {};
/** Static markup without emotion's inline style tags. */
const render = (element: ReactElement): string =>
  renderToStaticMarkup(element).replace(/<style[^>]*>.*?<\/style>/gs, "");
/** Visible text only. */
const text = (element: ReactElement): string =>
  render(element).replace(/<[^>]*>/g, "");
const has = (html: string, part: string): void =>
  assert.ok(html.includes(part), `missing ${part} in ${html}`);
const lacks = (html: string, part: string): void =>
  assert.ok(!html.includes(part), `unexpected ${part} in ${html}`);
const count = (html: string, pattern: RegExp): number =>
  html.match(pattern)?.length ?? 0;

test("SegmentedPill renders one button per option and slides to the active one", () => {
  const options = [{ value: "a", label: "A" }, { value: "b", label: "B" }];
  const html = renderToStaticMarkup(
    <SegmentedPill value="b" options={options} onChange={noop} />,
  );
  assert.equal(count(html, /<button/g), 2);
  has(html, "translateX(100%)");
});

test("skip glyphs are labelled 15 and mirror each other", () => {
  assert.equal(text(<Replay15Icon />), "15");
  lacks(render(<Replay15Icon />), "scale(-1 1)");
  has(render(<Forward15Icon />), "scale(-1 1)");
});

test("BrandMark is decorative and drops its palette in monochrome", () => {
  has(render(<BrandMark />), 'aria-hidden="true"');
  has(render(<BrandMark />), "linearGradient");
  const mono = render(<BrandMark monochrome width={20} />);
  lacks(mono, "--lv-brand");
  has(mono, 'width="20"');
});

test("SearchHighlight marks only the matched runs", () => {
  const html = render(
    <SearchHighlight segments={[{ text: "a ", mark: false }, { text: "hit", mark: true }]} />,
  );
  assert.match(html, /^a <mark[^>]*>hit<\/mark>$/);
});

test("SearchField names its controls and offers keyboard dismissal only while editing", () => {
  const field = (editing: boolean, query: string): string =>
    render(
      <SearchFieldView
        inputRef={{ current: null }}
        query={query}
        editing={editing}
        labels={{ search: "Find", clear: "Clear", hideKeyboard: "Hide" }}
        onQuery={noop}
        onFocusChange={noop}
        onEscape={noop}
        onDismiss={noop}
      />,
    );
  const idle = field(false, "");
  has(idle, 'aria-label="Find"');
  lacks(idle, "data-lv-search-clear");
  has(field(false, "q"), 'aria-label="Clear"');
  lacks(field(false, "q"), "data-lv-search-dismiss");
  has(field(true, ""), 'aria-label="Hide"');
});

test("SettingRow shows label, hint and control in both densities", () => {
  for (const density of ["roomy", "tight"] as const) {
    assert.equal(text(<SettingRow density={density} label="L" hint="H" control={<b>C</b>} />), "LHC");
  }
});

test("SelectChip shows its display and names the combobox", () => {
  const html = render(
    <SelectChip
      ariaLabel="Speed"
      value={2}
      options={[{ value: 1, label: "1×" }, { value: 2, label: "2×" }]}
      onChange={noop}
      display={<SelectChipValue text="now 2×" />}
    />,
  );
  has(html, 'role="combobox"');
  has(html, 'aria-label="Speed"');
  has(html, "now 2×");
});

test("SleepTimerValue shows the remaining time only when armed", () => {
  assert.equal(text(<SleepTimerValue remaining={null} />), "");
  assert.equal(text(<SleepTimerValue remaining="1h15m" />), "1h15m");
});

test("ProgressFilament reports its position and never overflows", () => {
  const html = renderToStaticMarkup(
    <ProgressFilament position={90} duration={60} valueText="1:30 / 1:00" />,
  );
  has(html, 'role="progressbar"');
  has(html, 'aria-valuetext="1:30 / 1:00"');
  has(html, "width:100%");
  has(renderToStaticMarkup(<ProgressFilament position={5} duration={0} valueText="" />), "width:0%");
});

test("cover views paint the hue and take the resolved URL", () => {
  const tile = renderToStaticMarkup(
    <CoverTileView src="/cover" hue={350} size={36} onImageError={noop} />,
  );
  has(tile, 'src="/cover"');
  has(tile, "linear-gradient(135deg, hsl(350 52% 52%), hsl(28 48% 42%))");
  const card = renderToStaticMarkup(
    <ShelfCardArtworkView src="/wide" hue={10} onImageError={noop} />,
  );
  has(card, 'loading="lazy"');
  has(card, 'src="/wide"');
});

test("ChapterPager keeps an empty slot for a missing end and hides without neighbours", () => {
  const labels = { prevLabel: "Previous", nextLabel: "Next", onNavigate: noop };
  const html = render(<ChapterPagerView {...labels} next={{ path: "b", label: "Two" }} />);
  assert.equal(count(html, /<button/g), 1);
  assert.equal(html.replace(/<[^>]*>/g, ""), "NextTwo");
  assert.equal(render(<ChapterPagerView {...labels} />), "");
});

test("ScrollToTopButton is named and hidden until shown", () => {
  const button = (shown: boolean): string =>
    render(<ScrollToTopButtonView shown={shown} label="Top" bottomLift="4px" onPress={noop} />);
  has(button(true), 'aria-label="Top"');
  has(button(false), "visibility:hidden");
  lacks(button(true), "visibility:hidden");
});

test("ShelfCard renders the lines and rendition actions it is given", () => {
  const plain = (value: string) => [{ text: value, mark: false }];
  const base = {
    slug: "s",
    title: plain("Title"),
    byline: [plain("Folder"), plain("Author")],
    resumeOnly: false,
    unavailableOffline: false,
    onOpen: noop,
  };
  assert.equal(text(<ShelfCardView {...base} />), "TitleFolder · Author");
  const full = render(
    <ShelfCardView
      {...base}
      unavailableOffline
      resumeLine="Continue"
      note={{ segments: plain("Note"), accent: true }}
      generatingLabel="Generating"
      textAction={{ label: "Read", onPress: noop }}
      audioAction={{ label: "Listen", onPress: noop }}
    />,
  );
  has(full, 'data-lv-book="s"');
  has(full, "data-lv-offline-unavailable");
  has(full, 'aria-label="Read"');
  has(full, 'aria-label="Listen"');
  assert.equal(full.replace(/<[^>]*>/g, ""), "TitleFolder · AuthorContinueNoteGenerating");
});
