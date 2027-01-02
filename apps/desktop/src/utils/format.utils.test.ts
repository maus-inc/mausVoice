import { describe, expect, it } from "vitest";
import {
  formatMediumDate,
  formatMediumDateTime,
  formatSize,
} from "./format.utils";

describe("formatMediumDate", () => {
  it("returns null for empty and missing values", () => {
    expect(formatMediumDate(null)).toBeNull();
    expect(formatMediumDate(undefined)).toBeNull();
    expect(formatMediumDate("")).toBeNull();
  });

  it("returns null for an unparseable value", () => {
    expect(formatMediumDate("not-a-date")).toBeNull();
  });

  it("formats a valid ISO date", () => {
    const formatted = formatMediumDate("2026-11-13T20:09:00Z");
    expect(formatted).not.toBeNull();
    expect(formatted).toContain("2026");
  });
});

describe("formatMediumDateTime", () => {
  it("returns null for empty and missing values", () => {
    expect(formatMediumDateTime(null)).toBeNull();
    expect(formatMediumDateTime(undefined)).toBeNull();
    expect(formatMediumDateTime("")).toBeNull();
  });

  it("returns null for an unparseable value", () => {
    expect(formatMediumDateTime("not-a-date")).toBeNull();
    expect(formatMediumDateTime(Number.NaN)).toBeNull();
  });

  it("accepts a numeric timestamp", () => {
    // The epoch is a valid instant, so it must format rather than return null.
    const formatted = formatMediumDateTime(0);
    expect(formatted).not.toBeNull();
  });

  it("formats a valid ISO date", () => {
    const formatted = formatMediumDateTime("2026-11-13T20:09:00Z");
    expect(formatted).not.toBeNull();
    expect(formatted).toContain("2026");
  });
});

describe("formatSize", () => {
  it("keeps two decimals so a transfer caption never overstates a unit", () => {
    expect(formatSize(638.96 * 1024 * 1024)).toBe("638.96 MB");
    expect(formatSize(1.03 * 1024 * 1024 * 1024)).toBe("1.03 GB");
  });

  it("rounds to whole units in compact mode, matching the catalogue sizes", () => {
    expect(formatSize(488.28 * 1024 * 1024, { compact: true })).toBe("488 MB");
    expect(formatSize(638.96 * 1024 * 1024, { compact: true })).toBe("639 MB");
    expect(formatSize(226 * 1024, { compact: true })).toBe("226 KB");
    expect(formatSize(1.53 * 1024 * 1024 * 1024, { compact: true })).toBe(
      "1.53 GB",
    );
  });

  it("reports zero for a value the backend has not filled in", () => {
    expect(formatSize(undefined)).toBe("0 B");
    expect(formatSize(Number.NaN)).toBe("0 B");
    expect(formatSize(512)).toBe("512 B");
  });
});
