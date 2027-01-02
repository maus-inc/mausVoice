// @vitest-environment jsdom
import { expect, it } from "vitest";
import { emittedBorderRadius } from "../../../test/helpers/css-cascade";

it("ignores descendant and prefix selectors while following source order", () => {
  const style = document.createElement("style");
  style.textContent = `
    .paper { border-radius: 12px; }
    .paper { border-radius: 21px; }
    .paper .child { border-radius: 5px; }
    .paper-suffix { border-radius: 6px; }
  `;
  const paper = document.createElement("div");
  paper.className = "paper";
  document.head.append(style);
  document.body.append(paper);
  try {
    expect(emittedBorderRadius(paper)).toBe("21px");
  } finally {
    style.remove();
    paper.remove();
  }
});
