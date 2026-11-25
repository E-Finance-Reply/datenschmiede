"""The built-in generators with parameters of their own: ranges, sequences, distributions, fixed values."""

import re
from datetime import date, datetime

import pytest

from plans import column, fk_column, plan, read_csv, table, written_file


def generated(run_plan, folder, columns, records=200, seed=9, **plan_extra):
    """Runs one table of the given columns and returns its rows."""
    definition = table("shop.things", columns, records=records)
    events = run_plan({**plan(folder, [definition]), "seed": seed, **plan_extra})
    return read_csv(written_file(events, "shop.things"))


def values(run_plan, folder, generator, params, type="string", records=200, **plan_extra):
    """The values one generator produces for a single column."""
    rows = generated(run_plan, folder, [column("value", type, generator=generator, params=params)], records, **plan_extra)
    return [row["value"] for row in rows]


def failure(run_plan, folder, generator, params, type="string"):
    """The message a generator stops the run with."""
    with pytest.raises(RuntimeError) as stopped:
        values(run_plan, folder, generator, params, type)
    return str(stopped.value)


# --- Dates and times -----------------------------------------------------------


def test_a_date_range_covers_both_of_its_ends(tmp_path, run_plan, memory_store):
    days = values(run_plan, tmp_path, "date-range", {"min": "2026-03-01", "max": "2026-03-05"}, "date")

    assert set(days) == {f"2026-03-0{day}" for day in range(1, 6)}


def test_a_date_range_of_business_days_leaves_the_weekend_out(tmp_path, run_plan, memory_store):
    # 2026-03-06 is a Friday, the 9th the Monday after it.
    days = values(
        run_plan, tmp_path, "date-range", {"min": "2026-03-06", "max": "2026-03-09", "business_days": "true"}, "date"
    )

    assert set(days) == {"2026-03-06", "2026-03-09"}


def test_a_date_range_without_a_business_day_stops_the_run(tmp_path, run_plan, memory_store):
    message = failure(run_plan, tmp_path, "date-range", {"min": "2026-03-07", "max": "2026-03-08", "business_days": "true"}, "date")

    assert "there is no business day from 2026-03-07 to 2026-03-08" in message


RELATIVE_BOUNDS = [
    ("today-2d", "today", {"2026-06-28", "2026-06-29", "2026-06-30"}),
    ("today", "today+1d", {"2026-06-30", "2026-07-01"}),
    ("today-1w", "today-1w", {"2026-06-23"}),
    ("today-1m", "today-1m", {"2026-05-30"}),
    ("today-1y", "today-1y", {"2025-06-30"}),
    ("TODAY - 1 D", "now", {"2026-06-29", "2026-06-30"}),
]


@pytest.mark.parametrize("low, high, expected", RELATIVE_BOUNDS)
def test_relative_bounds_count_from_the_reference_date(tmp_path, run_plan, memory_store, low, high, expected):
    days = values(
        run_plan, tmp_path, "date-range", {"min": low, "max": high}, "date", reference_date="2026-06-30T15:45:00"
    )

    assert set(days) == expected


def test_a_timestamp_range_stays_between_its_bounds_to_the_second(tmp_path, run_plan, memory_store):
    moments = values(
        run_plan, tmp_path, "datetime-range", {"min": "2026-03-01T08:00", "max": "2026-03-01T08:00:03"}, "datetime"
    )

    assert set(moments) == {f"2026-03-01 08:00:0{second}" for second in range(4)}


def test_now_keeps_the_time_of_the_reference_date(tmp_path, run_plan, memory_store):
    moments = values(
        run_plan, tmp_path, "datetime-range", {"min": "now-1h", "max": "now"}, "datetime", reference_date="2026-06-30T15:45:00"
    )

    parsed = [datetime.fromisoformat(moment) for moment in moments]
    assert datetime(2026, 6, 30, 14, 45) <= min(parsed) and max(parsed) <= datetime(2026, 6, 30, 15, 45)


def test_a_time_range_gives_times_of_day(tmp_path, run_plan, memory_store):
    times = values(run_plan, tmp_path, "time-range", {"min": "08:00", "max": "08:00:02"}, "time")

    assert set(times) == {"08:00:00", "08:00:01", "08:00:02"}


RANGE_ERRORS = [
    ("date-range", {"min": "2026-03-05", "max": "2026-03-01"}, "is after max"),
    ("date-range", {"min": "soon", "max": "2026-03-01"}, '"soon" is not a date'),
    ("date-range", {"min": "", "max": "2026-03-01"}, '"" is not a date'),
    ("datetime-range", {"min": "now", "max": "now-1h"}, "is after max"),
    ("time-range", {"min": "17:00", "max": "08:00"}, "min is after max"),
    ("time-range", {"min": "25:00", "max": "08:00"}, '"25:00" is not a time of day'),
]


@pytest.mark.parametrize("generator, params, expected", RANGE_ERRORS)
def test_a_range_that_cannot_be_read_stops_the_run(tmp_path, run_plan, memory_store, generator, params, expected):
    assert expected in failure(run_plan, tmp_path, generator, params, "date")


def test_a_date_offset_counts_from_another_column_of_the_record(tmp_path, run_plan, memory_store):
    rows = generated(
        run_plan,
        tmp_path,
        [
            column("ordered", "date", generator="date-range", params={"min": "2026-01-01", "max": "2026-12-31"}),
            column("shipped", "date", generator="date-offset", params={"base": "ordered", "min": "1", "max": "5"}, own_refs=["ordered"]),
            column("born", "date", generator="date-offset", params={"base": "ordered", "min": "-3", "max": "-3"}, own_refs=["ordered"]),
        ],
    )

    distances = {(date.fromisoformat(row["shipped"]) - date.fromisoformat(row["ordered"])).days for row in rows}
    assert distances == {1, 2, 3, 4, 5}
    assert all((date.fromisoformat(row["born"]) - date.fromisoformat(row["ordered"])).days == -3 for row in rows)


def test_a_date_offset_in_hours_keeps_the_time(tmp_path, run_plan, memory_store):
    rows = generated(
        run_plan,
        tmp_path,
        [
            column("ordered", "datetime", generator="datetime-range", params={"min": "2026-01-01T10:00", "max": "2026-01-01T10:00"}),
            column("paid", "datetime", generator="date-offset", params={"base": "ordered", "min": "2", "max": "2", "unit": "hours"}, own_refs=["ordered"]),
        ],
        records=3,
    )

    assert {row["paid"] for row in rows} == {"2026-01-01 12:00:00"}


def test_a_record_without_a_base_date_gets_no_offset_date(tmp_path, run_plan, memory_store):
    # No order exists, so every reference stays empty — and with it the order's
    # date that the offset counts from.
    orders = table("shop.orders", [column("id", "integer"), column("day", "date")], records=0)
    shipments = table(
        "shop.shipments",
        [
            fk_column("order_id", "shop.orders", "id"),
            column("ordered", "date", generator="related", params={"fk": "order_id", "column": "day"}, own_refs=["order_id"]),
            column("shipped", "date", generator="date-offset", params={"base": "ordered", "min": "1", "max": "5"}, own_refs=["ordered"]),
        ],
        records=4,
    )
    events = run_plan({**plan(tmp_path, [orders, shipments]), "seed": 9})

    rows = read_csv(written_file(events, "shop.shipments"))
    assert [(row["ordered"], row["shipped"]) for row in rows] == [("", "")] * 4


# --- Sequences and patterns ------------------------------------------------------


SEQUENCES = [
    ({}, ["1", "2", "3", "4"]),
    ({"start": "100", "step": "10"}, ["100", "110", "120", "130"]),
    ({"start": "3", "step": "-1"}, ["3", "2", "1", "0"]),
    ({"pattern": "K-####"}, ["K-0001", "K-0002", "K-0003", "K-0004"]),
    ({"start": "998", "pattern": "INV/###/A"}, ["INV/998/A", "INV/999/A", "INV/1000/A", "INV/1001/A"]),
    ({"pattern": "no "}, ["no 1", "no 2", "no 3", "no 4"]),
]


@pytest.mark.parametrize("params, expected", SEQUENCES)
def test_a_sequence_counts_and_fills_its_pattern(tmp_path, run_plan, memory_store, params, expected):
    assert values(run_plan, tmp_path, "sequence", params, records=4) == expected


def test_a_sequence_restarts_for_every_value_of_another_column(tmp_path, run_plan, memory_store):
    orders = table("shop.orders", [column("id", "integer")], records=3)
    lines = table(
        "shop.lines",
        [
            fk_column("order_id", "shop.orders", "id"),
            column("position", "integer", generator="sequence", params={"restart_by": "order_id"}, own_refs=["order_id"]),
        ],
        records={"min": 2, "max": 3},
        driving="order_id",
    )
    events = run_plan({**plan(tmp_path, [orders, lines]), "seed": 4})

    rows = read_csv(written_file(events, "shop.lines"))
    by_order = {}
    for row in rows:
        by_order.setdefault(row["order_id"], []).append(int(row["position"]))
    assert all(positions == list(range(1, len(positions) + 1)) for positions in by_order.values())
    assert len(by_order) == 3


def test_a_column_placeholder_in_a_pattern_numbers_per_value(tmp_path, run_plan, memory_store):
    rows = generated(
        run_plan,
        tmp_path,
        [
            column("year", "integer", generator="choice", params={"values": "2025, 2026"}),
            column("no", generator="sequence", params={"pattern": "{year}-###"}, own_refs=["year"]),
        ],
        records=40,
    )

    for year in ("2025", "2026"):
        numbers = [row["no"] for row in rows if row["year"] == year]
        assert numbers == [f"{year}-{index:03d}" for index in range(1, len(numbers) + 1)]


def test_a_pattern_fills_its_slots_and_keeps_the_rest(tmp_path, run_plan, memory_store):
    codes = values(run_plan, tmp_path, "pattern", {"mask": "??-## *\\#x"})

    assert all(re.fullmatch(r"[A-Z]{2}-\d{2} [A-Z0-9]#x", code) for code in codes)
    # Drawn per record, not once for all.
    assert len(set(codes)) > 150


# --- Numbers and fixed values ------------------------------------------------------


def test_normal_values_gather_around_the_mean(tmp_path, run_plan, memory_store):
    numbers = [float(v) for v in values(run_plan, tmp_path, "normal", {"mean": "100", "stddev": "15"}, "float", records=4000)]

    mean = sum(numbers) / len(numbers)
    within_one = sum(85 <= number <= 115 for number in numbers) / len(numbers)
    assert 98 < mean < 102
    # About two thirds lie within one standard deviation.
    assert 0.64 < within_one < 0.72
    assert all(len(f"{number}".split(".")[1]) <= 2 for number in numbers)


def test_normal_values_never_leave_their_range_and_do_not_pile_up_on_it(tmp_path, run_plan, memory_store):
    numbers = [
        float(v)
        for v in values(run_plan, tmp_path, "normal", {"mean": "0", "stddev": "10", "min": "-5", "max": "5", "decimals": "3"}, "float", records=3000)
    ]

    assert min(numbers) >= -5 and max(numbers) <= 5
    # Clipping would put about 60 % of the values exactly on the two bounds.
    assert sum(number in (-5.0, 5.0) for number in numbers) < 30


def test_normal_values_are_whole_in_an_integer_column(tmp_path, run_plan, memory_store):
    numbers = values(run_plan, tmp_path, "normal", {"mean": "50", "stddev": "5"}, "integer")

    assert all(re.fullmatch(r"-?\d+", number) for number in numbers)


def test_a_choice_draws_by_weight(tmp_path, run_plan, memory_store):
    drawn = values(run_plan, tmp_path, "choice", {"values": "new, paid, shipped", "weights": "70, 30, 0"}, records=2000)

    assert set(drawn) == {"new", "paid"}
    assert 0.66 < drawn.count("new") / len(drawn) < 0.74


def test_a_choice_keeps_an_escaped_comma_and_the_type_of_its_column(tmp_path, run_plan, memory_store):
    assert set(values(run_plan, tmp_path / "a", "choice", {"values": "Smith\\, John, Doe"})) == {"Smith, John", "Doe"}
    assert set(values(run_plan, tmp_path / "b", "choice", {"values": "5, 10, 15"}, "integer")) == {"5", "10", "15"}
    assert set(values(run_plan, tmp_path / "c", "choice", {"values": "ja, nein"}, "boolean")) == {"True", "False"}


CHOICE_ERRORS = [
    ({"values": " , "}, "string", 'parameter "values" holds no value'),
    ({"values": "a, b", "weights": "1"}, "string", "2 values need 2 weights"),
    ({"values": "a, b", "weights": "0, 0"}, "string", "not all zero"),
    ({"values": "a, b", "weights": "1, x"}, "string", "are not all numbers"),
    ({"values": "1, two"}, "integer", "does not fit the data type integer"),
]


@pytest.mark.parametrize("params, type, expected", CHOICE_ERRORS)
def test_a_choice_that_cannot_be_drawn_stops_the_run(tmp_path, run_plan, memory_store, params, type, expected):
    assert expected in failure(run_plan, tmp_path, "choice", params, type)


def test_a_constant_is_written_as_the_type_of_its_column(tmp_path, run_plan, memory_store):
    assert set(values(run_plan, tmp_path / "a", "constant", {"value": "EUR"}, records=3)) == {"EUR"}
    assert set(values(run_plan, tmp_path / "b", "constant", {"value": "42"}, "integer", records=3)) == {"42"}
    assert set(values(run_plan, tmp_path / "c", "constant", {"value": "1,5"}, "float", records=3)) == {"1.5"}
    assert "does not fit the data type integer" in failure(run_plan, tmp_path / "d", "constant", {"value": "x"}, "integer")


# --- Values of related records ----------------------------------------------------------


def test_a_related_value_is_the_one_of_the_record_the_foreign_key_points_at(tmp_path, run_plan, store_kind):
    products = table(
        "shop.products",
        [column("sku", "integer"), column("price", "float", generator="random-float", params={"min": "1", "max": "99"})],
        records=20,
    )
    lines = table(
        "shop.lines",
        [
            fk_column("sku", "shop.products", "sku", null_percent=10),
            column("price", "float", generator="related", params={"fk": "sku", "column": "price"}, own_refs=["sku"]),
        ],
        records=100,
    )
    events = run_plan({**plan(tmp_path, [products, lines]), "seed": 2})

    price_of = {row["sku"]: row["price"] for row in read_csv(written_file(events, "shop.products"))}
    rows = read_csv(written_file(events, "shop.lines"))
    assert all(row["price"] == price_of.get(row["sku"], "") for row in rows)
    assert sum(row["sku"] == "" for row in rows) == 10


def test_a_related_value_needs_a_foreign_key_column(tmp_path, run_plan, memory_store):
    message = failure(run_plan, tmp_path, "related", {"fk": "missing", "column": "price"})

    assert 'shop.things.value' in message and '"missing" is not a foreign key column' in message


def test_a_parameter_that_is_no_number_is_named_in_the_message(tmp_path, run_plan, memory_store):
    assert 'parameter "mean" is not a number ("many")' in failure(run_plan, tmp_path / "a", "normal", {"mean": "many", "stddev": "1"})
    assert 'parameter "stddev" has no value' in failure(run_plan, tmp_path / "b", "normal", {"mean": "1"})
    assert 'parameter "step" is not a whole number ("1.5")' in failure(run_plan, tmp_path / "c", "sequence", {"step": "1.5"})
