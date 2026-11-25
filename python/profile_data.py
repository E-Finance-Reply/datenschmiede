# Datenschmiede data profiler — Python runtime.
#
# Invoked by the extension host with the path of a request JSON file that names
# EXISTING data files the user picked (CSV, Excel, JSON, Parquet):
#
#   python profile_data.py <request.json>
#
# Reads them and reports, per column, what a generator of synthetic data needs
# to know: the inferred type, the share of nulls, uniqueness, ranges, the value
# list of a low-cardinality column, a numbering scheme — and which columns of
# one file look like foreign keys into another. The extension host turns that
# into a project draft.
#
# Progress and result are reported as JSON lines on stdout (events: start /
# file_start / file_done / result / error), the same protocol generate.py
# speaks. Exit codes: 0 done, 2 the request could not be processed, 3 a Python
# package is missing (the host then offers to install it and starts again).
#
# The files are REAL data, so the script is built to keep values inside:
#   - A column is reduced to its distinct values and their row counts first;
#     everything else works on that table and only ever hands on aggregates.
#   - min/max exist for numbers, dates and times only — never for text.
#   - A value list ("categories") is only reported for a column that looks
#     like a code list (few values, each repeated), and a value that is rare
#     in it is counted under "other" instead of being named.
#   - The value sets compared for foreign keys are kept as salted 64-bit
#     hashes and never reported.
#   - Messages name files and columns, never cell contents: an exception is
#     reported by its type alone, since the texts of pandas quote cells.
#   - Nothing is printed but the events; nothing is written anywhere.
#
# Flow:
#   1. Read each file into columns (see READERS) — text files completely as
#      text, so that "007" stays a code and a German number or date is
#      recognised deliberately rather than by accident.
#   2. Reduce every column to distinct values with counts (reduce_series),
#      infer its type (infer_text / infer_native) and describe it (describe).
#   3. Compare the key-like columns of different files (find_foreign_keys).

import codecs
import csv as csv_module
import importlib
import io
import json
import math
import os
import re
import secrets
import sys
import warnings
from collections import Counter
from dataclasses import dataclass, field
from datetime import datetime
from functools import partial

# The event protocol is UTF-8, independently of the platform: with a piped
# stdout Python otherwise falls back to the locale encoding (cp1252 on a German
# Windows), which turns every umlaut in a column name into garbage on the
# extension host — which decodes UTF-8.
for _stream in (sys.stdout, sys.stderr):
    try:
        _stream.reconfigure(encoding="utf-8")
    except (AttributeError, ValueError):
        pass


def emit(event, **payload):
    """Writes one event of the stdout protocol read by the extension host."""
    record = {"event": event, **payload}
    try:
        print(json.dumps(record, ensure_ascii=False), flush=True)
    except UnicodeEncodeError:
        # A column name with a lone surrogate (possible in JSON keys) cannot be
        # encoded as UTF-8; escaped it still arrives as a valid line.
        print(json.dumps(record, ensure_ascii=True), flush=True)


# Check dependencies early and all at once, so the message in the extension
# host can offer a concrete installation hint.
_missing = []
try:
    import numpy as np
except ImportError:
    _missing.append("numpy")
try:
    import pandas as pd
except ImportError:
    _missing.append("pandas")
if _missing:
    emit("error", code="missing-packages", packages=_missing,
         message="Missing Python packages: " + ", ".join(_missing))
    sys.exit(3)

RESULT_VERSION = 1

DEFAULT_SAMPLE_ROWS = 100_000
DEFAULT_MAX_CATEGORIES = 50
DEFAULT_MIN_CATEGORY_COUNT = 5

# A value that occurs once identifies a row. No request can lower the threshold
# for naming a value in a category list below this.
CATEGORY_COUNT_FLOOR = 2
# Below this many rows the configured threshold would hide nearly every value of
# a small code list, so the floor applies instead.
SMALL_FILE_ROWS = 100
CATEGORY_MIN_REPEATS = 3
CATEGORY_MAX_LENGTH = 60

# Up to this size a row-oriented file is read completely; a larger one only
# contributes its first `sample_rows` rows.
FULL_READ_BYTES = 200 * 1024 * 1024
# Counting the line breaks of a sampled file gives a far better row estimate
# than extrapolating — but only as long as reading it once more stays cheap.
COUNT_LINES_BYTES = 2 * 1024 * 1024 * 1024
# How much of a file that is only sampled is checked for valid UTF-8.
ENCODING_CHECK_BYTES = 64 * 1024 * 1024
BLOCK_BYTES = 4 * 1024 * 1024

# What delimiter and header detection look at.
SNIFF_BYTES = 256 * 1024
SNIFF_ROWS = 200
DELIMITERS = (";", ",", "\t", "|")

EXTENSIONS = {
    ".csv": "csv", ".tsv": "csv", ".txt": "csv",
    ".xlsx": "xlsx", ".xlsm": "xlsx",
    ".json": "json", ".jsonl": "json", ".ndjson": "json",
    ".parquet": "parquet", ".pq": "parquet",
}
# The optional package a format needs — imported only when a file of that kind
# is part of the request.
FORMAT_PACKAGES = {"xlsx": "openpyxl", "parquet": "pyarrow"}

# Read as "no value" in CSV files only: the typed formats have a null of their
# own, and there one of these is a string somebody wrote on purpose.
NULL_TOKENS = frozenset(("NULL", "null", "\\N", "NA", "N/A", "#N/A", "NaN"))

# The share of a column's values that has to fit a type for the column to get it.
TYPE_THRESHOLD = 0.99
# A column with more distinct values than this is first tried on a spread-out
# selection of them: a type that already fails there (below PROBE_THRESHOLD) is
# not tried on all of them.
PROBE_SIZE = 1000
PROBE_THRESHOLD = 0.9

TEXT_MAX_LENGTH = 255
DECIMALS_CAP = 10
MONEY_DECIMALS = 4
# How many distinct floats are looked at for their number of decimal places.
DECIMALS_PROBE = 100_000

NUMERIC_KINDS = ("integer", "float", "decimal")
LENGTH_KINDS = ("string", "text", "email", "uuid", "json")
CATEGORY_KINDS = ("string", "integer", "boolean")
# The types a key is made of: only these are primary key candidates …
PK_KINDS = ("integer", "string", "uuid", "email")
# … and only these are compared between files.
KEY_KINDS = ("integer", "string", "uuid")
PK_SUFFIXES = ("id", "nr", "no", "key", "code")

# Distribution hint: too few values say nothing about a shape.
HINT_MIN_VALUES = 20
# The largest gap between the measured and the ideal distribution function that
# still counts as that shape. A uniform sample lies about 0.06 away from the
# normal distribution with its mean and deviation, so this has to stay below.
HINT_TOLERANCE = 0.05
# A handful of distinct values is a code list, whatever their frequencies
# happen to look like: no bell curve is read into fewer than this.
HINT_NORMAL_MIN_DISTINCT = 10
HINT_POINTS = 2000

SEQUENCE_PREFIX_MAX = 12
SEQUENCE_MIN_VALUES = 3
SEQUENCE_STEP_SHARE = 0.95
# More digits than this do not fit a 64-bit integer.
SEQUENCE_MAX_DIGITS = 18

FK_CONTAINMENT = 0.98
# A parent with fewer values than this is matched by chance too easily.
FK_SMALL_DOMAIN = 20
# A parent of whole numbers that fills at least this share of its own range is
# a counter: any column of numbers within that range is contained in it.
FK_DENSE_SHARE = 0.5
# Before two value sets are compared completely, a handful of the child's hashes
# decides whether that is worth it.
FK_PROBE = 64
FK_PROBE_SHARE = 0.8

# Words that name "the key" of any table. A column called like this is related
# to another one by the name of its file, not by its own.
GENERIC_NAMES = frozenset(("id", "nr", "no", "key", "code", "pk", "uuid", "guid", "ident", "nummer", "number", "num"))
# Plural endings and what the singular has in their place, for comparing names
# (English -ies/-es/-s, German -en/-n/-e).
PLURAL_ENDINGS = (("ies", "y"), ("es", ""), ("en", ""), ("s", ""), ("n", ""), ("e", ""))
NAME_MIN_LENGTH = 3
SINGULAR_MIN_LENGTH = 4

# Salts the hashes of key values for this run: a hash is only ever compared with
# another one of the same run, and without the salt it cannot be recomputed from
# a guessed value.
HASH_SALT = secrets.token_hex(8)

ASCII_DIGITS = "0123456789"


class MissingPackages(Exception):
    """An optional package that a file of the request needs is not installed."""

    def __init__(self, packages):
        super().__init__("Missing Python packages: " + ", ".join(packages))
        self.packages = list(packages)


class RequestError(ValueError):
    """The request itself cannot be used — the run ends with an error event."""


class ProfileError(Exception):
    """
    A file cannot be profiled, for a reason this script names itself. Its text
    is written here and therefore free of cell contents; `details` are fields
    of the file's entry that were found out before the reading stopped.
    """

    def __init__(self, message, **details):
        super().__init__(message)
        self.details = details


def import_optional(name):
    """
    Imports an optional package at the moment a file needs it. A missing one
    ends the run with its name, so the extension host can offer to install it.
    """
    try:
        return importlib.import_module(name)
    except ImportError:
        raise MissingPackages([name]) from None


@dataclass
class Settings:
    """The limits of a request, with the defaults filled in."""

    sample_rows: int = DEFAULT_SAMPLE_ROWS
    max_categories: int = DEFAULT_MAX_CATEGORIES
    min_category_count: int = DEFAULT_MIN_CATEGORY_COUNT
    # Hashes of key values are only needed when there is a second file to
    # compare them with.
    keys_wanted: bool = False


@dataclass
class Source:
    """What a reader found in a file: its columns and what it knows about the rows."""

    # (name, pandas Series) — or (name, exception) for a column that could not
    # be converted.
    columns: list
    row_count: int
    exact: bool = True
    null_tokens: bool = False
    details: dict = field(default_factory=dict)
    notes: list = field(default_factory=list)


@dataclass
class Reduced:
    """A column as its distinct non-null values and the number of rows of each."""

    family: str  # text | boolean | integer | float | decimal | datetime | date | time | json | binary
    values: object
    counts: object
    rows: int
    # Excel has no type for a date without a time: there a column of datetimes
    # that are all midnight is a date column.
    midnight_is_date: bool = False


@dataclass
class Inferred:
    """The type of a column and what its values mean as that type."""

    kind: str
    # Per distinct value: does it fit the type?
    matched: object
    # Per distinct value its normalised text ("0012" and "+12" are different
    # texts of one integer) — what distinct counts, category lists and key
    # hashes are built on. None: the values are distinct as they are, and the
    # type has neither categories nor keys.
    keys: object = None
    # Per distinct value its number (nan where it does not fit) …
    numbers: object = None
    # … and, for integers, the exact one (None where it does not fit).
    exact: object = None
    # Dates and times: the smallest and the largest value as ISO text.
    low: object = None
    high: object = None
    decimals: object = None
    date_format: object = None
    lengths: object = None
    note: object = None
    # Bytes are counted and measured, but never shown or compared.
    opaque: bool = False


@dataclass
class KeyColumn:
    """A key-like column as the foreign key search sees it: hashes, never values."""

    file_index: int
    path: str
    name: str
    kind: str
    hashes: object
    counts: object
    distinct: int
    unique: bool
    complete: bool
    # Whole numbers only: the range of the values, which says whether the
    # column is a counter (see match_keys).
    minimum: object
    maximum: object
    sampled: bool = False
    best_pk: bool = False


# ---------------------------------------------------------------------------
# Request


def read_count(request, key, default, lowest):
    """A whole number of the request, or its default when it is missing or unusable."""
    value = request.get(key)
    if isinstance(value, bool) or not isinstance(value, int):
        return default
    return max(value, lowest)


def read_request(request):
    """Checks the request and returns its settings and its file entries."""
    if not isinstance(request, dict):
        raise RequestError("The request must be a JSON object.")
    files = request.get("files")
    if not isinstance(files, list):
        raise RequestError("The request names no files.")
    entries = []
    for entry in files:
        if isinstance(entry, str):
            entry = {"path": entry}
        if not isinstance(entry, dict) or not isinstance(entry.get("path"), str) or not entry["path"]:
            raise RequestError("Every file of the request needs a path.")
        entries.append(entry)
    settings = Settings(
        sample_rows=read_count(request, "sample_rows", DEFAULT_SAMPLE_ROWS, 1),
        max_categories=read_count(request, "max_categories", DEFAULT_MAX_CATEGORIES, 0),
        min_category_count=read_count(request, "min_category_count", DEFAULT_MIN_CATEGORY_COUNT, CATEGORY_COUNT_FLOOR),
        keys_wanted=len(entries) > 1,
    )
    return settings, entries


def resolve_format(entry):
    """The format of a file: the one the request states, else the one of its extension."""
    stated = entry.get("format")
    if isinstance(stated, str) and stated.lower() in READERS:
        return stated.lower()
    return EXTENSIONS.get(os.path.splitext(entry["path"])[1].lower())


def check_optional_packages(entries):
    """
    Imports the optional packages the files of the request need — all of them
    before the first file is read, so that the host can install what is missing
    in one go instead of once per start.
    """
    needed = []
    for entry in entries:
        package = FORMAT_PACKAGES.get(resolve_format(entry))
        if package and package not in needed:
            needed.append(package)
    missing = []
    for package in needed:
        try:
            import_optional(package)
        except MissingPackages:
            missing.append(package)
    if missing:
        raise MissingPackages(missing)


def base_name(path):
    """The name of a file without its folders — all a message shows of a path."""
    return re.split(r"[\\/]", str(path))[-1]


# ---------------------------------------------------------------------------
# Reading


def is_blank(cell):
    """Whether a cell holds no value: missing, or nothing but whitespace."""
    if cell is None:
        return True
    if isinstance(cell, str):
        return not cell.strip()
    return isinstance(cell, float) and math.isnan(cell)


# A cell that can only be data: a number, a date, a time, a UUID or an e-mail
# address. No column is called like that.
DATA_CELL = re.compile(
    r"[+-]?\d+(?:[.,' ]\d+)*(?:[eE][+-]?\d+)?\s*[%€$]?"
    r"|\d{4}-\d{2}-\d{2}(?:[T ].*)?"
    r"|\d{1,2}[./]\d{1,2}[./]\d{2,4}(?: .*)?"
    r"|\d{1,2}:\d{2}(?::\d{2})?"
    r"|[0-9a-fA-F]{8}(?:-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}"
    r"|[^@\s]+@[^@\s]+\.[^@\s]+"
)


def looks_like_header(rows):
    """
    Whether the first of the given rows names the columns: every cell of it is
    text that cannot be data. A number or a date in the first row means the
    file starts with a record — and so does a missing cell, unless the whole
    column is empty (a delimiter at the end of every line). A file of nothing
    but text gives no evidence either way and is read as having a header.
    """
    if len(rows) < 2:
        return True
    first, later = rows[0], rows[1:]
    for position, cell in enumerate(first):
        if is_blank(cell):
            if any(position < len(row) and not is_blank(row[position]) for row in later):
                return False
            continue
        if not isinstance(cell, str) or DATA_CELL.fullmatch(cell.strip()):
            return False
    return True


def column_names(cells, width):
    """
    The names of the columns: the header cells where there are any, else
    `column_1`, `column_2`, … — and a number appended to a name that occurs
    twice, since the result refers to a column by its name.
    """
    names = []
    for position in range(width):
        cell = cells[position] if cells is not None and position < len(cells) else None
        name = "" if is_blank(cell) else str(cell).strip()
        if not name:
            name = f"column_{position + 1}"
        candidate, serial = name, 1
        while candidate in names:
            serial += 1
            candidate = f"{name}_{serial}"
        names.append(candidate)
    return names


def used_columns(frame, header):
    """
    The positions of the columns that have a name or a value. The others are
    no columns: a delimiter at the end of every line, or the empty margin of a
    sheet whose table starts in column B.
    """
    used = []
    for position in range(frame.shape[1]):
        cells = frame.iloc[:, position]
        named = header is not None and position < len(header) and not is_blank(header[position])
        # Nearly every column shows a value at once; only one that starts
        # empty is looked through completely.
        if named or not all(is_blank(cell) for cell in cells.iloc[:SNIFF_ROWS]) or not all(is_blank(cell) for cell in cells.unique()):
            used.append(position)
    return used or [0]


def named_columns(frame, header):
    """The used columns of a frame as (name, cells) pairs; a name refers to the position in the file."""
    names = column_names(header, frame.shape[1])
    return [(names[position], frame.iloc[:, position]) for position in used_columns(frame, header)]


def detect_encoding(path, size):
    """
    The encoding of a text file: the one its byte order mark states, else UTF-8
    if the file is valid UTF-8, else cp1252 — the usual encoding of a CSV file
    that Excel wrote on a German Windows.
    """
    with open(path, "rb") as handle:
        head = handle.read(4)
        if head.startswith(codecs.BOM_UTF8):
            return "utf-8-sig"
        if head.startswith((codecs.BOM_UTF16_LE, codecs.BOM_UTF16_BE)):
            return "utf-16"
        handle.seek(0)
        decoder = codecs.getincrementaldecoder("utf-8")()
        limit = size if size <= FULL_READ_BYTES else ENCODING_CHECK_BYTES
        checked = 0
        try:
            while checked < limit:
                block = handle.read(BLOCK_BYTES)
                if not block:
                    decoder.decode(b"", final=True)
                    break
                decoder.decode(block)
                checked += len(block)
        except UnicodeDecodeError:
            return "cp1252"
    return "utf-8"


def read_text_sample(path, encoding):
    """The beginning of a text file, cut at a line end: what delimiter and header are detected on."""
    with open(path, "rb") as handle:
        data = handle.read(SNIFF_BYTES)
    text = data.decode(encoding, errors="replace")
    if len(data) == SNIFF_BYTES:
        # The last line is most likely cut off in the middle.
        end = max(text.rfind("\n"), text.rfind("\r"))
        if end > 0:
            text = text[:end + 1]
    return text


def split_sample(text, delimiter, quoting=csv_module.QUOTE_MINIMAL):
    """The first rows of a text sample, split at the delimiter with quoted cells honoured."""
    rows = []
    try:
        for row in csv_module.reader(io.StringIO(text, newline=""), delimiter=delimiter, quoting=quoting):
            # Blank lines are skipped, as pandas skips them when it reads the
            # file; a line of nothing but delimiters is a row of empty cells.
            if len(row) > 1 or (row and row[0].strip()):
                rows.append(row)
                if len(rows) >= SNIFF_ROWS:
                    break
    except csv_module.Error:
        # An oversized or broken cell: what was split so far still counts.
        pass
    return rows


def detect_dialect(text, delimiters):
    """
    The delimiter of a text sample and whether its quotation marks quote: the
    combination that splits the most rows into the same number of cells — and,
    among equally consistent ones, into the larger number. Reading the marks as
    plain characters only wins where quoting tears the rows apart: a mark that
    opens a cell and never closes swallows the lines after it. A file of one
    column is reported with a comma.
    """
    several = len(delimiters) > 1
    best, best_score = (delimiters[0] if not several else ",", csv_module.QUOTE_MINIMAL), (0.0, 0)
    for delimiter in delimiters:
        for quoting in (csv_module.QUOTE_MINIMAL, csv_module.QUOTE_NONE):
            rows = split_sample(text, delimiter, quoting)
            if not rows:
                continue
            width, hits = Counter(len(row) for row in rows).most_common(1)[0]
            if width < 2 and several:
                continue
            score = (hits / len(rows), width)
            if score > best_score:
                best, best_score = (delimiter, quoting), score
    return best


def count_lines(path, size):
    """
    The number of lines of a file that was only sampled — counted where reading
    the file once more is cheap, extrapolated from its first block otherwise.
    An estimate in both cases: a line break inside a quoted cell counts too.
    """
    with open(path, "rb") as handle:
        if size > COUNT_LINES_BYTES:
            block = handle.read(BLOCK_BYTES)
            return int(block.count(b"\n") * size / max(len(block), 1))
        lines, last = 0, b"\n"
        while True:
            block = handle.read(BLOCK_BYTES)
            if not block:
                break
            lines += block.count(b"\n")
            # UTF-16 pads the line break with a zero byte.
            last = block.rstrip(b"\x00")[-1:] or last
        return lines if last == b"\n" else lines + 1


def read_csv(path, entry, settings):
    """
    Reads a delimited text file — every cell as text: the types are inferred
    here (see infer_text) rather than by pandas, which would turn "007" into 7
    and read a German number as text.
    """
    size = os.path.getsize(path)
    if size == 0:
        raise ProfileError("The file is empty.")
    encoding = entry.get("encoding") or detect_encoding(path, size)
    sample = read_text_sample(path, encoding)
    stated = entry.get("delimiter")
    if stated and (not isinstance(stated, str) or len(stated) != 1):
        raise ProfileError("The delimiter must be a single character.")
    delimiter, quoting = detect_dialect(sample, (stated,) if stated else DELIMITERS)
    rows = split_sample(sample, delimiter, quoting)
    if not rows:
        raise ProfileError("The file is empty.")
    stated = entry.get("has_header")
    has_header = stated if isinstance(stated, bool) else looks_like_header(rows)
    # The usual number of cells decides the number of columns: a shorter line
    # is filled up with empty cells, a longer one is left out.
    width = Counter(len(row) for row in rows).most_common(1)[0][0]
    whole = size <= FULL_READ_BYTES
    limit = None if whole else settings.sample_rows + (1 if has_header else 0)
    options = dict(
        sep=delimiter, header=None, names=list(range(width)), index_col=False, dtype=str,
        keep_default_na=False, na_filter=False, skip_blank_lines=True,
        # A line with too many cells is left out rather than ending the read,
        # and a byte that is no character of the encoding becomes U+FFFD.
        on_bad_lines="skip", encoding=encoding, encoding_errors="replace", nrows=limit,
    )
    try:
        frame = pd.read_csv(path, quoting=quoting, **options)
    except pd.errors.ParserError:
        # A quotation mark opens a cell further down and nothing ever closes
        # it: this file does not quote its cells, it measures in inches.
        frame = pd.read_csv(path, quoting=csv_module.QUOTE_NONE, **options)
    header = None
    if has_header and len(frame):
        header = frame.iloc[0].tolist()
        frame = frame.iloc[1:]
    notes = []
    row_count, exact = len(frame), True
    if limit is not None and len(frame) + (1 if header is not None else 0) >= limit:
        exact = False
        row_count = max(len(frame), count_lines(path, size) - (1 if header is not None else 0))
        notes.append(f"only the first {len(frame)} rows were read; the row count is an estimate.")
    return Source(
        columns=named_columns(frame, header), row_count=row_count, exact=exact, null_tokens=True, notes=notes,
        details={"encoding": encoding, "delimiter": delimiter, "has_header": has_header},
    )


def read_excel(path, entry, settings):
    """
    Reads one sheet of an Excel workbook (the first one unless the request
    names another) with the types its cells have: a number stays a number, a
    cell formatted as text stays text.
    """
    import_optional("openpyxl")
    size = os.path.getsize(path)
    try:
        book = pd.ExcelFile(path, engine="openpyxl")
    except ImportError:
        # pandas refuses an openpyxl that is too old for it.
        raise MissingPackages(["openpyxl"]) from None
    with book:
        sheets = [str(name) for name in book.sheet_names]
        wanted = entry.get("sheet")
        if wanted is None or wanted == "":
            sheet = sheets[0]
        elif isinstance(wanted, int) and not isinstance(wanted, bool) and 0 <= wanted < len(sheets):
            sheet = sheets[wanted]
        elif wanted in sheets:
            sheet = wanted
        else:
            raise ProfileError("The sheet was not found.", sheets=sheets)
        limit = None if size <= FULL_READ_BYTES else settings.sample_rows + 1
        # dtype=object keeps what openpyxl read: without it pandas would turn a
        # column of whole numbers with a gap into floats.
        frame = book.parse(
            sheet_name=sheet, header=None, dtype=object, keep_default_na=False, na_values=[""], nrows=limit,
        )
    frame = frame.dropna(how="all")
    if frame.empty:
        raise ProfileError("The sheet is empty.", sheet=sheet, sheets=sheets)
    stated = entry.get("has_header")
    has_header = stated if isinstance(stated, bool) else looks_like_header(frame.head(SNIFF_ROWS).values.tolist())
    header = None
    if has_header:
        header = frame.iloc[0].tolist()
        frame = frame.iloc[1:]
    notes = []
    exact = limit is None or len(frame) + (1 if has_header else 0) < limit
    if not exact:
        notes.append(f"only the first {len(frame)} rows were read; the row count is a lower bound.")
    return Source(
        columns=named_columns(frame, header), row_count=len(frame), exact=exact, notes=notes,
        details={"has_header": has_header, "sheet": sheet, "sheets": sheets},
    )


def flatten_records(records):
    """
    Turns JSON records into columns, one level deep as pandas.json_normalize
    does it: the fields of a nested object become `a.b` columns, anything
    nested deeper and every array stays one value. Done by hand because pandas
    would guess types on the way — a whole number with a gap becomes a float.
    """
    columns = {}

    def put(name, value, index):
        column = columns.get(name)
        if column is None:
            column = columns[name] = []
        if len(column) < index:
            column.extend([None] * (index - len(column)))
        if len(column) == index:
            column.append(value)

    for index, record in enumerate(records):
        if not isinstance(record, dict):
            record = {"value": record}
        for key, value in record.items():
            if isinstance(value, dict):
                for inner_key, inner in value.items():
                    put(f"{key}.{inner_key}", inner, index)
            else:
                put(str(key), value, index)
    total = len(records)
    for column in columns.values():
        column.extend([None] * (total - len(column)))
    return [(name, pd.Series(values, dtype=object)) for name, values in columns.items()]


def read_json_lines(handle, limit):
    """
    Reads JSON Lines: one record per line, up to `limit` of them. Returns the
    records, the number of lines that were no JSON, and whether the end of the
    file was reached — or None when already the first line is no JSON of its
    own, which means the file is one document spread over many lines.
    """
    records, rejected = [], 0
    for line in handle:
        text = line.strip()
        if not text:
            continue
        if limit is not None and len(records) >= limit:
            return records, rejected, False
        try:
            records.append(json.loads(text))
        except ValueError:
            if not records and not rejected:
                return None
            rejected += 1
    return records, rejected, True


def read_json(path, entry, settings):
    """Reads a JSON file: an array of objects, or JSON Lines."""
    size = os.path.getsize(path)
    if size == 0:
        raise ProfileError("The file is empty.")
    with open(path, "rb") as handle:
        head = handle.read(4)
    encoding = "utf-16" if head.startswith((codecs.BOM_UTF16_LE, codecs.BOM_UTF16_BE)) else "utf-8-sig"
    whole = size <= FULL_READ_BYTES
    notes = []
    with open(path, encoding=encoding, errors="replace") as handle:
        opening = handle.read(4096).lstrip()[:1]
        handle.seek(0)
        lines = None if opening == "[" else read_json_lines(handle, None if whole else settings.sample_rows)
        if lines is None:
            handle.seek(0)
            document = json.load(handle)
            if not isinstance(document, list):
                raise ProfileError("The file is neither an array of objects nor JSON Lines.")
            # An array cannot be read in part, so its length is always exact —
            # only the statistics are limited to the sample.
            row_count, exact = len(document), True
            records = document if whole else document[:settings.sample_rows]
        else:
            records, rejected, finished = lines
            row_count, exact = len(records), finished
            if rejected:
                notes.append(f"{rejected} line(s) are not valid JSON and were skipped.")
            if not finished:
                row_count = max(len(records), count_lines(path, size))
    if row_count > len(records):
        notes.append(f"only the first {len(records)} rows were read" + ("." if exact else "; the row count is an estimate."))
    return Source(columns=flatten_records(records), row_count=row_count, exact=exact, notes=notes)


def read_parquet(path, entry, settings):
    """
    Reads the first `sample_rows` rows of a Parquet file; the number of rows
    comes from its metadata and is exact however large the file is.
    """
    arrow = import_optional("pyarrow")
    try:
        parquet = importlib.import_module("pyarrow.parquet")
    except ImportError:
        raise MissingPackages(["pyarrow"]) from None
    with open(path, "rb") as handle:
        source = parquet.ParquetFile(handle)
        row_count = int(source.metadata.num_rows)
        schema = source.schema_arrow
        batches, taken = [], 0
        for batch in source.iter_batches(batch_size=min(settings.sample_rows, 65536)):
            batches.append(batch)
            taken += batch.num_rows
            if taken >= settings.sample_rows:
                break
        table = arrow.Table.from_batches(batches, schema=schema).slice(0, settings.sample_rows)
    columns = []
    for position, item in enumerate(schema):
        try:
            data = table.column(position)
            if arrow.types.is_nested(item.type):
                # pandas would get numpy arrays and tuples here; plain lists
                # and dicts can be written as JSON text.
                series = pd.Series(data.to_pylist(), dtype=object)
            else:
                # Whole numbers with nulls stay whole numbers instead of
                # becoming floats, and dates stay dates.
                series = data.to_pandas(integer_object_nulls=True, date_as_object=True)
        except Exception as error:  # noqa: BLE001 — one odd column must not cost the whole file
            series = error
        columns.append((str(item.name), series))
    names = column_names([name for name, _ in columns], len(columns))
    notes = []
    if row_count > table.num_rows:
        notes.append(f"only the first {table.num_rows} rows were read.")
    return Source(
        columns=[(name, series) for name, (_, series) in zip(names, columns)],
        row_count=row_count, exact=True, notes=notes,
    )


READERS = {"csv": read_csv, "xlsx": read_excel, "json": read_json, "parquet": read_parquet}


# ---------------------------------------------------------------------------
# A column as distinct values


# How pandas names what it finds in a column of Python objects, and the family
# of values this script reads it as. Anything else is a mixture.
OBJECT_FAMILIES = {
    "string": "text",
    "boolean": "boolean",
    "integer": "integer",
    "floating": "float",
    "mixed-integer-float": "float",
    "decimal": "decimal",
    "datetime": "datetime",
    "datetime64": "datetime",
    "date": "date",
    "time": "time",
    "bytes": "binary",
}


def json_text(value):
    """A nested value as JSON text — what a `json` column is measured and counted by."""
    return json.dumps(value, ensure_ascii=False, sort_keys=True, default=str)


def plain_text(value):
    """A value of a mixed column as the text a file would show for it."""
    if isinstance(value, str):
        return value
    if isinstance(value, (bool, np.bool_)):
        return "true" if value else "false"
    if isinstance(value, (dict, list, tuple)):
        return json_text(value)
    if isinstance(value, np.ndarray):
        return json_text(value.tolist())
    if hasattr(value, "isoformat"):
        return value.isoformat()
    return str(value)


def is_nested(value):
    """Whether a value is an object or an array rather than a single value."""
    return isinstance(value, (dict, list, tuple, np.ndarray))


def count_values(series):
    """The distinct values of a series without nulls, and the number of rows of each."""
    table = series.value_counts(sort=False, dropna=True)
    return table.index, table.to_numpy(dtype=np.int64)


def reduce_text(present, null_tokens):
    """
    Distinct texts and their counts — trimmed, and without the cells that hold
    no value: empty ones, and in a CSV file the usual words for "null".
    """
    raw, counts = count_values(present)
    if not len(raw):
        return np.empty(0, dtype=object), counts
    texts = raw.astype(object).str.strip()
    keep = np.asarray(texts != "", dtype=bool)
    if null_tokens:
        keep &= ~np.asarray(texts.isin(list(NULL_TOKENS)), dtype=bool)
    texts, counts = texts[keep], counts[keep]
    if not texts.is_unique:
        # Trimming made two cells the same value: their rows belong together.
        merged = pd.Series(counts).groupby(texts.to_numpy(dtype=object), sort=False).sum()
        texts, counts = merged.index, merged.to_numpy(dtype=np.int64)
    return texts.to_numpy(dtype=object), counts


def reduce_series(series, null_tokens):
    """
    Reduces a column to its distinct non-null values with their counts, and
    names the family of values it holds. From here on no step sees a row any
    more — only how often each value occurs.
    """
    rows = len(series)
    dtype = series.dtype
    if isinstance(dtype, pd.CategoricalDtype):
        series = series.astype(dtype.categories.dtype)
        dtype = series.dtype
    family = None
    if pd.api.types.is_bool_dtype(dtype):
        family = "boolean"
    elif pd.api.types.is_integer_dtype(dtype):
        family = "integer"
    elif pd.api.types.is_float_dtype(dtype):
        family = "float"
    elif pd.api.types.is_datetime64_any_dtype(dtype):
        family = "datetime"
    if family is not None:
        values, counts = count_values(series)
        return Reduced(family, values, counts, rows)

    present = series.astype(object).dropna()
    family = OBJECT_FAMILIES.get(pd.api.types.infer_dtype(present, skipna=True))
    if family == "date" and any(isinstance(value, datetime) for value in present):
        # A datetime is a date for pandas, but the two cannot be compared.
        present = present.map(lambda value: value if isinstance(value, datetime) else datetime(value.year, value.month, value.day))
        family = "datetime"
    if family is None:
        if len(present) and present.map(is_nested).all():
            values, counts = count_values(present.map(json_text))
            return Reduced("json", values.to_numpy(dtype=object), counts, rows)
        present = present.map(plain_text)
        family = "text"
    if family == "text":
        values, counts = reduce_text(present, null_tokens)
        return Reduced("text", values, counts, rows)
    values, counts = count_values(present)
    # Excel is the one source whose dates arrive as Python datetimes.
    return Reduced(family, values, counts, rows, midnight_is_date=family == "datetime")


# ---------------------------------------------------------------------------
# Type inference for text


def enough(matched, counts, threshold):
    """Whether the values that fit a type make up the required share of the rows."""
    return int(counts[matched].sum()) >= threshold * int(counts.sum())


def match_all(pattern, values):
    """The match of a pattern on each value (None where it does not fit completely)."""
    fullmatch = pattern.fullmatch
    return [fullmatch(value) for value in values]


def found_mask(found):
    """Which values a pattern matched."""
    return np.fromiter((hit is not None for hit in found), dtype=bool, count=len(found))


# The spellings of a boolean. One pair has to fit the whole column — and 0/1 is
# not among them: a column of zeros and ones stays an integer.
BOOLEAN_PAIRS = (
    ("true", "false"), ("ja", "nein"), ("yes", "no"), ("y", "n"), ("j", "n"), ("wahr", "falsch"),
)


def try_boolean(values, counts, threshold):
    """A column of true/false words in one of the usual spellings."""
    lowered = [value.lower() for value in values]
    for true_word, false_word in BOOLEAN_PAIRS:
        truths = np.fromiter((word == true_word for word in lowered), dtype=bool, count=len(lowered))
        matched = truths | np.fromiter((word == false_word for word in lowered), dtype=bool, count=len(lowered))
        if enough(matched, counts, threshold):
            keys = [
                ("true" if truth else "false") if fits else value
                for value, truth, fits in zip(values, truths.tolist(), matched.tolist())
            ]
            return Inferred("boolean", matched, keys=keys)
    return None


@dataclass(frozen=True)
class TemporalFormat:
    """One way of writing a date, a datetime or a time, and the strftime pattern for it."""

    kind: str
    pattern: object
    strftime: str


_ISO_DATE = r"(?P<y>\d{4})-(?P<m>\d{2})-(?P<d>\d{2})"
_DOT_DATE = r"(?P<d>\d{1,2})\.(?P<m>\d{1,2})\.(?P<y>\d{4})"
_ISO_CLOCK = r"(?P<H>\d{2}):(?P<M>\d{2}):(?P<S>\d{2})(?:\.(?P<f>\d{1,9}))?"

# Tried in this order; ONE of them has to fit the whole column. The compact
# form comes before the numbers, which would read it as an integer — it is
# limited to years from 1900 to 2100 for that reason.
TEMPORAL_FORMATS = (
    TemporalFormat("date", re.compile(_ISO_DATE), "%Y-%m-%d"),
    TemporalFormat("datetime", re.compile(_ISO_DATE + "T" + _ISO_CLOCK + r"(?P<z>Z|[+-]\d{2}:?\d{2})?"), "%Y-%m-%dT%H:%M:%S"),
    TemporalFormat("datetime", re.compile(_ISO_DATE + " " + _ISO_CLOCK), "%Y-%m-%d %H:%M:%S"),
    TemporalFormat("date", re.compile(_DOT_DATE), "%d.%m.%Y"),
    TemporalFormat("datetime", re.compile(_DOT_DATE + r" (?P<H>\d{1,2}):(?P<M>\d{2})"), "%d.%m.%Y %H:%M"),
    TemporalFormat("datetime", re.compile(_DOT_DATE + r" (?P<H>\d{1,2}):(?P<M>\d{2}):(?P<S>\d{2})"), "%d.%m.%Y %H:%M:%S"),
    TemporalFormat("date", re.compile(r"(?P<m>\d{1,2})/(?P<d>\d{1,2})/(?P<y>\d{4})"), "%m/%d/%Y"),
    TemporalFormat("date", re.compile(r"(?P<d>\d{1,2})/(?P<m>\d{1,2})/(?P<y>\d{4})"), "%d/%m/%Y"),
    TemporalFormat("date", re.compile(r"(?P<y>(?:19|20)\d{2}|2100)(?P<m>\d{2})(?P<d>\d{2})"), "%Y%m%d"),
    TemporalFormat("time", re.compile(r"(?P<H>\d{1,2}):(?P<M>\d{2})"), "%H:%M"),
    TemporalFormat("time", re.compile(r"(?P<H>\d{1,2}):(?P<M>\d{2}):(?P<S>\d{2})"), "%H:%M:%S"),
)
# The one pair of formats that many columns fit both ways.
AMBIGUOUS_FORMAT = ("%m/%d/%Y", "%d/%m/%Y")
# The named groups of the patterns above that are numbers, in the order of size.
TEMPORAL_FIELDS = ("y", "m", "d", "H", "M", "S")

DAYS_IN_MONTH = np.array([31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31])


def valid_days(year, month, day):
    """Which year/month/day triples are dates of the calendar."""
    leap = (year % 4 == 0) & ((year % 100 != 0) | (year % 400 == 0))
    longest = DAYS_IN_MONTH[np.clip(month, 1, 12) - 1] + ((month == 2) & leap)
    return (year >= 1) & (month >= 1) & (month <= 12) & (day >= 1) & (day <= longest)


def try_temporal(layout, values, counts, threshold):
    """
    A column of dates, datetimes or times written in one format. The values are
    checked against the calendar, not only against the shape: 31.02. is no date.
    """
    found = match_all(layout.pattern, values)
    shaped = found_mask(found)
    if not enough(shaped, counts, threshold):
        return None
    hits = [hit for hit in found if hit is not None]
    # Year, month, day, hour, minute, second per value; what a format does not
    # have stays zero. The digits are converted in one go, not cell by cell.
    present = [name for name in TEMPORAL_FIELDS if name in layout.pattern.groupindex]
    digits = np.array([hit.group(*present) for hit in hits], dtype=np.str_).astype(np.int64).reshape(-1, len(present))
    parts = np.zeros((len(hits), len(TEMPORAL_FIELDS)), dtype=np.int64)
    for position, name in enumerate(present):
        parts[:, TEMPORAL_FIELDS.index(name)] = digits[:, position]
    valid = (parts[:, 3] <= 23) & (parts[:, 4] <= 59) & (parts[:, 5] <= 59)
    if layout.kind != "time":
        valid &= valid_days(parts[:, 0], parts[:, 1], parts[:, 2])
    matched = shaped.copy()
    matched[shaped] = valid
    if not enough(matched, counts, threshold):
        return None

    # Zero-padded ISO texts sort like the moments they name, which gives the
    # range without a date type that is limited to a few centuries.
    keys = list(values)
    texts = []
    fractions = zones = False
    has_fraction, has_zone = "f" in layout.pattern.groupindex, "z" in layout.pattern.groupindex
    for index, hit, (year, month, day, hour, minute, second), fits in zip(
        np.flatnonzero(shaped).tolist(), hits, parts.tolist(), valid.tolist(),
    ):
        if not fits:
            continue
        if layout.kind == "time":
            text = "%02d:%02d:%02d" % (hour, minute, second)
        elif layout.kind == "date":
            text = "%04d-%02d-%02d" % (year, month, day)
        else:
            text = "%04d-%02d-%02dT%02d:%02d:%02d" % (year, month, day, hour, minute, second)
            if has_fraction and hit["f"]:
                fractions = True
                text += "." + hit["f"]
            if has_zone and hit["z"]:
                zones = True
                zone = hit["z"]
                text += zone if zone == "Z" or ":" in zone else zone[:3] + ":" + zone[3:]
        keys[index] = text
        texts.append(text)
    pattern = layout.strftime + (".%f" if fractions else "") + ("%z" if zones else "")
    note = None
    if layout.strftime == AMBIGUOUS_FORMAT[0] and valid.any() and bool((parts[valid][:, 2] <= 12).all()):
        note = f"fits both {AMBIGUOUS_FORMAT[0]} and {AMBIGUOUS_FORMAT[1]}; {AMBIGUOUS_FORMAT[0]} was assumed."
    return Inferred(
        layout.kind, matched, keys=keys, low=min(texts, default=None), high=max(texts, default=None),
        date_format=pattern, note=note,
    )


@dataclass(frozen=True)
class NumberStyle:
    """One way of writing numbers: the thousands separators (if any) and the decimal mark."""

    thousands: str
    decimal: str
    exponent: bool = False

    @property
    def pattern(self):
        """The shape of a number in this style. Leading zeros are no number: "007" is a code."""
        if self.thousands:
            # Grouped or short: "1234" next to "1.234" would be inconsistent.
            whole = rf"0|[1-9]\d{{0,2}}(?:[{re.escape(self.thousands)}]\d{{3}})*"
        else:
            whole = r"0|[1-9]\d*"
        tail = r"(?:[eE](?P<exp>[+-]?\d+))?" if self.exponent else ""
        return re.compile(rf"(?P<sign>[+-]?)(?P<whole>{whole})(?:{re.escape(self.decimal)}(?P<frac>\d+))?{tail}")

    @property
    def table(self):
        """Turns a number of this style into one Python reads: no separators, a point as decimal mark."""
        return {**{ord(mark): None for mark in self.thousands}, ord(self.decimal): "."}


# Tried in this order, and one style has to fit the whole column. The plain
# styles come first, so a single "1.234" is a decimal and not a thousand: a
# separator is only believed when nothing simpler explains the column.
NUMBER_STYLES = (
    NumberStyle("", ".", exponent=True),
    NumberStyle("", ","),
    NumberStyle(".", ","),
    NumberStyle(",", "."),
    NumberStyle("'", "."),
    NumberStyle("   ", ","),
)
NUMBER_PATTERNS = {style: style.pattern for style in NUMBER_STYLES}
NUMBER_TABLES = {style: style.table for style in NUMBER_STYLES}


def try_number(style, values, counts, threshold):
    """
    A column of numbers written in one style: an integer when no value has
    decimal places, a decimal when all have the same few (money), else a float.
    """
    found = match_all(NUMBER_PATTERNS[style], values)
    matched = found_mask(found)
    if not enough(matched, counts, threshold):
        return None
    mark, exponent = style.decimal, style.exponent
    # Python reads the plain styles as they are; the others are rewritten first.
    table = NUMBER_TABLES[style] if style.thousands or mark != "." else None
    keys = list(values)
    fractional = any(
        hit is not None and (mark in value or (exponent and ("e" in value or "E" in value)))
        for value, hit in zip(values, found)
    )
    if not fractional:
        exact = [None] * len(found)
        for index, (value, hit) in enumerate(zip(values, found)):
            if hit is not None:
                exact[index] = number = int(value.translate(table) if table else value)
                keys[index] = str(number)
        numbers = np.array([math.nan if number is None else float(number) for number in exact], dtype=np.float64)
        return Inferred("integer", matched, keys=keys, numbers=numbers, exact=exact)

    numbers = np.full(len(found), np.nan, dtype=np.float64)
    places = []
    exponents = False
    for index, (value, hit) in enumerate(zip(values, found)):
        if hit is None:
            continue
        number = float(value.translate(table) if table else value)
        if not math.isfinite(number):
            matched[index] = False
            continue
        numbers[index] = number
        keys[index] = repr(number)
        decimals = len(hit["frac"] or "")
        power = hit["exp"] if exponent else None
        if power is not None:
            exponents = True
            decimals = max(decimals - int(power), 0)
        places.append(decimals)
    if not places or not enough(matched, counts, threshold):
        return None
    most = max(places)
    money = not exponents and 1 <= most <= MONEY_DECIMALS and len(set(places)) == 1
    return Inferred(
        "decimal" if money else "float", matched, keys=keys, numbers=numbers, decimals=min(most, DECIMALS_CAP),
    )


UUID_PATTERN = re.compile(r"[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}")
EMAIL_PATTERN = re.compile(r"[^@\s]+@[^@\s]+\.[^@\s]+")


def try_uuid(values, counts, threshold):
    """A column of UUIDs in the hyphenated form; upper and lower case are the same value."""
    matched = found_mask(match_all(UUID_PATTERN, values))
    if not enough(matched, counts, threshold):
        return None
    return Inferred("uuid", matched, keys=[value.lower() for value in values])


def try_email(values, counts, threshold):
    """A column of e-mail addresses — by the simple shape x@y.z."""
    matched = found_mask(match_all(EMAIL_PATTERN, values))
    if not enough(matched, counts, threshold):
        return None
    return Inferred("email", matched, keys=values)


def try_json(values, counts, threshold):
    """A column of JSON documents: objects or arrays that parse."""
    matched = np.fromiter((value[0] in "{[" for value in values), dtype=bool, count=len(values))
    if not enough(matched, counts, threshold):
        return None
    for index in np.flatnonzero(matched).tolist():
        try:
            json.loads(values[index])
        except (ValueError, RecursionError):
            matched[index] = False
    if not enough(matched, counts, threshold):
        return None
    return Inferred("json", matched, keys=values)


# The order matters where two types fit the same text: a compact date is also
# an integer, and a JSON array is also a string.
TEXT_ATTEMPTS = (
    try_boolean,
    *(partial(try_temporal, layout) for layout in TEMPORAL_FORMATS),
    *(partial(try_number, style) for style in NUMBER_STYLES),
    try_uuid,
    try_email,
    try_json,
)


def infer_text(values, counts):
    """
    The type of a column of text: the first one that at least 99 % of its
    values fit, else `text` (long, or with line breaks) or `string`.
    """
    probe = None
    if len(values) > PROBE_SIZE:
        step = len(values) // PROBE_SIZE
        probe = (values[::step], counts[::step])
    if len(values):
        for attempt in TEXT_ATTEMPTS:
            if probe is not None and attempt(probe[0], probe[1], PROBE_THRESHOLD) is None:
                continue
            outcome = attempt(values, counts, TYPE_THRESHOLD)
            if outcome is not None:
                return outcome
    lengths = np.fromiter((len(value) for value in values), dtype=np.int64, count=len(values))
    long = bool(len(lengths)) and int(lengths.max()) > TEXT_MAX_LENGTH
    broken = any("\n" in value or "\r" in value for value in values)
    return Inferred(
        "text" if long or broken else "string", np.ones(len(values), dtype=bool), keys=values, lengths=lengths,
    )


# ---------------------------------------------------------------------------
# Typed sources


def float_decimals(numbers):
    """The largest number of decimal places among floats, as their shortest exact text shows them."""
    most = 0
    for number in numbers[:DECIMALS_PROBE].tolist():
        mantissa, _, power = repr(number).partition("e")
        fraction = mantissa.partition(".")[2]
        places = len(fraction) if fraction != "0" else 0
        if power:
            places = max(places - int(power), 0)
        most = max(most, places)
        if most >= DECIMALS_CAP:
            return DECIMALS_CAP
    return most


def whole_numbers(numbers, fits):
    """
    A column of numbers without decimal places as the integers they are (None
    when one of them has some). A typed file holds whole numbers as floats or
    decimals for reasons of its own — a null in the column is enough.
    """
    whole = fits & (np.floor(numbers) == numbers) & (np.abs(numbers) < 2.0 ** 53)
    if not fits.any() or not whole[fits].all():
        return None
    exact = [int(number) if fit else None for number, fit in zip(numbers.tolist(), fits.tolist())]
    keys = [repr(number) if value is None else str(value) for number, value in zip(numbers.tolist(), exact)]
    return Inferred("integer", fits, keys=keys, numbers=np.where(fits, numbers, np.nan), exact=exact)


def infer_floats(values):
    """Floats of a typed source: integers when all are whole, else floats with their decimals."""
    numbers = np.asarray(values, dtype=np.float64)
    fits = np.isfinite(numbers)
    return whole_numbers(numbers, fits) or Inferred(
        "float", fits, numbers=np.where(fits, numbers, np.nan), decimals=float_decimals(numbers[fits]),
    )


def infer_decimals(values):
    """Decimal objects: the scale they were stored with says how many decimals there are."""
    fits = np.fromiter((value.is_finite() for value in values), dtype=bool, count=len(values))
    numbers = np.array([float(value) if fit else math.nan for value, fit in zip(values, fits.tolist())], dtype=np.float64)
    places = [max(-value.as_tuple().exponent, 0) for value, fit in zip(values, fits.tolist()) if fit]
    most = max(places, default=0)
    if most == 0:
        whole = whole_numbers(numbers, fits)
        if whole is not None:
            return whole
    money = 1 <= most <= MONEY_DECIMALS and len(set(places)) == 1
    return Inferred("decimal" if money else "float", fits, numbers=numbers, decimals=min(most, DECIMALS_CAP))


def is_midnight(moment):
    """Whether a datetime has no time of day."""
    return not (moment.hour or moment.minute or moment.second or moment.microsecond)


def infer_moments(reduced):
    """Dates, datetimes and times of a typed source: their range as ISO text."""
    values = reduced.values
    fits = np.ones(len(values), dtype=bool)
    kind = reduced.family
    if not len(values):
        return Inferred(kind, fits)
    try:
        if isinstance(values, pd.DatetimeIndex):
            low, high = values.min(), values.max()
            midnight = bool((values == values.normalize()).all())
        else:
            moments = list(values)
            low, high = min(moments), max(moments)
            midnight = kind == "datetime" and all(is_midnight(moment) for moment in moments)
    except TypeError:
        # Values with and without a time zone side by side have no order.
        return Inferred(kind, fits)
    if kind == "datetime" and reduced.midnight_is_date and midnight:
        kind, low, high = "date", low.date(), high.date()
    return Inferred(kind, fits, low=low.isoformat(), high=high.isoformat())


def infer_native(reduced):
    """The type of a column whose source already has types: they are taken as they are."""
    values = reduced.values
    everything = np.ones(len(values), dtype=bool)
    if reduced.family == "boolean":
        return Inferred("boolean", everything, keys=["true" if value else "false" for value in values])
    if reduced.family == "integer":
        exact = [int(value) for value in values]
        return Inferred(
            "integer", everything, keys=[str(number) for number in exact],
            numbers=np.array([float(number) for number in exact], dtype=np.float64), exact=exact,
        )
    if reduced.family == "float":
        return infer_floats(values)
    if reduced.family == "decimal":
        return infer_decimals(list(values))
    if reduced.family in ("datetime", "date", "time"):
        return infer_moments(reduced)
    if reduced.family == "json":
        return Inferred("json", everything)
    lengths = np.fromiter((len(value) for value in values), dtype=np.int64, count=len(values))
    return Inferred("string", everything, lengths=lengths, opaque=True)


# ---------------------------------------------------------------------------
# Describing a column


def empty_column(name):
    """The entry of a column with every key of the contract and nothing known yet."""
    return {
        "name": name,
        "inferred_type": "string",
        "count": 0,
        "null_ratio": 0.0,
        "distinct_count": 0,
        "distinct_capped": False,
        "unique": False,
        "min": None,
        "max": None,
        "mean": None,
        "stddev": None,
        "decimals": None,
        "min_length": None,
        "max_length": None,
        "date_format": None,
        "distribution_hint": None,
        "pattern": None,
        "categories": None,
    }


def normal_share(values):
    """The share of a standard normal distribution below each of the given values."""
    return np.array([0.5 * (1.0 + math.erf(value / math.sqrt(2.0))) for value in values.tolist()], dtype=np.float64)


def distribution_hint(numbers, weights, whole):
    """
    Whether numbers are spread evenly over their range ("uniform"), around
    their mean ("normal") or neither ("other") — by the largest gap between
    their distribution function and the ideal one (the Kolmogorov–Smirnov
    distance). Whole numbers are compared with the steps of the discrete shape.
    """
    total = float(weights.sum())
    if total < HINT_MIN_VALUES or len(numbers) < 3:
        return "other"
    order = np.argsort(numbers, kind="stable")
    numbers, weights = numbers[order], weights[order]
    low, high = float(numbers[0]), float(numbers[-1])
    mean = float(np.average(numbers, weights=weights))
    deviation = math.sqrt(float(np.average((numbers - mean) ** 2, weights=weights)))
    if high <= low or deviation <= 0:
        return "other"
    upto = np.cumsum(weights) / total
    below = upto - weights / total
    bell = len(numbers) >= HINT_NORMAL_MIN_DISTINCT
    if len(numbers) > HINT_POINTS:
        picks = np.linspace(0, len(numbers) - 1, HINT_POINTS).astype(np.int64)
        numbers, upto, below = numbers[picks], upto[picks], below[picks]
    if whole:
        span = high - low + 1.0
        even_upto, even_below = (numbers - low + 1.0) / span, (numbers - low) / span
        half = 0.5
    else:
        even_upto = even_below = (numbers - low) / (high - low)
        half = 0.0
    shapes = [(max(float(np.abs(even_upto - upto).max()), float(np.abs(even_below - below).max())), "uniform")]
    if bell:
        shapes.append((max(
            float(np.abs(normal_share((numbers + half - mean) / deviation) - upto).max()),
            float(np.abs(normal_share((numbers - half - mean) / deviation) - below).max()),
        ), "normal"))
    # Few values scatter more: the tolerance grows the way the distance of a
    # true sample does (the 5 % bound of the Kolmogorov–Smirnov test).
    tolerance = max(HINT_TOLERANCE, 1.36 / math.sqrt(total))
    gap, hint = min(shapes)
    return hint if gap <= tolerance else "other"


def detect_sequence(kind, values, inferred):
    """
    The numbering scheme of a unique column — a fixed prefix followed by a
    number that counts up — or None. The prefix is only reported because every
    value of the column starts with it: it describes the scheme, not a record.
    """
    if kind == "integer":
        if not inferred.matched.all():
            return None
        prefix, width, numbers = "", 0, inferred.exact
    else:
        first = values[0]
        prefix = first.rstrip(ASCII_DIGITS)
        if len(prefix) > SEQUENCE_PREFIX_MAX:
            return None
        cut = len(prefix)
        digits = []
        for value in values:
            tail = value[cut:]
            if not value.startswith(prefix) or not tail or len(tail) > SEQUENCE_MAX_DIGITS:
                return None
            if not (tail.isascii() and tail.isdigit()):
                return None
            digits.append(tail)
        widths = {len(tail) for tail in digits}
        if len(widths) == 1:
            width = widths.pop()
        elif any(tail[0] == "0" and len(tail) > 1 for tail in digits):
            # Padded with zeros to different widths: no scheme to reproduce.
            return None
        else:
            width = 0
        numbers = [int(tail) for tail in digits]
    if len(numbers) < SEQUENCE_MIN_VALUES:
        return None
    try:
        ordered = np.sort(np.array(numbers, dtype=np.int64))
    except OverflowError:
        return None
    steps, hits = np.unique(np.diff(ordered), return_counts=True)
    step = int(steps[np.argmax(hits)])
    if step <= 0 or int(hits.max()) < SEQUENCE_STEP_SHARE * (len(ordered) - 1):
        return None
    return {"kind": "sequence", "prefix": prefix, "width": width, "start": int(ordered[0]), "step": step}


def build_categories(names, amounts, outsiders, count, longest, settings, file_rows):
    """
    The value list of a column that looks like a code list — or None. The
    caller has checked the type; here the column has to have few values that
    each repeat, and no long one. A value that is rare in the column is not
    named: its rows are counted under `other_count`.
    """
    distinct = len(amounts)
    if distinct == 0 or distinct > settings.max_categories or distinct == count:
        return None
    if count / distinct < CATEGORY_MIN_REPEATS or (longest is not None and longest > CATEGORY_MAX_LENGTH):
        return None
    least = settings.min_category_count
    if file_rows < SMALL_FILE_ROWS:
        least = min(least, CATEGORY_COUNT_FLOOR)
    least = max(least, CATEGORY_COUNT_FLOOR)
    named = [(key, amount) for key, amount in zip(names, amounts.tolist()) if amount >= least and key not in outsiders]
    if len(named) < 2:
        return None
    named.sort(key=lambda item: (-item[1], item[0]))
    return {
        "values": [{"value": str(key), "count": int(amount)} for key, amount in named],
        "other_count": int(count - sum(amount for _, amount in named)),
    }


def hash_keys(keys):
    """Salted 64-bit hashes of normalised values — all the foreign key search ever sees of them."""
    texts = np.empty(len(keys), dtype=object)
    texts[:] = keys
    return pd.util.hash_array(texts, hash_key=HASH_SALT, categorize=False)


def describe(name, reduced, inferred, settings, file_rows):
    """
    Builds the entry of a column from its distinct values and their meaning.
    Returns it with the notes about the column and — for a key-like column of a
    request with several files — its hashed values.
    """
    counts = reduced.counts
    count = int(counts.sum())
    kind = inferred.kind
    matched = inferred.matched
    notes = []

    # Rows per normalised value. Mostly the distinct values are that already;
    # only where two spellings mean the same value they are added up.
    names, amounts = inferred.keys, counts
    if names is not None and names is not reduced.values and len(set(names)) != len(names):
        tally = {}
        for key, amount in zip(names, counts.tolist()):
            tally[key] = tally.get(key, 0) + amount
        names = list(tally)
        amounts = np.fromiter(tally.values(), dtype=np.int64, count=len(tally))
    distinct = len(amounts)
    unique = count >= 2 and distinct == count

    column = empty_column(name)
    column["inferred_type"] = kind
    column["count"] = count
    column["null_ratio"] = (reduced.rows - count) / reduced.rows if reduced.rows else 0.0
    column["distinct_count"] = distinct
    column["unique"] = unique
    column["decimals"] = inferred.decimals
    column["date_format"] = inferred.date_format

    if not matched.all():
        stray = count - int(counts[matched].sum())
        notes.append(f"{stray} value(s) do not fit the inferred type {kind} and were left out of its statistics.")
    if inferred.note:
        notes.append(inferred.note)

    if kind in NUMERIC_KINDS and matched.any():
        numbers = inferred.numbers[matched]
        weights = counts[matched].astype(np.float64)
        mean = float(np.average(numbers, weights=weights))
        column["mean"] = mean
        column["stddev"] = math.sqrt(float(np.average((numbers - mean) ** 2, weights=weights)))
        if inferred.exact is not None:
            exact = [number for number in inferred.exact if number is not None]
            column["min"], column["max"] = min(exact), max(exact)
        else:
            column["min"], column["max"] = float(numbers.min()), float(numbers.max())
        column["distribution_hint"] = distribution_hint(numbers, weights, kind == "integer")
    elif kind in NUMERIC_KINDS:
        column["distribution_hint"] = "other"
    elif kind in ("date", "datetime", "time"):
        column["min"], column["max"] = inferred.low, inferred.high

    # Rule 1 of the privacy rules lives here: a text column only ever gets
    # lengths, the range above is for numbers and moments.
    longest = None
    if kind in LENGTH_KINDS and count:
        lengths = inferred.lengths
        if lengths is None:
            lengths = np.fromiter((len(value) for value in reduced.values), dtype=np.int64, count=len(reduced.values))
        column["min_length"], column["max_length"] = int(lengths.min()), int(lengths.max())
        longest = column["max_length"]

    if distinct == 1 and count >= 2:
        column["pattern"] = {"kind": "constant"}
    elif kind in ("uuid", "email"):
        column["pattern"] = {"kind": kind}
    elif unique and kind in ("string", "integer") and not inferred.opaque:
        column["pattern"] = detect_sequence(kind, reduced.values, inferred)

    usable = names is not None and not inferred.opaque
    if usable and kind in CATEGORY_KINDS:
        outsiders = set()
        if not matched.all():
            outsiders = {key for key, fits in zip(inferred.keys, matched.tolist()) if not fits}
        column["categories"] = build_categories(names, amounts, outsiders, count, longest, settings, file_rows)

    key = None
    if usable and settings.keys_wanted and kind in KEY_KINDS and distinct >= 2:
        try:
            hashes = hash_keys(names)
        except (UnicodeError, TypeError, ValueError):
            hashes = None
        if hashes is not None:
            order = np.argsort(hashes, kind="stable")
            key = KeyColumn(
                file_index=-1, path="", name=name, kind=kind, hashes=hashes[order], counts=amounts[order],
                distinct=distinct, unique=unique, complete=reduced.rows > 0 and count == reduced.rows,
                minimum=column["min"] if kind == "integer" else None,
                maximum=column["max"] if kind == "integer" else None,
            )
    return column, key, notes


def profile_column(name, series, settings, null_tokens, file_rows):
    """Profiles one column: reduces it to distinct values, infers its type and describes it."""
    reduced = reduce_series(series, null_tokens)
    if reduced.family == "text":
        inferred = infer_text(reduced.values, reduced.counts)
    else:
        inferred = infer_native(reduced)
    return describe(name, reduced, inferred, settings, file_rows)


# ---------------------------------------------------------------------------
# Keys


def simplify_name(name):
    """A name reduced to its letters and digits in lower case: `Kunden_Nr` and `kundennr` are the same."""
    return re.sub(r"[\W_]+", "", str(name).lower())


def name_forms(name):
    """A simplified name and its singular forms: `orders` also answers to `order`."""
    forms = {name}
    for ending, singular in PLURAL_ENDINGS:
        stem = name[:-len(ending)] + singular
        if name.endswith(ending) and len(stem) >= SINGULAR_MIN_LENGTH:
            forms.add(stem)
    return forms


def name_affinity(child, parent, parent_path):
    """
    Whether the name of a child column points at a parent column: the two names
    are the same or one contains the other, or the child's name and the name of
    the parent's file contain one another (`kunden_id` → kunden.csv). A name
    that only says "key" (`id`, `nr`, …) relates to nothing by itself — every
    table has one.
    """
    child, parent = simplify_name(child), simplify_name(parent)
    file_name = simplify_name(os.path.splitext(base_name(parent_path))[0])
    if not child:
        return False
    specific = child not in GENERIC_NAMES
    if specific and parent and parent not in GENERIC_NAMES:
        if name_forms(child) & name_forms(parent):
            return True
        short, long = sorted((child, parent), key=len)
        if len(short) >= NAME_MIN_LENGTH and any(form in long for form in name_forms(short)):
            return True
    if any(len(form) >= NAME_MIN_LENGTH and form in child for form in name_forms(file_name)):
        return True
    return specific and len(child) >= NAME_MIN_LENGTH and any(form in file_name for form in name_forms(child))


def pk_candidates(columns):
    """
    The columns that could be the primary key of a file: unique, never null and
    of a type keys are made of. Best first — a name that ends like a key, then
    the first column, then the order of the file.
    """
    ranked = []
    for position, column in enumerate(columns):
        if not column["unique"] or column["null_ratio"] != 0.0 or column["inferred_type"] not in PK_KINDS:
            continue
        named = simplify_name(column["name"]).endswith(PK_SUFFIXES)
        ranked.append((not named, position != 0, position, column["name"]))
    return [name for *_, name in sorted(ranked)]


def kinds_compatible(child, parent):
    """Whether values of two types can be the same key: equal types, or a number against its text."""
    return child == parent or {child, parent} == {"integer", "string"}


def is_accidental(child, parent):
    """
    Whether a child of whole numbers would be contained in the parent without
    referring to it: both count from 0 or 1, or the parent fills its range so
    densely that nearly every number within it is one of its values.
    """
    if child.kind != "integer" or parent.kind != "integer" or parent.minimum is None or parent.maximum is None:
        return False
    if child.minimum in (0, 1) and parent.minimum in (0, 1):
        return True
    return parent.distinct >= FK_DENSE_SHARE * (parent.maximum - parent.minimum + 1)


def nearest_rank(ordered, share):
    """The value at the given share of a sorted array, without interpolating between two counts."""
    return int(ordered[int(round(share * (len(ordered) - 1)))])


def match_keys(child, parent):
    """
    Checks one pair of columns: is (nearly) every value of the child a value of
    the parent? Returns the candidate, or None. Works on the sorted hashes of
    both sides, so the cost depends on the distinct values, not on the rows.
    """
    if not kinds_compatible(child.kind, parent.kind):
        return None
    if child.distinct * FK_CONTAINMENT > parent.distinct:
        return None
    last = len(parent.hashes) - 1

    def locate(hashes):
        slots = np.minimum(np.searchsorted(parent.hashes, hashes), last)
        return slots, parent.hashes[slots] == hashes

    # The hashes are sorted, so the first few are a random selection of values.
    if locate(child.hashes[:FK_PROBE])[1].mean() < FK_PROBE_SHARE:
        return None
    slots, found = locate(child.hashes)
    containment = float(found.mean())
    if containment < FK_CONTAINMENT:
        return None
    affinity = name_affinity(child.name, parent.name, parent.path)
    # Two files that share a key are not parent and child …
    if child.best_pk and child.distinct == parent.distinct and not affinity:
        return None
    # … and whole numbers are contained in a counter by chance: there only the
    # names can tell a reference from a quantity or an age.
    if (parent.distinct < FK_SMALL_DOMAIN or is_accidental(child, parent)) and not affinity:
        return None
    per_parent = np.zeros(len(parent.hashes), dtype=np.int64)
    per_parent[slots[found]] = child.counts[found]
    per_parent.sort()
    return {
        "from_file": child.path,
        "from_column": child.name,
        "to_file": parent.path,
        "to_column": parent.name,
        "containment": round(containment, 4),
        "approximate": bool(child.sampled or parent.sampled),
        "name_affinity": affinity,
        "children_per_parent": {
            "min": int(per_parent[0]),
            "p5": nearest_rank(per_parent, 0.05),
            "p95": nearest_rank(per_parent, 0.95),
            "max": int(per_parent[-1]),
        },
    }


def find_foreign_keys(keys):
    """
    Compares every key-like column with every unique, never-null column of the
    other files: quadratic in the number of columns, but each pair is decided
    on a few hashes unless it is promising.
    """
    parents = [key for key in keys if key.unique and key.complete]
    found = []
    for child in keys:
        for parent in parents:
            if parent.file_index == child.file_index:
                continue
            candidate = match_keys(child, parent)
            if candidate is not None:
                found.append(candidate)
    # Stable: candidates of equal rank stay in the order of files and columns.
    found.sort(key=lambda candidate: (-candidate["containment"], not candidate["name_affinity"]))
    return found


# ---------------------------------------------------------------------------
# Files and the run


def empty_file(path, file_format):
    """The entry of a file with every key of the contract and nothing read yet."""
    return {
        "path": path,
        "format": file_format,
        "encoding": None,
        "delimiter": None,
        "has_header": None,
        "sheet": None,
        "sheets": [],
        "row_count": 0,
        "row_count_exact": True,
        "sampled_rows": 0,
        "error": None,
        "columns": [],
        "pk_candidates": [],
    }


# Failures a user can do something about, in words. Everything else is named by
# its type — never by its message, which may quote what was read.
FAILURES = (
    (FileNotFoundError, "The file was not found."),
    (IsADirectoryError, "The path is a folder, not a file."),
    (PermissionError, "The file could not be opened: permission denied."),
    (json.JSONDecodeError, "The file is not valid JSON."),
    (UnicodeError, "The file could not be decoded."),
    (pd.errors.EmptyDataError, "The file is empty."),
    (pd.errors.ParserError, "The file could not be split into columns."),
    (MemoryError, "The file is too large to be read."),
)


def failure_text(error):
    """A short reason for a file that could not be read — without anything the file contains."""
    for kind, text in FAILURES:
        if isinstance(error, kind):
            return text
    return f"The file could not be read ({type(error).__name__})."


def profile_file(index, entry, settings, notes):
    """
    Profiles one file. A file that cannot be read gets an entry with `error`
    and no columns, a column that cannot be profiled an empty entry and a
    warning: neither ends the run. Returns the entry and the key columns.
    """
    path = entry["path"]
    label = base_name(path)
    file_format = resolve_format(entry)
    result = empty_file(path, file_format)
    if file_format is None:
        result["error"] = "The file type is not supported."
        return result, []
    try:
        source = READERS[file_format](path, entry, settings)
        if not source.columns:
            raise ProfileError("The file contains no data.")
    except MissingPackages:
        raise
    except ProfileError as error:
        result.update(error.details)
        result["error"] = str(error)
        return result, []
    except Exception as error:  # noqa: BLE001 — one unreadable file must not end the run
        result["error"] = failure_text(error)
        return result, []

    result.update(source.details)
    sampled_rows = next((len(series) for _, series in source.columns if not isinstance(series, Exception)), 0)
    result["row_count"] = int(source.row_count)
    result["row_count_exact"] = bool(source.exact)
    result["sampled_rows"] = int(sampled_rows)
    notes.extend(f"{label}: {note}" for note in source.notes)

    keys = []
    for name, series in source.columns:
        try:
            if isinstance(series, Exception):
                raise series
            column, key, column_notes = profile_column(name, series, settings, source.null_tokens, sampled_rows)
        except Exception as error:  # noqa: BLE001 — one odd column must not cost the whole file
            column, key = empty_column(name), None
            column_notes = [f"could not be profiled ({type(error).__name__})."]
        result["columns"].append(column)
        notes.extend(f"{label}: column '{name}': {note}" for note in column_notes)
        if key is not None:
            keys.append(key)
    result["pk_candidates"] = pk_candidates(result["columns"])

    sampled = not source.exact or sampled_rows < source.row_count
    for key in keys:
        key.file_index, key.path, key.sampled = index, path, sampled
        key.best_pk = result["pk_candidates"][:1] == [key.name]
    return result, keys


def sanitise(value):
    """
    Makes a result safe to write as JSON: numpy numbers become Python numbers,
    and a number that JSON cannot express (nan, infinity) becomes null.
    """
    if isinstance(value, dict):
        return {str(key): sanitise(item) for key, item in value.items()}
    if isinstance(value, (list, tuple)):
        return [sanitise(item) for item in value]
    if isinstance(value, (bool, np.bool_)):
        return bool(value)
    if isinstance(value, (int, np.integer)):
        return int(value)
    if isinstance(value, (float, np.floating)):
        return float(value) if math.isfinite(value) else None
    return value


def profile_request(request, notify=None):
    """
    Profiles the files of a request and returns the `result` object of the
    protocol. `notify(event, **payload)` is told about the progress (start,
    file_start, file_done); without it nothing is reported. Raises RequestError
    for a request that cannot be used and MissingPackages when a file needs a
    package that is not installed.
    """
    settings, entries = read_request(request)
    check_optional_packages(entries)
    if notify is None:
        def notify(event, **payload):
            pass
    notify("start", files=len(entries))
    files, keys, notes = [], [], []
    # Libraries warn on stderr about odd cells, and some of those warnings quote
    # the cell. Nothing they could say is needed here.
    with warnings.catch_warnings():
        warnings.simplefilter("ignore")
        for index, entry in enumerate(entries):
            notify("file_start", index=index, path=entry["path"])
            profile, file_keys = profile_file(index, entry, settings, notes)
            files.append(profile)
            keys.extend(file_keys)
            notify("file_done", index=index, path=entry["path"], rows=profile["row_count"])
        candidates = find_foreign_keys(keys)
    return sanitise({"version": RESULT_VERSION, "files": files, "fk_candidates": candidates, "warnings": notes})


def main(argv=None):
    """
    Entry point: reads the request file named by the first argument (the
    arguments without the script name; sys.argv by default), profiles its files
    and reports the result. Returns the exit code instead of exiting, so that a
    test can call it.
    """
    arguments = sys.argv[1:] if argv is None else list(argv)
    if not arguments:
        emit("error", message="Usage: profile_data.py <request.json>")
        return 2
    try:
        with open(arguments[0], encoding="utf-8-sig") as handle:
            request = json.load(handle)
    except (OSError, ValueError) as error:
        emit("error", message=f"Unable to read the request file ({type(error).__name__}).")
        return 2
    try:
        result = profile_request(request, emit)
    except MissingPackages as error:
        emit("error", code="missing-packages", packages=error.packages,
             message="Missing Python packages: " + ", ".join(error.packages))
        return 3
    except RequestError as error:
        emit("error", message=str(error))
        return 2
    except Exception as error:  # noqa: BLE001 — report the type only: a message or a traceback could quote data
        emit("error", message=f"Unexpected error ({type(error).__name__}).")
        return 2
    emit("result", result=result)
    return 0


if __name__ == "__main__":
    sys.exit(main())
