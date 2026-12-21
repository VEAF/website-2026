"""The radio bookmarks written into a Tacview file as it streams through: placed among the frames, the file otherwise
untouched."""

import io
import struct
import zipfile
import zlib
from datetime import UTC, datetime, timedelta

import pytest

from app.services import acmi_bookmarks
from app.services.acmi_bookmarks import Bookmark

REFERENCE = datetime(2026, 6, 1, 12, 0, tzinfo=UTC)

ACMI = (
    "\ufeffFileType=text/acmi/tacview\n"
    "FileVersion=2.2\n"
    "0,ReferenceTime=2026-06-01T12:00:00Z\n"
    "0,Briefing=Line one\\\n"
    "#1\n"
    "#0\n"
    "1,T=1|2|3,Name=F-16C\n"
    "#10.5\n"
    "1,T=1|2|4\n"
    "#20\n"
    "1,T=1|2|5\n"
).encode()


def _at(seconds: float) -> datetime:
    return REFERENCE + timedelta(seconds=seconds)


def _rewrite(data: bytes, bookmarks: list[Bookmark], size: int | None = None) -> bytes:
    rewriter = acmi_bookmarks.Rewriter(bookmarks)
    if size is None:
        return rewriter.feed(data) + rewriter.finish()
    out = b"".join(rewriter.feed(data[i : i + size]) for i in range(0, len(data), size))
    return out + rewriter.finish()


def test_a_bookmark_goes_in_its_own_frame_before_the_first_later_one():
    # GIVEN: two transmissions between the frames 10.5 and 20, one before 10.5
    bookmarks = [Bookmark(_at(12.25), "b"), Bookmark(_at(5), "a"), Bookmark(_at(15), "c")]

    # WHEN
    out = _rewrite(ACMI, bookmarks).decode()

    # THEN: sorted, each in a frame of its own, the file's own frames unchanged
    assert out == ACMI.decode().replace("#10.5\n", "#5\n0,Event=Bookmark|a\n#10.5\n").replace(
        "#20\n", "#12.25\n0,Event=Bookmark|b\n#15\n0,Event=Bookmark|c\n#20\n"
    )


def test_a_bookmark_after_the_last_frame_ends_the_file_and_one_before_its_start_is_left_out():
    # GIVEN
    bookmarks = [Bookmark(_at(-3), "before"), Bookmark(_at(25), "after")]

    # WHEN
    out = _rewrite(ACMI, bookmarks).decode()

    # THEN
    assert out == ACMI.decode() + "#25\n0,Event=Bookmark|after\n"


def test_a_line_that_goes_on_a_value_is_no_frame_even_if_it_looks_like_one():
    # GIVEN: the briefing's second line is « #1 »

    # WHEN
    out = _rewrite(ACMI, [Bookmark(_at(0.5), "a")], 3)

    # THEN
    assert b"Line one\\\n#1\n#0\n" in out
    assert b"#0.5\n0,Event=Bookmark|a\n#10.5\n" in out


@pytest.mark.parametrize("size", [1, 2, 7, 64])
@pytest.mark.parametrize("seconds", [[5, 15, 25], [5], [12]])
def test_the_pieces_the_file_comes_in_change_nothing(size, seconds):
    # GIVEN: the last bookmark after the end of the file, or placed before it
    bookmarks = [Bookmark(_at(s), str(s)) for s in seconds]

    # WHEN / THEN
    assert _rewrite(ACMI, bookmarks, size) == _rewrite(ACMI, bookmarks)


def test_a_file_whose_reference_time_cannot_be_read_stays_as_it_is():
    # GIVEN
    data = ACMI.replace(b"0,ReferenceTime=2026-06-01T12:00:00Z\n", b"")

    # WHEN / THEN
    assert _rewrite(data, [Bookmark(_at(5), "a")]) == data


def test_the_reference_time_may_share_its_line_with_other_properties():
    # GIVEN: DCS writes it alone, the format allows it among others
    data = ACMI.replace(b"0,ReferenceTime=", b"0,Title=A\\, B,ReferenceTime=")

    # WHEN
    out = _rewrite(data, [Bookmark(_at(5), "a")])

    # THEN
    assert b"#5\n0,Event=Bookmark|a\n#10.5\n" in out


def test_carriage_returns_are_kept():
    # GIVEN
    data = ACMI.replace(b"\n", b"\r\n")

    # WHEN
    out = _rewrite(data, [Bookmark(_at(5), "a")])

    # THEN
    assert out == data.replace(b"#10.5\r\n", b"#5\n0,Event=Bookmark|a\n#10.5\r\n")


def test_without_bookmarks_the_bytes_pass_as_they_came():
    # WHEN / THEN
    assert _rewrite(ACMI, [], 5) == ACMI


# --- a .zip.acmi: the text inside a zip ---


def _zip(text: bytes, name: str = "Tacview-20261218-DCS-Foothold.txt.acmi") -> bytes:
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, "w", zipfile.ZIP_DEFLATED) as archive:
        archive.writestr(name, text)
    return buffer.getvalue()


@pytest.mark.parametrize("size", [3, 100, 1 << 16])
def test_a_zipped_file_is_unzipped_rewritten_and_zipped_again(size):
    # GIVEN
    data = _zip(ACMI)

    # WHEN
    out = _rewrite(data, [Bookmark(_at(5), "a")], size)

    # THEN: one member, the same name, the text with its bookmark
    archive = zipfile.ZipFile(io.BytesIO(out))
    assert archive.testzip() is None
    assert archive.namelist() == ["Tacview-20261218-DCS-Foothold.txt.acmi"]
    member = archive.read("Tacview-20261218-DCS-Foothold.txt.acmi")
    assert member == ACMI.replace(b"#10.5\n", b"#5\n0,Event=Bookmark|a\n#10.5\n")
    assert archive.getinfo("Tacview-20261218-DCS-Foothold.txt.acmi").compress_type == zipfile.ZIP_DEFLATED


def test_a_zip_written_as_a_stream_is_read_too():
    # GIVEN: sizes after the data (data descriptor), as a recorder that cannot seek writes them
    header = struct.pack("<4s5H3L2H", b"PK\x03\x04", 20, 0x08, 8, 0, 0, 0, 0, 0, 5, 0) + b"a.txt"
    deflater = zlib.compressobj(6, zlib.DEFLATED, -15)
    body = deflater.compress(ACMI) + deflater.flush()
    data = header + body + struct.pack("<4s3L", b"PK\x07\x08", zlib.crc32(ACMI), len(body), len(ACMI))

    # WHEN
    out = _rewrite(data, [Bookmark(_at(5), "a")], 50)

    # THEN
    assert b"0,Event=Bookmark|a" in zipfile.ZipFile(io.BytesIO(out)).read("a.txt")


def test_a_zip_it_cannot_read_as_a_stream_stays_as_it_is():
    # GIVEN: stored, sizes after the data: where it ends cannot be told
    header = struct.pack("<4s5H3L2H", b"PK\x03\x04", 20, 0x08, 0, 0, 0, 0, 0, 0, 5, 0) + b"a.txt"
    data = header + ACMI

    # WHEN
    rewriter = acmi_bookmarks.Rewriter([Bookmark(_at(5), "a")])
    out = b"".join(rewriter.feed(data[i : i + 7]) for i in range(0, len(data), 7)) + rewriter.finish()

    # THEN: and the LISEZ-MOI will not promise bookmarks
    assert out == data
    assert rewriter.placed == 0


# --- the text of a bookmark ---


@pytest.mark.parametrize(
    ("transmission", "text"),
    [
        (
            {"frequency_mhz": 251.0, "modulation": "AM", "sender": "Enfield 1-1", "coalition": 2},
            "251.000 AM — Enfield 1-1 (bleus)",
        ),
        (
            {"frequency_mhz": 30.025, "modulation": "FM", "sender": None, "coalition": 1},
            "30.025 FM — inconnu (rouges)",
        ),
        (
            {"frequency_mhz": 121.5, "modulation": "AM", "sender": "ATIS, Batumi\nbis|x\\", "coalition": 0},
            "121.500 AM — ATIS\\, Batumi bis/x/ (neutres)",
        ),
        ({"frequency_mhz": None, "sender": "X" * 60, "coalition": None}, "? — " + "X" * 31 + "…"),
    ],
)
def test_the_text_says_the_frequency_who_speaks_and_the_side_escaped_for_the_acmi(transmission, text):
    # WHEN / THEN
    assert acmi_bookmarks.label(transmission) == text
