"""Check X11 window discovery cadence under xvfb-run with python3-xlib."""

import json
import os
import struct
import subprocess
import sys
from math import ceil
from queue import Empty, Queue
from tempfile import TemporaryDirectory
from threading import Event, Lock, Thread
from time import monotonic, sleep

# python-xlib is an operator prerequisite named in the module
# docstring, so an analyzer image without it cannot resolve these.
from Xlib import X, display  # pylint: disable=import-error
from Xlib.ext import record, xtest  # pylint: disable=import-error


def run(binary):
    connection = display.Display()
    root = connection.screen().root

    def motion(x, y):
        xtest.fake_input(connection, X.MotionNotify, x=x, y=y)
        connection.sync()

    def button(event):
        xtest.fake_input(connection, event, 1)
        connection.sync()

    def origin(window):
        geometry = window.get_geometry()
        return geometry.x, geometry.y

    try:
        motion(0, 0)
        with TemporaryDirectory() as config:
            child = subprocess.Popen(
                [binary], stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                text=True, encoding="utf-8",
                env={**os.environ, "GDK_BACKEND": "x11", "XDG_CONFIG_HOME": config},
            )
            recorder = None
            context = None
            worker = None
            try:
                messages = Queue()

                def read_messages():
                    for line in child.stdout:
                        messages.put(json.loads(line))
                    messages.put(None)

                Thread(target=read_messages, daemon=True).start()
                deadline = monotonic() + 6
                while monotonic() < deadline:
                    try:
                        message = messages.get(timeout=max(0.01, deadline - monotonic()))
                    except Empty as error:
                        raise AssertionError("pill did not report ready") from error
                    if message is None:
                        raise RuntimeError("pill exited before ready")
                    if message["type"] == "ready":
                        break
                else:
                    raise AssertionError("pill did not report ready")
                print(json.dumps({"type": "visibility", "visibility": "persistent"}),
                      file=child.stdin, flush=True)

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
                sleep(2)  # Let launch animations and initial discovery settle.

                recorder = display.Display()
                assert recorder.has_extension("RECORD"), "X RECORD extension is required"
                recorder.record_get_version(1, 13)
                empty = {"first": 0, "last": 0}
                no_extension = {"major_range_first": 0, "major_range_last": 0,
                                "minor_range_first": 0, "minor_range_last": 0}
                # A window XID names its owning client. Record only that client
                # and only core QueryTree requests, not events or other clients.
                context = recorder.record_create_context(0, [window.id], [{
                    "core_requests": {"first": 15, "last": 15},
                    "core_replies": empty, "ext_requests": no_extension,
                    "ext_replies": no_extension, "delivered_events": empty,
                    "device_events": empty, "errors": empty,
                    "client_started": False, "client_died": False,
                }])
                recorder.sync()
                subscribed = Event()
                lock = Lock()
                reads = 0
                malformed = []

                def receive(reply):
                    nonlocal reads
                    if reply.category == record.StartOfData:
                        subscribed.set()
                        return
                    if reply.category != record.FromClient:
                        return
                    native = "<" if sys.byteorder == "little" else ">"
                    endian = ({"<": ">", ">": "<"}[native]
                              if reply.client_swapped else native)
                    data = reply.data
                    while data:
                        if len(data) < 4:
                            malformed.append("short request")
                            return
                        length = struct.unpack_from(endian + "H", data, 2)[0] * 4
                        if length < 8 or length > len(data):
                            malformed.append("invalid request length")
                            return
                        if data[0] == 15 and struct.unpack_from(endian + "I", data, 4)[0] == root.id:
                            with lock:
                                reads += 1
                        data = data[length:]

                worker = Thread(target=lambda: recorder.record_enable_context(context, receive),
                                daemon=True)
                worker.start()
                assert subscribed.wait(5), "X RECORD did not start"

                def snapshot():
                    connection.sync()
                    sleep(0.2)  # Allow the server's recording stream to catch up.
                    with lock:
                        return reads

                def parked_sample(label):
                    start_count = snapshot()
                    start = monotonic()
                    sleep(2.5)
                    count = snapshot() - start_count
                    elapsed = monotonic() - start
                    assert 2 <= count <= ceil(elapsed * 4) + 2, (label, count, elapsed)
                    return count / elapsed

                idle_rate = parked_sample("parked")
                geometry = window.get_geometry()
                x = geometry.x + geometry.width // 2
                y = geometry.y + geometry.height - 34 - 8 - 6 - 3
                motion(x, y)
                sleep(0.5)
                button(X.ButtonPress)
                sleep(0.8)  # Cross the long-press threshold before sampling.
                before = origin(window)
                start_count = snapshot()
                start = monotonic()
                for step in range(40):
                    motion(x + (65 if step % 2 == 0 else -50), y - 40)
                    sleep(0.05)
                drag_count = snapshot() - start_count
                drag_elapsed = monotonic() - start
                after = origin(window)
                assert any(abs(a - b) > 20 for a, b in zip(before, after)), (before, after)
                assert 5 <= drag_count <= ceil(drag_elapsed * 15) + 3, (drag_count, drag_elapsed)
                assert drag_count / drag_elapsed > idle_rate * 1.25, (idle_rate, drag_count, drag_elapsed)
                button(X.ButtonRelease)
                motion(0, 0)
                sleep(2)
                recovered_rate = parked_sample("recovered")
                assert not malformed, malformed
                print(f"root queries per second: idle={idle_rate:.2f}, "
                      f"drag={drag_count / drag_elapsed:.2f}, recovered={recovered_rate:.2f}")
                print(json.dumps({"type": "quit"}), file=child.stdin, flush=True)
                assert child.wait(timeout=3) == 0
            finally:
                try:
                    if context is not None:
                        connection.record_disable_context(context)
                        connection.sync()
                        if worker is not None:
                            worker.join(timeout=5)
                            assert not worker.is_alive(), "X RECORD did not stop"
                        recorder.record_free_context(context)
                finally:
                    try:
                        if recorder is not None:
                            recorder.close()
                    finally:
                        if child.poll() is None:
                            child.kill()
                            child.wait()
    finally:
        connection.close()


if __name__ == "__main__":
    run(sys.argv[1])
