import assert from "node:assert/strict";
import {
  closeSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  rmSync,
  truncateSync,
  writeFileSync,
  writeSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, it } from "node:test";

import {
  inspectFile,
  readMachOSlices,
  readMachOSlicesFromFile,
  verifyPaths,
} from "./verify-macos-deployment-target.mjs";

const CPU_TYPE_X86_64 = 0x01000007;
const CPU_TYPE_ARM64 = 0x0100000c;

const version = (text) => {
  const [major, minor, patch = 0] = text.split(".").map(Number);
  return (major << 16) | (minor << 8) | patch;
};

/** A 64-bit Mach-O with one LC_BUILD_VERSION command. */
function thinMachO({ cpu, minOs, platform = 1 }) {
  const buffer = Buffer.alloc(32 + 24);
  buffer.writeUInt32LE(0xfeedfacf, 0);
  buffer.writeInt32LE(cpu, 4);
  buffer.writeUInt32LE(1, 16);
  buffer.writeUInt32LE(24, 20);
  buffer.writeUInt32LE(0x32, 32);
  buffer.writeUInt32LE(24, 36);
  buffer.writeUInt32LE(platform, 40);
  buffer.writeUInt32LE(version(minOs), 44);
  buffer.writeUInt32LE(version("15.0"), 48);
  buffer.writeUInt32LE(0, 52);
  return buffer;
}

/** A fat binary holding the given slices. */
function fatMachO(slices) {
  const header = Buffer.alloc(8 + slices.length * 20);
  header.writeUInt32BE(0xcafebabe, 0);
  header.writeUInt32BE(slices.length, 4);
  let offset = header.length;
  for (const [index, slice] of slices.entries()) {
    const entry = 8 + index * 20;
    header.writeInt32BE(slice.cpu, entry);
    header.writeUInt32BE(0, entry + 4);
    header.writeUInt32BE(offset, entry + 8);
    header.writeUInt32BE(slice.buffer.length, entry + 12);
    header.writeUInt32BE(3, entry + 16);
    offset += slice.buffer.length;
  }
  return Buffer.concat([header, ...slices.map((slice) => slice.buffer)]);
}

const tempDirs = [];
const fixture = (name, contents) => {
  const dir = mkdtempSync(join(tmpdir(), "mausvoice-macho-"));
  tempDirs.push(dir);
  const file = join(dir, name);
  writeFileSync(file, contents);
  return file;
};

after(() => {
  for (const dir of tempDirs) rmSync(dir, { recursive: true, force: true });
});

describe("Mach-O minimum OS reader", () => {
  it("reads a thin binary", () => {
    const buffer = thinMachO({ cpu: CPU_TYPE_X86_64, minOs: "13.4" });
    assert.deepEqual(readMachOSlices(buffer), [
      { arch: "x86_64", minOs: "13.4.0", platform: 1, bits: 64 },
    ]);
  });

  it("reads every slice of a fat binary", () => {
    const buffer = fatMachO([
      {
        cpu: CPU_TYPE_ARM64,
        buffer: thinMachO({ cpu: CPU_TYPE_ARM64, minOs: "11.0" }),
      },
      {
        cpu: CPU_TYPE_X86_64,
        buffer: thinMachO({ cpu: CPU_TYPE_X86_64, minOs: "10.14" }),
      },
    ]);
    assert.deepEqual(readMachOSlices(buffer), [
      { arch: "arm64", minOs: "11.0.0", platform: 1, bits: 64 },
      { arch: "x86_64", minOs: "10.14.0", platform: 1, bits: 64 },
    ]);
  });

  it("returns null for a file that is not Mach-O", () => {
    assert.equal(readMachOSlices(Buffer.from("not a binary at all")), null);
    assert.equal(readMachOSlices(Buffer.alloc(4)), null);
  });
});

describe("Mach-O empty fat header", () => {
  it("rejects a fat image that declares no slices", async () => {
    // Without a slice there is nothing to check, so counting the file as
    // inspected would report success for an unverified binary.
    const header = Buffer.alloc(8);
    header.writeUInt32BE(0xcafebabe, 0);
    header.writeUInt32BE(0, 4);
    const file = fixture("empty-fat", header);
    const problems = inspectFile(file, { minOs: "13.4" });
    assert.match(problems[0], /fat header declares no slices/);
  });
});

describe("Mach-O truncated input", () => {
  it("stops at a load command the window cannot hold", () => {
    // A binary cut short mid-command must report an unknown floor, not throw
    // out of the reader and abort the whole bundle walk.
    const buffer = thinMachO({ cpu: CPU_TYPE_ARM64, minOs: "13.4" }).subarray(
      0,
      40,
    );
    const slices = readMachOSlices(buffer);
    assert.equal(slices.length, 1);
    assert.equal(slices[0].minOs, null);
  });

  it("stops at a fat table that is shorter than it claims", () => {
    const fat = fatMachO([
      {
        cpu: CPU_TYPE_X86_64,
        buffer: thinMachO({ cpu: CPU_TYPE_X86_64, minOs: "13.4" }),
      },
      {
        cpu: CPU_TYPE_ARM64,
        buffer: thinMachO({ cpu: CPU_TYPE_ARM64, minOs: "13.4" }),
      },
    ]);
    // The table names two entries and the buffer holds one, so the missing
    // entry is reported rather than dropped. A dropped entry would leave the
    // file counted as inspected with nothing to check.
    const slices = readMachOSlices(fat.subarray(0, 8 + 20));
    assert.equal(slices.length, 2);
    assert.equal(slices[0].bits, null);
    assert.match(slices[1].reason, /truncated, 1 of 2 entries/);
  });
});

describe("Mach-O file reader", () => {
  it("reads only the header window of a large binary", () => {
    // Release bundles hold binaries in the hundreds of megabytes. Reading one
    // whole to parse a few kilobytes of load commands spikes memory, so the
    // reader seeks to the slice headers instead. A sparse file keeps the test
    // itself from allocating the size it measures.
    const header = thinMachO({ cpu: CPU_TYPE_ARM64, minOs: "13.4" });
    const file = fixture("sparse.dylib", Buffer.alloc(0));
    const descriptor = openSync(file, "w");
    try {
      writeSync(descriptor, header);
    } finally {
      closeSync(descriptor);
    }
    truncateSync(file, 64 * 1024 * 1024);

    const before = process.memoryUsage().rss;
    const slices = readMachOSlicesFromFile(file);
    const read = process.memoryUsage().rss - before;

    assert.deepEqual(slices, [
      { arch: "arm64", minOs: "13.4.0", platform: 1, bits: 64 },
    ]);
    assert.ok(
      read < 24 * 1024 * 1024,
      `reading a 64 MB binary to parse its header grew RSS by ${Math.round(read / 1024 / 1024)} MB`,
    );
  });
});

describe("macOS bundle verification", () => {
  it("fails a binary that requires a newer macOS than declared", async () => {
    const file = fixture(
      "libonnxruntime.dylib",
      thinMachO({ cpu: CPU_TYPE_ARM64, minOs: "13.4" }),
    );
    const problems = await verifyPaths([file], { minOs: "13.3" });
    assert.equal(problems.length, 1);
    assert.match(
      problems[0],
      /requires macOS 13\.4\.0, above the declared 13\.3/,
    );
  });

  it("passes when every slice is at or below the declared minimum", async () => {
    const file = fixture(
      "libsherpa.dylib",
      fatMachO([
        {
          cpu: CPU_TYPE_ARM64,
          buffer: thinMachO({ cpu: CPU_TYPE_ARM64, minOs: "11.0" }),
        },
        {
          cpu: CPU_TYPE_X86_64,
          buffer: thinMachO({ cpu: CPU_TYPE_X86_64, minOs: "10.14" }),
        },
      ]),
    );
    assert.deepEqual(await verifyPaths([file], { minOs: "13.3" }), []);
  });

  it("fails a slice linked for a platform other than macOS", async () => {
    // LC_BUILD_VERSION carries a platform field, and an iOS slice records a
    // minos that says nothing about macOS. Accepting the version without the
    // platform let such a slice satisfy the floor.
    const file = fixture(
      "libios.dylib",
      thinMachO({ cpu: CPU_TYPE_ARM64, minOs: "11.0", platform: 2 }),
    );
    const problems = await verifyPaths([file], { minOs: "13.3" });
    assert.equal(problems.length, 1);
    assert.match(problems[0], /built for platform 2, not macOS/);
  });

  it("fails a 32-bit image instead of reading it as a resource", async () => {
    // A 32-bit Mach-O cannot load on any macOS this app supports. Treating it
    // as a resource let it through unexamined whenever another 64-bit binary
    // satisfied the empty-bundle guard.
    const header = Buffer.alloc(28);
    header.writeUInt32LE(0xfeedface, 0);
    header.writeInt32LE(CPU_TYPE_X86_64, 4);
    header.writeUInt32LE(0, 16);
    const file = fixture("legacy-helper", header);
    const problems = await verifyPaths([file], { minOs: "13.3" });
    assert.equal(problems.length, 1);
    assert.match(problems[0], /32-bit image, which cannot load on macOS 13\.3/);
  });

  it("fails a slice that carries no deployment version", async () => {
    // A binary linked without LC_BUILD_VERSION or LC_VERSION_MIN_MACOSX has an
    // unreadable floor. Skipping it let the bundle pass with a slice nobody
    // checked, which is the same vacuous pass as an empty bundle.
    const header = Buffer.alloc(32);
    header.writeUInt32LE(0xfeedfacf, 0);
    header.writeInt32LE(CPU_TYPE_ARM64, 4);
    header.writeUInt32LE(0, 16);
    const file = fixture("libunversioned.dylib", header);
    const problems = await verifyPaths([file], { minOs: "13.3" });
    assert.equal(problems.length, 1);
    assert.match(problems[0], /carries no deployment version/);
  });

  it("fails a universal claim when a slice is missing", async () => {
    const file = fixture(
      "rust-transcription-cpu",
      thinMachO({ cpu: CPU_TYPE_ARM64, minOs: "13.3" }),
    );
    const problems = await verifyPaths([file], {
      requireArchs: ["arm64", "x86_64"],
    });
    assert.equal(problems.length, 1);
    assert.match(problems[0], /missing x86_64 slice \(found arm64\)/);
  });

  it("walks directories and ignores non-Mach-O resources", async () => {
    const dir = mkdtempSync(join(tmpdir(), "mausvoice-bundle-"));
    tempDirs.push(dir);
    mkdirSync(join(dir, "Resources"), { recursive: true });
    writeFileSync(
      join(dir, "Resources", "icon.png"),
      Buffer.from([0x89, 0x50, 0x4e, 0x47]),
    );
    writeFileSync(
      join(dir, "mausVoice"),
      fatMachO([
        {
          cpu: CPU_TYPE_ARM64,
          buffer: thinMachO({ cpu: CPU_TYPE_ARM64, minOs: "13.3" }),
        },
        {
          cpu: CPU_TYPE_X86_64,
          buffer: thinMachO({ cpu: CPU_TYPE_X86_64, minOs: "13.3" }),
        },
      ]),
    );
    assert.deepEqual(
      await verifyPaths([dir], {
        minOs: "13.4",
        requireArchs: ["arm64", "x86_64"],
      }),
      [],
    );
  });

  it("reports a missing path instead of silently passing", async () => {
    const problems = await verifyPaths(["/nonexistent/mausvoice.app"], {
      minOs: "13.4",
    });
    assert.match(problems[0], /does not exist/);
  });

  it("fails an empty directory instead of inspecting nothing", async () => {
    const dir = mkdtempSync(join(tmpdir(), "mausvoice-empty-"));
    tempDirs.push(dir);
    const problems = await verifyPaths([dir], { minOs: "13.4" });
    assert.equal(problems.length, 1);
    assert.match(problems[0], /no Mach-O binaries found/);
  });

  it("fails a resources-only directory instead of inspecting nothing", async () => {
    const dir = mkdtempSync(join(tmpdir(), "mausvoice-resources-"));
    tempDirs.push(dir);
    writeFileSync(join(dir, "Info.plist"), Buffer.from("<plist></plist>"));
    writeFileSync(
      join(dir, "icon.icns"),
      Buffer.from([0x69, 0x63, 0x6e, 0x73]),
    );
    const problems = await verifyPaths([dir], {
      minOs: "13.4",
      requireArchs: ["arm64", "x86_64"],
    });
    assert.equal(problems.length, 1);
    assert.match(problems[0], /no Mach-O binaries found/);
  });
});
