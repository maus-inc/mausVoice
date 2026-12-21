import { describe, expect, it } from "vitest";
import { formatBytes } from "./format-bytes.utils";

describe("formatBytes", () => {
  it("uses the unit a person would say", () => {
    expect(formatBytes(0, "en-US")).toBe("0 B");
    expect(formatBytes(512, "en-US")).toBe("512 B");
    expect(formatBytes(1024, "en-US")).toBe("1.0 KB");
    expect(formatBytes(1024 * 1024 - 1, "en-US")).toBe("1.0 MB");
    expect(formatBytes(12 * 1024 * 1024, "en-US")).toBe("12.0 MB");
    expect(formatBytes(3 * 1024 * 1024 * 1024, "en-US")).toBe("3.0 GB");
  });

  it("follows the active locale's decimal separator", () => {
    expect(formatBytes(1536, "de-DE")).toBe("1,5 KB");
    expect(formatBytes(1536, "en-US")).toBe("1.5 KB");
  });
});
