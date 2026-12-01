#!/usr/bin/env node
// Writes the Appearance "Pill loading indicator" storyboards: one per locale and
// colour scheme, so the recording shows the dropdown as a person in that language
// sees it. Run from the repository root:
//
//   node scripts/verify/pill-picker-storyboards.mjs
//
// Selectors use the `data-setting-select` and `data-option-id` hooks, never the
// translated aria-labels, so the same flow drives every locale. Captions take the
// app's own translated terms from the locale file, so a caption reads with the
// same words as the control it names.
import { readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(fileURLToPath(new URL("../..", import.meta.url)));
const LOCALES_DIR = join(ROOT, "apps/desktop/src/i18n/locales");
const OUT_DIR = join(ROOT, "docs/visual-verification/storyboards");

const LOCALES = [
  "en",
  "es",
  "fr",
  "de",
  "pt",
  "pt-BR",
  "it",
  "zh-TW",
  "zh-CN",
  "ko",
];
const SCHEMES = ["light", "dark"];

// The only words the storyboard writes itself. Each is short and names the step.
const OPEN_CAPTION = {
  en: "Menu open: five options, each with its live preview",
  es: "Menú abierto: cinco opciones con vista previa",
  fr: "Menu ouvert : cinq options avec aperçu",
  de: "Menü geöffnet: fünf Optionen mit Vorschau",
  pt: "Menu aberto: cinco opções com pré-visualização",
  "pt-BR": "Menu aberto: cinco opções com prévia",
  it: "Menu aperto: cinque opzioni con anteprima",
  "zh-TW": "展開選單：五個選項與即時預覽",
  "zh-CN": "展开菜单：五个选项及实时预览",
  ko: "메뉴 열림: 실시간 미리보기가 있는 옵션 5개",
};

const readMessages = (locale) =>
  JSON.parse(readFileSync(join(LOCALES_DIR, `${locale}.json`), "utf8"));

const storyboard = (locale, scheme, messages) => {
  const closed = `${messages.appearance} · ${messages.pill_loading_indicator}`;
  const highlight = `${messages.moving_line}`;
  return {
    url: "http://127.0.0.1:1420/dashboard/settings/appearance?previewPopup=hidden",
    viewport: { width: 1152, height: 720 },
    deviceScaleFactor: 1,
    fps: 30,
    captureFps: 60,
    settleMs: 900,
    tailMs: 900,
    name: `desktop-pill-loading-picker-${scheme}-${locale}`,
    description: `Appearance settings, Pill loading indicator dropdown, ${scheme} mode, ${locale}: closed, open with five live previews, then the widest label highlighted.`,
    colorScheme: scheme,
    locale,
    steps: [
      { action: "badge", text: "pill-loading-picker" },
      { action: "subtitle", text: closed },
      { action: "wait", ms: 900 },
      { action: "dismiss" },
      {
        action: "move",
        selector: '[data-setting-select="pill_loading_indicator"]',
        ms: 500,
      },
      { action: "screenshot", label: `${scheme}-closed` },
      {
        action: "click",
        selector: '[data-setting-select="pill_loading_indicator"]',
        ms: 400,
      },
      { action: "wait", ms: 700 },
      { action: "subtitle", text: OPEN_CAPTION[locale] },
      { action: "screenshot", label: `${scheme}-menu-open` },
      {
        action: "move",
        selector: '[role="option"][data-option-id="line-only"]',
        ms: 400,
      },
      { action: "wait", ms: 400 },
      { action: "subtitle", text: highlight },
      { action: "screenshot", label: `${scheme}-line-only-highlighted` },
    ],
  };
};

// Replace the two English-only storyboards this generator supersedes.
for (const file of readdirSync(OUT_DIR)) {
  if (/^desktop-pill-loading-picker-(light|dark)\.json$/.test(file)) {
    rmSync(join(OUT_DIR, file));
  }
}

for (const locale of LOCALES) {
  const messages = readMessages(locale);
  for (const scheme of SCHEMES) {
    const file = join(
      OUT_DIR,
      `desktop-pill-loading-picker-${scheme}-${locale}.json`,
    );
    writeFileSync(
      file,
      `${JSON.stringify(storyboard(locale, scheme, messages), null, 2)}\n`,
    );
  }
}
console.log(
  `wrote ${LOCALES.length * SCHEMES.length} storyboards to ${OUT_DIR}`,
);
