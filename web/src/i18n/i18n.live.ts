import { Layer } from "effect";
import { deviceLanguage } from "./device-language.ts";
import { I18n } from "./i18n.service.ts";

export const I18nLive = Layer.sync(I18n, deviceLanguage);
