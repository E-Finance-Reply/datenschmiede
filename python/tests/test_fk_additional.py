"""Additional records of a foreign key: the referenced table gets more records that meet its conditions."""

from collections import Counter

import pytest

from conftest import events_of
from plans import column, fk_column, lookup, plan, read_csv, table, written_file


def customers(records=40, statuses="neu, gesperrt", **extra):
    """Customers none of whom is "aktiv" on their own (unless `statuses` says otherwise); `extra` replaces or adds columns."""
    columns = {
        "id": column("id", "integer", pk=True),
        "status": column("status", "string", generator="choice", params={"values": statuses}),
        "country": column("country", "string", generator="choice", params={"values": "DE, AT, CH"}),
        "limit": column("limit", "integer", generator="random-int", params={"min": "0", "max": "1000"}),
        "since": column("since", "date", generator="date-range", params={"min": "2026-01-01", "max": "2026-12-31"}),
        "vip": column("vip", "boolean", generator="choice", params={"values": "false"}),
    }
    columns.update(extra)
    return table("shop.customers", list(columns.values()), records=records)


def where(*conditions):
    return [{"column": name, "operator": operator, "value": value} for name, operator, value in conditions]


def adding(parent, count, conditions, asked_by="shop.orders", via="customer_id"):
    """`parent` with `count` more records that meet `conditions`, as the plan names what a foreign key asks for."""
    parent.setdefault("additional_records", []).append({"count": count, "conditions": conditions, "table": asked_by, "column": via})
    return parent


def orders(conditions, records=200, **extra):
    return table(
        "shop.orders",
        [column("no", "integer"), fk_column("customer_id", "shop.customers", "id", fk_conditions=conditions, **extra)],
        records=records,
    )


def run(tmp_path, run_plan, tables, **extra):
    return run_plan({**plan(tmp_path, tables, **extra), "seed": 11})


def rows_of(events, label):
    return read_csv(written_file(events, label))


def test_the_referenced_table_gets_the_records_on_top_and_they_meet_the_conditions(tmp_path, run_plan, store_kind):
    conditions = where(("status", "=", "aktiv"), ("country", "=", "DE"))
    events = run(tmp_path, run_plan, [adding(customers(), 5, conditions), orders(conditions)])

    people = rows_of(events, "shop.customers")
    assert len(people) == 45
    assert events_of(events, "table_done")[0]["records"] == 45
    # The table's own records are as they would be: none of them is active.
    assert {row["status"] for row in people[:40]} <= {"neu", "gesperrt"}
    assert [(row["status"], row["country"]) for row in people[40:]] == [("aktiv", "DE")] * 5
    # They are records like the others: numbered on, with a value in every column.
    assert [row["id"] for row in people] == [str(number) for number in range(1, 46)]
    assert all(row["limit"] != "" and row["since"] != "" for row in people[40:])
    # ...and now there is something to point at.
    assert {row["customer_id"] for row in rows_of(events, "shop.orders")} == {"41", "42", "43", "44", "45"}
    messages = [event["message"] for event in events_of(events, "log") if event.get("table") == "shop.customers"]
    assert any(message.startswith("5 additional records that meet status") and "shop.orders.customer_id" in message for message in messages)


def test_they_come_in_addition_to_the_records_that_meet_the_conditions_anyway(tmp_path, run_plan, memory_store):
    conditions = where(("status", "=", "aktiv"))
    events = run(tmp_path, run_plan, [adding(customers(statuses="aktiv, neu"), 5, conditions), orders(conditions, records=400)])

    people = rows_of(events, "shop.customers")
    active = {row["id"] for row in people if row["status"] == "aktiv"}
    assert {row["id"] for row in people[40:]} <= active
    referenced = {row["customer_id"] for row in rows_of(events, "shop.orders")}
    assert referenced == active
    assert any(int(key) <= 40 for key in referenced) and any(int(key) > 40 for key in referenced)


def test_a_list_of_values_is_drawn_from(tmp_path, run_plan, memory_store):
    conditions = where(("status", "in", "aktiv, premium"), ("country", "in", "DE"))
    events = run(tmp_path, run_plan, [adding(customers(), 60, conditions), orders(conditions)])

    added = rows_of(events, "shop.customers")[40:]
    assert set(Counter(row["status"] for row in added)) == {"aktiv", "premium"}
    assert {row["country"] for row in added} == {"DE"}


def test_a_value_that_is_only_fenced_in_is_drawn_again_until_it_fits(tmp_path, run_plan, store_kind):
    conditions = where(("limit", ">=", "900"), ("limit", "!=", "1000"), ("country", "!=", "DE"), ("since", ">", "2026-11-30"))
    events = run(tmp_path, run_plan, [adding(customers(), 25, conditions), orders(conditions)])

    added = rows_of(events, "shop.customers")[40:]
    assert len(added) == 25
    assert all(900 <= int(row["limit"]) < 1000 for row in added)
    assert {row["country"] for row in added} <= {"AT", "CH"}
    assert all(row["since"] > "2026-11-30" for row in added)
    assert {row["customer_id"] for row in rows_of(events, "shop.orders")} <= {row["id"] for row in added} | {
        row["id"] for row in rows_of(events, "shop.customers")[:40] if int(row["limit"]) >= 900
    }


def test_values_are_set_as_the_kind_of_value_the_column_holds(tmp_path, run_plan, store_kind):
    conditions = where(("limit", "=", "250"), ("since", "=", "2026-03-15"), ("vip", "=", "true"))
    events = run(tmp_path, run_plan, [adding(customers(), 3, conditions), orders(conditions)])

    people = rows_of(events, "shop.customers")
    assert [(row["limit"], row["since"], row["vip"].lower()) for row in people[40:]] == [("250", "2026-03-15", "true")] * 3
    # The column stays what it was: whole numbers, not "250.0".
    assert all(row["limit"].isdigit() for row in people)


def test_a_condition_that_asks_for_no_value_leaves_the_column_empty(tmp_path, run_plan, store_kind):
    conditions = where(("since", "=", ""), ("status", "!=", ""))
    events = run(tmp_path, run_plan, [adding(customers(), 4, conditions), orders(conditions)])

    people = rows_of(events, "shop.customers")
    assert [row["since"] for row in people[40:]] == [""] * 4
    assert all(row["since"] != "" for row in people[:40])
    assert {row["customer_id"] for row in rows_of(events, "shop.orders")} == {"41", "42", "43", "44"}


def test_where_the_foreign_key_decides_the_rows_the_additional_records_get_theirs(tmp_path, run_plan, store_kind):
    conditions = where(("status", "=", "aktiv"))
    deliveries = table(
        "shop.orders",
        [column("no", "integer"), fk_column("customer_id", "shop.customers", "id", fk_conditions=conditions)],
        records={"min": 2, "max": 2},
        driving="customer_id",
    )
    events = run(tmp_path, run_plan, [adding(customers(), 6, conditions), deliveries])

    assert Counter(row["customer_id"] for row in rows_of(events, "shop.orders")) == {str(key): 2 for key in range(41, 47)}


def test_every_foreign_key_that_asks_gets_records_of_its_own(tmp_path, run_plan, memory_store):
    active, swiss = where(("status", "=", "aktiv")), where(("country", "=", "CH"), ("limit", ">", "500"))
    people = adding(adding(customers(), 5, active), 3, swiss, asked_by="shop.contracts", via="holder")
    contracts = table("shop.contracts", [column("no", "integer"), fk_column("holder", "shop.customers", "id", fk_conditions=swiss)], records=50)
    events = run(tmp_path, run_plan, [people, orders(active), contracts])

    rows = rows_of(events, "shop.customers")
    assert len(rows) == 48
    assert {row["status"] for row in rows[40:45]} == {"aktiv"}
    assert all(row["country"] == "CH" and int(row["limit"]) > 500 for row in rows[45:])
    assert {row["customer_id"] for row in rows_of(events, "shop.orders")} == {"41", "42", "43", "44", "45"}


def test_a_table_without_records_of_its_own_still_gets_them(tmp_path, run_plan, store_kind):
    conditions = where(("status", "=", "aktiv"))
    events = run(tmp_path, run_plan, [adding(customers(records=0), 3, conditions), orders(conditions, records=30)])

    assert [(row["id"], row["status"]) for row in rows_of(events, "shop.customers")] == [("1", "aktiv"), ("2", "aktiv"), ("3", "aktiv")]
    assert {row["customer_id"] for row in rows_of(events, "shop.orders")} == {"1", "2", "3"}


STATES = lookup("states", ["code", "closed"], [("NEU", "false", 50), ("AKTIV", "false", 0), ("FERTIG", "true", 50), ("STORNO", "true", 0)])


def listed_customers(**extra):
    return customers(
        status=column("status", "string", generator="lookup", params={"list": "states", "column": "code"}),
        closed=column("closed", "boolean", generator="lookup", params={"list": "states", "column": "closed"}),
        **extra,
    )


def test_a_value_read_from_a_lookup_list_keeps_the_rest_of_its_row(tmp_path, run_plan, store_kind):
    # Rows of weight 0 are never drawn for the table's own records, yet they are what the conditions ask for.
    conditions = where(("status", "in", "AKTIV, STORNO"))
    events = run(tmp_path, run_plan, [adding(listed_customers(), 30, conditions), orders(conditions)], lookups=[STATES])

    people = rows_of(events, "shop.customers")
    assert {row["status"] for row in people[:40]} <= {"NEU", "FERTIG"}
    pairs = Counter((row["status"], row["closed"].lower()) for row in people[40:])
    assert set(pairs) == {("AKTIV", "false"), ("STORNO", "true")}
    assert all((row["closed"].lower() == "true") == (row["status"] in ("FERTIG", "STORNO")) for row in people)


def test_a_condition_on_another_column_of_the_list_settles_the_row_as_well(tmp_path, run_plan, memory_store):
    conditions = where(("closed", "=", "true"), ("status", "!=", "STORNO"))
    events = run(tmp_path, run_plan, [adding(listed_customers(), 8, conditions), orders(conditions)], lookups=[STATES])

    assert [(row["status"], row["closed"].lower()) for row in rows_of(events, "shop.customers")[40:]] == [("FERTIG", "true")] * 8


def test_the_empty_share_of_a_column_spares_what_was_set(tmp_path, run_plan, memory_store):
    conditions = where(("status", "=", "aktiv"))
    people = customers(status=column("status", "string", generator="choice", params={"values": "neu"}, null_percent=90))
    events = run(tmp_path, run_plan, [adding(people, 10, conditions), orders(conditions)])

    rows = rows_of(events, "shop.customers")
    assert [row["status"] for row in rows[40:]] == ["aktiv"] * 10
    assert Counter(row["status"] for row in rows[:40])[""] >= 30


def test_a_table_that_hangs_on_another_one_gives_the_additional_records_a_parent(tmp_path, run_plan, store_kind):
    conditions = where(("status", "=", "aktiv"))
    regions = table("shop.regions", [column("id", "integer", pk=True)], records=4)
    people = customers(region=fk_column("region", "shop.regions", "id"))
    people["records"] = {"min": 3, "max": 3}
    people["driving_fk"] = {"table": "shop.regions", "column": "id"}
    people["driving_fk_column"] = "region"
    events = run(tmp_path, run_plan, [regions, adding(people, 5, conditions), orders(conditions)])

    rows = rows_of(events, "shop.customers")
    assert len(rows) == 17
    assert Counter(row["region"] for row in rows[:12]) == {"1": 3, "2": 3, "3": 3, "4": 3}
    assert {row["region"] for row in rows[12:]} <= {"1", "2", "3", "4"}
    assert [row["status"] for row in rows[12:]] == ["aktiv"] * 5


def test_where_every_parent_has_one_record_at_most_the_additional_ones_take_the_free_parents(tmp_path, run_plan, memory_store):
    conditions = where(("status", "=", "aktiv"))

    def profiles(regions_count, per_region):
        regions = table("shop.regions", [column("id", "integer", pk=True)], records=regions_count)
        people = customers(region=fk_column("region", "shop.regions", "id", unique=True))
        people["records"] = per_region
        people["driving_fk"] = {"table": "shop.regions", "column": "id"}
        people["driving_fk_column"] = "region"
        return [regions, adding(people, 3, conditions), orders(conditions)]

    events = run(tmp_path, run_plan, profiles(30, {"min": 0, "max": 1}))
    regions = [row["region"] for row in rows_of(events, "shop.customers")]
    assert len(regions) == len(set(regions))

    with pytest.raises(RuntimeError, match=r"must be unique, but the 3 additional records .* only 0 are without one"):
        run(tmp_path, run_plan, profiles(10, {"min": 1, "max": 1}))


PROBLEMS = [
    # A value that follows from the rest of the record cannot be drawn again.
    ({"limit": column("limit", "integer", generator="constant", params={"value": "1"})}, where(("limit", ">", "5")), "cannot be drawn again"),
    # A generator that never yields such a value.
    ({}, where(("limit", ">", "5000")), "still do not meet it after 50 attempts"),
    ({}, where(("status", "=", "aktiv"), ("status", "!=", "aktiv")), "contradict each other"),
    ({}, where(("status", "in", "a, b"), ("status", "=", "c")), "contradict each other"),
    ({}, where(("limit", "=", "viel")), "compares numbers"),
    ({}, where(("gone", "=", "x")), 'has no column "gone"'),
    # The same value cannot be set twice where every value has to be its own.
    ({"limit": column("limit", "integer", generator="random-int", params={"min": "0", "max": "1000"}, unique=True)}, where(("limit", "=", "500")), "has to be unique"),
]


@pytest.mark.parametrize(("columns", "conditions", "message"), PROBLEMS, ids=[problem[2] for problem in PROBLEMS])
def test_additional_records_that_cannot_meet_the_conditions_stop_the_run(tmp_path, run_plan, memory_store, columns, conditions, message):
    with pytest.raises(RuntimeError, match=message):
        run(tmp_path, run_plan, [adding(customers(records=4, **columns), 3, conditions), orders(conditions, records=5)])


def test_no_row_of_a_lookup_list_meeting_the_conditions_stops_the_run(tmp_path, run_plan, memory_store):
    conditions = where(("status", "=", "GIBTSNICHT"))
    with pytest.raises(RuntimeError, match=r'no row of lookup list "states" meets status = "GIBTSNICHT"'):
        run(tmp_path, run_plan, [adding(listed_customers(), 3, conditions), orders(conditions)], lookups=[STATES])


def test_a_table_led_by_a_lookup_list_cannot_get_additional_records(tmp_path, run_plan, memory_store):
    conditions = where(("status", "=", "AKTIV"))
    people = adding(listed_customers(), 3, conditions)
    people["driving_lookup"] = "states"
    with pytest.raises(RuntimeError, match=r'exactly one record per row of lookup list "states"'):
        run(tmp_path, run_plan, [people, orders(conditions)], lookups=[STATES])


def test_without_additional_records_a_table_is_generated_as_before(tmp_path, run_plan, memory_store):
    conditions = where(("status", "=", "neu"))
    plain = rows_of(run(tmp_path / "a", run_plan, [customers(), orders(conditions)]), "shop.customers")
    empty = customers()
    empty["additional_records"] = []
    assert rows_of(run(tmp_path / "b", run_plan, [empty, orders(conditions)]), "shop.customers") == plain
