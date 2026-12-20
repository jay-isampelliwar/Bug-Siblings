"""Proof that the ASCII85 filter needs an output limit like the LZW, Flate and RunLength filters."""

import pytest

from pypdf.errors import LimitReachedError
from pypdf.filters import ASCII85Decode

SHARED_OUTPUT_LIMIT = 75_000_000
BYTES_PER_Z = 4


def test_ascii85_output_is_limited() -> None:

    """A small input that expands above the shared limit must be refused."""

    letters = SHARED_OUTPUT_LIMIT // BYTES_PER_Z + 1
    data = b"z" * letters + b"~>"

    with pytest.raises(LimitReachedError):
        ASCII85Decode.decode(data)
