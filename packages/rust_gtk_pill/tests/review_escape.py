"""Run under xvfb-run with python3-xlib and the path to the built GTK pill."""

import argparse
import json
import os
import subprocess
from pathlib import Path
from queue import Empty, Queue
from tempfile import TemporaryDirectory
from threading import Thread
from time import monotonic, sleep

# python-xlib is an operator prerequisite named in the module
# docstring, so an analyzer image without it cannot resolve these.
from Xlib import X, XK, display  # pylint: disable=import-error
from Xlib.ext import damage, shape, xtest  # pylint: disable=import-error
from Xlib.protocol import event as xevent  # pylint: disable=import-error


def stdout_events(pill):
    """The pill's stdout as a queue, so a read always has a deadline.

    A blocking `readline()` cannot be interrupted, so a pill that stalls before
    its first line would hang the harness instead of failing it.
    """
    events = Queue()

    def read_stdout():
        for line in pill.stdout:
            events.put(json.loads(line))
        events.put(None)

    Thread(target=read_stdout, daemon=True).start()
    return events


def check(pill, screen, restored_origin):
    events = stdout_events(pill)

    def send(kind, **fields):
        print(json.dumps({"type": kind, **fields}), file=pill.stdin, flush=True)

    def receive(kind):
        deadline = monotonic() + 6
        while monotonic() < deadline:
            try:
                msg = events.get(timeout=max(0, deadline - monotonic()))
            except Empty:
                break
            if msg is None:
                raise RuntimeError(f"pill exited before {kind}")
            if msg["type"] == kind:
                return msg
            if msg["type"] in ("review_decision", "typed_message", "assistant_close"):
                raise AssertionError(f"unexpected IPC while waiting for {kind}: {msg}")
        raise AssertionError(f"timed out waiting for {kind}")

    def set_review(review):
        send("assistant_state", active=True, input_mode="type", compact=False,
             conversation_id="fixture", messages=[], permissions=[], review=review)
        # The input queue is FIFO. Wait for a reply to the following command.
        send("request_position")
        receive("position_changed")

    def belongs_to_pill(window):
        if not hasattr(window, "get_full_property"):
            return False
        pid = window.get_full_property(screen.intern_atom("_NET_WM_PID"), X.AnyPropertyType)
        return pid is not None and pid.value[0] == pill.pid

    def owns_focus():
        return belongs_to_pill(screen.get_input_focus().focus)

    def wait_visible(expected):
        deadline = monotonic() + 5
        while monotonic() < deadline:
            windows = screen.screen().root.query_tree().children
            visible = any(belongs_to_pill(w) and w.get_attributes().map_state == X.IsViewable
                          for w in windows)
            if visible == expected:
                return
            sleep(0.02)
        raise AssertionError(f"pill did not become {'visible' if expected else 'hidden'}")

    def key(name):
        assert owns_focus(), "GTK pill does not own keyboard focus"
        code = screen.keysym_to_keycode(XK.string_to_keysym(name))
        xtest.fake_input(screen, X.KeyPress, code)
        xtest.fake_input(screen, X.KeyRelease, code)
        screen.sync()

    def visible_window():
        return next(w for w in screen.screen().root.query_tree().children
                    if belongs_to_pill(w) and w.get_attributes().map_state == X.IsViewable)

    def position(window):
        geometry = window.get_geometry()
        return geometry.x, geometry.y

    def move(x, y):
        xtest.fake_input(screen, X.MotionNotify, x=x, y=y)
        screen.sync()

    def button(kind):
        xtest.fake_input(screen, kind, 1)
        screen.sync()

    def wait_position(window, expected):
        deadline = monotonic() + 3
        while monotonic() < deadline:
            actual = position(window)
            if all(abs(a - b) <= 1 for a, b in zip(actual, expected)):
                return
            sleep(0.02)
        raise AssertionError(f"held drag did not track pointer: {actual} vs {expected}")

    def wait_stationary(window):
        deadline = monotonic() + 5
        previous = position(window)
        stable_since = monotonic()
        while monotonic() < deadline:
            sleep(0.05)
            current = position(window)
            if current != previous:
                previous = current
                stable_since = monotonic()
            elif monotonic() - stable_since >= 0.5:
                return current
        raise AssertionError("pill did not stop moving after release")

    def assert_no_click(label, duration=0.5):
        deadline = monotonic() + duration
        while monotonic() < deadline:
            try:
                msg = events.get(timeout=max(0, deadline - monotonic()))
            except Empty:
                break
            if msg is None:
                raise RuntimeError(f"pill exited after {label}")
            assert msg["type"] != "click", f"{label} produced a click: {msg}"

    def check_idle_input_shape():
        window = visible_window()
        move(0, 0)
        sleep(1.5)
        window.shape_select_input(True)
        screen.sync()
        assert window.shape_input_selected().enabled, "SHAPE notifications were not enabled"
        while screen.pending_events():
            screen.next_event()

        def collect(duration):
            deadline = monotonic() + duration
            count = 0
            while monotonic() < deadline:
                while screen.pending_events():
                    event = screen.next_event()
                    if getattr(event, "shape_kind", None) == shape.SK.Input:
                        count += 1
                sleep(0.005)
            return count

        idle = collect(0.6)
        assert idle == 0, f"settled pill resubmitted its input shape {idle} times"
        geometry = window.get_geometry()
        move(geometry.x + geometry.width // 2,
             geometry.y + geometry.height - 34 - 8 - 6 - 3)
        assert collect(0.5) > 0, "hover failed to update the server input shape"
        assert receive("hover")["hovered"]
        move(0, 0)
        assert not receive("hover")["hovered"]
        window.shape_select_input(False)
        screen.sync()
        while screen.pending_events():
            screen.next_event()

    def check_drag():
        window = visible_window()
        geometry = window.get_geometry()
        # The X11 window reserves 34 px for the selector below its canvas.
        # The collapsed body is 6 px high, 6 px above the canvas bottom,
        # with an additional 8 px content margin.
        x = geometry.x + geometry.width // 2
        y = geometry.y + geometry.height - 34 - 8 - 6 - 3
        move(x, y)
        assert receive("hover")["hovered"]
        sleep(0.5)  # Let the hover expansion settle before pressing.
        button(X.ButtonPress)
        sleep(0.1)
        button(X.ButtonRelease)
        receive("click")  # Positive control for actual queued button delivery.

        def shape_size():
            rectangles = window.shape_get_rectangles(shape.SK.Input).rectangles
            assert rectangles, "pill has no input shape"
            return (max(rect.x + rect.width for rect in rectangles) - min(rect.x for rect in rectangles),
                    max(rect.y + rect.height for rect in rectangles) - min(rect.y for rect in rectangles))

        sleep(0.25)  # Let the previous release's debounce expire.
        resting_shape = shape_size()
        button(X.ButtonPress)
        sleep(0.8)
        held_shape = shape_size()
        assert held_shape[0] > resting_shape[0] and held_shape[1] > resting_shape[1], (
            "stationary hold did not reach the inflated drag state", resting_shape, held_shape)
        button(X.ButtonRelease)
        assert_no_click("stationary armed long press")
        wait_stationary(window)

        start = position(window)
        button(X.ButtonPress)
        sleep(0.8)  # The shared long-press duration is 0.45 seconds.
        move(x - 60, y - 100)
        wait_position(window, (start[0] - 60, start[1] - 100))
        move(x - 100, y - 130)
        wait_position(window, (start[0] - 100, start[1] - 130))
        button(X.ButtonRelease)
        assert_no_click("drag release")

        parked = wait_stationary(window)

        # Exercise direct motion-to-drag, then re-grab during a real release
        # settle rather than only exercising the long-press path above.
        geometry = window.get_geometry()
        x = geometry.x + geometry.width // 2
        y = geometry.y + geometry.height - 34 - 8 - 6 - 3
        move(x, y)
        sleep(0.15)
        button(X.ButtonPress)
        for dx in (30, 60, 90, 120):
            move(x + dx, y)
            sleep(0.025)
        wait_position(window, (parked[0] + 120, parked[1]))
        button(X.ButtonRelease)
        release_position = position(window)
        deadline = monotonic() + 0.3
        while monotonic() < deadline and position(window) == release_position:
            sleep(0.005)
        assert position(window) != release_position, "fixture did not produce a visible settle"
        button(X.ButtonPress)
        sleep(0.08)
        regrabbed = position(window)
        sleep(0.08)
        assert position(window) == regrabbed, "press did not interrupt settling"
        move(x + 75, y - 25)
        wait_position(window, (regrabbed[0] - 45, regrabbed[1] - 25))
        button(X.ButtonRelease)
        assert_no_click("re-grab")
        parked = wait_stationary(window)

        # Hold against an exposed monitor edge, then travel parallel to it.
        # The X11 canvas is wider than the pill, so its origin can be negative;
        # check the body centre, not the canvas edge.
        geometry = window.get_geometry()
        x = geometry.x + geometry.width // 2
        y = geometry.y + geometry.height - 34 - 8 - 6 - 3
        move(x, y)
        sleep(0.15)
        button(X.ButtonPress)
        move(1, y)
        sleep(0.7)  # Let the held-size inflation finish at the edge.
        edge = position(window)
        centre_x = edge[0] + geometry.width // 2
        assert 24 <= centre_x <= 120, f"pill did not reach the exposed left edge: {centre_x}"
        sleep(0.35)
        assert position(window) == edge, "stationary held pill crept away from the edge"
        move(1, y - 60)
        wait_position(window, (edge[0], edge[1] - 60))
        sleep(0.2)
        assert position(window) == (edge[0], edge[1] - 60), "parallel edge drag drifted"
        button(X.ButtonRelease)
        assert_no_click("edge drag")
        parked = wait_stationary(window)
        send("request_position")
        deadline = monotonic() + 6
        while monotonic() < deadline:
            report = receive("position_changed")
            rect = report.get("rect")
            if rect is not None and (rect["x"], rect["y"]) == parked:
                assert report["has_saved_position"], report
                break
        else:
            raise AssertionError(f"saved position did not match the settled window: {parked}")
        move(0, 0)
        send("visibility", visibility="hidden")
        wait_visible(False)
        # Model a compositor discarding a hidden surface's input shape. The
        # remap must reinstall the real region, not trust the old cache.
        window.shape_rectangles(shape.SO.Set, shape.SK.Input, X.YXBanded, 0, 0, [])
        screen.sync()
        assert not window.shape_get_rectangles(shape.SK.Input).rectangles
        send("visibility", visibility="persistent")
        wait_visible(True)
        sleep(0.3)
        wait_position(window, parked)
        assert window.shape_get_rectangles(shape.SK.Input).rectangles, "remap lost input shape"
        geometry = window.get_geometry()
        move(geometry.x + geometry.width // 2,
             geometry.y + geometry.height - 34 - 8 - 6 - 3)
        sleep(0.5)
        button(X.ButtonPress)
        sleep(0.1)
        button(X.ButtonRelease)
        receive("click")

    receive("ready")
    send("request_position")
    receive("position_changed")  # The IPC loop is running, past initial show_all.
    # The default visibility is while_active. A keyboard locate may briefly
    # show the pill, but its actual X input shape must stay click-through.
    wait_visible(False)
    send("locate")
    wait_visible(True)
    locate_window = visible_window()
    sleep(0.15)  # Include a successful paint, not only the initial empty shape.
    assert locate_window.get_attributes().map_state == X.IsViewable
    deadline = monotonic() + 1
    while locate_window.shape_get_rectangles(shape.SK.Input).rectangles and monotonic() < deadline:
        sleep(0.01)
    assert not locate_window.shape_get_rectangles(shape.SK.Input).rectangles, "locate intercepted input"
    geometry = locate_window.get_geometry()
    move(geometry.x + geometry.width // 2,
         geometry.y + geometry.height - 34 - 8 - 6 - 3)
    button(X.ButtonPress)
    button(X.ButtonRelease)
    assert_no_click("locate", duration=0.2)
    wait_visible(False)
    move(0, 0)
    # An accepted wire phase must change the actual window, not just pass the
    # shared indicator's own unit tests.
    send("phase", phase="recording", seq=1)
    wait_visible(True)
    send("phase", phase="idle", seq=2)
    wait_visible(False)
    send("visibility", visibility="persistent")
    wait_visible(True)
    sleep(0.3)  # Allow a window manager to finish placement after mapping.
    send("request_position")
    reported = receive("position_changed")["rect"]
    assert reported is not None
    actual = position(visible_window())
    assert actual == (reported["x"], reported["y"]), (actual, reported)
    if restored_origin is not None:
        assert actual == restored_origin, (actual, restored_origin)
    check_idle_input_shape()
    check_drag()
    set_review(None)
    deadline = monotonic() + 5
    while not owns_focus() and monotonic() < deadline:
        sleep(0.02)
    key("a")
    key("b")
    key("Escape")  # The test entry binds this to backspace.
    key("x")
    key("Return")
    typed = receive("typed_message")
    assert typed == {"type": "typed_message", "text": "ax"}, typed

    set_review({"id": "edit", "text": ""})
    key("x")
    key("Return")
    assert receive("review_decision") == {
        "type": "review_decision", "review_id": "edit", "action": "insert", "text": "x",
    }

    set_review({"id": "old", "text": "first"})
    set_review({"id": "current", "text": "second"})
    key("Escape")
    assert receive("review_decision") == {
        "type": "review_decision", "review_id": "current", "action": "cancel",
    }
    set_review(None)  # Also rejects a duplicate decision queued before the ack.
    send("quit")
    assert pill.wait(timeout=3) == 0


def check_boundary_preference(binary, connection, config, managed=False):
    """Exercise native window discovery, IPC, and the actual X11 surface pixels."""
    root = connection.screen().root
    background = root.create_window(
        500, 475, 250, 160, 0, connection.screen().root_depth,
        X.InputOutput, X.CopyFromParent, background_pixel=connection.screen().white_pixel,
    )
    background_alive = True
    background.set_wm_name("pill boundary fixture")
    background.map()
    connection.sync()
    # A reparenting WM may initially choose another location. A configure
    # request after map gives the fixture's visible edge a known position.
    sleep(0.25)
    background.configure(x=500, y=475)
    connection.sync()
    sleep(0.25)
    screen = connection.screen()
    record = {
        "version": 2, "x": 200, "y": 200, "width": 600, "height": 396,
        "display": {"x": 0, "y": 0, "width": screen.width_in_pixels,
                    "height": screen.height_in_pixels},
    }
    env = {**os.environ, "GDK_BACKEND": "x11", "XDG_CONFIG_HOME": config}
    try:
        with subprocess.Popen(
            [binary, "--saved-position=" + json.dumps(record)], stdin=subprocess.PIPE,
            stdout=subprocess.PIPE, text=True, encoding="utf-8", env=env,
        ) as pill:
            try:
                events = Queue()

                def read_stdout():
                    for line in pill.stdout:
                        events.put(json.loads(line))
                    events.put(None)

                Thread(target=read_stdout, daemon=True).start()
                deadline = monotonic() + 6
                while monotonic() < deadline:
                    try:
                        event = events.get(timeout=max(0.01, deadline - monotonic()))
                    except Empty as error:
                        raise AssertionError("pill did not report ready") from error
                    if event is None:
                        raise RuntimeError("pill exited before ready")
                    if event["type"] == "ready":
                        break
                else:
                    raise AssertionError("pill did not report ready")
                print(json.dumps({"type": "visibility", "visibility": "persistent"}),
                      file=pill.stdin, flush=True)
                deadline = monotonic() + 5
                window = None
                while monotonic() < deadline:
                    for candidate in root.query_tree().children:
                        pid = candidate.get_full_property(
                            connection.intern_atom("_NET_WM_PID"), X.AnyPropertyType)
                        if (pid is not None and pid.value[0] == pill.pid
                                and candidate.get_attributes().map_state == X.IsViewable):
                            window = candidate
                            break
                    if window is not None:
                        break
                    sleep(0.02)
                assert window is not None, "pill did not become visible"
                sleep(1.5)  # Allow the window query and contour spring to settle.
                geometry = window.get_geometry()
                assert (geometry.x, geometry.y) == (200, 200), geometry
                background_origin = root.translate_coords(background, 0, 0)
                assert 500 <= background_origin.x <= 510, background_origin
                assert 475 <= background_origin.y <= 505, background_origin

                def pixels():
                    return window.get_image(0, 0, geometry.width, geometry.height,
                                            X.ZPixmap, 0xFFFFFFFF).data

                def wait_for_pixels(label, predicate):
                    deadline = monotonic() + 5
                    while monotonic() < deadline:
                        image = pixels()
                        if predicate(image):
                            return image
                        sleep(0.05)
                    raise AssertionError(f"timed out waiting for {label}")

                before = pixels()
                print(json.dumps({"type": "boundary_deformation", "enabled": False}),
                      file=pill.stdin, flush=True)
                disabled = wait_for_pixels(
                    "disabled contact", lambda image:
                    sum(a != b for a, b in zip(before, image)) > 20)
                # Let the frame complete before storing its exact resting pixels.
                sleep(0.3)
                disabled = pixels()
                assert sum(a != b for a, b in zip(before, disabled)) > 20

                # Re-enabling with the foreign window gone must remain at rest.
                # This rules out an unrelated animation as the source of the diff.
                background.unmap()
                connection.sync()
                sleep(0.8)  # Discovery is intentionally polled at a bounded rate.
                print(json.dumps({"type": "boundary_deformation", "enabled": True}),
                      file=pill.stdin, flush=True)
                sleep(0.8)
                assert pixels() == disabled, "a removed window still deforms the pill"

                background.map()
                connection.sync()
                sleep(0.2)
                background.configure(x=500, y=475)
                connection.sync()
                wait_for_pixels("restored window contact", lambda image: image == before)
                # X DAMAGE observes actual server-surface updates. Unlike pixel
                # comparisons it also detects redraws that repaint identical pixels.
                assert connection.has_extension("DAMAGE"), "X DAMAGE extension is required"
                connection.damage_query_version()
                damage_id = window.damage_create(damage.DamageReportRawRectangles)
                connection.sync()

                def collect_damage(duration):
                    deadline = monotonic() + duration
                    count = 0
                    while monotonic() < deadline:
                        while connection.pending_events():
                            event = connection.next_event()
                            if getattr(event, "damage", None) == damage_id:
                                count += 1
                        sleep(0.005)
                    return count

                sleep(1.0)
                collect_damage(0.2)  # Drain subscription and settle events.
                assert collect_damage(0.6) == 0, "stationary window contact kept redrawing"
                # Moving a still-visible window must invalidate the measured
                # contact too, without waiting for a pill drag or a remap.
                background.configure(x=800, y=475)
                connection.sync()
                wait_for_pixels("contact clearing after the window moves away",
                                lambda image: image == disabled)
                assert collect_damage(0.2) > 0, "moving the window caused no surface updates"
                sleep(1.0)
                collect_damage(0.2)
                assert collect_damage(0.6) == 0, "the released contour kept redrawing"
                background.configure(x=500, y=475)
                connection.sync()
                wait_for_pixels("contact returning after the window moves back",
                                lambda image: image == before)
                assert collect_damage(0.2) > 0, "returning contact caused no surface updates"
                connection.damage_destroy(damage_id)
                connection.sync()

                # Keep the pill held in place while a separate application
                # moves away, returns to contact, and moves away again. Comparing
                # the same surface coordinates rules out toplevel movement as
                # the source of the pixel change.
                px = geometry.x + geometry.width // 2 - 10
                py = geometry.y + geometry.height - 34 - 8 - 6 - 3
                xtest.fake_input(connection, X.MotionNotify, x=px, y=py)
                connection.sync()
                sleep(0.4)

                def shape_bounds():
                    rectangles = window.shape_get_rectangles(shape.SK.Input).rectangles
                    assert rectangles, "held-window fixture needs a nonempty input shape"
                    return (min(r.x for r in rectangles), min(r.y for r in rectangles),
                            max(r.x + r.width for r in rectangles),
                            max(r.y + r.height for r in rectangles))

                before_shape = shape_bounds()
                xtest.fake_input(connection, X.ButtonPress, 1)
                connection.sync()
                try:
                    sleep(1.0)
                    held_shape = shape_bounds()
                    assert held_shape[2] - held_shape[0] > before_shape[2] - before_shape[0], (
                        "stationary press did not inflate the input shape")
                    frames = []
                    positions = []
                    for x in (800, 800, 500, 500, 800, 800):
                        background.configure(x=x, y=475)
                        connection.sync()
                        sleep(1.0)  # Include the bounded window poll and spring recovery.
                        current = window.get_geometry()
                        positions.append((current.x, current.y))
                        frames.append(window.get_image(0, 0, current.width, current.height,
                                                       X.ZPixmap, 0xffffffff).data)
                    assert all(pos == positions[0] for pos in positions), (
                        f"foreign motion moved the held pill: {positions}")

                    def difference(a, b):
                        return sum(abs(x - y) for x, y in zip(a, b))

                    noise = max(difference(frames[a], frames[b])
                                for a, b in ((0, 1), (2, 3), (4, 5)))
                    approach = difference(frames[1], frames[2])
                    retreat = difference(frames[3], frames[4])
                    recovery = difference(frames[1], frames[5])
                    threshold = max(100000, 4 * noise)
                    assert min(approach, retreat) > threshold and recovery < threshold, (
                        f"held foreign contact did not change and recover: "
                        f"{noise=}, {approach=}, {retreat=}, {recovery=}")

                    # Cross the stationary foreign window from both sides. The
                    # painted cue may change, but the held toplevel must follow
                    # every pointer displacement without the window trapping it.
                    background.configure(x=500, y=475)
                    connection.sync()
                    sleep(0.5)
                    cross_frames = []
                    for dx in (-150, -150, 0, 0, 100, 100, 220, 220, -150, -150):
                        xtest.fake_input(connection, X.MotionNotify, x=px + dx, y=py)
                        connection.sync()
                        sleep(1.0)
                        current = window.get_geometry()
                        assert (abs(current.x - positions[0][0] - dx) <= 1
                                and abs(current.y - positions[0][1]) <= 1), (
                            f"foreign boundary trapped held drag: {dx=}, "
                            f"actual={(current.x, current.y)}")
                        cross_frames.append(window.get_image(
                            0, 0, current.width, current.height, X.ZPixmap, 0xffffffff).data)
                    cross_noise = max(difference(cross_frames[a], cross_frames[b])
                                      for a, b in ((0, 1), (2, 3), (4, 5), (6, 7), (8, 9)))
                    changes = [difference(cross_frames[a], cross_frames[b])
                               for a, b in ((1, 2), (3, 4), (5, 6), (7, 8))]
                    cross_recovery = difference(cross_frames[1], cross_frames[9])
                    cross_threshold = max(100000, 4 * cross_noise)
                    assert min(changes) > cross_threshold and cross_recovery < cross_threshold, (
                        f"dragged window-boundary contact did not change and recover: "
                        f"{cross_noise=}, {changes=}, {cross_recovery=}")
                    xtest.fake_input(connection, X.MotionNotify, x=px, y=py)
                    connection.sync()
                    sleep(0.5)

                    # A real client can disappear while the hand is stationary.
                    # Under JWM ask the manager to iconify it; without a manager,
                    # exercise a direct unmap. Restore it, then destroy it.
                    def lifecycle_sample():
                        sleep(1.0)
                        current = window.get_geometry()
                        assert (current.x, current.y) == positions[0], (
                            "foreign window lifecycle moved the held pill")
                        first = window.get_image(0, 0, current.width, current.height,
                                                 X.ZPixmap, 0xffffffff).data
                        sleep(0.4)
                        second = window.get_image(0, 0, current.width, current.height,
                                                  X.ZPixmap, 0xffffffff).data
                        return first, second

                    def wait_client_state(viewable):
                        deadline = monotonic() + 5
                        while monotonic() < deadline:
                            if (background.get_attributes().map_state == X.IsViewable) == viewable:
                                return
                            sleep(0.02)
                        raise AssertionError(f"foreign client did not become {viewable=}")

                    background.configure(x=800, y=475)
                    connection.sync()
                    no_window = lifecycle_sample()
                    background.configure(x=500, y=475)
                    connection.sync()
                    contact = lifecycle_sample()
                    if managed:
                        root.send_event(xevent.ClientMessage(
                            window=background, client_type=connection.intern_atom("WM_CHANGE_STATE"),
                            data=(32, [3, 0, 0, 0, 0])),
                            event_mask=X.SubstructureRedirectMask | X.SubstructureNotifyMask)
                    else:
                        background.unmap()
                    connection.sync()
                    wait_client_state(False)
                    hidden = lifecycle_sample()
                    background.map()
                    connection.sync()
                    wait_client_state(True)
                    background.configure(x=500, y=475)
                    connection.sync()
                    restored = lifecycle_sample()
                    background.destroy()
                    background_alive = False
                    connection.sync()
                    closed = lifecycle_sample()
                    lifecycle_frames = (no_window, contact, hidden, restored, closed)
                    lifecycle_noise = max(difference(a, b) for a, b in lifecycle_frames)
                    lifecycle_threshold = max(100000, 4 * lifecycle_noise)
                    lost = difference(contact[1], hidden[0])
                    returned = difference(hidden[1], restored[0])
                    destroyed = difference(restored[1], closed[0])
                    recoveries = (difference(no_window[1], hidden[1]),
                                  difference(contact[1], restored[1]),
                                  difference(no_window[1], closed[1]))
                    assert (min(lost, returned, destroyed) > lifecycle_threshold
                            and max(recoveries) < lifecycle_threshold), (
                        "held foreign lifecycle contact did not change and recover: "
                        f"{lifecycle_noise=}, {lost=}, {returned=}, {destroyed=}, {recoveries=}")
                finally:
                    xtest.fake_input(connection, X.ButtonRelease, 1)
                    connection.sync()
                deadline = monotonic() + 0.5
                while monotonic() < deadline:
                    try:
                        event = events.get(timeout=max(0.01, deadline - monotonic()))
                    except Empty:
                        break
                    if event is None:
                        raise RuntimeError("pill exited after stationary hold")
                    assert event["type"] != "click", f"held foreign-window test produced a click: {event}"

                print(json.dumps({"type": "quit"}), file=pill.stdin, flush=True)
                assert pill.wait(timeout=3) == 0
            finally:
                if pill.poll() is None:
                    pill.kill()
    finally:
        if background_alive:
            background.destroy()
            connection.sync()


def run_pill(binary, connection, config, restored_origin=None):
    env = {**os.environ, "GDK_BACKEND": "x11", "XDG_CONFIG_HOME": config}
    args = [binary]
    if restored_origin is not None:
        screen = connection.screen()
        record = {
            "version": 2, "x": restored_origin[0], "y": restored_origin[1],
            "width": 600, "height": 396,
            "display": {"x": 0, "y": 0, "width": screen.width_in_pixels,
                        "height": screen.height_in_pixels},
        }
        args.append("--saved-position=" + json.dumps(record))
    with subprocess.Popen(
        args, stdin=subprocess.PIPE, stdout=subprocess.PIPE,
        text=True, encoding="utf-8", env=env,
    ) as child:
        try:
            check(child, connection, restored_origin)
        finally:
            if child.poll() is None:
                child.kill()


def check_exits_when_stdin_closes(binary, config):
    """Closing stdin is how a desktop exit reaches the pill, so the real binary
    has to follow it. `quit` and end of stream reach the same shutdown, and
    this pins the end-of-stream route against the real binary rather than a
    stand-in child. A pill that outlived its desktop would keep reporting to a
    pipe nobody reads, which is the lifetime half of issue #490.
    """
    env = {**os.environ, "GDK_BACKEND": "x11", "XDG_CONFIG_HOME": config}
    with subprocess.Popen(
        [binary], stdin=subprocess.PIPE, stdout=subprocess.PIPE,
        text=True, encoding="utf-8", env=env,
    ) as child:
        try:
            try:
                first = stdout_events(child).get(timeout=6)
            except Empty:
                raise AssertionError(
                    "the pill must report on stdout before stdin closes"
                ) from None
            assert first, "the pill must report on stdout before stdin closes"
            child.stdin.close()
            assert child.wait(timeout=5) == 0, "the pill must exit on stdin EOF"
        finally:
            if child.poll() is None:
                child.kill()


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("binary")
    parser.add_argument("--jwm", help="start this JWM binary on the test display")
    args = parser.parse_args()
    connection = display.Display()
    try:
        with TemporaryDirectory() as config:
            # Give an unhandled Escape an observable native GtkEntry action.
            # Only the tested child sees this binding; a swallowed key leaves "abx".
            theme = Path(config, "gtk-3.0")
            theme.mkdir()
            (theme / "gtk.css").write_text(
                '@binding-set probe { bind "Escape" { "backspace" () }; }\n'
                'entry { -gtk-key-bindings: probe; }\n', encoding="utf-8")
            manager = None
            try:
                if args.jwm:
                    config_file = Path(config, "jwmrc")
                    config_file.write_text(
                        '<JWM><WindowStyle><Width>4</Width><Height>24</Height>'
                        '</WindowStyle></JWM>', encoding="utf-8")
                    selection = connection.intern_atom("WM_S0")
                    if connection.get_selection_owner(selection):
                        raise RuntimeError("test display already has a window manager")
                    manager = subprocess.Popen([args.jwm, "-f", str(config_file)])
                    deadline = monotonic() + 5
                    while not connection.get_selection_owner(selection):
                        if manager.poll() is not None or monotonic() >= deadline:
                            raise RuntimeError("JWM did not take ownership of the test display")
                        sleep(0.02)
                run_pill(args.binary, connection, config)
                run_pill(args.binary, connection, config, (200, 200))
                check_exits_when_stdin_closes(args.binary, config)
                check_boundary_preference(args.binary, connection, config, managed=bool(args.jwm))
                if args.jwm:
                    subprocess.run(
                        ["cargo", "test", "--locked", "--bin", "mausvoice-gtk-pill", "--",
                         "--ignored", "--exact",
                         "x11::cover_verdict_tests::managed_titlebars_follow_stacking_and_window_lifecycle"],
                        cwd=Path(__file__).resolve().parents[1],
                        env={**os.environ, "GDK_BACKEND": "x11"},
                        check=True,
                    )
            finally:
                if manager is not None and manager.poll() is None:
                    manager.terminate()
                    try:
                        manager.wait(timeout=3)
                    except subprocess.TimeoutExpired:
                        manager.kill()
                        manager.wait()
    finally:
        connection.close()
