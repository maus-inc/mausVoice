"""Exercise held GTK X11 dragging at integral scale on an xvfb-run display."""

import argparse
import json
import os
import subprocess
from pathlib import Path
from queue import Empty, Queue
from tempfile import TemporaryDirectory
from threading import Thread
from time import monotonic, sleep

from Xlib import X, display
from Xlib.ext import shape, xtest


def run(binary, saved_position=True, reserved_left=0, reserved_right=0,
        reserved_top=0, reserved_bottom=0, drop_edge="top", scale=2,
        pressure_pixels=False, reduced_motion=False):
    connection = display.Display()
    root = connection.screen().root

    def input_event(kind, x=None, y=None):
        position = {} if x is None else {"x": x, "y": y}
        button = 1 if kind in (X.ButtonPress, X.ButtonRelease) else X.NONE
        xtest.fake_input(connection, kind, button, **position)
        connection.sync()

    def geometry(window):
        result = window.get_geometry()
        return result.x, result.y, result.width, result.height

    def verify_restored(report, config):
        rect = report["rect"]
        record = {"version": 2, **rect, "display": report["monitor"]}
        if report.get("display_id") is not None:
            record["display_id"] = report["display_id"]
        child = subprocess.Popen(
            [binary, "--saved-position=" + json.dumps(record)], stdin=subprocess.PIPE,
            stdout=subprocess.PIPE, text=True, encoding="utf-8",
            env={**os.environ, "GDK_BACKEND": "x11", "GDK_SCALE": str(scale),
                 "XDG_CONFIG_HOME": config},
        )
        try:
            messages = Queue()

            def read_messages():
                for line in child.stdout:
                    messages.put(json.loads(line))
                messages.put(None)

            Thread(target=read_messages, daemon=True).start()

            def receive(kind):
                deadline = monotonic() + 6
                while monotonic() < deadline:
                    try:
                        message = messages.get(timeout=max(0.01, deadline - monotonic()))
                    except Empty:
                        break
                    if message is None:
                        raise RuntimeError(f"restarted pill exited before {kind}")
                    if message["type"] == kind:
                        return message
                raise AssertionError(f"restarted pill did not report {kind}")

            def send(kind, **fields):
                print(json.dumps({"type": kind, **fields}), file=child.stdin, flush=True)

            receive("ready")
            send("visibility", visibility="persistent")
            pid_atom = connection.intern_atom("_NET_WM_PID")
            deadline = monotonic() + 5
            window = None
            while monotonic() < deadline:
                for candidate in root.query_tree().children:
                    pid = candidate.get_full_property(pid_atom, X.AnyPropertyType)
                    if (pid is not None and pid.value[0] == child.pid
                            and candidate.get_attributes().map_state == X.IsViewable):
                        window = candidate
                        break
                if window is not None:
                    break
                sleep(0.02)
            assert window is not None, "restarted pill did not become visible"
            sleep(0.5)
            actual = geometry(window)
            expected = (rect["x"], rect["y"], rect["width"], rect["height"])
            assert actual == expected, f"saved drop did not restore: {expected}, {actual}"
            send("request_position")
            deadline = monotonic() + 6
            while monotonic() < deadline:
                restored = receive("position_changed")
                if restored["has_saved_position"]:
                    break
            else:
                raise AssertionError("restarted pill did not retain the saved position")
            restored_rect = restored.get("rect")
            assert restored_rect is not None and tuple(restored_rect[k] for k in ("x", "y", "width", "height")) == expected, restored
            assert restored["monitor"] == report["monitor"], restored
            if report.get("display_id") is not None:
                assert restored.get("display_id") == report["display_id"], restored
            send("quit")
            assert child.wait(timeout=3) == 0
        finally:
            if child.poll() is None:
                child.kill()
                child.wait()

    try:
        input_event(X.MotionNotify, 0, 0)
        with TemporaryDirectory() as config:
            if reduced_motion:
                settings = Path(config, "gtk-3.0")
                settings.mkdir()
                (settings / "settings.ini").write_text(
                    "[Settings]\ngtk-enable-animations=false\n", encoding="utf-8")
            saved = {
                "version": 2, "x": 400, "y": 300, "width": 600 * scale, "height": 396 * scale,
                "display": {"x": reserved_left, "y": reserved_top,
                            "width": connection.screen().width_in_pixels - reserved_left - reserved_right,
                            "height": connection.screen().height_in_pixels - reserved_top - reserved_bottom},
            }
            command = [binary]
            if saved_position:
                command.append("--saved-position=" + json.dumps(saved))
            child = subprocess.Popen(
                command, stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True, encoding="utf-8",
                env={**os.environ, "GDK_BACKEND": "x11", "GDK_SCALE": str(scale),
                     "XDG_CONFIG_HOME": config},
            )
            try:
                messages = Queue()

                def read_messages():
                    for line in child.stdout:
                        messages.put(json.loads(line))
                    messages.put(None)

                Thread(target=read_messages, daemon=True).start()

                def receive(kind):
                    deadline = monotonic() + 6
                    while monotonic() < deadline:
                        try:
                            message = messages.get(timeout=max(0.01, deadline - monotonic()))
                        except Empty:
                            break
                        if message is None:
                            raise RuntimeError(f"pill exited before {kind}")
                        if message["type"] == kind:
                            return message
                    raise AssertionError(f"pill did not report {kind}")

                def send(kind, **fields):
                    print(json.dumps({"type": kind, **fields}), file=child.stdin, flush=True)

                receive("ready")
                send("visibility", visibility="persistent")
                pid_atom = connection.intern_atom("_NET_WM_PID")
                window = None
                deadline = monotonic() + 5
                while monotonic() < deadline:
                    for candidate in root.query_tree().children:
                        pid = candidate.get_full_property(pid_atom, X.AnyPropertyType)
                        if (pid is not None and pid.value[0] == child.pid
                                and candidate.get_attributes().map_state == X.IsViewable):
                            window = candidate
                            break
                    if window is not None:
                        break
                    sleep(0.02)
                assert window is not None, "pill did not become visible"
                sleep(0.5)
                initial = geometry(window)
                if saved_position:
                    assert initial[:2] == (400, 300), initial
                assert initial[2:] == (600 * scale, 396 * scale), f"expected a real {scale}x surface: {initial}"
                send("request_position")
                initial_report = receive("position_changed")
                assert initial_report["monitor"] == saved["display"], initial_report
                rect = initial_report["rect"]
                assert (rect["x"], rect["y"], rect["width"], rect["height"]) == initial
                if not saved_position:
                    assert not initial_report["has_saved_position"], initial_report

                # The X11 canvas reserves 34 logical pixels below the content.
                # XTEST and X window origins are physical pixels at this scale.
                x = initial[0] + initial[2] // 2
                y = initial[1] + initial[3] - scale * (34 + 8 + 6 + 3)
                input_event(X.MotionNotify, x, y)
                assert receive("hover")["hovered"]
                sleep(0.5)
                input_event(X.ButtonPress)
                sleep(0.1)
                input_event(X.ButtonRelease)
                receive("click")  # The scaled input shape is usable.

                # This is the exact bottom boundary of the undipped body in
                # physical pixels. A painted press dip moves that edge inward.
                edge_y = initial[1] + initial[3] - scale * (34 + 8 + 6)
                input_event(X.MotionNotify, x, edge_y)
                sleep(0.25)  # Let the previous release's debounce expire.

                def edge_pixels():
                    return window.get_image(initial[2] // 2 - 6, edge_y - initial[1] - 6,
                                            12, 12, X.ZPixmap, 0xffffffff).data

                before_dip = edge_pixels()
                input_event(X.ButtonPress)
                deadline = monotonic() + 0.3
                while monotonic() < deadline and edge_pixels() == before_dip:
                    sleep(0.002)
                assert edge_pixels() != before_dip, "press did not repaint its bottom edge"
                input_event(X.ButtonRelease)
                receive("click")  # A painted dip must not remove the release target.
                input_event(X.MotionNotify, x, y)
                sleep(0.2)

                before = geometry(window)
                input_event(X.ButtonPress)
                sleep(0.8)
                for dx, dy in [(-100, -80), (-180, -120)]:
                    input_event(X.MotionNotify, x + dx, y + dy)
                    deadline = monotonic() + 3
                    while monotonic() < deadline:
                        actual = geometry(window)
                        if abs(actual[0] - before[0] - dx) <= 1 and abs(actual[1] - before[1] - dy) <= 1:
                            break
                        sleep(0.02)
                    else:
                        raise AssertionError(f"physical drag drifted: {before}, {(dx, dy)}, {actual}")

                if pressure_pixels:
                    # Compare in canvas coordinates, not screen coordinates: moving
                    # the toplevel alone must not look like a paint change. Capture
                    # two settled frames per pose to bound unrelated animation noise.
                    resume = geometry(window)
                    root_right = connection.screen().width_in_pixels - reserved_right
                    middle_y = connection.screen().height_in_pixels // 2
                    frames = []
                    positions = []
                    # The held, expanded pill is about 77 logical pixels from
                    # its centre to its right edge. Request it 22 physical pixels
                    # past the work area: a 48-pixel tray distinguishes that edge
                    # from the full monitor even at the larger integral scales.
                    far = 180 * scale
                    near = 77 * scale - 22
                    for distance in (far, far, near, near, far, far):
                        input_event(X.MotionNotify, root_right - distance, middle_y)
                        sleep(0.8)
                        wx, wy, ww, wh = geometry(window)
                        image = window.get_image(
                            ww // 2 - 70 * scale, wh - (34 + 8 + 6 + 16 + 30) * scale,
                            140 * scale, 60 * scale, X.ZPixmap, 0xffffffff)
                        assert image.depth == 32, f"expected RGBA surface, got depth {image.depth}"
                        frames.append(image.data)
                        positions.append((wx, wy))
                    assert positions[0] == positions[1] == positions[4] == positions[5], positions
                    assert positions[2] == positions[3] and positions[2] != positions[1], positions
                    def difference(a, b):
                        return sum(abs(x - y) for x, y in zip(a, b))
                    noise = max(difference(frames[a], frames[b]) for a, b in ((0, 1), (2, 3), (4, 5)))
                    approach = difference(frames[1], frames[2])
                    retreat = difference(frames[3], frames[4])
                    recovery = difference(frames[1], frames[5])
                    threshold = max((50000 if reduced_motion else 100000) * scale * scale,
                                    (3 if reduced_motion else 4) * noise)
                    assert min(approach, retreat) > threshold and recovery < threshold, (
                        f"screen-edge paint did not change and recover: {noise=}, {approach=}, {retreat=}, {recovery=}")
                    if reduced_motion:
                        # Xvfb's 32-bit little-endian ARGB surface stores alpha
                        # in byte 3. Reduced motion retains contact ink but must
                        # not reshape the visible silhouette.
                        assert connection.display.info.image_byte_order == X.LSBFirst
                        masks = [frame[3::4] for frame in frames]
                        def mask_difference(a, b):
                            return sum((x >= 128) != (y >= 128) for x, y in zip(a, b))
                        mask_noise = max(mask_difference(masks[a], masks[b])
                                         for a, b in ((0, 1), (2, 3), (4, 5), (1, 5)))
                        mask_change = max(mask_difference(masks[1], masks[2]),
                                          mask_difference(masks[3], masks[4]))
                        assert mask_change <= max(30 * scale * scale, 4 * mask_noise), (
                            f"reduced motion changed the silhouette: {mask_noise=}, {mask_change=}")
                    input_event(X.MotionNotify, x - 180, y - 120)
                    deadline = monotonic() + 4
                    while monotonic() < deadline and geometry(window) != resume:
                        sleep(0.02)
                    assert geometry(window) == resume, "pressure probe did not restore held origin"

                # The input rectangle includes padding beyond the painted pill,
                # so this checks proximity to the physical work-area edge, not
                # exact painted contact. A logical/physical scale mismatch can
                # otherwise pass the interior displacement checks above.
                root_width = connection.screen().width_in_pixels
                screen_height = connection.screen().height_in_pixels
                work_height = screen_height - reserved_bottom
                # Visit every edge, then finish on the chosen edge. Persisting
                # and restarting only at the top would miss edge-specific bugs.
                for side in ["right", "left", "right", "top", "bottom", "top", drop_edge]:
                    if side in ("left", "right"):
                        input_event(X.MotionNotify, 0 if side == "left" else root_width - 1, y - 120)
                    else:
                        input_event(X.MotionNotify, root_width // 2, 0 if side == "top" else screen_height - 1)
                    deadline = monotonic() + 4
                    while monotonic() < deadline:
                        actual = geometry(window)
                        rectangles = window.shape_get_rectangles(shape.SK.Input).rectangles
                        if rectangles:
                            edges = {
                                "left": actual[0] + min(rect.x for rect in rectangles) - reserved_left,
                                "right": actual[0] + max(rect.x + rect.width for rect in rectangles) - (root_width - reserved_right),
                                "top": actual[1] + min(rect.y for rect in rectangles) - reserved_top,
                                "bottom": actual[1] + max(rect.y + rect.height for rect in rectangles) - work_height,
                            }
                            if abs(edges[side]) <= 36 * scale:
                                break
                        sleep(0.02)
                    else:
                        raise AssertionError(f"scaled {side} clamp missed work-area edge: {actual}, {rectangles}")
                # Discard earlier launch/position replies. The next saved report
                # must describe this drop, not the saved origin used at startup.
                while not messages.empty():
                    message = messages.get_nowait()
                    if message is None:
                        raise RuntimeError("pill exited during drag")
                input_event(X.ButtonRelease)
                saved_report = None
                deadline = monotonic() + 6
                while monotonic() < deadline:
                    try:
                        message = messages.get(timeout=max(0.01, deadline - monotonic()))
                    except Empty:
                        break
                    if message is None:
                        raise RuntimeError("pill exited after drag")
                    assert message["type"] != "click", "drag release produced a click"
                    if message["type"] == "position_changed" and message["has_saved_position"]:
                        rect = message.get("rect")
                        actual = geometry(window)
                        assert rect is not None and tuple(rect[k] for k in ("x", "y", "width", "height")) == actual, (
                            "drop published stale geometry", message, actual)
                        assert message["monitor"] == saved["display"], message
                        saved_report = message
                        break
                assert saved_report is not None, "drag did not publish a saved position"

                previous = geometry(window)
                stable_since = monotonic()
                deadline = monotonic() + 5
                while monotonic() < deadline:
                    sleep(0.05)
                    actual = geometry(window)
                    if actual != previous:
                        previous = actual
                        stable_since = monotonic()
                    elif monotonic() - stable_since >= 0.5:
                        break
                else:
                    raise AssertionError("scaled drag did not settle")
                deadline = monotonic() + 6
                while monotonic() < deadline:
                    send("request_position")
                    report = receive("position_changed")
                    rect = report.get("rect")
                    if (report["has_saved_position"] and rect is not None
                            and tuple(rect[k] for k in ("x", "y", "width", "height")) == previous):
                        assert report["monitor"] == saved["display"], report
                        break
                    sleep(0.1)
                else:
                    raise AssertionError(f"settled physical geometry was not saved: {report}")
                send("quit")
                assert child.wait(timeout=3) == 0
                # Model the host storing the actual drop report and passing it
                # back to a new pill process. This does not exercise the DB.
                verify_restored(saved_report, config)
            finally:
                if child.poll() is None:
                    child.kill()
                    child.wait()
    finally:
        connection.close()


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("binary")
    parser.add_argument("--fresh", action="store_true", help="start without a saved position")
    parser.add_argument("--scale", type=int, choices=(1, 2, 3), default=2, help="integral GDK scale")
    parser.add_argument("--jwm", help="start this JWM binary on the test display")
    parser.add_argument("--tray", action="store_true", help="reserve 48 pixels with a JWM tray")
    tray_edge = parser.add_mutually_exclusive_group()
    tray_edge.add_argument("--tray-top", action="store_true", help="put the tray at the top instead of the bottom")
    tray_edge.add_argument("--tray-left", action="store_true", help="put the tray at the left instead of the bottom")
    tray_edge.add_argument("--tray-right", action="store_true", help="put the tray at the right instead of the bottom")
    parser.add_argument("--drop-edge", choices=("top", "bottom", "left", "right"), default="top",
                        help="edge at which to release, save, and restart")
    parser.add_argument("--pressure-pixels", action="store_true", help="compare held screen-edge surface pixels")
    parser.add_argument("--reduced-motion", action="store_true", help="disable GTK animations for the pixel test")
    args = parser.parse_args()
    if args.reduced_motion and not args.pressure_pixels:
        parser.error("--reduced-motion requires --pressure-pixels")
    if args.tray and not args.jwm:
        parser.error("--tray requires --jwm")
    if (args.tray_top or args.tray_left or args.tray_right) and not args.tray:
        parser.error("--tray-top, --tray-left and --tray-right require --tray")
    if not args.jwm:
        run(args.binary, saved_position=not args.fresh, drop_edge=args.drop_edge, scale=args.scale,
            pressure_pixels=args.pressure_pixels, reduced_motion=args.reduced_motion)
    else:
        with TemporaryDirectory() as config:
            config_file = Path(config, "jwmrc")
            # Top and left trays exercise nonzero work-area origins on both axes.
            if args.tray_left or args.tray_right:
                tray_x = 0 if args.tray_left else -1
                tray = f'<Tray x="{tray_x}" y="0" width="48" layout="vertical"><TaskList/></Tray>'
            elif args.tray:
                tray_y = 0 if args.tray_top else -1
                tray = f'<Tray x="0" y="{tray_y}" height="48"><TaskList/></Tray>'
            else:
                tray = ""
            config_file.write_text(
                "<JWM><WindowStyle><Width>4</Width><Height>24</Height>"
                f"</WindowStyle>{tray}</JWM>", encoding="utf-8")
            connection = display.Display()
            manager = None
            try:
                selection = connection.intern_atom("WM_S0")
                if connection.get_selection_owner(selection):
                    raise RuntimeError("test display already has a window manager")
                manager = subprocess.Popen([args.jwm, "-f", str(config_file)])
                deadline = monotonic() + 5
                while not connection.get_selection_owner(selection):
                    if manager.poll() is not None or monotonic() >= deadline:
                        raise RuntimeError("JWM did not take ownership of the test display")
                    sleep(0.02)
                vertical = args.tray_left or args.tray_right
                reserved = {"left": 0, "top": 0, "right": 0, "bottom": 0}
                if args.tray:
                    # The tray strip is 48 pixels. The packaged JWM may reserve one
                    # more pixel for its border, so accept 48 or 49 on the tray side
                    # and require the other sides to be exactly zero.
                    tray_side = "left" if args.tray_left else "right" if args.tray_right else "top" if args.tray_top else "bottom"
                    workarea_atom = connection.intern_atom("_NET_WORKAREA")
                    screen = connection.screen()
                    deadline = monotonic() + 5
                    area = None
                    while monotonic() < deadline:
                        area = screen.root.get_full_property(workarea_atom, X.AnyPropertyType)
                        if area is not None and len(area.value) >= 4:
                            x, y, w, h = (int(v) for v in area.value[:4])
                            reserved = {"left": x, "top": y,
                                        "right": screen.width_in_pixels - (x + w),
                                        "bottom": screen.height_in_pixels - (y + h)}
                            if reserved[tray_side] >= 48 and all(
                                    reserved[side] == 0 for side in reserved if side != tray_side):
                                break
                        if manager.poll() is not None:
                            print(f"::error::JWM exited before reserving the tray (exit {manager.returncode})")
                            raise RuntimeError("JWM exited before reserving the tray")
                        sleep(0.02)
                    else:
                        observed = None if area is None else tuple(area.value[:4])
                        print(f"::error::JWM did not reserve the tray work area on {tray_side}: last _NET_WORKAREA {observed}")
                        raise AssertionError("JWM did not reserve the tray work area")
                    if reserved[tray_side] > 49:
                        raise AssertionError(f"JWM reserved {reserved[tray_side]} pixels for the tray, expected 48 or 49")
                run(args.binary, saved_position=not args.fresh,
                    reserved_left=reserved["left"],
                    reserved_right=reserved["right"],
                    reserved_top=reserved["top"],
                    reserved_bottom=reserved["bottom"],
                    drop_edge=args.drop_edge, scale=args.scale,
                    pressure_pixels=args.pressure_pixels, reduced_motion=args.reduced_motion)
            finally:
                try:
                    if manager is not None and manager.poll() is None:
                        manager.terminate()
                        try:
                            manager.wait(timeout=5)
                        except subprocess.TimeoutExpired:
                            manager.kill()
                            manager.wait()
                finally:
                    connection.close()
