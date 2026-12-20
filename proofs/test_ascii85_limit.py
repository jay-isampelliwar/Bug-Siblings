"""Proof that the ASCII85 filter needs an output limit like the LZW, Flate and RunLength filters."""

import tracemalloc

import pytest

from pypdf.errors import LimitReachedError
from pypdf.filters import ASCII85Decode

SHARED_OUTPUT_LIMIT = 75_000_000
BYTES_PER_Z = 4


def oversized_input() -> bytes:

    """Return a small input that expands just above the shared limit."""

    letters = SHARED_OUTPUT_LIMIT // BYTES_PER_Z + 1

    return b"z" * letters + b"~>"


def test_ascii85_output_is_limited() -> None:

    """A small input that expands above the shared limit must be refused."""

    with pytest.raises(LimitReachedError):
        ASCII85Decode.decode(oversized_input())


def test_ascii85_limit_stops_before_memory_is_used() -> None:

    """The refusal must come before the full output is in memory."""

    data = oversized_input()
    tracemalloc.start()

    try:

        with pytest.raises(LimitReachedError):
            ASCII85Decode.decode(data)

        _, peak = tracemalloc.get_traced_memory()

    finally:
        tracemalloc.stop()

    assert peak < SHARED_OUTPUT_LIMIT
