"""Empty values: which records of a column are left without a value, and what follows from it."""

import numpy as np
import pandas as pd
import pytest

import generate
from conftest import events_of
from plans import column, custom_generator, fk_column, lookup, plan, read_csv, table, written_file


def with_seed(folder, tables, **extra):
    return {**plan(folder, tables, **extra), "seed": 11}


NULL_OUT_CASES = [
    ("whole numbers stay whole", pd.Series([1, 2, 3]), "Int64", [1, None, 3]),
    ("booleans stay booleans", pd.Series([True, False, True]), "boolean", [True, None, True]),
    ("floats get NaN", pd.Series([1.5, 2.5, 3.5]), "float64", [1.5, None, 3.5]),
    ("text gets None", pd.Series(["a", "b", "c"], dtype=object), "object", ["a", None, "c"]),
    # (The unit is given explicitly: pandas 2 parses dates to [ns], pandas 3 to [us].)
    ("dates get NaT", pd.Series(["2026-01-01", "2026-01-02", "2026-01-03"], dtype="datetime64[ns]"), "datetime64[ns]", None),
]


@pytest.mark.parametrize("name, series, dtype, expected", NULL_OUT_CASES)
def test_null_out_keeps_the_type_of_the_column(name, series, dtype, expected):
    result = generate.null_out(series, np.array([False, True, False]))

    assert str(result.dtype) == dtype
    assert list(result.isna()) == [False, True, False]
    if expected is not None:
        assert [None if generate.is_missing(v) else v for v in result] == expected


def test_exactly_the_configured_share_is_left_empty(tmp_path, run_plan, memory_store):
    people = table(
        "shop.people",
        [
            column("id", "integer"),
            column("age", "integer", generator="random-int", params={"min": "18", "max": "90"}, null_percent=10),
            column("nick", null_percent=25),
            column("always", "float", null_percent=100),
            column("never", null_percent=0),
        ],
        records=200,
    )
    events = run_plan(with_seed(tmp_path, [people]))

    rows = read_csv(written_file(events, "shop.people"))
    assert sum(row["age"] == "" for row in rows) == 20
    assert sum(row["nick"] == "" for row in rows) == 50
    assert all(row["always"] == "" for row in rows)
    assert all(row["never"] != "" for row in rows)
    # A whole number next to an empty value is still written as one.
    assert all("." not in row["age"] for row in rows)


def test_the_share_is_visible_in_a_small_table_too(tmp_path, run_plan, memory_store):
    people = table("shop.people", [column("nick", null_percent=10)], records=20)
    events = run_plan(with_seed(tmp_path, [people]))

    assert sum(row["nick"] == "" for row in read_csv(written_file(events, "shop.people"))) == 2


def test_a_primary_key_is_never_left_empty(tmp_path, run_plan, memory_store):
    people = table("shop.people", [column("id", "integer", pk=True, null_percent=50)], records=40)
    events = run_plan(with_seed(tmp_path, [people]))

    assert all(row["id"] != "" for row in read_csv(written_file(events, "shop.people")))


def test_a_derived_column_reads_complete_values(tmp_path, run_plan, memory_store):
    # The label is built from a column that ends up half empty: it still names
    # every record, because the gaps are made after all columns exist.
    people = table(
        "shop.people",
        [
            column("id", "integer", null_percent=50),
            column("label", generator="combine", params={"template": "P{id}"}, own_refs=["id"]),
        ],
        records=10,
    )
    events = run_plan(with_seed(tmp_path, [people]))

    rows = read_csv(written_file(events, "shop.people"))
    assert [row["label"] for row in rows] == [f"P{i}" for i in range(1, 11)]
    assert sum(row["id"] == "" for row in rows) == 5


def test_the_foreign_key_that_decides_the_rows_is_never_left_empty(tmp_path, run_plan, memory_store):
    customers = table("shop.customers", [column("id", "integer")], records=10)
    orders = table(
        "shop.orders",
        [fk_column("customer_id", "shop.customers", "id", null_percent=50)],
        records={"min": 2, "max": 2},
        driving="customer_id",
    )
    events = run_plan(with_seed(tmp_path, [customers, orders]))

    assert all(row["customer_id"] != "" for row in read_csv(written_file(events, "shop.orders")))


def test_a_record_without_a_parent_gets_no_parent_values(tmp_path, run_plan, store_kind):
    countries = lookup("countries", ["code", "currency"], [("DE", "EUR", 1), ("CH", "CHF", 1), ("PL", "PLN", 1)])
    parent_name = custom_generator("parent_name", 'return ctx.related("owner_id", "name")')
    owners = table(
        "shop.owners",
        [
            column("id", "integer"),
            column("name"),
            column("code", generator="lookup", params={"list": "countries", "column": "code"}),
        ],
        records=30,
    )
    pets = table(
        "shop.pets",
        [
            column("id", "integer"),
            fk_column("owner_id", "shop.owners", "id", null_percent=40),
            column("owner_name", generator="custom:parent_name", own_refs=["owner_id"]),
            column("currency", generator="lookup", params={"list": "countries", "column": "currency"}),
        ],
        records=50,
    )
    events = run_plan(with_seed(tmp_path, [owners, pets], lookups=[countries], custom_generators=[parent_name]))

    owner = {row["id"]: row for row in read_csv(written_file(events, "shop.owners"))}
    currency_of = {"DE": "EUR", "CH": "CHF", "PL": "PLN"}
    rows = read_csv(written_file(events, "shop.pets"))
    strays = [row for row in rows if row["owner_id"] == ""]
    assert len(strays) == 20
    for row in rows:
        if row["owner_id"] == "":
            # No parent: no name to take over, and a list row of its own.
            assert row["owner_name"] == ""
            assert row["currency"] in currency_of.values()
        else:
            assert row["owner_name"] == owner[row["owner_id"]]["name"]
            assert row["currency"] == currency_of[owner[row["owner_id"]]["code"]]
    # The key keeps its type: an owner is "7", not "7.0".
    assert all("." not in row["owner_id"] for row in rows)


def test_children_are_only_given_to_records_that_have_a_key(tmp_path, run_plan, store_kind):
    # A parent column with gaps that is NOT its primary key, referenced twice.
    cards = table("shop.cards", [column("id", "integer"), column("number", "integer", null_percent=50)], records=20)
    payments = table(
        "shop.payments",
        [fk_column("card", "shop.cards", "number")],
        records={"min": 1, "max": 1},
        driving="card",
    )
    refunds = table("shop.refunds", [fk_column("card", "shop.cards", "number")], records=30)
    events = run_plan(with_seed(tmp_path, [cards, payments, refunds]))

    numbers = {row["number"] for row in read_csv(written_file(events, "shop.cards")) if row["number"] != ""}
    assert len(numbers) == 10
    paid = [row["card"] for row in read_csv(written_file(events, "shop.payments"))]
    assert sorted(paid, key=int) == sorted(numbers, key=int)
    assert {row["card"] for row in read_csv(written_file(events, "shop.refunds"))} <= numbers


def test_a_reference_to_an_empty_table_stays_empty(tmp_path, run_plan, memory_store):
    customers = table("shop.customers", [column("id", "integer")], records=0)
    notes = table("shop.notes", [column("id", "integer"), fk_column("customer_id", "shop.customers", "id")], records=3)
    events = run_plan(with_seed(tmp_path, [customers, notes]))

    assert [row["customer_id"] for row in read_csv(written_file(events, "shop.notes"))] == ["", "", ""]


def test_empty_values_repeat_with_the_seed_and_do_not_move_other_values(tmp_path, run_plan, memory_store):
    def rows(folder, percent):
        people = table(
            "shop.people",
            [
                column("score", "integer", generator="random-int", params={"min": "1", "max": "1000"}, null_percent=percent),
                column("other", "integer", generator="random-int", params={"min": "1", "max": "1000"}),
            ],
            records=40,
        )
        return read_csv(written_file(run_plan(with_seed(folder, [people])), "shop.people"))

    first, again, without = rows(tmp_path / "a", 25), rows(tmp_path / "b", 25), rows(tmp_path / "c", 0)
    assert first == again
    # Where a value is left, it is the one the column has without any gaps.
    assert all(a["score"] in ("", b["score"]) for a, b in zip(first, without))
    assert [row["other"] for row in first] == [row["other"] for row in without]


def test_the_preview_reports_empty_values_as_null(tmp_path, run_plan, memory_store):
    people = table(
        "shop.people",
        [column("id", "integer"), column("since", "date", null_percent=100), column("n", "integer", null_percent=100)],
        records=3,
    )
    events = run_plan({**with_seed(tmp_path, [people]), "preview": {"table": "shop.people", "limit": 20}})

    assert events_of(events, "preview")[0]["rows"] == [["1", None, None], ["2", None, None], ["3", None, None]]


def test_an_empty_value_adds_nothing_to_a_template_or_a_file_name(tmp_path, run_plan, memory_store):
    owners = table("shop.owners", [column("id", "integer")], records=0)
    pets = table(
        "shop.pets",
        [
            fk_column("owner_id", "shop.owners", "id"),
            column("label", generator="combine", params={"template": "owner={owner_id};"}, own_refs=["owner_id"]),
        ],
        records=2,
        output={"file_name": "pets_{column:owner_id}_x"},
    )
    events = run_plan(with_seed(tmp_path, [owners, pets]))

    path = written_file(events, "shop.pets")
    assert path.endswith("pets__x.csv")
    assert [row["label"] for row in read_csv(path)] == ["owner=;", "owner=;"]


def test_both_stores_hand_back_dates_and_decimals_alike(tmp_path, monkeypatch, run_plan):
    pytest.importorskip("duckdb")
    made = custom_generator(
        "made",
        "import datetime, decimal\n"
        "return pd.Series([datetime.date(2026, 1, 1) + datetime.timedelta(days=int(i)) for i in range(n)], dtype=object)"
        " if params.get('kind') == 'date' else pd.Series([decimal.Decimal(i) / 4 for i in range(n)], dtype=object)",
    )
    seen = custom_generator("seen", 'return ctx.table("shop.source", params["column"]).astype(str)')

    def build(folder):
        source = table(
            "shop.source",
            [
                column("day", "date", generator="custom:made", params={"kind": "date"}),
                column("amount", "decimal", generator="custom:made", params={"kind": "decimal"}),
            ],
            records=4,
        )
        reader = table(
            "shop.reader",
            [
                column("day", generator="custom:seen", params={"column": "day"}, table_refs=["shop.source"]),
                column("amount", generator="custom:seen", params={"column": "amount"}, table_refs=["shop.source"]),
            ],
            records=4,
        )
        return with_seed(folder, [source, reader], custom_generators=[made, seen])

    duck = read_csv(written_file(run_plan(build(tmp_path / "duck")), "shop.reader"))
    monkeypatch.setattr(generate, "open_store", lambda temp_root=None: generate.MemoryStore())
    memory = read_csv(written_file(run_plan(build(tmp_path / "memory")), "shop.reader"))

    assert duck == memory
    assert memory[1] == {"day": "2026-01-02", "amount": "0.25"}
