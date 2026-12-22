"""Pytest plugin that watches one chosen function and its inner functions: if, how deep and how long they ran."""

import json
import os
import sys
import threading
import time

TOOL_ID = 3
EVENTS = sys.monitoring.events
LOCK = threading.Lock()
STATE = {"called": False, "max_depth": 0, "running": 0, "longest_seconds": 0.0}
DEPTH = threading.local()
MATCHES = {}


def is_chosen(code) -> bool:

    """Tells if the code is the chosen function or an inner function of it, in the chosen file, and keeps the answer."""

    if code not in MATCHES:
        name = code.co_qualname.replace("<locals>.", "")
        chosen = os.environ["SUSPECT_NAME"]
        same_name = name == chosen or name.startswith(f"{chosen}.")
        MATCHES[code] = same_name and code.co_filename.endswith(os.environ["SUSPECT_FILE"])

    return MATCHES[code]


def write_state() -> None:

    """Writes what was seen so far, so that a test that is killed still leaves a result."""

    seen = {
        "called": STATE["called"],
        "max_depth": STATE["max_depth"],
        "still_running": STATE["running"] > 0,
        "longest_seconds": STATE["longest_seconds"],
        }

    with open(os.environ["SUSPECT_CALLED_FILE"], "w") as file:
        json.dump(seen, file)


def enter(code, offset: int):

    """Counts one more running copy of the chosen function in this thread, and ignores other code from now on."""

    if not is_chosen(code):
        return sys.monitoring.DISABLE

    with LOCK:
        DEPTH.value = getattr(DEPTH, "value", 0) + 1

        if DEPTH.value == 1:
            DEPTH.started = time.monotonic()

        first = not STATE["called"]
        STATE["called"] = True
        STATE["running"] += 1
        STATE["max_depth"] = max(STATE["max_depth"], DEPTH.value)

    if first:
        write_state()

    return None


def leave(code, offset: int, value):

    """Counts one running copy less when the chosen function returns, pauses or raises."""

    if not is_chosen(code):
        return sys.monitoring.DISABLE if not isinstance(value, BaseException) else None

    with LOCK:
        DEPTH.value = max(getattr(DEPTH, "value", 0) - 1, 0)
        STATE["running"] = max(STATE["running"] - 1, 0)

        if DEPTH.value == 0 and hasattr(DEPTH, "started"):
            STATE["longest_seconds"] = max(STATE["longest_seconds"], time.monotonic() - DEPTH.started)

    return None


def pytest_sessionfinish(session, exitstatus) -> None:

    """Writes the final result after all tests, when a thread may still run the chosen function."""

    write_state()


sys.monitoring.use_tool_id(TOOL_ID, "bug_siblings")

for event in (EVENTS.PY_START, EVENTS.PY_RESUME):
    sys.monitoring.register_callback(TOOL_ID, event, enter)

for event in (EVENTS.PY_RETURN, EVENTS.PY_YIELD, EVENTS.PY_UNWIND):
    sys.monitoring.register_callback(TOOL_ID, event, leave)

sys.monitoring.set_events(
    TOOL_ID,
    EVENTS.PY_START | EVENTS.PY_RESUME | EVENTS.PY_RETURN | EVENTS.PY_YIELD | EVENTS.PY_UNWIND,
    )
