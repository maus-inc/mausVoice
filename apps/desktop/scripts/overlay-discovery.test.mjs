import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "vitest";
import { discoverOverlaySites, sourceFiles } from "./overlay-discovery.mjs";

test("finds imported aliases, MUI namespaces, wrappers and dialog roles", () => {
  const source = `
    import { Dialog as ModalWindow, Select } from "@mui/material";
    import Sheet from "@mui/material/Drawer";
    import * as UI from "@mui/material";
    import { createElement as h } from "react";
    import React from "react";
    import { MyPopover as Popup } from "./MyPopover";
    const Demo = () => <>
      <ModalWindow open />
      <Sheet />
      <UI.Tooltip title="hello"><button /></UI.Tooltip>
      <Popup />
      <Select />
      <div role="dialog" />
      {h(ModalWindow, {open: true})}
      {React.createElement(UI.Menu, {})}
      {h("div", {role: "dialog"})}
      {/* <ModalWindow /> */}
    </>;
  `;
  const sites = discoverOverlaySites("fixture.tsx", source);
  assert.deepEqual(
    sites.map(({ component, kind }) => [component, kind]),
    [
      ["Dialog", "jsx"],
      ["Drawer", "jsx"],
      ["Tooltip", "jsx"],
      ["MyPopover", "jsx"],
      ["Select", "jsx"],
      ["dialog", "role"],
      ["Dialog", "createElement"],
      ["Menu", "createElement"],
      ["dialog", "role"],
    ],
  );
});

test("does not treat comments, arbitrary namespaces or similarly named HTML as MUI", () => {
  const source = `
    import * as Chart from "./chart";
    import { createElement as make } from "./not-react";
    // <Dialog />
    const examples = () => <>
      <Chart.Dialog />
      <div title="Dialog" />
      {make(Dialog)}
    </>;
  `;
  assert.deepEqual(discoverOverlaySites("fixture.tsx", source), []);
});

test("reports custom named JSX and alertdialog roles without duplicating a recognized tag", () => {
  const source = `
    const View = () => <>
      <CustomPicker />
      <ConfirmDialog role="alertdialog" />
      <section role="alertdialog" />
      <aside role={"dialog"} />
    </>;
  `;
  assert.deepEqual(
    discoverOverlaySites("fixture.tsx", source).map(({ component, kind }) => [
      component,
      kind,
    ]),
    [
      ["CustomPicker", "jsx"],
      ["ConfirmDialog", "jsx"],
      ["alertdialog", "role"],
      ["dialog", "role"],
    ],
  );
});

test("keeps source discovery and queue reconciliation synchronized", async () => {
  const testDirectory = path.dirname(fileURLToPath(import.meta.url));
  const projectRoot = path.resolve(testDirectory, "../../..");
  const desktopSource = path.join(projectRoot, "apps/desktop/src");
  const files = await sourceFiles(desktopSource);
  const sites = [];
  for (const file of files) {
    const relative = path.relative(projectRoot, file).split(path.sep).join("/");
    sites.push(...discoverOverlaySites(relative, await readFile(file, "utf8")));
  }

  const snapshot = await readFile(
    path.join(projectRoot, "docs/decisions/437-overlay-expanded-discovery.md"),
    "utf8",
  );
  const auditQueue = await readFile(
    path.join(projectRoot, "docs/decisions/437-overlay-audit-queue.md"),
    "utf8",
  );
  const listedSites = new Set();
  for (const [, file, row] of snapshot.matchAll(
    /^\| `([^`]+)` \| (.+) \|$/gm,
  )) {
    for (const [, component, line] of row.matchAll(
      /`([^`:]+):(\d+)` \(jsx\)/g,
    )) {
      listedSites.add(`${file}:${component}:${line}`);
    }
  }
  const discoveredSites = new Set(
    sites.map(({ file, component, line }) => `${file}:${component}:${line}`),
  );

  assert.equal(files.length, 744, "update the recorded source-file count");
  assert.equal(sites.length, 173, "update the recorded candidate count");
  assert.equal(
    new Set(sites.map(({ file }) => file)).size,
    85,
    "update the recorded candidate-file count",
  );
  assert.deepEqual([...listedSites].sort(), [...discoveredSites].sort());

  const queuedPaths = new Set(
    [
      ...auditQueue
        .split("## Reconciliation between the two discovery snapshots")[0]
        .matchAll(/^\| `([^`]+)` \|/gm),
    ].map(([, file]) => file),
  );
  const discoveredPaths = new Set(sites.map(({ file }) => file));
  const expandedOnlySection = auditQueue.match(
    /Expanded-scan paths not represented in the historical queue \(\d+\):\n([\s\S]*?)\n\nHistorical-queue paths not found in the expanded scan \(\d+\):/,
  );
  const queueOnlySection = auditQueue.match(
    /Historical-queue paths not found in the expanded scan \(\d+\):\n([\s\S]*?)\n\nThese lists need inspection:/,
  );
  assert.ok(expandedOnlySection, "document the expanded-only paths");
  assert.ok(queueOnlySection, "document the queue-only paths");
  const listedExpandedOnly = new Set(
    [...expandedOnlySection[1].matchAll(/^- `([^`]+)`$/gm)].map(
      ([, file]) => file,
    ),
  );
  const listedQueueOnly = new Set(
    [...queueOnlySection[1].matchAll(/^- `([^`]+)`$/gm)].map(
      ([, file]) => file,
    ),
  );
  assert.deepEqual(
    [...listedExpandedOnly].sort(),
    [...discoveredPaths].filter((file) => !queuedPaths.has(file)).sort(),
  );
  assert.deepEqual(
    [...listedQueueOnly].sort(),
    [...queuedPaths].filter((file) => !discoveredPaths.has(file)).sort(),
  );
}, 15_000);
