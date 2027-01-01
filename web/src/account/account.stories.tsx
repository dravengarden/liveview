import { type ClosedFixture, composeFixtures, mergeFixtures, scene, scriptPlay, step } from "@construct/core";
import type { StoryContext } from "@construct/react/story";
import { Connected } from "@/app/connection.fixtures.ts";
import { Verbose } from "@/i18n/i18n.fixtures.ts";
import { BookOpen, OnShelf } from "@/reader/reader.fixtures.ts";
import { Shelved, UnknownLibrary } from "@/library/library.fixtures.ts";
import preview from "../../.construct/preview.tsx";
import {
  AccountPromptConnector,
  AccountSettingsConnector,
  SignInGateConnector,
} from "./account.connector.tsx";
import {
  problems,
  SignedIn,
  SignedOut,
  SigningIn,
  SignInOff,
  SignOutUnreachable,
} from "./account.fixtures.ts";

const meta = preview.meta({ title: "Account", component: AccountSettingsConnector });
export default meta;

const prompt = (...parts: readonly ClosedFixture[]) =>
  composeFixtures([Connected, OnShelf, Shelved, ...parts]);

export const Settings = meta.story({
  ...scene({
    fixtureName: "signed-in",
    fixtures: SignedIn,
    alternatives: { "signed-out": { layer: SignedOut }, "signing-in": { layer: SigningIn } },
    failures: problems,
  }),
});
export const Empty = meta.story({
  ...scene({ fixtureName: "sign-in-off", fixtures: SignInOff }),
  tags: ["scene", "renders-nothing"],
});
/** The server could not be told; the session goes on, and the page says so. */
export const SignOutFails = meta.story({
  ...scene({ fixtureName: "sign-out-unreachable", fixtures: SignOutUnreachable }),
  play: scriptPlay<StoryContext>(
    step("tap sign out", async ({ canvas, userEvent }) => {
      await userEvent.click(canvas.getByRole("button", { name: "Sign out" }));
      await canvas.findByRole("alert");
    }),
  ),
});
export const LongText = meta.story({
  ...scene({ fixtureName: "verbose-account", fixtures: mergeFixtures(SignedIn, Verbose) }),
});

export const Prompt = meta.story({
  render: () => <AccountPromptConnector />,
  ...scene({ fixtureName: "prompt", fixtures: prompt(SignedOut) }),
});
export const PromptSigningIn = meta.story({
  render: () => <AccountPromptConnector />,
  ...scene({ fixtureName: "prompt-signing-in", fixtures: prompt(SigningIn) }),
});
export const PromptEnded = meta.story({
  render: () => <AccountPromptConnector />,
  ...scene({ fixtureName: "prompt-ended", fixtures: prompt(problems.ended) }),
});
/** Signing out everywhere came too late to reach the other devices. */
export const PromptElsewhere = meta.story({
  render: () => <AccountPromptConnector />,
  ...scene({ fixtureName: "prompt-elsewhere", fixtures: prompt(problems.elsewhere) }),
});
export const PromptCancelled = meta.story({
  render: () => <AccountPromptConnector />,
  ...scene({ fixtureName: "prompt-cancelled", fixtures: prompt(problems.cancelled) }),
});
export const PromptDenied = meta.story({
  render: () => <AccountPromptConnector />,
  ...scene({ fixtureName: "prompt-denied", fixtures: prompt(problems.denied) }),
});
export const PromptOffline = meta.story({
  render: () => <AccountPromptConnector />,
  ...scene({ fixtureName: "prompt-offline", fixtures: prompt(problems.network) }),
});
export const PromptLongText = meta.story({
  render: () => <AccountPromptConnector />,
  ...scene({
    fixtureName: "prompt-verbose",
    fixtures: prompt(problems.refused, Verbose),
  }),
});
/** A downloaded chapter opened: reading goes on undisturbed. */
export const PromptWhileReading = meta.story({
  render: () => <AccountPromptConnector />,
  ...scene({ fixtureName: "prompt-reading", fixtures: prompt(problems.ended, BookOpen) }),
  tags: ["scene", "renders-nothing"],
});

/** What a visitor sees before this device has any book. */
const page = (...parts: readonly ClosedFixture[]) => composeFixtures([UnknownLibrary, ...parts]);

export const Page = meta.story({
  render: () => <SignInGateConnector>{null}</SignInGateConnector>,
  ...scene({ fixtureName: "page", fixtures: page(SignedOut) }),
});
export const PageSigningIn = meta.story({
  render: () => <SignInGateConnector>{null}</SignInGateConnector>,
  ...scene({ fixtureName: "page-signing-in", fixtures: page(SigningIn) }),
});
export const PageExpired = meta.story({
  render: () => <SignInGateConnector>{null}</SignInGateConnector>,
  ...scene({ fixtureName: "page-expired", fixtures: page(problems.expired) }),
});
export const PageLongText = meta.story({
  render: () => <SignInGateConnector>{null}</SignInGateConnector>,
  ...scene({ fixtureName: "page-verbose", fixtures: page(problems.refused, Verbose) }),
});
/** Books on this device are never hidden behind a sign-in. */
export const PageWithBooks = meta.story({
  render: () => <SignInGateConnector>{null}</SignInGateConnector>,
  ...scene({ fixtureName: "page-with-books", fixtures: composeFixtures([Shelved, SignedOut]) }),
  tags: ["scene", "renders-nothing"],
});
