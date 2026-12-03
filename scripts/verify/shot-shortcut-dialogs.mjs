// Captures the shortcut configuration dialogs (issue #438) in both themes and
// at the window sizes the app allows, against the catalogue harness on 5193.
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { createReportDirectory } from "./browser-config.mjs";
import { launch, newPage, sleep, waitForTruthy } from "./cdp.mjs";

const OUT = createReportDirectory();
const BASE =
  process.env.HARNESS_URL ||
  "http://127.0.0.1:5193/verify-harness/shortcut-dialogs.html";

const SIZES = (process.env.DIALOG_VIEWPORTS || "1280x900,800x600,360x740")
  .split(",")
  .map((entry) => {
    const [width, height] = entry.trim().split("x").map(Number);
    return { width, height };
  });

const CASES = (
  process.env.DIALOG_CASES ||
  "shortcuts:populated,shortcuts:conflict,shortcuts:defaults,styles:populated,styles:conflict,styles:empty,language:populated,language:conflict"
)
  .split(",")
  .map((entry) => {
    const [dialog, scenario] = entry.trim().split(":");
    return { dialog, scenario };
  });
const browser = await launch();
const page = await newPage(browser.port);
const captured = [];

for (const { dialog, scenario } of CASES) {
  for (const theme of ["light", "dark"]) {
    for (const { width, height } of SIZES) {
      await page.setViewport(width, height, 2);
      await page.goto(
        `${BASE}?dialog=${dialog}&scenario=${scenario}&theme=${theme}`,
      );
      const ready = await waitForTruthy({
        evaluate: (expr) => page.evaluate(expr),
        expression: "Boolean(document.querySelector('[role=\"dialog\"]'))",
      });
      if (!ready.ok) {
        throw new Error(`dialog never opened: ${dialog}/${scenario}/${theme}`);
      }
      // The face is declared font-display: swap, so a cold run can paint the
      // dialog in fallback type and wrap its lines differently. Waiting for the
      // fonts is separate from waiting for motion to settle, and resolves
      // immediately once they are cached.
      await page.evaluate("document.fonts.ready.then(() => true)");
      await sleep(500);
      const text = await page.evaluate(
        "document.querySelector('[role=\"dialog\"]')?.textContent ?? ''",
      );
      const name = `${dialog}-${scenario}-${theme}-${width}x${height}.png`;
      writeFileSync(join(OUT, name), await page.screenshot());
      captured.push({ name, text });
      console.log(`${name} :: ${text.slice(0, 120)}`);
    }
  }
}

writeFileSync(
  join(OUT, "shortcut-dialogs-text.json"),
  JSON.stringify(captured, null, 2),
);
console.log(`\nWrote ${captured.length} stills to ${OUT}`);
page.close();
process.exit(0);
