import { canvas, frame, section } from "@construct/core/canvas";
import {
  Empty,
  LongText,
  Prompt,
  PromptCancelled,
  PromptDenied,
  PromptElsewhere,
  PromptEnded,
  PromptLongText,
  PromptOffline,
  PromptSigningIn,
  PromptWhileReading,
  Settings,
  SignOutFails,
} from "./account.stories.tsx";

export default canvas({
  title: "Account",
  sections: [
    section("Settings", [
      frame("Signed in", Settings, { device: "iphone18Pro" }),
      frame("Signed in, dark", Settings, { device: "iphone18Pro", theme: "dark" }),
      frame("Signed in, 中文", Settings, { device: "iphone18Pro", fixture: "chinese" }),
      frame("Signed in, desktop", Settings, { device: "desktop-1280" }),
      frame("Signed out", Settings, { device: "iphone18Pro", fixture: "signed-out" }),
      frame("Other devices still signed in", Settings, { device: "iphone18Pro", fixture: "elsewhere" }),
      frame("Signing in", Settings, { device: "iphone18Pro", fixture: "signing-in" }),
      frame("Sign out not possible", SignOutFails, { device: "iphone18Pro" }),
      frame("Sign-in off", Empty, { device: "iphone18Pro" }),
      frame("Long text", LongText, { device: "iphone18Pro" }),
    ]),
    section("Prompt", [
      frame("Signed out", Prompt, { device: "iphone18Pro" }),
      frame("Signed out, desktop", Prompt, { device: "desktop-1280" }),
      frame("Signing in", PromptSigningIn, { device: "iphone18Pro" }),
      frame("Session ended", PromptEnded, { device: "iphone18Pro" }),
      frame("Other devices still signed in", PromptElsewhere, { device: "iphone18Pro" }),
      frame("Cancelled", PromptCancelled, { device: "iphone18Pro" }),
      frame("Denied", PromptDenied, { device: "iphone18Pro" }),
      frame("No connection", PromptOffline, { device: "iphone18Pro" }),
      frame("While reading", PromptWhileReading, { device: "iphone18Pro" }),
      frame("Long text", PromptLongText, { device: "iphone18Pro" }),
    ]),
  ],
});
