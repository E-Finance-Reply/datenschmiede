"""A whole run: order of the tables, row counts, foreign keys and what is reported."""

import os
from collections import Counter

import pytest

from conftest import events_of
from plans import column, custom_generator, fk_column, lookup, plan, read_csv, table, written_file


def customers(records=20):
    return table("shop.customers", [column("id", "integer"), column("name")], records=records)


def orders(per_customer):
    return table(
        "shop.orders",
        [column("id", "integer"), fk_column("customer_id", "shop.customers", "id")],
        records=per_customer,
        driving="customer_id",
    )


def test_a_primary_table_gets_its_fixed_count(tmp_path, run_plan, memory_store):
    events = run_plan(plan(tmp_path, [customers(7)]))

    rows = read_csv(written_file(events, "shop.customers"))
    assert [row["id"] for row in rows] == ["1", "2", "3", "4", "5", "6", "7"]
    assert events_of(events, "table_done")[0]["records"] == 7


def test_tables_are_generated_parents_first_whatever_the_plan_order(tmp_path, run_plan, memory_store):
    events = run_plan(plan(tmp_path, [orders({"min": 1, "max": 1}), customers()]))

    assert [event["table"] for event in events_of(events, "table_start")] == ["shop.customers", "shop.orders"]


def test_child_rows_follow_the_cardinality_per_parent(tmp_path, run_plan, store_kind):
    events = run_plan(plan(tmp_path, [customers(50), orders({"min": 1, "max": 3})]))

    customer_ids = {row["id"] for row in read_csv(written_file(events, "shop.customers"))}
    order_rows = read_csv(written_file(events, "shop.orders"))
    per_customer = Counter(row["customer_id"] for row in order_rows)
    # Every parent has at least one child, none more than three, and no child
    # points at a parent that does not exist.
    assert set(per_customer) == customer_ids
    assert set(per_customer.values()) <= {1, 2, 3}
    assert events_of(events, "table_done")[1]["records"] == len(order_rows)


def test_a_cardinality_of_zero_writes_an_empty_file(tmp_path, run_plan, memory_store):
    events = run_plan(plan(tmp_path, [customers(5), orders({"min": 0, "max": 0})]))

    assert read_csv(written_file(events, "shop.orders")) == []
    with open(written_file(events, "shop.orders"), encoding="utf-8") as handle:
        assert handle.read().strip() == '"id";"customer_id"'


def test_a_further_foreign_key_draws_existing_values(tmp_path, run_plan, store_kind):
    products = table("shop.products", [column("sku", "integer")], records=4)
    items = table(
        "shop.items",
        [fk_column("order_id", "shop.orders", "id"), fk_column("product", "shop.products", "sku")],
        records={"min": 2, "max": 2},
        driving="order_id",
    )
    events = run_plan(plan(tmp_path, [customers(3), orders({"min": 2, "max": 2}), products, items]))

    rows = read_csv(written_file(events, "shop.items"))
    assert len(rows) == 3 * 2 * 2
    assert {row["product"] for row in rows} <= {"1", "2", "3", "4"}


def test_a_leading_lookup_list_gives_one_row_per_list_row_in_order(tmp_path, run_plan, memory_store):
    groups = lookup("groups", ["id", "title"], [("G-10", "Tools", 1), ("G-20", "Toys", 5), ("G-30", "Books", 1)])
    leading = table(
        "shop.groups",
        [
            column("id", generator="lookup", params={"list": "groups", "column": "id"}),
            column("title", generator="lookup", params={"list": "groups", "column": "title"}),
        ],
        records=0,
        driving_lookup="groups",
    )
    events = run_plan(plan(tmp_path, [leading], lookups=[groups]))

    rows = read_csv(written_file(events, "shop.groups"))
    assert [(row["id"], row["title"]) for row in rows] == [("G-10", "Tools"), ("G-20", "Toys"), ("G-30", "Books")]


def test_columns_of_one_lookup_list_read_the_same_row(tmp_path, run_plan, memory_store):
    countries = lookup("countries", ["code", "currency"], [("DE", "EUR", 3), ("CH", "CHF", 1), ("PL", "PLN", 1)])
    people = table(
        "shop.people",
        [
            column("code", generator="lookup", params={"list": "countries", "column": "code"}),
            column("currency", generator="lookup", params={"list": "countries", "column": "currency"}),
        ],
        records=300,
    )
    events = run_plan(plan(tmp_path, [people], lookups=[countries]))

    pairs = {(row["code"], row["currency"]) for row in read_csv(written_file(events, "shop.people"))}
    assert pairs == {("DE", "EUR"), ("CH", "CHF"), ("PL", "PLN")}


def test_a_lookup_row_is_inherited_across_a_foreign_key(tmp_path, run_plan, store_kind):
    countries = lookup("countries", ["code", "currency"], [("DE", "EUR", 1), ("CH", "CHF", 1), ("PL", "PLN", 1)])
    people = table(
        "shop.customers",
        [column("id", "integer"), column("code", generator="lookup", params={"list": "countries", "column": "code"})],
        records=60,
    )
    invoices = table(
        "shop.invoices",
        [
            fk_column("customer_id", "shop.customers", "id"),
            column("currency", generator="lookup", params={"list": "countries", "column": "currency"}),
        ],
        records={"min": 1, "max": 2},
        driving="customer_id",
    )
    events = run_plan(plan(tmp_path, [people, invoices], lookups=[countries]))

    code_of = {row["id"]: row["code"] for row in read_csv(written_file(events, "shop.customers"))}
    currency_of = {"DE": "EUR", "CH": "CHF", "PL": "PLN"}
    for row in read_csv(written_file(events, "shop.invoices")):
        assert row["currency"] == currency_of[code_of[row["customer_id"]]]


def test_a_combine_template_joins_the_columns_of_the_same_row(tmp_path, run_plan, memory_store):
    people = table(
        "shop.people",
        [
            # Declared before the columns it reads: the run has to reorder.
            column("label", generator="combine", params={"template": "{id}/{name}"}, own_refs=["id", "name"]),
            column("id", "integer"),
            column("name"),
        ],
        records=3,
    )
    events = run_plan(plan(tmp_path, [people]))

    rows = read_csv(written_file(events, "shop.people"))
    assert [row["label"] for row in rows] == ["1/name_1", "2/name_2", "3/name_3"]


def test_a_column_placeholder_gives_a_parameter_one_value_per_row(tmp_path, run_plan, memory_store):
    accounts = table(
        "shop.accounts",
        [
            column("limit", "integer", generator="random-int", params={"min": "1", "max": "4"}),
            column("used", "integer", generator="random-int", params={"min": "0", "max": "{limit}"}, own_refs=["limit"]),
        ],
        records=400,
    )
    events = run_plan(plan(tmp_path, [accounts]))

    rows = read_csv(written_file(events, "shop.accounts"))
    assert len(rows) == 400
    assert all(0 <= int(row["used"]) <= int(row["limit"]) for row in rows)
    # Every row draws within its own limit, so the largest limit is reached.
    assert max(int(row["used"]) for row in rows) == 4


def test_random_numbers_stay_within_their_bounds(tmp_path, run_plan, memory_store):
    numbers = table(
        "shop.numbers",
        [
            column("whole", "integer", generator="random-int", params={"min": "-2", "max": "2"}),
            column("part", "float", generator="random-float", params={"min": "0,5", "max": "1.5", "decimals": "1"}),
        ],
        records=500,
    )
    events = run_plan(plan(tmp_path, [numbers]))

    rows = read_csv(written_file(events, "shop.numbers"))
    # Both ends of the integer range are inclusive.
    assert {int(row["whole"]) for row in rows} == {-2, -1, 0, 1, 2}
    assert all(0.5 <= float(row["part"]) <= 1.5 for row in rows)
    assert all(len(row["part"].split(".")[1]) == 1 for row in rows)


def test_a_custom_generator_reads_own_columns_and_related_rows(tmp_path, run_plan, store_kind):
    doubled = custom_generator("doubled", 'return ctx.column("id") * 2')
    parent_name = custom_generator("parent_name", 'return ctx.related("customer_id", "name")')
    child = table(
        "shop.orders",
        [
            column("id", "integer"),
            fk_column("customer_id", "shop.customers", "id"),
            column("twice", "integer", generator="custom:doubled", own_refs=["id"]),
            column("customer_name", generator="custom:parent_name", own_refs=["customer_id"]),
        ],
        records={"min": 2, "max": 2},
        driving="customer_id",
    )
    events = run_plan(plan(tmp_path, [customers(5), child], custom_generators=[doubled, parent_name]))

    name_of = {row["id"]: row["name"] for row in read_csv(written_file(events, "shop.customers"))}
    rows = read_csv(written_file(events, "shop.orders"))
    assert len(rows) == 10
    for row in rows:
        assert int(row["twice"]) == 2 * int(row["id"])
        assert row["customer_name"] == name_of[row["customer_id"]]


def test_a_custom_generator_returning_too_few_values_stops_the_run(tmp_path, run_plan, memory_store):
    short = custom_generator("short", "return pd.Series([1])")
    broken = table("shop.broken", [column("value", generator="custom:short")], records=3)

    with pytest.raises(RuntimeError, match='"short" returned 1 values, expected 3'):
        run_plan(plan(tmp_path, [broken], custom_generators=[short]))


def test_tables_that_need_each_other_stop_the_run(tmp_path, run_plan, memory_store, capsys):
    first = table("a.first", [column("x", generator="custom:any", table_refs=["a.second"])])
    second = table("a.second", [column("y", generator="custom:any", table_refs=["a.first"])])

    with pytest.raises(SystemExit) as stopped:
        run_plan(plan(tmp_path, [first, second]))

    assert stopped.value.code == 2
    assert "Circular dependency between tables: a.first, a.second" in capsys.readouterr().out


def test_custom_generators_run_after_the_other_columns(tmp_path, run_plan, memory_store):
    # Declared first and without naming what it reads: custom code may reach any
    # column through ctx.column(...), so it has to come last.
    doubled = custom_generator("doubled", 'return ctx.column("id") * 2')
    numbers = table(
        "shop.numbers",
        [column("twice", "integer", generator="custom:doubled"), column("id", "integer")],
        records=3,
    )
    events = run_plan(plan(tmp_path, [numbers], custom_generators=[doubled]))

    assert [row["twice"] for row in read_csv(written_file(events, "shop.numbers"))] == ["2", "4", "6"]


def test_columns_that_need_each_other_stop_the_run(tmp_path, run_plan, memory_store, capsys):
    looped = table(
        "shop.looped",
        [
            column("a", generator="combine", params={"template": "{b}"}, own_refs=["b"]),
            column("b", generator="combine", params={"template": "{a}"}, own_refs=["a"]),
        ],
    )

    with pytest.raises(SystemExit) as stopped:
        run_plan(plan(tmp_path, [looped]))

    assert stopped.value.code == 2
    assert "circular column dependency between a, b" in capsys.readouterr().out


def test_a_hidden_column_is_generated_but_not_written(tmp_path, run_plan, memory_store):
    people = table(
        "shop.people",
        [
            column("id", "integer", hidden=True),
            column("label", generator="combine", params={"template": "P{id}"}, own_refs=["id"]),
        ],
        records=2,
    )
    events = run_plan(plan(tmp_path, [people]))

    assert read_csv(written_file(events, "shop.people")) == [{"label": "P1"}, {"label": "P2"}]


def test_a_temporary_table_is_referenced_but_writes_no_file(tmp_path, run_plan, store_kind):
    temporary = table("shop.customers", [column("id", "integer")], records=4, output={"format": "temp"})
    events = run_plan(plan(tmp_path, [temporary, orders({"min": 1, "max": 1})]))

    done = events_of(events, "done")[0]
    assert [entry["table"] for entry in done["files"]] == ["shop.orders"]
    # The row count is reported all the same.
    assert [(event["table"], event["records"], event["file"]) for event in events_of(events, "table_done")][0] == (
        "shop.customers",
        4,
        "",
    )
    assert sorted(os.listdir(done["output_dir"])) == ["shop_orders.csv"]


def test_a_preview_reports_rows_and_writes_nothing(tmp_path, run_plan, memory_store):
    preview = plan(tmp_path, [customers(20), orders({"min": 1, "max": 1})], preview={"table": "shop.orders", "limit": 5})
    events = run_plan(preview)

    shown = events_of(events, "preview")[0]
    assert shown["columns"] == ["id", "customer_id"]
    assert [row[0] for row in shown["rows"]] == ["1", "2", "3", "4", "5"]
    assert events_of(events, "done") == []
    assert os.listdir(tmp_path) == []
