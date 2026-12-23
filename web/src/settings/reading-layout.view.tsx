import type { ReactNode } from "react";
import { SelectSettingView, type SelectSettingViewProps } from "./select-setting.view.tsx";

export interface ReadingLayoutViewProps {
  /** A multiplier on the app's text; fixed-size chrome stays put. */
  readonly fontSize: SelectSettingViewProps;
  /** Side padding of the reading column; unlike a maximum width it also works
   *  on a phone. */
  readonly margin: SelectSettingViewProps;
  readonly lineHeight: SelectSettingViewProps;
}

export function ReadingLayoutView(
  { fontSize, margin, lineHeight }: ReadingLayoutViewProps,
): ReactNode {
  return (
    <>
      <SelectSettingView {...fontSize} />
      <SelectSettingView {...margin} />
      <SelectSettingView {...lineHeight} />
    </>
  );
}
