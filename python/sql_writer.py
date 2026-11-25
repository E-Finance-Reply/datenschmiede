# Datenschmiede — SQL output: INSERT scripts, optionally with CREATE TABLE.
#
# Used by generate.py for the file type "sql". Everything a database flavour
# does differently lives in ONE record per dialect (see DIALECTS): how names and
# texts are quoted, how truth values, dates and times are written, what the data
# types are called, how many rows one INSERT may carry and how constraints are
# spelled. A further dialect is one more record, not another code path.
#
# Kept apart from generate.py because it needs nothing of a run: it turns a
# table definition and a frame of typed values into text.

import hashlib
import re
from dataclasses import dataclass, field

import numpy as np
import pandas as pd


def _double(quote):
    """An escaper that doubles the closing quote of an identifier (`a"b` -> `a""b`)."""
    return lambda name: name.replace(quote, quote + quote)


def _ansi_text(text):
    return "'" + text.replace("'", "''") + "'"


def _mysql_text(text):
    # A backslash starts an escape in MySQL's default mode, so it is doubled.
    return "'" + text.replace("\\", "\\\\").replace("'", "''") + "'"


def _sqlserver_text(text):
    # N'…' keeps characters outside the code page of the database.
    return "N'" + text.replace("'", "''") + "'"


def _bigquery_text(text):
    # No doubled quotes and no raw line breaks inside a BigQuery string.
    escaped = text.replace("\\", "\\\\").replace("'", "\\'").replace("\n", "\\n").replace("\r", "\\r").replace("\t", "\\t")
    return "'" + escaped + "'"


@dataclass(frozen=True)
class Dialect:
    """What one database flavour does its own way."""

    name: str
    # Identifiers: opening and closing quote; the closing one is doubled inside a name.
    quote_open: str = '"'
    quote_close: str = '"'
    # How many name parts may stand before the table name (schema, or database
    # and schema). Further parts of a table's schema are joined with "_".
    qualifier_parts: int = 2
    # BigQuery quotes a whole path once (`project.dataset.table`) instead of each part.
    quote_path_as_one: bool = False
    text: callable = _ansi_text
    true: str = "TRUE"
    false: str = "FALSE"
    # Literal forms; {} is the formatted value.
    date: str = "DATE '{}'"
    timestamp: str = "TIMESTAMP '{}'"
    timestamp_format: str = "%Y-%m-%d %H:%M:%S"
    time: str = "TIME '{}'"
    json: str = ""  # a prefix such as "JSON " in front of the text literal
    # Data type per column type of a table definition.
    types: dict = field(default_factory=dict)
    # Rows one INSERT carries by default, and the most the database accepts (0 = no limit).
    default_rows: int = 1000
    max_rows: int = 0
    drop: str = "DROP TABLE IF EXISTS {};"
    begin: str = "BEGIN;"
    commit: str = "COMMIT;"
    # Written once at the top of a script, and after every so many statements (0 = never).
    preamble: str = ""
    batch_separator: str = ""
    batch_statements: int = 0
    # Appended to PRIMARY KEY / FOREIGN KEY where the database does not enforce them.
    constraint_suffix: str = ""
    supports_unique: bool = True
    # How a load script includes a table's file ({} = file name); "" where there is no such command.
    include: str = ""


_ANSI_TYPES = {
    "string": "VARCHAR(255)",
    "email": "VARCHAR(255)",
    "text": "CLOB",
    "integer": "BIGINT",
    "float": "DOUBLE PRECISION",
    "decimal": "DECIMAL(18,4)",
    "boolean": "BOOLEAN",
    "date": "DATE",
    "datetime": "TIMESTAMP",
    "time": "TIME",
    "uuid": "CHAR(36)",
    "json": "CLOB",
}

DIALECTS = {
    "ansi": Dialect(
        name="ansi",
        types=_ANSI_TYPES,
        # One row per statement: the multi-row form is in the standard, but not
        # in every database that claims to follow it.
        default_rows=1,
        drop="DROP TABLE {};",
        begin="START TRANSACTION;",
    ),
    "bigquery": Dialect(
        name="bigquery",
        quote_open="`",
        quote_close="`",
        quote_path_as_one=True,
        text=_bigquery_text,
        timestamp="DATETIME '{}'",
        json="JSON ",
        types={
            **_ANSI_TYPES,
            "string": "STRING",
            "email": "STRING",
            "text": "STRING",
            "integer": "INT64",
            "float": "FLOAT64",
            "decimal": "NUMERIC",
            "boolean": "BOOL",
            "datetime": "DATETIME",
            "uuid": "STRING",
            "json": "JSON",
        },
        default_rows=500,
        begin="BEGIN TRANSACTION;",
        commit="COMMIT TRANSACTION;",
        constraint_suffix=" NOT ENFORCED",
        supports_unique=False,
    ),
    "postgres": Dialect(
        name="postgres",
        qualifier_parts=1,
        types={**_ANSI_TYPES, "text": "TEXT", "decimal": "NUMERIC(18,4)", "uuid": "UUID", "json": "JSONB"},
        include="\\i {}",
    ),
    "sqlserver": Dialect(
        name="sqlserver",
        quote_open="[",
        quote_close="]",
        text=_sqlserver_text,
        true="1",
        false="0",
        date="'{}'",
        timestamp="'{}'",
        timestamp_format="%Y-%m-%dT%H:%M:%S",
        time="'{}'",
        types={
            **_ANSI_TYPES,
            "string": "NVARCHAR(255)",
            "email": "NVARCHAR(255)",
            "text": "NVARCHAR(MAX)",
            "float": "FLOAT",
            "boolean": "BIT",
            "datetime": "DATETIME2",
            "uuid": "UNIQUEIDENTIFIER",
            "json": "NVARCHAR(MAX)",
        },
        # More than 1000 rows in one VALUES list are refused.
        max_rows=1000,
        begin="BEGIN TRANSACTION;",
        preamble="SET NOCOUNT ON;",
        batch_separator="GO",
        batch_statements=100,
        include=":r {}",
    ),
    "mysql": Dialect(
        name="mysql",
        quote_open="`",
        quote_close="`",
        qualifier_parts=1,
        text=_mysql_text,
        date="'{}'",
        timestamp="'{}'",
        time="'{}'",
        types={**_ANSI_TYPES, "text": "TEXT", "float": "DOUBLE", "datetime": "DATETIME", "json": "JSON"},
        begin="START TRANSACTION;",
        include="SOURCE {};",
    ),
}


def dialect_of(cfg):
    """The dialect a table's SQL settings name; anything unknown is plain ANSI."""
    return DIALECTS.get(str((cfg or {}).get("dialect") or "ansi").strip().lower(), DIALECTS["ansi"])


def quote_name(dialect, name):
    """One identifier, always quoted: never wrong, and no list of reserved words to keep."""
    return dialect.quote_open + _double(dialect.quote_close)(str(name)) + dialect.quote_close


def table_parts(dialect, schema, name):
    """
    The name parts a table is addressed by: its schema segments (`shop.core`)
    and its name. A database that allows fewer parts in front of the table than
    the schema has gets the surplus ones joined with "_" ("shop_core"."orders")
    — the table stays addressable and no part is silently lost.
    """
    qualifiers = [part for part in str(schema or "").split(".") if part.strip()]
    surplus = len(qualifiers) - dialect.qualifier_parts
    if surplus > 0:
        qualifiers = ["_".join(qualifiers[: surplus + 1]), *qualifiers[surplus + 1:]]
    return [*qualifiers, str(name)]


def qualified_name(dialect, parts):
    """The parts of a table name as the dialect writes them."""
    if dialect.quote_path_as_one:
        return quote_name(dialect, ".".join(parts))
    return ".".join(quote_name(dialect, part) for part in parts)


def constraint_name(prefix, *names):
    """
    A constraint name from the names it is about, cut to what every database
    accepts; a cut name gets a short hash of the full one, so two long names
    do not end up as the same constraint.
    """
    full = "_".join([prefix, *(re.sub(r"\W+", "_", str(name)) for name in names)])
    if len(full) <= 60:
        return full
    return full[:51] + "_" + hashlib.sha1(full.encode("utf-8")).hexdigest()[:8]


def _text_literals(dialect, series, prefix=""):
    return series.map(lambda value: prefix + dialect.text(str(value)))


def literals(dialect, series, ctype):
    """
    The values of one column as SQL literals (a Series of text), NULL for a
    missing value. The column's data type decides the form — as long as the
    values really are of that type: a column declared as a number that holds
    text (from a custom generator, say) is written as text rather than as
    something the database would refuse.
    """
    series = pd.Series(series).reset_index(drop=True)
    missing = series.isna().to_numpy()
    result = pd.Series(["NULL"] * len(series), dtype=object)
    present = series[~missing]
    if len(present) == 0:
        return result

    numeric = pd.api.types.is_numeric_dtype(series.dtype) and not pd.api.types.is_bool_dtype(series.dtype)
    if pd.api.types.is_bool_dtype(series.dtype):
        rendered = present.map(lambda value: dialect.true if bool(value) else dialect.false)
    elif ctype == "integer" and numeric and pd.api.types.is_integer_dtype(series.dtype):
        rendered = present.astype(np.int64).astype(str)
    elif ctype in ("integer", "float", "decimal") and numeric:
        values = present.astype(float)
        # Neither NaN nor an infinity exists as a number in SQL.
        rendered = values.map(repr).where(np.isfinite(values.to_numpy()), "NULL")
    elif ctype == "date" and pd.api.types.is_datetime64_any_dtype(series.dtype):
        rendered = present.dt.strftime("%Y-%m-%d").map(dialect.date.format)
    elif ctype == "datetime" and pd.api.types.is_datetime64_any_dtype(series.dtype):
        rendered = present.dt.strftime(dialect.timestamp_format).map(dialect.timestamp.format)
    elif pd.api.types.is_datetime64_any_dtype(series.dtype):
        # A moment in a column that is neither: written as text, in the standard form.
        rendered = _text_literals(dialect, present.dt.strftime("%Y-%m-%d %H:%M:%S"))
    elif pd.api.types.is_timedelta64_dtype(series.dtype):
        clock = (pd.Timestamp("1970-01-01") + present).dt.strftime("%H:%M:%S")
        rendered = clock.map(dialect.time.format) if ctype == "time" else _text_literals(dialect, clock)
    elif ctype == "json":
        rendered = _text_literals(dialect, present, dialect.json)
    else:
        rendered = _text_literals(dialect, present)
    result[~missing] = rendered.to_numpy()
    return result


def create_table(dialect, name, short_name, columns, constraints=True):
    """
    The CREATE TABLE statement of a table: one line per written column, the
    primary key and — where the database knows them — unique columns. `name`
    is the table as the statement addresses it, `short_name` its plain name
    (constraint names are built from it). Foreign keys are deliberately not
    part of it: they would force an order on loading the files, and a table
    referencing itself could not be created at all in one step. They go into
    the load script (see foreign_key).
    """
    lines = []
    keys = [column["name"] for column in columns if column.get("pk")]
    for column in columns:
        sql_type = dialect.types.get(column.get("type") or "string", dialect.types["string"])
        # NOT NULL only where it certainly holds: a primary key never is empty.
        not_null = " NOT NULL" if column.get("pk") else ""
        lines.append(f"  {quote_name(dialect, column['name'])} {sql_type}{not_null}")
    comments = []
    if constraints:
        if keys:
            names = ", ".join(quote_name(dialect, key) for key in keys)
            lines.append(f"  PRIMARY KEY ({names}){dialect.constraint_suffix}")
        for column in columns:
            if not column.get("unique") or (len(keys) == 1 and column["name"] == keys[0]):
                continue
            if dialect.supports_unique:
                unique = constraint_name("uq", short_name, column["name"])
                lines.append(f"  CONSTRAINT {quote_name(dialect, unique)} UNIQUE ({quote_name(dialect, column['name'])})")
            else:
                comments.append(f"-- {column['name']} is unique; {dialect.name} has no constraint to say so.")
    return "\n".join([*comments, f"CREATE TABLE {name} (", ",\n".join(lines), ");"])


def foreign_key(dialect, name, short_name, column, parent, parent_column):
    """The statement that adds one foreign key to a table that exists already."""
    constraint = quote_name(dialect, constraint_name("fk", short_name, column))
    return (
        f"ALTER TABLE {name} ADD CONSTRAINT {constraint} FOREIGN KEY ({quote_name(dialect, column)}) "
        f"REFERENCES {parent} ({quote_name(dialect, parent_column)}){dialect.constraint_suffix};"
    )


def rows_per_insert(dialect, cfg):
    """How many rows one INSERT carries: the configured number, within what the database accepts."""
    try:
        wanted = int((cfg or {}).get("batch_size") or 0)
    except (TypeError, ValueError):
        wanted = 0
    rows = wanted if wanted > 0 else dialect.default_rows
    return min(rows, dialect.max_rows) if dialect.max_rows else rows


def script(dialect, name, short_name, columns, frame, cfg):
    """
    The SQL script of one table as a sequence of lines (without line ends):
    optional DROP and CREATE TABLE, then the INSERT statements. `columns` are
    the written columns in order, `frame` holds their typed values.
    """
    cfg = cfg or {}
    create = str(cfg.get("create_table") or "none").strip().lower()
    if dialect.preamble:
        yield dialect.preamble
    if create == "drop_create":
        yield dialect.drop.format(name)
    if create in ("create", "drop_create"):
        yield from create_table(dialect, name, short_name, columns, bool(cfg.get("constraints", True))).split("\n")
        if dialect.batch_separator:
            yield dialect.batch_separator
    if len(frame) == 0 or not columns:
        return

    rendered = [literals(dialect, frame[column["name"]], column.get("type") or "string") for column in columns]
    # One text per record: its values joined by ", " in a single pass.
    rows = "(" + rendered[0].str.cat(rendered[1:], sep=", ") + ")" if len(rendered) > 1 else "(" + rendered[0] + ")"
    head = f"INSERT INTO {name} ({', '.join(quote_name(dialect, column['name']) for column in columns)}) VALUES"
    size = rows_per_insert(dialect, cfg)
    transaction = bool(cfg.get("transaction"))
    if transaction:
        yield dialect.begin
    values = rows.to_numpy()
    statements = 0
    for start in range(0, len(values), size):
        chunk = values[start:start + size]
        if len(chunk) == 1:
            yield f"{head} {chunk[0]};"
        else:
            yield head
            yield from (f"  {row}," for row in chunk[:-1])
            yield f"  {chunk[-1]};"
        statements += 1
        # A separator would end the transaction's batch, so there is none inside one.
        if dialect.batch_separator and dialect.batch_statements and not transaction and statements % dialect.batch_statements == 0:
            yield dialect.batch_separator
    if transaction:
        yield dialect.commit
    if dialect.batch_separator and (transaction or statements % max(1, dialect.batch_statements) != 0):
        yield dialect.batch_separator
