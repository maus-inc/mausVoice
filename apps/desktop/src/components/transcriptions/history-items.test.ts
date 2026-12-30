import { describe, expect, it } from "vitest";
import { buildHistoryItems } from "./history-items";

const at = (iso: string) => ({ createdAt: iso });
const pending = (id: string, createdAt: string) => ({ id, createdAt });

describe("buildHistoryItems", () => {
  it("returns the saved rows untouched when nothing is in flight", () => {
    const items = buildHistoryItems([], ["a", "b"], {
      a: at("2026-12-30T10:00:00.000Z"),
      b: at("2026-12-29T10:00:00.000Z"),
    });

    expect(items).toEqual([
      { id: "a", createdAt: "2026-12-30T10:00:00.000Z", pending: false },
      { id: "b", createdAt: "2026-12-29T10:00:00.000Z", pending: false },
    ]);
  });

  it("puts a newer pending entry above the saved rows", () => {
    const items = buildHistoryItems(
      [pending("saving", "2026-12-30T11:00:00.000Z")],
      ["a"],
      { a: at("2026-12-30T10:00:00.000Z") },
    );

    expect(items.map((item) => item.id)).toEqual(["saving", "a"]);
    expect(items[0].pending).toBe(true);
  });

  it("keeps a slow older write below a row that already landed", () => {
    const items = buildHistoryItems(
      [pending("slow", "2026-12-30T09:00:00.000Z")],
      ["fast", "older"],
      {
        fast: at("2026-12-30T10:00:00.000Z"),
        older: at("2026-12-29T10:00:00.000Z"),
      },
    );

    expect(items.map((item) => item.id)).toEqual(["fast", "slow", "older"]);
  });

  it("keeps the pending row above a saved row with the same timestamp", () => {
    const items = buildHistoryItems(
      [pending("saving", "2026-12-30T10:00:00.000Z")],
      ["saved"],
      { saved: at("2026-12-30T10:00:00.000Z") },
    );

    expect(items.map((item) => item.id)).toEqual(["saving", "saved"]);
  });

  it("orders several concurrent pending entries newest first", () => {
    const items = buildHistoryItems(
      [
        pending("second", "2026-12-30T11:00:00.000Z"),
        pending("first", "2026-12-30T10:00:00.000Z"),
      ],
      [],
      {},
    );

    expect(items.map((item) => item.id)).toEqual(["second", "first"]);
  });

  it("drops a pending entry whose id already has its saved row", () => {
    const items = buildHistoryItems(
      [pending("saving", "2026-12-30T10:00:00.000Z")],
      ["saving"],
      { saving: at("2026-12-30T10:00:00.000Z") },
    );

    expect(items).toEqual([
      { id: "saving", createdAt: "2026-12-30T10:00:00.000Z", pending: false },
    ]);
  });

  it("renders a saved row whose record is missing yet", () => {
    const items = buildHistoryItems([], ["unknown"], {});

    expect(items).toEqual([{ id: "unknown", createdAt: "", pending: false }]);
  });
});
