"""Guard frequencies: what counts as the guard, and how the form's guard choice is added to the frequency list."""

import pytest

from app.services.radio_rules import is_guard, with_guard


@pytest.mark.parametrize(
    "mhz,expected",
    [
        (243.0, True),
        (121.5, True),
        # within 1 kHz is still the guard
        (243.001, True),
        (242.999, True),
        (121.501, True),
        (121.499, True),
        # beyond 1 kHz it is not
        (243.002, False),
        (121.498, False),
        (251.0, False),
        (30.0, False),
    ],
)
def test_is_guard(mhz, expected):
    # WHEN / THEN
    assert is_guard(mhz) is expected


@pytest.mark.parametrize(
    "frequencies,choice,expected",
    [
        ([(251.0, "AM")], None, [(251.0, "AM")]),
        ([(251.0, "AM")], "uhf", [(251.0, "AM"), (243.0, "AM")]),
        ([(251.0, "AM")], "vhf", [(251.0, "AM"), (121.5, "AM")]),
        ([(251.0, "AM")], "both", [(251.0, "AM"), (243.0, "AM"), (121.5, "AM")]),
        # already typed by hand: not added twice
        ([(243.0, "AM"), (251.0, "AM")], "both", [(243.0, "AM"), (251.0, "AM"), (121.5, "AM")]),
        ([(121.5, "AM")], "vhf", [(121.5, "AM")]),
        # the guard is AM: a typed FM frequency on the same value is another channel
        ([(243.0, "FM")], "uhf", [(243.0, "FM"), (243.0, "AM")]),
    ],
)
def test_with_guard_adds_the_chosen_guard_frequencies_once(frequencies, choice, expected):
    # WHEN / THEN
    assert with_guard(frequencies, choice) == expected
