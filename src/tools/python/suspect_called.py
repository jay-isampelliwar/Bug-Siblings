"""Pytest plugin that writes a mark when one chosen function of the library starts, in any thread."""

import os
import sys

TOOL_ID = 3
EVENTS = sys.monitoring.events


def plain_name(code) -> str:

    """Returns the name of the code as Class.method, without the parts for inner functions."""

    return code.co_qualname.replace("<locals>.", "")


def on_start(code, offset: int):

    """Writes the mark when the chosen function starts, and stops watching other code."""

    if plain_name(code) != os.environ["SUSPECT_NAME"] or not code.co_filename.endswith(os.environ["SUSPECT_FILE"]):
        return sys.monitoring.DISABLE

    with open(os.environ["SUSPECT_CALLED_FILE"], "w") as file:
        file.write("called")

    sys.monitoring.set_events(TOOL_ID, EVENTS.NO_EVENTS)

    return sys.monitoring.DISABLE


sys.monitoring.use_tool_id(TOOL_ID, "bug_siblings")
sys.monitoring.register_callback(TOOL_ID, EVENTS.PY_START, on_start)
sys.monitoring.set_events(TOOL_ID, EVENTS.PY_START)
