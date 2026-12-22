"""Pytest plugin that writes how much the highest memory of the test run grew, in bytes."""

import os
import resource

import pytest


@pytest.hookimpl(hookwrapper=True)
def pytest_runtestloop(session: pytest.Session):

    """Reads the highest memory after loading the tests and after running them, and writes the growth."""

    before = resource.getrusage(resource.RUSAGE_SELF).ru_maxrss

    yield

    after = resource.getrusage(resource.RUSAGE_SELF).ru_maxrss

    with open(os.environ["MEMORY_PEAK_FILE"], "w") as file:
        file.write(str((after - before) * 1024))
