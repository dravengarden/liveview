// Sign-in on the two surfaces that show it: a section of the settings, and a pill
// over the library while this device is signed out.

import { useConstructResult } from "@construct/runtime/react";
import { useAtomSet, useAtomValue } from "@effect/atom-react";
import { Option } from "effect";
import { AsyncResult } from "effect/reactivity";
import type { ReactNode } from "react";
import { connectionBanner } from "@/app/connection.model.ts";
import { i18n } from "@/i18n/i18n.model.ts";
import { localeDescriptor } from "@/i18n/i18n.domain.ts";
import { openPath, readerChapter } from "@/reader/reader.model.ts";
import { SettingsSectionView } from "@/settings/settings-screen.view.tsx";
import { UpdatePillView } from "@/shell/status-banner.view.tsx";
import { session, signIn, signOut } from "./account.model.ts";
import { AccountView } from "./account.view.tsx";

/** Nothing for a library without sign-in. */
export function AccountSettingsConnector(): ReactNode {
  const { t, lang } = useAtomValue(i18n);
  const state = useAtomValue(session);
  const attempt = useConstructResult(signOut);
  const toldBySession = Option.exists(
    AsyncResult.error(attempt),
    (error) => error._tag === "SignOutFailed" && error.reason === "elsewhere",
  );
  const begin = useAtomSet(signIn);
  const end = useAtomSet(signOut);
  if (state.status === "off") return null;

  const signedIn = state.status === "signed-in";
  const status = state.status === "signed-in"
    ? state.endsAt === null
      ? t("account.signedIn")
      : t("account.signedInUntil", {
        date: new Date(state.endsAt).toLocaleDateString(localeDescriptor(lang).htmlLang, {
          year: "numeric",
          month: "short",
          day: "numeric",
        }),
      })
    : state.status === "signing-in"
    ? t("account.signingIn")
    : t(state.problem === null ? "account.signedOut" : `account.${state.problem}`);
  return (
    <SettingsSectionView title={t("account.title")} spacing={0.5}>
      <AccountView
        status={status}
        hint={t(signedIn ? "account.signOutHint" : "account.offlineHint")}
        actions={signedIn
          ? [
            { label: t("account.signOut"), onPress: () => end({ everywhere: false }) },
            { label: t("account.signOutEverywhere"), onPress: () => end({ everywhere: true }) },
          ]
          : [{ label: t("account.signIn"), onPress: () => begin() }]}
        busy={state.status === "signing-in" || attempt.waiting}
        error={signedIn && !attempt.waiting && AsyncResult.isFailure(attempt) && !toldBySession
          ? t("account.signOutFailed")
          : undefined}
      />
    </SettingsSectionView>
  );
}

/** Offers to sign in where it is needed: not over a chapter that opened without. A
 *  waiting update takes the same place, and goes first: it may be what this device
 *  lacks. */
export function AccountPromptConnector(): ReactNode {
  const { t } = useAtomValue(i18n);
  const state = useAtomValue(session);
  const updating = useAtomValue(connectionBanner, (banner) => banner?.kind === "update");
  const onShelf = useAtomValue(openPath, (path) => path === null);
  const nothingToRead = useAtomValue(readerChapter, ({ content }) => content === null);
  const begin = useAtomSet(signIn);
  if (updating || !(onShelf || nothingToRead) || state.status === "off" || state.status === "signed-in") return null;
  const label = state.status === "signing-in"
    ? t("account.signingIn")
    : `${t(state.problem === null ? "account.signedOut" : `account.${state.problem}`)} · ${
      t("account.signIn")
    }`;
  return (
    <UpdatePillView
      label={label}
      busy={state.status === "signing-in"}
      bottomOffset="var(--lv-dock-max-h, 0px)"
      onPress={() => begin()}
    />
  );
}
