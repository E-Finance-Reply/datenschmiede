"""
The data profiler: what it reads out of existing files — and what it keeps to
itself. The files it sees are real data, so the privacy rules are tested one by
one, down to the text of every line it prints.
"""

import csv
import json
import os
import subprocess
import sys
from datetime import date, datetime, timedelta
from decimal import Decimal

import numpy as np
import pandas as pd
import pytest

import profile_data

# Stands for a real value in a file: a name, a diagnosis, an account number.
# Wherever it is placed below, it must not come back out.
SECRET = "GEHEIM-7f3a"

SCRIPT = os.path.join(os.path.dirname(profile_data.__file__), "profile_data.py")


def write_text(path, text, encoding="utf-8"):
    """Writes a text file byte for byte and returns its path as the request names it."""
    path.write_bytes(text.encode(encoding))
    return str(path)


def write_table(path, header, rows, delimiter=";", encoding="utf-8"):
    """Writes a CSV file with proper quoting and returns its path."""
    with open(path, "w", encoding=encoding, newline="") as handle:
        writer = csv.writer(handle, delimiter=delimiter)
        if header:
            writer.writerow(header)
        writer.writerows(rows)
    return str(path)


def profile(*files, **options):
    """The result for the given files; a file is a path or a whole request entry."""
    entries = [{"path": item} if isinstance(item, str) else item for item in files]
    return profile_data.profile_request({"version": 1, "files": entries, **options})


def column_of(result, name, file=0):
    return next(column for column in result["files"][file]["columns"] if column["name"] == name)


def single_column(tmp_path, values, **options):
    """The profile of a CSV file that has the one column `wert` with the given cells."""
    path = write_table(tmp_path / "spalte.csv", ["wert"], [[value] for value in values])
    return column_of(profile({"path": path, "delimiter": ";"}, **options), "wert")


def run_main(tmp_path, capsys, request):
    """Runs main() on a request file; returns the exit code, the events and the raw output."""
    path = tmp_path / "request.json"
    path.write_text(json.dumps(request), encoding="utf-8")
    code = profile_data.main([str(path)])
    captured = capsys.readouterr()
    return code, [json.loads(line) for line in captured.out.splitlines() if line.strip()], captured


# ---------------------------------------------------------------------------
# Reading: encoding, delimiter, header


def test_semicolons_and_cp1252_are_detected(tmp_path):
    path = write_text(tmp_path / "kunden.csv", "kunden_nr;name;größe\n1;Müller;1,80\n2;Jäger;1,75\n", "cp1252")
    described = profile(path)["files"][0]

    assert (described["format"], described["encoding"], described["delimiter"]) == ("csv", "cp1252", ";")
    assert described["has_header"] is True
    assert [column["name"] for column in described["columns"]] == ["kunden_nr", "name", "größe"]
    assert (described["row_count"], described["row_count_exact"], described["sampled_rows"]) == (2, True, 2)
    assert (described["sheet"], described["sheets"], described["error"]) == (None, [], None)


def test_commas_and_utf8_are_detected(tmp_path):
    path = write_text(tmp_path / "orte.csv", 'id,ort,notiz\n1,Köln,"rechts, am Rhein"\n2,Düren,"a;b"\n')
    described = profile(path)["files"][0]

    assert (described["encoding"], described["delimiter"]) == ("utf-8", ",")
    # The comma inside the quotes did not split the cell.
    assert [column["name"] for column in described["columns"]] == ["id", "ort", "notiz"]
    assert column_of({"files": [described]}, "notiz")["max_length"] == len("rechts, am Rhein")


DELIMITED = [("\t", "werte.tsv"), ("|", "werte.txt"), (";", "werte.csv"), (",", "werte.csv")]


@pytest.mark.parametrize("delimiter, name", DELIMITED)
def test_the_delimiter_is_the_one_that_splits_every_line_alike(tmp_path, delimiter, name):
    lines = ["a", "b", "c"], ["1", "x y", "2.5"], ["2", "z", "3.25"]
    path = write_text(tmp_path / name, "".join(delimiter.join(line) + "\n" for line in lines))
    described = profile(path)["files"][0]

    assert described["delimiter"] == delimiter
    assert [column["inferred_type"] for column in described["columns"]] == ["integer", "string", "float"]


def test_a_byte_order_mark_names_the_encoding_and_is_no_part_of_the_first_name(tmp_path):
    utf8 = profile(write_text(tmp_path / "bom.csv", "\ufeffid;name\n1;Ä\n2;Ö\n"))["files"][0]
    utf16 = profile(write_text(tmp_path / "wide.csv", "id;name\n1;Ä\n2;Ö\n", "utf-16"))["files"][0]

    assert (utf8["encoding"], utf16["encoding"]) == ("utf-8-sig", "utf-16")
    assert [column["name"] for column in utf8["columns"]] == ["id", "name"]
    assert [column["name"] for column in utf16["columns"]] == ["id", "name"]
    assert utf16["row_count"] == 2


def test_a_file_that_starts_with_a_record_has_no_header(tmp_path):
    path = write_text(tmp_path / "roh.csv", "1;Anna;2024-01-31\n2;Bob;2024-02-01\n3;Cy;2024-02-02\n")
    described = profile(path)["files"][0]

    assert described["has_header"] is False
    assert [column["name"] for column in described["columns"]] == ["column_1", "column_2", "column_3"]
    # The first line is a row, not a header.
    assert described["row_count"] == 3
    assert [column["inferred_type"] for column in described["columns"]] == ["integer", "string", "date"]


def test_a_file_of_nothing_but_text_is_read_with_a_header(tmp_path):
    described = profile(write_text(tmp_path / "text.csv", "name;ort\nAnna;Köln\nBob;Bonn\n"))["files"][0]

    assert described["has_header"] is True
    assert described["row_count"] == 2


def test_the_request_overrides_what_would_be_detected(tmp_path):
    path = write_text(tmp_path / "frei.csv", "a,b;c\nd,e;f\n", "cp1252")
    described = profile({"path": path, "delimiter": ";", "has_header": False, "encoding": "latin-1"})["files"][0]

    assert (described["delimiter"], described["has_header"], described["encoding"]) == (";", False, "latin-1")
    assert (len(described["columns"]), described["row_count"]) == (2, 2)


def test_the_format_follows_the_extension_unless_the_request_states_it(tmp_path):
    stated = write_text(tmp_path / "export.dat", "a;b\n1;2\n")
    unknown = write_text(tmp_path / "bild.png", "a;b\n1;2\n")
    result = profile({"path": stated, "format": "csv"}, unknown)

    assert (result["files"][0]["format"], result["files"][0]["error"]) == ("csv", None)
    assert (result["files"][1]["format"], result["files"][1]["columns"]) == (None, [])
    assert result["files"][1]["error"] == "The file type is not supported."


def test_names_that_are_missing_or_double_are_made_usable(tmp_path):
    path = write_text(tmp_path / "namen.csv", "id;;id;ID\n1;a;x;7\n2;b;y;8\n")
    described = profile({"path": path, "has_header": True})["files"][0]

    assert [column["name"] for column in described["columns"]] == ["id", "column_2", "id_2", "ID"]
    # Left to itself, the profiler takes a first line with a gap in it for a record.
    assert profile(path)["files"][0]["has_header"] is False


def test_a_delimiter_at_the_end_of_every_line_is_no_column(tmp_path):
    described = profile(write_text(tmp_path / "rand.csv", "id;name;\n1;Anna;\n2;Bob;\n"))["files"][0]

    assert described["has_header"] is True
    assert [column["name"] for column in described["columns"]] == ["id", "name"]


def test_lines_with_too_few_or_too_many_cells_do_not_end_the_read(tmp_path):
    result = profile(write_text(tmp_path / "schief.csv", "a;b\n1;2\n3;4;5;6\n7\n8;9\n"))

    # The short line is filled up, the long one left out.
    assert (result["files"][0]["error"], result["files"][0]["row_count"]) == (None, 3)
    assert (column_of(result, "a")["count"], column_of(result, "b")["count"]) == (3, 2)


def test_a_quotation_mark_that_never_closes_does_not_end_the_read(tmp_path):
    result = profile(write_text(tmp_path / "zoll.csv", 'id;artikel;preis\n1;"Rohr 5;2,50\n2;Draht;3,10\n3;Muffe;0,95\n'))

    assert (result["files"][0]["error"], result["files"][0]["row_count"]) == (None, 3)
    assert [column["inferred_type"] for column in result["files"][0]["columns"]] == ["integer", "string", "decimal"]


def test_a_large_file_is_only_sampled_and_its_rows_are_estimated(tmp_path, monkeypatch):
    monkeypatch.setattr(profile_data, "FULL_READ_BYTES", 100)
    path = write_text(tmp_path / "gross.csv", "id;wert\n" + "".join(f"{row};{row * 2}\n" for row in range(500)))
    result = profile(path, sample_rows=50)
    described = result["files"][0]

    assert (described["row_count"], described["row_count_exact"], described["sampled_rows"]) == (500, False, 50)
    assert column_of(result, "id")["max"] == 49
    assert result["warnings"] == ["gross.csv: only the first 50 rows were read; the row count is an estimate."]


# ---------------------------------------------------------------------------
# Type inference

UUIDS = ["3f2b8c1e-9d4a-4f6b-8a2e-1c5d7e9f0a1b", "A1B2C3D4-E5F6-4789-ABCD-EF0123456789"]

TYPES = [
    ("string", ["Anna", "Bob", "Cy"]),
    ("text", ["kurz", "x" * 256]),
    ("text", ["erste Zeile\nzweite Zeile", "kurz"]),
    ("integer", ["1", "-20", "+3", "0"]),
    ("integer", ["1.234.567", "12.345", "999"]),
    ("integer", ["1,234,567", "12,345", "999"]),
    ("integer", ["0", "1", "1", "0"]),
    ("float", ["1.5", "2.25", "3"]),
    ("float", ["1e3", "2.5"]),
    ("float", ["1,5", "2,25"]),
    ("decimal", ["1.50", "22.99", "0.05"]),
    ("decimal", ["1,50", "22,99", "0,05"]),
    ("decimal", ["1.234,50", "22,99", "1.000.000,00"]),
    ("decimal", ["1,234.50", "22.99"]),
    ("boolean", ["true", "false", "True"]),
    ("boolean", ["ja", "nein", "Ja"]),
    ("boolean", ["yes", "no"]),
    ("boolean", ["Y", "N"]),
    ("boolean", ["j", "n"]),
    ("boolean", ["wahr", "falsch"]),
    ("date", ["2024-01-31", "2023-12-01"]),
    ("date", ["31.01.2024", "01.12.2023"]),
    ("date", ["20240131", "19991201"]),
    ("datetime", ["2024-01-31T10:15:00", "2023-12-01T08:00:00"]),
    ("datetime", ["2024-01-31 10:15:00", "2023-12-01 08:00:00"]),
    ("datetime", ["31.01.2024 10:15", "01.12.2023 08:00"]),
    ("time", ["10:15", "08:00"]),
    ("time", ["10:15:30", "08:00:00"]),
    ("uuid", UUIDS),
    ("email", ["anna@example.org", "b.meier@firma-x.de"]),
    ("json", ['{"a": 1}', "[1, 2]"]),
]


@pytest.mark.parametrize("expected, values", TYPES)
def test_the_type_of_a_text_column_is_inferred(tmp_path, expected, values):
    assert single_column(tmp_path, values)["inferred_type"] == expected


CODES = [["007", "012", "100"], ["01067", "80331", "50667"], ["+49 30 1234", "+49 221 99"], ["1.5.2", "2.0.1"]]


@pytest.mark.parametrize("values", CODES)
def test_codes_with_leading_zeros_and_other_digit_texts_stay_strings(tmp_path, values):
    described = single_column(tmp_path, values)

    assert described["inferred_type"] == "string"
    assert (described["min"], described["max"], described["mean"]) == (None, None, None)


DATE_FORMATS = [
    (["2024-01-31", "2023-12-01"], "date", "%Y-%m-%d", "2023-12-01", "2024-01-31"),
    (["31.01.2024", "01.12.2023", "5.3.2024"], "date", "%d.%m.%Y", "2023-12-01", "2024-03-05"),
    (["12/31/2023", "01/15/2024"], "date", "%m/%d/%Y", "2023-12-31", "2024-01-15"),
    (["31/12/2023", "15/01/2024"], "date", "%d/%m/%Y", "2023-12-31", "2024-01-15"),
    (["20240131", "19991201"], "date", "%Y%m%d", "1999-12-01", "2024-01-31"),
    (["2024-01-31T10:15:00", "2023-12-01T08:00:00"], "datetime", "%Y-%m-%dT%H:%M:%S", "2023-12-01T08:00:00", "2024-01-31T10:15:00"),
    (["2024-01-31T10:15:00.250Z", "2023-12-01T08:00:00.5Z"], "datetime", "%Y-%m-%dT%H:%M:%S.%f%z", "2023-12-01T08:00:00.5Z", "2024-01-31T10:15:00.250Z"),
    (["2024-01-31 10:15:00", "2023-12-01 08:00:00"], "datetime", "%Y-%m-%d %H:%M:%S", "2023-12-01T08:00:00", "2024-01-31T10:15:00"),
    (["31.01.2024 10:15", "01.12.2023 08:00"], "datetime", "%d.%m.%Y %H:%M", "2023-12-01T08:00:00", "2024-01-31T10:15:00"),
    (["31.01.2024 10:15:30", "01.12.2023 08:00:05"], "datetime", "%d.%m.%Y %H:%M:%S", "2023-12-01T08:00:05", "2024-01-31T10:15:30"),
    (["10:15", "08:00"], "time", "%H:%M", "08:00:00", "10:15:00"),
    (["10:15:30", "08:00:05"], "time", "%H:%M:%S", "08:00:05", "10:15:30"),
]


@pytest.mark.parametrize("values, kind, pattern, low, high", DATE_FORMATS)
def test_dates_and_times_report_their_format_and_an_iso_range(tmp_path, values, kind, pattern, low, high):
    described = single_column(tmp_path, values)

    assert (described["inferred_type"], described["date_format"]) == (kind, pattern)
    assert (described["min"], described["max"]) == (low, high)
    assert (described["mean"], described["min_length"], described["distribution_hint"]) == (None, None, None)


NO_DATES = [
    ["31.02.2024", "01.12.2023"],  # no such day
    ["2024-01-31", "31.01.2024"],  # two formats in one column
    ["10:15", "10:15:30"],
    ["18991231", "17760704"],  # eight digits, but no year a file would hold as a compact date
    ["25:00", "10:61"],
]


@pytest.mark.parametrize("values", NO_DATES)
def test_one_date_format_has_to_fit_the_whole_column(tmp_path, values):
    described = single_column(tmp_path, values)

    assert described["inferred_type"] in ("string", "integer")
    assert described["date_format"] is None


def test_a_day_and_month_that_could_be_swapped_are_reported_as_ambiguous(tmp_path):
    path = write_table(tmp_path / "termine.csv", ["tag"], [["01/02/2024"], ["03/04/2024"]])
    result = profile({"path": path, "delimiter": ";"})

    assert column_of(result, "tag")["date_format"] == "%m/%d/%Y"
    assert result["warnings"] == ["termine.csv: column 'tag': fits both %m/%d/%Y and %d/%m/%Y; %m/%d/%Y was assumed."]


def test_a_type_needs_ninety_nine_percent_of_the_values(tmp_path):
    numbers = [str(number) for number in range(300)]
    path = write_table(tmp_path / "zahlen.csv", ["fast", "kaum"], [[n, n] for n in numbers] + [["x", "x"], ["1", "y"], ["2", "z"], ["3", "w"]])
    result = profile(path)

    # One stray value in 304 is tolerated and mentioned — by its number, not its text.
    assert column_of(result, "fast")["inferred_type"] == "integer"
    assert column_of(result, "kaum")["inferred_type"] == "string"
    assert result["warnings"] == [
        "zahlen.csv: column 'fast': 1 value(s) do not fit the inferred type integer and were left out of its statistics."
    ]
    assert (column_of(result, "fast")["min"], column_of(result, "fast")["max"]) == (0, 299)


def test_empty_cells_and_null_words_are_nulls(tmp_path):
    cells = ["1", "", "  ", "NULL", "null", "\\N", "NA", "N/A", "#N/A", "NaN", "7", " 3 "]
    path = write_table(tmp_path / "leer.csv", ["nr", "zahl"], [[index, cell] for index, cell in enumerate(cells)])
    described = column_of(profile(path), "zahl")

    assert (described["inferred_type"], described["count"], described["null_ratio"]) == ("integer", 3, 0.75)
    assert (described["min"], described["max"], described["distinct_count"]) == (1, 7, 3)
    # Conservative: other spellings are values ("None" is a name in some places).
    other = single_column(tmp_path, ["None", "nil", "Null", "-"])
    assert (other["count"], other["null_ratio"]) == (4, 0.0)


def test_a_column_without_values_is_a_string_column_of_nulls(tmp_path):
    path = write_text(tmp_path / "luecke.csv", "id;leer\n1;\n2;\n3;NULL\n")
    described = column_of(profile(path), "leer")

    assert (described["inferred_type"], described["count"], described["null_ratio"]) == ("string", 0, 1.0)
    assert (described["distinct_count"], described["unique"], described["min_length"]) == (0, False, None)
    assert (described["pattern"], described["categories"]) == (None, None)


# ---------------------------------------------------------------------------
# Statistics


def test_null_ratio_distinct_count_and_uniqueness(tmp_path):
    rows = [[str(index), "DE" if index % 2 else "AT", "" if index % 4 == 0 else f"n{index}"] for index in range(1, 41)]
    result = profile(write_table(tmp_path / "zahlen.csv", ["id", "land", "notiz"], rows))
    number, land, note = (column_of(result, name) for name in ("id", "land", "notiz"))

    assert (number["count"], number["null_ratio"], number["distinct_count"], number["unique"]) == (40, 0.0, 40, True)
    assert (land["count"], land["distinct_count"], land["unique"]) == (40, 2, False)
    assert (note["count"], note["null_ratio"], note["distinct_count"], note["unique"]) == (30, 0.25, 30, True)
    assert all(column["distinct_capped"] is False for column in (number, land, note))


def test_a_single_value_is_not_unique(tmp_path):
    assert single_column(tmp_path, ["allein"])["unique"] is False


def test_numbers_report_range_mean_deviation_and_decimals(tmp_path):
    rows = [["2", "1,50", "0.5"], ["4", "2,50", "1.25"], ["4", "3,00", "2"], ["6", "5,00", "0.125"]]
    result = profile(write_table(tmp_path / "zahlen.csv", ["ganz", "geld", "mess"], rows))
    whole, money, measured = (column_of(result, name) for name in ("ganz", "geld", "mess"))

    assert (whole["inferred_type"], whole["min"], whole["max"], whole["decimals"]) == ("integer", 2, 6, None)
    assert whole["mean"] == pytest.approx(4.0)
    assert whole["stddev"] == pytest.approx(np.std([2, 4, 4, 6]))
    assert (money["inferred_type"], money["min"], money["max"], money["decimals"]) == ("decimal", 1.5, 5.0, 2)
    assert money["mean"] == pytest.approx(3.0)
    assert (measured["inferred_type"], measured["min"], measured["max"], measured["decimals"]) == ("float", 0.125, 2.0, 3)
    assert (whole["min_length"], whole["max_length"], whole["date_format"]) == (None, None, None)


def test_values_that_mean_the_same_number_are_counted_once(tmp_path):
    described = single_column(tmp_path, ["1,50", "1,5", "+1,5", "2,25"])

    assert (described["inferred_type"], described["count"], described["distinct_count"]) == ("float", 4, 2)
    assert described["unique"] is False


def test_the_number_of_decimals_is_capped(tmp_path):
    assert single_column(tmp_path, ["0.123456789012345", "1.5"])["decimals"] == 10


def distributed(tmp_path, numbers):
    """The profile of a column of generated numbers, written with two decimals."""
    return single_column(tmp_path, [f"{number:.2f}" for number in numbers])


def test_evenly_spread_numbers_are_hinted_as_uniform(tmp_path):
    rng = np.random.default_rng(2026)

    assert distributed(tmp_path, rng.uniform(0, 500, 4000))["distribution_hint"] == "uniform"
    assert single_column(tmp_path, [str(n) for n in rng.integers(1, 1000, 4000)])["distribution_hint"] == "uniform"


def test_numbers_around_a_mean_are_hinted_as_normal(tmp_path):
    rng = np.random.default_rng(2026)

    assert distributed(tmp_path, rng.normal(170, 12, 4000))["distribution_hint"] == "normal"
    assert single_column(tmp_path, [str(round(n)) for n in rng.normal(45, 12, 4000)])["distribution_hint"] == "normal"


def test_skewed_and_scarce_numbers_get_no_shape(tmp_path):
    rng = np.random.default_rng(2026)

    assert distributed(tmp_path, rng.exponential(40, 4000))["distribution_hint"] == "other"
    assert single_column(tmp_path, ["1", "2", "3", "4"])["distribution_hint"] == "other"
    assert single_column(tmp_path, ["Anna", "Bob"])["distribution_hint"] is None


# ---------------------------------------------------------------------------
# Patterns


def test_a_numbered_key_is_a_sequence(tmp_path):
    described = single_column(tmp_path, [f"K-{number:06d}" for number in range(1, 201)])

    assert described["pattern"] == {"kind": "sequence", "prefix": "K-", "width": 6, "start": 1, "step": 1}
    assert (described["inferred_type"], described["unique"]) == ("string", True)


SEQUENCES = [
    ([str(number) for number in range(100, 160)], {"kind": "sequence", "prefix": "", "width": 0, "start": 100, "step": 1}),
    ([f"INV{number}" for number in range(8, 120, 2)], {"kind": "sequence", "prefix": "INV", "width": 0, "start": 8, "step": 2}),
    ([f"{number:04d}" for number in range(40)], {"kind": "sequence", "prefix": "", "width": 4, "start": 0, "step": 1}),
    # A few numbers were skipped or deleted: still the same scheme.
    ([f"A{number:03d}" for number in range(100) if number not in (17, 60)], {"kind": "sequence", "prefix": "A", "width": 3, "start": 0, "step": 1}),
]


@pytest.mark.parametrize("values, expected", SEQUENCES)
def test_sequences_report_prefix_width_start_and_step(tmp_path, values, expected):
    assert single_column(tmp_path, values)["pattern"] == expected


def scattered(prefix, count=60):
    """Unique numbers with a prefix that follow no counter."""
    rng = np.random.default_rng(5)
    return [f"{prefix}{number:06d}" for number in rng.choice(900_000, size=count, replace=False)]


NEAR_MISSES = [
    scattered("K-"),  # unique and prefixed, but not counting up
    [f"K-{number:04d}" for number in range(50)] + ["K-0001"],  # not unique
    [f"K-{number:04d}" for number in range(50)] + ["L-0050"],  # a second prefix
    [f"K-{number:04d}" for number in range(50)] + ["K-0050a"],  # not prefix + digits
    [f"KUNDENNUMMER-{number:04d}" for number in range(50)],  # 13 characters of prefix
    [f"K-{number:04d}" for number in range(0, 100, 2)] + [f"K-{number:04d}" for number in range(101, 141, 4)],  # no constant step
    ["K-01", "K-002", "K-3"],  # padded to different widths
    ["K-1", "K-2"],  # two values are no scheme
]


@pytest.mark.parametrize("values", NEAR_MISSES)
def test_a_near_miss_is_no_sequence(tmp_path, values):
    assert single_column(tmp_path, values)["pattern"] is None


def test_uuid_email_and_constant_columns_are_named_as_such(tmp_path):
    rows = [[UUIDS[index % 2], f"person{index}@example.org", "EUR", "x"] for index in range(6)]
    result = profile(write_table(tmp_path / "muster.csv", ["uid", "mail", "waehrung", "frei"], rows + [[UUIDS[0], "a@b.de", "EUR", "y"]]))

    assert column_of(result, "uid")["pattern"] == {"kind": "uuid"}
    assert column_of(result, "mail")["pattern"] == {"kind": "email"}
    assert column_of(result, "waehrung")["pattern"] == {"kind": "constant"}
    assert column_of(result, "frei")["pattern"] is None


# ---------------------------------------------------------------------------
# Privacy rule 1: no range for text


def test_text_columns_report_lengths_but_never_a_smallest_or_largest_value(tmp_path):
    rows = [
        ["Aaron Aal", "erste\nZeile", "aaron@example.org", UUIDS[0], '{"a": "Aal"}'],
        ["Zoe Zander", "letzte Zeile", "zoe@example.org", UUIDS[1], '{"z": "Zander"}'],
        ["Mia Mitte", "mittlere Zeile", "mia@example.org", UUIDS[0].replace("3", "4"), "[1]"],
    ]
    result = profile(write_table(tmp_path / "leute.csv", ["name", "notiz", "mail", "uid", "daten"], rows))
    kinds = {column["name"]: column["inferred_type"] for column in result["files"][0]["columns"]}

    assert kinds == {"name": "string", "notiz": "text", "mail": "email", "uid": "uuid", "daten": "json"}
    for column in result["files"][0]["columns"]:
        assert (column["min"], column["max"], column["mean"], column["stddev"]) == (None, None, None, None)
        assert column["min_length"] <= column["max_length"]
    assert (column_of(result, "name")["min_length"], column_of(result, "name")["max_length"]) == (9, 10)
    dumped = json.dumps(result, ensure_ascii=False)
    for value in ("Aaron", "Zoe", "Zander", "Mia", "example.org", UUIDS[0], "Zeile"):
        assert value not in dumped


# ---------------------------------------------------------------------------
# Privacy rules 2 and 3: value lists


def test_a_code_list_is_reported_with_counts(tmp_path):
    lands = ["DE"] * 60 + ["AT"] * 25 + ["CH"] * 15 + ["FR"] * 4 + ["LI"] * 3
    result = profile(write_table(tmp_path / "kunden.csv", ["id", "land"], [[index, land] for index, land in enumerate(lands)]))

    assert column_of(result, "land")["categories"] == {
        "values": [{"value": "DE", "count": 60}, {"value": "AT", "count": 25}, {"value": "CH", "count": 15}],
        # FR and LI occur fewer than five times: their seven rows are only counted.
        "other_count": 7,
    }
    assert column_of(result, "id")["categories"] is None


def test_whole_numbers_and_booleans_have_value_lists_too(tmp_path):
    rows = [[index % 3 + 1, "ja" if index % 4 else "Nein"] for index in range(120)]
    result = profile(write_table(tmp_path / "status.csv", ["stufe", "aktiv"], rows))

    assert column_of(result, "stufe")["categories"] == {
        "values": [{"value": "1", "count": 40}, {"value": "2", "count": 40}, {"value": "3", "count": 40}],
        "other_count": 0,
    }
    # However a boolean is spelled, its values are reported as true and false.
    assert column_of(result, "aktiv")["categories"] == {
        "values": [{"value": "true", "count": 90}, {"value": "false", "count": 30}],
        "other_count": 0,
    }


def repeated(values, times=40):
    return [value for value in values for _ in range(times)]


NO_CATEGORIES = [
    # (cells, request options) — each breaks exactly one of the conditions.
    (repeated(["a", "b", "c", "d"]), {"max_categories": 3}),  # more distinct values than allowed
    ([f"wert {index}" for index in range(160)], {}),  # unique
    (repeated(["1.5", "2.5", "3.75"]), {}),  # float
    (repeated(["1,50", "2,50", "3,75"]), {}),  # decimal
    (repeated(["2024-01-31", "2024-02-29"]), {}),  # date
    (repeated(["2024-01-31T10:00:00", "2024-02-29T11:00:00"]), {}),  # datetime
    (repeated(["10:15", "08:00"]), {}),  # time
    (repeated(["a@example.org", "b@example.org"]), {}),  # email
    (repeated(UUIDS), {}),  # uuid
    (repeated(['{"a": 1}', '{"a": 2}']), {}),  # json
    (repeated(["kurz", "zwei\nZeilen"]), {}),  # text
    ([f"wert {index % 70}" for index in range(160)], {"max_categories": 100}),  # each value fewer than three times
    (repeated(["kurz", "x" * 61]), {}),  # a value longer than 60 characters
    (repeated(["immer"]), {}),  # a single value is no list
]


@pytest.mark.parametrize("values, options", NO_CATEGORIES)
def test_no_value_list_unless_every_condition_holds(tmp_path, values, options):
    assert single_column(tmp_path, values, **options)["categories"] is None


def test_a_value_list_at_the_limits_is_still_reported(tmp_path):
    # Exactly as many values as allowed, each three times, one of 60 characters.
    values = repeated(["a", "b", "x" * 60], times=3) + ["a"] * 200
    described = single_column(tmp_path, values, max_categories=3, min_category_count=3)

    assert [entry["value"] for entry in described["categories"]["values"]] == ["a", "b", "x" * 60]


def test_a_rare_value_is_counted_but_not_named(tmp_path):
    values = ["rot"] * 80 + ["blau"] * 40 + [SECRET] * 4
    described = single_column(tmp_path, values)

    assert described["categories"] == {
        "values": [{"value": "rot", "count": 80}, {"value": "blau", "count": 40}],
        "other_count": 4,
    }
    assert single_column(tmp_path, values, min_category_count=50)["categories"] is None  # only "rot" would remain


def test_a_small_file_names_a_value_from_its_second_occurrence(tmp_path):
    values = ["rot"] * 20 + ["blau"] * 2 + ["gelb"] * 2 + [SECRET]
    small = single_column(tmp_path, values)
    large = single_column(tmp_path, values + ["rot"] * 80)

    assert [entry["value"] for entry in small["categories"]["values"]] == ["rot", "blau", "gelb"]
    assert small["categories"]["other_count"] == 1
    # From 100 rows on the configured threshold of five applies again.
    assert large["categories"] is None


def test_no_request_can_have_a_value_named_that_occurs_once(tmp_path):
    values = ["rot"] * 20 + ["blau"] * 9 + [SECRET]
    described = single_column(tmp_path, values, min_category_count=0)

    assert [entry["value"] for entry in described["categories"]["values"]] == ["rot", "blau"]
    assert SECRET not in json.dumps(described)


def test_a_stray_value_in_a_number_column_is_never_a_category(tmp_path):
    values = [str(index % 4) for index in range(1000)] + [SECRET] * 6
    described = single_column(tmp_path, values)

    assert described["inferred_type"] == "integer"
    assert [entry["value"] for entry in described["categories"]["values"]] == ["0", "1", "2", "3"]
    assert described["categories"]["other_count"] == 6


# ---------------------------------------------------------------------------
# Foreign keys — and privacy rule 4: values compared as hashes


def customers_and_orders(tmp_path):
    """100 customers; customer n has n % 4 orders, so 25 have none and none more than three."""
    customers = [[f"K-{number:04d}", f"Name {number}"] for number in range(1, 101)]
    orders = [[f"K-{number:04d}"] for number in range(1, 101) for _ in range(number % 4)]
    orders = [[index + 1, *order, index % 7 + 1] for index, order in enumerate(orders)]
    return (
        write_table(tmp_path / "kunden.csv", ["kunden_nr", "name"], customers),
        write_table(tmp_path / "bestellungen.csv", ["bestell_nr", "kunden_nr", "menge"], orders, delimiter=","),
    )


def test_a_foreign_key_is_found_with_its_children_per_parent(tmp_path):
    customers, orders = customers_and_orders(tmp_path)
    result = profile(customers, orders)

    assert result["fk_candidates"] == [{
        "from_file": orders,
        "from_column": "kunden_nr",
        "to_file": customers,
        "to_column": "kunden_nr",
        "containment": 1.0,
        "approximate": False,
        "name_affinity": True,
        "children_per_parent": {"min": 0, "p5": 0, "p95": 3, "max": 3},
    }]
    assert result["files"][0]["pk_candidates"] == ["kunden_nr", "name"]
    assert result["files"][1]["pk_candidates"] == ["bestell_nr"]


def test_the_order_of_the_files_does_not_matter(tmp_path):
    customers, orders = customers_and_orders(tmp_path)
    candidates = profile(orders, customers)["fk_candidates"]

    assert [(found["from_column"], found["to_file"]) for found in candidates] == [("kunden_nr", customers)]


def test_unrelated_files_with_overlapping_small_numbers_are_no_candidates(tmp_path):
    products = [[number, number % 5 + 1, 18 + number % 40] for number in range(1, 51)]
    people = [[number, 20 + number % 45, number % 3] for number in range(1, 201)]
    result = profile(
        write_table(tmp_path / "produkte.csv", ["id", "menge", "gewicht"], products),
        write_table(tmp_path / "personen.csv", ["id", "alter", "kinder"], people),
    )

    # Every number of the smaller file occurs among the 200 ids of the larger
    # one — which says nothing about them.
    assert result["fk_candidates"] == []
    assert [described["pk_candidates"] for described in result["files"]] == [["id"], ["id"]]


def test_a_key_into_a_counter_is_found_by_the_name_of_the_file(tmp_path):
    customers = [[number, f"Name {number}"] for number in range(1, 61)]
    orders = [[index + 1, index % 55 + 1, index % 9 + 1] for index in range(200)]
    result = profile(
        write_table(tmp_path / "kunden.csv", ["id", "name"], customers),
        write_table(tmp_path / "bestellungen.csv", ["id", "kunde_id", "menge"], orders),
    )

    assert [(found["from_column"], found["to_column"], found["name_affinity"]) for found in result["fk_candidates"]] == [
        ("kunde_id", "id", True)
    ]
    assert result["fk_candidates"][0]["children_per_parent"]["min"] == 0  # customers 56 to 60 never ordered


def test_values_that_are_mostly_unknown_to_the_parent_are_no_foreign_key(tmp_path):
    customers = [[f"K-{number:04d}"] for number in range(1, 101)]
    orders = [[f"K-{number:04d}"] for number in range(1, 111)]  # ten of 110 point nowhere
    result = profile(
        write_table(tmp_path / "kunden.csv", ["kunden_nr", "x"], [[*row, "a"] for row in customers]),
        write_table(tmp_path / "bestellungen.csv", ["kunden_nr", "y"], [[*row, "b"] for row in orders * 2]),
    )

    assert result["fk_candidates"] == []


def test_two_files_that_share_a_key_are_only_related_by_a_telling_name(tmp_path):
    left = [[f"A{number:03d}", number] for number in range(50)]
    plain = profile(
        write_table(tmp_path / "eins.csv", ["code", "x"], left),
        write_table(tmp_path / "zwei.csv", ["code", "y"], left),
    )
    telling = profile(
        write_table(tmp_path / "artikel.csv", ["artikel_nr", "x"], left),
        write_table(tmp_path / "preise.csv", ["artikel_nr", "y"], left),
    )

    assert plain["fk_candidates"] == []
    assert [(found["from_column"], found["name_affinity"]) for found in telling["fk_candidates"]] == [
        ("artikel_nr", True), ("artikel_nr", True)
    ]


def test_a_parent_of_few_values_needs_a_telling_name(tmp_path):
    lands = write_table(tmp_path / "laender.csv", ["land", "name"], [[code, f"Land {code}"] for code in ("DE", "AT", "CH", "FR", "IT")])
    people = [[index, ("DE", "AT", "CH")[index % 3], ("DE", "FR", "IT")[index % 3]] for index in range(1, 61)]
    result = profile(lands, write_table(tmp_path / "personen.csv", ["id", "land", "herkunft"], people))

    # Five codes are contained in many a column; only the one called like the parent is reported.
    assert [(found["from_column"], found["to_column"]) for found in result["fk_candidates"]] == [("land", "land")]
    assert result["fk_candidates"][0]["children_per_parent"] == {"min": 0, "p5": 0, "p95": 20, "max": 20}


def test_values_that_cannot_match_by_chance_need_no_telling_name(tmp_path):
    rng = np.random.default_rng(8)
    codes = [f"{number:08x}" for number in rng.choice(2**32, size=80, replace=False)]
    result = profile(
        write_table(tmp_path / "geraete.csv", ["seriennummer", "typ"], [[code, "a"] for code in codes]),
        write_table(tmp_path / "messungen.csv", ["nr", "quelle"], [[index, codes[index % 60]] for index in range(300)]),
    )

    assert [(found["from_column"], found["to_column"], found["name_affinity"]) for found in result["fk_candidates"]] == [
        ("quelle", "seriennummer", False)
    ]
    assert result["fk_candidates"][0]["children_per_parent"] == {"min": 0, "p5": 0, "p95": 5, "max": 5}


def test_candidates_are_sorted_by_containment_and_then_by_name(tmp_path):
    rng = np.random.default_rng(8)
    codes = [f"{number:08x}" for number in rng.choice(2**32, size=100, replace=False)]
    usage = [[index, codes[index % 90], codes[index % 90], "fremd" if index == 7 else codes[index % 90]] for index in range(270)]
    result = profile(
        write_table(tmp_path / "geraete.csv", ["geraet", "typ"], [[code, "a"] for code in codes]),
        write_table(tmp_path / "einsatz.csv", ["nr", "quelle", "geraet", "geraet_alt"], usage),
    )

    assert [(found["from_column"], found["containment"], found["name_affinity"]) for found in result["fk_candidates"]] == [
        ("geraet", 1.0, True), ("quelle", 1.0, False), ("geraet_alt", 0.989, True)
    ]


def test_a_sampled_side_makes_a_candidate_approximate(tmp_path, monkeypatch):
    customers, orders = customers_and_orders(tmp_path)
    monkeypatch.setattr(profile_data, "FULL_READ_BYTES", os.path.getsize(customers))
    result = profile(customers, orders, sample_rows=140)

    assert result["files"][1]["row_count_exact"] is False
    assert [found["approximate"] for found in result["fk_candidates"]] == [True]


AFFINITIES = [
    ("kunden_nr", "kunden_nr", "x.csv", True),
    ("Kunden-Nr", "kunden_nr", "x.csv", True),
    ("rechnung_kunden_nr", "kunden_nr", "x.csv", True),
    ("kunde_id", "id", "C:/daten/kunden.csv", True),
    ("customer_id", "id", "C:\\data\\Customers.csv", True),
    ("country_code", "code", "countries.csv", True),
    ("order", "nr", "orders.csv", True),
    ("id", "id", "a.csv", False),  # every table has one
    ("code", "code", "eins.csv", False),
    ("menge", "id", "kunden.csv", False),
    ("alter", "bestell_nr", "bestellungen.csv", False),
]


@pytest.mark.parametrize("child, parent, path, expected", AFFINITIES)
def test_name_affinity(child, parent, path, expected):
    assert profile_data.name_affinity(child, parent, path) is expected


def test_key_values_are_compared_as_hashes_and_never_reported(tmp_path, monkeypatch):
    customers, orders = customers_and_orders(tmp_path)
    seen = []
    search = profile_data.find_foreign_keys
    monkeypatch.setattr(profile_data, "find_foreign_keys", lambda keys: seen.extend(keys) or search(keys))
    result = profile(customers, orders)

    assert {key.name for key in seen} >= {"kunden_nr", "bestell_nr"}
    for key in seen:
        assert (key.hashes.dtype, key.counts.dtype) == (np.uint64, np.int64)
        # All a key column knows in words is where it comes from.
        assert {value for value in vars(key).values() if isinstance(value, str)} == {key.path, key.name, key.kind}
    dumped = json.dumps(result)
    assert not any(str(value) in dumped for key in seen for value in key.hashes.tolist())
    assert "K-0001" not in dumped and "Name 1" not in dumped
    assert "hashes" not in dumped


def test_a_single_file_needs_no_hashes(tmp_path, monkeypatch):
    customers, _ = customers_and_orders(tmp_path)
    monkeypatch.setattr(profile_data, "hash_keys", lambda keys: pytest.fail("hashed without a second file"))

    assert profile(customers)["fk_candidates"] == []


# ---------------------------------------------------------------------------
# Privacy rules 5 and 6: messages and output


def secret_file(tmp_path):
    """A file with the secret in a free text, as a rare code, and in cells that do not fit their column."""
    rng = np.random.default_rng(11)
    rows = []
    for index in range(400):
        rows.append([
            index + 1,
            SECRET if index in (17, 230) else ("DE", "AT", "CH")[index % 3],
            f"Anruf von {SECRET} wegen Rechnung {index}" if index % 50 == 0 else f"Notiz {index} {rng.integers(10**6)}",
            SECRET if index == 99 else f"{rng.uniform(1, 500):.2f}".replace(".", ","),
            SECRET if index == 5 else f"{index % 28 + 1:02d}.{index % 12 + 1:02d}.{1950 + index % 50}",
            f"{SECRET} {index}" if index == 300 else index * 3,
        ])
    return write_table(tmp_path / "kunden.csv", ["id", "land", "notiz", "betrag", "geburtstag", "punkte"], rows)


def test_a_secret_in_free_text_a_rare_code_and_a_malformed_cell_stays_in_the_file(tmp_path):
    result = profile(secret_file(tmp_path))
    kinds = {column["name"]: column["inferred_type"] for column in result["files"][0]["columns"]}

    # The profile is as useful as without the secret …
    assert kinds == {"id": "integer", "land": "string", "notiz": "string", "betrag": "decimal", "geburtstag": "date", "punkte": "integer"}
    assert column_of(result, "land")["categories"]["other_count"] == 2
    assert len(result["warnings"]) == 3
    # … and no part of it shows up anywhere.
    dumped = json.dumps(result, ensure_ascii=False)
    assert SECRET.lower() not in dumped.lower()
    assert "Anruf" not in dumped and "Rechnung" not in dumped


def test_warnings_name_files_and_columns_only(tmp_path):
    result = profile(secret_file(tmp_path))

    assert result["warnings"] == [
        f"kunden.csv: column '{name}': 1 value(s) do not fit the inferred type {kind} and were left out of its statistics."
        for name, kind in (("betrag", "decimal"), ("geburtstag", "date"), ("punkte", "integer"))
    ]


def test_a_column_that_fails_is_reported_by_the_type_of_the_error(tmp_path, monkeypatch):
    inferred = profile_data.infer_text

    def broken(values, counts):
        if SECRET in values:
            # What pandas says when a conversion fails: the cell, word for word.
            raise ValueError(f"could not convert string to float: '{SECRET}'")
        return inferred(values, counts)

    monkeypatch.setattr(profile_data, "infer_text", broken)
    result = profile(write_table(tmp_path / "kunden.csv", ["id", "name"], [[1, "Anna"], [2, SECRET], [3, "Cy"]]))

    assert result["files"][0]["error"] is None
    assert column_of(result, "id")["inferred_type"] == "integer"
    assert column_of(result, "name") == profile_data.empty_column("name")
    assert result["warnings"] == ["kunden.csv: column 'name': could not be profiled (ValueError)."]


def test_a_file_that_fails_is_reported_by_the_type_of_the_error(tmp_path, monkeypatch):
    def broken(path, entry, settings):
        raise RuntimeError(f"Error tokenizing data near '{SECRET}' in {path}")

    monkeypatch.setitem(profile_data.READERS, "csv", broken)
    result = profile(write_text(tmp_path / "kunden.csv", "a;b\n1;2\n"))

    assert result["files"][0]["error"] == "The file could not be read (RuntimeError)."
    assert SECRET not in json.dumps(result)


def test_one_unreadable_file_does_not_stop_the_others(tmp_path):
    good = write_text(tmp_path / "gut.csv", "id;name\n1;Anna\n2;Bob\n")
    empty = write_text(tmp_path / "leer.csv", "")
    broken = write_text(tmp_path / "kaputt.json", '[{"a": 1}, {"a": ')
    shaped = write_text(tmp_path / "objekt.json", '{\n  "a": 1\n}\n')
    missing = str(tmp_path / "fehlt.csv")
    result = profile(missing, good, empty, broken, shaped, str(tmp_path))

    assert [described["error"] for described in result["files"]] == [
        "The file was not found.",
        None,
        "The file is empty.",
        "The file is not valid JSON.",
        "The file is neither an array of objects nor JSON Lines.",
        "The file type is not supported.",
    ]
    assert [len(described["columns"]) for described in result["files"]] == [0, 2, 0, 0, 0, 0]
    assert [described["path"] for described in result["files"]][0] == missing
    failed = result["files"][0]
    assert (failed["row_count"], failed["sampled_rows"], failed["pk_candidates"]) == (0, 0, [])
    assert result["files"][1]["row_count"] == 2


def test_the_request_has_to_name_files():
    for request in ([], {}, {"files": "kunden.csv"}, {"files": [{"format": "csv"}]}, {"files": [{"path": ""}]}):
        with pytest.raises(profile_data.RequestError):
            profile_data.profile_request(request)


def test_limits_that_are_missing_or_unusable_fall_back_to_the_defaults():
    settings, entries = profile_data.read_request({"files": ["a.csv"], "sample_rows": "viele", "max_categories": None, "min_category_count": True})

    assert entries == [{"path": "a.csv"}]
    assert (settings.sample_rows, settings.max_categories, settings.min_category_count) == (100_000, 50, 5)


# ---------------------------------------------------------------------------
# JSON, Parquet, Excel


def json_records():
    return [
        {
            "id": index + 1,
            "kunde": {"name": f"Kunde {index % 4}", "ort": {"plz": "50667"}},
            "tags": ["neu", "b2b"][: index % 3],
            "betrag": None if index % 4 == 0 else index * 1.25 + 0.5,
            "aktiv": index % 2 == 0,
            "stufe": None if index % 5 == 0 else index % 3,
            "seit": f"2024-01-{index % 28 + 1:02d}",
        }
        for index in range(40)
    ]


def assert_json_profile(result):
    described = result["files"][0]
    kinds = {column["name"]: column["inferred_type"] for column in described["columns"]}

    assert (described["format"], described["row_count"], described["row_count_exact"], described["error"]) == ("json", 40, True, None)
    assert (described["encoding"], described["delimiter"], described["has_header"]) == (None, None, None)
    # One level of nesting becomes columns; what lies deeper, and every array, is one JSON value.
    assert kinds == {
        "id": "integer", "kunde.name": "string", "kunde.ort": "json", "tags": "json",
        "betrag": "float", "aktiv": "boolean", "stufe": "integer", "seit": "date",
    }
    assert (column_of(result, "betrag")["count"], column_of(result, "betrag")["null_ratio"]) == (30, 0.25)
    # A whole number with gaps stays a whole number.
    assert (column_of(result, "stufe")["count"], column_of(result, "stufe")["min"], column_of(result, "stufe")["max"]) == (32, 0, 2)
    assert column_of(result, "seit")["date_format"] == "%Y-%m-%d"
    assert (column_of(result, "tags")["min"], column_of(result, "tags")["min_length"]) == (None, 2)
    assert column_of(result, "tags")["categories"] is None
    assert [entry["value"] for entry in column_of(result, "aktiv")["categories"]["values"]] == ["false", "true"]
    assert described["pk_candidates"] == ["id"]


def test_a_json_array_of_objects(tmp_path):
    path = write_text(tmp_path / "kunden.json", json.dumps(json_records(), indent=1, ensure_ascii=False))

    assert_json_profile(profile(path))


def test_json_lines(tmp_path):
    path = write_text(tmp_path / "kunden.jsonl", "".join(json.dumps(record) + "\n\n" for record in json_records()))

    assert_json_profile(profile(path))


def test_json_lines_that_are_no_json_are_skipped_and_counted(tmp_path):
    lines = [json.dumps({"id": index}) for index in range(10)]
    path = write_text(tmp_path / "log.ndjson", "\n".join(lines[:5] + [f'{{"id": {SECRET}'] + lines[5:]) + "\n")
    result = profile(path)

    assert (result["files"][0]["row_count"], column_of(result, "id")["count"]) == (10, 10)
    assert result["warnings"] == ["log.ndjson: 1 line(s) are not valid JSON and were skipped."]


def test_a_large_json_lines_file_is_only_sampled(tmp_path, monkeypatch):
    monkeypatch.setattr(profile_data, "FULL_READ_BYTES", 100)
    path = write_text(tmp_path / "gross.jsonl", "".join(json.dumps({"id": index}) + "\n" for index in range(300)))
    described = profile(path, sample_rows=25)["files"][0]

    assert (described["row_count"], described["row_count_exact"], described["sampled_rows"]) == (300, False, 25)


def test_parquet_maps_its_own_types(tmp_path):
    pytest.importorskip("pyarrow")
    rows = 120
    frame = pd.DataFrame({
        "id": np.arange(1, rows + 1, dtype=np.int64),
        "kunde": pd.array([None if index % 10 == 0 else index % 30 + 1 for index in range(rows)], dtype="Int64"),
        "betrag": [Decimal(f"{index}.50") for index in range(rows)],
        "tag": [date(2024, 1, 1) + timedelta(days=index % 30) for index in range(rows)],
        "zeit": pd.date_range("2024-01-01 06:00", periods=rows, freq="h"),
        "mess": np.random.default_rng(4).normal(0, 1, rows),
        "land": [("DE", "AT", "CH")[index % 3] for index in range(rows)],
        "aktiv": [index % 2 == 0 for index in range(rows)],
        "tags": [["a", "b"][: index % 3] for index in range(rows)],
        "roh": [bytes([index % 5]) * 4 for index in range(rows)],
    })
    path = str(tmp_path / "daten.parquet")
    frame.to_parquet(path)
    result = profile(path, sample_rows=90)
    described = result["files"][0]
    kinds = {column["name"]: column["inferred_type"] for column in described["columns"]}

    # The number of rows comes from the metadata, however few are read.
    assert (described["format"], described["row_count"], described["row_count_exact"], described["sampled_rows"]) == ("parquet", 120, True, 90)
    assert kinds == {
        "id": "integer", "kunde": "integer", "betrag": "decimal", "tag": "date", "zeit": "datetime",
        "mess": "float", "land": "string", "aktiv": "boolean", "tags": "json", "roh": "string",
    }
    assert (column_of(result, "kunde")["count"], column_of(result, "kunde")["max"]) == (81, 30)
    assert (column_of(result, "betrag")["decimals"], column_of(result, "betrag")["max"]) == (2, 89.5)
    assert (column_of(result, "tag")["min"], column_of(result, "tag")["max"]) == ("2024-01-01", "2024-01-30")
    assert (column_of(result, "zeit")["min"], column_of(result, "zeit")["date_format"]) == ("2024-01-01T06:00:00", None)
    assert [entry["count"] for entry in column_of(result, "land")["categories"]["values"]] == [30, 30, 30]
    # Bytes are measured, nothing more.
    assert (column_of(result, "roh")["max_length"], column_of(result, "roh")["categories"]) == (4, None)
    assert result["warnings"] == ["daten.parquet: only the first 90 rows were read."]


def excel_frame():
    return pd.DataFrame({
        "nr": range(1, 61),
        "name": [f"Name {index % 6}" for index in range(60)],
        "preis": [index + 0.25 for index in range(60)],
        "datum": [datetime(2024, 1, 1) + timedelta(days=index) for index in range(60)],
        "zeitpunkt": [datetime(2024, 1, 1, 8) + timedelta(minutes=index * 7) for index in range(60)],
        "ok": [index % 3 == 0 for index in range(60)],
        "menge": [None if index % 10 == 0 else index % 5 for index in range(60)],
        "code": [f"{index % 4:03d}" for index in range(60)],
    })


def test_excel_reads_the_first_sheet_with_the_types_of_its_cells(tmp_path):
    pytest.importorskip("openpyxl")
    path = str(tmp_path / "mappe.xlsx")
    with pd.ExcelWriter(path) as writer:
        excel_frame().to_excel(writer, sheet_name="Daten", index=False)
        pd.DataFrame({"a": [1, 2]}).to_excel(writer, sheet_name="Anhang", index=False)
    result = profile(path)
    described = result["files"][0]
    kinds = {column["name"]: column["inferred_type"] for column in described["columns"]}

    assert (described["format"], described["sheet"], described["sheets"]) == ("xlsx", "Daten", ["Daten", "Anhang"])
    assert (described["has_header"], described["row_count"], described["row_count_exact"]) == (True, 60, True)
    assert (described["encoding"], described["delimiter"]) == (None, None)
    assert kinds == {
        "nr": "integer", "name": "string", "preis": "float", "datum": "date", "zeitpunkt": "datetime",
        "ok": "boolean", "menge": "integer", "code": "string",
    }
    # Excel has no date without a time: a column of midnights is a date column.
    assert (column_of(result, "datum")["min"], column_of(result, "datum")["max"]) == ("2024-01-01", "2024-02-29")
    assert column_of(result, "zeitpunkt")["min"] == "2024-01-01T08:00:00"
    assert (column_of(result, "menge")["count"], column_of(result, "menge")["max"]) == (54, 4)
    assert column_of(result, "preis")["decimals"] == 2
    assert described["pk_candidates"] == ["nr"]


def test_excel_reads_the_sheet_the_request_names(tmp_path):
    pytest.importorskip("openpyxl")
    path = str(tmp_path / "mappe.xlsx")
    with pd.ExcelWriter(path) as writer:
        excel_frame().to_excel(writer, sheet_name="Daten", index=False)
        pd.DataFrame([[1, "Anna"], [2, "Bob"], [3, "Cy"]]).to_excel(writer, sheet_name="Roh", index=False, header=False)
        pd.DataFrame().to_excel(writer, sheet_name="Leer", index=False)
    result = profile({"path": path, "sheet": "Roh"}, {"path": path, "sheet": "Fehlt"}, {"path": path, "sheet": "Leer"})
    raw, missing, empty = result["files"]

    assert (raw["sheet"], raw["has_header"], raw["row_count"]) == ("Roh", False, 3)
    assert [column["name"] for column in raw["columns"]] == ["column_1", "column_2"]
    assert (missing["error"], missing["sheets"], missing["columns"]) == ("The sheet was not found.", ["Daten", "Roh", "Leer"], [])
    assert (empty["error"], empty["sheet"]) == ("The sheet is empty.", "Leer")


def test_excel_tables_with_a_margin_and_numbers_stored_as_text(tmp_path):
    openpyxl = pytest.importorskip("openpyxl")
    book = openpyxl.Workbook()
    sheet = book.active
    sheet.append([None, None, None, None, None])
    sheet.append([None, "Nr", "Betrag", "Code", "Formel"])
    for number in range(1, 31):
        sheet.append([None, number, f"{number},50", f"{number:04d}", f"=B{number + 2}*2"])
    path = str(tmp_path / "rand.xlsx")
    book.save(path)
    result = profile(path)
    described = result["files"][0]

    # The empty row above and the empty column beside the table are no data.
    assert (described["has_header"], described["row_count"]) == (True, 30)
    assert [column["name"] for column in described["columns"]] == ["Nr", "Betrag", "Code", "Formel"]
    # Text that reads as a number is profiled as one — "0001" is not such a text.
    assert (column_of(result, "Betrag")["inferred_type"], column_of(result, "Betrag")["max"]) == ("decimal", 30.5)
    assert column_of(result, "Code")["pattern"] == {"kind": "sequence", "prefix": "", "width": 4, "start": 1, "step": 1}
    # A formula nobody calculated has no value.
    assert (column_of(result, "Formel")["count"], column_of(result, "Formel")["null_ratio"]) == (0, 1.0)


def test_a_file_of_nothing_but_a_header_has_columns_without_rows(tmp_path):
    result = profile(write_text(tmp_path / "kopf.csv", "id;name;betrag\n"))
    described = result["files"][0]

    assert (described["error"], described["row_count"], described["has_header"]) == (None, 0, True)
    assert [(column["name"], column["count"], column["null_ratio"]) for column in described["columns"]] == [
        ("id", 0, 0.0), ("name", 0, 0.0), ("betrag", 0, 0.0)
    ]
    assert described["pk_candidates"] == []


# ---------------------------------------------------------------------------
# The script: events, exit codes, and nothing else on the output

EVENTS = {"start", "file_start", "file_done", "result", "error"}


def test_main_reports_progress_and_the_result_as_events(tmp_path, capsys):
    customers, orders = customers_and_orders(tmp_path)
    code, events, captured = run_main(tmp_path, capsys, {"version": 1, "files": [{"path": customers}, {"path": orders}]})

    assert code == 0
    assert [event["event"] for event in events] == ["start", "file_start", "file_done", "file_start", "file_done", "result"]
    assert events[0] == {"event": "start", "files": 2}
    assert events[1] == {"event": "file_start", "index": 0, "path": customers}
    assert events[2] == {"event": "file_done", "index": 0, "path": customers, "rows": 100}
    assert events[4] == {"event": "file_done", "index": 1, "path": orders, "rows": 150}
    result = events[-1]["result"]
    assert sorted(result) == ["files", "fk_candidates", "version", "warnings"]
    assert (result["version"], len(result["files"]), len(result["fk_candidates"])) == (1, 2, 1)
    assert result == profile(customers, orders)
    assert captured.err == ""


def test_every_file_and_column_has_exactly_the_keys_of_the_contract(tmp_path):
    described = profile(secret_file(tmp_path), str(tmp_path / "fehlt.csv"))["files"]
    file_keys = [
        "path", "format", "encoding", "delimiter", "has_header", "sheet", "sheets", "row_count", "row_count_exact",
        "sampled_rows", "error", "columns", "pk_candidates",
    ]
    column_keys = [
        "name", "inferred_type", "count", "null_ratio", "distinct_count", "distinct_capped", "unique", "min", "max",
        "mean", "stddev", "decimals", "min_length", "max_length", "date_format", "distribution_hint", "pattern",
        "categories",
    ]

    assert [list(entry) for entry in described] == [file_keys, file_keys]
    assert all(list(column) == column_keys for column in described[0]["columns"])


def test_main_prints_nothing_but_events_and_none_of_them_holds_a_secret(tmp_path, capsys):
    request = {"files": [{"path": secret_file(tmp_path)}, {"path": str(tmp_path / "fehlt.csv")}]}
    code, events, captured = run_main(tmp_path, capsys, request)

    assert code == 0
    assert {event["event"] for event in events} <= EVENTS
    assert [event["event"] for event in events].count("result") == 1 and events[-1]["event"] == "result"
    # Every line is an event: no debug output, no warning of a library.
    assert len(captured.out.splitlines()) == len(events)
    assert captured.err == ""
    assert SECRET.lower() not in captured.out.lower()


def test_an_unexpected_error_is_reported_by_its_type_alone(tmp_path, capsys, monkeypatch):
    def broken(request, notify=None):
        raise KeyError(f"cell '{SECRET}' of {request['files'][0]['path']}")

    monkeypatch.setattr(profile_data, "profile_request", broken)
    code, events, captured = run_main(tmp_path, capsys, {"files": [{"path": "kunden.csv"}]})

    assert code == 2
    assert events == [{"event": "error", "message": "Unexpected error (KeyError)."}]
    assert SECRET not in captured.out + captured.err
    assert "Traceback" not in captured.out + captured.err


def test_a_request_that_cannot_be_read_ends_the_run(tmp_path, capsys):
    (tmp_path / "kaputt.json").write_text("{nicht json", encoding="utf-8")

    assert profile_data.main([]) == 2
    assert profile_data.main([str(tmp_path / "fehlt.json")]) == 2
    assert profile_data.main([str(tmp_path / "kaputt.json")]) == 2
    events = [json.loads(line) for line in capsys.readouterr().out.splitlines()]
    assert [event["message"] for event in events] == [
        "Usage: profile_data.py <request.json>",
        "Unable to read the request file (FileNotFoundError).",
        "Unable to read the request file (JSONDecodeError).",
    ]
    code, events, _ = run_main(tmp_path, capsys, {"files": []})
    assert (code, events) == (0, [{"event": "start", "files": 0}, {"event": "result", "result": {"version": 1, "files": [], "fk_candidates": [], "warnings": []}}])
    code, events, _ = run_main(tmp_path, capsys, {"dateien": []})
    assert (code, events) == (2, [{"event": "error", "message": "The request names no files."}])


MISSING = [
    (["mappe.xlsx"], ["openpyxl"], ["openpyxl"]),
    (["daten.parquet"], ["pyarrow"], ["pyarrow"]),
    (["kunden.csv", "mappe.xlsm", "daten.pq"], ["openpyxl", "pyarrow"], ["openpyxl", "pyarrow"]),
    (["mappe.xlsx", "daten.parquet"], ["pyarrow"], ["pyarrow"]),
]


@pytest.mark.parametrize("names, absent, expected", MISSING)
def test_a_missing_optional_package_ends_the_run_with_its_name(tmp_path, capsys, monkeypatch, names, absent, expected):
    if set(absent) != {"openpyxl", "pyarrow"}:
        # The package that is NOT made to disappear has to be there for this case.
        pytest.importorskip(({"openpyxl", "pyarrow"} - set(absent)).pop())
    for package in absent:
        # None in sys.modules makes the import fail the way a missing package does.
        monkeypatch.setitem(sys.modules, package, None)
    code, events, _ = run_main(tmp_path, capsys, {"files": [{"path": str(tmp_path / name)} for name in names]})

    assert code == 3
    assert events == [{
        "event": "error",
        "code": "missing-packages",
        "packages": expected,
        "message": "Missing Python packages: " + ", ".join(expected),
    }]


def test_a_request_without_such_files_never_imports_the_optional_packages(tmp_path, capsys, monkeypatch):
    monkeypatch.setitem(sys.modules, "openpyxl", None)
    monkeypatch.setitem(sys.modules, "pyarrow", None)
    path = write_text(tmp_path / "kunden.csv", "id;name\n1;Anna\n2;Bob\n")
    code, events, _ = run_main(tmp_path, capsys, {"files": [{"path": path}, {"path": write_text(tmp_path / "k.json", "[]")}]})

    assert code == 0
    assert events[-1]["result"]["files"][0]["error"] is None


def test_the_script_runs_on_its_own_and_speaks_utf8(tmp_path):
    path = write_text(tmp_path / "größen.csv", "größe;straße\n1,80;Hauptstraße\n1,75;Hauptstraße\n", "cp1252")
    request = tmp_path / "request.json"
    request.write_text(json.dumps({"version": 1, "files": [{"path": path}]}, ensure_ascii=False), encoding="utf-8")
    finished = subprocess.run([sys.executable, SCRIPT, str(request)], capture_output=True, timeout=120)
    events = [json.loads(line) for line in finished.stdout.decode("utf-8").splitlines()]

    assert finished.returncode == 0
    assert finished.stderr == b""
    assert [event["event"] for event in events] == ["start", "file_start", "file_done", "result"]
    assert events[1]["path"] == path
    assert [column["name"] for column in events[-1]["result"]["files"][0]["columns"]] == ["größe", "straße"]
    failed = subprocess.run([sys.executable, SCRIPT], capture_output=True, timeout=120)
    assert (failed.returncode, failed.stderr) == (2, b"")
