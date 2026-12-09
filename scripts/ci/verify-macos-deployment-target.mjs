#!/usr/bin/env node

// Checks the Mach-O load commands of every binary in a macOS bundle.
//
// Two facts decide whether a macOS build runs on the version it claims to
// support, and neither is visible from `tauri.conf.json`:
//
// 1. `LC_BUILD_VERSION`/`LC_VERSION_MIN_MACOSX` records the oldest OS each
//    image will load on. dyld refuses an image whose minimum is newer than the
//    running system, so one dependency built against a newer SDK raises the
//    real floor above the configured deployment target. ONNX Runtime 1.23.2 is
//    built with a 13.4 minimum while the project declared 13.3, which is how
//    this check came to exist.
// 2. A universal build has to contain both slices. A sidecar that lost its
//    x86_64 half still packages and still runs on Apple Silicon.
//
// Usage:
//   node scripts/ci/verify-macos-deployment-target.mjs \
//     --min-os 13.4 --require-archs arm64,x86_64 <path> [<path>...]

import { closeSync, fstatSync, openSync, readSync } from "node:fs";

import { isDirectInvocation, runIfDirect } from "./direct-invocation.mjs";
import { reportProblems, walkFiles } from "./path-walk.mjs";

export { isDirectInvocation };

const FAT_MAGIC = 0xcafebabe;
const FAT_MAGIC_64 = 0xcafebabf;
const MH_MAGIC = 0xfeedface;
const MH_MAGIC_64 = 0xfeedfacf;
const MH_CIGAM = 0xcefaedfe;
const MH_CIGAM_64 = 0xcffaedfe;
const LC_VERSION_MIN_MACOSX = 0x24;
const LC_BUILD_VERSION = 0x32;

// LC_BUILD_VERSION names the platform the image was linked for. Only macOS
// images belong in a macOS bundle, and an iOS slice records a minos that says
// nothing about the macOS floor.
const PLATFORM_MACOS = 1;

// Load commands for a dylib with many dependencies run to tens of kilobytes.
// Reading a fixed window per slice keeps a bundle of hundreds of megabytes from
// being pulled into memory just to read a header.
const MAX_COMMAND_BYTES = 1024 * 1024;

const CPU_ARCH_ABI64 = 0x01000000;
const CPU_TYPE_X86_64 = CPU_ARCH_ABI64 | 7;
const CPU_TYPE_ARM64 = CPU_ARCH_ABI64 | 12;

const ARCH_NAMES = new Map([
  [CPU_TYPE_X86_64, "x86_64"],
  [CPU_TYPE_ARM64, "arm64"],
]);

const formatVersion = (value) =>
  `${value >>> 16}.${(value >>> 8) & 0xff}.${value & 0xff}`;

const MH_MAGIC_64_SET = new Set([MH_MAGIC_64, MH_CIGAM_64]);
const MH_MAGIC_SET = new Set([MH_MAGIC, MH_MAGIC_64, MH_CIGAM, MH_CIGAM_64]);

const magicsOf = (header) =>
  header.length < 4 ? [] : [header.readUInt32LE(0), header.readUInt32BE(0)];

const classifyHeader = (header) => {
  const magics = magicsOf(header);
  const is64 = magics.some((magic) => MH_MAGIC_64_SET.has(magic));
  const isMachO = is64 || magics.some((magic) => MH_MAGIC_SET.has(magic));
  return { is64, isMachO, headerSize: is64 ? 32 : 28 };
};

const deploymentVersion = (window, headerSize, commandCount) => {
  let minOs = null;
  let platform = null;
  let cursor = headerSize;
  for (let index = 0; index < commandCount; index += 1) {
    // LC_BUILD_VERSION is 16 bytes and LC_VERSION_MIN_MACOSX is 12, so a
    // window truncated inside a command must stop before it reads past the end.
    if (cursor + 16 > window.length) break;
    const command = window.readUInt32LE(cursor);
    const size = window.readUInt32LE(cursor + 4);
    if (size === 0) break;
    if (command === LC_BUILD_VERSION && minOs === null) {
      platform = window.readUInt32LE(cursor + 8);
      minOs = formatVersion(window.readUInt32LE(cursor + 12));
    } else if (command === LC_VERSION_MIN_MACOSX && minOs === null) {
      // The older command only ever describes a macOS image.
      platform = PLATFORM_MACOS;
      minOs = formatVersion(window.readUInt32LE(cursor + 8));
    }
    cursor += size;
  }
  return { minOs, platform };
};

const readSliceHeaders = (read, offset) => {
  const header = read(offset, 32);
  const { is64, isMachO, headerSize } = classifyHeader(header);
  if (!isMachO || header.length < headerSize) return null;

  const commandCount = header.readUInt32LE(16);
  const commandBytes = Math.min(header.readUInt32LE(20), MAX_COMMAND_BYTES);
  const { minOs, platform } = deploymentVersion(
    read(offset, headerSize + commandBytes),
    headerSize,
    commandCount,
  );
  const cpuType = header.readInt32LE(4);
  return {
    arch: ARCH_NAMES.get(cpuType) ?? `cpu-0x${cpuType.toString(16)}`,
    minOs,
    platform,
    bits: is64 ? 64 : 32,
  };
};

/** An unreadable slice, reported rather than skipped. */
const unreadableSlice = (reason = "a slice header cannot be read") => ({
  arch: "unknown",
  minOs: null,
  platform: null,
  bits: null,
  reason,
});

const readFatSlices = (read, magic) => {
  const entrySize = magic === FAT_MAGIC ? 20 : 32;
  const count = read(0, 8).readUInt32BE(4);
  // A fat header with no entries would otherwise pass as an inspected file
  // with nothing to check.
  if (count === 0)
    return [unreadableSlice("the fat header declares no slices")];
  const table = read(0, 8 + count * entrySize);
  const slices = [];
  for (let index = 0; index < count; index += 1) {
    const entry = 8 + index * entrySize;
    const offsetBytes = magic === FAT_MAGIC ? 4 : 8;
    if (table.length < entry + 8 + offsetBytes) break;
    const offset =
      magic === FAT_MAGIC
        ? table.readUInt32BE(entry + 8)
        : Number(table.readBigUInt64BE(entry + 8));
    slices.push(readSliceHeaders(read, offset) ?? unreadableSlice());
  }
  // A truncated table breaks the loop early. Returning what it managed to read
  // would count the file as inspected with slices missing from the check.
  if (slices.length < count)
    slices.push(
      unreadableSlice(
        `the fat table is truncated, ${slices.length} of ${count} entries are present`,
      ),
    );
  return slices;
};

const parseMachO = (read) => {
  const head = read(0, 8);
  if (head.length < 8) return null;
  const magic = head.readUInt32BE(0);
  if (magic === FAT_MAGIC || magic === FAT_MAGIC_64)
    return readFatSlices(read, magic);
  const slice = readSliceHeaders(read, 0);
  return slice ? [slice] : null;
};

/**
 * Reads the architecture and minimum macOS version of every slice in a
 * Mach-O buffer.
 *
 * Returns null when the buffer is not Mach-O (an icon, a text file, a script).
 */
export function readMachOSlices(buffer) {
  return parseMachO((offset, length) =>
    buffer.subarray(offset, Math.min(offset + length, buffer.length)),
  );
}

/**
 * Same as {@link readMachOSlices}, but reads only the header windows it needs
 * from disk. A macOS bundle holds binaries in the hundreds of megabytes, and
 * reading them whole to parse a few kilobytes of load commands is avoidable
 * I/O and memory.
 */
export function readMachOSlicesFromFile(file) {
  const descriptor = openSync(file, "r");
  try {
    const size = fstatSync(descriptor).size;
    return parseMachO((offset, length) => {
      const wanted = Math.min(
        length,
        MAX_COMMAND_BYTES + 32,
        Math.max(size - offset, 0),
      );
      if (wanted <= 0) return Buffer.alloc(0);
      const window = Buffer.alloc(wanted);
      const bytes = readSync(descriptor, window, 0, wanted, offset);
      return window.subarray(0, bytes);
    });
  } finally {
    closeSync(descriptor);
  }
}

const compareVersions = (left, right) => {
  const a = left.split(".").map(Number);
  const b = right.split(".").map(Number);
  for (let index = 0; index < Math.max(a.length, b.length); index += 1) {
    const difference = (a[index] ?? 0) - (b[index] ?? 0);
    if (difference !== 0) return difference;
  }
  return 0;
};

/** One line per architecture the bundle was required to contain and does not. */
const archProblems = (file, archs, requireArchs) =>
  requireArchs
    .filter((arch) => !archs.has(arch))
    .map(
      (arch) =>
        `${file}: missing ${arch} slice (found ${[...archs].join(", ") || "none"})`,
    );

/**
 * One line per slice whose floor is above the declared one, or whose floor
 * cannot be read at all. A slice that carries neither deployment-version load
 * command would otherwise drop out of the check and the bundle would pass with
 * an unverified binary inside it.
 */
const minOsProblems = (file, slices, minOs) =>
  slices.flatMap((slice) => {
    if (slice.bits === null)
      return [
        `${file}: ${slice.reason ?? "a slice header cannot be read"}, so its floor is unknown`,
      ];
    if (slice.bits !== 64)
      return [
        `${file}: ${slice.arch} slice is a 32-bit image, which cannot load on macOS ${minOs}`,
      ];
    if (slice.platform !== null && slice.platform !== PLATFORM_MACOS)
      return [
        `${file}: ${slice.arch} slice is built for platform ${slice.platform}, not macOS`,
      ];
    if (!slice.minOs)
      return [
        `${file}: ${slice.arch} slice carries no deployment version, so the declared ${minOs} floor cannot be checked`,
      ];
    return compareVersions(slice.minOs, minOs) > 0
      ? [
          `${file}: ${slice.arch} slice requires macOS ${slice.minOs}, above the declared ${minOs}`,
        ]
      : [];
  });

/**
 * Inspects one file and returns its problem descriptions, or `null` when the
 * file is not a Mach-O image. The two are distinct on purpose: a resource in
 * the bundle is not a problem, but a bundle with no Mach-O image at all is,
 * and the caller can only tell those apart if this returns nothing at all for
 * the resource.
 *
 * @param {string} file
 * @param {{minOs?: string, requireArchs?: string[]}} options
 */
export function inspectFile(file, options) {
  let slices;
  try {
    slices = readMachOSlicesFromFile(file);
  } catch (error) {
    return [`${file}: cannot read (${error.code ?? error.message})`];
  }
  if (!slices) return null;

  const archs = new Set(slices.map((slice) => slice.arch));
  return [
    ...archProblems(file, archs, options.requireArchs ?? []),
    ...(options.minOs ? minOsProblems(file, slices, options.minOs) : []),
  ];
}

/** Runs the check over a set of files and directories. */
export async function verifyPaths(targets, options) {
  const problems = [];
  let inspected = 0;
  for (const entry of await walkFiles(targets)) {
    if (entry.missing) {
      problems.push(`${entry.missing}: does not exist`);
      continue;
    }
    const found = inspectFile(entry.file, options);
    if (!found) continue;
    inspected += 1;
    problems.push(...found);
  }
  if (inspected === 0) {
    problems.push(
      `no Mach-O binaries found under ${targets.join(", ")}; ` +
        "an empty check must not pass",
    );
  }
  return problems;
}

function parseArguments(argv) {
  const options = { requireArchs: [] };
  const targets = [];
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    if (argument === "--min-os") {
      options.minOs = argv[index + 1];
      index += 1;
    } else if (argument === "--require-archs") {
      options.requireArchs = argv[index + 1].split(",").filter(Boolean);
      index += 1;
    } else {
      targets.push(argument);
    }
  }
  return { options, targets };
}

async function main() {
  const { options, targets } = parseArguments(process.argv.slice(2));
  if (!options.minOs && options.requireArchs.length === 0) {
    throw new Error(
      "Nothing to check: pass --min-os <version> and/or --require-archs <list>.",
    );
  }
  if (targets.length === 0) {
    throw new Error("Pass at least one file or directory to inspect.");
  }
  const problems = await verifyPaths(targets, options);
  process.exitCode = reportProblems(
    "macOS bundle check",
    problems,
    `macOS bundle check passed (${targets.length} path(s), minimum ${options.minOs ?? "unchecked"}).`,
  );
}

await runIfDirect(import.meta.url, process.argv[1], main);
