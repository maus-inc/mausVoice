import { describe, expect, it as test } from "vitest";
import de from "../../i18n/locales/de.json";
import en from "../../i18n/locales/en.json";
import es from "../../i18n/locales/es.json";
import fr from "../../i18n/locales/fr.json";
import italian from "../../i18n/locales/it.json";
import ko from "../../i18n/locales/ko.json";
import ptBR from "../../i18n/locales/pt-BR.json";
import pt from "../../i18n/locales/pt.json";
import zhCN from "../../i18n/locales/zh-CN.json";
import zhTW from "../../i18n/locales/zh-TW.json";
import { customStreamingEditorMessages } from "./CustomStreamingConfigEditor.messages";

const catalogs: Record<string, Record<string, string>> = {
  de,
  en: en as Record<string, string>,
  es,
  fr,
  it: italian,
  ko,
  pt,
  "pt-BR": ptBR,
  "zh-CN": zhCN,
  "zh-TW": zhTW,
};

describe("custom streaming editor translations", () => {
  test("has a translated catalog entry for every extracted editor message", () => {
    for (const message of Object.values(customStreamingEditorMessages)) {
      expect(message.id).toBeTruthy();
      const id = message.id!;
      expect(catalogs.en[id], `English catalog entry for ${id}`).toBe(
        message.defaultMessage,
      );

      for (const [locale, catalog] of Object.entries(catalogs)) {
        expect(catalog[id], `${locale} catalog entry for ${id}`).toBeTruthy();
        if (locale !== "en") {
          expect(catalog[id], `${locale} translation for ${id}`).not.toBe(
            catalogs.en[id],
          );
        }
      }
    }
  });
});
