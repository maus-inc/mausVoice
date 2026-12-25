import { describe, expect, it } from "vitest";
import {
  computeThumbGeometry,
  SCROLLBAR_MIN_THUMB_HEIGHT,
} from "./overlayScrollbar";

describe("computeThumbGeometry", () => {
  it("returns no thumb when the content fits", () => {
    expect(
      computeThumbGeometry({
        scrollTop: 0,
        scrollHeight: 500,
        clientHeight: 500,
        trackHeight: 500,
      }),
    ).toEqual({ height: 0, offset: 0 });
  });

  it("returns no thumb for a zero-height track or viewport", () => {
    expect(
      computeThumbGeometry({
        scrollTop: 0,
        scrollHeight: 1000,
        clientHeight: 0,
        trackHeight: 500,
      }),
    ).toEqual({ height: 0, offset: 0 });
    expect(
      computeThumbGeometry({
        scrollTop: 0,
        scrollHeight: 1000,
        clientHeight: 500,
        trackHeight: 0,
      }),
    ).toEqual({ height: 0, offset: 0 });
  });

  it("scales the thumb to the visible fraction of the content", () => {
    expect(
      computeThumbGeometry({
        scrollTop: 0,
        scrollHeight: 1000,
        clientHeight: 500,
        trackHeight: 500,
      }),
    ).toEqual({ height: 250, offset: 0 });
  });

  it("floors the thumb at the minimum grab height", () => {
    expect(
      computeThumbGeometry({
        scrollTop: 0,
        scrollHeight: 100000,
        clientHeight: 500,
        trackHeight: 500,
      }).height,
    ).toBe(SCROLLBAR_MIN_THUMB_HEIGHT);
  });

  it("maps scroll progress onto the leftover track", () => {
    const atMiddle = computeThumbGeometry({
      scrollTop: 250,
      scrollHeight: 1000,
      clientHeight: 500,
      trackHeight: 500,
    });
    expect(atMiddle).toEqual({ height: 250, offset: 125 });

    const atEnd = computeThumbGeometry({
      scrollTop: 500,
      scrollHeight: 1000,
      clientHeight: 500,
      trackHeight: 500,
    });
    expect(atEnd).toEqual({ height: 250, offset: 250 });
  });

  it("clamps an out-of-range scroll position to the track", () => {
    expect(
      computeThumbGeometry({
        scrollTop: -100,
        scrollHeight: 1000,
        clientHeight: 500,
        trackHeight: 500,
      }).offset,
    ).toBe(0);
    expect(
      computeThumbGeometry({
        scrollTop: 5000,
        scrollHeight: 1000,
        clientHeight: 500,
        trackHeight: 500,
      }).offset,
    ).toBe(250);
  });

  it("never lets the thumb exceed the track", () => {
    const geometry = computeThumbGeometry({
      scrollTop: 0,
      scrollHeight: 900,
      clientHeight: 800,
      trackHeight: 400,
      minThumb: 1000,
    });
    expect(geometry.height).toBe(400);
    expect(geometry.offset).toBe(0);
  });
});
