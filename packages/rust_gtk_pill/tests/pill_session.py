"""Plumbing shared by the GTK pill harnesses run under xvfb-run.

Every harness launches the built binary, reads its JSON lines from stdout on a
thread so a read always has a deadline, and finds the pill window by the
`_NET_WM_PID` of the child it launched. Those steps are identical in each
harness, so they live here and a harness keeps only what it asserts.

python-xlib is an operator prerequisite named in each harness docstring, so an
analyzer image without it cannot resolve these imports.
"""

import json
from queue import Empty, Queue
from threading import Thread
from time import monotonic, sleep

from Xlib import X  # pylint: disable=import-error


def stdout_events(stream):
    """A child's JSON lines as a queue, so a read always has a deadline.

    A blocking `readline()` cannot be interrupted, so a pill that stalls before
    its first line would hang the harness instead of failing it.
    """
    events = Queue()

    def read_stdout():
        for line in stream:
            events.put(json.loads(line))
        events.put(None)

    Thread(target=read_stdout, daemon=True).start()
    return events


def send_message(child, kind, **fields):
    print(json.dumps({"type": kind, **fields}), file=child.stdin, flush=True)


def await_message(events, kind, timeout=6.0, unexpected=()):
    """The next message of `kind`, or an error naming what arrived instead."""
    deadline = monotonic() + timeout
    while monotonic() < deadline:
        try:
            message = events.get(timeout=max(0.01, deadline - monotonic()))
        except Empty:
            break
        if message is None:
            raise RuntimeError(f"pill exited before {kind}")
        if message["type"] == kind:
            return message
        if message["type"] in unexpected:
            raise AssertionError(f"unexpected IPC while waiting for {kind}: {message}")
    raise AssertionError(f"timed out waiting for {kind}")


def find_window(connection, root, pid, timeout=5.0):
    """The mapped window owned by `pid`, or None once `timeout` passes."""
    pid_atom = connection.intern_atom("_NET_WM_PID")
    deadline = monotonic() + timeout
    while monotonic() < deadline:
        for candidate in root.query_tree().children:
            owner = candidate.get_full_property(pid_atom, X.AnyPropertyType)
            if (owner is not None and owner.value[0] == pid
                    and candidate.get_attributes().map_state == X.IsViewable):
                return candidate
        sleep(0.02)
    return None


def geometry(window):
    """A window's origin and size, in the four numbers a rect uses."""
    result = window.get_geometry()
    return result.x, result.y, result.width, result.height
