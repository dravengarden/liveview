import { useAtom, useAtomMount, useAtomValue } from "@effect/atom-react";
import type { ReactNode } from "react";
import { i18n } from "@/i18n/i18n.model.ts";
import { keyboard, shortcutGroups, shortcutsOpen } from "./shortcuts.model.ts";
import { ShortcutsDialog } from "./ShortcutsDialog.view.tsx";

/** The desktop keyboard shortcuts and their cheat-sheet, opened with `?`. */
export function ShortcutsConnector(): ReactNode {
  useAtomMount(keyboard);
  const { t } = useAtomValue(i18n);
  const [open, setOpen] = useAtom(shortcutsOpen);
  const groups = useAtomValue(shortcutGroups).map(({ group, shortcuts }) => ({
    title: t(`shortcut.group.${group}`),
    rows: shortcuts.map(({ id, keys }) => ({ label: t(`shortcut.${id}`), keys })),
  }));
  return (
    <ShortcutsDialog
      open={open}
      title={t("shortcut.title")}
      groups={groups}
      onClose={() => setOpen(false)}
    />
  );
}
