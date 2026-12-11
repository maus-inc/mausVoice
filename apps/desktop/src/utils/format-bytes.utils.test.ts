import { describe, expect, it } from "vitest";
import { formatBytes } from "./format-bytes.utils";

describe("formatBytes", () => {
  it("uses the unit a person would say", () => {
    expect(formatBytes(0)).toBe("0 B");
    expect(formatBytes(512)).toBe("512 B");
    expect(formatBytes(1024)).toBe("1.0 KB");
    expect(formatBytes(1024 * 1024 - 1)).toBe("1.0 MB");
    expect(formatBytes(12 * 1024 * 1024)).toBe("12.0 MB");
    expect(formatBytes(3 * 1024 * 1024 * 1024)).toBe("3.0 GB");
  });

  it("follows the active locale's decimal separator", () => {
    expect(formatBytes(1536, "de-DE")).toBe("1,5 KB");
    expect(formatBytes(1536, "en-US")).toBe("1.5 KB");
  });
});
