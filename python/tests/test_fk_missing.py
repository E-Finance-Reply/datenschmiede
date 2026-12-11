"""
Missing records: a relationship that finds no record to point at — or, for a
foreign key that has to be unique, too few of them — has them created in the
table it points at.
"""

from collections import Counter

import pytest

from conftest import events_of
from plans import column, condition, fk_column, lookup, plan, read_csv, relation, table, written_file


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


def orders(conditions, records=200, missing=True, **extra):
    """Orders whose customer has to meet `conditions` — and is created where none does, unless `missing` says otherwise."""
    return table(
        "shop.orders",
        [
            column("no", "integer"),
            fk_column("customer_id", "shop.customers", "id", fk_conditions=conditions, fk_create_missing=missing, **extra),
        ],
        records=records,
    )


def run(tmp_path, run_plan, tables, **extra):
    return run_plan({**plan(tmp_path, tables, **extra), "seed": 11})


def rows_of(events, label):
    return read_csv(written_file(events, label))


def notes_of(events, label="shop.customers"):
    return [event["message"] for event in events_of(events, "log") if event.get("table") == label]


# --- One record where none meets the conditions -------------------------------


def test_one_record_is_created_where_none_meets_the_conditions(tmp_path, run_plan, store_kind):
    conditions = where(("status", "=", "aktiv"), ("country", "=", "DE"))
    events = run(tmp_path, run_plan, [customers(), orders(conditions)])

    people = rows_of(events, "shop.customers")
    assert len(people) == 41
    assert events_of(events, "table_done")[0]["records"] == 41
    # The table's own records are as they would be: none of them is active.
    assert {row["status"] for row in people[:40]} <= {"neu", "gesperrt"}
    assert (people[40]["status"], people[40]["country"]) == ("aktiv", "DE")
    # It is a record like the others: numbered on, with a value in every column.
    assert [row["id"] for row in people] == [str(number) for number in range(1, 42)]
    assert people[40]["limit"] != "" and people[40]["since"] != ""
    # ...and now there is something to point at.
    assert {row["customer_id"] for row in rows_of(events, "shop.orders")} == {"41"}
    notes = notes_of(events)
    assert any(note.startswith("shop.orders.customer_id is missing 1 record that meets status") for note in notes)
    assert any(note.startswith("1 record that meets status") and note.endswith("created for shop.orders.customer_id.") for note in notes)


def test_nothing_is_created_where_a_record_meets_the_conditions(tmp_path, run_plan, memory_store):
    conditions = where(("status", "=", "aktiv"))
    asked = run(tmp_path / "asked", run_plan, [customers(statuses="aktiv, neu"), orders(conditions, records=400)])
    plain = run(tmp_path / "plain", run_plan, [customers(statuses="aktiv, neu"), orders(conditions, records=400, missing=False)])

    assert len(rows_of(asked, "shop.customers")) == 40
    assert rows_of(asked, "shop.customers") == rows_of(plain, "shop.customers")
    assert rows_of(asked, "shop.orders") == rows_of(plain, "shop.orders")
    assert not any("missing" in note for note in notes_of(asked))
    # The table is generated once only.
    assert len([event for event in events_of(asked, "column_done") if event["table"] == "shop.customers"]) == 6


def test_nothing_is_created_unless_asked_for(tmp_path, run_plan, memory_store):
    conditions = where(("status", "=", "aktiv"))
    events = run(tmp_path, run_plan, [customers(), orders(conditions, missing=False)])

    assert len(rows_of(events, "shop.customers")) == 40
    assert {row["customer_id"] for row in rows_of(events, "shop.orders")} == {""}


def test_a_table_without_records_of_its_own_still_gets_one(tmp_path, run_plan, store_kind):
    conditions = where(("status", "=", "aktiv"))
    events = run(tmp_path, run_plan, [customers(records=0), orders(conditions, records=30)])

    assert [(row["id"], row["status"]) for row in rows_of(events, "shop.customers")] == [("1", "aktiv")]
    assert {row["customer_id"] for row in rows_of(events, "shop.orders")} == {"1"}


def test_where_the_foreign_key_decides_the_rows_the_created_record_gets_its_own(tmp_path, run_plan, store_kind):
    conditions = where(("status", "=", "aktiv"))
    deliveries = table(
        "shop.orders",
        [column("no", "integer"), fk_column("customer_id", "shop.customers", "id", fk_conditions=conditions, fk_create_missing=True)],
        records={"min": 2, "max": 2},
        driving="customer_id",
    )
    events = run(tmp_path, run_plan, [customers(), deliveries])

    assert Counter(row["customer_id"] for row in rows_of(events, "shop.orders")) == {"41": 2}


def test_every_alternative_of_the_conditions_will_do(tmp_path, run_plan, memory_store):
    either = [condition("status", "=", "aktiv"), condition("status", "=", "premium", "or")]
    events = run(tmp_path, run_plan, [customers(), orders(either)])

    people = rows_of(events, "shop.customers")
    # One record is enough, and the first alternative is the one it is made for.
    assert [row["status"] for row in people[40:]] == ["aktiv"]


# --- A foreign key that has to be unique --------------------------------------


def test_a_unique_foreign_key_gets_a_record_for_each_of_its_own(tmp_path, run_plan, store_kind):
    conditions = where(("status", "=", "aktiv"))
    events = run(tmp_path, run_plan, [customers(), orders(conditions, records=25, unique=True)])

    people = rows_of(events, "shop.customers")
    assert len(people) == 65
    assert [row["status"] for row in people[40:]] == ["aktiv"] * 25
    taken = [row["customer_id"] for row in rows_of(events, "shop.orders")]
    assert sorted(taken, key=int) == [str(number) for number in range(41, 66)]


def test_only_the_records_that_are_missing_are_created(tmp_path, run_plan, memory_store):
    conditions = where(("status", "=", "aktiv"))
    events = run(tmp_path, run_plan, [customers(statuses="aktiv, neu"), orders(conditions, records=30, unique=True)])

    people = rows_of(events, "shop.customers")
    active = [row["id"] for row in people if row["status"] == "aktiv"]
    own = [key for key in active if int(key) <= 40]
    # Some customers are active on their own; what is created is the rest up to the thirty orders.
    assert 0 < len(own) < 30
    assert len(active) == 30
    assert len(people) == 40 + 30 - len(own)
    assert sorted(row["customer_id"] for row in rows_of(events, "shop.orders")) == sorted(active)


def test_records_left_without_a_parent_need_none(tmp_path, run_plan, memory_store):
    conditions = where(("status", "=", "aktiv"))
    events = run(tmp_path, run_plan, [customers(), orders(conditions, records=20, unique=True, null_percent=50)])

    assert len(rows_of(events, "shop.customers")) == 50
    taken = [row["customer_id"] for row in rows_of(events, "shop.orders")]
    assert taken.count("") == 10
    assert sorted(key for key in taken if key) == [str(number) for number in range(41, 51)]


def test_the_records_are_shared_out_among_the_alternatives_of_the_conditions(tmp_path, run_plan, memory_store):
    either = [condition("status", "=", "aktiv"), condition("country", "=", "DE"), condition("status", "=", "premium", "or")]
    events = run(tmp_path, run_plan, [customers(statuses="neu"), orders(either, records=11, unique=True)])

    created = rows_of(events, "shop.customers")[40:]
    # (aktiv and DE) or premium — the first alternative takes what is left over.
    assert [(row["status"], row["country"]) for row in created[:6]] == [("aktiv", "DE")] * 6
    assert [row["status"] for row in created[6:]] == ["premium"] * 5


def test_every_relationship_gets_what_its_share_of_the_records_needs(tmp_path, run_plan, memory_store):
    definition = table(
        "shop.orders",
        [column("no", "integer"), fk_column("customer_id", "shop.customers", "id", unique=True)],
        records=20,
        relations=[
            relation("active", share=3, missing=("customer_id",), customer_id=[condition("status", "=", "aktiv")]),
            relation("new", share=1, customer_id=[condition("status", "=", "neu")]),
        ],
    )
    events = run(tmp_path, run_plan, [customers(), definition])

    people = rows_of(events, "shop.customers")
    # Fifteen of the twenty orders belong to the first relationship, and no customer is active.
    assert [row["status"] for row in people[40:]] == ["aktiv"] * 15
    status = {row["id"]: row["status"] for row in people}
    taken = [row["customer_id"] for row in rows_of(events, "shop.orders")]
    assert len(set(taken)) == 20
    assert [status[key] for key in taken] == ["aktiv"] * 15 + ["neu"] * 5


def test_what_another_relationship_takes_first_is_made_up_for(tmp_path, run_plan, memory_store):
    # Three customers are German; the narrower relationship takes them, whatever else they are.
    people = customers(
        records=6,
        status=column("status", "string", generator="choice", params={"values": "aktiv"}),
        country=column("country", "string", generator="lookup", params={"list": "countries", "column": "code"}),
    )
    people["driving_lookup"] = None
    countries = lookup("countries", ["code"], [("DE", 1), ("AT", 1)])
    definition = table(
        "shop.orders",
        [column("no", "integer"), fk_column("customer_id", "shop.customers", "id", unique=True)],
        records=8,
        relations=[
            relation("active", share=1, missing=("customer_id",), customer_id=[condition("status", "=", "aktiv")]),
            relation("german", share=1, customer_id=[condition("country", "=", "DE")]),
        ],
    )
    events = run(tmp_path, run_plan, [people, definition], lookups=[countries])

    rows = rows_of(events, "shop.customers")
    german = {row["id"] for row in rows if row["country"] == "DE"}
    taken = [row["customer_id"] for row in rows_of(events, "shop.orders")]
    assert len(set(taken)) == 8
    assert set(taken[4:]) <= german
    assert {row["status"] for row in rows} == {"aktiv"}
    assert len(rows) > 6


def test_every_foreign_key_that_asks_gets_records_of_its_own(tmp_path, run_plan, memory_store):
    active, swiss = where(("status", "=", "aktiv")), where(("country", "=", "CH"), ("limit", ">", "1000"))
    contracts = table(
        "shop.contracts",
        [column("no", "integer"), fk_column("holder", "shop.customers", "id", fk_conditions=swiss, fk_create_missing=True, unique=True)],
        records=3,
    )
    events = run(tmp_path, run_plan, [customers(limit=column("limit", "integer", generator="random-int", params={"min": "0", "max": "2000"})), orders(active), contracts])

    rows = rows_of(events, "shop.customers")
    created = rows[40:]
    assert [row["status"] for row in created].count("aktiv") == 1
    rich = [row["id"] for row in rows if row["country"] == "CH" and int(row["limit"]) > 1000]
    assert len(rich) >= 3
    assert {row["customer_id"] for row in rows_of(events, "shop.orders")} == {row["id"] for row in rows if row["status"] == "aktiv"}
    holders = [row["holder"] for row in rows_of(events, "shop.contracts")]
    assert len(set(holders)) == 3 and set(holders) <= set(rich)


def test_a_table_whose_records_a_foreign_key_decides_only_gets_the_one(tmp_path, run_plan, memory_store):
    # How many orders there will be is known only once they are generated — too late for the customers.
    conditions = where(("status", "=", "aktiv"))
    regions = table("shop.regions", [column("id", "integer", pk=True)], records=4)
    definition = table(
        "shop.orders",
        [
            fk_column("region", "shop.regions", "id"),
            fk_column("customer_id", "shop.customers", "id", fk_conditions=conditions, fk_create_missing=True, unique=True),
        ],
        records={"min": 2, "max": 2},
        driving="region",
    )
    with pytest.raises(RuntimeError, match=r"customer_id must be unique, but 8 records need a parent of their own .* has only 1"):
        run(tmp_path, run_plan, [regions, customers(), definition])


# --- The created records are records like the others --------------------------


def test_a_list_of_values_is_drawn_from(tmp_path, run_plan, memory_store):
    conditions = where(("status", "in", "aktiv, premium"), ("country", "in", "DE"))
    events = run(tmp_path, run_plan, [customers(), orders(conditions, records=60, unique=True)])

    created = rows_of(events, "shop.customers")[40:]
    assert len(created) == 60
    assert set(Counter(row["status"] for row in created)) == {"aktiv", "premium"}
    assert {row["country"] for row in created} == {"DE"}


def test_a_value_that_is_only_fenced_in_is_drawn_again_until_it_fits(tmp_path, run_plan, store_kind):
    conditions = where(("limit", ">=", "900"), ("limit", "!=", "1000"), ("country", "!=", "DE"), ("since", ">", "2026-11-30"))
    events = run(tmp_path, run_plan, [customers(), orders(conditions, records=25, unique=True)])

    people = rows_of(events, "shop.customers")
    fitting = [
        row["id"] for row in people if 900 <= int(row["limit"]) < 1000 and row["country"] != "DE" and row["since"] > "2026-11-30"
    ]
    assert len(fitting) == 25
    assert all(key in fitting for key in (row["id"] for row in people[40:]))
    assert sorted(row["customer_id"] for row in rows_of(events, "shop.orders")) == sorted(fitting)


def test_values_are_set_as_the_kind_of_value_the_column_holds(tmp_path, run_plan, store_kind):
    conditions = where(("limit", "=", "250"), ("since", "=", "2026-03-15"), ("vip", "=", "true"))
    events = run(tmp_path, run_plan, [customers(), orders(conditions, records=3, unique=True)])

    people = rows_of(events, "shop.customers")
    assert [(row["limit"], row["since"], row["vip"].lower()) for row in people[40:]] == [("250", "2026-03-15", "true")] * 3
    # The column stays what it was: whole numbers, not "250.0".
    assert all(row["limit"].isdigit() for row in people)


def test_a_condition_that_asks_for_no_value_leaves_the_column_empty(tmp_path, run_plan, store_kind):
    conditions = where(("since", "=", ""), ("status", "!=", ""))
    events = run(tmp_path, run_plan, [customers(), orders(conditions, records=4, unique=True)])

    people = rows_of(events, "shop.customers")
    assert [row["since"] for row in people[40:]] == [""] * 4
    assert all(row["since"] != "" for row in people[:40])
    assert {row["customer_id"] for row in rows_of(events, "shop.orders")} == {"41", "42", "43", "44"}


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
    events = run(tmp_path, run_plan, [listed_customers(), orders(conditions, records=30, unique=True)], lookups=[STATES])

    people = rows_of(events, "shop.customers")
    assert len(people) == 70
    assert {row["status"] for row in people[:40]} <= {"NEU", "FERTIG"}
    pairs = Counter((row["status"], row["closed"].lower()) for row in people[40:])
    assert set(pairs) == {("AKTIV", "false"), ("STORNO", "true")}
    assert all((row["closed"].lower() == "true") == (row["status"] in ("FERTIG", "STORNO")) for row in people)


def test_a_condition_on_another_column_of_the_list_settles_the_row_as_well(tmp_path, run_plan, memory_store):
    conditions = where(("closed", "=", "true"), ("status", "=", "STORNO"))
    events = run(tmp_path, run_plan, [listed_customers(), orders(conditions, records=8, unique=True)], lookups=[STATES])

    assert [(row["status"], row["closed"].lower()) for row in rows_of(events, "shop.customers")[40:]] == [("STORNO", "true")] * 8


def test_the_empty_share_of_a_column_spares_what_was_set(tmp_path, run_plan, memory_store):
    conditions = where(("status", "=", "aktiv"))
    people = customers(status=column("status", "string", generator="choice", params={"values": "neu"}, null_percent=90))
    events = run(tmp_path, run_plan, [people, orders(conditions, records=10, unique=True)])

    rows = rows_of(events, "shop.customers")
    assert [row["status"] for row in rows[40:]] == ["aktiv"] * 10
    assert Counter(row["status"] for row in rows[:40])[""] >= 30


def regional_customers(regions_count, per_region, **region):
    """Customers whose number a foreign key decides: `per_region` of them per region."""
    regions = table("shop.regions", [column("id", "integer", pk=True)], records=regions_count)
    people = customers(region=fk_column("region", "shop.regions", "id", **region))
    people["records"] = per_region
    people["driving_fk"] = {"table": "shop.regions", "column": "id"}
    people["driving_fk_column"] = "region"
    return regions, people


def test_a_table_that_hangs_on_another_one_gives_the_created_records_a_parent(tmp_path, run_plan, store_kind):
    conditions = where(("status", "=", "aktiv"))
    regions, people = regional_customers(4, {"min": 3, "max": 3})
    events = run(tmp_path, run_plan, [regions, people, orders(conditions, records=5, unique=True)])

    rows = rows_of(events, "shop.customers")
    assert len(rows) == 17
    assert Counter(row["region"] for row in rows[:12]) == {"1": 3, "2": 3, "3": 3, "4": 3}
    assert {row["region"] for row in rows[12:]} <= {"1", "2", "3", "4"}
    assert [row["status"] for row in rows[12:]] == ["aktiv"] * 5


def test_where_every_parent_has_one_record_at_most_the_created_ones_take_the_free_parents(tmp_path, run_plan, memory_store):
    conditions = where(("status", "=", "aktiv"))

    def profiles(regions_count, per_region):
        return [*regional_customers(regions_count, per_region, unique=True), orders(conditions, records=3, unique=True)]

    events = run(tmp_path, run_plan, profiles(30, {"min": 0, "max": 1}))
    regions = [row["region"] for row in rows_of(events, "shop.customers")]
    assert len(regions) == len(set(regions))

    with pytest.raises(RuntimeError, match=r"must be unique, but the 3 records created in shop.customers .* only 0 are without one"):
        run(tmp_path, run_plan, profiles(10, {"min": 1, "max": 1}))


def test_the_same_seed_creates_the_same_records(tmp_path, run_plan, store_kind):
    conditions = where(("status", "=", "aktiv"), ("limit", ">", "500"))
    first = run(tmp_path / "a", run_plan, [customers(statuses="aktiv, neu"), orders(conditions, records=30, unique=True)])
    second = run(tmp_path / "b", run_plan, [customers(statuses="aktiv, neu"), orders(conditions, records=30, unique=True)])

    assert rows_of(first, "shop.customers") == rows_of(second, "shop.customers")
    assert rows_of(first, "shop.orders") == rows_of(second, "shop.orders")


def test_a_preview_creates_them_as_well(tmp_path, run_plan, memory_store):
    conditions = where(("status", "=", "aktiv"))
    tables = [customers(records=20), orders(conditions, records=20, unique=True)]
    events = run(tmp_path, run_plan, tables, preview={"table": "shop.orders", "limit": 20})

    rows = events_of(events, "preview")[0]["rows"]
    # Twenty records, each with a customer of its own — none of whom would be active otherwise.
    assert len(rows) == 20
    assert sorted(int(row[1]) for row in rows) == list(range(21, 41))


# --- What cannot be created ---------------------------------------------------

PROBLEMS = [
    # A value that follows from the rest of the record cannot be drawn again.
    ({"limit": column("limit", "integer", generator="constant", params={"value": "1"})}, where(("limit", ">", "5")), "cannot be drawn again"),
    # A generator that never yields such a value.
    ({}, where(("limit", ">", "5000")), "still do not meet it after 50 attempts"),
    ({}, where(("status", "=", "aktiv"), ("status", "!=", "aktiv")), "contradict each other"),
    ({}, where(("status", "in", "a, b"), ("status", "=", "c")), "contradict each other"),
    ({}, where(("limit", "=", "viel")), "compares numbers"),
    ({}, where(("gone", "=", "x")), "has no such column"),
    # The same value cannot be set twice where every value has to be its own.
    ({"limit": column("limit", "integer", generator="random-int", params={"min": "0", "max": "1000"}, unique=True)}, where(("limit", "=", "500")), "has to be unique"),
]


@pytest.mark.parametrize(("columns", "conditions", "message"), PROBLEMS, ids=[problem[2] for problem in PROBLEMS])
def test_records_that_cannot_meet_the_conditions_stop_the_run(tmp_path, run_plan, memory_store, columns, conditions, message):
    with pytest.raises(RuntimeError, match=message):
        run(tmp_path, run_plan, [customers(records=4, **columns), orders(conditions, records=5, unique=True)])


def test_no_row_of_a_lookup_list_meeting_the_conditions_stops_the_run(tmp_path, run_plan, memory_store):
    conditions = where(("status", "=", "GIBTSNICHT"))
    with pytest.raises(RuntimeError, match=r'no row of lookup list "states" meets status = "GIBTSNICHT"'):
        run(tmp_path, run_plan, [listed_customers(), orders(conditions)], lookups=[STATES])


def test_a_table_led_by_a_lookup_list_cannot_get_them(tmp_path, run_plan, memory_store):
    conditions = where(("status", "=", "AKTIV"))
    people = listed_customers()
    people["driving_lookup"] = "states"
    with pytest.raises(RuntimeError, match=r'exactly one record per row of lookup list "states", so no missing records can be created'):
        run(tmp_path, run_plan, [people, orders(conditions)], lookups=[STATES])


def test_a_condition_on_a_column_that_is_filled_in_afterwards_cannot_be_counted(tmp_path, run_plan, memory_store):
    # The customers point at their last order — afterwards, since the orders point at them.
    people = customers(last_order=fk_column("last_order", "shop.orders", "no", fk_deferred=True))
    with pytest.raises(RuntimeError, match=r'customer_id: missing records cannot be created in shop.customers — the condition on "last_order"'):
        run(tmp_path, run_plan, [people, orders(where(("last_order", "=", "1")))])


def test_a_key_that_is_left_empty_is_nothing_to_point_at(tmp_path, run_plan, memory_store):
    # Every created record would need a key of its own, and the column has none to give.
    people = customers(code=column("code", "string", generator="choice", params={"values": "a, b"}, null_percent=100))
    definition = table(
        "shop.orders",
        [fk_column("customer", "shop.customers", "code", "string", fk_conditions=where(("status", "=", "aktiv")), fk_create_missing=True)],
        records=5,
    )
    with pytest.raises(RuntimeError, match=r"customer: 1 of the records it needs in shop.customers are still missing after generating the table 4 times"):
        run(tmp_path, run_plan, [people, definition])
