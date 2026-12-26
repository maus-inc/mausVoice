// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  ensureUiHarness,
  setMatchMedia,
} from "../../../test/helpers/jsdom-ui-harness";
import { RollingNumber } from "./RollingNumber";

ensureUiHarness();

// framer-motion reads the preference once per module, so this file keeps its
// own module registry and answers the query before the first render.
beforeAll(() => {
  setMatchMedia(true);
});

const formatter = new Intl.NumberFormat("en");
const format = (value: number) => formatter.format(value);

describe("RollingNumber reduced motion", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it("updates immediately without wheels when reduced motion is requested", () => {
    act(() => {
      root.render(<RollingNumber from={8_599} to={9_000} format={format} />);
    });

    expect(container.textContent).toBe("9,000");
    expect(container.querySelector("[data-odometer-digit]")).toBeNull();
  });
});
