"""Conditions of a foreign key: it only points at the records of the referenced table that meet them."""

import json
from collections import Counter

import pytest

from conftest import events_of
from plans import column, custom_generator, fk_column, lookup, plan, read_csv, table, written_file

# Returns exactly the values a test names, as the kind of column a generator
# would produce: numbers, timestamps, durations, or objects.
FIXED = custom_generator(
    "fixed",
    "import json\n"
    "kind = params.get('kind')\n"
    "values = pd.Series(json.loads(params['values']), dtype=object if kind in ('object', 'text') else None)\n"
    "if kind == 'date':\n"
    "    return pd.to_datetime(values)\n"
    "if kind == 'time':\n"
    "    return pd.to_timedelta(values)\n"
    "return values",
)


def fixed(name, type, values, kind=""):
    return column(name, type, generator="custom:fixed", params={"values": json.dumps(values), "kind": kind})


#                 1        2        3           4        5      6        7      8
STATUS = ["aktiv", "aktiv", "gesperrt", "aktiv", "neu", "aktiv", None, "gesperrt"]
COUNTRY = ["DE", "AT", "DE", "CH", "DE", "DE", "AT", "DE"]
LIMIT = [100, 500, 1000, 250, 0, 5000, 750, None]
SINCE = ["2026-01-10", "2025-06-01", "2026-03-01", "2024-12-31", "2026-02-15", "2025-01-01", "2026-01-01", "2025-11-30"]
VIP = [True, False, False, True, False, True, False, False]
OPENS = ["08:00:00", "09:00:00", "09:30:00", "07:15:00", "10:00:00", "08:30:00", "12:00:00", "09:00:00"]


def customers():
    """Eight customers whose values are known, so a test can say which of them a condition lets through."""
    return table(
        "shop.customers",
        [
            column("id", "integer", pk=True),
            fixed("status", "string", STATUS, "text"),
            fixed("country", "string", COUNTRY, "text"),
            fixed("limit", "integer", LIMIT),
            fixed("since", "date", SINCE, "date"),
            fixed("vip", "boolean", VIP),
            fixed("opens", "time", OPENS, "time"),
        ],
        records=8,
    )


def where(*conditions):
    return [{"column": name, "operator": operator, "value": value} for name, operator, value in conditions]


def orders(conditions, records=300, **extra):
    """Orders whose customer has to meet the conditions."""
    return table(
        "shop.orders",
        [column("no", "integer"), fk_column("customer_id", "shop.customers", "id", fk_conditions=conditions, **extra)],
        records=records,
    )


def run(tmp_path, run_plan, tables, **extra):
    return run_plan({**plan(tmp_path, tables, custom_generators=[FIXED], **extra), "seed": 5})


def referenced(tmp_path, run_plan, conditions, **extra):
    """The customers the orders point at."""
    events = run(tmp_path, run_plan, [customers(), orders(conditions)], **extra)
    return {row["customer_id"] for row in read_csv(written_file(events, "shop.orders"))}


def test_a_foreign_key_only_points_at_records_that_meet_its_condition(tmp_path, run_plan, store_kind):
    assert referenced(tmp_path, run_plan, where(("status", "=", "aktiv"))) == {"1", "2", "4", "6"}


def test_a_record_has_to_meet_every_condition(tmp_path, run_plan, store_kind):
    found = referenced(tmp_path, run_plan, where(("status", "=", "aktiv"), ("country", "=", "DE"), ("limit", ">", "100")))

    assert found == {"6"}


def test_without_conditions_every_record_can_be_pointed_at(tmp_path, run_plan, memory_store):
    assert referenced(tmp_path, run_plan, []) == {str(number) for number in range(1, 9)}


CASES = [
    # Texts: equal, not equal, one of several — and what a missing value is to each.
    ("status", "!=", "aktiv", "3 5 7 8"),
    ("status", "in", "gesperrt, neu", "3 5 8"),
    ("status", "=", "", "7"),
    ("status", "!=", "", "1 2 3 4 5 6 8"),
    ("status", ">", "b", "3 5 8"),
    # Numbers are compared as numbers, a missing one meets no ordering.
    ("limit", ">=", "500", "2 3 6 7"),
    ("limit", "<", "250", "1 5"),
    ("limit", "=", "1000", "3"),
    ("limit", "=", "1000,0", "3"),
    ("limit", "!=", "1000", "1 2 4 5 6 7 8"),
    ("limit", "in", "100, 250, 9", "1 4"),
    ("limit", "=", "", "8"),
    ("id", "<=", "2", "1 2"),
    # Dates: fixed, or relative to the reference date of the run.
    ("since", ">=", "2026-01-10", "1 3 5"),
    ("since", "=", "2025-06-01", "2"),
    ("since", "<", "today-1y", "4 6"),
    ("since", "in", "2026-01-01, 2026-03-01", "3 7"),
    # Truth values and times of day.
    ("vip", "=", "true", "1 4 6"),
    ("vip", "=", "nein", "2 3 5 7 8"),
    ("vip", "!=", "true", "2 3 5 7 8"),
    ("opens", "<=", "08:30", "1 4 6"),
    ("opens", "=", "09:00:00", "2 8"),
]


@pytest.mark.parametrize("name,operator,value,expected", CASES)
def test_a_condition_compares_the_kind_of_value_the_column_holds(tmp_path, run_plan, store_kind, name, operator, value, expected):
    found = referenced(tmp_path, run_plan, where((name, operator, value)), reference_date="2026-03-15")

    assert found == set(expected.split())


def test_the_texts_of_a_lookup_list_are_compared_as_the_data_type_of_the_column(tmp_path, run_plan, store_kind):
    # "1000" is below "500" as a text and above it as a number.
    tiers = lookup("tiers", ["id", "limit", "active", "since"], [(1, "100", "ja", "2026-01-01", 1), (2, "500", "nein", "2026-02-01", 1), (3, "1000", "ja", "2026-03-01", 1)])
    accounts = table(
        "shop.customers",
        [
            column("id", "integer", generator="lookup", params={"list": "tiers", "column": "id"}),
            column("limit", "integer", generator="lookup", params={"list": "tiers", "column": "limit"}),
            column("active", "boolean", generator="lookup", params={"list": "tiers", "column": "active"}),
            column("since", "date", generator="lookup", params={"list": "tiers", "column": "since"}),
        ],
        driving_lookup="tiers",
    )

    def found(*conditions):
        events = run_plan({**plan(tmp_path, [accounts, orders(where(*conditions))], lookups=[tiers]), "seed": 5})
        return {row["customer_id"] for row in read_csv(written_file(events, "shop.orders"))}

    assert found(("limit", ">", "500")) == {"3"}
    assert found(("active", "=", "true")) == {"1", "3"}
    assert found(("since", "<", "2026-02-15"), ("id", "!=", "1")) == {"2"}


def test_only_the_parents_that_meet_the_conditions_get_records(tmp_path, run_plan, store_kind):
    deliveries = table(
        "shop.orders",
        [column("no", "integer"), fk_column("customer_id", "shop.customers", "id", fk_conditions=where(("status", "=", "aktiv")))],
        records={"min": 2, "max": 2},
        driving="customer_id",
    )
    events = run(tmp_path, run_plan, [customers(), deliveries])

    rows = read_csv(written_file(events, "shop.orders"))
    assert Counter(row["customer_id"] for row in rows) == {"1": 2, "2": 2, "4": 2, "6": 2}
    assert events_of(events, "table_done")[1]["records"] == 8


def test_a_unique_foreign_key_uses_every_matching_parent_at_most_once(tmp_path, run_plan, store_kind):
    events = run(tmp_path, run_plan, [customers(), orders(where(("status", "=", "aktiv")), records=4, unique=True)])

    rows = read_csv(written_file(events, "shop.orders"))
    assert sorted(row["customer_id"] for row in rows) == ["1", "2", "4", "6"]


def test_more_unique_references_than_matching_parents_stop_the_run(tmp_path, run_plan, memory_store):
    with pytest.raises(RuntimeError, match=r'must be unique.*has only 4 that meet status = "aktiv"'):
        run(tmp_path, run_plan, [customers(), orders(where(("status", "=", "aktiv")), records=5, unique=True)])


def test_the_empty_share_applies_on_top_of_the_conditions(tmp_path, run_plan, memory_store):
    events = run(tmp_path, run_plan, [customers(), orders(where(("country", "=", "AT")), records=200, null_percent=25)])

    found = Counter(row["customer_id"] for row in read_csv(written_file(events, "shop.orders")))
    assert found[""] == 50
    assert set(found) == {"", "2", "7"}


def test_conditions_no_record_meets_leave_the_references_empty_and_say_so(tmp_path, run_plan, memory_store):
    events = run(tmp_path, run_plan, [customers(), orders(where(("status", "=", "Aktiv")), records=10)])

    assert {row["customer_id"] for row in read_csv(written_file(events, "shop.orders"))} == {""}
    messages = [event["message"] for event in events_of(events, "log") if event.get("table") == "shop.orders"]
    assert any('none of the 8 records of shop.customers meets status = "Aktiv"' in message for message in messages)


# Code written for values, as most is: handed none, it fails.
FRAGILE = custom_generator("fragile", "return pd.Series([int(ctx.column('customer_id').max()) % 2] * n)")


def test_without_a_parent_that_meets_the_conditions_the_table_stays_empty(tmp_path, run_plan, store_kind):
    deliveries = table(
        "shop.orders",
        [
            column("no", "integer"),
            fk_column("customer_id", "shop.customers", "id", fk_conditions=where(("status", "=", "Aktiv"))),
            # Custom code is not run where there is nothing to compute.
            column("parity", "integer", generator="custom:fragile"),
        ],
        records={"min": 1, "max": 3},
        driving="customer_id",
    )
    events = run_plan({**plan(tmp_path, [customers(), deliveries], custom_generators=[FIXED, FRAGILE]), "seed": 5})

    assert read_csv(written_file(events, "shop.orders")) == []
    assert events_of(events, "table_done")[1]["records"] == 0
    messages = [event["message"] for event in events_of(events, "log") if event.get("table") == "shop.orders"]
    assert any('none of the 8 records of shop.customers meets status = "Aktiv"' in message for message in messages)
    # The header is still written: an empty file of the right shape.
    with open(written_file(events, "shop.orders"), encoding="utf-8") as handle:
        assert handle.read().splitlines() == ['"no";"customer_id";"parity"']


PROBLEMS = [
    (("gone", "=", "x"), "cannot be checked"),
    (("limit", "=", "viel"), "compares numbers"),
    (("since", ">", "gestern"), "compares dates"),
    (("vip", "=", "vielleicht"), "compares truth values"),
    (("opens", "<", "früh"), "compares times of day"),
    (("status", "like", "a%"), "unknown comparison"),
    (("limit", ">", ""), "no value to compare with"),
    (("status", "in", " , "), "no values to compare with"),
]


@pytest.mark.parametrize("condition,message", PROBLEMS)
def test_a_condition_that_cannot_be_checked_stops_the_run(tmp_path, run_plan, memory_store, condition, message):
    with pytest.raises(RuntimeError, match=message):
        run(tmp_path, run_plan, [customers(), orders(where(condition))])


# --- A foreign key to the table itself ---------------------------------------


def staff(records=300, max_depth="", **boss):
    """Employees of whom only a manager can be somebody's superior."""
    reference = fk_column("boss", "hr.staff", "nr", fk_conditions=where(("role", "=", "manager")), **boss)
    if max_depth:
        reference["generator"]["params"]["max_depth"] = max_depth
    return table(
        "hr.staff",
        [
            # Declared before the column its condition looks at, on purpose.
            reference,
            column("nr", "integer", pk=True),
            column("role", generator="choice", params={"values": "manager, clerk, clerk"}),
        ],
        records=records,
    )


def staff_rows(tmp_path, run_plan, definition):
    events = run_plan({**plan(tmp_path, [definition]), "seed": 9})
    return read_csv(written_file(events, "hr.staff"))


def depth_of(rows):
    """The number of levels of the hierarchy."""
    parent = {row["nr"]: row["boss"] for row in rows}
    level = {}
    for row in rows:
        # A superior stands before the records below it, so its level is known.
        level[row["nr"]] = 1 if parent[row["nr"]] == "" else level[parent[row["nr"]]] + 1
    return max(level.values())


def test_in_a_hierarchy_only_records_that_meet_the_conditions_are_parents(tmp_path, run_plan, memory_store):
    rows = staff_rows(tmp_path, run_plan, staff())

    position = {row["nr"]: index for index, row in enumerate(rows)}
    role = {row["nr"]: row["role"] for row in rows}
    first_manager = next(index for index, row in enumerate(rows) if row["role"] == "manager")
    for index, row in enumerate(rows):
        if index <= first_manager:
            assert row["boss"] == "", "a superior although no manager stands before the record"
        else:
            assert role[row["boss"]] == "manager"
            assert position[row["boss"]] < index
    assert len({row["boss"] for row in rows}) > 10


def test_the_depth_of_a_hierarchy_with_conditions_is_limited(tmp_path, run_plan, memory_store):
    rows = staff_rows(tmp_path, run_plan, staff(records=500, max_depth="3"))

    role = {row["nr"]: row["role"] for row in rows}
    assert depth_of(rows) == 3
    assert all(role[row["boss"]] == "manager" for row in rows if row["boss"] != "")


def test_unique_chains_only_run_through_records_that_meet_the_conditions(tmp_path, run_plan, memory_store):
    rows = staff_rows(tmp_path, run_plan, staff(records=120, unique=True))

    role = {row["nr"]: row["role"] for row in rows}
    bosses = [row["boss"] for row in rows if row["boss"] != ""]
    assert len(bosses) == len(set(bosses)), "a superior with two direct reports"
    assert bosses and all(role[boss] == "manager" for boss in bosses)
    # Whoever follows a clerk starts a new chain.
    for before, row in zip(rows, rows[1:]):
        assert (row["boss"] == before["nr"]) == (before["role"] == "manager")


def test_a_preview_gives_a_unique_foreign_key_as_many_records_as_it_can_point_at(tmp_path, run_plan, memory_store):
    # Four of the eight customers are active. A project lets such a foreign key
    # decide the number of records; a preview asks for the same handful of
    # every table, and eight orders would not find a customer each.
    tables = [customers(), orders(where(("status", "=", "aktiv")), records=8, unique=True)]
    events = run(tmp_path / "preview", run_plan, tables, preview={"table": "shop.orders", "limit": 20})

    rows = events_of(events, "preview")[0]["rows"]
    assert sorted(row[1] for row in rows) == ["1", "2", "4", "6"]
    assert any("4 instead of 8 records" in event.get("message", "") for event in events_of(events, "log"))

    # A run generates what the project asks for — and says what does not fit.
    with pytest.raises(RuntimeError, match="8 records need a parent of their own and shop.customers.id has only 4"):
        run(tmp_path / "run", run_plan, tables)


def test_a_preview_leaves_a_table_alone_whose_unique_foreign_key_finds_enough_records(tmp_path, run_plan, memory_store):
    tables = [customers(), orders([], records=8, unique=True), orders(where(("status", "=", "aktiv")), records=8)]
    tables[2]["label"], tables[2]["name"], tables[2]["path"] = "shop.offers", "offers", "shop.offers.td"
    for target in ("shop.orders", "shop.offers"):
        events = run(tmp_path / target, run_plan, tables, preview={"table": target, "limit": 20})

        assert len(events_of(events, "preview")[0]["rows"]) == 8
        assert not any("instead of" in event.get("message", "") for event in events_of(events, "log"))
