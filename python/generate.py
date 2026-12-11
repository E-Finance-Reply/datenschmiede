# Datenschmiede test data generator — Python runtime.
#
# Invoked by the extension host with the path of a plan JSON file (see
# src/project/run.ts, where the plan is built from the .tdproject/.td/.lkp/
# .tdgen files). Produces synthetic records for every table of the plan —
# heavily vectorized via numpy/pandas so that even large data volumes are
# generated quickly — and writes them as CSV, Excel, JSON or XML according to
# the table's output configuration.
#
# Flow:
#   1. Sort the tables topologically (foreign key and generator references),
#      then the columns of each table — column by column, as far as the
#      dependencies (e.g. combine templates) allow.
#   2. Determine the row count: primary tables from their fixed count,
#      referenced tables from the cardinality per record of the referenced
#      table (the driving FK column is produced along the way, via
#      numpy.repeat).
#   3. Fill every column with its generator (built-in ones directly here,
#      custom ones from the Python code shipped in the plan).
#   4. Write the file in the configured format (see write_output) and resolve
#      the file name from its {…} template.
#
# Progress and result are reported as JSON lines on stdout (events: start / log /
# table_start / column_done / table_done / done / preview / error) — the
# extension host translates them into the VS Code progress indicator.
#
# All random values derive from one seed (the plan's, or a fresh one per run that
# the start event reports): the same plan with the same seed and reference date
# produces the same records again — see Runner.stream.

import csv as csv_module
import io
import json
import os
import random
import re
import secrets
import sys
import tempfile
import traceback
import zlib
from datetime import date, datetime, timedelta
from decimal import Decimal
from xml.sax.saxutils import escape as xml_escape, quoteattr as xml_quoteattr

# The event protocol and the log output are UTF-8, independently of the
# platform: with a piped stdout Python otherwise falls back to the locale
# encoding (cp1252 on a German Windows), which turns every umlaut in a preview,
# a log line or a traceback into garbage on the extension host — which decodes
# UTF-8. Only the standard streams are affected here; the generated file keeps
# the encoding configured for the table (see write_csv/write_json/write_xml).
for _stream in (sys.stdout, sys.stderr):
    try:
        _stream.reconfigure(encoding="utf-8")
    except (AttributeError, ValueError):
        pass


def emit(event, **payload):
    """Writes one event of the stdout protocol read by the extension host."""
    print(json.dumps({"event": event, **payload}, ensure_ascii=False), flush=True)


def fail(message, **payload):
    """Reports an error event and terminates the run."""
    emit("error", message=str(message), **payload)
    sys.exit(2)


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

# The SQL writer lives in a file of its own next to this one (it needs pandas
# too, hence only after the check above).
import sql_writer  # noqa: E402

# The moment of the run: what the `{date}`/`{time}` variables of file and folder
# names show. The random numbers and the "today" of generated dates belong to
# the run itself (see Runner.stream and Runner.reference).
RUN_DT = datetime.now()

# Kinds of random stream a run derives from its seed (see Runner.stream). A
# number of its own per kind keeps e.g. the stream of table "a" apart from the
# one of a column that happens to hash to the same value.
STREAM_TABLE = 1
STREAM_COLUMN = 2
STREAM_LOOKUP = 3
STREAM_NULL = 4
STREAM_UNIQUE = 5
STREAM_ADDITIONAL = 6

# How often the duplicates of a column that has to be unique are drawn again
# before the run gives up, and after how many attempts in a row that removed
# none of them it stops early (a generator that always answers the same would
# otherwise be asked every time).
UNIQUE_ATTEMPTS = 50
UNIQUE_STALLED = 5

# How often the values of the records a relationship has created in the table
# it points at are drawn again until they meet its conditions (see
# Runner.meet_conditions).
ADDITIONAL_ATTEMPTS = 50

# How often a table is generated again for the records relationships of other
# tables are missing in it (see Runner.fill_missing): with what is missing by
# then, and the last time with as many as could be missing at all.
MISSING_PASSES = 3

# Stands in for a missing value while pandas writes a CSV in which every value
# is quoted: pandas would quote the configured NULL text like any other value,
# and a quoted "NULL" (or "") can no longer be told from a string that says so.
# NullTokenWriter swaps it for the unquoted text on the way into the file. Made
# of private-use characters, which no generated value contains.
NULL_SENTINEL = "NULL"


def parse_reference_date(raw):
    """
    The reference date of a plan ("2026-01-31" or "2026-01-31T14:30:00") as a
    datetime, or None if there is none — a value that cannot be read stops the
    run instead of silently generating relative to today.
    """
    text = str(raw or "").strip()
    if not text:
        return None
    try:
        return datetime.fromisoformat(text.replace(" ", "T", 1))
    except ValueError:
        fail(f'Invalid reference date "{text}" (use e.g. "2026-01-31" or "2026-01-31T14:30:00")')

# The `{…}` variables that stand for the moment of the run — the same in the
# output folder of a project and in the file or sheet name of a table.
RUN_TIME_VARIABLES = {
    "date": lambda: RUN_DT.strftime("%Y%m%d"),
    "time": lambda: RUN_DT.strftime("%H%M%S"),
    "datetime": lambda: RUN_DT.strftime("%Y%m%d_%H%M%S"),
    "timestamp": lambda: str(int(RUN_DT.timestamp())),
}

# Placeholder `{column}` in a generator parameter value: the parameter then
# carries not one fixed value but one per record, taken from another column of
# the same table (see Runner.resolve_param_template). Splitting on the capturing
# group keeps the literal parts, so one pass yields text and placeholders in
# order.
PARAM_TEMPLATE_RE = re.compile(r"(\{[^{}]+\})")

# Above this many distinct parameter combinations, generating GROUP BY the
# resolved values costs more than it buys (one generator call per group) — the
# run says so in the log rather than just becoming slow.
PARAM_GROUP_WARN = 1000

_faker_instances = {}


def is_missing(value):
    """
    `True` for every form a missing value takes in a pandas column: None, NaN,
    NaT and pd.NA — the last two are what an integer, boolean or date column
    holds once some of its values have been set to NULL.
    """
    if value is None:
        return True
    try:
        return bool(pd.isna(value))
    except (TypeError, ValueError):
        # A list or dict (pd.isna answers per element) is a value, not a gap.
        return False


def null_out(series, mask):
    """
    Sets the values at `mask` to missing while keeping the column's type.

    A plain integer or boolean column cannot hold a missing value — numpy would
    turn it into floats, and a file would then say "1.0" instead of "1". Those
    two switch to pandas' nullable types; everything else already has a
    missing value of its own (NaN, NaT, None).
    """
    mask = np.asarray(mask, dtype=bool)
    if not mask.any():
        return series
    series = pd.Series(series).reset_index(drop=True)
    dtype = series.dtype
    if dtype == bool:
        return series.astype("boolean").mask(mask)
    if pd.api.types.is_integer_dtype(dtype) and not pd.api.types.is_extension_array_dtype(dtype):
        return series.astype("Int64").mask(mask)
    if dtype == object:
        result = series.copy()
        result[mask] = None
        return result
    return series.mask(mask)


def records_of(frame):
    """
    The rows of a frame as dictionaries, with every missing value as None —
    what the writers that go row by row (JSON, XML, fixed length) work on, so
    that none of them has to know NaN from NaT from pd.NA.
    """
    return frame.astype(object).where(frame.notna(), None).to_dict("records")


def set_key_part(value):
    """
    One value of a record as part of the key two records are compared by in a
    set operation: every missing value is the same (as in SQL's UNION, where
    two NULLs do not make two records), and a value that cannot be hashed — a
    list or dict from custom code — is compared by what it prints as.
    """
    if is_missing(value):
        return None
    try:
        hash(value)
    except TypeError:
        return repr(value)
    return value


def set_keys(frame):
    """The key of every record of a frame (see set_key_part): one tuple per row, in row order."""
    columns = [[set_key_part(value) for value in frame[name]] for name in frame.columns]
    return list(zip(*columns)) if columns else [()] * len(frame)


def distinct_rows(frame, keys=None):
    """A frame without the records that repeat an earlier one; the first of each stays, in order."""
    keys = set_keys(frame) if keys is None else keys
    keep = ~pd.Series(keys, dtype=object).duplicated().to_numpy() if keys else np.zeros(0, dtype=bool)
    return frame[keep].reset_index(drop=True)


def parent_values(keys, values, parent_keys):
    """
    Joins a child's foreign keys against its parent: for each of `keys`, the
    entry of `values` (parallel to the parent's `parent_keys`) of the row with
    that key. The first row wins for a key that occurs twice, and a key
    without a parent row — left empty, unknown, or the parent has no records
    at all — gets a missing value. Parent rows without a key are left out: a
    missing foreign key must not find a parent that happens to have no key
    either.
    """
    lookup = pd.Series(pd.Series(values).values, index=pd.Series(parent_keys).values)
    lookup = lookup[lookup.index.notna()]
    lookup = lookup[~lookup.index.duplicated(keep="first")]
    keys = pd.Series(keys)
    # reindex rather than keys.map(lookup): both look the keys up alike, but
    # pandas 3 turns an empty lookup into float64 first, which fails for dates.
    return pd.Series(lookup.reindex(keys.values).values, index=keys.index)


# `today` or `now`, optionally moved by days (d), weeks (w), months (m), years
# (y) or hours (h): "today-90d", "now+12h" — a bound of the date range
# generators (see Runner.resolve_moment and isRelativeMoment in src/dateText.ts).
RELATIVE_MOMENT_RE = re.compile(r"^(today|now)\s*(?:([+-])\s*(\d+)\s*([dwmyh]))?$", re.IGNORECASE)

# Characters a slot of the pattern generator's mask draws from (see gen_pattern).
PATTERN_SLOTS = {
    "#": "0123456789",
    "?": "ABCDEFGHIJKLMNOPQRSTUVWXYZ",
    "*": "ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789",
}

# Texts that mean "true" where a boolean value is given as text.
TRUE_WORDS = ("true", "1", "yes", "ja", "wahr", "y", "j")
# Their counterparts, where a text has to be one or the other (see
# Runner.condition_operand): a typo must not silently count as "false".
FALSE_WORDS = ("false", "0", "no", "nein", "falsch", "n")

# The orderings a condition of a foreign key can make (see Runner.condition_mask);
# `=`, `!=` and `in` are handled there, since they also deal with missing values.
CONDITION_ORDERINGS = {
    "<": lambda values, operand: values < operand,
    "<=": lambda values, operand: values <= operand,
    ">": lambda values, operand: values > operand,
    ">=": lambda values, operand: values >= operand,
}


def split_list(text):
    """
    The entries of a comma-separated parameter value ("a, b, c"); a comma that
    belongs to an entry is written "\\,". Empty entries are dropped — the
    counterpart of splitList in src/generator/types.ts.
    """
    entries = (part.replace("\\,", ",").strip() for part in re.split(r"(?<!\\),", str(text or "")))
    return [entry for entry in entries if entry != ""]


def cast_text(text, ctype):
    """
    A value given as text (a constant, an entry of a choice) as the data type of
    its column: a number in a numeric column, a truth value in a boolean one,
    otherwise the text itself. Raises ValueError for text that is no number.
    """
    if ctype == "integer":
        return int(text)
    if ctype in ("float", "decimal"):
        return float(text.replace(",", "."))
    if ctype == "boolean":
        return text.strip().lower() in TRUE_WORDS
    return text


def comparable_values(series, ctype):
    """
    The values of a column in the form a condition compares them in, and what
    kind of value that is: "number", "boolean", "moment" (a date or a
    timestamp), "duration" (a time of day) or "text".

    What the values really are decides first — a column declared `string` that
    a number generator fills holds numbers. Only a column of objects (texts of
    a lookup list, what custom code returned) is read as the data type the
    column is declared with; what cannot be read as that is missing.
    """
    dtype = series.dtype
    if pd.api.types.is_bool_dtype(dtype):
        return "boolean", series
    if pd.api.types.is_numeric_dtype(dtype):
        return "number", series
    if pd.api.types.is_datetime64_any_dtype(dtype):
        return "moment", series
    if pd.api.types.is_timedelta64_dtype(dtype):
        return "duration", series
    present = series.notna()
    text = series.astype(object).where(present, "").astype(str)
    if ctype in ("integer", "float", "decimal"):
        return "number", pd.to_numeric(text.str.replace(",", ".", regex=False), errors="coerce")
    if ctype == "boolean":
        word = text.str.strip().str.lower()
        return "boolean", word.isin(TRUE_WORDS).where(word.isin(TRUE_WORDS + FALSE_WORDS)).astype(object)
    if ctype in ("date", "datetime"):
        return "moment", pd.to_datetime(text.where(present), errors="coerce")
    if ctype == "time":
        return "duration", pd.to_timedelta(text.where(present), errors="coerce")
    return "text", text


class NullTokenWriter(io.TextIOBase):
    """
    Passes CSV text through to a file and replaces the quoted placeholder of a
    missing value (see NULL_SENTINEL) by the configured NULL text, unquoted.
    """

    def __init__(self, handle, token):
        super().__init__()
        self._handle = handle
        self._token = token

    def writable(self):
        return True

    def write(self, text):
        if NULL_SENTINEL in text:
            text = text.replace(f'"{NULL_SENTINEL}"', self._token).replace(NULL_SENTINEL, self._token)
        return self._handle.write(text)


def get_faker(locale):
    """Faker instance per locale (imported lazily, with a clear error message)."""
    key = locale or "en_US"
    if key not in _faker_instances:
        try:
            from faker import Faker
        except ImportError:
            emit("error", code="missing-packages", packages=["faker"],
                 message="Missing Python package: faker")
            sys.exit(3)
        _faker_instances[key] = Faker(key)
    return _faker_instances[key]


class TableStore:
    """
    Where a table's values live once it is finished.

    The runner keeps only the table it is currently generating in memory;
    everything already written goes into the store and is read back column by
    column when a later table needs it — a foreign key draw, ctx.table(...),
    ctx.related(...) or a row-consistent lookup across an FK. That turns peak
    memory from "the sum of all tables" into "roughly the largest single one",
    which is what makes projects with dozens of tables practical.

    Subclasses implement the two backends; use open_store() to pick one.
    """

    def put(self, label, df):
        raise NotImplementedError

    def column(self, label, name):
        """One column as a pandas Series, or None if it is not stored."""
        raise NotImplementedError

    def release(self, keep):
        """Drops every stored table whose label is not in `keep` (memory backend only)."""

    def close(self):
        pass


class MemoryStore(TableStore):
    """Keeps finished tables as pandas Series in a dict — the behaviour before DuckDB."""

    name = "memory"

    def __init__(self):
        self._tables = {}

    def put(self, label, df):
        self._tables[label] = {name: df[name] for name in df.columns}

    def column(self, label, name):
        return self._tables.get(label, {}).get(name)

    def release(self, keep):
        for label in [l for l in self._tables if l not in keep]:
            del self._tables[label]


class DuckStore(TableStore):
    """
    Keeps finished tables in a DuckDB database in a temporary directory.

    Only the column actually asked for is materialized, and only for as long as
    the caller holds it — the rest stays on disk, so the number of tables in a
    project stops driving memory at all. The database is deleted when the run
    ends.
    """

    name = "duckdb"

    def __init__(self, duckdb_module, tempdir):
        self._duckdb = duckdb_module
        self._dir = tempdir
        self._con = duckdb_module.connect(os.path.join(tempdir.name, "run.duckdb"))
        # Cap the buffer pool. Without a limit DuckDB keeps growing it as tables
        # are added — which would give back exactly the memory this store exists
        # to save. Anything above the cap spills to the temporary database file;
        # the generation itself (pandas) works outside this budget.
        self._con.execute("SET memory_limit = '256MB'")
        # Later tables join against a stored column by position (a foreign key
        # draw, ctx.related), so a column has to come back in the order it went
        # in. That is DuckDB's default; saying so keeps it from depending on one.
        self._con.execute("SET preserve_insertion_order = true")
        # The path is spliced into the statement, so its own quotes are doubled:
        # a profile folder like "O'Brien" would otherwise end the string early.
        temp_path = tempdir.name.replace(chr(92), "/").replace("'", "''")
        self._con.execute(f"SET temp_directory = '{temp_path}'")
        # Generated identifiers rather than the labels themselves: a label like
        # "shop.core.customers" would otherwise have to be quoted everywhere and
        # still risks colliding with DuckDB's schema.table syntax.
        self._names = {}

    def put(self, label, df):
        name = self._names.get(label)
        if name is None:
            name = f"t_{len(self._names)}"
            self._names[label] = name
        # The frame is handed over by reference; DuckDB copies it into its own
        # storage, after which the runner drops its reference.
        self._con.register("incoming", df)
        self._con.execute(f"CREATE OR REPLACE TABLE {name} AS SELECT * FROM incoming")
        self._con.unregister("incoming")

    def column(self, label, name):
        table = self._names.get(label)
        if table is None:
            return None
        quoted = '"' + str(name).replace('"', '""') + '"'
        try:
            result = self._con.execute(f"SELECT {quoted} FROM {table}").fetch_df()
        except Exception:
            # Unknown column — the caller reports it with a proper message.
            return None
        return result[result.columns[0]]

    def close(self):
        try:
            self._con.close()
        finally:
            self._dir.cleanup()


def open_store(temp_root=None):
    """
    The DuckDB-backed store when the package is available, otherwise the
    in-memory one. DuckDB is deliberately optional: it lowers peak memory a lot
    on big projects, but a run without it still works exactly as before.

    `temp_root` is the folder the extension host created for this run. The
    database goes below it, so the host can remove what a killed run leaves
    behind — cancelling ends the process without it ever reaching close().
    """
    try:
        import duckdb
    except ImportError:
        return MemoryStore()
    try:
        return DuckStore(duckdb, tempfile.TemporaryDirectory(prefix="datenschmiede-", dir=temp_root))
    except Exception as err:  # noqa: BLE001 — a broken DuckDB must not fail the run
        emit("log", table="", message=f"DuckDB could not be opened ({err}) — keeping data in memory.")
        return MemoryStore()


class Context:
    """The `ctx` object handed to custom generators (see the .tdgen editor)."""

    def __init__(self, runner, table, rows=None):
        # The random stream of the column being generated (see Runner.stream):
        # custom code that draws from it repeats itself in a run with the same
        # seed.
        self.rng = runner.rng
        self.np = np
        self.pd = pd
        self._runner = runner
        self._table = table
        # Positional indices of the records this call produces, or None for all
        # of them (the normal case) — see _slice.
        self._rows = rows

    def _slice(self, values):
        """
        Restricts a per-record value to the records this call actually
        produces.

        Set only when the column is generated GROUP BY the resolved values of
        templated parameters (see Runner.generate_column): the generator then
        runs once per distinct parameter combination and sees only that group's
        records. Without this slice ctx.column(...) would hand out all `n`
        values while the generator is expected to return just the group's —
        the values would no longer line up row for row.
        """
        if self._rows is None:
            return values
        return pd.Series(values).reset_index(drop=True).iloc[self._rows].reset_index(drop=True)

    def faker(self, locale="en_US"):
        # Seeded from this column's stream, so the values do not depend on which
        # other column asked for the same locale before.
        return self._runner.seeded_faker(locale)

    def log(self, *args):
        """
        Writes a message to the run log (the "Datenschmiede" output channel in
        VS Code). Deliberately provided instead of print(): stdout is reserved
        for the JSON event protocol — raw print() lines are discarded there
        (print(..., file=sys.stderr) also ends up in the output channel).
        """
        emit("log", table=self._table["label"], message=" ".join(str(a) for a in args))

    def column(self, name):
        """Already generated values of another column of this table."""
        data = self._runner.data.get(self._table["label"], {})
        if name not in data:
            raise RuntimeError(
                f'ctx.column("{name}"): column is not generated yet (or does not exist) '
                f'in table {self._table["label"]}'
            )
        return self._slice(data[name])

    def table(self, label, column):
        """Already generated values of a column of another table in the plan."""
        values = self._runner.values(label, column)
        if values is None:
            raise RuntimeError(f'ctx.table("{label}", "{column}"): values are not available (yet)')
        return values

    def related(self, fk_path, column):
        """
        Row-accurate values of a referenced (parent) table: for every record of
        this table the value of `column` from EXACTLY the record its FK column
        points at — a join over fk_table/fk_column rather than a random sample
        (ctx.table).

        `fk_path` may also be a dot-separated path across SEVERAL FK columns —
        each further part is an FK column of the table reached before it.
        Examples (in `shipments`):

            ctx.related("order_id", "status")                # the order
            ctx.related("order_id.customer_id", "country")   # -> the customer
        """
        parts = [p.strip() for p in str(fk_path).split(".") if p.strip()]
        if not parts:
            raise RuntimeError('ctx.related: empty foreign key path')

        table_def = self._table
        keys = None
        parent_key = None
        for part in parts:
            col_def = next((c for c in table_def["columns"] if c["name"] == part), None)
            if col_def is None or not col_def.get("fk") or not col_def.get("fk_table"):
                raise RuntimeError(
                    f'ctx.related("{fk_path}", ...): "{part}" is not a foreign key column of {table_def["label"]}'
                )
            hop_values = self._runner.values(table_def["label"], part)
            if hop_values is None:
                raise RuntimeError(f'ctx.related("{fk_path}", ...): column {table_def["label"]}.{part} is not generated yet')
            if keys is None:
                # First hop: our own FK values identify the records of the next table.
                keys = pd.Series(hop_values)
            else:
                # Further hop: translate the keys collected so far into the FK
                # values of the table just reached.
                keys = parent_values(keys, hop_values, self._runner.values(table_def["label"], parent_key))
            parent_label, parent_key = col_def["fk_table"], col_def["fk_column"]
            next_table = self._runner.tables.get(parent_label)
            if next_table is None:
                raise RuntimeError(f'ctx.related("{fk_path}", ...): table {parent_label} is not part of this run')
            table_def = next_table

        final_column = self._runner.values(table_def["label"], column)
        final_keys = self._runner.values(table_def["label"], parent_key)
        if final_column is None or final_keys is None:
            raise RuntimeError(
                f'ctx.related("{fk_path}", "{column}"): values of {table_def["label"]}.{column} are not available (yet)'
            )
        # A record without a parent (a foreign key left empty) has no parent
        # value either: it stays missing.
        return self._slice(parent_values(keys, final_column, final_keys))

    def lookup(self, name, column):
        """All (raw) values of a column of a lookup list (.lkp) — no drawing, no weighting."""
        values, _weights = self._runner.lookup_column(name, column)
        # A copy, so custom code can modify the list safely — the original list
        # lives in the runner's cache (see lookup_column).
        return list(values)

    def lookup_value(self, name, column):
        """
        ONE value per record from the consistently drawn list row — exactly the
        same mechanism as the built-in lookup generator (see
        Runner.lookup_indices): every column of the same list (including lookup
        generator columns and tables related via FK) reads the same row.
        Example: if the customer draws code "CH", then
        ctx.lookup_value("countries", "currency") on their order returns "CHF"
        from that same row.
        """
        n = self._runner.row_counts.get(self._table["label"])
        if n is None:
            raise RuntimeError('ctx.lookup_value(...): row count of this table is not known yet')
        values, _weights = self._runner.lookup_column(name, column)
        if not values:
            return self._slice(pd.Series([""] * n, dtype=object))
        indices = self._runner.lookup_indices(self._table, name, n)
        arr = np.array(values, dtype=object)
        return self._slice(pd.Series(arr[np.clip(indices, 0, len(arr) - 1)]))


def indent_body(body):
    """Indents a method body so it can be compiled under a generated signature."""
    return "\n".join("    " + line for line in (body or "pass").split("\n"))


class FileContext:
    """
    The `ctx` object handed to a custom file generator's `write` method (see the
    .filegen editor). Besides facts about the run it offers the built-in writers
    as ready-made renderings, so a generator that only wraps the records — a
    header block in front of a CSV, say — does not have to re-implement them.
    """

    def __init__(self, runner, table, records, file_name, typed=None, params=None):
        self._runner = runner
        self._table = table
        # The values the table sets for the parameters of the file generator
        # (its parameters cell), by name and as text — "" for one the table
        # leaves empty (see Runner.file_generator_params).
        self.params = dict(params or {})
        # The written columns with the types they were generated in — what
        # as_sql and as_parquet work on. The frame handed to write() holds
        # dates as formatted text, which is right for a text file and wrong
        # for a typed one.
        self._typed = typed
        self.pd = pd
        self.np = np
        self.records = records
        self.file_name = file_name
        self.now = RUN_DT
        self.table_name = table.get("name", "")
        self.schema = (table.get("schema") or "").strip()
        self.label = table.get("label", "")

    @property
    def columns(self):
        """Names of the columns being written (hidden ones already dropped)."""
        return [c["name"] for c in self._table["columns"] if not c.get("hidden")]

    def log(self, *args):
        """Writes a message to the run log (the "Datenschmiede" output channel)."""
        emit("log", table=self._table["label"], message=" ".join(str(a) for a in args))

    def lookup(self, name, column):
        """All (raw) values of a column of a lookup list (.lkp), as a list."""
        values, _weights = self._runner.lookup_column(name, column)
        # A copy: the original list lives in the runner's cache.
        return list(values)

    def table(self, label, column):
        """
        The generated values of a column of another table of the run, as a
        pandas Series. The table has to be named by a parameter of type
        "table": the file is then written once that table exists, whichever of
        the two is generated first.
        """
        values = self._runner.values(label, column)
        if values is None:
            raise RuntimeError(
                f'ctx.table("{label}", "{column}"): values are not available — name the table in a parameter '
                f'of type "table", so that the file is written once it exists'
            )
        return values

    def as_csv(self, df, **overrides):
        """
        The records as CSV text. Without arguments the table's own CSV settings
        apply; individual ones can be overridden (delimiter, include_header,
        decimal, quote_all, line_ending, null_token, bool_true, bool_false).
        Lines end with "\\n" unless a line ending is configured.
        """
        cfg = {**(self._table["output"].get("csv") or {}), **overrides}
        return self._runner.csv_text(df, cfg)

    def as_json(self, df):
        """The records as a JSON document, using the table's JSON structure tab."""
        return self._runner.render_json(self._table, df)

    def as_xml(self, df):
        """The records as an XML document, using the table's XML structure tab."""
        return self._runner.render_xml(self._table, df)

    def as_fixed(self, df):
        """The records as fixed-length lines, using the table's record layout."""
        return self._runner.render_fixed(self._table, df)

    def as_excel(self, df, sheet_name=None):
        """The records as an Excel workbook — returns bytes, ready to be returned from write()."""
        try:
            import openpyxl  # noqa: F401 — only needed as the pandas engine
        except ImportError:
            emit("error", code="missing-packages", packages=["openpyxl"],
                 message="Missing Python package: openpyxl (required for Excel output)")
            sys.exit(3)
        buffer = io.BytesIO()
        with pd.ExcelWriter(buffer, engine="openpyxl") as writer:
            df.to_excel(writer, sheet_name=sanitize_sheet_name(sheet_name or self.table_name), index=False)
        return buffer.getvalue()

    def _typed_frame(self, df):
        """The frame a typed rendering works on: the given one, or the records as they were generated."""
        if df is not None:
            return df
        if self._typed is None:
            raise RuntimeError("ctx: the typed records are not available here — pass a frame")
        return self._typed

    def as_sql(self, df=None, **overrides):
        """
        The records as an SQL script (INSERT statements, optionally with CREATE
        TABLE), using the table's SQL settings; individual ones can be
        overridden (dialect, table_name, create_table, constraints, batch_size,
        transaction, line_ending). Without a frame the records are taken with
        the types they were generated in, so that a date is written as a date.
        """
        cfg = {**(self._table["output"].get("sql") or {}), **overrides}
        return self._runner.render_sql(self._table, self._typed_frame(df), cfg)

    def as_parquet(self, df=None, **overrides):
        """
        The records as a Parquet file — returns bytes, ready to be returned
        from write(). Settings of the table's Parquet block can be overridden
        (compression, timestamp_unit, decimal_scale).
        """
        cfg = {**(self._table["output"].get("parquet") or {}), **overrides}
        return self._runner.parquet_bytes(self._table, self._typed_frame(df), cfg)


def build_custom_functions(defn):
    """Builds generate/parse_params from the .tdgen code shipped in the plan."""
    namespace = {"np": np, "pd": pd}
    source = (
        f'def generate(params, n, ctx):\n{indent_body(defn.get("generate"))}\n\n'
        f'def parse_params(params):\n{indent_body(defn.get("parse_params") or "return params")}\n'
    )
    try:
        exec(compile(source, f'<tdgen:{defn["name"]}>', "exec"), namespace)
    except SyntaxError as err:
        raise RuntimeError(f'Custom generator "{defn["name"]}": syntax error in code ({err})') from err
    return namespace["generate"], namespace["parse_params"]


def sanitize_filename(name):
    """Replaces characters that are invalid in file names; never returns an empty name."""
    name = re.sub(r'[<>:"/\\|?*\x00-\x1f]', "_", name).strip().strip(".")
    return name or "output"


def sanitize_path_segment(part):
    """Like sanitize_filename, but for individual folder segments (lets `.`/`..` through)."""
    if part in (".", ".."):
        return part
    return re.sub(r'[<>:"|?*\x00-\x1f]', "_", part).strip() or "_"


def sanitize_sheet_name(name):
    """
    Excel worksheet name: at most 31 characters, without the characters Excel
    forbids and never empty (otherwise openpyxl raises while writing).
    """
    cleaned = re.sub(r"[\[\]:*?/\\]", "_", str(name or "")).strip().strip("'")
    return (cleaned or "Sheet1")[:31]


def parse_cell_ref(ref):
    """
    Splits an A1-style cell reference into its 0-based (row, column) offsets —
    the top-left corner the Excel table is written at. Anything unparseable
    falls back to A1.
    """
    match = re.fullmatch(r"\s*([A-Za-z]{1,3})\s*(\d{1,7})\s*", str(ref or ""))
    if not match:
        return 0, 0
    letters, digits = match.group(1).upper(), int(match.group(2))
    column = 0
    for char in letters:
        column = column * 26 + (ord(char) - ord("A") + 1)
    return max(0, digits - 1), max(0, column - 1)


def sanitize_xml_name(name):
    """
    Turns a configured name into a usable XML element/attribute name: invalid
    characters become underscores and a leading digit gets one prefixed.
    """
    cleaned = re.sub(r"[^\w.\-]", "_", str(name or ""), flags=re.UNICODE)
    if not cleaned:
        return "value"
    if not re.match(r"[A-Za-z_]", cleaned[0]):
        cleaned = "_" + cleaned
    return cleaned


# What Runner.attach_children leaves in a `children` node of a target structure
# for the writers below: the key under which each parent record holds its child
# records, and the structure of one child record.
CHILD_SLOT = "_child_slot"
CHILD_NODES = "_child_nodes"


def join_key(value):
    """
    A key value as parent and child compare it: a number that came back from
    the store as a float (a nullable integer column does) equals the integer
    it stands for.
    """
    if hasattr(value, "item"):
        value = value.item()
    if isinstance(value, float) and value.is_integer():
        return int(value)
    return value


def node_source_value(node, row):
    """The raw value a mapped leaf takes from one record (a column value, or its constant)."""
    if node.get("source_kind") == "constant":
        return node.get("source", "")
    return row.get(str(node.get("source") or ""), None)


def json_scalar(value, value_type):
    """
    Converts one mapped value to the JSON type configured for the node.
    `auto` keeps the generated value's own type (numbers stay numbers, dates
    are already formatted as text); a value that does not fit the requested
    type is written as text instead of failing the whole run.
    """
    if is_missing(value):
        # Every form of a missing value becomes JSON null.
        return None
    if hasattr(value, "item"):
        # numpy scalars (int64, bool_, float64) are not JSON-serializable.
        value = value.item()
    if value_type == "string":
        return str(value)
    if value_type == "boolean":
        if isinstance(value, bool):
            return value
        return str(value).strip().lower() in ("true", "1", "yes", "ja", "wahr")
    if value_type in ("number", "integer"):
        try:
            number = float(str(value).replace(",", ".")) if not isinstance(value, (int, float)) else float(value)
        except (TypeError, ValueError):
            return str(value)
        return int(number) if value_type == "integer" else number
    return value


def json_node_value(node, row, omit_nulls=False):
    """
    Builds the JSON value of one structure node for one record (recursive).
    With `omit_nulls` an object leaves out the properties that have no value,
    instead of writing them as `null`.
    """
    kind = node.get("kind")
    if kind == "object":
        result = {}
        for index, child in enumerate(node.get("children") or []):
            value = json_node_value(child, row, omit_nulls)
            if omit_nulls and value is None:
                continue
            result[sanitize_json_key(child, index)] = value
        return result
    if kind == "array":
        # An array node writes one entry per child — the child names are
        # irrelevant there, only their values and order. An entry without a
        # value stays as null even with `omit_nulls`: dropping it would move
        # every entry behind it to another position.
        return [json_node_value(child, row, omit_nulls) for child in (node.get("children") or [])]
    if kind == "children":
        # The records of another table that point at this one: one object per
        # child record, in the child table's order (see Runner.attach_children,
        # which put them into the row). A record without children gets an
        # empty list, not null: "no positions" is a list without entries.
        shape = {"kind": "object", "children": node.get(CHILD_NODES) or []}
        return [json_node_value(shape, child_row, omit_nulls) for child_row in row.get(node.get(CHILD_SLOT)) or []]
    return json_scalar(node_source_value(node, row), node.get("value_type") or "auto")


def sanitize_json_key(node, index):
    """Property name of a JSON node — never empty, so no record loses a field."""
    return str(node.get("name") or "").strip() or f"field_{index + 1}"


def xml_text(value):
    """Renders one mapped value as XML text (missing values become an empty element)."""
    if is_missing(value):
        return ""
    if hasattr(value, "item"):
        value = value.item()
    if isinstance(value, bool):
        return "true" if value else "false"
    return str(value)


def fixed_text(value, decimal="."):
    """Renders one value as the text that goes into a fixed-length field."""
    if is_missing(value):
        return ""
    if hasattr(value, "item"):
        value = value.item()
    if isinstance(value, bool):
        return "true" if value else "false"
    text = str(value)
    if decimal and decimal != "." and isinstance(value, float):
        text = text.replace(".", decimal)
    return text


def pad_fixed(text, field, truncate):
    """
    Pads (or cuts) one value to its field width. An over-long value is cut by
    default: leaving it would push every following field out of position, which
    is exactly what a fixed-length reader cannot cope with.
    """
    width = max(0, int(field.get("width") or 0))
    if width == 0:
        return ""
    pad = (str(field.get("pad") or " ") or " ")[0]
    if len(text) > width and truncate:
        # Right-aligned fields (typically numbers) keep their LAST characters —
        # cutting the low-order digits off a number would be far worse.
        text = text[-width:] if field.get("align") == "right" else text[:width]
    if field.get("align") == "right":
        return text.rjust(width, pad)
    return text.ljust(width, pad)


def xml_value_element(name, value, pad, newline, nulls):
    """
    One element holding a single value. A missing value is written the way the
    table's `null_handling` says: as an empty element ("empty", what a value of
    an empty string gives too), not at all ("omit"), or marked with
    `xsi:nil="true"` ("nil" — the document element declares the namespace).
    """
    if is_missing(value):
        if nulls == "omit":
            return []
        if nulls == "nil":
            return [f'{pad}<{name} xsi:nil="true" />{newline}']
    return [f"{pad}<{name}>{xml_escape(xml_text(value))}</{name}>{newline}"]


def xml_render_node(node, row, depth, step, newline, index=0, nulls="empty"):
    """Renders ONE structure node (object/array/value) of one record as XML text parts."""
    name = sanitize_xml_name(node.get("name") or f"field_{index + 1}")
    kind = node.get("kind")
    if kind == "object":
        return xml_element(name, node.get("children") or [], row, depth, step, newline, nulls)
    if kind == "array":
        # A repeating element: every child produces ONE element named after the
        # ARRAY node, not after the child. The child names are irrelevant here —
        # exactly as in JSON, where array entries are unnamed:
        #
        #   Tags [array]        ->  <Tags>gross</Tags>
        #     … [value]             <Tags>webshop</Tags>
        #     … [value]
        parts = []
        for child in node.get("children") or []:
            child_kind = child.get("kind")
            if child_kind == "object":
                # An object entry contributes its own children inside the
                # repeated element.
                parts.extend(xml_element(name, child.get("children") or [], row, depth, step, newline, nulls))
            elif child_kind in ("array", "children"):
                # A nested list keeps its own name (that is what it is for), and
                # so do the records of a child table.
                parts.extend(xml_render_node(child, row, depth, step, newline, nulls=nulls))
            else:
                parts.extend(xml_value_element(name, node_source_value(child, row), step * depth, newline, nulls))
        return parts
    if kind == "children":
        # The records of another table that point at this one: one element per
        # child record, named after the node (see Runner.attach_children).
        parts = []
        for child_row in row.get(node.get(CHILD_SLOT)) or []:
            parts.extend(xml_element(name, node.get(CHILD_NODES) or [], child_row, depth, step, newline, nulls))
        return parts
    return xml_value_element(name, node_source_value(node, row), step * depth, newline, nulls)


def xml_element(name, children, row, depth, step, newline, nulls="empty"):
    """
    Renders one XML element with its children for one record: `attribute`
    children become attributes of this element, everything else a nested node.
    Returns the text parts in order (joined by the caller).
    """
    pad = step * depth
    attributes = ""
    inner = []
    for index, child in enumerate(children or []):
        if child.get("kind") == "attribute":
            value = node_source_value(child, row)
            if nulls != "empty" and is_missing(value):
                # An attribute cannot say "nil" — without a value it is left out.
                continue
            attr_name = sanitize_xml_name(child.get("name") or f"attr_{index + 1}")
            attributes += f" {attr_name}={xml_quoteattr(xml_text(value))}"
        else:
            inner.extend(xml_render_node(child, row, depth + 1, step, newline, index, nulls))

    if not inner:
        return [f"{pad}<{name}{attributes} />{newline}"]
    return [f"{pad}<{name}{attributes}>{newline}", *inner, f"{pad}</{name}>{newline}"]


class Runner:
    """Executes one plan: ordering, generation and writing of all tables."""

    def __init__(self, plan, temp_root=None, store=None):
        """
        `store` is where finished tables are kept; without one it is chosen by
        what is installed (see open_store). The notebook kernel hands one in:
        a test run of a single cell needs no database on disk.
        """
        self.plan = plan
        self.tables = {t["label"]: t for t in plan["tables"]}
        self.lookups = {l["name"]: l for l in plan.get("lookups", [])}
        self.custom = {}
        for defn in plan.get("custom_generators", []):
            self.custom[defn["name"]] = defn
        # Custom file generators (.filegen) — keyed by their logical name, as a
        # table's `format = "custom:<name>"` refers to them.
        self.file_generators = {}
        for defn in plan.get("file_generators", []):
            self.file_generators[defn["name"]] = defn
        # Set operations (.tdset): computed from the generated tables once all
        # of them exist, and written like a table (see run_sets).
        self.sets = list(plan.get("sets") or [])
        # Values of the table CURRENTLY being generated: {label -> {column ->
        # pd.Series}}. Finished tables move into the store (see values()), so
        # this never holds more than one table at a time.
        self.data = {}
        # The seed all random streams of this run derive from. A plan without
        # one gets a fresh seed per run — it is reported with the start event,
        # so that any run can be repeated afterwards by entering it in the
        # project.
        seed = plan.get("seed")
        self.seed_fixed = seed is not None
        self.seed = int(seed) if seed is not None else secrets.randbits(32)
        # "Today" for generated values (the default date generators count back
        # from it): the plan's reference date, or the moment of the run.
        self.reference = parse_reference_date(plan.get("reference_date")) or RUN_DT
        self.rng = self.stream(STREAM_TABLE, "")
        self.store = store if store is not None else open_store(temp_root)
        # label -> row count
        self.row_counts = {}
        # (table_label, list_name) -> the lookup list row indices drawn per
        # record: this way every column drawing from the same list reads the
        # same row — across FK-related tables as well (see lookup_indices).
        self.lookup_row_indices = {}
        # (table_label, list_name) of the lists whose rows the table being
        # generated may use only once each (see run_table).
        self.unique_lookups = set()
        # Columns of the table being generated that must hold distinct values on their own.
        self.unique_columns = set()
        # Columns of the table being generated whose empty values are already set.
        self.nulled = set()
        # (foreign key column of the table being generated, relationship) ->
        # what it can point at there, for the ones with conditions (see
        # fk_candidates).
        self.fk_parent_cache = {}
        # The relationship every record of the table being generated belongs
        # to, by position (see relation_groups) — None for a table that has
        # fewer than two: there is nothing to tell apart.
        self.row_relation = None
        # The records relationships of other tables have created in the table
        # being generated (see plan_additional), each group with the positions
        # of its records, and the lookup lists whose rows are settled for them.
        self.additional = []
        self.pinned_lookups = set()
        # label -> the records relationships of other tables are missing in a
        # table, as counted once it was generated (see fill_missing): what
        # plan_additional reads when the table is generated again.
        self.missing = {}
        # label -> names of the columns generated only once later tables exist
        # (see late_columns), and label -> what finish_table needs to add them.
        self._late_columns = {}
        self.unfinished = {}
        # label -> what the load script needs to know about a table written as
        # SQL (see write_sql), in the order the tables were written.
        self.sql_tables = {}
        # list_name -> {"values": {column: [...]}, "weights": [...]} — the
        # column values/parsed weights extracted once per list, instead of
        # rebuilding them for every column that draws from the list.
        self._lookup_cache = {}

    def stream(self, kind, *names):
        """
        A random stream of its own for one table, column or lookup draw, derived
        from the run's seed and the given names.

        Every part of the run draws from a stream that depends on nothing but
        the seed and its own identity — not on what was generated before it. So
        the same seed repeats the same data, and adding a table or a column to a
        project leaves the values of all the others as they were. The names are
        hashed with crc32 rather than hash(): Python salts that one per process.
        """
        words = [zlib.crc32(str(name).encode("utf-8")) for name in names]
        return np.random.default_rng([self.seed, kind, *words])

    def seeded_faker(self, locale):
        """The Faker instance of a locale, restarted from the current column's stream."""
        faker = get_faker(locale)
        faker.seed_instance(int(self.rng.integers(0, 2**32)))
        return faker

    def values(self, label, column):
        """
        Values of one column of any table of the run: from the table currently
        being generated if it is that one, otherwise from the store. `None` when
        the table or column is not available (yet) — callers turn that into a
        message naming the reference.
        """
        current = self.data.get(label)
        if current is not None and column in current:
            return current[column]
        return self.store.column(label, column)

    def own_dependencies(self, table, column):
        """Names of the columns of its own table a column reads: they have to be there first."""
        deps = set((column.get("generator") or {}).get("own_column_refs", []))
        # A reference to the table itself reads the keys of its own
        # records: the key column has to be there first.
        if self.is_self_reference(table, column):
            if column.get("fk_column") != column["name"]:
                deps.add(column["fk_column"])
            # ...and so do the columns the conditions of the relationships look at.
            deps.update(
                condition.get("column")
                for relation in range(len(self.relations(table)))
                for condition in self.relation_conditions(table, column, relation)
                if condition.get("column") and condition.get("column") != column["name"]
            )
        return deps

    def late_columns(self, table):
        """
        Names of the columns of a table that are generated only once the
        tables they read exist — AFTER the table itself: the foreign keys
        marked as filled in afterwards (see Column.fkDeferred in
        src/table/model.ts) and every column that reads one of them. This is
        what lets two tables reference each other: one of the two foreign keys
        waits (see finish_table).
        """
        label = table["label"]
        late = self._late_columns.get(label)
        if late is None:
            late = {
                c["name"]
                for c in table["columns"]
                if c.get("fk") and c.get("fk_deferred") and not self.is_self_reference(table, c)
            }
            grown = bool(late)
            while grown:
                grown = False
                for column in table["columns"]:
                    if column["name"] not in late and self.own_dependencies(table, column) & late:
                        late.add(column["name"])
                        grown = True
            self._late_columns[label] = late
        return late

    def table_dependencies(self, table, late=False):
        """
        Labels of the tables (in the plan) this table depends on: the ones that
        have to be generated before it — or, with `late`, the ones only its
        late columns read (see late_columns), which may as well come after it.
        """
        names = self.late_columns(table)
        deps = set()
        for column in table["columns"]:
            if (column["name"] in names) != late:
                continue
            if column.get("fk") and column.get("fk_table") in self.tables and column["fk_table"] != table["label"]:
                deps.add(column["fk_table"])
            generator = column.get("generator")
            if generator:
                for ref in generator.get("table_refs", []):
                    if ref in self.tables and ref != table["label"]:
                        deps.add(ref)
        return deps

    def sorted_tables(self):
        """Topological sort of the tables; aborts with a clear message on cycles."""
        remaining = dict(self.tables)
        ordered = []
        while remaining:
            ready = [t for t in remaining.values() if not (self.table_dependencies(t) & set(remaining))]
            if not ready:
                fail(
                    "Circular dependency between tables: " + ", ".join(sorted(remaining))
                    + " — where two tables reference each other, mark one of the two foreign keys as filled in afterwards"
                )
            # Depth first: of the tables that are ready, prefer one that depends
            # on what was just generated, so a whole FK chain is finished before
            # the next is started. A parent can then be released early instead of
            # being held while every other chain is worked on in parallel.
            recent = ordered[-1]["label"] if ordered else None
            ready.sort(key=lambda t: (0 if recent in self.table_dependencies(t) else 1, t["label"]))
            table = ready[0]
            ordered.append(table)
            del remaining[table["label"]]
        return ordered

    def reachable_tables(self, table):
        """
        Every table this one can still read: its direct dependencies plus — since
        ctx.related walks FK chains — everything reachable from those.
        """
        seen = set()
        stack = list(self.readable_tables(table))
        while stack:
            label = stack.pop()
            if label in seen:
                continue
            seen.add(label)
            following = self.tables.get(label)
            if following is not None:
                stack.extend(self.readable_tables(following))
        return seen

    def readable_tables(self, table):
        """Every table a table reads directly, whether before it is generated or for its late columns."""
        return self.table_dependencies(table) | self.table_dependencies(table, late=True)

    def release_unneeded(self, ordered, index, needed=()):
        """
        Frees the values of every table that no table still to come can read —
        and that no file still to be written nests (`needed`). Only the
        in-memory store holds anything worth freeing; the DuckDB store keeps
        its tables on disk anyway.
        """
        keep = set(needed)
        for later in ordered[index + 1:]:
            keep.add(later["label"])
            keep |= self.reachable_tables(later)
        self.store.release(keep)

    def sorted_columns(self, table, late=False):
        """
        Column order within a table: the driving FK column is produced during
        row construction already; then column by column, combine columns only
        after the columns they reference, and custom generators last (their code
        can reach everything generated so far via ctx.column(...)).

        The columns that wait for later tables (see late_columns) are left out
        — `late` asks for exactly those instead, in the order among themselves.
        """
        names = self.late_columns(table)
        columns = [
            c for c in table["columns"]
            if c["name"] != table.get("driving_fk_column") and (c["name"] in names) == late
        ]

        remaining = {c["name"]: c for c in columns}
        # The declared column order as an index map, built once (calling
        # list.index per sort key would be quadratic).
        order_index = {c["name"]: i for i, c in enumerate(table["columns"])}
        ordered = []
        # First everything without own dependencies and without custom code,
        # then the rest.
        while remaining:
            ready = [
                c for c in remaining.values()
                if not (self.own_dependencies(table, c) & set(remaining))
            ]
            if not ready:
                fail(
                    f'Table {table["label"]}: circular column dependency between '
                    + ", ".join(sorted(remaining))
                )
            ready.sort(key=lambda c: (1 if (c.get("generator") or {}).get("id", "").startswith("custom:") else 0,
                                      order_index.get(c["name"], 0)))
            column = ready[0]
            ordered.append(column)
            del remaining[column["name"]]
        return ordered

    def lookup_column(self, name, column):
        """Values and weights of one lookup list column (cached per list)."""
        lookup = self.lookups.get(name)
        if lookup is None:
            raise RuntimeError(f'Lookup list "{name}" was not found')
        if column not in lookup["columns"]:
            raise RuntimeError(f'Lookup list "{name}" has no column "{column}"')
        # Build column values and weights only once per list — every further
        # column drawing from the same list reads the cache.
        cache = self._lookup_cache.setdefault(name, {"values": {}, "weights": None})
        if column not in cache["values"]:
            index = lookup["columns"].index(column)
            cache["values"][column] = [
                row["values"][index] if index < len(row["values"]) else "" for row in lookup["rows"]
            ]
        if cache["weights"] is None:
            weights = []
            for row in lookup["rows"]:
                raw = str(row.get("weight", "")).strip().replace(",", ".")
                try:
                    weights.append(max(0.0, float(raw)))
                except ValueError:
                    weights.append(0.0)
            cache["weights"] = weights
        return cache["values"][column], cache["weights"]

    def lookup_indices(self, table, name, n):
        """
        The lookup list row indices drawn for a table — ONE row per record,
        read jointly by every column of the same list (e.g. code "DE" and
        currency "EUR" from the same row):

        1. If this table already has indices for the list (another column drew
           first), they are reused.
        2. Otherwise: if a table referenced via FK has indices for the list,
           they are taken over row-accurately (a join over the FK column) — so
           related records read the same list row across table boundaries.
        3. Otherwise a fresh weighted draw is made.
        """
        key = (table["label"], name)
        if key in self.lookup_row_indices:
            return self.lookup_row_indices[key]

        lookup = self.lookups.get(name)
        if lookup is None:
            raise RuntimeError(f'Lookup list "{name}" was not found')
        count = len(lookup["rows"])

        def drawn():
            """A fresh weighted draw for every record of this table."""
            if count == 0:
                return np.zeros(0, dtype=np.int64) if n == 0 else np.full(n, -1, dtype=np.int64)
            _values, weights = self.lookup_column(name, lookup["columns"][0]) if lookup["columns"] else ([], [])
            total = sum(weights)
            p = [w / total for w in weights] if total > 0 else None
            # A stream of its own per table and list: which column happens to
            # ask for the row first then makes no difference to what is drawn.
            stream = self.stream(STREAM_LOOKUP, table["label"], name)
            if key in self.unique_lookups:
                # A column that has to be unique reads this list: every row is
                # handed out at most once (rows of weight 0 not at all).
                available = sum(1 for w in weights if w > 0) if total > 0 else count
                if n > available:
                    raise RuntimeError(
                        f'Table {table["label"]}: {n} records need distinct rows of lookup list "{name}", '
                        f"which has only {available} to draw from"
                    )
                return stream.choice(count, size=n, replace=False, p=p)
            return stream.choice(count, size=n, p=p)

        for column in table["columns"]:
            if not column.get("fk") or not column.get("fk_table") or column["fk_table"] == table["label"]:
                # (A reference to the table itself has nothing to inherit from:
                # the rows it would take over are the ones being drawn here.)
                continue
            parent_indices = self.lookup_row_indices.get((column["fk_table"], name))
            own_fk = self.values(table["label"], column["name"])
            parent_keys = self.values(column["fk_table"], column["fk_column"])
            if parent_indices is None or own_fk is None or parent_keys is None:
                continue
            mapped = parent_values(pd.Series(own_fk).reset_index(drop=True), parent_indices, parent_keys)
            orphans = mapped.isna().to_numpy()
            if orphans.all() and n > 0:
                # Not one record points at a parent — nothing to take over here.
                continue
            # A record without a parent (a foreign key left empty) has no row to
            # inherit: it draws one of its own, the others keep their parent's.
            indices = mapped.where(~orphans, -1).to_numpy(dtype=np.int64)
            if orphans.any():
                indices = np.where(orphans, drawn(), indices)
            self.lookup_row_indices[key] = indices
            return indices

        indices = drawn()
        self.lookup_row_indices[key] = indices
        return indices

    def resolve_param_template(self, table, column, template, n):
        """
        Resolves the `{column}` placeholders of one parameter value into one
        string per record, from the already generated columns of this table
        (the referenced columns are generated first — see requiredRefs in
        src/generator/base.ts and sorted_columns).

        This is also exactly what the built-in combine generator does: its
        whole output is a resolved template.
        """
        data = self.data[table["label"]]
        pieces = []
        for part in PARAM_TEMPLATE_RE.split(template):
            if not part:
                continue
            if part.startswith("{") and part.endswith("}"):
                ref = part[1:-1].strip()
                if ref not in data:
                    raise RuntimeError(
                        f'Column {table["label"]}.{column["name"]}: "{{{ref}}}" references '
                        f'"{ref}", which is not a column of this table (or is not generated yet)'
                    )
                values = pd.Series(data[ref]).reset_index(drop=True)
                # A missing value contributes nothing — not the text "nan".
                pieces.append(values.astype(str).where(values.notna().to_numpy(), ""))
            else:
                pieces.append(pd.Series([part] * n, dtype=object))
        if not pieces:
            return pd.Series([""] * n, dtype=object)
        if len(pieces) == 1:
            return pieces[0]
        # Concatenate all parts in ONE pass, instead of repeatedly creating
        # intermediate series pairwise.
        return pieces[0].str.cat(pieces[1:])

    def generate_column(self, table, column, n):
        """
        Produces the `n` values of one column using its configured generator.

        A parameter value may contain `{column}` placeholders naming other
        columns of the same table (e.g. locale `de_{country}`, or max
        `{credit_limit}`) — the parameter then holds one value per record
        rather than one fixed value. Such a column is generated GROUP BY the
        resolved parameter values: the generator is called once per distinct
        combination, each time with ordinary scalar parameters, and the results
        are scattered back to their rows. That way EVERY generator — built-in
        and custom alike — supports per-record parameters without knowing
        anything about them.
        """
        generator = column.get("generator") or {}
        params = generator.get("params", {})
        # The combine generator resolves its template itself, vectorized over
        # all records at once; grouping it would be pure overhead.
        templated = (
            {}
            if generator.get("id", "") == "combine"
            else {
                name: value
                for name, value in params.items()
                if isinstance(value, str) and PARAM_TEMPLATE_RE.search(value)
            }
        )
        if not templated:
            return self.generate_column_values(table, column, n, params)
        if n == 0:
            # An empty table has nothing to group by — and the raw parameters
            # still hold the placeholders, which no generator could parse
            # ("{obergrenze}" is not a number).
            return pd.Series([], dtype=object)

        resolved = pd.DataFrame(
            {name: self.resolve_param_template(table, column, value, n) for name, value in templated.items()}
        )
        # .indices maps each distinct combination to the POSITIONS of its rows —
        # exactly what is needed to scatter the results back.
        groups = resolved.groupby(list(resolved.columns), sort=False).indices
        if len(groups) > PARAM_GROUP_WARN:
            emit(
                "log",
                table=table["label"],
                message=(
                    f'Column {column["name"]}: {len(groups)} distinct values of '
                    f'{", ".join(sorted(templated))} — the generator runs once per combination. '
                    "Reference a column with fewer distinct values to speed this up."
                ),
            )
        pieces = []
        for key, positions in groups.items():
            # With a single grouping column pandas hands out the bare value.
            values = key if isinstance(key, tuple) else (key,)
            group_params = dict(params)
            group_params.update(zip(resolved.columns, values))
            part = pd.Series(
                self.generate_column_values(table, column, len(positions), group_params, rows=positions)
            ).reset_index(drop=True)
            pieces.append(pd.Series(part.to_numpy(), index=positions))
        return pd.concat(pieces).sort_index().reset_index(drop=True)

    def generate_column_values(self, table, column, n, params, rows=None):
        """
        One generator call: the values for `n` records with the given (scalar)
        parameters. `rows` holds the positions of those records within the
        table when the caller is generating one group of a templated parameter
        (see generate_column) — custom generator code then sees exactly these
        records through `ctx` (see Context._slice).
        """
        gen_id = (column.get("generator") or {}).get("id", "")

        if gen_id == "default":
            # The explicitly chosen per-data-type default — identical to a
            # column without any generator at all.
            return self.default_by_type(table, column, n)

        if gen_id == "foreign-key" or (column.get("fk") and not gen_id):
            if self.is_self_reference(table, column):
                return self.self_reference(table, column, n, params)
            groups = self.relation_groups(table, column, n, rows)
            if len(groups) == 1 and groups[0][1] is None:
                # Only records that have a key — and meet the conditions the
                # relationship has for the foreign key, if any — can be pointed at.
                parents = self.fk_parents(table, column, groups[0][0])
                if len(parents) == 0:
                    # Nothing to point at — the parent has no records (or none with
                    # a key, or none that meets the conditions), so every reference
                    # stays empty.
                    return pd.Series([None] * n, dtype=object)
                # Picked by position, which keeps the parent's type (a nullable
                # integer key stays one instead of turning into floats).
                picked = parents.iloc[self.rng.integers(0, len(parents), size=n)].reset_index(drop=True)
                # A foreign key is left empty right here rather than at the end of
                # the table (see run_table): a record without a parent must not get
                # that parent's values through ctx.related or an inherited list row.
                self.nulled.add(column["name"])
                return null_out(picked, self.null_mask(table["label"], column["name"], n, self.null_share(table, column)))
            # Several relationships: every record draws among the records its
            # own one lets the foreign key point at. Kept as positions in the
            # referenced column until the end, which keeps that column's type.
            keys, _everything = self.fk_candidates(table, column, None)
            chosen = np.full(n, -1, dtype=np.int64)
            for relation, positions in groups:
                _keys, candidates = self.fk_candidates(table, column, relation)
                if len(candidates) > 0:
                    chosen[positions] = candidates[self.rng.integers(0, len(candidates), size=len(positions))]
            self.nulled.add(column["name"])
            if len(keys) == 0:
                return pd.Series([None] * n, dtype=object)
            picked = keys.iloc[np.where(chosen >= 0, chosen, 0)].reset_index(drop=True)
            empty = self.null_mask(table["label"], column["name"], n, self.null_share(table, column))
            # A record whose relationship finds nothing to point at stays without a parent.
            return null_out(picked, empty | (chosen < 0))

        if gen_id == "random-int":
            low = int(params.get("min", "0"))
            high = int(params.get("max", "100"))
            return pd.Series(self.rng.integers(low, high + 1, size=n))

        if gen_id == "random-float":
            low = float(str(params.get("min", "0")).replace(",", "."))
            high = float(str(params.get("max", "1")).replace(",", "."))
            decimals = int(params.get("decimals", "2") or "2")
            return pd.Series(np.round(self.rng.uniform(low, high, size=n), decimals))

        if gen_id == "faker":
            provider = params.get("provider", "word")
            faker = self.seeded_faker(params.get("locale", "en_US"))
            method = getattr(faker, provider, None)
            if method is None:
                raise RuntimeError(
                    f'Column {table["label"]}.{column["name"]}: unknown Faker provider "{provider}"'
                )
            return pd.Series([method() for _ in range(n)], dtype=object)

        if gen_id == "lookup":
            # ONE list row is drawn per record (see lookup_indices) — every
            # column of the same list, including in FK-related tables, reads
            # that same row.
            list_name = params.get("list", "")
            values, _weights = self.lookup_column(list_name, params.get("column", ""))
            if not values:
                return pd.Series([""] * n, dtype=object)
            indices = self.lookup_indices(table, list_name, n)
            arr = np.array(values, dtype=object)
            return pd.Series(arr[np.clip(indices, 0, len(arr) - 1)])

        if gen_id == "combine":
            return self.resolve_param_template(table, column, params.get("template", ""), n)

        if gen_id.startswith("custom:"):
            name = gen_id[len("custom:"):]
            defn = self.custom.get(name)
            if defn is None:
                raise RuntimeError(
                    f'Column {table["label"]}.{column["name"]}: custom generator "{name}" was not found'
                )
            if "functions" not in defn:
                defn["functions"] = build_custom_functions(defn)
            generate, parse_params = defn["functions"]
            if n == 0:
                # A table without records — its referenced table has none, or
                # none that meets the conditions of the foreign key — has
                # nothing to compute. The code is not run for it: it would be
                # handed empty columns of no particular type, which code
                # written for values rarely copes with.
                return pd.Series([], dtype=object)
            # Custom code may draw from numpy's or Python's global generators
            # instead of ctx.rng — they are restarted from this column's stream,
            # so that such code repeats itself with the same seed as well.
            np.random.seed(int(self.rng.integers(0, 2**32)))
            random.seed(int(self.rng.integers(0, 2**32)))
            ctx = Context(self, table, rows)
            parsed = parse_params(dict(params))
            series = generate(parsed, n, ctx)
            series = pd.Series(series).reset_index(drop=True)
            if len(series) != n:
                raise RuntimeError(
                    f'Custom generator "{name}" returned {len(series)} values, expected {n}'
                )
            return series

        handler = BUILTIN_GENERATORS.get(gen_id)
        if handler is not None:
            return handler(self, table, column, n, params, rows)

        # No (known) generator configured -> a sensible default per data type.
        return self.default_by_type(table, column, n)

    # --- The built-in generators with parameters of their own -----------------
    # Each takes (table, column, n, params, rows) like generate_column_values and
    # is entered in BUILTIN_GENERATORS below the class. Their definitions for the
    # table editor live in src/generator/builtins/, one file each.

    def where(self, table, column):
        """How an error message names a column."""
        return f'Column {table["label"]}.{column["name"]}'

    def number_param(self, table, column, params, name, default=None, whole=False):
        """
        A numeric parameter as a number — with a message that names the column
        and the parameter instead of Python's own about a failed conversion.
        """
        raw = str(params.get(name, "") or "").strip()
        if raw == "":
            if default is None:
                raise RuntimeError(f'{self.where(table, column)}: parameter "{name}" has no value')
            return default
        try:
            return int(raw) if whole else float(raw.replace(",", "."))
        except ValueError:
            kind = "a whole number" if whole else "a number"
            raise RuntimeError(f'{self.where(table, column)}: parameter "{name}" is not {kind} ("{raw}")') from None

    def own_values(self, table, column, name, rows):
        """
        The values of another column of the same table, for the records this
        call produces (see `rows` in generate_column_values).
        """
        data = self.data[table["label"]]
        if name not in data:
            raise RuntimeError(
                f'{self.where(table, column)}: column "{name}" does not exist in this table (or is not generated yet)'
            )
        values = pd.Series(data[name]).reset_index(drop=True)
        return values if rows is None else values.iloc[rows].reset_index(drop=True)

    def resolve_moment(self, table, column, raw):
        """
        A bound of a date range as a timestamp: a fixed date ("2026-01-31",
        "2026-01-31T14:30"), or `today`/`now` with an optional shift
        ("today-90d") — relative to the run's reference date.
        """
        text = str(raw or "").strip()
        match = RELATIVE_MOMENT_RE.match(text)
        if match:
            moment = pd.Timestamp(self.reference).floor("s")
            if match.group(1).lower() == "today":
                moment = moment.normalize()
            if match.group(2):
                amount = int(match.group(3)) * (1 if match.group(2) == "+" else -1)
                unit = {"d": "days", "w": "weeks", "m": "months", "y": "years", "h": "hours"}[match.group(4).lower()]
                moment = moment + pd.DateOffset(**{unit: amount})
            return moment
        try:
            moment = pd.Timestamp(text)
        except (ValueError, TypeError):
            moment = pd.NaT
        if text == "" or pd.isna(moment):
            raise RuntimeError(
                f'{self.where(table, column)}: "{text}" is not a date (use e.g. "2026-01-31" or "today-90d")'
            )
        return moment

    def range_bounds(self, table, column, params):
        """Both bounds of a date range, checked to be in order."""
        low = self.resolve_moment(table, column, params.get("min"))
        high = self.resolve_moment(table, column, params.get("max"))
        if high < low:
            raise RuntimeError(f"{self.where(table, column)}: min ({low}) is after max ({high})")
        return low, high

    def gen_date_range(self, table, column, n, params, rows):
        """Uniformly distributed days between two dates, optionally Monday to Friday only."""
        low, high = (moment.normalize() for moment in self.range_bounds(table, column, params))
        if str(params.get("business_days", "")).strip().lower() == "true":
            first = np.datetime64(low.date())
            # busday_count leaves its end out, so the day after `high` is given.
            available = int(np.busday_count(first, np.datetime64(high.date()) + np.timedelta64(1, "D")))
            if available == 0:
                raise RuntimeError(f"{self.where(table, column)}: there is no business day from {low.date()} to {high.date()}")
            # The k-th business day on or after the first date.
            days = np.busday_offset(first, self.rng.integers(0, available, size=n), roll="forward")
            return pd.Series(pd.to_datetime(days))
        return pd.Series(low + pd.to_timedelta(self.rng.integers(0, (high - low).days + 1, size=n), unit="D"))

    def gen_datetime_range(self, table, column, n, params, rows):
        """Uniformly distributed moments (to the second) between two timestamps."""
        low, high = self.range_bounds(table, column, params)
        seconds = int((high - low).total_seconds())
        return pd.Series(low + pd.to_timedelta(self.rng.integers(0, seconds + 1, size=n), unit="s"))

    def gen_time_range(self, table, column, n, params, rows):
        """Uniformly distributed times of day (to the second) — as durations since midnight, like the default."""

        def seconds_of(name):
            text = str(params.get(name, "") or "").strip()
            match = re.fullmatch(r"([01]\d|2[0-3]):([0-5]\d)(?::([0-5]\d))?", text)
            if not match:
                raise RuntimeError(f'{self.where(table, column)}: "{text}" is not a time of day (use e.g. "08:30")')
            return int(match.group(1)) * 3600 + int(match.group(2)) * 60 + int(match.group(3) or 0)

        low, high = seconds_of("min"), seconds_of("max")
        if high < low:
            raise RuntimeError(f'{self.where(table, column)}: min is after max ({params.get("min")} > {params.get("max")})')
        return pd.Series(pd.to_timedelta(self.rng.integers(low, high + 1, size=n), unit="s"))

    def gen_date_offset(self, table, column, n, params, rows):
        """A date at a random distance from another date column of the same record."""
        base_name = str(params.get("base", "") or "").strip()
        base = pd.to_datetime(self.own_values(table, column, base_name, rows), errors="coerce")
        low = self.number_param(table, column, params, "min", whole=True)
        high = self.number_param(table, column, params, "max", whole=True)
        if high < low:
            raise RuntimeError(f"{self.where(table, column)}: min ({low}) is greater than max ({high})")
        unit = {"days": "D", "hours": "h", "minutes": "m"}.get(str(params.get("unit") or "days").strip().lower())
        if unit is None:
            raise RuntimeError(f'{self.where(table, column)}: unknown unit "{params.get("unit")}" (days, hours or minutes)')
        # A record without a base date keeps no date either (NaT + anything is NaT).
        return base + pd.to_timedelta(self.rng.integers(low, high + 1, size=n), unit=unit)

    def gen_sequence(self, table, column, n, params, rows):
        """A running number, optionally set into a pattern and restarting per value of another column."""
        start = self.number_param(table, column, params, "start", default=1, whole=True)
        step = self.number_param(table, column, params, "step", default=1, whole=True)
        restart_by = str(params.get("restart_by", "") or "").strip()
        if restart_by:
            keys = self.own_values(table, column, restart_by, rows)
            # The position of each record among those with the same key, in
            # record order — records without a key count among themselves.
            position = pd.Series(np.zeros(n)).groupby(keys, sort=False, dropna=False).cumcount().to_numpy()
        else:
            position = np.arange(n, dtype=np.int64)
        numbers = pd.Series(start + step * position)
        pattern = str(params.get("pattern", "") or "")
        if pattern == "":
            return numbers
        slot = re.search(r"#+", pattern)
        if slot is None:
            # A pattern without digits to fill: the number follows it.
            return pattern + numbers.astype(str)
        # Padded to the width of the run; a longer number is written in full.
        digits = numbers.astype(str).str.zfill(len(slot.group(0)))
        return pattern[: slot.start()] + digits + pattern[slot.end():]

    def gen_normal(self, table, column, n, params, rows):
        """Normally distributed numbers; values outside min/max are drawn again rather than piled onto the bound."""
        mean = self.number_param(table, column, params, "mean")
        deviation = self.number_param(table, column, params, "stddev")
        if deviation < 0:
            raise RuntimeError(f"{self.where(table, column)}: stddev must not be negative ({deviation})")
        low = self.number_param(table, column, params, "min", default=-np.inf)
        high = self.number_param(table, column, params, "max", default=np.inf)
        if high < low:
            raise RuntimeError(f"{self.where(table, column)}: min ({low}) is greater than max ({high})")
        values = self.rng.normal(mean, deviation, size=n)
        if np.isfinite(low) or np.isfinite(high):
            for _ in range(20):
                outside = (values < low) | (values > high)
                count = int(outside.sum())
                if count == 0:
                    break
                values[outside] = self.rng.normal(mean, deviation, size=count)
            # What is still outside after that (a range far from the mean) is
            # set onto the bound, so that the promise "none outside" holds.
            values = np.clip(values, low, high)
        whole = column.get("type") == "integer"
        decimals = self.number_param(table, column, params, "decimals", default=0 if whole else 2, whole=True)
        values = np.round(values, decimals)
        return pd.Series(values.astype(np.int64) if whole or decimals <= 0 else values)

    def gen_choice(self, table, column, n, params, rows):
        """One of a few fixed values per record, optionally weighted."""
        entries = split_list(params.get("values", ""))
        if not entries:
            raise RuntimeError(f'{self.where(table, column)}: parameter "values" holds no value')
        ctype = column.get("type", "string")
        try:
            values = [cast_text(entry, ctype) for entry in entries]
        except ValueError:
            raise RuntimeError(f"{self.where(table, column)}: a value in {entries} does not fit the data type {ctype}") from None
        probabilities = None
        weight_texts = split_list(params.get("weights", ""))
        if weight_texts:
            try:
                weights = [float(text.replace(",", ".")) for text in weight_texts]
            except ValueError:
                raise RuntimeError(f"{self.where(table, column)}: the weights {weight_texts} are not all numbers") from None
            if len(weights) != len(values) or min(weights) < 0 or sum(weights) <= 0:
                raise RuntimeError(
                    f"{self.where(table, column)}: {len(values)} values need {len(values)} weights, none negative "
                    f"and not all zero (got {weight_texts})"
                )
            probabilities = [weight / sum(weights) for weight in weights]
        picked = self.rng.choice(len(values), size=n, p=probabilities)
        dtype = object if ctype not in ("integer", "float", "decimal", "boolean") else None
        return pd.Series(np.array(values, dtype=dtype)[picked])

    def gen_constant(self, table, column, n, params, rows):
        """The same value in every record, as the data type of the column."""
        text = str(params.get("value", "") or "")
        ctype = column.get("type", "string")
        try:
            value = cast_text(text, ctype)
        except ValueError:
            raise RuntimeError(f'{self.where(table, column)}: "{text}" does not fit the data type {ctype}') from None
        return pd.Series([value] * n, dtype=object if isinstance(value, str) else None)

    def gen_pattern(self, table, column, n, params, rows):
        """Random text of a fixed shape: # digit, ? letter, * either; a backslash writes the next character as it is."""
        mask = str(params.get("mask", "") or "")
        text = pd.Series([""] * n, dtype=object)
        literal = ""
        index = 0
        while index < len(mask):
            char = mask[index]
            if char == "\\" and index + 1 < len(mask):
                literal += mask[index + 1]
                index += 2
                continue
            alphabet = PATTERN_SLOTS.get(char)
            if alphabet is None:
                literal += char
            else:
                # One draw per slot for all records at once.
                drawn = np.array(list(alphabet), dtype=object)[self.rng.integers(0, len(alphabet), size=n)]
                text = text + literal + pd.Series(drawn, dtype=object)
                literal = ""
            index += 1
        return text + literal

    def gen_related(self, table, column, n, params, rows):
        """The value of a column of the record a foreign key points at — the join ctx.related does."""
        fk = str(params.get("fk", "") or "").strip()
        target = str(params.get("column", "") or "").strip()
        try:
            return Context(self, table, rows).related(fk, target)
        except RuntimeError as err:
            raise RuntimeError(f"{self.where(table, column)}: {err}") from None

    def default_by_type(self, table, column, n):
        """Default values per data type — also used for columns without a generator."""
        ctype = column.get("type", "string")
        name = column.get("name", "value")
        if ctype == "integer":
            # A running number — unique out of the box when used as a PK.
            return pd.Series(np.arange(1, n + 1, dtype=np.int64))
        if ctype in ("float", "decimal"):
            return pd.Series(np.round(self.rng.uniform(0, 1000, size=n), 2))
        if ctype == "boolean":
            return pd.Series(self.rng.integers(0, 2, size=n).astype(bool))
        if ctype == "uuid":
            # Vectorized UUID4 from random bytes (much faster than uuid.uuid4
            # per row). The complete buffer is hex-encoded in ONE C call
            # (instead of a Python callback per row, as apply_along_axis would
            # do) and then split into 32-character chunks.
            b = self.rng.integers(0, 256, size=(n, 16), dtype=np.uint8)
            b[:, 6] = (b[:, 6] & 0x0F) | 0x40
            b[:, 8] = (b[:, 8] & 0x3F) | 0x80
            full = b.tobytes().hex()
            return pd.Series(
                [
                    f"{full[i:i + 8]}-{full[i + 8:i + 12]}-{full[i + 12:i + 16]}-{full[i + 16:i + 20]}-{full[i + 20:i + 32]}"
                    for i in range(0, 32 * n, 32)
                ],
                dtype=object,
            )
        if ctype == "date":
            start = self.reference - timedelta(days=365)
            offsets = self.rng.integers(0, 365, size=n)
            base = pd.Timestamp(start.date())
            return pd.Series(base + pd.to_timedelta(offsets, unit="D")).dt.normalize()
        if ctype == "datetime":
            seconds = self.rng.integers(0, 365 * 24 * 3600, size=n)
            base = pd.Timestamp(self.reference) - pd.Timedelta(days=365)
            return pd.Series(base + pd.to_timedelta(seconds, unit="s"))
        if ctype == "time":
            seconds = self.rng.integers(0, 24 * 3600, size=n)
            return pd.Series(pd.to_timedelta(seconds, unit="s"))
        if ctype == "email":
            nums = np.arange(1, n + 1)
            return pd.Series([f"user{i}@example.com" for i in nums], dtype=object)
        if ctype == "json":
            return pd.Series(["{}"] * n, dtype=object)
        # string / text / anything unknown
        return pd.Series([f"{name}_{i}" for i in range(1, n + 1)], dtype=object)

    def null_share(self, table, column):
        """
        Share (0..100) of a column's values that are left empty. Never for a
        primary key, and never for the foreign key that decides the table's
        rows: every row exists BECAUSE of the parent it names there.
        """
        if column.get("pk") or column.get("name") == table.get("driving_fk_column"):
            return 0.0
        try:
            share = float(column.get("null_percent") or 0)
        except (TypeError, ValueError):
            return 0.0
        return min(100.0, max(0.0, share))

    @staticmethod
    def is_self_reference(table, column):
        """`True` for a foreign key column that points at the table it belongs to."""
        return bool(column.get("fk")) and bool(column.get("fk_table")) and column.get("fk_table") == table["label"]

    @staticmethod
    def relations(table):
        """The relationships of a table (see Relation in src/table/model.ts) — none for most."""
        return table.get("relations") or []

    def relation_conditions(self, table, column, relation):
        """
        The conditions relationship number `relation` of a table has for one
        of its foreign key columns: the records that column can point at in
        the records of that relationship. None where the relationship does not
        restrict the column — and for `None`, the table without relationships.
        """
        relations = self.relations(table)
        if relation is None or relation >= len(relations):
            return []
        for key in relations[relation].get("keys") or []:
            if key.get("column") == column["name"]:
                return key.get("conditions") or []
        return []

    def relation_name(self, table, relation):
        """How a message names a relationship: by its name, or by its position (from 1)."""
        return str(self.relations(table)[relation].get("name") or "").strip() or str(relation + 1)

    def in_relation(self, table, relation):
        """What a message adds to tell the relationships of a table apart — nothing while there is one at most."""
        if relation is None or len(self.relations(table)) < 2:
            return ""
        return f' (relationship "{self.relation_name(table, relation)}")'

    def relation_groups(self, table, column, n, rows=None):
        """
        The `n` values asked of a foreign key column, by the relationship their
        records belong to: pairs of a relationship and the positions of its
        values among the `n` — in the order of the relationships, and only
        those that have any. `rows` holds the positions of the records in the
        table where not all of them are asked for.

        One pair with the positions `None` says "all of them alike": a table
        without relationships (relationship `None`), a column none of them
        restricts (the same), or a single relationship.
        """
        count = len(self.relations(table))
        if count == 0 or n == 0 or not any(self.relation_conditions(table, column, r) for r in range(count)):
            return [(None, None)]
        if count == 1 or self.row_relation is None:
            return [(0, None)]
        relation_of = self.row_relation
        if rows is not None:
            relation_of = relation_of[np.asarray(rows, dtype=np.int64)]
        elif len(relation_of) != n:
            # Asked for some records without saying which: read as the first ones.
            relation_of = np.resize(relation_of, n)
        groups = [(relation, np.flatnonzero(relation_of == relation)) for relation in range(count)]
        groups = [(relation, positions) for relation, positions in groups if len(positions) > 0]
        if len(groups) == 1:
            return [(groups[0][0], None)]
        return groups

    def relation_shares(self, table, n):
        """
        `n` records shared out among the relationships of a table: by the
        shares they name (see Relation.share in src/table/model.ts) — weights,
        so "30 and 30" is half each, like "1 and 1" —, and evenly where they
        name none. Whole records by the largest remainder: every relationship
        gets its share rounded down, and what is left over goes to the ones
        that lost the most by that, the first ones before the others.
        """
        relations = self.relations(table)
        count = len(relations)
        weights = []
        for relation in relations:
            try:
                weights.append(max(float(relation.get("share")), 0.0))
            except (TypeError, ValueError):
                weights.append(None)
        if any(weight is None for weight in weights) or sum(weights) <= 0:
            weights = [1.0] * count
        total = sum(weights)
        exact = [n * weight / total for weight in weights]
        shares = [int(value + 1e-9) for value in exact]
        by_loss = sorted(range(count), key=lambda relation: (-(exact[relation] - shares[relation]), relation))
        for relation in by_loss[: n - sum(shares)]:
            shares[relation] += 1
        return shares

    def condition_operand(self, table, column, condition, kind, text):
        """
        The value a condition compares with, as the kind of value its column
        holds (see comparable_values) — with a message that names the foreign
        key and the condition for a text that is none of that kind.
        """
        subject = f'{self.where(table, column)}: the condition on "{condition.get("column")}"'
        if kind == "number":
            raw = text.replace(",", ".")
            try:
                # A whole number stays one: a key beyond 2^53 is no exact float.
                return int(raw) if re.fullmatch(r"[+-]?\d+", raw) else float(raw)
            except ValueError:
                raise RuntimeError(f'{subject} compares numbers, and "{text}" is none') from None
        if kind == "boolean":
            word = text.lower()
            if word not in TRUE_WORDS + FALSE_WORDS:
                raise RuntimeError(f'{subject} compares truth values, and "{text}" is none (use "true" or "false")')
            return word in TRUE_WORDS
        if kind == "moment":
            try:
                # A fixed date, or one relative to the reference date ("today-90d").
                return self.resolve_moment(table, column, text)
            except RuntimeError:
                raise RuntimeError(
                    f'{subject} compares dates, and "{text}" is none (use e.g. "2026-01-31" or "today-90d")'
                ) from None
        if kind == "duration":
            if not re.fullmatch(r"\d{1,2}:\d{2}(:\d{2})?", text):
                raise RuntimeError(f'{subject} compares times of day, and "{text}" is none (use e.g. "08:30")')
            return pd.Timedelta(text if text.count(":") == 2 else f"{text}:00")
        return text

    def condition_mask(self, table, column, condition, values, ctype):
        """
        Which of `values` — one column of the referenced table — meet one
        condition of a foreign key (see FkCondition in src/table/model.ts).

        A missing value meets no comparison but `!=`: it is not equal to
        anything. An empty value to compare with asks for exactly the missing
        ones (`=`) or for the others (`!=`); an empty text counts as missing
        there, since a file read back could not tell the two apart.
        """
        series = pd.Series(values).reset_index(drop=True)
        present = series.notna().to_numpy()
        kind, comparable = comparable_values(series, ctype)
        operator = str(condition.get("operator") or "=").strip()
        text = str(condition.get("value") if condition.get("value") is not None else "").strip()
        subject = f'{self.where(table, column)}: the condition on "{condition.get("column")}"'

        def met(compare):
            """The records that have a value and for which `compare` holds."""
            hit = np.zeros(len(series), dtype=bool)
            if present.any():
                hit[present] = pd.Series(compare(comparable[present])).fillna(False).to_numpy(dtype=bool)
            return hit

        if operator in ("=", "!="):
            if text == "":
                hit = ~present
                if kind == "text":
                    hit = hit | (comparable == "").to_numpy(dtype=bool)
            else:
                operand = self.condition_operand(table, column, condition, kind, text)
                hit = met(lambda present_values: present_values == operand)
            return hit if operator == "=" else ~hit
        if operator == "in":
            entries = split_list(text)
            if not entries:
                raise RuntimeError(f"{subject} has no values to compare with")
            operands = [self.condition_operand(table, column, condition, kind, entry) for entry in entries]
            return met(lambda present_values: present_values.isin(operands))
        ordering = CONDITION_ORDERINGS.get(operator)
        if ordering is None:
            raise RuntimeError(f'{subject} uses the unknown comparison "{operator}" (use =, !=, <, <=, >, >= or in)')
        if text == "":
            raise RuntimeError(f"{subject} has no value to compare with")
        operand = self.condition_operand(table, column, condition, kind, text)
        return met(lambda present_values: ordering(present_values, operand))

    @staticmethod
    def joined_by_or(condition):
        """`True` for a condition joined with the one before it by `or` — anything else reads `and`."""
        return str(condition.get("connector") or "").strip().lower() == "or"

    def fk_condition_mask(self, table, column, relation=None):
        """
        Which records of the referenced table a foreign key may point at in
        one relationship of its table: the ones that meet the conditions the
        relationship has for the column — `None` without conditions, where
        any record will do.

        `and` binds tighter than `or`, as in SQL: every `or` starts a new
        alternative, and a record has to meet ALL conditions of at least ONE
        of them (see fkConditionAlternatives in src/table/model.ts).
        """
        conditions = self.relation_conditions(table, column, relation)
        if not conditions:
            return None
        ref_table = column.get("fk_table")
        definition = self.tables.get(ref_table) or {}
        types = {c["name"]: c.get("type") for c in definition.get("columns", [])}
        mask = None  # the alternatives read so far
        alternative = None  # the one being read
        for index, condition in enumerate(conditions):
            name = condition.get("column") or ""
            values = self.values(ref_table, name) if name else None
            if values is None:
                raise RuntimeError(
                    f'{self.where(table, column)}: the condition on "{name}" cannot be checked — '
                    f"{ref_table} has no such column (or it is not generated yet)"
                )
            met = self.condition_mask(table, column, condition, values, types.get(name))
            if index > 0 and self.joined_by_or(condition):
                mask = alternative if mask is None else mask | alternative
                alternative = met
            else:
                alternative = met if alternative is None else alternative & met
        return alternative if mask is None else mask | alternative

    @classmethod
    def describe_conditions(cls, conditions):
        """Conditions as one line for a message, joined the way they are."""
        parts = []
        for index, c in enumerate(conditions or []):
            text = f'{c.get("column")} {c.get("operator") or "="} "{c.get("value") if c.get("value") is not None else ""}"'
            parts.append(text if index == 0 else f'{"or" if cls.joined_by_or(c) else "and"} {text}')
        return " ".join(parts)

    def fk_candidates(self, table, column, relation=None):
        """
        What a foreign key column can point at in one relationship of its
        table (`None`: whatever the relationships say): the values of the
        referenced column — all of them, in the order of the records — and
        the positions of the ones a record of that relationship can take:
        those that have a key and meet the conditions the relationship has for
        the column. Kept for the table being generated when there are
        conditions: drawing duplicates again asks for them repeatedly, and
        each time would read the columns of the conditions from the store.
        """
        name = column["name"]
        conditions = self.relation_conditions(table, column, relation)
        cached = self.fk_parent_cache.get((name, relation)) if conditions else None
        if cached is not None:
            return cached
        ref_table, ref_column = column.get("fk_table"), column.get("fk_column")
        ref_values = self.values(ref_table, ref_column)
        if ref_values is None:
            raise RuntimeError(f"{self.where(table, column)}: referenced values {ref_table}.{ref_column} are not available")
        keys = pd.Series(ref_values).reset_index(drop=True)
        eligible = keys.notna().to_numpy()
        mask = self.fk_condition_mask(table, column, relation)
        if mask is None:
            return keys, np.flatnonzero(eligible)
        if len(mask) > 0 and not mask.any():
            # Most likely a value that is spelled differently in the data — said
            # here, since all the run shows otherwise is empty references.
            emit(
                "log",
                table=table["label"],
                message=(
                    f"Column {name}{self.in_relation(table, relation)}: none of the {len(mask)} records of {ref_table} "
                    f"meets {self.describe_conditions(conditions)} — there is nothing to point at."
                ),
            )
        found = (keys, np.flatnonzero(eligible & mask))
        self.fk_parent_cache[(name, relation)] = found
        return found

    def fk_parents(self, table, column, relation=None):
        """
        The keys a foreign key column can take in one relationship of its
        table: the values of the referenced column in the records that have
        one and meet the conditions the relationship has for the column (see
        fk_candidates).
        """
        keys, positions = self.fk_candidates(table, column, relation)
        return keys.iloc[positions].reset_index(drop=True)

    def self_reference(self, table, column, n, params):
        """
        A foreign key to the table itself: a hierarchy — employees and their
        superiors, categories and the categories above them.

        Every record points at a record BEFORE it, so the references never run
        in a circle and a file loaded top to bottom always finds the parent
        already there. Which earlier record is drawn evenly, which gives the
        shape real hierarchies have: few at the top, many below.

        Roots — records without a parent — are the first record and, beyond
        it, the share the column leaves empty (`null_percent`). `max_depth`
        limits the number of levels (a root is level 1); a column that has to
        be unique gives every record at most one child, i.e. chains.

        With conditions only the records that meet them can be a parent ("the
        superior is a manager"); a record without such a record before it
        becomes a root as well. Where the table has several relationships,
        every record looks for its parent among the records the conditions of
        its own one allow.
        """
        label, name, key_column = table["label"], column["name"], column.get("fk_column")
        if key_column == name:
            raise RuntimeError(f"Column {label}.{name} references itself — pick the key column of the table instead")
        keys = self.values(label, key_column)
        if keys is None:
            raise RuntimeError(f"Column {label}.{name}: referenced values {label}.{key_column} are not available")
        keys = pd.Series(keys).reset_index(drop=True)
        # The gaps are set right here (see run_table): they ARE the roots.
        self.nulled.add(name)
        if n == 0:
            return keys.iloc[0:0]

        raw_depth = str(params.get("max_depth", "") or "").strip()
        if raw_depth and (not raw_depth.isdigit() or int(raw_depth) < 1):
            raise RuntimeError(f'Column {label}.{name}: the maximum depth "{raw_depth}" is not a whole number from 1')
        max_depth = int(raw_depth) if raw_depth else None

        positions = np.arange(n, dtype=np.int64)
        roots = self.null_mask(label, name, n, self.null_share(table, column))
        roots[0] = True
        # The records by their relationship, each group with the records that
        # can be a parent for it at all (None: every one of them).
        groups = [
            (np.arange(n) if own is None else own, self.fk_condition_mask(table, column, relation))
            for relation, own in self.relation_groups(table, column, n)
        ]
        if name in self.unique_columns:
            # Each record the child of the one before it; a root starts a new
            # chain, and so does the record that would exceed the depth.
            for own, eligible in groups:
                if eligible is not None:
                    # ...or whose predecessor cannot be pointed at.
                    roots[own] = roots[own] | ~np.concatenate(([False], eligible[:-1]))[own]
            if max_depth is not None:
                last_root = np.maximum.accumulate(np.where(roots, positions, 0))
                roots = roots | ((positions - last_root) % max_depth == 0)
            parent = np.where(roots, -1, positions - 1)
        else:
            # Evenly among the records before it: floor(u * i) is one of 0..i-1.
            draw = self.rng.random(n)
            parent = np.full(n, -1, dtype=np.int64)
            for own, eligible in groups:
                if eligible is None:
                    parent[own] = np.where(roots[own], -1, (draw[own] * positions[own]).astype(np.int64))
                    continue
                # The same among the records before it that meet the
                # conditions; one that has none before it is a root.
                candidates = np.flatnonzero(eligible)
                before = np.searchsorted(candidates, positions[own])
                roots[own] = roots[own] | (before == 0)
                if len(candidates) > 0:
                    picked = np.minimum((draw[own] * before).astype(np.int64), len(candidates) - 1)
                    parent[own] = np.where(roots[own], -1, candidates[picked])
            if max_depth is not None:
                parent = self.limit_depth(parent, max_depth, groups)

        # A record without a key cannot be pointed at; its children become roots.
        has_parent = parent >= 0
        keyless = has_parent & keys.isna().to_numpy()[np.where(has_parent, parent, 0)]
        parent[keyless] = -1
        return null_out(keys.iloc[np.where(parent >= 0, parent, 0)].reset_index(drop=True), parent < 0)

    def limit_depth(self, parent, max_depth, groups=None):
        """
        Re-attaches the records of a forest (`parent` holds the position of
        each record's parent, -1 for a root) that lie deeper than `max_depth`
        levels to an earlier record that is not on the last level — and, where
        the foreign key has conditions, is one of the eligible records. A
        record that finds none becomes a root.

        `groups` tells the records apart by what they can point at: pairs of
        the positions of some records and a mask of the records eligible for
        them (`None`: every one). Without it all records are alike.

        One pass is enough: a record that moves up takes everything below it
        along, so nothing gets deeper by it — and what it is attached to was
        not too deep before, so it is not on the move itself.
        """
        if max_depth <= 1:
            return np.full(len(parent), -1, dtype=np.int64)
        has_parent = parent >= 0
        safe = np.where(has_parent, parent, 0)
        depth = np.ones(len(parent), dtype=np.int64)
        # A parent stands before its children, so the levels settle from the
        # top: one round per level, and a randomly grown tree has few of them.
        for _ in range(len(parent)):
            deeper = np.where(has_parent, depth[safe] + 1, 1)
            if np.array_equal(deeper, depth):
                break
            depth = deeper
        too_deep = np.flatnonzero(depth > max_depth)
        if len(too_deep) == 0:
            return parent
        parent = parent.copy()
        draw = self.rng.random(len(too_deep))
        if groups is None:
            groups = [(np.arange(len(parent)), None)]
        for own, eligible in groups:
            # The records of this group among the ones that have to move.
            mine = np.isin(too_deep, own)
            moving = too_deep[mine]
            if len(moving) == 0:
                continue
            if eligible is None:
                # The first record is a root, so every other one has a candidate before it.
                candidates = np.flatnonzero(depth < max_depth)
                before = np.searchsorted(candidates, moving)
                parent[moving] = candidates[(draw[mine] * before).astype(np.int64)]
                continue
            candidates = np.flatnonzero((depth < max_depth) & eligible)
            if len(candidates) == 0:
                parent[moving] = -1
                continue
            before = np.searchsorted(candidates, moving)
            picked = np.minimum((draw[mine] * before).astype(np.int64), len(candidates) - 1)
            parent[moving] = np.where(before == 0, -1, candidates[picked])
        return parent

    def plan_additional(self, table, n):
        """
        The records relationships of other tables were missing in this one
        when it was generated (see fill_missing): "3 more customers that are
        active", so that the foreign key asking for them finds something to
        point at. They follow the table's own `n` records, group by group; the
        new number of records is returned.

        They are records like the others — numbered on, unique where the table
        is, pointed at by whoever references the table — except that the
        columns the conditions look at are made to meet them (see
        pin_lookup_rows and meet_conditions).
        """
        label = table["label"]
        start = n
        for group in self.missing.get(label) or []:
            count = int(group.get("count") or 0)
            if count <= 0:
                continue
            self.additional.append({**group, "rows": np.arange(start, start + count)})
            start += count
            emit(
                "log",
                table=label,
                message=(
                    f'{count} record{"" if count == 1 else "s"} that meet{"s" if count == 1 else ""} '
                    f'{self.describe_conditions(group.get("conditions"))} '
                    f'created for {group.get("table")}.{group.get("column")}.'
                ),
            )
        return start

    def missing_groups(self, ask, conditions, count):
        """
        `count` records to create for a relationship, as the groups
        plan_additional reads: shared out among the alternatives of its
        conditions — every `or` starts one (see fk_condition_mask), and a
        record can only be made to meet one of them —, the first ones taking
        what is left over.
        """
        alternatives = []
        for index, condition in enumerate(conditions):
            if index == 0 or self.joined_by_or(condition):
                alternatives.append([])
            alternatives[-1].append({name: condition.get(name) for name in ("column", "operator", "value")})
        share, left = divmod(count, len(alternatives))
        counts = [share + (1 if number < left else 0) for number in range(len(alternatives))]
        return [
            {"count": part, "conditions": alternative, "table": ask.get("table"), "column": ask.get("column")}
            for part, alternative in zip(counts, alternatives)
            if part > 0
        ]

    def planned_rows(self, table):
        """
        The number of records of a table and the relationship each of them
        belongs to (`None` for a table with fewer than two), where both are
        settled before the table is generated: by its own number of records
        or its leading lookup list — or because it IS generated and only its
        late columns are still to come (see finish_table). `None` where a
        foreign key decides the records and has not done so yet.
        """
        state = self.unfinished.get(table["label"])
        if state is not None:
            return state["n"], state["row_relation"]
        if table.get("driving_lookup"):
            lookup = self.lookups.get(table["driving_lookup"])
            if lookup is None:
                return None
            n = len(lookup["rows"])
        elif table.get("driving_fk"):
            return None
        else:
            n = int(table["records"])
        count = len(self.relations(table))
        return n, (np.repeat(np.arange(count), self.relation_shares(table, n)) if count > 1 else None)

    def wanted_parents(self, table, column, rows):
        """
        How many records of each relationship of a table need a record to
        point at with one foreign key column: all of them but the ones the
        column leaves empty (see null_mask). `rows` is what planned_rows says
        about the table; one number for a table with fewer than two
        relationships.
        """
        n, row_relation = rows
        share = self.null_share(table, column)
        wanted = ~self.null_mask(table["label"], column["name"], n, share) if share > 0 else np.ones(n, dtype=bool)
        if row_relation is None:
            return [int(wanted.sum())]
        return [int(wanted[row_relation == relation].sum()) for relation in range(len(self.relations(table)))]

    def missing_need(self, table, ask):
        """
        What one relationship of another table is missing in the table just
        generated (see RelationKey.createMissing in src/table/model.ts): how
        many records right now (`deficit`), how many it could be at most
        (`most`), and the conditions they have to meet. `None` where it asks
        for nothing.

        Missing is ONE record where none meets the conditions: the foreign key
        then has something to point at. A foreign key that has to be unique
        needs a record of its own for every record of its relationship — there
        it is what those records need, less what the table has for them, as
        far as the number of records of the asking table is known by now (see
        planned_rows).
        """
        label = table["label"]
        asking = self.tables.get(ask.get("table"))
        relation = ask.get("relation")
        column = next((c for c in asking["columns"] if c["name"] == ask.get("column")), None) if asking else None
        if column is None or not isinstance(relation, int) or column.get("fk_table") != label:
            return None
        conditions = self.relation_conditions(asking, column, relation)
        if not conditions:
            return None
        subject = f"{self.where(asking, column)}{self.in_relation(asking, relation)}"
        late = self.late_columns(table)
        for condition in conditions:
            if condition.get("column") in late:
                raise RuntimeError(
                    f'{subject}: missing records cannot be created in {label} — the condition on '
                    f'"{condition.get("column")}" looks at a column that is filled in afterwards'
                )
        keys = self.values(label, column.get("fk_column"))
        if keys is None:
            raise RuntimeError(f'{subject}: referenced values {label}.{column.get("fk_column")} are not available')
        keys = pd.Series(keys).reset_index(drop=True)
        codes = pd.factorize(keys)[0]
        has_key = keys.notna().to_numpy()
        found = {}

        def candidates(other):
            """The distinct keys the column can point at in one relationship of its table (see fk_candidates)."""
            if other not in found:
                mask = self.fk_condition_mask(asking, column, other)
                found[other] = np.unique(codes[np.flatnonzero(has_key if mask is None else has_key & mask)])
            return found[other]

        mine = candidates(relation)
        one = {"deficit": 0 if len(mine) > 0 else 1, "most": 1, "conditions": conditions}
        rows = self.planned_rows(asking)
        if rows is None:
            # How many records will ask is not known yet: that there is one to point at is all that can be seen to.
            return one
        wanted = self.wanted_parents(asking, column, rows)
        own = wanted[relation] if relation < len(wanted) else 0
        if own == 0:
            # No record of the relationship points anywhere: nothing is missing.
            return {**one, "deficit": 0}
        unique, _composite_key = self.unique_plan(asking)
        if column["name"] not in unique:
            return one
        # Every parent at most once across the relationships, which take theirs
        # one after the other (see unique_parents): at worst every parent an
        # earlier one takes is one of these.
        lost = 0
        for _size, other in sorted((len(candidates(other)), other) for other in range(len(wanted))):
            if other == relation:
                break
            lost += min(wanted[other], int(np.isin(candidates(other), mine).sum()))
        return {"deficit": max(own - max(len(mine) - lost, 0), 0), "most": sum(wanted), "conditions": conditions}

    def fill_missing(self, table, n):
        """
        Called once a table is generated: creates the records relationships of
        other tables are missing in it (see missing_need) and returns the
        number of records the table has then.

        Whether a record is missing only the generated values can tell. So the
        table is generated — and where records are missing, generated AGAIN
        with that many on top, made to meet the conditions (see
        plan_additional). Its own records can come out differently then (a
        column that has to be unique draws among more records), so what is
        missing is counted once more afterwards; the last time round every
        relationship gets as many records as it could be missing at all.
        """
        label = table["label"]
        asks = table.get("missing_records") or []
        if not asks:
            return n
        created = [0] * len(asks)
        for attempt in range(MISSING_PASSES + 1):
            needs = [self.missing_need(table, ask) for ask in asks]
            short = [number for number, need in enumerate(needs) if need is not None and need["deficit"] > 0]
            if not short:
                return n
            if attempt == MISSING_PASSES:
                break
            groups = []
            for number, (ask, need) in enumerate(zip(asks, needs)):
                if need is None:
                    continue
                if need["deficit"] > 0:
                    created[number] = (
                        need["most"] if attempt == MISSING_PASSES - 1 else min(need["most"], created[number] + need["deficit"])
                    )
                    asking = self.tables[ask["table"]]
                    emit(
                        "log",
                        table=label,
                        message=(
                            f'{ask["table"]}.{ask["column"]}{self.in_relation(asking, ask["relation"])} is missing '
                            f'{need["deficit"]} record{"" if need["deficit"] == 1 else "s"} that meet'
                            f'{"s" if need["deficit"] == 1 else ""} {self.describe_conditions(need["conditions"])} — '
                            f"generating {label} again with {created[number]} such "
                            f'record{"" if created[number] == 1 else "s"}.'
                        ),
                    )
                groups += self.missing_groups(ask, need["conditions"], created[number])
            self.missing[label] = groups
            # From scratch: nothing of the time before is kept.
            for key in [key for key in self.lookup_row_indices if key[0] == label]:
                del self.lookup_row_indices[key]
            self.unfinished.pop(label, None)
            n = self.run_table(table)
        ask, need = asks[short[0]], needs[short[0]]
        asking = self.tables[ask["table"]]
        column = next(c for c in asking["columns"] if c["name"] == ask["column"])
        raise RuntimeError(
            f'{self.where(asking, column)}{self.in_relation(asking, ask["relation"])}: {need["deficit"]} of the records it '
            f'needs in {label} are still missing after generating the table {MISSING_PASSES + 1} times — the records '
            f'created there need a value in {label}.{column.get("fk_column")} that no other record has'
        )

    def asking(self, group):
        """The foreign key a group of records was created for, as the messages of its conditions name it."""
        return {"label": group.get("table")}, {"name": group.get("column")}

    def conditions_met(self, group, conditions, values, ctype):
        """Which of `values` — one column, of any records — meet all the given conditions of a group."""
        asking_table, asking_column = self.asking(group)
        met = np.ones(len(values), dtype=bool)
        for condition in conditions:
            met &= self.condition_mask(asking_table, asking_column, condition, values, ctype)
        return met

    def pin_lookup_rows(self, table, column, n):
        """
        Called before a column that reads a lookup list is generated: the
        records created in the table for others (see plan_additional) get rows
        of that list which meet the conditions on the columns read from it. Settling the ROW rather than
        the value keeps what else is read from the list in step — the status
        "shipped" and the flag "completed" still come from one row.
        """
        generator = column.get("generator") or {}
        list_name = (generator.get("params") or {}).get("list", "")
        key = (table["label"], list_name)
        lookup = self.lookups.get(list_name)
        if generator.get("id") != "lookup" or lookup is None or not lookup["columns"] or key in self.pinned_lookups:
            return
        self.pinned_lookups.add(key)
        # Column of this table -> the column of the list it reads.
        readers = {
            c["name"]: ((c.get("generator") or {}).get("params") or {}).get("column", "")
            for c in table["columns"]
            if (c.get("generator") or {}).get("id") == "lookup"
            and ((c.get("generator") or {}).get("params") or {}).get("list", "") == list_name
        }
        types = {c["name"]: c.get("type") for c in table["columns"]}
        indices = None
        for number, group in enumerate(self.additional):
            conditions = [c for c in group.get("conditions") or [] if readers.get(c.get("column")) in lookup["columns"]]
            if not conditions:
                continue
            fits = np.ones(len(lookup["rows"]), dtype=bool)
            for condition in conditions:
                values, _weights = self.lookup_column(list_name, readers[condition["column"]])
                fits &= self.conditions_met(group, [condition], pd.Series(values, dtype=object), types.get(condition["column"]))
            _values, weights = self.lookup_column(list_name, lookup["columns"][0])
            weights = np.asarray(weights, dtype=float) * fits
            if weights.sum() <= 0:
                # Rows of weight 0 are never drawn — unless they are all there is.
                weights = fits.astype(float)
            if weights.sum() <= 0:
                raise RuntimeError(
                    f'{self.where(*self.asking(group))}: no row of lookup list "{list_name}" meets '
                    f'{self.describe_conditions(conditions)}, so no missing record can be created in '
                    f'{table["label"]}'
                )
            if indices is None:
                indices = np.array(self.lookup_indices(table, list_name, n), dtype=np.int64, copy=True)
            stream = self.stream(STREAM_ADDITIONAL, table["label"], list_name, number)
            indices[group["rows"]] = stream.choice(len(weights), size=len(group["rows"]), p=weights / weights.sum())
        if indices is not None:
            self.lookup_row_indices[key] = indices

    def meet_conditions(self, table, column, n):
        """
        Called once a column is generated: makes the records created in the
        table for others (see plan_additional) meet the conditions that look
        at this column.

        A value the conditions name (`=`, `in`) is simply set — one of them at
        random where there are several. Where they only fence the value in
        (`!=`, `<`, `>=` …), the column's generator is asked again for the
        records that miss, until all of them fit; a generator that never
        yields such a value stops the run with a message that says so.
        """
        label, name = table["label"], column["name"]
        ctype = column.get("type")
        for number, group in enumerate(self.additional):
            conditions = [c for c in group.get("conditions") or [] if c.get("column") == name]
            if not conditions:
                continue
            rows = group["rows"]
            subject = f'{self.where(*self.asking(group))}: {self.describe_conditions(conditions)}'

            def missing():
                values = pd.Series(self.data[label][name]).reset_index(drop=True).iloc[rows]
                return ~self.conditions_met(group, conditions, values, ctype)

            miss = missing()
            if not miss.any():
                continue
            values = pd.Series(self.data[label][name]).reset_index(drop=True)
            kind, _comparable = comparable_values(values, ctype)
            as_text = pd.api.types.is_object_dtype(values.dtype) or pd.api.types.is_string_dtype(values.dtype)
            operator_of = lambda c: str(c.get("operator") or "=").strip()  # noqa: E731
            text_of = lambda c: str(c.get("value") if c.get("value") is not None else "").strip()  # noqa: E731
            equal = [c for c in conditions if operator_of(c) == "="]
            listed = [c for c in conditions if operator_of(c) == "in"]

            if any(text_of(c) == "" for c in equal):
                # "Has no value": left empty.
                mask = np.zeros(n, dtype=bool)
                mask[rows[miss]] = True
                self.data[label][name] = null_out(values, mask)
            elif equal or listed:
                source = equal[0] if equal else listed[0]
                texts = [text_of(source)] if equal else split_list(text_of(source))
                # A column of texts keeps the value as typed; any other holds what the text stands for.
                named = [
                    text if as_text else self.condition_operand(*self.asking(group), source, kind, text)
                    for text in texts
                ]
                probe = pd.Series(named, dtype=object) if as_text else pd.Series(named)
                fitting = [value for value, fits in zip(named, self.conditions_met(group, conditions, probe, ctype)) if fits]
                if not fitting:
                    raise RuntimeError(f"{subject} cannot be met by any value: the conditions on {name} contradict each other")
                stream = self.stream(STREAM_ADDITIONAL, label, name, number)
                picked = pd.Series([fitting[i] for i in stream.integers(0, len(fitting), size=int(miss.sum()))])
                self.data[label][name] = self.with_values(values, rows[miss], picked)
            else:
                generator_id = (column.get("generator") or {}).get("id", "")
                if not self.draws_again(column):
                    raise RuntimeError(
                        f"{subject} cannot be met by the records created in {label}: the values of {name} follow from "
                        f'the rest of the record (generator "{generator_id}") and cannot be drawn again — '
                        'compare with "=" or "in" to have the value set'
                    )
                for attempt in range(1, ADDITIONAL_ATTEMPTS + 1):
                    positions = rows[miss]
                    fresh = self.drawn_again(table, column, positions, n, attempt, STREAM_ADDITIONAL)
                    current = pd.Series(self.data[label][name]).reset_index(drop=True)
                    self.data[label][name] = self.with_values(current, positions, fresh)
                    miss = missing()
                    if not miss.any():
                        break
                else:
                    raise RuntimeError(
                        f"{subject}: {int(miss.sum())} of the {len(rows)} records created in {label} still do not "
                        f"meet it after {ADDITIONAL_ATTEMPTS} attempts — the generator of {label}.{name} does not yield "
                        "such values"
                    )

    @staticmethod
    def with_values(values, positions, fresh):
        """A column with other values at `positions`, in its own type where they fit it and as objects where not."""
        values = pd.Series(values).reset_index(drop=True).copy()
        fresh = pd.Series(fresh).reset_index(drop=True)
        if values.dtype != fresh.dtype:
            try:
                fresh = fresh.astype(values.dtype)
            except (TypeError, ValueError):
                values, fresh = values.astype(object), fresh.astype(object)
        values.iloc[positions] = fresh.to_numpy()
        return values

    def check_additional(self, table, late=False):
        """
        The last word on the records created in a table for others (see
        plan_additional): every one of them meets every condition it was
        created for — or the run stops. What was
        set can be undone later (a column that has to be unique draws its
        duplicates again), and records that only claim to fit would be worse
        than none. `late` asks about the conditions on the columns that were
        filled in afterwards (see late_columns), otherwise about all the others.
        """
        label = table["label"]
        names = self.late_columns(table)
        types = {c["name"]: c.get("type") for c in table["columns"]}
        for group in self.additional:
            for condition in group.get("conditions") or []:
                name = condition.get("column") or ""
                if (name in names) != late:
                    continue
                subject = f'{self.where(*self.asking(group))}: {self.describe_conditions([condition])}'
                if name not in self.data[label]:
                    raise RuntimeError(f'{subject} cannot be met by created records — {label} has no column "{name}"')
                values = pd.Series(self.data[label][name]).reset_index(drop=True).iloc[group["rows"]]
                miss = ~self.conditions_met(group, [condition], values, types.get(name))
                if miss.any():
                    why = (
                        f" — {label}.{name} has to be unique, and the same value cannot be set twice"
                        if name in self.unique_columns
                        else ""
                    )
                    raise RuntimeError(
                        f"{subject}: {int(miss.sum())} of the {len(values)} records created in {label} do not meet it{why}"
                    )

    def null_mask(self, label, name, n, share):
        """
        Which of a column's `n` records are left empty: exactly the configured
        share of them (rounded), at positions drawn from a stream of the
        column's own. An exact number rather than a coin toss per record, so
        that "10 %" also shows as two records of a twenty-record preview.
        """
        mask = np.zeros(n, dtype=bool)
        count = min(n, int(n * share / 100.0 + 0.5))
        if count > 0:
            mask[self.stream(STREAM_NULL, label, name).choice(n, size=count, replace=False)] = True
        return mask

    def unique_plan(self, table):
        """
        What has to be unique in a table: the names of the columns that must
        hold distinct values on their own, and the columns of a composite
        primary key — there only the combination is unique, not each column.
        """
        keys = [c["name"] for c in table["columns"] if c.get("pk")]
        single = {c["name"] for c in table["columns"] if c.get("unique")}
        if len(keys) == 1:
            single.add(keys[0])
        return single, (keys if len(keys) > 1 else [])

    def draws_again(self, column):
        """
        `True` if drawing a column's values again can give other ones. A value
        that follows from what the record already is cannot: one built from
        other columns (a combine template), read from the record's lookup row
        or from the record its foreign key points at, a fixed value, or the
        record's number in a sequence.
        """
        fixed = ("combine", "lookup", "related", "constant", "sequence")
        return (column.get("generator") or {}).get("id", "") not in fixed

    def drawn_again(self, table, column, positions, n, attempt, kind=STREAM_UNIQUE):
        """
        Other values for the records at `positions` of a column, from a stream
        of this attempt's own — so that asking for uniqueness changes nothing
        about the values that were unique to begin with. `kind` keeps the
        streams of the two who ask apart: uniqueness, and the conditions the
        records created in a table for others have to meet (see meet_conditions).
        """
        generator = column.get("generator") or {}
        params = generator.get("params", {})
        self.rng = self.stream(kind, table["label"], column["name"], attempt)
        templated = any(isinstance(value, str) and PARAM_TEMPLATE_RE.search(value) for value in params.values())
        gen_id = generator.get("id", "")
        if templated or gen_id.startswith("custom:") or gen_id == "date-offset":
            # Such a value depends on its record (a `{column}` parameter, custom
            # code reading ctx.column, a date counted from another column): the
            # whole column is generated once more and only the wanted records
            # are taken from it.
            return self.generate_column(table, column, n).reset_index(drop=True).iloc[positions].reset_index(drop=True)
        # A foreign key has to know WHICH records it is drawn for where the
        # table has several relationships: each of them points somewhere else.
        foreign_key = gen_id == "foreign-key" or (column.get("fk") and not gen_id)
        rows = positions if foreign_key and self.row_relation is not None and not self.is_self_reference(table, column) else None
        return pd.Series(self.generate_column_values(table, column, len(positions), params, rows=rows)).reset_index(drop=True)

    def redraw_until_unique(self, table, column, n, duplicates_of, describe):
        """
        Draws the duplicates of a column again until `duplicates_of()` — a
        boolean mask over the table's records — finds none, and returns nothing.
        Stops with a message built by `describe(remaining, attempts)` when the
        generator does not yield enough distinct values.
        """
        label, name = table["label"], column["name"]
        duplicate = duplicates_of()
        remaining, stalled = int(duplicate.sum()), 0
        for attempt in range(1, UNIQUE_ATTEMPTS + 1):
            if remaining == 0:
                return
            positions = np.flatnonzero(duplicate)
            fresh = self.drawn_again(table, column, positions, n, attempt)
            values = pd.Series(self.data[label][name]).reset_index(drop=True).copy()
            if values.dtype != fresh.dtype:
                # Mixed types (a nullable key next to a plain one) meet as objects.
                values = values.astype(object)
            values.iloc[positions] = fresh.to_numpy()
            self.data[label][name] = values
            duplicate = duplicates_of()
            left = int(duplicate.sum())
            stalled = stalled + 1 if left >= remaining else 0
            remaining = left
            if stalled >= UNIQUE_STALLED:
                break
        if remaining > 0:
            raise RuntimeError(describe(remaining, attempt))

    def make_unique(self, table, column, n):
        """
        Makes the values of one column distinct (a column marked unique, or the
        table's only primary key column). Missing values are not compared: two
        records without a value are not duplicates of each other.
        """
        label, name = table["label"], column["name"]
        values = pd.Series(self.data[label][name]).reset_index(drop=True)

        def duplicates():
            current = pd.Series(self.data[label][name])
            return (current.duplicated(keep="first") & current.notna()).to_numpy()

        if not duplicates().any():
            return
        generator = column.get("generator") or {}
        gen_id, params = generator.get("id", ""), generator.get("params", {})
        stream = self.stream(STREAM_UNIQUE, label, name)

        if gen_id == "foreign-key" or (column.get("fk") and not gen_id):
            # Every parent at most once: a one-to-one relation. Drawn without
            # replacement from the parents that exist (and meet the conditions).
            wanted = values.notna().to_numpy()
            groups = self.relation_groups(table, column, n)
            if len(groups) > 1:
                self.data[label][name] = self.unique_parents(table, column, n, groups, wanted, stream)
                return
            conditions = self.relation_conditions(table, column, groups[0][0])
            parents = self.fk_parents(table, column, groups[0][0]).drop_duplicates().reset_index(drop=True)
            if int(wanted.sum()) > len(parents):
                limited = f" that meet {self.describe_conditions(conditions)}" if conditions else ""
                raise RuntimeError(
                    f"Column {label}.{name} must be unique, but {int(wanted.sum())} records need a parent of their own "
                    f'and {column.get("fk_table")}.{column.get("fk_column")} has only {len(parents)}{limited}'
                )
            positions = np.zeros(n, dtype=np.int64)
            positions[wanted] = stream.permutation(len(parents))[: int(wanted.sum())]
            self.data[label][name] = null_out(parents.iloc[positions].reset_index(drop=True), ~wanted)
            return

        if gen_id == "random-int" and not any(PARAM_TEMPLATE_RE.search(str(v)) for v in params.values()):
            low, high = int(params.get("min", "0")), int(params.get("max", "100"))
            size = high - low + 1
            if n > size:
                raise RuntimeError(
                    f"Column {label}.{name} must be unique, but {low}..{high} holds only {size} values for {n} records"
                )
            if size <= 4 * n:
                # A range not much larger than the table: drawing again would
                # hit taken values most of the time, so every value is handed
                # out once from a shuffled range.
                self.data[label][name] = pd.Series(low + stream.permutation(size)[:n])
                return

        if not self.draws_again(column):
            kind = "is built from other columns of the record" if gen_id == "combine" else "repeats values of its lookup list"
            raise RuntimeError(
                f"Column {label}.{name} must be unique, but {kind} and {int(duplicates().sum())} of {n} values occur "
                "more than once"
            )

        self.redraw_until_unique(
            table,
            column,
            n,
            duplicates,
            lambda remaining, attempts: (
                f"Column {label}.{name} must be unique, but {remaining} of {n} values still occur more than once "
                f"after {attempts} attempts — its generator does not yield enough distinct values"
            ),
        )

    def distinct_candidates(self, table, column, relation, codes):
        """
        The records a foreign key column can point at in one relationship (see
        fk_candidates), each key value once: their positions in the referenced
        column. `codes` numbers the distinct values of that column.
        """
        _keys, positions = self.fk_candidates(table, column, relation)
        _values, first = np.unique(codes[positions], return_index=True)
        return positions[np.sort(first)]

    def unique_order(self, table, column, groups, codes):
        """
        The order in which the relationships of a table take their parents
        where every parent can be taken once only: the one with the fewest
        records to point at first. A relationship that may point anywhere then
        leaves alone what a narrower one depends on.
        """
        sized = [(len(self.distinct_candidates(table, column, relation, codes)), relation, rows) for relation, rows in groups]
        return [(relation, rows) for _size, relation, rows in sorted(sized, key=lambda entry: entry[:2])]

    def unique_parents(self, table, column, n, groups, wanted, stream):
        """
        The values of a unique foreign key column of a table with several
        relationships: every parent at most once across ALL of them, and every
        record with a parent its own relationship lets it point at. `groups`
        holds the records by relationship (see relation_groups), `wanted`
        which of the `n` records get a parent at all.
        """
        label, name = table["label"], column["name"]
        keys, _everything = self.fk_candidates(table, column, None)
        codes = pd.factorize(keys)[0]
        used = np.zeros(int(codes.max()) + 1 if len(codes) > 0 else 0, dtype=bool)
        chosen = np.full(n, -1, dtype=np.int64)
        for relation, rows in self.unique_order(table, column, groups, codes):
            rows = rows[wanted[rows]]
            candidates = self.distinct_candidates(table, column, relation, codes)
            free = candidates[~used[codes[candidates]]]
            if len(rows) > len(free):
                conditions = self.relation_conditions(table, column, relation)
                limited = f" that meet {self.describe_conditions(conditions)}" if conditions else ""
                raise RuntimeError(
                    f"Column {label}.{name}{self.in_relation(table, relation)} must be unique, but {len(rows)} records "
                    f'need a parent of their own and {column.get("fk_table")}.{column.get("fk_column")} has only '
                    f"{len(free)}{limited} that no other relationship has taken"
                )
            taken = free[stream.permutation(len(free))[: len(rows)]]
            chosen[rows] = taken
            used[codes[taken]] = True
        if len(keys) == 0:
            return pd.Series([None] * n, dtype=object)
        return null_out(keys.iloc[np.where(chosen >= 0, chosen, 0)].reset_index(drop=True), chosen < 0)

    def make_key_unique(self, table, key, n, only=None):
        """
        Makes the combination of a composite primary key distinct — the case of
        a link table, whose records are pairs: the same pair must not occur
        twice, while each of its columns repeats freely. `only` names the
        columns that may still be drawn again (the ones filled in afterwards:
        the others were read by other tables already).
        """
        label = table["label"]

        def duplicates():
            return pd.DataFrame({name: self.data[label][name] for name in key}).duplicated(keep="first").to_numpy()

        if not duplicates().any():
            return
        # Drawn again is the last key column that can be: never the foreign key
        # that decides the rows (its values ARE the rows), and no derived one.
        by_name = {c["name"]: c for c in table["columns"]}
        candidates = [
            by_name[name]
            for name in reversed(key)
            if name != table.get("driving_fk_column")
            and self.draws_again(by_name[name])
            and (only is None or name in only)
        ]
        names = ", ".join(key)
        if not candidates:
            raise RuntimeError(
                f"Table {label}: the primary key ({names}) is not unique for {int(duplicates().sum())} of {n} records, "
                "and none of its columns can be drawn again"
            )
        self.redraw_until_unique(
            table,
            candidates[0],
            n,
            duplicates,
            lambda remaining, attempts: (
                f"Table {label}: the primary key ({names}) is still not unique for {remaining} of {n} records after "
                f"{attempts} attempts — there are not enough distinct combinations"
            ),
        )

    def preview_records(self, table, n, unique, shares=None):
        """
        The number of records a table gets in a preview. A preview generates
        every table with the same handful of records, whatever a project would
        ask for — and a foreign key that has to be unique does not always find
        that many records to point at: "one delivery per shipped order" has only
        the shipped ones among a handful of orders. A project lets such a
        foreign key decide the number of records; a preview does the same and
        generates as many records as every unique foreign key can serve.

        `shares` holds the records per relationship where the table has
        several (see relation_shares): each of them is then cut down to what
        the foreign key can serve in it. Returned are the number of records
        and the shares, as they are now.
        """
        label = table["label"]
        late = self.late_columns(table)
        # The records created in this one for other tables need a parent of their own, too.
        asked = sum(max(int(group.get("count") or 0), 0) for group in self.missing.get(label) or [])
        for column in table["columns"]:
            name = column["name"]
            gen_id = (column.get("generator") or {}).get("id", "")
            foreign_key = gen_id == "foreign-key" or (column.get("fk") and not gen_id)
            if not foreign_key or name not in unique or name in late or self.is_self_reference(table, column):
                continue
            target = f"{column.get('fk_table')}.{column.get('fk_column')}"
            if shares is not None and any(self.relation_conditions(table, column, r) for r in range(len(shares))):
                shares = self.preview_shares(table, column, shares, asked, target)
                n = sum(shares)
                continue
            relation = 0 if self.relations(table) and shares is None else None
            conditions = self.relation_conditions(table, column, relation)
            parents = len(self.fk_parents(table, column, relation).drop_duplicates())
            possible = max(parents - asked, 0)
            if possible < n:
                limited = f" that meet {self.describe_conditions(conditions)}" if conditions else ""
                emit(
                    "log",
                    table=label,
                    message=(
                        f"Column {name} must be unique, and {target} has only "
                        f"{parents} records{limited} in a preview: {possible} instead of {n} records."
                    ),
                )
                n = possible
                if shares is not None:
                    # Taken from the relationships that have the most, one at a time.
                    shares = list(shares)
                    while sum(shares) > n:
                        shares[max(range(len(shares)), key=lambda r: (shares[r], r))] -= 1
        return n, shares

    def preview_shares(self, table, column, shares, asked, target):
        """
        The records per relationship a preview can generate for a unique
        foreign key column that the relationships restrict: no more than the
        records each of them can point at — less what the relationships that
        take their parents before it (see unique_order) may take away from
        those, and less the parents the records created for other tables need.
        """
        count = len(shares)
        keys, _everything = self.fk_candidates(table, column, None)
        codes = pd.factorize(keys)[0]
        # The records created for other tables follow the others, one relationship after the other (see run_table).
        extra = [len(range(relation, asked, count)) for relation in range(count)]
        shares = list(shares)
        earlier = []
        groups = [(relation, None) for relation in range(count)]
        for relation, _rows in self.unique_order(table, column, groups, codes):
            mine = codes[self.distinct_candidates(table, column, relation, codes)]
            # At worst every parent an earlier relationship takes is one of these.
            lost = sum(min(taken, int(np.isin(theirs, mine).sum())) for theirs, taken in earlier)
            possible = max(len(mine) - lost - extra[relation], 0)
            if possible < shares[relation]:
                conditions = self.relation_conditions(table, column, relation)
                limited = f" that meet {self.describe_conditions(conditions)}" if conditions else ""
                emit(
                    "log",
                    table=table["label"],
                    message=(
                        f'Column {column["name"]}{self.in_relation(table, relation)} must be unique, and {target} has only '
                        f"{len(mine)} records{limited} in a preview: {possible} instead of {shares[relation]} records."
                    ),
                )
                shares[relation] = possible
            earlier.append((mine, shares[relation] + extra[relation]))
        return shares

    def run_table(self, table):
        """
        Generates the rows of one table and returns their count. The columns
        that wait for later tables (see late_columns) are left out here and
        added by finish_table once those tables exist.
        """
        label = table["label"]
        self.data[label] = {}
        # Columns whose empty values were already set while generating them.
        self.nulled = set()
        self.fk_parent_cache = {}
        self.additional = []
        self.pinned_lookups = set()
        self.row_relation = None
        unique, composite_key = self.unique_plan(table)
        self.unique_columns = unique
        # The relationships of the table (see Relation in src/table/model.ts):
        # every record belongs to one of them, and its foreign keys point only
        # at records that relationship lets them point at. Which record belongs
        # to which is settled here, with the rows (see relation_groups).
        relations = self.relations(table)
        several = len(relations) > 1
        # A lookup list read by a column that has to be unique hands out each of
        # its rows at most once (see lookup_indices).
        self.unique_lookups = {
            (label, (c.get("generator") or {}).get("params", {}).get("list", ""))
            for c in table["columns"]
            if c["name"] in unique and (c.get("generator") or {}).get("id") == "lookup"
        }
        # The table's own stream decides how many rows each parent gets.
        self.rng = self.stream(STREAM_TABLE, label)

        driving_lookup = table.get("driving_lookup")
        if driving_lookup:
            # A leading lookup list: exactly one record per list row, each row
            # used once and in list order. Seeding the drawn row indices with
            # arange means every lookup generator on this table (and on tables
            # related to it by FK) reads that same row — so a predefined list of
            # IDs becomes one record each, with all its other columns matching.
            lookup = self.lookups.get(driving_lookup)
            if lookup is None:
                raise RuntimeError(
                    f'Table {label}: leading lookup list "{driving_lookup}" was not found'
                )
            n = len(lookup["rows"])
            self.lookup_row_indices[(label, driving_lookup)] = np.arange(n, dtype=np.int64)
            if several:
                # The list rows shared out by the shares, one relationship after the other.
                self.row_relation = np.repeat(np.arange(len(relations)), self.relation_shares(table, n))
            asked = next(iter(table.get("missing_records") or []), None)
            if asked is not None:
                # One record per list row, each row once: there is none left for another record.
                raise RuntimeError(
                    f'{self.where(*self.asking(asked))}: table {label} gets exactly one record per row of lookup list '
                    f'"{driving_lookup}", so no missing records can be created in it'
                )
        elif table.get("driving_fk"):
            driving = table["driving_fk"]
            parent_label, parent_column = driving["table"], driving["column"]
            driving_name = table["driving_fk_column"]
            driving_column = next((c for c in table["columns"] if c["name"] == driving_name), None)
            everyone = []

            def parents_in(relation):
                """The records of the referenced table that get children in one relationship (`None`: the table has none)."""
                if driving_column is not None and self.relation_conditions(table, driving_column, relation):
                    # Only the records that meet the conditions of the foreign key
                    # get children: "one delivery per order that was shipped".
                    return self.fk_parents(table, driving_column, relation)
                if not everyone:
                    found = self.values(parent_label, parent_column)
                    if found is None:
                        raise RuntimeError(
                            f'Table {label}: referenced values {parent_label}.{parent_column} are not available'
                        )
                    # Only records that have a key get children.
                    everyone.append(pd.Series(found).dropna().reset_index(drop=True))
                return everyone[0]

            lo, hi = int(table["records"]["min"]), int(table["records"]["max"])
            # Every relationship creates records of its own for the records the
            # foreign key can point at in it — as many per record as the project
            # says for the table. One after the other; a table without
            # relationships is the one case of all records.
            parts = []
            for relation in range(len(relations)) if relations else [None]:
                parent_values = parents_in(relation)
                counts = self.rng.integers(lo, hi + 1, size=len(parent_values))
                # The driving FK column is produced right during row construction:
                # every record of the referenced table gets `counts` related
                # records. Repeated by position, which keeps the parent's type.
                children = parent_values.iloc[np.repeat(np.arange(len(parent_values)), counts)]
                parts.append({"relation": relation, "parents": parent_values, "children": children})
            taken = (
                parts[0]["children"].reset_index(drop=True)
                if len(parts) == 1
                else pd.concat([part["children"] for part in parts], ignore_index=True)
            )
            n = len(taken)
            self.data[label][driving_name] = taken
            row_relation = np.repeat(np.arange(len(parts)), [len(part["children"]) for part in parts])
            if driving_name in unique and taken.duplicated().any():
                # Its values are the rows themselves — there is nothing to draw
                # again, the record count per parent is what has to change.
                for part in parts:
                    if part["children"].duplicated().any():
                        raise RuntimeError(
                            f"Column {label}.{driving_name}{self.in_relation(table, part['relation'])} must be unique, but "
                            f"the number of records per record of {parent_label} is {lo}..{hi} — use "
                            f'"1" or "0..1" in the project, or a value of {parent_label}.{parent_column} that occurs '
                            "only once"
                        )
                raise RuntimeError(
                    f"Column {label}.{driving_name} must be unique, but more than one relationship of {label} creates a "
                    f"record for the same record of {parent_label} — let their conditions on {driving_name} exclude "
                    "each other"
                )
            total = self.plan_additional(table, n)
            if total > n:
                # The records created for other tables need a parent, too: one of the
                # same records, drawn as a foreign key that does not decide the rows
                # draws it — or, where every parent has one record at most, one
                # of those that are still without. With several relationships
                # they take turns, and each record gets a parent of its own one.
                extra_relation = np.arange(total - n) % len(parts)
                row_relation = np.concatenate([row_relation, extra_relation])
                pieces = []
                for number, part in enumerate(parts):
                    rows = np.flatnonzero(extra_relation == number)
                    if len(rows) == 0:
                        continue
                    parent_values = part["parents"]
                    if driving_name in unique:
                        free = parent_values[~parent_values.isin(taken)].drop_duplicates().reset_index(drop=True)
                        if len(free) < len(rows):
                            raise RuntimeError(
                                f"Column {label}.{driving_name}{self.in_relation(table, part['relation'])} must be unique, "
                                f"but the {len(rows)} records created in {label} need a record of {parent_label} of "
                                f"their own and only {len(free)} are without one"
                            )
                        picked = free.iloc[self.rng.permutation(len(free))[: len(rows)]]
                        if len(parts) > 1:
                            taken = pd.concat([taken, picked], ignore_index=True)
                    elif len(parent_values) > 0:
                        picked = parent_values.iloc[self.rng.integers(0, len(parent_values), size=len(rows))]
                    else:
                        picked = pd.Series([None] * len(rows), dtype=object)
                    picked = picked.copy()
                    picked.index = rows
                    pieces.append(picked)
                # Put back into the order of the records, which the turns have mixed.
                added = pieces[0] if len(pieces) == 1 else pd.concat(pieces).sort_index()
                self.data[label][driving_name] = pd.concat([self.data[label][driving_name], added], ignore_index=True)
                n = total
            if several:
                self.row_relation = row_relation
            if self.additional and driving_column is not None:
                self.meet_conditions(table, driving_column, n)
        else:
            n = int(table["records"])
            shares = self.relation_shares(table, n) if several else None
            if self.plan.get("preview"):
                n, shares = self.preview_records(table, n, unique, shares)
            own = n
            n = self.plan_additional(table, n)
            if several:
                # The table's own records one relationship after the other, the
                # records created in it for other tables taking turns.
                self.row_relation = np.concatenate(
                    [np.repeat(np.arange(len(relations)), shares), np.arange(n - own) % len(relations)]
                )

        self.row_counts[label] = n

        late = self.late_columns(table)
        self.generate_columns(table, self.sorted_columns(table), n, unique)

        if composite_key and not (set(composite_key) & late):
            self.make_key_unique(table, composite_key, n)

        # What the late columns will be generated against: every column
        # complete, as the columns of a table generated in one go find it.
        complete = dict(self.data[label]) if late else None

        # Leaving values empty comes last: until here every column was complete,
        # so a column derived from another one (a combine template, a `{column}`
        # parameter, custom code reading ctx.column) never had to cope with a
        # gap in what it reads.
        self.leave_empty(table, [c for c in table["columns"] if c["name"] not in late], n)

        if self.additional:
            self.check_additional(table)

        if late:
            self.unfinished[label] = {
                "n": n,
                "complete": complete,
                "nulled": self.nulled,
                "additional": self.additional,
                "pinned_lookups": self.pinned_lookups,
                "unique_lookups": self.unique_lookups,
                "row_relation": self.row_relation,
            }
        return n

    def generate_columns(self, table, columns, n, unique):
        """Generates the given columns of the table in this order, each with what follows from it."""
        label = table["label"]
        for column in columns:
            self.rng = self.stream(STREAM_COLUMN, label, column["name"])
            if self.additional:
                self.pin_lookup_rows(table, column, n)
            self.data[label][column["name"]] = self.generate_column(table, column, n).reset_index(drop=True)
            if self.additional:
                self.meet_conditions(table, column, n)
            if column["name"] in unique:
                self.make_unique(table, column, n)
            # Column-by-column progress for the run log (output channel).
            emit("column_done", table=label, column=column["name"], records=n)

    def leave_empty(self, table, columns, n):
        """Leaves the configured share of the given columns' values empty."""
        label = table["label"]
        for column in columns:
            name = column["name"]
            share = self.null_share(table, column)
            if share > 0 and name not in self.nulled and name in self.data[label]:
                mask = self.null_mask(label, name, n, share)
                for group in self.additional:
                    if any(condition.get("column") == name for condition in group.get("conditions") or []):
                        # What was made to meet a condition is not emptied again.
                        mask[group["rows"]] = False
                self.data[label][name] = null_out(self.data[label][name], mask)

    def finish_table(self, table, finished):
        """
        Adds the columns of a table that waited for later tables (see
        late_columns): a foreign key that is filled in afterwards, and what
        reads it. `finished` holds the table's other columns as they were
        handed on; the new ones are generated against the complete values of
        those, exactly as in a table generated in one go, and returned with
        them.
        """
        label = table["label"]
        state = self.unfinished.pop(label)
        n = state["n"]
        late = self.late_columns(table)
        self.nulled = state["nulled"]
        self.additional = state["additional"]
        self.pinned_lookups = state["pinned_lookups"]
        self.unique_lookups = state["unique_lookups"]
        self.row_relation = state["row_relation"]
        self.fk_parent_cache = {}
        unique, composite_key = self.unique_plan(table)
        self.unique_columns = unique

        self.data[label] = dict(state["complete"])
        self.generate_columns(table, self.sorted_columns(table, late=True), n, unique)
        if composite_key and (set(composite_key) & late):
            self.make_key_unique(table, composite_key, n, only=late)
        self.leave_empty(table, [c for c in table["columns"] if c["name"] in late], n)

        result = dict(finished)
        for name in late:
            if name in self.data[label]:
                result[name] = self.data[label][name]
        self.data[label] = result
        if self.additional:
            self.check_additional(table, late=True)
        return n

    def resolve_output_dir(self):
        """
        Resolves the plan's output folder: the template's `{…}` variables
        (date/time/timestamp/project name) are substituted and every path
        segment is sanitized; relative paths are resolved against the folder of
        the project file. Empty -> `output`.
        """
        template = (self.plan.get("output_path") or "").strip() or "output"

        def replace(match):
            token = match.group(1).strip()
            if token in RUN_TIME_VARIABLES:
                return RUN_TIME_VARIABLES[token]()
            if token == "project":
                # One folder name at most: a "/" or ".." in the project name
                # must not add path segments of its own and lead out of the
                # configured folder.
                return re.sub(r"[\\/]+", "_", str(self.plan.get("project_name") or "")).strip(". ")
            return ""

        resolved = re.sub(r"\{([^{}]+)\}", replace, template)
        # Preserve separators (and a leading drive such as `C:`), sanitizing
        # each segment individually.
        parts = re.split(r"([\\/]+)", resolved)
        cleaned = "".join(
            part if re.fullmatch(r"[\\/]+", part) or re.fullmatch(r"[A-Za-z]:", part) else sanitize_path_segment(part)
            for part in parts
            if part
        )
        return os.path.normpath(os.path.join(self.plan.get("project_dir", "."), cleaned or "output"))

    def resolve_template(self, table, n, df, template):
        """
        Substitutes the `{…}` variables of a file name / sheet name template
        (see FILE_NAME_VARIABLES in src/table/model.ts); unknown tokens vanish.
        """

        def replace(match):
            token = match.group(1).strip()
            if token in RUN_TIME_VARIABLES:
                return RUN_TIME_VARIABLES[token]()
            if token == "schema":
                return (table.get("schema") or "").strip()
            if token == "table":
                return table["name"]
            if token == "records":
                return str(n)
            if token.startswith("column:"):
                cname = token[len("column:"):].strip()
                if cname in df.columns and len(df) > 0:
                    value = df[cname].iloc[0]
                    return "" if is_missing(value) else str(value)
                return ""
            return ""

        return re.sub(r"\{([^{}]+)\}", replace, template)

    def resolve_filename(self, table, n, df):
        """Resolves a table's file name template (without extension) for this run."""
        template = (table["output"].get("file_name") or "").strip()
        if not template:
            schema = (table.get("schema") or "").strip()
            template = f"{schema}_{table['name']}" if schema else table["name"]
        return sanitize_filename(self.resolve_template(table, n, df, template))

    def format_dataframe(self, table, df, cfg=None):
        """
        Renders date/time columns as text per the configured formats. `cfg` is
        the file type's own settings block — every format brings its own
        date/timestamp format; without one (the preview grid) the CSV settings
        apply.
        """
        if cfg is None:
            cfg = table["output"].get("csv", {})
        date_fmt = cfg.get("date_format") or "%Y-%m-%d"
        datetime_fmt = cfg.get("datetime_format") or "%Y-%m-%d %H:%M:%S"
        # A shallow copy suffices: below, only whole columns are REASSIGNED
        # (which leaves the original untouched) — a deep copy would needlessly
        # double the memory footprint on large runs.
        out = df.copy(deep=False)
        for column in table["columns"]:
            cname, ctype = column["name"], column.get("type")
            if cname not in out.columns:
                continue
            try:
                if ctype == "date":
                    out[cname] = pd.to_datetime(out[cname]).dt.strftime(date_fmt)
                elif ctype == "datetime":
                    out[cname] = pd.to_datetime(out[cname]).dt.strftime(datetime_fmt)
                elif ctype == "time":
                    series = out[cname]
                    if pd.api.types.is_timedelta64_dtype(series):
                        base = pd.Timestamp("1970-01-01") + series
                        out[cname] = base.dt.strftime("%H:%M:%S")
            except (ValueError, TypeError):
                # Leave values that cannot be read as a date/time (e.g. coming
                # from a custom generator) unchanged.
                pass
        return out

    def visible_frame(self, table, out):
        """
        Drops the hidden columns (hidden = true) — they are generated and
        available up to this point (as an FK source for other tables, for
        {column:...} file names) and are merely not written to the file.
        """
        visible = [c["name"] for c in table["columns"] if not c.get("hidden") and c["name"] in out.columns]
        return out[visible]

    def write_output(self, table, df, n):
        """
        Writes one table in its configured file type and returns the path of the
        file created — or None for the "temp" file type, which generates the
        records without writing anything.
        """
        fmt = (table["output"].get("format") or "csv").strip().lower()
        if fmt == "temp":
            # Temporary table: the records stay in memory for other tables to
            # reference (FK, ctx.table(...)); nothing lands on disk.
            return None
        os.makedirs(self.out_dir, exist_ok=True)
        if fmt.startswith("custom:"):
            return self.write_custom(table, df, n, fmt[len("custom:"):])
        if fmt == "xlsx":
            return self.write_xlsx(table, df, n)
        if fmt == "json":
            return self.write_json(table, df, n)
        if fmt == "xml":
            return self.write_xml(table, df, n)
        if fmt == "fixed":
            return self.write_fixed(table, df, n)
        if fmt == "sql":
            return self.write_sql(table, df, n)
        if fmt == "parquet":
            return self.write_parquet(table, df, n)
        if fmt == "csv":
            return self.write_csv(table, df, n)
        # Not silently as CSV: a file of another type than the one asked for is
        # worse than no file.
        raise RuntimeError(f'Table {table["label"]}: unknown file type "{fmt}"')

    # --- SQL -------------------------------------------------------------------

    def sql_target(self, table, df, cfg):
        """
        Dialect and name of the table an SQL script is for: `(dialect, name as
        the script writes it, plain table name)`. The name is the table's schema
        and name unless the settings give one of their own — a template with
        the variables of the file name, its dots separating the parts.
        """
        dialect = sql_writer.dialect_of(cfg)
        schema, name = (table.get("schema") or "").strip(), table["name"]
        template = str(cfg.get("table_name") or "").strip()
        if template:
            parts = [part.strip() for part in self.resolve_template(table, len(df), df, template).split(".") if part.strip()]
            if parts:
                schema, name = ".".join(parts[:-1]), parts[-1]
        return dialect, sql_writer.qualified_name(dialect, sql_writer.table_parts(dialect, schema, name)), name

    def sql_lines(self, table, df, cfg):
        """The lines of a table's SQL script, from its written columns and their typed values."""
        dialect, name, short_name = self.sql_target(table, df, cfg)
        columns = [c for c in table["columns"] if not c.get("hidden") and c["name"] in df.columns]
        return sql_writer.script(dialect, name, short_name, columns, df, cfg)

    def render_sql(self, table, df, cfg=None):
        """A table's SQL script as text (the preview, and ctx.as_sql of a file generator)."""
        cfg = table["output"].get("sql", {}) if cfg is None else cfg
        newline = "\r\n" if str(cfg.get("line_ending") or "lf").lower() == "crlf" else "\n"
        return "".join(line + newline for line in self.sql_lines(table, df, cfg))

    def write_sql(self, table, df, n):
        """
        Writes one table as an SQL script and returns the path of the file
        created. The script is written line by line as it is rendered — it is
        the largest of the text formats per record.
        """
        cfg = table["output"].get("sql", {})
        path = self.output_path(table, n, self.format_dataframe(table, df, cfg), "sql")
        newline = "\r\n" if str(cfg.get("line_ending") or "lf").lower() == "crlf" else "\n"
        with open(path, "w", encoding=cfg.get("encoding") or "utf-8", newline="") as handle:
            for line in self.sql_lines(table, df, cfg):
                handle.write(line + newline)
        dialect, name, short_name = self.sql_target(table, df, cfg)
        # Remembered for the load script, which is written once all tables are (see write_load_scripts).
        self.sql_tables[table["label"]] = {
            "table": table,
            "dialect": dialect,
            "name": name,
            "short_name": short_name,
            "file": os.path.basename(path),
            "creates": str(cfg.get("create_table") or "none").strip().lower() != "none" and bool(cfg.get("constraints", True)),
        }
        return path

    def write_load_scripts(self):
        """
        Writes, per SQL dialect used in this run, one script that says in which
        order the table files load (parents first) and then adds the foreign
        keys — after the data, so that the files themselves can be loaded in
        any order and a table may even reference itself. Returns the paths.

        A foreign key is only added between two tables that were both written
        as SQL in the same dialect and created by their scripts, and only onto a
        column the database can reference (a primary key or a unique column);
        anything else is named in a comment, so nothing is left out unnoticed.
        """
        by_dialect = {}
        for entry in self.sql_tables.values():
            by_dialect.setdefault(entry["dialect"].name, []).append(entry)
        paths = []
        for dialect_name, entries in by_dialect.items():
            dialect = entries[0]["dialect"]
            lines = [f"-- Load order of the tables written as SQL ({dialect_name}): parents first.", ""]
            for number, entry in enumerate(entries, start=1):
                lines.append(dialect.include.format(entry["file"]) if dialect.include else f"-- {number}. {entry['file']}")
            constraints = []
            for entry in entries:
                if not entry["creates"]:
                    continue
                table = entry["table"]
                for column in table["columns"]:
                    if not column.get("fk") or column.get("hidden") or not column.get("fk_table"):
                        continue
                    parent = self.sql_tables.get(column["fk_table"])
                    reference = f'{table["label"]}.{column["name"]} -> {column["fk_table"]}.{column.get("fk_column")}'
                    if parent is None or parent["dialect"].name != dialect_name:
                        constraints.append(f"-- {reference}: not added, the referenced table is not part of these scripts.")
                        continue
                    # A parent that is only filled (or created without its keys)
                    # lives in the database already, and nothing says that its
                    # column carries the key a foreign key needs: adding one
                    # could make the whole script fail.
                    if not parent["creates"]:
                        constraints.append(f"-- {reference}: not added, the script of the referenced table does not create it with its keys.")
                        continue
                    single, _key = self.unique_plan(parent["table"])
                    if column.get("fk_column") not in single:
                        constraints.append(f"-- {reference}: not added, the referenced column is neither the primary key nor unique.")
                        continue
                    constraints.append(
                        sql_writer.foreign_key(
                            dialect, entry["name"], entry["short_name"], column["name"], parent["name"], column["fk_column"]
                        )
                    )
            if constraints:
                lines += ["", "-- Foreign keys, once every table is loaded.", *constraints]
            name = "load_order.sql" if len(by_dialect) == 1 else f"load_order_{dialect_name}.sql"
            path = os.path.join(self.out_dir, name)
            with open(path, "w", encoding="utf-8", newline="") as handle:
                handle.write("\n".join(lines) + "\n")
            paths.append(path)
        return paths

    # --- Parquet ---------------------------------------------------------------

    def parquet_bytes(self, table, df, cfg):
        """
        The written columns of a table as a Parquet file in memory, each in the
        type its column declares — a date as a date, not as text. A column whose
        values do not fit that type (a custom generator returning words for an
        integer column) is written as text, and the log says so.
        """
        try:
            import pyarrow as pa
            import pyarrow.parquet as pq
        except ImportError:
            emit("error", code="missing-packages", packages=["pyarrow"],
                 message="Missing Python package: pyarrow (required for Parquet output)")
            sys.exit(3)

        unit = str(cfg.get("timestamp_unit") or "us").strip().lower()
        unit = unit if unit in ("s", "ms", "us", "ns") else "us"
        scale = cfg.get("decimal_scale")
        scale = int(scale) if str(scale if scale is not None else "").strip().lstrip("-").isdigit() else None

        def typed(series, ctype):
            if ctype == "integer":
                return pa.array(series, type=pa.int64(), from_pandas=True)
            if ctype == "float" or (ctype == "decimal" and scale is None):
                return pa.array(series, type=pa.float64(), from_pandas=True)
            if ctype == "decimal":
                rounded = pa.array(pd.to_numeric(series).astype(float).round(scale), type=pa.float64(), from_pandas=True)
                return rounded.cast(pa.decimal128(38, scale))
            if ctype == "boolean":
                return pa.array(series, type=pa.bool_(), from_pandas=True)
            if ctype == "date":
                days = pd.to_datetime(series).dt.normalize()
                return pa.array(days, type=pa.timestamp("ns"), from_pandas=True).cast(pa.date32())
            if ctype == "datetime":
                moments = pa.array(pd.to_datetime(series), type=pa.timestamp("ns"), from_pandas=True)
                return moments.cast(pa.timestamp(unit), safe=False)
            if ctype == "time" and pd.api.types.is_timedelta64_dtype(series.dtype):
                micros = (series.dt.total_seconds() * 1_000_000).round().astype("Int64")
                return pa.array(micros, type=pa.int64(), from_pandas=True).cast(pa.time64("us"))
            return as_text(series)

        def as_text(series):
            values = [None if is_missing(value) else str(value) for value in series]
            return pa.array(values, type=pa.string())

        arrays, names = [], []
        for column in table["columns"]:
            name = column["name"]
            if column.get("hidden") or name not in df.columns:
                continue
            series = pd.Series(df[name]).reset_index(drop=True)
            try:
                arrays.append(typed(series, column.get("type") or "string"))
            except (pa.ArrowInvalid, pa.ArrowTypeError, pa.ArrowNotImplementedError, ValueError, TypeError):
                emit("log", table=table["label"],
                     message=f'Column {name}: its values do not fit the data type {column.get("type")} — written as text.')
                arrays.append(as_text(series))
            names.append(name)

        compression = str(cfg.get("compression") or "snappy").strip().lower()
        buffer = io.BytesIO()
        pq.write_table(pa.Table.from_arrays(arrays, names=names), buffer, compression=None if compression == "none" else compression)
        return buffer.getvalue()

    def write_parquet(self, table, df, n):
        """Writes one table as a Parquet file and returns the path of the file created."""
        cfg = table["output"].get("parquet", {})
        path = self.output_path(table, n, self.format_dataframe(table, df, cfg), "parquet")
        with open(path, "wb") as handle:
            handle.write(self.parquet_bytes(table, df, cfg))
        return path

    def output_path(self, table, n, out, extension):
        """Full path of the file to write, from the resolved file name template."""
        return os.path.join(self.out_dir, self.resolve_filename(table, n, out) + "." + extension)

    def render_csv(self, out, cfg, handle, line_ending):
        """
        Writes the (already formatted, visible) records as CSV text into
        `handle` — the one place that knows the CSV settings, shared by the
        file, the preview and ctx.as_csv.

        `line_ending` is what ends a line when the settings name none.
        """
        configured = str(cfg.get("line_ending") or "").strip().lower()
        newline = {"lf": "\n", "crlf": "\r\n"}.get(configured, line_ending)
        token = str(cfg.get("null_token") or "")
        quote_all = cfg.get("quote_all", True)

        true_text = str(cfg.get("bool_true") or "True")
        false_text = str(cfg.get("bool_false") or "False")
        if (true_text, false_text) != ("True", "False"):
            # Reassigning whole columns leaves the caller's frame untouched.
            out = out.copy(deep=False)
            for name in out.columns:
                if pd.api.types.is_bool_dtype(out[name].dtype):
                    out[name] = out[name].map({True: true_text, False: false_text})

        target, na_rep = handle, token
        # Where every value is quoted, a missing one must stand out by NOT being
        # quoted — see NULL_SENTINEL. Except in a file of one column with an
        # empty NULL text: the record would be an empty line there, which CSV
        # readers skip, so it keeps the quotes ("") that say "a record".
        if quote_all and not (token == "" and len(out.columns) == 1):
            target, na_rep = NullTokenWriter(handle, token), NULL_SENTINEL
        out.to_csv(
            target,
            index=False,
            sep=cfg.get("delimiter") or ";",
            decimal=cfg.get("decimal") or ".",
            header=cfg.get("include_header", True),
            quoting=csv_module.QUOTE_ALL if quote_all else csv_module.QUOTE_MINIMAL,
            lineterminator=newline,
            na_rep=na_rep,
        )

    def csv_text(self, out, cfg):
        """The records as CSV text with "\\n" line ends, unless the settings name another one."""
        buffer = io.StringIO()
        self.render_csv(out, cfg, buffer, "\n")
        return buffer.getvalue()

    def write_csv(self, table, df, n):
        """Writes one table as CSV and returns the path of the file created."""
        csv_cfg = table["output"].get("csv", {})
        out = self.format_dataframe(table, df, csv_cfg)
        path = self.output_path(table, n, out, "csv")
        out = self.visible_frame(table, out)
        # newline="" writes the line ends exactly as rendered; without a
        # configured one that is the platform's own, as it always was.
        with open(path, "w", encoding=csv_cfg.get("encoding") or "utf-8", newline="") as handle:
            self.render_csv(out, csv_cfg, handle, os.linesep)
        return path

    def write_xlsx(self, table, df, n):
        """
        Writes one table as an Excel workbook (via pandas/openpyxl) and returns
        the path of the file created: the sheet name comes from its own {…}
        template, the table is placed at the configured start cell, and the
        header row can optionally be frozen and given an auto filter.
        """
        try:
            import openpyxl  # noqa: F401 — only needed as the pandas engine
            from openpyxl.utils import get_column_letter
        except ImportError:
            emit("error", code="missing-packages", packages=["openpyxl"],
                 message="Missing Python package: openpyxl (required for Excel output)")
            sys.exit(3)

        cfg = table["output"].get("xlsx", {})
        out = self.format_dataframe(table, df, cfg)
        path = self.output_path(table, n, out, "xlsx")
        out = self.visible_frame(table, out)

        header = bool(cfg.get("include_header", True))
        start_row, start_col = parse_cell_ref(cfg.get("start_cell"))
        sheet_name = sanitize_sheet_name(self.resolve_template(table, n, out, cfg.get("sheet_name") or "{table}"))

        with pd.ExcelWriter(path, engine="openpyxl") as writer:
            out.to_excel(writer, sheet_name=sheet_name, index=False, header=header,
                         startrow=start_row, startcol=start_col)
            sheet = writer.sheets[sheet_name]
            first_data_row = start_row + (2 if header else 1)
            last_row = start_row + (1 if header else 0) + len(out)
            last_col = start_col + max(1, len(out.columns))
            if header and len(out.columns) > 0:
                if cfg.get("freeze_header", True):
                    # Everything above the first data row stays visible while
                    # scrolling (the columns left of the table are not frozen —
                    # a start cell merely offsets the table, it does not make
                    # those columns a row header).
                    sheet.freeze_panes = f"A{first_data_row}"
                if cfg.get("auto_filter"):
                    sheet.auto_filter.ref = (
                        f"{get_column_letter(start_col + 1)}{start_row + 1}"
                        f":{get_column_letter(last_col)}{max(last_row, start_row + 1)}"
                    )
            if cfg.get("auto_fit_columns", True):
                for index, name in enumerate(out.columns):
                    # openpyxl has no real auto-fit (that needs Excel's own text
                    # metrics) — the widest rendered value is a good enough
                    # approximation, capped so a long text column does not push
                    # everything else off screen.
                    widest = max([len(str(name)) if header else 0]
                                 + [len(str(v)) for v in out[name].head(1000)] + [1])
                    sheet.column_dimensions[get_column_letter(start_col + index + 1)].width = min(60, widest + 2)
        return path

    def write_json(self, table, df, n):
        """Writes one table as JSON (or JSON Lines) per its target structure."""
        cfg = table["output"].get("json", {})
        out = self.format_dataframe(table, df, cfg)
        path = self.output_path(table, n, out, "json")
        text = self.render_json(table, out)
        with open(path, "w", encoding=cfg.get("encoding") or "utf-8", newline="") as handle:
            handle.write(text)
        return path

    def write_xml(self, table, df, n):
        """Writes one table as XML per its target structure."""
        cfg = table["output"].get("xml", {})
        out = self.format_dataframe(table, df, cfg)
        path = self.output_path(table, n, out, "xml")
        text = self.render_xml(table, out)
        with open(path, "w", encoding=cfg.get("encoding") or "utf-8", newline="") as handle:
            handle.write(text)
        return path

    def write_fixed(self, table, df, n):
        """Writes one table as a fixed-length (flat) file per its field layout."""
        cfg = table["output"].get("fixed", {})
        out = self.format_dataframe(table, df, cfg)
        path = self.output_path(table, n, out, "txt")
        text = self.render_fixed(table, out)
        # newline="" keeps the line ending exactly as rendered — otherwise
        # Python would translate "\n" to the platform default and a file meant
        # to be LF would silently become CRLF on Windows.
        with open(path, "w", encoding=cfg.get("encoding") or "utf-8", newline="") as handle:
            handle.write(text)
        return path

    def custom_writer(self, name):
        """Compiles a `.filegen` write method from the code shipped in the plan (once per run)."""
        defn = self.file_generators.get(name)
        if defn is None:
            raise RuntimeError(f'File generator "{name}" was not found')
        if "function" not in defn:
            namespace = {"np": np, "pd": pd}
            source = f'def write(df, ctx):\n{indent_body(defn.get("write"))}\n'
            try:
                exec(compile(source, f"<filegen:{name}>", "exec"), namespace)
            except SyntaxError as err:
                raise RuntimeError(f'File generator "{name}": syntax error in code ({err})') from err
            defn["function"] = namespace["write"]
        return defn["function"]

    def file_generator_params(self, table, defn):
        """
        The values a table hands its file generator as ctx.params: every
        parameter the generator declares by name — "" where the table sets
        none — plus whatever else the table holds.
        """
        values = {str(key): str(value) for key, value in (table["output"].get("params") or {}).items()}
        return {**{str(p["name"]): "" for p in defn.get("parameters") or [] if p.get("name")}, **values}

    def write_custom(self, table, df, n, name):
        """
        Hands the finished records to a custom file generator and writes what it
        returns: `str` with the table's encoding, `bytes` unchanged (that is how
        a binary format such as Excel gets out).
        """
        defn = self.file_generators.get(name)
        if defn is None:
            raise RuntimeError(
                f'Table {table["label"]}: file generator "{name}" was not found'
            )
        write = self.custom_writer(name)
        # The frame the generator sees is the one the built-in writers would see:
        # dates formatted, hidden columns dropped.
        out = self.visible_frame(table, self.format_dataframe(table, df, table["output"].get("csv", {})))
        # The declared extension is file content like the name template: it
        # must not carry a path ("txt/../../x") into the file name.
        extension = sanitize_filename((defn.get("extension") or "txt").strip().lstrip(".") or "txt")
        path = self.output_path(table, n, out, extension)

        # ctx.file_name: the resolved name without its extension.
        ctx = FileContext(
            self, table, n, os.path.splitext(os.path.basename(path))[0],
            typed=self.visible_frame(table, df), params=self.file_generator_params(table, defn),
        )
        result = write(out, ctx)
        if isinstance(result, (bytes, bytearray)):
            with open(path, "wb") as handle:
                handle.write(result)
        else:
            encoding = table["output"].get("csv", {}).get("encoding") or "utf-8"
            with open(path, "w", encoding=encoding, newline="") as handle:
                handle.write("" if result is None else str(result))
        return path

    def fixed_fields(self, table, cfg):
        """
        The configured field layout — or, while none has been set up, one field
        per written column with the default width (the counterpart of
        fixedFieldsFromColumns in src/table/model.ts).
        """
        fields = cfg.get("fields") or []
        if fields:
            return fields
        return [
            {"column": c["name"], "width": 20, "align": "left", "pad": " "}
            for c in table["columns"]
            if not c.get("hidden") and str(c.get("name") or "").strip()
        ]

    def render_fixed(self, table, out):
        """Renders the (already formatted) records as fixed-length lines."""
        cfg = table["output"].get("fixed", {})
        fields = self.fixed_fields(table, cfg)
        truncate = bool(cfg.get("truncate", True))
        newline = "\r\n" if str(cfg.get("line_ending") or "lf").lower() == "crlf" else "\n"
        decimal = cfg.get("decimal") or "."

        lines = []
        if cfg.get("include_header"):
            # The header carries the column names through exactly the same
            # padding, so it lines up with the data below it.
            lines.append("".join(pad_fixed(str(f.get("column") or ""), f, truncate) for f in fields))
        for row in records_of(out):
            lines.append(
                "".join(pad_fixed(fixed_text(row.get(str(f.get("column") or "")), decimal), f, truncate) for f in fields)
            )
        return "".join(line + newline for line in lines)

    def file_tables(self, table):
        """
        Labels of the tables that have to exist when this table's file is
        written: the ones it nests (see embedded_tables) and the ones its file
        generator reads through its parameters (`table_refs` of the output).
        They play no part in the order of generation — the file waits for them.
        """
        refs = set(table["output"].get("table_refs") or [])
        refs.discard(table["label"])
        return self.embedded_tables(table) | refs

    def embedded_tables(self, table):
        """
        Labels of the tables whose records this table's file holds inside its
        own records (`children` nodes of its target structure, at any depth).
        Only a file type that writes a structure embeds anything; a custom
        file generator may use either structure, so both count for it.
        """
        fmt = (table["output"].get("format") or "csv").strip().lower()
        if fmt in ("json", "xml"):
            trees = [table["output"].get(fmt, {}).get("nodes") or []]
        elif fmt.startswith("custom:"):
            trees = [table["output"].get(kind, {}).get("nodes") or [] for kind in ("json", "xml")]
        else:
            return set()
        found = set()

        def walk(nodes):
            for node in nodes or []:
                if node.get("kind") == "children" and node.get("table"):
                    found.add(node["table"])
                walk(node.get("children"))

        for tree in trees:
            walk(tree)
        return found

    def table_frame(self, table):
        """All columns of a generated table as a frame — from memory if it is the one in work, else from the store."""
        columns = {}
        for column in table["columns"]:
            values = self.values(table["label"], column["name"])
            if values is None:
                return None
            columns[column["name"]] = pd.Series(values).reset_index(drop=True)
        return pd.DataFrame(columns)

    def attach_children(self, table, nodes, rows, cfg, leaf_kind):
        """
        Puts the child records of every `children` node into the records they
        belong to, so that the writers (json_node_value, xml_render_node) find
        them in the row they are writing.

        A `children` node names a table and the foreign key column of it
        (`via`) that points at the table being written. The child records are
        read once per node, formatted with the settings of the file they go
        into (dates read the same on every level), and handed out by key; what
        a child record looks like is the node's own sub-structure — or, without
        one, one value per written column of the child table. Children of
        children are attached the same way, one level down.
        """
        for node in nodes or []:
            kind = node.get("kind")
            if kind in ("object", "array"):
                self.attach_children(table, node.get("children"), rows, cfg, leaf_kind)
                continue
            if kind != "children":
                continue
            name = node.get("name") or node.get("table") or "?"
            child = self.tables.get(node.get("table"))
            if child is None:
                raise RuntimeError(
                    f'Table {table["label"]}: the child records "{name}" come from table '
                    f'"{node.get("table")}", which is not part of the run'
                )
            via = str(node.get("via") or "")
            link = next((c for c in child["columns"] if c["name"] == via), None)
            if link is None or not link.get("fk") or link.get("fk_table") != table["label"]:
                raise RuntimeError(
                    f'Table {table["label"]}: the child records "{name}" need a foreign key column of '
                    f'{child["label"]} that points at {table["label"]} — "{via}" is none'
                )
            frame = self.table_frame(child)
            if frame is None:
                raise RuntimeError(f'Table {table["label"]}: the records of {child["label"]} are not available (yet)')
            child_rows = records_of(self.format_dataframe(child, frame, cfg))
            shape = node.get("children") or self.structure_nodes(child, {}, leaf_kind)
            self.attach_children(child, shape, child_rows, cfg, leaf_kind)

            groups = {}
            for child_row in child_rows:
                key = child_row.get(via)
                if key is not None:
                    groups.setdefault(join_key(key), []).append(child_row)
            # One key per node object: the same child table may be nested twice.
            slot = f"\x00children:{id(node)}"
            parent_key = link.get("fk_column")
            for row in rows:
                key = row.get(parent_key)
                row[slot] = [] if key is None else groups.get(join_key(key), [])
            node[CHILD_SLOT] = slot
            node[CHILD_NODES] = shape

    def structure_nodes(self, table, cfg, leaf_kind="value"):
        """
        The configured target structure of a table — or, while none has been set
        up, a flat fallback with one mapped leaf per written column, so that
        switching a table to JSON/XML produces sensible output right away (the
        counterpart of structureFromColumns in src/table/model.ts).
        """
        nodes = cfg.get("nodes") or []
        if nodes:
            return nodes
        return [
            {"name": c["name"], "kind": leaf_kind, "value_type": "auto",
             "source_kind": "column", "source": c["name"], "children": []}
            for c in table["columns"]
            if not c.get("hidden") and str(c.get("name") or "").strip()
        ]

    def render_json(self, table, out):
        """Renders the (already formatted) records as a JSON document."""
        cfg = table["output"].get("json", {})
        nodes = self.structure_nodes(table, cfg)
        # JSON and XML are record-shaped formats: unlike CSV they cannot be
        # written straight from the vectorized frame, so the values are taken
        # row by row here.
        omit_nulls = bool(cfg.get("omit_nulls"))
        root_node = {"kind": "object", "children": nodes}
        rows = records_of(out)
        self.attach_children(table, nodes, rows, cfg, "value")
        records = [json_node_value(root_node, row, omit_nulls) for row in rows]

        indent = max(0, int(cfg.get("indent") or 0))
        ensure_ascii = bool(cfg.get("ascii_only"))
        if cfg.get("json_lines"):
            # JSON Lines: one record per line, always compact — an indented
            # object would span several lines and break the format.
            return "".join(json.dumps(r, ensure_ascii=ensure_ascii) + "\n" for r in records)
        root_name = str(cfg.get("root_name") or "").strip()
        document = {root_name: records} if root_name else records
        return json.dumps(document, ensure_ascii=ensure_ascii, indent=indent or None) + "\n"

    def render_xml(self, table, out):
        """Renders the (already formatted) records as an XML document."""
        cfg = table["output"].get("xml", {})
        nodes = self.structure_nodes(table, cfg, leaf_kind="value")
        root = sanitize_xml_name(cfg.get("root_element") or "rows")
        record = sanitize_xml_name(cfg.get("record_element") or "row")
        indent = max(0, int(cfg.get("indent") or 0))
        step = " " * indent
        newline = "\n" if indent else ""

        parts = []
        if cfg.get("declaration", True):
            parts.append(f'<?xml version="1.0" encoding="{cfg.get("encoding") or "utf-8"}"?>' + (newline or "\n"))
        nulls = str(cfg.get("null_handling") or "empty").strip().lower()
        # xsi:nil only means something where its namespace is declared.
        namespace = ' xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"' if nulls == "nil" else ""
        parts.append(f"<{root}{namespace}>{newline}")
        rows = records_of(out)
        self.attach_children(table, nodes, rows, cfg, "value")
        for row in rows:
            parts.extend(xml_element(record, nodes, row, 1, step, newline, nulls))
        parts.append(f"</{root}>\n")
        return "".join(parts)

    def render_preview_text(self, table, df):
        """
        The preview records as the configured file type would write them — for
        JSON/XML and fixed length, where the document itself (or the column
        alignment) is what needs checking; `None` for CSV/Excel, whose preview
        is the value grid.
        """
        fmt = (table["output"].get("format") or "csv").strip().lower()
        if fmt == "temp":
            # Nothing is written for a temporary table, so there is no file to show.
            return None
        if fmt == "json":
            return self.render_json(table, self.format_dataframe(table, df, table["output"].get("json", {})))
        if fmt == "xml":
            return self.render_xml(table, self.format_dataframe(table, df, table["output"].get("xml", {})))
        if fmt == "fixed":
            return self.render_fixed(table, self.format_dataframe(table, df, table["output"].get("fixed", {})))
        if fmt == "csv":
            csv_cfg = table["output"].get("csv", {})
            out = self.visible_frame(table, self.format_dataframe(table, df, csv_cfg))
            return self.csv_text(out, csv_cfg)
        if fmt == "sql":
            return self.render_sql(table, df)
        if fmt.startswith("custom:"):
            # Run the custom writer over the preview records so its output can be
            # checked without writing anything.
            name = fmt[len("custom:"):]
            if name not in self.file_generators:
                return None
            out = self.visible_frame(table, self.format_dataframe(table, df, table["output"].get("csv", {})))
            ctx = FileContext(
                self, table, len(out), "preview",
                typed=self.visible_frame(table, df), params=self.file_generator_params(table, self.file_generators[name]),
            )
            result = self.custom_writer(name)(out, ctx)
            if isinstance(result, (bytes, bytearray)):
                # A binary format has nothing readable to show — report its size
                # instead of dumping raw bytes into the dialog.
                return f"<{len(result)} bytes>"
            return "" if result is None else str(result)
        return None

    # --- Set operations ---------------------------------------------------------

    def set_tables(self):
        """
        Labels of the tables the set operations of the plan read — the ones they
        combine, and the ones the file generator of their output reads. They are
        kept until the set operations are computed, after the last table.
        """
        labels = set()
        for definition in self.sets:
            labels |= {operand["table"] for operand in definition.get("operands") or []}
            labels |= set(definition["output"].get("table_refs") or [])
        return labels & set(self.tables)

    def operand_frame(self, definition, operand):
        """
        The records one table brings into a set operation: its source columns,
        named as the result columns they supply. Read the way a later table
        would read them (see store_frame), so that a date compares equal to a
        date whichever generator produced it.
        """
        label = operand["table"]
        columns = {}
        for result, source in zip(definition["columns"], operand.get("columns") or []):
            values = self.values(label, source)
            if values is None:
                raise RuntimeError(
                    f'Set operation {definition["label"]}: column "{source}" of table "{label}" is not available — '
                    f'the table has to be part of the run'
                )
            columns[result["name"]] = pd.Series(values).reset_index(drop=True)
        return self.store_frame(definition, pd.DataFrame(columns))

    @staticmethod
    def combine_set(operation, left, right):
        """
        Combines the result so far with the records of one more table:

        - union: the records of both, each distinct record once.
        - union_all: the records of both as they are.
        - intersect: the distinct records of the result so far that the table holds too.
        - minus: the distinct records of the result so far that the table does not hold.

        Two records are the same when they agree in every column (see
        set_key_part). The order is that of the result so far, followed — for a
        union — by what the table adds.
        """
        if operation in ("union", "union_all"):
            # A table without records adds nothing — and would only cost the
            # other one its column types on the way through concat.
            parts = [frame for frame in (left, right) if len(frame) > 0]
            combined = pd.concat(parts, ignore_index=True) if len(parts) > 1 else (parts[0] if parts else left).reset_index(drop=True)
            return combined if operation == "union_all" else distinct_rows(combined)
        left_keys = set_keys(left)
        other = set(set_keys(right))
        if operation == "intersect":
            keep = np.fromiter((key in other for key in left_keys), dtype=bool, count=len(left_keys))
        elif operation == "minus":
            keep = np.fromiter((key not in other for key in left_keys), dtype=bool, count=len(left_keys))
        else:
            raise RuntimeError(f'Unknown set operation "{operation}"')
        kept = left[keep].reset_index(drop=True)
        return distinct_rows(kept, [key for key, wanted in zip(left_keys, keep) if wanted])

    def set_frame(self, definition):
        """The records of a set operation: its tables combined from the first to the last."""
        result = None
        for operand in definition.get("operands") or []:
            frame = self.operand_frame(definition, operand)
            if result is None:
                result = frame
                continue
            result = self.combine_set((operand.get("operation") or "union").strip().lower(), result, frame)
        if result is None:
            result = pd.DataFrame({column["name"]: [] for column in definition["columns"]})
        # A column two tables fill with different kinds of values (numbers from
        # one, text from the other) is a column of plain objects afterwards.
        return result.reset_index(drop=True)

    def store_frame(self, table, df):
        """
        A finished table as it goes into the store.

        Whatever store a run uses, a later table has to read the same values
        back. DuckDB turns a column of Python date objects (as Faker and custom
        code return them) into timestamps and one of Decimal objects into
        floats on the way through, while the memory store would hand both back
        untouched — so they are converted here, for both stores alike.
        """
        out = df.copy(deep=False)
        for name in out.columns:
            series = out[name]
            if series.dtype != object:
                continue
            first = next((value for value in series if not is_missing(value)), None)
            try:
                if isinstance(first, date):
                    out[name] = pd.to_datetime(series)
                elif isinstance(first, Decimal):
                    out[name] = series.astype(float)
            except (ValueError, TypeError):
                # Mixed content that is not all dates or numbers stays as it is.
                pass
        return out

    def run(self):
        """Runs the whole plan: every table in dependency order, then the output."""
        ordered = self.sorted_tables()
        preview = self.plan.get("preview")
        self.out_dir = self.resolve_output_dir()
        # Seed and reference date together are what repeats this run — reported
        # also when the plan named neither, so they can be entered afterwards.
        # The set operations come after the tables and count like them: for the
        # progress of a run, each is one more thing that gets a file.
        total = len(ordered) + len(self.sets)
        set_tables = self.set_tables()
        emit(
            "start",
            tables=total,
            seed=self.seed,
            seed_fixed=self.seed_fixed,
            reference_date=self.reference.isoformat(timespec="seconds"),
        )
        emit("log", table="", message=f"Storing generated tables via {self.store.name}.")
        files = []
        # A table whose file nests the records of other tables (see
        # embedded_tables) cannot be written when it is generated: its children
        # point at it, so they come later. It waits here until they exist — and
        # so does one whose file generator reads another table (see file_tables).
        embeds = {t["label"]: self.file_tables(t) & set(self.tables) for t in ordered}
        generated = set()
        waiting = []
        preview_frame = None
        # Tables whose late columns are still to come (see late_columns), with
        # the columns they have so far, and the tables that exist by now.
        unfinished = {}
        started = set()

        def complete(table, n, index):
            """A table has all its columns: it is written (or waits for what it nests) and handed to the store."""
            nonlocal preview_frame
            label = table["label"]
            # Keep the column order of the table definition.
            df = pd.DataFrame({c["name"]: self.data[label][c["name"]] for c in table["columns"]})
            if preview:
                # Preview mode: write nothing, and keep every table in memory —
                # the target table is reported back once all of them exist,
                # since its document may nest records of tables that follow it.
                if label == preview.get("table"):
                    preview_frame = (table, df.head(int(preview.get("limit", 20))))
                return
            generated.add(label)
            deferred = bool(embeds[label] - generated)
            path = None if deferred else self.write_output(table, df, n)
            # The table is finished: hand it to the store and drop the working
            # copy, so only the table being generated is ever held in memory.
            self.store.put(label, self.store_frame(table, df))
            if deferred:
                # Kept as generated rather than read back from the store: the
                # file is to hold exactly what a table written at once would.
                waiting.append((table, df, n))
            del df
            self.data.pop(label, None)
            if path is not None:
                files.append({"table": label, "file": path, "records": n})
            # table_done is reported either way, so the progress indicator and
            # the record counts of the ER diagram stay complete.
            emit("table_done", table=label, file=path or "", records=n, index=index, total=total, deferred=deferred)
            # Whatever waited for this table and has all its children now.
            for entry in [e for e in waiting if not (embeds[e[0]["label"]] - generated)]:
                waiting.remove(entry)
                parent, parent_df, parent_n = entry
                written = self.write_output(parent, parent_df, parent_n)
                if written is not None:
                    files.append({"table": parent["label"], "file": written, "records": parent_n})
                emit("table_written", table=parent["label"], file=written or "", records=parent_n)

        for index, table in enumerate(ordered):
            label = table["label"]
            emit("table_start", table=label, index=index, total=total)
            # ...and once more where relationships of other tables are missing records in it.
            n = self.fill_missing(table, self.run_table(table))
            started.add(label)
            if label in self.unfinished:
                # Some of its columns wait for tables that follow. What is
                # there is handed on as it is: those tables read it.
                late = [c["name"] for c in table["columns"] if c["name"] in self.late_columns(table)]
                missing = sorted(self.table_dependencies(table, late=True) - started)
                emit(
                    "log",
                    table=label,
                    message=(
                        f'{", ".join(late)}: filled in once {", ".join(missing)} exist'
                        f'{"s" if len(missing) == 1 else ""}.'
                        if missing
                        else f'{", ".join(late)}: filled in afterwards.'
                    ),
                )
                unfinished[label] = (table, n, index, self.data[label])
                if not preview:
                    self.store.put(label, self.store_frame(table, pd.DataFrame(dict(self.data[label]))))
                    self.data.pop(label, None)
            else:
                complete(table, n, index)
            # Whatever waited for this table: its late columns can be added now.
            for other in [l for l, e in unfinished.items() if self.table_dependencies(e[0], late=True) <= started]:
                other_table, other_n, other_index, columns = unfinished.pop(other)
                self.finish_table(other_table, columns)
                complete(other_table, other_n, other_index)
            # A table that still waits needs its children, and one that is yet
            # to come may nest a table that is already there.
            needed = set()
            for parent, _df, _n in waiting:
                needed |= embeds[parent["label"]]
            for later in ordered[index + 1:]:
                needed |= embeds[later["label"]]
            # So does a table whose late columns are still to come: everything
            # it reads, and what it has so far for the others to read.
            for other_table, _n, _index, _columns in unfinished.values():
                needed.add(other_table["label"])
                needed |= self.reachable_tables(other_table)
            # What a set operation reads is combined after the last table.
            needed |= set_tables
            self.release_unneeded(ordered, index, needed)
        for offset, definition in enumerate(self.sets):
            label = definition["label"]
            if preview and label != preview.get("table"):
                # Only the set operation asked for is of interest to a preview.
                continue
            index = len(ordered) + offset
            emit("table_start", table=label, index=index, total=total, kind="set")
            frame = self.set_frame(definition)
            n = len(frame)
            if preview:
                preview_frame = (definition, frame.head(int(preview.get("limit", 20))))
                continue
            # Written right away: every table it could read exists by now.
            path = self.write_output(definition, frame, n)
            if path is not None:
                files.append({"table": label, "file": path, "records": n})
            emit("table_done", table=label, file=path or "", records=n, index=index, total=total, deferred=False, kind="set")
            del frame
        if preview_frame is not None:
            table, limited = preview_frame
            out = self.format_dataframe(table, limited)
            emit(
                "preview",
                table=table["label"],
                columns=[c["name"] for c in table["columns"]],
                # A missing value is reported as null, not as text: the
                # grid shows it as what it is instead of "nan" or "".
                rows=[[None if is_missing(v) else str(v) for v in row] for row in out.itertuples(index=False)],
                # For JSON/XML the mapping tab shows the rendered
                # document itself instead of a value grid.
                text=self.render_preview_text(table, limited),
            )
        if not preview:
            # Files that belong to the run as a whole rather than to one table —
            # reported apart from `files`, which holds one entry per table.
            extra_files = self.write_load_scripts()
            emit("done", files=files, output_dir=self.out_dir, extra_files=extra_files)


# The built-in generators with parameters of their own, by the `id` a table
# definition names them with (see src/generator/builtins/index.ts).
BUILTIN_GENERATORS = {
    "date-range": Runner.gen_date_range,
    "datetime-range": Runner.gen_datetime_range,
    "time-range": Runner.gen_time_range,
    "date-offset": Runner.gen_date_offset,
    "sequence": Runner.gen_sequence,
    "normal": Runner.gen_normal,
    "choice": Runner.gen_choice,
    "constant": Runner.gen_constant,
    "pattern": Runner.gen_pattern,
    "related": Runner.gen_related,
}


def main():
    """
    Entry point: reads the plan file passed as the first argument and runs it.
    The optional second argument is the folder for temporary files (see
    open_store).
    """
    if len(sys.argv) < 2:
        fail("Usage: generate.py <plan.json> [<temp folder>]")
    try:
        with open(sys.argv[1], encoding="utf-8") as handle:
            plan = json.load(handle)
    except (OSError, json.JSONDecodeError) as err:
        fail(f"Unable to read plan file: {err}")
    runner = Runner(plan, sys.argv[2] if len(sys.argv) > 2 else None)
    try:
        runner.run()
    except RuntimeError as err:
        # Include the traceback even for "expected" errors — for failures in
        # custom generator code it points at the offending line
        # (<tdgen:name> frames), see the output channel in the extension host.
        fail(err, traceback=traceback.format_exc())
    except Exception as err:  # noqa: BLE001 — report every unexpected exception cleanly as an event
        fail(f"{type(err).__name__}: {err}", traceback=traceback.format_exc())
    finally:
        # Removes the temporary DuckDB database (a no-op for the memory store).
        runner.store.close()


if __name__ == "__main__":
    main()
