"""The file writers: what each file type makes of the same records."""

import json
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
