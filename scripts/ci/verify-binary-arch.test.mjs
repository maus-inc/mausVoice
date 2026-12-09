import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, it } from "node:test";

import {
  normalizeArch,
  readBinaryMachine,
  verifyPaths,
} from "./verify-binary-arch.mjs";

/** A minimal PE image header with the given machine type. */
function peImage(machine) {
  const buffer = Buffer.alloc(0x100);
  buffer.write("MZ", 0, "latin1");
  buffer.writeUInt32LE(0x80, 0x3c);
  buffer.write("PE\u0000\u0000", 0x80, "latin1");
  buffer.writeUInt16LE(machine, 0x84);
  return buffer;
}

/** A minimal little-endian ELF image with the given e_machine. */
function elfImage(machine) {
  const buffer = Buffer.alloc(0x40);
  buffer.write("\u007fELF", 0, "latin1");
  buffer[4] = 2;
  buffer[5] = 1;
  buffer.writeUInt16LE(machine, 18);
  return buffer;
}

const tempDirs = [];
const fixture = (name, contents) => {
  const dir = mkdtempSync(join(tmpdir(), "mausvoice-binary-"));
  tempDirs.push(dir);
  const file = join(dir, name);
  writeFileSync(file, contents);
  return file;
};

after(() => {
  for (const dir of tempDirs) rmSync(dir, { recursive: true, force: true });
});

describe("binary machine reader", () => {
  it("reads PE machine types", () => {
    assert.deepEqual(readBinaryMachine(peImage(0x8664)), {
      format: "pe",
      machine: "0x8664",
      arch: "x86_64",
    });
    assert.equal(readBinaryMachine(peImage(0xaa64)).arch, "aarch64");
  });

  it("reads ELF machine types", () => {
    assert.deepEqual(readBinaryMachine(elfImage(183)), {
      format: "elf",
      machine: "183",
      arch: "aarch64",
    });
    assert.equal(readBinaryMachine(elfImage(62)).arch, "x86_64");
  });

  it("returns null for non-executables", () => {
    assert.equal(readBinaryMachine(Buffer.from("#!/bin/sh\necho hi\n")), null);
    assert.equal(readBinaryMachine(Buffer.alloc(8)), null);
  });

  it("normalises the bundler's architecture spellings", () => {
    assert.equal(normalizeArch("x64"), "x86_64");
    assert.equal(normalizeArch("amd64"), "x86_64");
    assert.equal(normalizeArch("arm64"), "aarch64");
    assert.equal(normalizeArch("riscv64"), null);
  });
});

describe("bundle architecture verification", () => {
  it("passes a matching ARM64 Windows bundle", async () => {
    const file = fixture("rust-transcription-cpu.exe", peImage(0xaa64));
    assert.deepEqual(
      await verifyPaths([file], { format: "pe", arch: "arm64" }),
      [],
    );
  });

  it("fails an x64 binary inside an ARM64 bundle", async () => {
    const file = fixture("rust-transcription-cpu.exe", peImage(0x8664));
    const problems = await verifyPaths([file], { format: "pe", arch: "arm64" });
    assert.equal(problems.length, 1);
    assert.match(problems[0], /0x8664 is x86_64, expected aarch64/);
  });

  it("fails an aarch64 ELF inside an x64 bundle", async () => {
    const file = fixture("rust-transcription-cpu", elfImage(183));
    const problems = await verifyPaths([file], {
      format: "elf",
      arch: "x86_64",
    });
    assert.match(problems[0], /183 is aarch64, expected x86_64/);
  });

  it("ignores non-binary resources in the same directory", async () => {
    const dir = mkdtempSync(join(tmpdir(), "mausvoice-mixed-"));
    tempDirs.push(dir);
    writeFileSync(join(dir, "libonnxruntime.so"), elfImage(183));
    writeFileSync(join(dir, "model.onnx"), Buffer.from("not a binary"));
    writeFileSync(join(dir, "README.txt"), Buffer.from("hello"));
    assert.deepEqual(
      await verifyPaths([dir], { format: "elf", arch: "aarch64" }),
      [],
    );
  });

  it("fails a foreign-format binary beside a matching one", async () => {
    const dir = mkdtempSync(join(tmpdir(), "mausvoice-foreign-"));
    tempDirs.push(dir);
    writeFileSync(join(dir, "mausVoice.exe"), peImage(0x8664));
    writeFileSync(join(dir, "rust-transcription-cpu"), elfImage(62));
    const problems = await verifyPaths([dir], { format: "pe", arch: "x64" });
    assert.equal(problems.length, 1);
    assert.match(
      problems[0],
      /rust-transcription-cpu: ELF image where a PE bundle is expected/,
    );
  });

  it("fails an empty check instead of passing vacuously", async () => {
    const dir = mkdtempSync(join(tmpdir(), "mausvoice-empty-"));
    tempDirs.push(dir);
    writeFileSync(join(dir, "notes.txt"), Buffer.from("nothing to check"));
    const problems = await verifyPaths([dir], {
      format: "elf",
      arch: "x86_64",
    });
    assert.match(problems[0], /no ELF binaries found/);
  });
});
