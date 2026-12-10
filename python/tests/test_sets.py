"""
Set operations: once the tables of a run exist, two or more of them are
combined — UNION, UNION ALL, INTERSECT, MINUS — and the result is written as a
file of its own, like a table.
"""

import json

import pytest

import generate
from conftest import events_of
from plans import column, custom_generator, plan, read_csv, table, written_file

# Returns exactly the values a test names (see test_fk_conditions.py).
FIXED = custom_generator(
    "fixed",
    "import json\n"
    "kind = params.get('kind')\n"
    "values = pd.Series(json.loads(params['values']), dtype=object if kind in ('object', 'text') else None)\n"
    "if kind == 'date':\n"
    "    return pd.to_datetime(values)\n"
    "return values",
)


def fixed(name, type, values, kind=""):
    return column(name, type, generator="custom:fixed", params={"values": json.dumps(values), "kind": kind})


def people(label, ids, names):
    """A table with the given ids and names, one record per id."""
    return table(label, [fixed("id", "integer", ids), fixed("name", "string", names, "text")], records=len(ids))


def set_of(label, operands, columns=(("id", "integer"), ("name", "string")), output=None):
    """
    A set operation in plan format. `operands` are `(operation, table, source
    columns)`; the operation of the first is ignored.
    """
    schema, _, name = label.rpartition(".")
    return {
        "path": f"{label}.tdset",
        "schema": schema,
        "name": name,
        "label": label,
        "columns": [column(result, kind) for result, kind in columns],
        "operands": [
            {"operation": "" if index == 0 else operation, "table": source, "columns": list(sources)}
            for index, (operation, source, sources) in enumerate(operands)
        ],
        "output": {"file_name": "", "format": "csv", **(output or {})},
    }


CUSTOMERS = people("shop.customers", [1, 2, 3, 3], ["Ada", "Bob", "Cy", "Cy"])
SUPPLIERS = people("shop.suppliers", [3, 4, 2], ["Cy", "Dee", "Bea"])


def result_rows(tmp_path, run_plan, operation, tables=(CUSTOMERS, SUPPLIERS)):
    definition = set_of(
        "shop.partners",
        [("", tables[0]["label"], ["id", "name"]), *[(operation, t["label"], ["id", "name"]) for t in tables[1:]]],
    )
    events = run_plan(plan(tmp_path, list(tables), custom_generators=[FIXED], sets=[definition]))
    return [(row["id"], row["name"]) for row in read_csv(written_file(events, "shop.partners"))]


def test_union_holds_every_distinct_record_once(tmp_path, run_plan, store_kind):
    assert result_rows(tmp_path, run_plan, "union") == [("1", "Ada"), ("2", "Bob"), ("3", "Cy"), ("4", "Dee"), ("2", "Bea")]


def test_union_all_keeps_duplicates(tmp_path, run_plan, store_kind):
    assert result_rows(tmp_path, run_plan, "union_all") == [
        ("1", "Ada"), ("2", "Bob"), ("3", "Cy"), ("3", "Cy"), ("3", "Cy"), ("4", "Dee"), ("2", "Bea"),
    ]


def test_intersect_holds_the_distinct_records_both_tables_hold(tmp_path, run_plan, store_kind):
    # (2, Bob) and (2, Bea) differ in the name: a record is all its columns.
    assert result_rows(tmp_path, run_plan, "intersect") == [("3", "Cy")]


def test_minus_holds_the_distinct_records_only_the_first_table_holds(tmp_path, run_plan, store_kind):
    assert result_rows(tmp_path, run_plan, "minus") == [("1", "Ada"), ("2", "Bob")]


def test_more_than_two_tables_are_combined_from_the_first_to_the_last(tmp_path, run_plan, memory_store):
    extra = people("shop.staff", [1, 9], ["Ada", "Zoe"])
    definition = set_of(
        "shop.partners",
        [
            ("", "shop.customers", ["id", "name"]),
            ("union", "shop.suppliers", ["id", "name"]),
            ("minus", "shop.staff", ["id", "name"]),
        ],
    )
    events = run_plan(plan(tmp_path, [CUSTOMERS, SUPPLIERS, extra], custom_generators=[FIXED], sets=[definition]))

    rows = [(row["id"], row["name"]) for row in read_csv(written_file(events, "shop.partners"))]
    # (customers ∪ suppliers) − staff: Ada is gone, Zoe was never there.
    assert rows == [("2", "Bob"), ("3", "Cy"), ("4", "Dee"), ("2", "Bea")]


def test_the_columns_are_matched_by_position_and_named_as_the_result(tmp_path, run_plan, memory_store):
    codes = table("shop.codes", [fixed("code", "integer", [2, 7]), fixed("label", "string", ["x", "y"], "text")], records=2)
    definition = set_of(
        "shop.numbers",
        [("", "shop.customers", ["id"]), ("union", "shop.codes", ["code"])],
        columns=[("number", "integer")],
    )
    events = run_plan(plan(tmp_path, [CUSTOMERS, codes], custom_generators=[FIXED], sets=[definition]))

    rows = read_csv(written_file(events, "shop.numbers"))
    assert list(rows[0]) == ["number"]
    assert [row["number"] for row in rows] == ["1", "2", "3", "7"]


def test_missing_values_count_as_the_same_value(tmp_path, run_plan, store_kind):
    left = table("shop.a", [fixed("id", "integer", [1, None, None], "object"), fixed("name", "string", ["x", None, None], "object")], records=3)
    right = table("shop.b", [fixed("id", "integer", [None, 2], "object"), fixed("name", "string", [None, "y"], "object")], records=2)
    definition = set_of("shop.both", [("", "shop.a", ["id", "name"]), ("intersect", "shop.b", ["id", "name"])])
    events = run_plan(plan(tmp_path, [left, right], custom_generators=[FIXED], sets=[definition]))

    # One record without any value: both tables hold it, and it is written once.
    assert [(row["id"], row["name"]) for row in read_csv(written_file(events, "shop.both"))] == [("", "")]


def test_dates_compare_equal_however_they_were_generated(tmp_path, run_plan, store_kind):
    as_text = table("shop.a", [fixed("day", "date", ["2026-01-05", "2026-01-06"], "date")], records=2)
    # Python date objects, as Faker and custom code return them.
    as_dates = table(
        "shop.b",
        [column("day", "date", generator="custom:days")],
        records=2,
    )
    days = custom_generator("days", "from datetime import date\nreturn [date(2026, 1, 6), date(2026, 1, 7)]")
    definition = set_of("shop.days", [("", "shop.a", ["day"]), ("intersect", "shop.b", ["day"])], columns=[("day", "date")])
    events = run_plan(plan(tmp_path, [as_text, as_dates], custom_generators=[FIXED, days], sets=[definition]))

    assert [row["day"] for row in read_csv(written_file(events, "shop.days"))] == ["2026-01-06"]


def test_a_table_without_records_leaves_a_union_as_it_is_and_an_intersection_empty(tmp_path, run_plan, memory_store):
    nobody = table("shop.nobody", [column("id", "integer"), column("name")], records=0)
    assert result_rows(tmp_path / "union", run_plan, "union", (CUSTOMERS, nobody)) == [("1", "Ada"), ("2", "Bob"), ("3", "Cy")]
    assert result_rows(tmp_path / "intersect", run_plan, "intersect", (CUSTOMERS, nobody)) == []
    assert result_rows(tmp_path / "minus", run_plan, "minus", (nobody, CUSTOMERS)) == []


def test_a_set_operation_is_reported_like_a_table_after_the_tables(tmp_path, run_plan, memory_store):
    definition = set_of("shop.partners", [("", "shop.customers", ["id", "name"]), ("union", "shop.suppliers", ["id", "name"])])
    events = run_plan(plan(tmp_path, [CUSTOMERS, SUPPLIERS], custom_generators=[FIXED], sets=[definition]))

    assert events_of(events, "start")[0]["tables"] == 3
    done = events_of(events, "table_done")
    assert [event["table"] for event in done] == ["shop.customers", "shop.suppliers", "shop.partners"]
    assert done[-1] == {
        "event": "table_done",
        "table": "shop.partners",
        "file": written_file(events, "shop.partners"),
        "records": 5,
        "index": 2,
        "total": 3,
        "deferred": False,
        "kind": "set",
    }
    assert all(event["total"] == 3 for event in done)


def test_the_tables_of_a_set_operation_are_kept_until_it_is_computed(tmp_path, run_plan, memory_store):
    # Nothing else reads the customers: without the set operation they would be
    # released as soon as the suppliers are generated.
    later = [people(f"shop.later{index}", [index], ["x"]) for index in range(3)]
    definition = set_of("shop.partners", [("", "shop.customers", ["id", "name"]), ("union_all", "shop.suppliers", ["id", "name"])])
    events = run_plan(plan(tmp_path, [CUSTOMERS, SUPPLIERS, *later], custom_generators=[FIXED], sets=[definition]))

    assert len(read_csv(written_file(events, "shop.partners"))) == 7


def test_the_result_is_written_with_the_output_settings_of_the_set_operation(tmp_path, run_plan, memory_store):
    definition = set_of(
        "shop.partners",
        [("", "shop.customers", ["id", "name"]), ("minus", "shop.suppliers", ["id", "name"])],
        output={"file_name": "partner_{records}", "format": "json", "json": {"indent": 0, "nodes": []}},
    )
    events = run_plan(plan(tmp_path, [CUSTOMERS, SUPPLIERS], custom_generators=[FIXED], sets=[definition]))

    path = written_file(events, "shop.partners")
    assert path.endswith("partner_2.json")
    with open(path, encoding="utf-8") as handle:
        assert json.load(handle) == [{"id": 1, "name": "Ada"}, {"id": 2, "name": "Bob"}]


def test_a_set_operation_written_as_sql_is_a_script_of_its_own_in_the_load_order(tmp_path, run_plan, memory_store):
    definition = set_of(
        "shop.partners",
        [("", "shop.customers", ["id", "name"]), ("union", "shop.suppliers", ["id", "name"])],
        output={"format": "sql", "sql": {"dialect": "postgres", "create_table": "create"}},
    )
    events = run_plan(plan(tmp_path, [CUSTOMERS, SUPPLIERS], custom_generators=[FIXED], sets=[definition]))

    with open(written_file(events, "shop.partners"), encoding="utf-8") as handle:
        script = handle.read()
    assert "CREATE TABLE" in script
    # The result's own columns, each distinct record once.
    assert script.count("'Cy'") == 1 and "'Dee'" in script
    done = events_of(events, "done")[0]
    with open(done["extra_files"][0], encoding="utf-8") as handle:
        assert "partners" in handle.read()


def test_a_temporary_set_operation_writes_no_file(tmp_path, run_plan, memory_store):
    definition = set_of(
        "shop.partners",
        [("", "shop.customers", ["id", "name"]), ("union", "shop.suppliers", ["id", "name"])],
        output={"format": "temp"},
    )
    events = run_plan(plan(tmp_path, [CUSTOMERS, SUPPLIERS], custom_generators=[FIXED], sets=[definition]))

    done = events_of(events, "done")[0]
    assert [entry["table"] for entry in done["files"]] == ["shop.customers", "shop.suppliers"]
    assert events_of(events, "table_done")[-1]["records"] == 5


def test_a_file_generator_writes_a_set_operation_and_reads_a_table_through_its_parameters(tmp_path, run_plan, memory_store):
    generator = {
        "name": "report",
        "extension": "txt",
        "structure": "none",
        "parameters": [{"name": "source", "type": "table"}],
        "write": 'return f"{len(df)} of {len(ctx.table(ctx.params[\'source\'], \'id\'))}"',
    }
    staff = people("shop.staff", [1, 9], ["Ada", "Zoe"])
    definition = set_of(
        "shop.partners",
        [("", "shop.customers", ["id", "name"]), ("intersect", "shop.suppliers", ["id", "name"])],
        output={"format": "custom:report", "params": {"source": "shop.staff"}, "table_refs": ["shop.staff"]},
    )
    # The staff are generated first and read by no table: the set operation keeps them.
    events = run_plan(
        plan(tmp_path, [staff, CUSTOMERS, SUPPLIERS], custom_generators=[FIXED], file_generators=[generator], sets=[definition])
    )

    with open(written_file(events, "shop.partners"), encoding="utf-8") as handle:
        assert handle.read() == "1 of 2"


def test_a_table_that_is_not_part_of_the_run_is_named(tmp_path, run_plan, memory_store):
    definition = set_of("shop.partners", [("", "shop.customers", ["id", "name"]), ("union", "shop.gone", ["id", "name"])])
    with pytest.raises(RuntimeError, match='Set operation shop.partners: column "id" of table "shop.gone" is not available'):
        run_plan(plan(tmp_path, [CUSTOMERS], custom_generators=[FIXED], sets=[definition]))


def test_a_preview_shows_the_records_of_the_set_operation_and_writes_nothing(tmp_path, run_plan, memory_store):
    definition = set_of("shop.partners", [("", "shop.customers", ["id", "name"]), ("union", "shop.suppliers", ["id", "name"])])
    events = run_plan(
        {
            **plan(tmp_path, [CUSTOMERS, SUPPLIERS], custom_generators=[FIXED], sets=[definition]),
            "preview": {"table": "shop.partners", "limit": 3},
        }
    )

    shown = events_of(events, "preview")[0]
    assert shown["table"] == "shop.partners"
    assert shown["columns"] == ["id", "name"]
    assert shown["rows"] == [["1", "Ada"], ["2", "Bob"], ["3", "Cy"]]
    # The text is the file the run would write (here: CSV with its defaults).
    assert shown["text"].splitlines()[0].replace('"', "") == "id;name"
    assert len(shown["text"].splitlines()) == 4
    assert not events_of(events, "done")
    assert not (tmp_path / "output").exists()


def test_the_preview_of_a_table_leaves_the_set_operations_alone(tmp_path, run_plan, memory_store):
    definition = set_of("shop.partners", [("", "shop.customers", ["id", "name"]), ("union", "shop.gone", ["id", "name"])])
    events = run_plan(
        {
            **plan(tmp_path, [CUSTOMERS], custom_generators=[FIXED], sets=[definition]),
            "preview": {"table": "shop.customers", "limit": 2},
        }
    )

    assert events_of(events, "preview")[0]["rows"] == [["1", "Ada"], ["2", "Bob"]]


@pytest.mark.parametrize(
    "operation, left, right, expected",
    [
        ("union", [1, 1, 2], [2, 3], [1, 2, 3]),
        ("union_all", [1, 1, 2], [2, 3], [1, 1, 2, 2, 3]),
        ("intersect", [1, 1, 2, 5], [5, 1, 1], [1, 5]),
        ("minus", [1, 1, 2, 5], [5], [1, 2]),
    ],
)
def test_combining_two_frames(operation, left, right, expected):
    pd = generate.pd
    result = generate.Runner.combine_set(operation, pd.DataFrame({"v": left}), pd.DataFrame({"v": right}))
    assert result["v"].tolist() == expected
    assert result.index.tolist() == list(range(len(expected)))


def test_an_unknown_operation_stops_the_run():
    pd = generate.pd
    with pytest.raises(RuntimeError, match='Unknown set operation "xor"'):
        generate.Runner.combine_set("xor", pd.DataFrame({"v": [1]}), pd.DataFrame({"v": [1]}))


def test_values_that_cannot_be_hashed_are_compared_by_what_they_print_as():
    pd = generate.pd
    left = pd.DataFrame({"v": [[1, 2], [3]]})
    right = pd.DataFrame({"v": [[3], [4]]})
    assert generate.Runner.combine_set("intersect", left, right)["v"].tolist() == [[3]]
