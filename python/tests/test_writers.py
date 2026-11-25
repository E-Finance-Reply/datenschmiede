"""The file writers: what each file type makes of the same records."""

import json
import os
from datetime import datetime

import pandas as pd
import pytest

import generate
from plans import column, plan, table


def runner_for(tmp_path, definition, **plan_extra):
    """A runner that writes below `tmp_path`, as run() would set it up."""
    runner = generate.Runner(plan(tmp_path, [definition], **plan_extra))
    runner.out_dir = str(tmp_path)
    return runner


def read(path, encoding="utf-8"):
    """A written file as text, line endings untouched."""
    with open(path, encoding=encoding, newline="") as handle:
        return handle.read()


def people(output):
    """A table of three columns, one of them hidden."""
    return table(
        "shop.people",
        [column("id", "integer"), column("name"), column("secret", hidden=True), column("amount", "float")],
        output=output,
    )


def people_frame():
    return pd.DataFrame({"id": [1, 2], "name": ["Ann", 'O"Hara; & <Co>'], "secret": ["x", "y"], "amount": [1.5, 20.25]})


def test_csv_follows_its_settings(tmp_path):
    definition = people(
        {"csv": {"delimiter": ",", "quote_all": False, "decimal": ",", "include_header": False, "encoding": "utf-8"}}
    )
    path = runner_for(tmp_path, definition).write_output(definition, people_frame(), 2)

    assert path.endswith("shop_people.csv")
    # The hidden column is gone; only what needs quoting is quoted.
    assert read(path).splitlines() == ['1,Ann,"1,5"', '2,"O""Hara; & <Co>","20,25"']


def test_csv_defaults_quote_everything_and_write_a_header(tmp_path):
    definition = people({})
    path = runner_for(tmp_path, definition).write_output(definition, people_frame(), 2)

    assert read(path).splitlines()[:2] == ['"id";"name";"amount"', '"1";"Ann";"1.5"']


def test_csv_is_written_in_the_configured_encoding(tmp_path):
    definition = table("shop.people", [column("name")], output={"csv": {"encoding": "cp1252"}})
    path = runner_for(tmp_path, definition).write_output(definition, pd.DataFrame({"name": ["Müller"]}), 1)

    assert "Müller" in read(path, encoding="cp1252")


def frame_with_gaps():
    """Three records with a gap in a column of every kind of type."""
    return pd.DataFrame(
        {
            "id": pd.array([1, None, 3], dtype="Int64"),
            "name": pd.Series(["Ann", None, "Cy"], dtype=object),
            "amount": [1.5, float("nan"), 3.0],
            "active": pd.array([True, None, False], dtype="boolean"),
            "day": pd.to_datetime(["2026-01-01", None, "2026-01-03"]),
        }
    )


def gaps_table(output):
    return table(
        "shop.gaps",
        [column("id", "integer"), column("name"), column("amount", "float"), column("active", "boolean"), column("day", "date")],
        output=output,
    )


def test_csv_writes_missing_values_unquoted(tmp_path):
    definition = gaps_table({"csv": {"line_ending": "lf"}})
    path = runner_for(tmp_path, definition).write_output(definition, frame_with_gaps(), 3)

    # Every value is quoted, a missing one is not — an empty text ("") and no
    # value at all can be told apart.
    assert read(path) == (
        '"id";"name";"amount";"active";"day"\n'
        '"1";"Ann";"1.5";"True";"2026-01-01"\n'
        ";;;;\n"
        '"3";"Cy";"3.0";"False";"2026-01-03"\n'
    )


def test_csv_writes_the_configured_null_text_and_boolean_words(tmp_path):
    definition = gaps_table(
        {"csv": {"line_ending": "crlf", "null_token": "NULL", "bool_true": "J", "bool_false": "N", "include_header": False}}
    )
    path = runner_for(tmp_path, definition).write_output(definition, frame_with_gaps(), 3)

    assert read(path) == (
        '"1";"Ann";"1.5";"J";"2026-01-01"\r\n'
        "NULL;NULL;NULL;NULL;NULL\r\n"
        '"3";"Cy";"3.0";"N";"2026-01-03"\r\n'
    )


def test_csv_without_quotes_writes_the_null_text_as_it_is(tmp_path):
    definition = gaps_table({"csv": {"line_ending": "lf", "null_token": "\\N", "quote_all": False, "include_header": False}})
    path = runner_for(tmp_path, definition).write_output(definition, frame_with_gaps(), 3)

    assert read(path).splitlines()[1] == "\\N;\\N;\\N;\\N;\\N"


def test_a_single_column_keeps_its_quotes_around_a_missing_value(tmp_path):
    # Unquoted it would be an empty line, which a CSV reader skips.
    definition = table("shop.one", [column("name")], output={"csv": {"line_ending": "lf"}})
    path = runner_for(tmp_path, definition).write_output(definition, pd.DataFrame({"name": ["a", None]}), 2)

    assert read(path) == '"name"\n"a"\n""\n'


def test_csv_without_a_line_ending_uses_the_one_of_the_platform(tmp_path):
    definition = table("shop.one", [column("name")], output={})
    path = runner_for(tmp_path, definition).write_output(definition, pd.DataFrame({"name": ["a"]}), 1)

    assert read(path) == f'"name"{os.linesep}"a"{os.linesep}'


def test_json_writes_missing_values_as_null_or_leaves_them_out(tmp_path):
    definition = gaps_table({"format": "json", "json": {"indent": 0}})
    path = runner_for(tmp_path, definition).write_output(definition, frame_with_gaps(), 3)
    assert json.loads(read(path))[1] == {"id": None, "name": None, "amount": None, "active": None, "day": None}
    assert json.loads(read(path))[0] == {"id": 1, "name": "Ann", "amount": 1.5, "active": True, "day": "2026-01-01"}

    definition = gaps_table({"format": "json", "json": {"indent": 0, "omit_nulls": True}})
    path = runner_for(tmp_path, definition).write_output(definition, frame_with_gaps(), 3)
    assert json.loads(read(path))[1] == {}


XML_NULLS = [
    ("empty", '<rows><row id=""><name></name></row></rows>\n'),
    ("omit", "<rows><row /></rows>\n"),
    ("nil", '<rows xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"><row><name xsi:nil="true" /></row></rows>\n'),
]


@pytest.mark.parametrize("handling, expected", XML_NULLS)
def test_xml_writes_a_missing_value_as_configured(tmp_path, handling, expected):
    nodes = [
        {"name": "id", "kind": "attribute", "value_type": "auto", "source_kind": "column", "source": "id", "children": []},
        {"name": "name", "kind": "value", "value_type": "auto", "source_kind": "column", "source": "name", "children": []},
    ]
    definition = table(
        "shop.gaps",
        [column("id", "integer"), column("name")],
        output={"format": "xml", "xml": {"indent": 0, "declaration": False, "null_handling": handling, "nodes": nodes}},
    )
    frame = pd.DataFrame({"id": pd.array([None], dtype="Int64"), "name": pd.Series([None], dtype=object)})
    path = runner_for(tmp_path, definition).write_output(definition, frame, 1)

    assert read(path) == expected


def test_fixed_length_pads_a_missing_value(tmp_path):
    fields = [{"column": "id", "width": 3, "align": "right", "pad": "0"}, {"column": "name", "width": 3, "align": "left", "pad": "."}]
    definition = gaps_table({"format": "fixed", "fixed": {"fields": fields}})
    path = runner_for(tmp_path, definition).write_output(definition, frame_with_gaps(), 3)

    assert read(path) == "001Ann\n000...\n003Cy.\n"


def test_excel_leaves_the_cell_of_a_missing_value_empty(tmp_path):
    openpyxl = pytest.importorskip("openpyxl")
    definition = gaps_table({"format": "xlsx", "xlsx": {"sheet_name": "s"}})
    path = runner_for(tmp_path, definition).write_output(definition, frame_with_gaps(), 3)

    sheet = openpyxl.load_workbook(path)["s"]
    assert [cell.value for cell in sheet[2]] == [1, "Ann", 1.5, True, "2026-01-01"]
    assert [cell.value for cell in sheet[3]] == [None, None, None, None, None]


def typed_table(parquet):
    return table(
        "shop.typed",
        [
            column("id", "integer"),
            column("name"),
            column("amount", "decimal"),
            column("active", "boolean"),
            column("day", "date"),
            column("at", "datetime"),
            column("clock", "time"),
            column("secret", hidden=True),
        ],
        output={"format": "parquet", "parquet": parquet},
    )


def typed_frame():
    return pd.DataFrame(
        {
            "id": pd.array([1, None], dtype="Int64"),
            "name": pd.Series(["Ann", None], dtype=object),
            "amount": [1.25, float("nan")],
            "active": pd.array([True, None], dtype="boolean"),
            "day": pd.to_datetime(["2026-01-31", None]),
            "at": pd.to_datetime(["2026-01-31 10:15:00", None]),
            "clock": pd.to_timedelta([10 * 3600 + 15 * 60, None], unit="s"),
            "secret": ["x", "y"],
        }
    )


def test_parquet_keeps_the_type_of_every_column(tmp_path):
    pq = pytest.importorskip("pyarrow.parquet")
    import datetime
    import decimal

    definition = typed_table({"compression": "zstd", "timestamp_unit": "ms", "decimal_scale": 2})
    path = runner_for(tmp_path, definition).write_output(definition, typed_frame(), 2)

    assert path.endswith("shop_typed.parquet")
    written = pq.read_table(path)
    assert {field.name: str(field.type) for field in written.schema} == {
        "id": "int64",
        "name": "string",
        "amount": "decimal128(38, 2)",
        "active": "bool",
        "day": "date32[day]",
        "at": "timestamp[ms]",
        "clock": "time64[us]",
    }
    first, second = written.to_pylist()
    assert first == {
        "id": 1,
        "name": "Ann",
        "amount": decimal.Decimal("1.25"),
        "active": True,
        "day": datetime.date(2026, 1, 31),
        "at": datetime.datetime(2026, 1, 31, 10, 15),
        "clock": datetime.time(10, 15),
    }
    assert set(second.values()) == {None}
    assert pq.ParquetFile(path).metadata.row_group(0).column(0).compression == "ZSTD"


def test_parquet_writes_decimals_as_floats_unless_a_scale_is_given(tmp_path):
    pq = pytest.importorskip("pyarrow.parquet")
    definition = typed_table({})
    path = runner_for(tmp_path, definition).write_output(definition, typed_frame(), 2)

    schema = pq.read_table(path).schema
    assert str(schema.field("amount").type) == "double"
    # Microseconds unless asked otherwise: what the common loaders read.
    assert str(schema.field("at").type) == "timestamp[us]"


def test_parquet_writes_a_column_as_text_when_its_values_do_not_fit(tmp_path, capsys):
    pq = pytest.importorskip("pyarrow.parquet")
    definition = table("shop.odd", [column("count", "integer"), column("name")], output={"format": "parquet"})
    frame = pd.DataFrame({"count": ["many", "few"], "name": ["a", "b"]})
    path = runner_for(tmp_path, definition).write_output(definition, frame, 2)

    written = pq.read_table(path)
    assert str(written.schema.field("count").type) == "string"
    assert written.column("count").to_pylist() == ["many", "few"]
    assert "Column count: its values do not fit the data type integer" in capsys.readouterr().out


def test_a_file_generator_can_return_parquet(tmp_path):
    pq = pytest.importorskip("pyarrow.parquet")
    wrapper = {"name": "typed", "extension": "parquet", "structure": "none", "write": "return ctx.as_parquet()"}
    definition = table("shop.days", [column("day", "date")], output={"format": "custom:typed"})
    runner = runner_for(tmp_path, definition, file_generators=[wrapper])
    path = runner.write_output(definition, pd.DataFrame({"day": pd.to_datetime(["2026-01-31"])}), 1)

    assert str(pq.read_table(path).schema.field("day").type) == "date32[day]"


def test_an_unknown_file_type_stops_instead_of_writing_csv(tmp_path):
    definition = people({"format": "parquett"})

    with pytest.raises(RuntimeError, match='unknown file type "parquett"'):
        runner_for(tmp_path, definition).write_output(definition, people_frame(), 2)


def test_dates_are_formatted_per_file_type(tmp_path):
    definition = table(
        "shop.events",
        [column("day", "date"), column("at", "datetime"), column("clock", "time")],
        output={"csv": {"date_format": "%d.%m.%Y", "datetime_format": "%Y%m%dT%H%M"}},
    )
    frame = pd.DataFrame(
        {
            "day": pd.to_datetime(["2026-03-07"]),
            "at": pd.to_datetime(["2026-03-07 14:05:59"]),
            "clock": pd.to_timedelta([3 * 3600 + 4 * 60 + 5], unit="s"),
        }
    )
    path = runner_for(tmp_path, definition).write_output(definition, frame, 1)

    assert read(path).splitlines()[1] == '"07.03.2026";"20260307T1405";"03:04:05"'


def test_json_without_a_structure_writes_one_property_per_visible_column(tmp_path):
    definition = people({"format": "json", "json": {"indent": 0}})
    path = runner_for(tmp_path, definition).write_output(definition, people_frame(), 2)

    assert path.endswith(".json")
    assert json.loads(read(path)) == [
        {"id": 1, "name": "Ann", "amount": 1.5},
        {"id": 2, "name": 'O"Hara; & <Co>', "amount": 20.25},
    ]


def test_json_follows_its_structure(tmp_path):
    nodes = [
        {"name": "Id", "kind": "value", "value_type": "string", "source_kind": "column", "source": "id", "children": []},
        {
            "name": "Person",
            "kind": "object",
            "children": [
                {"name": "Name", "kind": "value", "value_type": "auto", "source_kind": "column", "source": "name", "children": []},
                {"name": "Currency", "kind": "value", "value_type": "auto", "source_kind": "constant", "source": "EUR", "children": []},
            ],
        },
        {
            "name": "Values",
            "kind": "array",
            "children": [
                {"name": "", "kind": "value", "value_type": "integer", "source_kind": "column", "source": "amount", "children": []},
                {"name": "", "kind": "value", "value_type": "boolean", "source_kind": "constant", "source": "true", "children": []},
            ],
        },
    ]
    definition = people({"format": "json", "json": {"root_name": "people", "indent": 2, "nodes": nodes}})
    path = runner_for(tmp_path, definition).write_output(definition, people_frame(), 2)

    document = json.loads(read(path))
    assert document["people"][0] == {
        "Id": "1",
        "Person": {"Name": "Ann", "Currency": "EUR"},
        "Values": [1, True],
    }
    # Indented output: the root property stands on a line of its own.
    assert read(path).splitlines()[1] == '  "people": ['


def test_json_lines_writes_one_compact_record_per_line(tmp_path):
    definition = table(
        "shop.people",
        [column("name")],
        output={"format": "json", "json": {"json_lines": True, "indent": 2, "ascii_only": True}},
    )
    path = runner_for(tmp_path, definition).write_output(definition, pd.DataFrame({"name": ["Zoë", "Bo"]}), 2)

    assert read(path) == '{"name": "Zo\\u00eb"}\n{"name": "Bo"}\n'


def test_missing_values_become_json_null(tmp_path):
    definition = table("shop.people", [column("name"), column("age", "float")], output={"format": "json", "json": {"indent": 0}})
    frame = pd.DataFrame({"name": ["Ann", None], "age": [float("nan"), 3.0]})
    path = runner_for(tmp_path, definition).write_output(definition, frame, 2)

    assert json.loads(read(path)) == [{"name": "Ann", "age": None}, {"name": None, "age": 3.0}]


def test_xml_follows_its_structure(tmp_path):
    nodes = [
        {"name": "id", "kind": "attribute", "value_type": "auto", "source_kind": "column", "source": "id", "children": []},
        {
            "name": "Person",
            "kind": "object",
            "children": [
                {"name": "Name", "kind": "value", "value_type": "auto", "source_kind": "column", "source": "name", "children": []},
            ],
        },
        {
            "name": "Ref",
            "kind": "array",
            "children": [
                {"name": "", "kind": "value", "value_type": "auto", "source_kind": "column", "source": "id", "children": []},
                {"name": "", "kind": "value", "value_type": "auto", "source_kind": "constant", "source": "fixed", "children": []},
            ],
        },
    ]
    definition = people(
        {"format": "xml", "xml": {"root_element": "People", "record_element": "P", "indent": 2, "declaration": True, "nodes": nodes}}
    )
    path = runner_for(tmp_path, definition).write_output(definition, people_frame().head(1), 1)

    assert read(path).splitlines() == [
        '<?xml version="1.0" encoding="utf-8"?>',
        "<People>",
        '  <P id="1">',
        "    <Person>",
        "      <Name>Ann</Name>",
        "    </Person>",
        "    <Ref>1</Ref>",
        "    <Ref>fixed</Ref>",
        "  </P>",
        "</People>",
    ]


def test_xml_escapes_text_and_cleans_names(tmp_path):
    definition = table(
        "shop.people",
        [column("full name")],
        output={"format": "xml", "xml": {"root_element": "1 rows", "record_element": "row", "indent": 0, "declaration": False}},
    )
    path = runner_for(tmp_path, definition).write_output(definition, pd.DataFrame({"full name": ["<Ann & Bo>"]}), 1)

    assert read(path) == "<_1_rows><row><full_name>&lt;Ann &amp; Bo&gt;</full_name></row></_1_rows>\n"


def test_fixed_length_pads_aligns_and_cuts(tmp_path):
    fields = [
        {"column": "id", "width": 5, "align": "right", "pad": "0"},
        {"column": "name", "width": 4, "align": "left", "pad": " "},
        {"column": "amount", "width": 3, "align": "right", "pad": " "},
    ]
    definition = people(
        {"format": "fixed", "fixed": {"fields": fields, "line_ending": "crlf", "include_header": True, "decimal": ",", "truncate": True}}
    )
    frame = pd.DataFrame({"id": [7], "name": ["Alexander"], "secret": ["x"], "amount": [123.25]})
    path = runner_for(tmp_path, definition).write_output(definition, frame, 1)

    assert path.endswith(".txt")
    # Header and record share the layout: left-aligned text loses its end,
    # a right-aligned number keeps its last characters.
    assert read(path) == "000idnameunt\r\n00007Alex,25\r\n"


def test_fixed_length_without_truncation_keeps_long_values(tmp_path):
    fields = [{"column": "name", "width": 3, "align": "left", "pad": " "}]
    definition = table("shop.people", [column("name")], output={"format": "fixed", "fixed": {"fields": fields, "truncate": False}})
    path = runner_for(tmp_path, definition).write_output(definition, pd.DataFrame({"name": ["Alexander", "Bo"]}), 2)

    assert read(path) == "Alexander\nBo \n"


def test_excel_places_the_table_at_its_start_cell(tmp_path):
    openpyxl = pytest.importorskip("openpyxl")
    definition = people(
        {
            "format": "xlsx",
            "xlsx": {"sheet_name": "{table} {records}", "start_cell": "B3", "include_header": True, "freeze_header": True, "auto_filter": True},
        }
    )
    path = runner_for(tmp_path, definition).write_output(definition, people_frame(), 2)

    sheet = openpyxl.load_workbook(path)["people 2"]
    assert [cell.value for cell in sheet[3]][1:] == ["id", "name", "amount"]
    assert [cell.value for cell in sheet[4]][1:] == [1, "Ann", 1.5]
    assert sheet.freeze_panes == "A4"
    assert sheet.auto_filter.ref == "B3:D5"


def test_a_temporary_table_writes_nothing(tmp_path):
    definition = people({"format": "temp"})

    assert runner_for(tmp_path, definition).write_output(definition, people_frame(), 2) is None
    assert list(tmp_path.iterdir()) == []


def test_a_file_generator_wraps_the_built_in_writers(tmp_path):
    wrapper = {
        "name": "wrapped",
        "extension": ".rep",
        "structure": "none",
        "write": 'return f"# {ctx.table_name} {ctx.records} {ctx.columns}\\n" + ctx.as_csv(df, delimiter="|", quote_all=False)',
    }
    definition = people({"format": "custom:wrapped"})
    runner = runner_for(tmp_path, definition, file_generators=[wrapper])
    path = runner.write_output(definition, people_frame().head(1), 1)

    assert path.endswith("shop_people.rep")
    assert read(path) == "# people 1 ['id', 'name', 'amount']\nid|name|amount\n1|Ann|1.5\n"


def test_a_file_generator_returning_bytes_is_written_unchanged(tmp_path):
    binary = {"name": "binary", "extension": "bin", "structure": "none", "write": 'return b"\\x00\\xff" + str(len(df)).encode()'}
    definition = people({"format": "custom:binary"})
    path = runner_for(tmp_path, definition, file_generators=[binary]).write_output(definition, people_frame(), 2)

    with open(path, "rb") as handle:
        assert handle.read() == b"\x00\xff2"


FILE_NAMES = [
    ("", "shop_people"),
    ("{schema}-{table}-{records}", "shop-people-2"),
    ("first_{column:name}", "first_Ann"),
    ("a/b:c*{unknown}", "a_b_c_"),
    ("{column:missing}", "output"),
]


@pytest.mark.parametrize("template, expected", FILE_NAMES)
def test_the_file_name_comes_from_its_template(tmp_path, template, expected):
    definition = people({"file_name": template})
    runner = runner_for(tmp_path, definition)

    assert runner.resolve_filename(definition, 2, people_frame()) == expected


def test_the_time_variables_show_the_moment_of_the_run(tmp_path, monkeypatch):
    monkeypatch.setattr(generate, "RUN_DT", datetime(2026, 3, 7, 14, 5, 9))
    definition = people({"file_name": "{date}_{time}_{datetime}"})

    assert runner_for(tmp_path, definition).resolve_filename(definition, 2, people_frame()) == "20260307_140509_20260307_140509"


OUTPUT_FOLDERS = [
    ("", "output"),
    ("out/{project}", "out/a_b"),
    ("../elsewhere", "../elsewhere"),
    ("data<1>/x", "data_1_/x"),
]


@pytest.mark.parametrize("template, expected", OUTPUT_FOLDERS)
def test_the_output_folder_is_resolved_below_the_project(tmp_path, template, expected):
    runner = generate.Runner(plan(tmp_path, [], output_path=template, project_name="a/b"))

    assert runner.resolve_output_dir() == str((tmp_path / expected).resolve())
