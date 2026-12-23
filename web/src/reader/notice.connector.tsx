import { useAtom, useAtomValue } from "@effect/atom-react";
import type { ReactNode } from "react";
import { i18n } from "@/i18n/i18n.model.ts";
import { NoticeView } from "./notice.view.tsx";
import { notice } from "./reader.model.ts";

/** What the reader has to be told in passing. */
export function NoticeConnector(): ReactNode {
  const { t } = useAtomValue(i18n);
  const [current, setCurrent] = useAtom(notice);
  return (
    <NoticeView
      text={current && (current.kind === "synced" ? current.text : t("audiobook.empty"))}
      onDismiss={() => setCurrent(null)}
    />
  );
}
