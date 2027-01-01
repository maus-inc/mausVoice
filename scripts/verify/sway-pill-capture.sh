#!/usr/bin/env bash
# Record the GTK pill on a real wlroots compositor with two outputs, so a
# boundary or a monitor seam is composited by a window manager rather than
# imitated by a flat X server. Companion to scripts/verify/pill-harness.mjs,
# which records the same binary on Xvfb. See
# docs/visual-verification/sway-pill-harness.md.
#
# Prerequisites, installed by the operator, never by this script:
#   sway, grim, xwayland, x11-utils, xdotool, ffmpeg, gifsicle
#
# Usage:
#   scripts/verify/sway-pill-capture.sh --binary /tmp/pill-target/debug/mausvoice-gtk-pill \
#     --out /tmp/pill-sway --mode phases
#   scripts/verify/sway-pill-capture.sh --binary ... --out ... --mode pointer
set -u

BINARY=""
OUT=""
MODE="phases"
SECONDS_TO_RECORD=9

while [ $# -gt 0 ]; do
  case "$1" in
    --binary) BINARY="$2"; shift 2 ;;
    --out) OUT="$2"; shift 2 ;;
    --mode) MODE="$2"; shift 2 ;;
    --seconds) SECONDS_TO_RECORD="$2"; shift 2 ;;
    -h|--help) sed -n '2,16p' "$0"; exit 0 ;;
    *) echo "unknown argument: $1" >&2; exit 2 ;;
  esac
done

if [ -z "$BINARY" ] || [ -z "$OUT" ]; then
  echo "--binary and --out are required" >&2; exit 2
fi
[ -x "$BINARY" ] || { echo "not executable: $BINARY" >&2; exit 2; }

for tool in sway grim ffmpeg gifsicle xdotool; do
  command -v "$tool" >/dev/null || { echo "missing $tool, install it first" >&2; exit 2; }
done
if [ "$MODE" = "pointer" ] && ! command -v Xwayland >/dev/null; then
  echo "missing Xwayland, the pointer mode needs it" >&2; exit 2
fi

mkdir -p "$OUT/frames"
rm -f "$OUT/frames"/*.png "$OUT/stop" "$OUT/times.txt"

export XDG_RUNTIME_DIR="$OUT/runtime"
mkdir -p "$XDG_RUNTIME_DIR"
chmod 700 "$XDG_RUNTIME_DIR"

XWAYLAND_LINE=""
if [ "$MODE" = "pointer" ]; then
  XWAYLAND_LINE="xwayland enable"
fi

cat >"$OUT/sway.conf" <<CONF
output HEADLESS-1 resolution 800x900 position 0 0 bg #20242b solid_color
output HEADLESS-2 resolution 800x900 position 800 0 bg #2b3a44 solid_color
$XWAYLAND_LINE
default_border none
default_floating_border none
for_window [class="Mausvoice-gtk-pill"] floating enable, border none, sticky enable
CONF

cleanup() {
  touch "$OUT/stop" 2>/dev/null
  pkill -f "sway -c $OUT/sway.conf" 2>/dev/null
  pkill -f "$BINARY" 2>/dev/null
  rm -f "$XDG_RUNTIME_DIR"/sway-ipc.* "$XDG_RUNTIME_DIR"/wayland-* 2>/dev/null
}
trap cleanup EXIT

WLR_BACKENDS=headless WLR_HEADLESS_OUTPUTS=2 WLR_LIBINPUT_NO_DEVICES=1 \
  WLR_RENDERER=pixman setsid sway -c "$OUT/sway.conf" >"$OUT/sway.log" 2>&1 &
sleep 5

export WAYLAND_DISPLAY
WAYLAND_DISPLAY=""
for socket in "$XDG_RUNTIME_DIR"/wayland-*; do
  [ -e "$socket" ] || continue
  WAYLAND_DISPLAY=${socket##*/}
  break
done
if [ -z "$WAYLAND_DISPLAY" ]; then
  echo "sway did not create a wayland socket, see $OUT/sway.log" >&2; exit 1
fi
export SWAYSOCK
SWAYSOCK=""
for socket in "$XDG_RUNTIME_DIR"/sway-ipc.*; do
  [ -e "$socket" ] || continue
  SWAYSOCK=$socket
  break
done

rm -f "$OUT/in.fifo"; mkfifo "$OUT/in.fifo"
if [ "$MODE" = "pointer" ]; then
  export DISPLAY=:0
  GDK_BACKEND=x11 setsid "$BINARY" <"$OUT/in.fifo" >"$OUT/pill.log" 2>&1 &
else
  env -u DISPLAY setsid "$BINARY" <"$OUT/in.fifo" >"$OUT/pill.log" 2>&1 &
fi
exec 3>"$OUT/in.fifo"
sleep 3

printf '%s\n' '{"type":"visibility","visibility":"persistent"}' >&3
printf '%s\n' '{"type":"style_info","count":3,"name":"Professional"}' >&3

send() { printf '%s\n' "$1" >&3; }

# Live levels keep the waveform moving, so a still cannot stand in for the clip.
(
  while [ ! -f "$OUT/stop" ]; do
    a=$(( (RANDOM % 40) + 20 ))
    printf '{"type":"levels","levels":[%d,%d,%d,%d,%d,%d,%d,%d]}\n' \
      "$a" "$((a+15))" "$((a+30))" "$((a+5))" "$((a+22))" "$((a+35))" "$((a+10))" "$((a+25))" >&3
    sleep 0.066
  done
) &
LEVELS=$!

(
  i=0
  while [ ! -f "$OUT/stop" ]; do
    i=$((i + 1))
    grim -g "0,0 1600x900" "$OUT/frames/f$(printf %05d "$i").png" 2>/dev/null
    printf '%s %s\n' "$i" "$(date +%s%3N)" >>"$OUT/times.txt"
  done
) &
GRAB=$!

case "$MODE" in
  phases)
    send '{"type":"phase","phase":"recording"}'
    sleep 3
    send '{"type":"phase","phase":"loading"}'
    sleep 2
    send '{"type":"phase","phase":"paused"}'
    sleep 2
    send '{"type":"phase","phase":"recording"}'
    sleep 2
    ;;
  pointer)
    send '{"type":"phase","phase":"recording"}'
    sleep 2
    RECT=$(xwininfo -root -children | grep "mausvoice-gtk-pill" | grep -v "10x10" | head -1)
    eval "$(printf '%s' "$RECT" | sed -n 's/.* \([0-9]*\)x\([0-9]*\)+\([0-9]*\)+\([0-9]*\).*/WW=\1 WH=\2 WX=\3 WY=\4/p')"
    CX=$(( WX + WW / 2 )); CY=$(( WY + WH - 63 ))
    echo "pill window ${WW}x${WH}+${WX}+${WY}, capsule at ${CX},${CY}"
    # A drag only arms in Phase::Idle, so switch phase before pressing.
    send '{"type":"phase","phase":"idle"}'
    sleep 1
    xdotool mousemove "$CX" "$CY"; sleep 0.6
    xdotool mousedown 1; sleep 0.9
    for x in $(seq "$CX" 16 1560); do xdotool mousemove "$x" "$CY"; sleep 0.055; done
    sleep 0.6
    for x in $(seq 1590 -18 40); do xdotool mousemove "$x" "$CY"; sleep 0.055; done
    sleep 0.5
    xdotool mouseup 1
    sleep 1.5
    ;;
  *) echo "unknown mode: $MODE" >&2; exit 2 ;;
esac

# `--seconds` is the shortest clip worth encoding, so the timeline above runs
# first and the capture keeps going until that much has been recorded.
while [ "$SECONDS" -lt "$SECONDS_TO_RECORD" ]; do sleep 0.2; done

touch "$OUT/stop"
wait "$GRAB" 2>/dev/null; wait "$LEVELS" 2>/dev/null
exec 3>&-

FRAMES=0
for frame in "$OUT"/frames/*.png; do
  [ -e "$frame" ] || continue
  FRAMES=$((FRAMES + 1))
done
[ "$FRAMES" -gt 1 ] || { echo "captured $FRAMES frames, nothing to encode" >&2; exit 1; }

FPS=$(awk 'NR==1{first=$2} END{printf "%.2f", (NR-1) / ((($2-first)/1000))}' "$OUT/times.txt")
ffmpeg -hide_banner -loglevel error -y -framerate "$FPS" -i "$OUT/frames/f%05d.png" \
  -vf "crop=1600:110:0:790,scale=1200:-1:flags=lanczos,split[a][b];[a]palettegen=max_colors=128[p];[b][p]paletteuse=dither=sierra2_4a" \
  -loop 0 "$OUT/clip.gif"
gifsicle -O3 --lossy=40 "$OUT/clip.gif" -o "$OUT/clip-opt.gif"

echo "mode      $MODE"
echo "frames    $FRAMES at ${FPS}fps"
echo "clip      $OUT/clip-opt.gif ($(du -h "$OUT/clip-opt.gif" | cut -f1))"
echo "pill log  $OUT/pill.log"
