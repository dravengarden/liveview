import { useConstructResult } from "@construct/runtime/react";
import { useAtomSet, useAtomValue } from "@effect/atom-react";
import { AsyncResult } from "effect/reactivity";
import type { ReactNode } from "react";
import { i18n } from "@/i18n/i18n.model.ts";
import type { BannerKind } from "./connection.domain.ts";
import { applyUpdate, connectionBanner } from "./connection.model.ts";
import { ConnectionView } from "./connection.view.tsx";

/** Connection loss and recovery, and the reader update that waits for a tap. */
export function ConnectionConnector(): ReactNode {
  const { t } = useAtomValue(i18n);
  const kind = useAtomValue(connectionBanner)?.kind;
  const attempt = useConstructResult(applyUpdate);
  const update = useAtomSet(applyUpdate);

  const labels: Record<BannerKind, string> = {
    down: t("shell.connectionLost"),
    reconnected: t("shell.reconnected"),
    update: AsyncResult.isFailure(attempt) && !attempt.waiting
      ? t("pwa.updateFailed")
      : t("pwa.update"),
  };
  return (
    <ConnectionView
      kind={kind}
      label={kind === undefined ? "" : labels[kind]}
      // A successful update reloads the page; stay busy until it does.
      updating={attempt.waiting || AsyncResult.isSuccess(attempt)}
      onUpdate={() => update()}
    />
  );
}
