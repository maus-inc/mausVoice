import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

// Windows runners check out with `core.autocrlf` on, so every line arrives with
// a trailing carriage return. Normalising here keeps the line-based assertions
// and the anchored regular expressions identical on all three runners.
const read = (path) =>
  readFileSync(new URL(`../../${path}`, import.meta.url), "utf8").replaceAll(
    "\r\n",
    "\n",
  );

// A setting that is commented out changes nothing, so the checks below have to
// read the active lines only. Otherwise a `# set(GGML_AVX2 ON ...)` note, or a
// raised-out line left in place during a bisect, would decide the result.
const activeLines = (source) =>
  source
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !line.startsWith("#"));

/**
 * The one form an option may ever be set to. CMake accepts TRUE, 1 and YES as
 * true and the last set() wins, so a check that looks for ON alone lets a later
 * assignment re-enable an option the baseline forbids.
 */
const offForm = (option) => `set(${option} OFF CACHE BOOL "" FORCE)`;

/**
 * A `set(` call at the start of an active line, with the option it names.
 *
 * CMake reads command names case-insensitively, so `SET(...)` assigns exactly
 * what `set(...)` does. Matching one spelling would let an uppercase line
 * re-enable an option while the guard saw nothing at all. Option names are
 * case-sensitive in CMake, so the captured name is compared exactly.
 */
const SET_CALL = /^set\s*\(\s*([A-Za-z0-9_]+)/i;

/** Every active assignment of one option in a toolchain file, in any case. */
export const optionAssignments = (lines, option) =>
  lines.filter((line) => SET_CALL.exec(line)?.[1] === option);

/**
 * The canonical spelling of a set() call: one space between tokens and a
 * lowercase command name, so `SET(...)` and `set(...)` compare equal while the
 * value and the cache FORCE still have to match.
 */
const canonical = (line) =>
  line
    .replace(/\s+/g, " ")
    .replace(/^set\s*\(/i, "set(")
    .trim();

/** True when this assignment sets `option` to exactly the OFF form. */
export const isOffForm = (line, option) =>
  canonical(line).toUpperCase() === offForm(option).toUpperCase();

/** True when some active assignment sets `option` to the OFF form. */
const optionIsOff = (lines, option) =>
  optionAssignments(lines, option).some((line) => isOffForm(line, option));

/** The one form a baseline option may ever be set to when it is enabled. */
const onForm = (option) => `set(${option} ON CACHE BOOL "" FORCE)`;

/** True when this assignment sets `option` to exactly the ON form. */
export const isOnForm = (line, option) =>
  canonical(line).toUpperCase() === onForm(option).toUpperCase();

/**
 * Every active CMAKE_TOOLCHAIN_FILE assignment in a workflow, with the line it
 * sits on. Comments are excluded because prose about the variable is not an
 * assignment; a commented-out export sets nothing.
 */
export const toolchainAssignments = (source) =>
  source
    .split("\n")
    .map((text, index) => ({ text: text.trim(), index }))
    .filter(
      ({ text }) =>
        text.length > 0 &&
        !text.startsWith("#") &&
        /CMAKE_TOOLCHAIN_FILE["']?\s*[:=]/.test(text),
    );

/**
 * The `key:` or `shared-key:` of every Swatinem/rust-cache step, in order.
 *
 * One key per step, because a workflow with a verification cache and a build
 * cache has two, and a single match anywhere would accept a release build cache
 * that no longer follows the toolchain.
 */
export const rustCacheKeys = (source) => {
  const lines = source.split("\n");
  const keys = [];

  for (let index = 0; index < lines.length; index += 1) {
    if (!/^\s*uses:\s*Swatinem\/rust-cache@/.test(lines[index])) continue;

    const indent = lines[index].length - lines[index].trimStart().length;
    let key = null;

    for (let cursor = index + 1; cursor < lines.length; cursor += 1) {
      const line = lines[cursor];

      if (line.trim() === "") continue;
      // A step ends where the indentation drops below the `uses:` line: the
      // next step's `- name:` or the next job's key.
      if (line.length - line.trimStart().length < indent) break;

      const match = /^\s*(?:shared-)?key:\s*(.+)$/.exec(line);

      if (match) key = match[1].trim();
    }
    keys.push(key);
  }
  return keys;
};

// Which platform a step or job belongs to. A workflow that names the right
// file in the wrong job still builds the wrong baseline, so the check below
// reads the owning step and runner, not just the filename.
const PLATFORM_MATCHERS = {
  linux: /linux|ubuntu/i,
  macos: /macos|mac os|osx/i,
  windows: /windows|win32/i,
  // The x64 matcher matches every Windows step, so this one has to name the
  // ARM runner or step. Without it, handing the ARM64 toolchain to the x64 leg
  // and the x64 toolchain to the ARM64 leg both pass while the ARM64 baseline
  // goes unverified.
  windowsArm64: /windows.*arm|win32.*arm|arm.*windows/i,
};

// Representative owning contexts, so the ARM64 matcher is shown to separate the
// two Windows legs rather than merely matching `windows`.
const WINDOWS_CONTEXTS = {
  arm64: "- name: Build (Windows ARM64) runs-on: windows-11-arm",
  x64: "- name: Build (Windows x64) runs-on: windows-2022",
};

const owningContext = (lines, index) => {
  let stepName = "";
  let runner = "";
  for (let cursor = index; cursor >= 0; cursor -= 1) {
    const line = lines[cursor].trim();
    if (stepName === "" && line.startsWith("- name:")) stepName = line;
    if (runner === "" && line.startsWith("runs-on:")) runner = line;
    if (stepName !== "" && runner !== "") break;
  }
  return `${stepName} ${runner}`;
};

// Every toolchain file the release, desktop-build and sidecar-test workflows
// feed to CMake. The transcription sidecar ships as a compiled binary, so the
// baseline these files select is the baseline every user's CPU must meet.
const MSVC_F16C_FILE = "packages/rust_transcription/cmake/msvc-f16c.cmake";

const TOOLCHAINS = {
  linux: "packages/rust_transcription/cmake/linux-ci-toolchain.cmake",
  macos: "packages/rust_transcription/cmake/macos-ci-toolchain.cmake",
  windows: "packages/rust_transcription/cmake/windows-ci-toolchain.cmake",
  windowsArm64:
    "packages/rust_transcription/cmake/windows-arm64-ci-toolchain.cmake",
};

// The files above that pin an x86-64 instruction set. The ARM64 file pins an
// ARM architecture level instead, so the SSE and AVX assertions below do not
// describe it and it carries its own.
const X86_TOOLCHAINS = Object.fromEntries(
  Object.entries(TOOLCHAINS).filter(
    ([platform]) => platform !== "windowsArm64",
  ),
);

const ARM_TOOLCHAINS = { windowsArm64: TOOLCHAINS.windowsArm64 };

// ggml has no runtime dispatch between instruction-set variants in this static
// build, so anything in this list becomes a hard requirement of the binary.
// F16C is deliberately absent: it is part of the baseline, because whisper's
// weights are f16 and converting them without it costs roughly seven times the
// decode time. It is asserted as enabled below instead.
const WIDER_THAN_BASELINE = [
  "GGML_AVX2",
  "GGML_AVX_VNNI",
  "GGML_BMI2",
  "GGML_FMA",
  "GGML_AVX512",
  "GGML_AVX512_VBMI",
  "GGML_AVX512_VNNI",
  "GGML_AVX512_BF16",
  "GGML_AMX_TILE",
  "GGML_AMX_INT8",
  "GGML_AMX_BF16",
];

// The expression every cargo cache key must carry.
// Every .cmake file under that directory is a build input: the four toolchain
// files and the MSVC definition hook the Windows toolchain includes.
const TOOLCHAIN_HASH =
  /hashFiles\('packages\/rust_transcription\/cmake\/\*\.cmake'\)/;

const WORKFLOWS = [
  ".github/workflows/build-desktop.yml",
  ".github/workflows/release.yml",
  ".github/workflows/test-package-rust-transcription.yml",
];

// The toolchain each workflow has to feed to CMake. The desktop build and the
// release build every target this repository ships, while the sidecar test
// workflow runs one x86-64 leg per operating system and never compiles the
// Windows ARM64 sidecar.
const WORKFLOW_TOOLCHAINS = {
  ".github/workflows/build-desktop.yml": Object.keys(TOOLCHAINS),
  ".github/workflows/release.yml": Object.keys(TOOLCHAINS),
  ".github/workflows/test-package-rust-transcription.yml": [
    "linux",
    "macos",
    "windows",
  ],
};

describe("transcription sidecar CPU baseline", () => {
  it("separates the Windows ARM64 context from the x64 one", () => {
    assert.match(WINDOWS_CONTEXTS.arm64, PLATFORM_MATCHERS.windowsArm64);
    assert.doesNotMatch(WINDOWS_CONTEXTS.x64, PLATFORM_MATCHERS.windowsArm64);
    assert.match(WINDOWS_CONTEXTS.x64, PLATFORM_MATCHERS.windows);
  });

  for (const [platform, path] of Object.entries(X86_TOOLCHAINS)) {
    it(`disables native tuning in the ${platform} toolchain`, () => {
      const assignments = optionAssignments(
        activeLines(read(path)),
        "GGML_NATIVE",
      );

      assert.ok(
        assignments.length > 0,
        `${platform} must set GGML_NATIVE OFF outside a comment`,
      );
      // Every assignment, not a search for the OFF form: a later
      // `set(GGML_NATIVE ON ...)` would re-enable native tuning and pick the
      // runner's own CPU, while an OFF-only check stayed green.
      for (const line of assignments) {
        assert.ok(
          isOffForm(line, "GGML_NATIVE"),
          `GGML_NATIVE must only ever be set OFF, got: ${line}`,
        );
      }
    });

    it(`pins every instruction set wider than the baseline off in ${platform}`, () => {
      const lines = activeLines(read(path));

      for (const option of WIDER_THAN_BASELINE) {
        // Every assignment, not just a search for ON: CMake accepts TRUE, 1 and
        // YES as true, and a later set() wins, so a second line could re-enable
        // the option while an ON-only check stayed green.
        const assignments = optionAssignments(lines, option);

        assert.ok(
          assignments.length > 0,
          `${option} must be forced off outside a comment; GGML_NATIVE=OFF alone leaves it enabled`,
        );
        for (const line of assignments) {
          assert.ok(
            isOffForm(line, option),
            `${option} must only ever be set OFF, got: ${line}`,
          );
        }
      }
    });

    it(`keeps AVX and F16C enabled as the shipped ${platform} baseline`, () => {
      const lines = activeLines(read(path));

      // The startup guard in src/cpu_requirements.rs names AVX and F16C, so the
      // build and the check have to agree on the same floor.
      assert.ok(
        !optionIsOff(lines, "GGML_AVX"),
        "the shipped baseline cannot be below AVX, which the startup guard requires",
      );
      assert.ok(
        !optionIsOff(lines, "GGML_SSE42"),
        "SSE4.2 is part of the AVX baseline and must not be turned off",
      );

      // F16C is the one extension the baseline adds. GGML_NATIVE=OFF leaves it
      // to ggml's default otherwise, and ggml's default is not a decision this
      // repository made.
      const f16c = optionAssignments(lines, "GGML_F16C");

      assert.ok(
        f16c.length > 0,
        "GGML_F16C must be forced on outside a comment, or ggml's default decides the baseline",
      );
      for (const line of f16c) {
        assert.ok(
          isOnForm(line, "GGML_F16C"),
          `GGML_F16C must only ever be set ON, got: ${line}`,
        );
      }

      // MSVC has no F16C switch and ggml only declares GGML_F16C for compilers
      // that are not MSVC, so the option above is inert there. Without the
      // macro the Windows binary compiles no F16C kernel and the shipped
      // artifact keeps the scalar conversion path the issue measured. The
      // Visual Studio generator also ignores CMAKE_C_FLAGS, so the definition
      // has to arrive through the project hook.
      if (platform === "windows") {
        assert.ok(
          lines.some((line) =>
            line.includes(
              'CMAKE_PROJECT_INCLUDE "${CMAKE_CURRENT_LIST_DIR}/msvc-f16c.cmake"',
            ),
          ),
          "the MSVC build must inject the F16C definition from msvc-f16c.cmake through CMAKE_PROJECT_INCLUDE, because the Visual Studio generator ignores CMAKE_C_FLAGS",
        );
        assert.ok(
          activeLines(read(MSVC_F16C_FILE)).some((line) =>
            line.includes("add_compile_definitions(__F16C__)"),
          ),
          `${MSVC_F16C_FILE} must define __F16C__, or GGML_F16C compiles nothing on MSVC`,
        );
      }
    });
  }

  for (const [platform, path] of Object.entries(ARM_TOOLCHAINS)) {
    it(`pins an ARM architecture level in the ${platform} toolchain`, () => {
      const lines = activeLines(read(path));

      const native = optionAssignments(lines, "GGML_NATIVE");

      assert.ok(
        native.length > 0,
        `${platform} must set GGML_NATIVE OFF outside a comment, or ggml builds for whatever the runner happens to be`,
      );
      for (const line of native) {
        assert.ok(
          isOffForm(line, "GGML_NATIVE"),
          `GGML_NATIVE must only ever be set OFF, got: ${line}`,
        );
      }

      // Without a level, ggml's ARM path falls back to its own default and the
      // baseline stops being a decision this repository made. `native` would
      // undo the GGML_NATIVE line above.
      const arch = optionAssignments(lines, "GGML_CPU_ARM_ARCH");

      assert.ok(
        arch.length > 0,
        `${platform} must name GGML_CPU_ARM_ARCH so the shipped ARM baseline is explicit`,
      );
      for (const line of arch) {
        assert.doesNotMatch(
          line,
          /native/i,
          `GGML_CPU_ARM_ARCH cannot be native, got: ${line}`,
        );
      }
    });
  }

  const toolchainNames = Object.values(TOOLCHAINS).map((path) =>
    path.split("/").at(-1),
  );

  for (const workflow of WORKFLOWS) {
    it(`selects the portable toolchains from ${workflow}`, () => {
      const source = read(workflow);
      const lines = source.split("\n");
      const assignments = toolchainAssignments(source);

      assert.ok(
        assignments.length > 0,
        `${workflow} never sets CMAKE_TOOLCHAIN_FILE, so CMake keeps its default baseline`,
      );
      for (const platform of WORKFLOW_TOOLCHAINS[workflow]) {
        const name = TOOLCHAINS[platform].split("/").at(-1);

        assert.ok(
          assignments.some(({ text }) => text.includes(name)),
          `${workflow} must pass ${name} to CMake`,
        );
      }
      // Every assignment, not the first one that names a toolchain. A release
      // workflow sets the variable once to verify the baseline and once to
      // build, so checking the first would let the build step export another
      // platform's file and still pass.
      for (const { text, index } of assignments) {
        const name = toolchainNames.find((candidate) =>
          text.includes(candidate),
        );

        assert.ok(
          name,
          `${workflow} points CMAKE_TOOLCHAIN_FILE somewhere else: ${text}`,
        );

        const platform = Object.keys(TOOLCHAINS).find((candidate) =>
          TOOLCHAINS[candidate].endsWith(name),
        );

        // A Linux job that exported the macOS file would satisfy a name-only
        // search while shipping the wrong baseline.
        assert.match(
          owningContext(lines, index),
          PLATFORM_MATCHERS[platform],
          `${workflow} sets ${name} in a step that does not belong to ${platform}: ${text}`,
        );
      }
    });
  }

  for (const workflow of WORKFLOWS) {
    it(`retires the cargo cache when the baseline changes in ${workflow}`, () => {
      const source = read(workflow);
      const keys = rustCacheKeys(source);

      assert.ok(
        keys.length > 0,
        `${workflow} caches cargo without Swatinem/rust-cache`,
      );
      // whisper-rs-sys declares no rerun-if-env-changed for the toolchain, so a
      // restored target directory keeps the instruction set of the run that
      // filled it. Every cache key has to carry the toolchain content, or the
      // fix reaches CI on a fresh runner and never reaches a cached release
      // build: release.yml fills a verification cache and a build cache, and
      // one untracked key is enough to ship the old baseline.
      for (const key of keys) {
        assert.ok(
          key,
          `${workflow} has a rust-cache step with no key, so the toolchain cannot retire it`,
        );
        assert.match(
          key,
          TOOLCHAIN_HASH,
          `${workflow} must hash the toolchain files into every cargo cache key, got: ${key}`,
        );
      }
    });
  }

  it("lets the sidecar build inherit the toolchain from the environment", () => {
    const source = read("apps/desktop/scripts/prepare-sidecars.mjs");
    const cargoSpawn = source.slice(
      source.indexOf("spawnSync(command, args"),
      source.indexOf("spawnSync(command, args") + 200,
    );

    // CMake reads CMAKE_TOOLCHAIN_FILE from the environment, so the cargo
    // child has to inherit it. An explicit env object here would silently
    // drop the variable and rebuild the sidecar for the runner's own CPU.
    assert.ok(
      cargoSpawn.includes('stdio: "inherit"'),
      "the sidecar build should still spawn cargo directly",
    );
    assert.doesNotMatch(
      cargoSpawn,
      /\benv:/,
      "the cargo spawn must inherit CMAKE_TOOLCHAIN_FILE rather than pass its own env",
    );
  });

  it("runs where a pull request can fail it, not only after merge", () => {
    const workflow = ".github/workflows/test-package-rust-transcription.yml";
    const source = read(workflow);

    assert.match(
      source,
      /^ {2}pull_request:$/m,
      `${workflow} must run on pull_request; a push-only home judges a changed baseline after the merge`,
    );
    assert.match(
      source,
      /run: node --test scripts\/ci\/portable-cpu-baseline\.test\.mjs/,
      `${workflow} must run the baseline guard`,
    );
    // Both filters have to name this file: an edit to the guard is exactly the
    // change that would otherwise not start the job that reads it.
    const filters = source.match(/^ {4}paths:\n(?: {6}- "[^"]+"\n)+/gm) ?? [];

    assert.ok(
      filters.length >= 2,
      `${workflow} should filter both events by path`,
    );
    for (const filter of filters) {
      assert.match(
        filter,
        /"scripts\/ci\/portable-cpu-baseline\.test\.mjs"/,
        `${workflow} must list the guard in every paths filter`,
      );
    }
  });

  // The checks above read the repository, so these fixtures prove each one
  // still discriminates: a helper that accepted everything would leave every
  // assertion above green.
  it("rejects a later GGML_NATIVE assignment that enables native tuning", () => {
    const assignments = optionAssignments(
      activeLines(
        'set(GGML_NATIVE OFF CACHE BOOL "" FORCE)\nset(GGML_NATIVE ON CACHE BOOL "" FORCE)\n',
      ),
      "GGML_NATIVE",
    );

    assert.equal(assignments.length, 2);
    assert.ok(
      assignments.some((line) => !isOffForm(line, "GGML_NATIVE")),
      "an OFF-only check would accept this toolchain",
    );
  });

  it("reads an uppercase SET() as the assignment CMake sees", () => {
    const assignments = optionAssignments(
      activeLines(
        'set(GGML_AVX2 OFF CACHE BOOL "" FORCE)\nSET(GGML_AVX2 ON CACHE BOOL "" FORCE)\n',
      ),
      "GGML_AVX2",
    );

    assert.equal(assignments.length, 2);
    assert.ok(
      assignments.some((line) => !isOffForm(line, "GGML_AVX2")),
      "a case-sensitive match would miss the uppercase line entirely",
    );
  });

  it("validates every toolchain assignment against its own platform", () => {
    const source = [
      "jobs:",
      "  verify:",
      "    runs-on: ubuntu-latest",
      "    steps:",
      "      - name: Verify the baseline",
      "        env:",
      "          CMAKE_TOOLCHAIN_FILE: packages/rust_transcription/cmake/linux-ci-toolchain.cmake",
      "  build:",
      "    runs-on: macos-latest",
      "    steps:",
      "      - name: Build",
      "        env:",
      "          CMAKE_TOOLCHAIN_FILE: packages/rust_transcription/cmake/linux-ci-toolchain.cmake",
    ].join("\n");
    const lines = source.split("\n");
    const misowned = toolchainAssignments(source).filter(
      ({ text, index }) =>
        text.includes("linux-ci-toolchain.cmake") &&
        !PLATFORM_MATCHERS.linux.test(owningContext(lines, index)),
    );

    // The first assignment is the one a `find` would pick, and it is correct.
    // Only the second one is wrong, which is the case that used to pass.
    assert.equal(misowned.length, 1);
  });

  it("checks every rust-cache step rather than one matching key", () => {
    const source = [
      "    steps:",
      "      - name: Cache verify",
      "        uses: Swatinem/rust-cache@49a0bdc70d2e1b713ca9e2869b211fcce03d3c1c # v2",
      "        with:",
      "          key: verify-${{ hashFiles('packages/rust_transcription/cmake/*.cmake') }}",
      "      - name: Cache build",
      "        uses: Swatinem/rust-cache@49a0bdc70d2e1b713ca9e2869b211fcce03d3c1c # v2",
      "        with:",
      "          workspaces: |",
      "            apps/desktop/src-tauri -> target",
      "          key: build-only",
    ].join("\n");
    const keys = rustCacheKeys(source);

    assert.equal(keys.length, 2);
    // The tracked key satisfies the glob and the untracked one does not, so a
    // `some` that stops at the first step is caught: only reading every step
    // reaches the key that fails.
    assert.ok(
      TOOLCHAIN_HASH.test(keys[0]),
      "the tracked sample key has to carry the toolchain glob",
    );
    assert.ok(
      keys.some((key) => key && !TOOLCHAIN_HASH.test(key)),
      "a single `some` over the file would accept the untracked build cache",
    );
  });

  it("documents the AVX plus F16C requirement next to the startup guard", () => {
    const guard = read("packages/rust_transcription/src/cpu_requirements.rs");

    assert.match(guard, /REQUIRED_X86_FEATURE: &str = "AVX and F16C"/);
    // The message and the detection have to name the same extensions as the
    // toolchain files, or the guard passes a CPU the binary faults on.
    assert.match(guard, /is_x86_feature_detected!\("f16c"\)/);
    // The startup message has to name the instruction the CPU lacks, not the
    // whole build baseline, or a Sandy Bridge owner is told to replace a CPU
    // that only misses F16C.
    assert.match(guard, /\(true, false\) => Some\("F16C"\)/);
    assert.match(guard, /\(false, true\) => Some\("AVX"\)/);
    assert.match(
      read("packages/rust_transcription/src/lib.rs"),
      /cpu_requirements::check\(\)\?;/,
    );
  });
});
