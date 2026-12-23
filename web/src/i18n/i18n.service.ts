import { Context } from "effect";
import type { ReadableStore } from "@/_store/store.domain.ts";
import type { Language, Messages } from "./i18n.domain.ts";

/** The UI language of this device and the text of every language. */
export class I18n extends Context.Service<I18n, {
  readonly messages: Messages;
  readonly language: ReadableStore<Language>;
  /** Apply a language now and remember it as this device's explicit choice. */
  readonly setLanguage: (language: Language) => void;
}>()("liveview/I18n") {}

export type I18nServices = I18n;
