"""Child records nested in the file of their parent: `children` nodes of a JSON or XML target structure."""

import json
import xml.etree.ElementTree as ElementTree

import pytest

import generate
from conftest import events_of
from plans import column, fk_column, plan, table, written_file


def with_seed(folder, tables, **extra):
    return {**plan(folder, tables, **extra), "seed": 5}


def value(name, source=None, **extra):
    """A leaf of a target structure that takes its value from a column."""
    return {"name": name, "kind": "value", "value_type": "auto", "source_kind": "column", "source": source or name, "children": [], **extra}


def children(name, child_table, via, nodes=()):
    """The node that nests the records of `child_table` whose `via` column points at the table being written."""
    return {"name": name, "kind": "children", "value_type": "auto", "source_kind": "column", "source": "", "table": child_table, "via": via, "children": list(nodes)}


def orders(nodes, fmt="json", records=4, **settings):
    return table(
        "shop.orders",
        [column("order_id", "integer", pk=True), column("customer")],
        records=records,
        output={"format": fmt, fmt: {"nodes": nodes, **settings}},
    )


def lines(per_order=3, fmt="csv"):
    return table(
        "shop.lines",
        [
            column("line_id", "integer", pk=True),
            fk_column("order_id", "shop.orders", "order_id"),
            column("qty", "integer", generator="random-int", params={"min": "1", "max": "9"}),
            column("secret", hidden=True),
        ],
        records={"min": per_order, "max": per_order},
        driving="order_id",
        output={"format": fmt},
    )


ORDER_NODES = [value("id", "order_id"), children("lines", "shop.lines", "order_id", [value("line", "line_id"), value("qty")])]


def read_json(events, label="shop.orders"):
    with open(written_file(events, label), encoding="utf-8") as handle:
        return json.load(handle)


def test_every_parent_record_holds_its_child_records(tmp_path, run_plan, store_kind):
    events = run_plan(with_seed(tmp_path, [orders(ORDER_NODES), lines()]))

    documents = read_json(events)
    assert [document["id"] for document in documents] == [1, 2, 3, 4]
    for document in documents:
        assert len(document["lines"]) == 3
        assert all(set(line) == {"line", "qty"} for line in document["lines"])
    # Every line exactly once, under the order it points at.
    assert sorted(line["line"] for document in documents for line in document["lines"]) == list(range(1, 13))


def test_the_parent_file_is_written_once_its_children_exist(tmp_path, run_plan, memory_store):
    events = run_plan(with_seed(tmp_path, [orders(ORDER_NODES), lines()]))

    kinds = [(event["event"], event.get("table")) for event in events if event["event"] in ("table_done", "table_written")]
    assert kinds == [("table_done", "shop.orders"), ("table_done", "shop.lines"), ("table_written", "shop.orders")]
    done = {event["table"]: event for event in events_of(events, "table_done")}
    assert done["shop.orders"]["deferred"] is True and done["shop.orders"]["file"] == ""
    assert done["shop.lines"]["deferred"] is False and done["shop.lines"]["file"] != ""
    written = events_of(events, "table_written")[0]
    assert written["file"].endswith(".json") and written["records"] == 4
    # Both files are part of the result, each with its own count.
    files = {entry["table"]: entry["records"] for entry in events_of(events, "done")[0]["files"]}
    assert files == {"shop.orders": 4, "shop.lines": 12}


def test_without_a_structure_of_its_own_a_child_is_written_column_by_column(tmp_path, run_plan, memory_store):
    nodes = [value("id", "order_id"), children("lines", "shop.lines", "order_id")]
    events = run_plan(with_seed(tmp_path, [orders(nodes), lines()]))

    line = read_json(events)[0]["lines"][0]
    # The columns the child table itself would write: not the hidden one.
    assert list(line) == ["line_id", "order_id", "qty"]


def test_a_parent_without_children_gets_an_empty_list(tmp_path, run_plan, memory_store):
    child = lines()
    child["records"] = {"min": 0, "max": 1}
    events = run_plan(with_seed(tmp_path, [orders(ORDER_NODES, records=40), child]))

    counts = [len(document["lines"]) for document in read_json(events)]
    assert set(counts) == {0, 1}
    assert all(isinstance(document["lines"], list) for document in read_json(events))


def test_a_child_table_that_writes_no_file_of_its_own_is_nested_all_the_same(tmp_path, run_plan, memory_store):
    events = run_plan(with_seed(tmp_path, [orders(ORDER_NODES), lines(fmt="temp")]))

    assert [entry["table"] for entry in events_of(events, "done")[0]["files"]] == ["shop.orders"]
    assert sum(len(document["lines"]) for document in read_json(events)) == 12


def test_json_lines_nest_children_too(tmp_path, run_plan, memory_store):
    events = run_plan(with_seed(tmp_path, [orders(ORDER_NODES, json_lines=True), lines(2)]))

    with open(written_file(events, "shop.orders"), encoding="utf-8") as handle:
        records = [json.loads(line) for line in handle if line.strip()]
    assert [len(record["lines"]) for record in records] == [2, 2, 2, 2]


def test_children_can_sit_inside_an_object(tmp_path, run_plan, memory_store):
    nodes = [
        value("id", "order_id"),
        {"name": "detail", "kind": "object", "value_type": "auto", "source_kind": "column", "source": "", "children": [children("lines", "shop.lines", "order_id", [value("qty")])]},
    ]
    events = run_plan(with_seed(tmp_path, [orders(nodes), lines()]))

    assert all(len(document["detail"]["lines"]) == 3 for document in read_json(events))


def test_children_of_children(tmp_path, run_plan, store_kind):
    parcels = table(
        "shop.parcels",
        [column("parcel_id", "integer", pk=True), fk_column("line_id", "shop.lines", "line_id")],
        records={"min": 2, "max": 2},
        driving="line_id",
        output={"format": "temp"},
    )
    nodes = [
        value("id", "order_id"),
        children("lines", "shop.lines", "order_id", [value("line", "line_id"), children("parcels", "shop.parcels", "line_id", [value("nr", "parcel_id")])]),
    ]
    events = run_plan(with_seed(tmp_path, [orders(nodes, records=2), lines(2), parcels]))

    documents = read_json(events)
    parcel_numbers = [parcel["nr"] for document in documents for line in document["lines"] for parcel in line["parcels"]]
    assert sorted(parcel_numbers) == list(range(1, 9))
    assert all(len(line["parcels"]) == 2 for document in documents for line in document["lines"])
    # The orders wait for the parcels, two tables further on.
    assert [event["table"] for event in events_of(events, "table_written")] == ["shop.orders"]


def test_the_same_child_table_can_be_nested_twice(tmp_path, run_plan, memory_store):
    nodes = [
        value("id", "order_id"),
        children("lines", "shop.lines", "order_id", [value("qty")]),
        children("line_numbers", "shop.lines", "order_id", [value("nr", "line_id")]),
    ]
    events = run_plan(with_seed(tmp_path, [orders(nodes), lines(2)]))

    for document in read_json(events):
        assert [set(line) for line in document["lines"]] == [{"qty"}, {"qty"}]
        assert [set(line) for line in document["line_numbers"]] == [{"nr"}, {"nr"}]


def test_xml_writes_one_element_per_child_record(tmp_path, run_plan, memory_store):
    nodes = [
        {**value("id", "order_id"), "kind": "attribute"},
        children("line", "shop.lines", "order_id", [{**value("nr", "line_id"), "kind": "attribute"}, value("qty")]),
    ]
    events = run_plan(with_seed(tmp_path, [orders(nodes, fmt="xml", root_element="orders", record_element="order", indent=2), lines()]))

    root = ElementTree.parse(written_file(events, "shop.orders")).getroot()
    assert [order.get("id") for order in root] == ["1", "2", "3", "4"]
    for order in root:
        assert [child.tag for child in order] == ["line", "line", "line"]
        assert all(child.get("nr") and child.find("qty") is not None for child in order)


def test_dates_of_children_read_like_the_dates_of_the_file_they_are_in(tmp_path, run_plan, memory_store):
    child = lines()
    child["columns"].append(column("shipped", "date", generator="date-range", params={"min": "2026-03-01", "max": "2026-03-31"}))
    nodes = [value("id", "order_id"), children("lines", "shop.lines", "order_id", [value("shipped")])]
    events = run_plan(with_seed(tmp_path, [orders(nodes, date_format="%d.%m.%Y"), child]))

    shipped = read_json(events)[0]["lines"][0]["shipped"]
    assert shipped.endswith(".03.2026")


def test_a_key_that_may_be_empty_still_finds_its_children(tmp_path, run_plan, store_kind):
    # A nullable whole number comes back from the store as a float.
    parent = table(
        "shop.orders",
        [column("order_id", "integer", pk=True), column("ref", "integer", generator="sequence", params={"start": "100"}, null_percent=25)],
        records=8,
        output={"format": "json", "json": {"nodes": [value("ref"), children("lines", "shop.lines", "ref", [value("line", "line_id")])]}},
    )
    child = table(
        "shop.lines",
        [column("line_id", "integer", pk=True), fk_column("ref", "shop.orders", "ref")],
        records={"min": 1, "max": 1},
        driving="ref",
    )
    events = run_plan(with_seed(tmp_path, [parent, child]))

    for document in read_json(events):
        # Only a record that has a key gets children; one without has none.
        assert len(document["lines"]) == (0 if document["ref"] is None else 1)


def test_the_column_that_links_has_to_be_a_foreign_key_to_the_parent(tmp_path, run_plan, memory_store):
    nodes = [children("lines", "shop.lines", "qty")]

    with pytest.raises(RuntimeError, match="foreign key column"):
        run_plan(with_seed(tmp_path, [orders(nodes), lines()]))


def test_a_child_table_that_is_not_part_of_the_run_stops_it(tmp_path, run_plan, memory_store):
    nodes = [children("lines", "shop.elsewhere", "order_id")]

    with pytest.raises(RuntimeError, match="not part of the run"):
        run_plan(with_seed(tmp_path, [orders(nodes)]))


def test_a_file_type_without_a_structure_ignores_the_nodes(tmp_path, run_plan, memory_store):
    parent = orders(ORDER_NODES)
    parent["output"]["format"] = "csv"
    events = run_plan(with_seed(tmp_path, [parent, lines()]))

    assert all(event["deferred"] is False for event in events_of(events, "table_done"))
    assert events_of(events, "table_written") == []


def test_the_preview_shows_the_children(tmp_path, run_plan, memory_store):
    events = run_plan(with_seed(tmp_path, [orders(ORDER_NODES), lines(2)], preview={"table": "shop.orders", "limit": 20}))

    preview = events_of(events, "preview")[0]
    documents = json.loads(preview["text"])
    assert [len(document["lines"]) for document in documents] == [2, 2, 2, 2]
    assert events_of(events, "done") == []


def test_a_custom_file_generator_gets_the_children_through_its_structure(tmp_path, run_plan, memory_store):
    parent = orders(ORDER_NODES)
    parent["output"]["format"] = "custom:wrapped"
    writer = {"name": "wrapped", "extension": "json", "structure": "json", "write": 'return "{\\"data\\": " + ctx.as_json(df) + "}"'}
    events = run_plan(with_seed(tmp_path, [parent, lines(2)], file_generators=[writer]))

    with open(written_file(events, "shop.orders"), encoding="utf-8") as handle:
        document = json.load(handle)
    assert [len(record["lines"]) for record in document["data"]] == [2, 2, 2, 2]


@pytest.mark.parametrize(
    "raw, expected",
    [(3, 3), (3.0, 3), (3.5, 3.5), ("3", "3"), ("K-1", "K-1")],
)
def test_join_key_makes_a_float_that_is_whole_the_integer_it_stands_for(raw, expected):
    assert generate.join_key(raw) == expected
    assert type(generate.join_key(raw)) is type(expected)
