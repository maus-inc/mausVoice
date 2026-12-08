#!/usr/bin/env node

// Proves that a Windows or Linux bundle actually contains binaries for the
// architecture it claims.
//
// A build job can finish green while the packaged sidecar or the app binary is
// the wrong machine type. That happens when a cross-compile falls back to the
// host toolchain, when a stale artifact is picked up from a shared cache, or
// when an emulated x64 binary is shipped in an ARM64 installer. The file name
// and the installer architecture both lie in that case; only the PE machine
// field and the ELF e_machine say what the bytes are.
//
// Usage:
//   node scripts/ci/verify-binary-arch.mjs --format pe --arch arm64 <paths...>
//   node scripts/ci/verify-binary-arch.mjs --format elf --arch aarch64 <paths...>

import { promises as fs } from "node:fs";
import path from "node:path";

import { isDirectInvocation, runIfDirect } from "./direct-invocation.mjs";

export { isDirectInvocation };

const PE_MACHINES = new Map([
  [0x8664, "x86_64"],
  [0xaa64, "aarch64"],
  [0x014c, "i686"],
]);

const ELF_MACHINES = new Map([
  [62, "x86_64"],
  [183, "aarch64"],
  [3, "i686"],
  [40, "armv7"],
]);

const ARCH_ALIASES = new Map([
  ["x64", "x86_64"],
  ["x86_64", "x86_64"],
  ["amd64", "x86_64"],
  ["arm64", "aarch64"],
  ["aarch64", "aarch64"],
  ["x86", "i686"],
  ["i686", "i686"],
  ["armv7", "armv7"],
]);

export const normalizeArch = (value) =>
  ARCH_ALIASES.get(String(value).toLowerCase()) ?? null;

/**
 * Reads the machine type of a PE or ELF image.
 *
 * Returns null for anything else (resources, scripts, archives, icons).
 */
export function readBinaryMachine(buffer) {
  if (buffer.length >= 0x40 && buffer[0] === 0x4d && buffer[1] === 0x5a) {
    const peOffset = buffer.readUInt32LE(0x3c);
    if (
      peOffset + 6 <= buffer.length &&
      buffer.toString("latin1", peOffset, peOffset + 4) === "PE\u0000\u0000"
    ) {
      const machine = buffer.readUInt16LE(peOffset + 4);
      return {
        format: "pe",
        machine: `0x${machine.toString(16).padStart(4, "0")}`,
        arch: PE_MACHINES.get(machine) ?? null,
      };
    }
  }
  if (
    buffer.length >= 20 &&
    buffer[0] === 0x7f &&
    buffer.toString("latin1", 1, 4) === "ELF"
  ) {
    const bigEndian = buffer[5] === 2;
    const machine = bigEndian
      ? buffer.readUInt16BE(18)
      : buffer.readUInt16LE(18);
    return {
      format: "elf",
      machine: String(machine),
      arch: ELF_MACHINES.get(machine) ?? null,
    };
  }
  return null;
}

// The app binary and its sidecars are hundreds of megabytes each and only the
// header decides the architecture, so read a prefix rather than the whole file.
const HEADER_BYTES = 1 << 20;

async function readPrefix(file) {
  const handle = await fs.open(file, "r");
  try {
    const buffer = Buffer.alloc(HEADER_BYTES);
    const { bytesRead } = await handle.read(buffer, 0, HEADER_BYTES, 0);
    return buffer.subarray(0, bytesRead);
  } finally {
    await handle.close();
  }
}

async function collectPaths(targets) {
  const files = [];
  const queue = [...targets];
  while (queue.length) {
    const current = queue.pop();
    const stats = await fs.stat(current).catch(() => null);
    if (!stats) {
      files.push({ missing: current });
      continue;
    }
    if (stats.isDirectory()) {
      for (const entry of await fs.readdir(current, { withFileTypes: true })) {
        queue.push(path.join(current, entry.name));
      }
    } else if (stats.isFile()) {
      files.push({ file: current });
    }
  }
  return files;
}

/**
 * Checks every PE or ELF file under the given paths.
 *
 * @returns {Promise<string[]>} one line per problem, empty when the bundle
 * matches.
 */
export async function verifyPaths(targets, { format, arch }) {
  const expected = normalizeArch(arch);
  if (!expected) {
    throw new Error(`Unknown architecture "${arch}".`);
  }
  const problems = [];
  let inspected = 0;
  for (const entry of await collectPaths(targets)) {
    if (entry.missing) {
      problems.push(`${entry.missing}: does not exist`);
      continue;
    }
    let buffer;
    try {
      buffer = await readPrefix(entry.file);
    } catch (error) {
      problems.push(
        `${entry.file}: cannot read (${error.code ?? error.message})`,
      );
      continue;
    }
    const image = readBinaryMachine(buffer);
    if (!image || image.format !== format) continue;
    inspected += 1;
    if (image.arch !== expected) {
      problems.push(
        `${entry.file}: ${format} machine ${image.machine} is ${image.arch ?? "unknown"}, expected ${expected}`,
      );
    }
  }
  if (inspected === 0) {
    problems.push(
      `no ${format.toUpperCase()} binaries found under ${targets.join(", ")}; ` +
        "an empty check must not pass",
    );
  }
  return problems;
}

function parseArguments(argv) {
  const options = { format: null, arch: null };
  const targets = [];
  for (let index = 0; index < argv.length; index += 1) {
    if (argv[index] === "--format") {
      options.format = argv[index + 1];
      index += 1;
    } else if (argv[index] === "--arch") {
      options.arch = argv[index + 1];
      index += 1;
    } else {
      targets.push(argv[index]);
    }
  }
  if (!options.format || !options.arch) {
    throw new Error("Usage: --format <pe|elf> --arch <arch> <paths...>");
  }
  if (targets.length === 0) {
    throw new Error("Pass at least one file or directory to inspect.");
  }
  return { options, targets };
}

async function main() {
  const { options, targets } = parseArguments(process.argv.slice(2));
  const problems = await verifyPaths(targets, options);
  if (problems.length > 0) {
    console.error(
      `Binary architecture check failed:\n${problems.map((line) => `- ${line}`).join("\n")}`,
    );
    process.exitCode = 1;
    return;
  }
  console.log(
    `Binary architecture check passed: every ${options.format.toUpperCase()} image is ${options.arch}.`,
  );
}

await runIfDirect(import.meta.url, process.argv[1], main);
