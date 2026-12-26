#!/usr/bin/env bash
# Rebuild the offline Rust toolchain for the Arena sandbox.
#
# /tmp is wiped between turns, so every command that needs cargo has to run after
# this script in the same shell:
#
#   . ./setup-toolchain.sh && <cargo command>
#
# Sources: engineering/rust-toolchain.md and FETCH.md on the vendor/sandbox-toolchain
# branch. Nothing here needs a host outside the sandbox allowlist; the payload comes
# from the repository itself.
set -eu

# `set -e` does not fire inside an AND-OR list, and the documented invocation is
# `. ./setup-toolchain.sh && <cargo command>` -- so the whole script runs as the
# left side of `&&` and a failed step would not stop it. Every step that matters
# therefore reports its own failure, and the script says whether it is ready
# rather than letting the caller assume it.
#
# `return` only works when this file is sourced, and `exit` only when it is
# executed; the pair below does both. It has to be used at top level, not from
# inside a function, or `return` would leave the function instead of the script.
_fail() {
  echo "setup-toolchain: $1" >&2
}

SV=/tmp/vend
PREFIX=/tmp/rust-tools
# Private so the sandbox never writes into the developer's own Cargo state.
CARGO_HOME=/tmp/cargo-home
export CARGO_HOME
REPO=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)

# The channel the payload carries, read from the tarball name rather than
# assumed. The payload ships exactly one Rust channel and rust-toolchain.toml
# pins one; when they differ, every `cargo` command refuses every crate with
# "requires rustc 1.NN" hundreds of lines into a build, and on an offline host
# rustup cannot fetch the pinned one either. The pair below names the mismatch
# before the install instead of after it.
payload_rust_version() {
  local _t
  _t=$(ls "$SV"/rust/toolchain/rustc-*.tar.xz 2>/dev/null | head -1) || return 1
  [ -n "$_t" ] || return 1
  _t=${_t##*/rustc-}
  printf '%s\n' "${_t%%-*}"
}

pinned_rust_version() {
  sed -n 's/^channel *= *"\([^"]*\)".*/\1/p' "$REPO/rust-toolchain.toml" 2>/dev/null | head -1
}

# Quiet form of the pin comparison. The cached payload is checked with this one,
# because a cached mismatch is a reason to refresh rather than a reason to stop:
# the fetch, the copy and the install all run after it.
payload_matches_pin() {
  local _pin
  [ -n "$PAYLOAD_RUST" ] || return 0
  _pin=$(pinned_rust_version) || return 0
  [ -n "$_pin" ] || return 0
  [ "$_pin" = "$PAYLOAD_RUST" ]
}

assert_payload_matches_pin() {
  local _pin
  payload_matches_pin && return 0
  _pin=$(pinned_rust_version) || return 0
  [ -n "$_pin" ] || return 0
  _fail "the vendored payload ships rust $PAYLOAD_RUST but rust-toolchain.toml pins $_pin; rebuild vendor/sandbox-toolchain at $_pin (docs/sandbox-toolchain-vendor-spec.md) or point MAUSVOICE_PAYLOAD_SOURCE at a tree that carries it"
  return 1
}

# Whether the toolchain is *complete*, not merely present. `cargo` on its own is
# not enough: an install that failed after the binaries landed leaves the
# cross-target standard libraries, the vendor tree and the sysroot missing, and a
# second run that saw `$PREFIX/bin/cargo` and skipped the whole block would then
# announce a toolchain that cannot build the workspace. Each piece below is
# checked where it is used, so a retry fills in whatever the last run did not.
# A directory existing is not the same as its extraction having finished: an
# interrupted `tar` leaves a partly-written tree that looks complete by name, and
# the next run would skip the step and report readiness over it. Each unpacked
# tree therefore gets a marker written only after `tar` succeeded, and the marker
# -- not the directory -- is what the retry check asks for.
# The tip the remote publishes, or nothing when the host cannot reach it. Used
# only to notice a new delivery. The wait is bounded on every host, because the
# probe runs on the fast path and a stalled remote must not hold it: `timeout`
# is GNU coreutils that macOS does not ship, so a watchdog bounds the call
# instead of a tool the host may lack. The probe never prompts for credentials.
_payload_tip() {
  _url=$(git -C "$REPO" remote get-url origin 2>/dev/null) || return 0
  _out=$(mktemp)
  GIT_TERMINAL_PROMPT=0 GIT_ASKPASS=/bin/true \
    git ls-remote "$_url" refs/heads/vendor/sandbox-toolchain >"$_out" 2>/dev/null &
  _pid=$!
  ( sleep 10; kill "$_pid" 2>/dev/null ) >/dev/null 2>&1 &
  _watch=$!
  wait "$_pid" 2>/dev/null || true
  kill "$_watch" 2>/dev/null || true
  cut -f1 "$_out"
  rm -f "$_out"
}

# The payload stores some soname symlinks as small regular files that hold the
# target name, in the sysroot and in runtime-libs alike. A runtime lookup of one
# fails with `file too short`, which is how a missing `libatomic.so.1` reads.
# Rewriting them before the copy is what makes the copied tree usable.
# A soname target is a bare file name, so a file under 200 bytes that names one
# cannot be a library: the smallest real object in the tree is orders of
# magnitude larger. The bound separates the two without reading every file.
_SONAME_TEXT_MAX_BYTES=200
_repair_soname_links() {
  [ -d "$1" ] || return 0
  find "$1" -type f -size "-${_SONAME_TEXT_MAX_BYTES}c" -name '*.so*' 2>/dev/null | while read -r _link; do
    _target=$(cat "$_link" 2>/dev/null) || continue
    case "$_target" in
      */*|'') continue ;;
      *.so|*.so.*) ;;
      *) continue ;;
    esac
    [ -f "$(dirname "$_link")/$_target" ] || continue
    ln -sf "$_target" "$_link"
  done
}

toolchain_installed() {
  [ -x "$PREFIX/bin/cargo" ] &&
    [ -f "$PREFIX/.install-complete" ] &&
    [ -f /tmp/cargo-vendor/.unpack-complete ] &&
    [ -f /tmp/sysroot/.unpack-complete ] &&
    [ -f "$CARGO_HOME/config.toml" ] &&
    # The payload itself belongs in this list. Every other check reads something
    # the payload produced, so with /tmp/vend gone and the outputs intact, setup
    # would skip the fetch and then fail on the missing source -- and no later run
    # would refetch it, so the failure repeated until the payload came back.
    [ -f "$SV/rust/cargo-config.toml" ] &&
    [ -d "$SV/rust/toolchain" ] &&
    # The native payloads, for the same reason as the cargo config: a run that
    # installed the toolchain but not these would report ready and then send the
    # two transcription `build.rs` scripts to a blocked host.
    [ -d "$SV/native" ] &&
    # A marker written by an older delivery satisfies every path above, and the
    # cargo vendor archive keeps its name across deliveries, so a crate the base
    # merge added would never arrive. The stamp records the vendor pin that was
    # unpacked, and a payload whose pin differs refreshes while the fast path
    # still holds when they match.
    [ -f /tmp/.payload-vendor-stamp ] &&
    [ "$(cat /tmp/.payload-vendor-stamp 2>/dev/null)" = "$(sha256sum "$SV/rust/Cargo.lock.sha256" 2>/dev/null | cut -d' ' -f1)" ] &&
    # The channel the installed binaries came from, for the reason above: an
    # install of another channel satisfies every path check, so without the stamp
    # a cached payload from an earlier delivery is skipped and the build fails
    # later on `rust-version`. A pin that cannot be read leaves the check open.
    { _pin=$(pinned_rust_version); [ -z "$_pin" ] || [ "$(cat /tmp/.payload-rust-stamp 2>/dev/null)" = "$_pin" ]; } || return 1
  # A warm /tmp keeps the payload it fetched, and every file in a new delivery
  # keeps its name, so a stamp written from the local copy can never see a new
  # one. Comparing the remote tip is what makes a delivery arrive.
  _tip=$(_payload_tip)
  [ -z "$_tip" ] || [ "$_tip" = "$(cat /tmp/.payload-tip 2>/dev/null)" ]
}

PAYLOAD_RUST=$(payload_rust_version || true)
if [ -n "$PAYLOAD_RUST" ] && ! payload_matches_pin; then
  # A cached payload from an earlier delivery must not stop the run that would
  # replace it. The readiness check below compares the installed channel with the
  # pin, so a mismatch reaches the fetch or copy, and the check after the install
  # names it if the replacement still ships the wrong channel.
  echo "== cached payload ships rust $PAYLOAD_RUST, not the pinned $(pinned_rust_version); refreshing ==" >&2
fi

if ! toolchain_installed; then
  echo "== fetching the vendored payload ==" >&2
  mkdir -p "$SV"
  # Fetched into a bare repository under /tmp, not into the checkout. A
  # `git fetch` inside the checkout writes a multi-gigabyte packfile into
  # `.git/objects/pack`, which counts against the workspace snapshot cap and
  # can fail the session. The bare copy is thrown away with /tmp.
  rm -rf /tmp/vend-repo
  # Extracted into a staging tree and published by rename. Unpacking over the
  # previous delivery leaves every file the new one no longer ships, so a
  # retired artifact would stay on disk and be picked up by name.
  rm -rf "$SV.staging"
  mkdir -p "$SV.staging"
  if [ -n "${MAUSVOICE_PAYLOAD_SOURCE:-}" ]; then
    # A tree that already holds the payload, for a host that cannot fetch the
    # branch or a session that downloaded only the groups it needs. The tree is
    # copied rather than used in place, so a partial source cannot satisfy the
    # install checks and leave a later step reading a missing group.
    [ -d "$MAUSVOICE_PAYLOAD_SOURCE" ] || {
      rm -rf "$SV.staging"
      _fail "MAUSVOICE_PAYLOAD_SOURCE does not name a directory"
      return 1 2>/dev/null || exit 1
    }
    cp -a "$MAUSVOICE_PAYLOAD_SOURCE"/. "$SV.staging"/ || {
      rm -rf "$SV.staging"
      _fail "could not copy the vendored payload from MAUSVOICE_PAYLOAD_SOURCE"
      return 1 2>/dev/null || exit 1
    }
  else
    ( git init -q --bare /tmp/vend-repo \
      && GIT_TERMINAL_PROMPT=0 git -C /tmp/vend-repo fetch --depth=1 \
           "$(git -C "$REPO" remote get-url origin)" vendor/sandbox-toolchain >/dev/null 2>&1 \
      && git -C /tmp/vend-repo archive FETCH_HEAD \
           rust system native drivers models runtime-libs ui node | tar -x -C "$SV.staging" ) || {
      rm -rf "$SV.staging"
      _fail "could not fetch the vendored payload from vendor/sandbox-toolchain"
      return 1 2>/dev/null || exit 1
    }
  fi
  rm -rf "$SV"
  mv "$SV.staging" "$SV"
  if [ -n "${MAUSVOICE_PAYLOAD_SOURCE:-}" ]; then
    # The tip probe keeps the fast path from refetching on the next run. It is
    # empty on a host that cannot reach the remote, and the copy repeats then.
    _payload_tip > /tmp/.payload-tip
  else
    git -C /tmp/vend-repo rev-parse FETCH_HEAD > /tmp/.payload-tip
    rm -rf /tmp/vend-repo
  fi

  PAYLOAD_RUST=$(payload_rust_version || true)
  assert_payload_matches_pin || { return 1 2>/dev/null || exit 1; }
  echo "== installing rust $PAYLOAD_RUST ==" >&2
  mkdir -p "$PREFIX"
  for t in "$SV"/rust/toolchain/*-"$PAYLOAD_RUST"-*.tar.xz; do
    d=$(mktemp -d)
    tar xJf "$t" -C "$d" || {
      _fail "could not unpack $t"
      return 1 2>/dev/null || exit 1
    }
    "$d"/*/install.sh --prefix="$PREFIX" --disable-ldconfig >/dev/null || {
      _fail "could not install the $PAYLOAD_RUST toolchain from $t"
      return 1 2>/dev/null || exit 1
    }
    rm -rf "$d"
  done

  echo "== cross-target standard libraries ==" >&2
  for t in x86_64-pc-windows-msvc aarch64-apple-darwin x86_64-pc-windows-gnu; do
    d=$(mktemp -d)
    tar xJf "$SV/rust/targets/$t/rust-std-$PAYLOAD_RUST.tar.xz" -C "$d" || {
      _fail "could not unpack the $t standard library"
      return 1 2>/dev/null || exit 1
    }
    cp -r "$d"/rust-std-"$PAYLOAD_RUST"-"$t"/rust-std-"$t"/lib/rustlib/"$t" "$PREFIX"/lib/rustlib/ || {
      _fail "could not install the $t standard library"
      return 1 2>/dev/null || exit 1
    }
    rm -rf "$d"
  done

  # The binaries, the cross-target libraries and the marker that says both landed
  # are written by the loop above and the loop before it, so the marker after them
  # is what makes a partial install visible to the retry check.
  : > "$PREFIX/.install-complete"
  printf '%s\n' "$PAYLOAD_RUST" > /tmp/.payload-rust-stamp

  echo "== unpacking the cargo vendor tree ==" >&2
  cat "$SV"/rust/cargo-vendor.tar.xz.part-* > /tmp/cargo-vendor.tar.xz || {
    _fail "could not assemble the cargo vendor archive"
    return 1 2>/dev/null || exit 1
  }
  rm -rf /tmp/cargo-vendor
  mkdir -p /tmp/cargo-vendor
  tar xJf /tmp/cargo-vendor.tar.xz -C /tmp/cargo-vendor || {
    _fail "could not unpack the cargo vendor tree"
    return 1 2>/dev/null || exit 1
  }
  rm -f /tmp/cargo-vendor.tar.xz
  : > /tmp/cargo-vendor/.unpack-complete
  sha256sum "$SV/rust/Cargo.lock.sha256" | cut -d' ' -f1 > /tmp/.payload-vendor-stamp
fi

# Joined files and the extracted pnpm store belong to one delivery. A new one
# reuses every name, so existence alone would keep the previous artifact and the
# launchers would run it. The revision marker retires both, and the loops below
# rebuild them from the files now on disk.
_payload_revision() {
  # An empty tip file is what `_payload_tip` leaves on a host that cannot reach
  # the remote, and reading it as a revision would make every derived artifact
  # look current for ever. Fall through to the lock hash instead.
  if [ -s /tmp/.payload-tip ]; then
    cat /tmp/.payload-tip
  else
    sha256sum "$SV/rust/Cargo.lock.sha256" 2>/dev/null | cut -d' ' -f1
  fi
}

_retire_stale_derived() {
  _rev=$(_payload_revision)
  [ -n "$_rev" ] || return 0
  [ "$(cat /tmp/.derived-revision 2>/dev/null)" != "$_rev" ] || return 0
  for dir in "$SV/system/tools" "$SV/models" "$SV/node"; do
    [ -d "$dir" ] || continue
    find "$dir" -name '*.part-00' -type f | while read -r first; do
      rm -f "${first%.part-00}"
    done
  done
  rm -rf "$SV/node/store"
  echo "$_rev" > /tmp/.derived-revision
}

_retire_stale_derived

# Outside the install guard on purpose. The guard reports ready from markers the
# install writes, and a run interrupted after extraction but before the join
# leaves `.part-NN` behind with the markers in place, so a retry would skip the
# step and every launcher would keep pointing at a file that does not exist. The
# loop is idempotent: it skips a group whose joined file is already there.
for dir in "$SV/system/tools" "$SV/models" "$SV/node"; do
  [ -d "$dir" ] || continue
  find "$dir" -name '*.part-00' -type f | while read -r first; do
    base=${first%.part-00}
    if [ ! -f "$base" ]; then
      cat "$base".part-* > "$base.joined" || exit 1
      chmod --reference="$first" "$base.joined" || exit 1
      # A split part is committed 100644 unless it was executable in the tree it
      # came from, and chromium is the one joined binary the payload runs. A
      # join that inherits 0644 leaves the browser present and unrunnable, which
      # is what the readiness check reports as "parts not joined".
      case "$base" in */lib/chromium/chromium) chmod 0755 "$base.joined" ;; esac
      mv "$base.joined" "$base" || exit 1
    fi
    # Outside the guard: a join performed by an earlier version of this script
    # with the same payload revision left the browser at 0644, and the
    # revision-keyed retire step does not remove it because nothing changed.
    case "$base" in */lib/chromium/chromium) [ -x "$base" ] || chmod 0755 "$base" ;; esac
  done || {
    _fail "could not join the split files under $dir"
    return 1 2>/dev/null || exit 1
  }
done

# The pnpm store is a 320 MB archive rather than 40,000 loose files, because a
# loose tree that size costs a clone minutes and defeats the pack. Extracted only
# when absent, so a retry after a partial extraction redoes it.
if [ -f "$SV/node/store.tar.xz" ] && [ ! -d "$SV/node/store/v10" ]; then
  echo "== unpacking the pnpm store ==" >&2
  rm -rf "$SV/node/store.staging"
  mkdir -p "$SV/node/store.staging"
  tar xJf "$SV/node/store.tar.xz" -C "$SV/node/store.staging" || {
    _fail "could not unpack the pnpm store archive"
    return 1 2>/dev/null || exit 1
  }
  rm -rf "$SV/node/store"
  mv "$SV/node/store.staging" "$SV/node/store" || {
    _fail "could not publish the pnpm store"
    return 1 2>/dev/null || exit 1
  }
fi

# Cargo's config lives in a sandbox-private CARGO_HOME, not $HOME/.cargo.
# Writing $HOME/.cargo/config.toml would replace a developer's own file -- and the
# replacement points at /tmp/cargo-vendor, which does not outlive the sandbox, so
# every later Cargo command would fail against a config that had destroyed the
# working one. A separate home keeps the sandbox self-contained.
#
# Seeded outside the install guard: the toolchain may already be unpacked while
# this home is not, and a Cargo run without the vendor config goes to the network.
# Compared against the payload rather than merely checked for existence: a file
# that is present but not the payload is exactly what a copy interrupted by a full
# disk leaves behind, and skipping on "it exists" would carry that forward forever.
config_is_current() {
  [ -f "$CARGO_HOME/config.toml" ] &&
    [ -f "$SV/rust/cargo-config.toml" ] &&
    cmp -s "$SV/rust/cargo-config.toml" "$CARGO_HOME/config.toml"
}

if ! config_is_current; then
  mkdir -p "$CARGO_HOME" || {
    _fail "could not create $CARGO_HOME"
    return 1 2>/dev/null || exit 1
  }
  if [ -f "$SV/rust/cargo-config.toml" ]; then
    # Checked because an unguarded failure here reports readiness without the
    # vendor config, and every later Cargo command then goes to the network.
    # Staged and renamed: a copy that fails halfway leaves a truncated file that
    # the existence check above would accept on the next run, and Cargo would then
    # read a config that parses to nothing.
    cp "$SV/rust/cargo-config.toml" "$CARGO_HOME/config.toml.tmp" || {
      _fail "could not stage the cargo config in $CARGO_HOME"
      return 1 2>/dev/null || exit 1
    }
    mv "$CARGO_HOME/config.toml.tmp" "$CARGO_HOME/config.toml" || {
      _fail "could not install the cargo config into $CARGO_HOME"
      return 1 2>/dev/null || exit 1
    }
  else
    _fail "cargo config missing at $SV/rust/cargo-config.toml"
    return 1 2>/dev/null || exit 1
  fi
fi

if [ ! -f /tmp/sysroot/.unpack-complete ]; then
  echo "== joining the debian sysroot ==" >&2
  cat "$SV"/system/debian12-dev-sysroot.tar.xz.part-* > /tmp/sysroot.tar.xz || {
    _fail "could not assemble the sysroot archive"
    return 1 2>/dev/null || exit 1
  }
  # Staged, then published: an interrupted extraction must not leave a tree that
  # satisfies the check above, or the next run skips the step and reports a
  # sysroot that is missing whatever the interrupted `tar` had not reached yet.
  rm -rf /tmp/sysroot.staging
  mkdir -p /tmp/sysroot.staging
  tar xJf /tmp/sysroot.tar.xz -C /tmp/sysroot.staging || {
    _fail "could not unpack the debian sysroot"
    return 1 2>/dev/null || exit 1
  }
  rm -f /tmp/sysroot.tar.xz
  rm -rf /tmp/sysroot
  mv /tmp/sysroot.staging /tmp/sysroot || {
    _fail "could not publish the debian sysroot"
    return 1 2>/dev/null || exit 1
  }
  _repair_soname_links /tmp/sysroot
  : > /tmp/sysroot/.unpack-complete
fi

# The dev sysroot carries no runnable libc, so a binary linked against it dies on
# the first load. `runtime-libs` is the missing closure. Copying it into the
# sysroot is what lets the linker resolve `libc.so.6`, `libz.so.1` and
# `libgcc_s.so.1` through `--sysroot`; running those binaries still goes through
# `runtime-libs/bin/run-with-runtime`, because the host loader and the bundled
# libc are a mismatched pair. Copied rather than linked so a later payload
# refresh cannot leave the sysroot pointing at a tree that moved.
if [ -d "$SV/runtime-libs" ]; then
  _repair_soname_links "$SV/runtime-libs"
  for d in lib usr/lib; do
    [ -d "$SV/runtime-libs/$d" ] || continue
    # Overwrite rather than skip. The copy runs on every invocation, so a
    # refreshed payload has to replace the files the previous one left in the
    # sysroot, and a copy that cannot write has to stop the run instead of
    # leaving a half refreshed tree behind.
    cp -a "$SV/runtime-libs/$d/." "/tmp/sysroot/$d/" || {
      _fail "could not copy runtime-libs/$d into the sysroot"
      return 1 2>/dev/null || exit 1
    }
  done
fi

# openssl-sys reads $OPENSSL_DIR, and Debian keeps the generated config header in
# the multiarch include directory, so an include path that only reaches
# /usr/include cannot find openssl/opensslconf.h. A prefix that links the sysroot
# include and lib trees and carries the multiarch header is what its build script
# needs; without it `cargo build` for rust_transcription fails inside openssl-sys.
if [ -d /tmp/sysroot/usr/include/openssl ]; then
  cp -an /tmp/sysroot/usr/include/x86_64-linux-gnu/openssl/. \
    /tmp/sysroot/usr/include/openssl/ || {
    _fail "could not copy the multiarch openssl headers"
    return 1 2>/dev/null || exit 1
  }
  mkdir -p /tmp/openssl
  [ -e /tmp/openssl/include ] ||
    ln -s /tmp/sysroot/usr/include /tmp/openssl/include
  [ -e /tmp/openssl/lib ] ||
    ln -s /tmp/sysroot/usr/lib/x86_64-linux-gnu /tmp/openssl/lib
  export OPENSSL_DIR=/tmp/openssl
fi

# bindgen loads libclang through the host loader, and libclang links libLLVM-14
# from the multiarch directory, which also carries libc. Copying the LLVM library
# beside libclang lets one narrow directory go on the loader path instead of the
# directory that would shadow the host libc.
if [ -d /tmp/sysroot/usr/lib/llvm-14/lib ]; then
  for f in /tmp/sysroot/usr/lib/x86_64-linux-gnu/libLLVM-14.so.1*; do
    [ -e "$f" ] || continue
    cp -an "$f" /tmp/sysroot/usr/lib/llvm-14/lib/ || {
      _fail "could not copy $(basename "$f") beside libclang"
      return 1 2>/dev/null || exit 1
    }
  done
  export LIBCLANG_PATH=/tmp/sysroot/usr/lib/llvm-14/lib
  export LD_LIBRARY_PATH="$LIBCLANG_PATH${LD_LIBRARY_PATH:+:$LD_LIBRARY_PATH}"
fi

# The ONNX Runtime library, unpacked from the payload archive. Its `build.rs`
# would download this from a GitHub Release the sandbox cannot reach, and it wants
# a path to the library file rather than to the archive, so the `.tgz` is opened
# here. Staged and published with a marker, for the same reason as the sysroot: a
# half-written tree must not satisfy the retry check.
if [ ! -f /tmp/ort/.unpack-complete ]; then
  echo "== unpacking onnxruntime ==" >&2
  rm -rf /tmp/ort.staging
  mkdir -p /tmp/ort.staging
  tar xzf "$SV"/native/onnxruntime/onnxruntime-linux-x64-*.tgz -C /tmp/ort.staging || {
    _fail "could not unpack the onnxruntime archive"
    return 1 2>/dev/null || exit 1
  }
  rm -rf /tmp/ort
  mv /tmp/ort.staging /tmp/ort || {
    _fail "could not publish the onnxruntime tree"
    return 1 2>/dev/null || exit 1
  }
  : > /tmp/ort/.unpack-complete
fi

export PATH="$PREFIX/bin:$SV/system/tools/bin:$PATH"
# The sysroot's library directory sits on the loader path because the host has
# no libpulse. That is only safe while the sysroot carries no libc of its own.
# Once it does, every host tool loads the older glibc and dies with
# "version `GLIBC_2.38' not found". `runtime-libs` is therefore never put on the
# global loader path: it holds the bundled libc, and a host loader that loads it
# aborts. Its own launcher starts the bundled loader with both trees instead, and
# `CARGO_TARGET_*_RUNNER` routes every test binary through that launcher.
if [ -e /tmp/sysroot/usr/lib/x86_64-linux-gnu/libc.so.6 ]; then
  SYSROOT_LIBS=""
else
  SYSROOT_LIBS="/tmp/sysroot/usr/lib/x86_64-linux-gnu:/tmp/sysroot/lib/x86_64-linux-gnu:"
fi
# The sysroot keeps libpulsecommon one directory below the one the loader
# searches, so a test binary that links libpulse dies with
# "libpulsecommon-16.1.so: cannot open shared object file".
# A shell that sourced an earlier run still carries the sysroot directories in
# `LD_LIBRARY_PATH`. Re-appending them once the sysroot grew its own libc is how
# a host tool ends up on the older loader, so the inherited copies are dropped
# before the path is rebuilt. Unrelated caller entries survive. The pulseaudio
# subdirectory is kept because it holds no libc.
_inherited_libs=$(
  IFS=:
  set -f
  out=""
  for _dir in ${LD_LIBRARY_PATH:-}; do
    case "$_dir" in
      /tmp/sysroot/usr/lib/x86_64-linux-gnu | /tmp/sysroot/lib/x86_64-linux-gnu) continue ;;
    esac
    out="${out:+$out:}$_dir"
  done
  printf '%s' "$out"
)
export LD_LIBRARY_PATH="$PREFIX/lib:/tmp/sysroot/usr/lib/x86_64-linux-gnu/pulseaudio:${SYSROOT_LIBS}${_inherited_libs:+$_inherited_libs}"
unset _inherited_libs
unset SYSROOT_LIBS
export CARGO_TARGET_DIR=/tmp/target
export CARGO_NET_OFFLINE=true
export PKG_CONFIG="$SV/system/tools/bin/pkg-config"
export PKG_CONFIG_SYSROOT_DIR=/tmp/sysroot
export PKG_CONFIG_PATH=/tmp/sysroot/usr/lib/x86_64-linux-gnu/pkgconfig:/tmp/sysroot/usr/share/pkgconfig
export LIBCLANG_PATH=/tmp/sysroot/usr/lib/llvm-14/lib

# The two native archives the transcription `build.rs` scripts would otherwise
# download from GitHub Releases, which the sandbox cannot reach. Pointing at the
# payload keeps both builds offline. `MAUSVOICE_ORT_DYLIB_PATH` is a file, and the
# archive's `.so` is a symlink, so the check follows it. `SHERPA_ONNX_ARCHIVE_DIR`
# is the directory holding the archive, so `build.rs` still verifies its digest.
export MAUSVOICE_ORT_DYLIB_PATH="$(find /tmp/ort -name libonnxruntime.so | head -1)"
[ -f "$MAUSVOICE_ORT_DYLIB_PATH" ] || {
  _fail "onnxruntime library not found under /tmp/ort"
  return 1 2>/dev/null || exit 1
}
export SHERPA_ONNX_ARCHIVE_DIR="$SV/native/sherpa-onnx"

# `test:secret-scan` trusts three absolute paths and ignores PATH, so a scanner
# in the payload is invisible to it. Install it where the script looks, and use
# the script's digest-verified override when /usr is read-only.
if [ -x "$SV/system/tools/bin/gitleaks" ]; then
  if [ -w /usr/local/bin ] && cp "$SV/system/tools/bin/gitleaks" /usr/local/bin/gitleaks 2>/dev/null; then
    chmod 0755 /usr/local/bin/gitleaks
  else
    export MAUSVOICE_GITLEAKS_BIN="$SV/system/tools/bin/gitleaks"
  fi
fi

# Xvfb, WebKit and Mesa each resolve one path by absolute name, so a copy that
# lives only under the sysroot is invisible to them: Xvfb dies with "Failed to
# activate virtual core keyboard", WebKit with "Failed to spawn child process
# .../WebKitNetworkProcess", and the web process aborts with "Could not create
# default EGL display". Link or install each one, with sudo only when the
# directory is not writable by the current user, and say so when neither works.
_host_install() {
  _src=$1
  _dst=$2
  [ -e "$_dst" ] && return 0
  [ -e "$_src" ] || return 0
  _parent=$(dirname "$_dst")
  if [ -w "$_parent" ]; then
    ln -sfn "$_src" "$_dst" && return 0
  fi
  if command -v sudo >/dev/null 2>&1 && sudo -n true 2>/dev/null; then
    sudo -n mkdir -p "$_parent" && sudo -n ln -sfn "$_src" "$_dst" && return 0
  fi
  return 1
}

if [ ! -x /usr/bin/xkbcomp ] || [ ! -d /usr/share/X11/xkb ]; then
  if [ -w /usr/bin ] && [ -w /usr/share ]; then
    cp /tmp/sysroot/usr/bin/xkbcomp /usr/bin/xkbcomp 2>/dev/null || true
    mkdir -p /usr/share/X11 2>/dev/null || true
    cp -r /tmp/sysroot/usr/share/X11/xkb /usr/share/X11/ 2>/dev/null || true
  elif command -v sudo >/dev/null 2>&1 && sudo -n true 2>/dev/null; then
    sudo -n install -m 0755 /tmp/sysroot/usr/bin/xkbcomp /usr/bin/xkbcomp || true
    [ -d /usr/share/X11/xkb/compat ] ||
      { sudo -n mkdir -p /usr/share/X11 && sudo -n cp -r /tmp/sysroot/usr/share/X11/xkb /usr/share/X11/; } || true
  fi
fi
mkdir -p /tmp/.X11-unix 2>/dev/null || true
chmod 1777 /tmp/.X11-unix 2>/dev/null || true

# The WebDriver run reaches both of these through absolute paths that no
# loader variable can redirect. Reported, not fatal: every other gate still
# runs without them.
for _pair in \
  "/tmp/sysroot/usr/lib/x86_64-linux-gnu/webkit2gtk-4.1:/usr/lib/x86_64-linux-gnu/webkit2gtk-4.1" \
  "/tmp/sysroot/usr/share/glvnd/egl_vendor.d:/usr/share/glvnd/egl_vendor.d"; do
  _host_install "${_pair%%:*}" "${_pair##*:}" ||
    echo "setup-toolchain: could not link ${_pair##*:}; the WebDriver run needs it" >&2
done

# `xvfb-run` lives in the sysroot, and it resolves Xvfb and xauth from PATH.
# A wrapper keeps that resolution inside the sysroot without putting the whole
# sysroot on PATH, which would shadow the host compiler and python.
if [ -x /tmp/sysroot/usr/bin/xvfb-run ] && [ ! -x "$PREFIX/bin/xvfb-run" ]; then
  cat > "$PREFIX/bin/xvfb-run" <<'XVFB_WRAPPER'
#!/bin/sh
PATH=/tmp/sysroot/usr/bin:$PATH exec /tmp/sysroot/usr/bin/xvfb-run "$@"
XVFB_WRAPPER
  chmod 0755 "$PREFIX/bin/xvfb-run"
fi

# The desktop binary links the host glibc and every other library from the
# sysroot, so its runtime path needs a directory that holds the sysroot closure
# but not libc. Pointing LD_LIBRARY_PATH at the sysroot lib directory itself
# shadows the host libc and aborts every host tool with "GLIBC_2.38 not found".
# Two libraries live in a subdirectory the loader does not search, and
# libpulse.so.0 names one of them, so the farm flattens that directory too.
APP_LIBS=/tmp/applibs
export MAUSVOICE_APP_LIBS="$APP_LIBS"
# The farm is a snapshot of the sysroot, and a new delivery can add libraries to
# it, so the marker records the payload revision it was built from. A bare
# existence check kept the previous farm after a refresh and every launcher then
# missed the new entries. The revision is empty on a host that cannot read the
# tip and has no lock hash, so the stamp substitutes a word for it: comparing two
# empty strings would match a missing marker against an unknown revision and skip
# the build entirely.
_applibs_stamp() {
  _stamp_rev=$(_payload_revision)
  printf '%s\n' "${_stamp_rev:-no-revision}"
}

if [ -d /tmp/sysroot/usr/lib/x86_64-linux-gnu ] &&
  [ "$(cat "$APP_LIBS/.built" 2>/dev/null)" != "$(_applibs_stamp)" ]; then
  rm -rf "$APP_LIBS"
  mkdir -p "$APP_LIBS"
  for _lib in /tmp/sysroot/usr/lib/x86_64-linux-gnu/*.so*; do
    case "${_lib##*/}" in
      libc.so* | libm.so* | libdl.so* | libpthread.so* | librt.so* | ld-linux* | libmvec* | libresolv* | libnsl* | libutil*) continue ;;
    esac
    ln -sfn "$_lib" "$APP_LIBS/${_lib##*/}"
  done
  for _lib in /tmp/sysroot/usr/lib/x86_64-linux-gnu/*/*.so*; do
    [ -e "$_lib" ] && ln -sfn "$_lib" "$APP_LIBS/${_lib##*/}"
  done
  _applibs_stamp > "$APP_LIBS/.built"
fi

if [ -d "$SV/ui/node_modules/playwright-core" ]; then
  export NODE_PATH="$SV/ui/node_modules${NODE_PATH:+:$NODE_PATH}"
  # ui-harness.mjs resolves playwright-core from its own deps directory rather
  # than from NODE_PATH, so point it at the payload and it skips the npm install.
  export UI_CAPTURE_DEPS_DIR="$SV/ui"
fi
# ui-harness.mjs takes the browser from UI_CAPTURE_CHROMIUM_DIR and overrides an
# inherited PLAYWRIGHT_CHROMIUM_PATH with its own value, so name the directory
# that holds the payload's launcher rather than relying on that variable.
export UI_CAPTURE_CHROMIUM_DIR="$SV/system/tools/bin"
export CHROMIUM_DIR="$SV/system/tools/bin"
# The vendored Chromium has no rpath, so the launcher is the only form that
# resolves its codec closure. Playwright takes an executable path and does not
# run a wrapper for you, so point it at the wrapper rather than the binary.
export PLAYWRIGHT_CHROMIUM_PATH="$SV/system/tools/bin/chromium"
export CHROMIUM_BIN="$SV/system/tools/bin/chromium"
# Playwright resolves a browser under its own cache first. The vendored one is
# not registered there, so the path above is the only source of truth.
unset PLAYWRIGHT_BROWSERS_PATH
# Test binaries linked against the sysroot need the bundled loader and libc, and
# the host loader cannot load that libc. The runner is the launcher that pairs
# them, so `cargo test` works without any caller-side variable.
if [ -x "$SV/runtime-libs/bin/run-with-runtime" ]; then
  export CARGO_TARGET_X86_64_UNKNOWN_LINUX_GNU_RUNNER="$SV/runtime-libs/bin/run-with-runtime"
  export MAUSVOICE_RUNTIME_LIBS="$SV/runtime-libs"
fi
# lavapipe is a CPU Vulkan device, so the WebView compositor and any wgpu probe
# get an adapter without a GPU. Relative `library_path` in the manifest, so the
# payload can live anywhere.
if [ -f "$SV/runtime-libs/usr/share/vulkan/icd.d/lvp_icd.x86_64.json" ]; then
  export VK_ICD_FILENAMES="$SV/runtime-libs/usr/share/vulkan/icd.d/lvp_icd.x86_64.json"
fi
# `tauri-driver` ships static, so it runs on any glibc, and it needs the sysroot
# WebKitWebDriver as its native driver. Both are named here so the WebDriver
# suite does not have to discover them.
if [ -x "$SV/drivers/tauri-driver/tauri-driver" ]; then
  export TAURI_DRIVER_BIN="$SV/drivers/tauri-driver/tauri-driver"
fi
if [ -x "$SV/runtime-libs/bin/WebKitWebDriver" ]; then
  export MAUSVOICE_WEBKIT_WEBDRIVER="$SV/runtime-libs/bin/WebKitWebDriver"
fi
# The gnu target links through the MinGW-w64 cross toolchain that travels beside
# its standard library. The wrapper passes -B at the relocated sysroot, so rustc
# finds the import libraries and libgcc without any RUSTFLAGS.
MINGW_ROOT="$SV/rust/targets/x86_64-pc-windows-gnu/mingw"
if [ -x "$MINGW_ROOT/bin/x86_64-w64-mingw32-gcc" ]; then
  case ":$PATH:" in
    *":$MINGW_ROOT/bin:"*) ;;
    *) export PATH="$MINGW_ROOT/bin:$PATH" ;;
  esac
  export MAUSVOICE_MINGW_ROOT="$MINGW_ROOT"
fi

# Readiness is `cargo` actually answering, not the last command having run.
# Checked separately so a toolchain that unpacked but cannot execute is reported
# instead of announced as ready.
if ! cargo --version >/dev/null 2>&1; then
  _fail "cargo is not runnable after setup; PATH is $PATH"
  return 1 2>/dev/null || exit 1
fi

# Printed so an agent knows which gates it can run before it writes a PR body
# saying one was not run. Each row names the gate, the answer, and what is
# missing when the answer is no.
_report() {
  printf '  %-34s %-3s %s\n' "$1" "$2" "$3" >&2
}
_check() {
  if sh -c "$2" >/dev/null 2>&1; then _report "$1" yes ""; else _report "$1" no "$3"; fi
}
echo "== sandbox capability matrix ==" >&2
_report "rust" yes "$(cargo --version)"
_check "clippy" "cargo clippy --version" "toolchain incomplete"
_check "offline crate tree" "[ -d /tmp/cargo-vendor ]" "cargo-vendor not unpacked"
_check "debian sysroot" "[ -d /tmp/sysroot/usr/include ]" "sysroot not unpacked"
_check "sysroot runtime (libc, libz)" "[ -f /tmp/sysroot/usr/lib/x86_64-linux-gnu/libc.so.6 ]" "G28 runtime-libs not copied into the sysroot"
_check "cargo test runner" "[ -n \"${CARGO_TARGET_X86_64_UNKNOWN_LINUX_GNU_RUNNER:-}\" ]" "G28 launcher missing; test binaries linked against the sysroot will not start"
# The matrix proves a binary is present and executable at a path the resolver
# trusts. The digest pin lives in scripts/ci/gitleaks-resolver.mjs and is
# enforced when the scan runs, so it is not repeated here.
_check "gitleaks binary (digest pinned at scan time)" "[ -x /usr/local/bin/gitleaks ] || [ -x /usr/bin/gitleaks ] || [ -x /opt/homebrew/bin/gitleaks ] || { case \"\${MAUSVOICE_GITLEAKS_BIN:-}\" in /*) [ -x \"\${MAUSVOICE_GITLEAKS_BIN}\" ] ;; *) false ;; esac; }" "no scanner at a path the gate trusts; live phase will skip"
_check "xvfb (GTK tests, pill harness)" "command -v xvfb-run && [ -x /usr/bin/xkbcomp ]" "xkbcomp missing; copy /tmp/sysroot/usr/bin/xkbcomp to /usr/bin"
_check "headless chromium" "[ -x \"$SV/system/tools/lib/chromium/chromium\" ]" "chromium parts not joined"
_check "ui-capture media tools" "command -v ffmpeg && command -v gifsicle" "ffmpeg or gifsicle missing"
_check "ui-capture playwright-core" "[ -d \"$SV/ui/node_modules/playwright-core\" ]" "G31 not in payload; npm install playwright-core under /tmp"
_check "webdriver drivers" "[ -x \"$SV/drivers/tauri-driver/tauri-driver\" ]" "drivers not fetched"
_check "webkit2gtk driver" "[ -x \"$SV/runtime-libs/bin/WebKitWebDriver\" ] || [ -x /tmp/sysroot/usr/bin/WebKitWebDriver ]" "G11 wrapper missing; the driver cannot start without G28"
_check "windows installer (makensis)" "[ -x \"$SV/runtime-libs/bin/makensis\" ]" "G37 not in payload"
_check "windows-gnu cross build" "[ -d \"$PREFIX/lib/rustlib/x86_64-pc-windows-gnu/lib\" ] && [ -x \"$MINGW_ROOT/bin/x86_64-w64-mingw32-gcc\" ]" "G30 standard library or MinGW-w64 linker missing"
_check "transcription models" "[ -d \"$SV/models/whisper\" ]" "models not fetched"
_check "parakeet and canary models" "[ -f \"$SV/models/onnx/parakeet/encoder-model.int8.onnx\" ]" "G36 not in payload"
_check "vulkan device" "[ -f \"$SV/runtime-libs/usr/share/vulkan/icd.d/lvp_icd.x86_64.json\" ]" "G33 lavapipe ICD missing"
_check "pnpm store (offline install)" "[ -d \"$SV/node/store\" ]" "G34 not in payload; pnpm install needs the registry"
unset -f _report _check

echo "toolchain ready: $(cargo --version)" >&2
