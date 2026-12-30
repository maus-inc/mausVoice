// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";

import { arch, platform, type, version } from "./os";

const at = (search: string) =>
  window.history.replaceState(null, "", search || "/");

describe("preview OS plugin stub", () => {
  afterEach(() => at(""));

  it("answers macOS and Darwin when the query names no platform", () => {
    expect(platform()).toBe("macos");
    expect(type()).toBe("Darwin");
    expect(version()).toBe("preview");
    expect(arch()).toBe("x86_64");
  });

  it("answers the platform the query names, so the preview can render any chrome", () => {
    at("?platform=windows");
    expect(platform()).toBe("windows");
    expect(type()).toBe("Windows_NT");

    at("?platform=linux");
    expect(platform()).toBe("linux");
    expect(type()).toBe("Linux");

    at("?platform=macos");
    expect(platform()).toBe("macos");
    expect(type()).toBe("Darwin");
  });

  it("ignores a platform it does not know rather than inventing a chrome", () => {
    at("?platform=beos");
    expect(platform()).toBe("macos");
  });
});
