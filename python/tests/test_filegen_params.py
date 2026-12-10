"""
The parameters of a custom file generator: the values a table sets reach its
code as ctx.params, a lookup list and another table of the run can be read,
and a file that reads another table is written once that table exists.
"""

import pytest

import notebook_kernel
from conftest import events_of
from plans import column, lookup, plan, table, written_file


def writer(write, parameters=()):
    """A file generator in plan format, with the declared parameters."""
    return {
        "name": "report",
        "extension": "txt",
        "structure": "none",
        "parameters": [{"name": name, "type": kind} for name, kind in parameters],
        "write": write,
    }


def report_table(label="shop.report", params=None, table_refs=(), records=2):
    """A table written by the file generator `report`."""
    output = {"format": "custom:report", "params": dict(params or {}), "table_refs": list(table_refs)}
    return table(label, [column("id", "integer")], records=records, output=output)


def read(path):
    with open(path, encoding="utf-8") as handle:
        return handle.read()


def test_the_values_of_the_table_reach_the_code_as_text(tmp_path, run_plan):
    generator = writer(
        'return "|".join(f"{name}={value!r}" for name, value in ctx.params.items())',
        parameters=[("title", "string"), ("first", "integer"), ("flag", "boolean")],
    )
    events = run_plan(plan(tmp_path, [report_table(params={"title": "Monthly", "first": "5"})], file_generators=[generator]))

    # Every declared parameter is there, "" where the table sets nothing.
    assert read(written_file(events, "shop.report")) == "title='Monthly'|first='5'|flag=''"


def test_a_value_the_generator_no_longer_declares_is_still_handed_over(tmp_path, run_plan):
    generator = writer('return ctx.params["old"] + ctx.params["title"]', parameters=[("title", "string")])
    events = run_plan(plan(tmp_path, [report_table(params={"old": "kept"})], file_generators=[generator]))

    assert read(written_file(events, "shop.report")) == "kept"


def test_a_generator_from_a_plan_without_parameters_gets_an_empty_dict(tmp_path, run_plan):
    generator = {"name": "report", "extension": "txt", "structure": "none", "write": "return repr(ctx.params)"}
    definition = table("shop.report", [column("id", "integer")], records=1, output={"format": "custom:report"})
    events = run_plan(plan(tmp_path, [definition], file_generators=[generator]))

    assert read(written_file(events, "shop.report")) == "{}"


def test_a_lookup_list_named_by_a_parameter_is_read(tmp_path, run_plan):
    countries = lookup("countries", ["code", "currency"], [("DE", "EUR", 1), ("CH", "CHF", 1)])
    generator = writer('return ",".join(ctx.lookup(ctx.params["list"], ctx.params["list_column"]))', parameters=[("list", "lookup"), ("list_column", "column")])
    definition = report_table(params={"list": "countries", "list_column": "currency"})
    events = run_plan(plan(tmp_path, [definition], lookups=[countries], file_generators=[generator]))

    assert read(written_file(events, "shop.report")) == "EUR,CHF"


READS_SOURCE = 'return str(len(ctx.table(ctx.params["source"], "id"))) + ":" + str(len(df))'


@pytest.mark.parametrize("label", ["shop.a_report", "shop.z_report"])
def test_the_file_waits_for_the_table_a_parameter_names(tmp_path, run_plan, label):
    # No reference decides the order of the two tables: it is alphabetical. The
    # file is written with the other table's records in either order.
    source = table("shop.m_source", [column("id", "integer")], records=7)
    definition = report_table(label, params={"source": "shop.m_source"}, table_refs=["shop.m_source"])
    events = run_plan(plan(tmp_path, [definition, source], file_generators=[writer(READS_SOURCE, [("source", "table")])]))

    assert read(written_file(events, label)) == "7:2"
    done = {event["table"]: event for event in events_of(events, "table_done")}
    assert done[label]["deferred"] is (label == "shop.a_report")
    assert [event["table"] for event in events_of(events, "table_written")] == ([label] if label == "shop.a_report" else [])


def test_the_table_is_kept_until_the_file_that_reads_it_is_written(tmp_path, run_plan, memory_store):
    # With the in-memory store a table nobody reads any more is dropped — one a
    # later file reads must not be.
    source = table("shop.a_source", [column("id", "integer")], records=7)
    between = table("shop.b_between", [column("id", "integer")], records=1)
    definition = report_table("shop.c_report", params={"source": "shop.a_source"}, table_refs=["shop.a_source"])
    events = run_plan(plan(tmp_path, [source, between, definition], file_generators=[writer(READS_SOURCE, [("source", "table")])]))

    assert read(written_file(events, "shop.c_report")) == "7:2"


def test_a_table_that_names_itself_waits_for_nobody(tmp_path, run_plan):
    definition = report_table(params={"source": "shop.report"}, table_refs=["shop.report"])
    events = run_plan(plan(tmp_path, [definition], file_generators=[writer(READS_SOURCE, [("source", "table")])]))

    assert read(written_file(events, "shop.report")) == "2:2"
    assert events_of(events, "table_done")[0]["deferred"] is False


def test_a_table_no_parameter_names_says_how_to_get_it(tmp_path, run_plan):
    generator = writer('return str(len(ctx.table("shop.gone", "id")))')

    with pytest.raises(RuntimeError, match='ctx.table\\("shop.gone", "id"\\): values are not available — name the table in a parameter'):
        run_plan(plan(tmp_path, [report_table()], file_generators=[generator]))


def test_the_preview_hands_the_values_over_as_well(tmp_path, run_plan):
    generator = writer('return ctx.params["title"] + ":" + str(len(ctx.table(ctx.params["source"], "id")))', [("title", "string"), ("source", "table")])
    source = table("shop.z_source", [column("id", "integer")], records=4)
    definition = report_table(params={"title": "T", "source": "shop.z_source"}, table_refs=["shop.z_source"])
    events = run_plan(plan(tmp_path, [definition, source], file_generators=[generator], preview={"table": "shop.report", "limit": 20}))

    assert events_of(events, "preview")[0]["text"] == "T:4"


@pytest.fixture
def fresh_kernel():
    """A test starts with the namespace and the lookup lists a new notebook has."""
    saved, lookups = dict(notebook_kernel.NAMESPACE), dict(notebook_kernel.LOOKUPS)
    yield
    notebook_kernel.NAMESPACE.clear()
    notebook_kernel.NAMESPACE.update(saved)
    notebook_kernel.LOOKUPS.clear()
    notebook_kernel.LOOKUPS.update(lookups)


TEST_FRAME = 'import pandas as pd\ndf = pd.DataFrame({"id": [1, 2]})'


def test_a_write_cell_gets_the_test_values_with_every_declared_parameter(fresh_kernel):
    notebook_kernel.run_cell("parameters", 'def parameters():\n    return [{"name": "title", "type": "string"}, {"name": "first", "type": "integer"}]')
    notebook_kernel.run_cell("scratch", TEST_FRAME + '\nparams = {"title": "Test"}')

    assert notebook_kernel.run_cell("write", "def write(df, ctx):\n    return repr(ctx.params)") == ["{'title': 'Test', 'first': ''}"]


def test_a_write_cell_without_a_parameters_cell_gets_the_test_values_as_they_are(fresh_kernel):
    notebook_kernel.run_cell("scratch", TEST_FRAME + '\nparams = {"title": "Test"}')

    assert notebook_kernel.run_cell("write", "def write(df, ctx):\n    return repr(ctx.params)") == ["{'title': 'Test'}"]


def test_a_write_cell_reads_the_lookup_lists_of_the_workspace(fresh_kernel):
    notebook_kernel.LOOKUPS["countries"] = lookup("countries", ["code"], [("DE", 1), ("CH", 1)])
    notebook_kernel.run_cell("scratch", TEST_FRAME)

    assert notebook_kernel.run_cell("write", 'def write(df, ctx):\n    return ",".join(ctx.lookup("countries", "code"))') == ["DE,CH"]


def test_a_write_cell_has_no_other_table_to_read(fresh_kernel):
    notebook_kernel.run_cell("scratch", TEST_FRAME)

    with pytest.raises(RuntimeError, match="needs generated table data"):
        notebook_kernel.run_cell("write", 'def write(df, ctx):\n    return str(ctx.table("shop.other", "id"))')
