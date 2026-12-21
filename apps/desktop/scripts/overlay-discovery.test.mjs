import assert from "node:assert/strict";
import { test } from "vitest";
import { discoverOverlaySites } from "./overlay-discovery.mjs";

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
