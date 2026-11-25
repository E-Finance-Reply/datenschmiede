"""Uniqueness: columns marked unique, the primary key, and the combination of a composite key."""

import pytest

from plans import column, custom_generator, fk_column, lookup, plan, read_csv, table, written_file


def with_seed(folder, tables, **extra):
    return {**plan(folder, tables, **extra), "seed": 3}


def values_of(events, label, name):
    return [row[name] for row in read_csv(written_file(events, label))]


def test_a_unique_number_column_uses_every_value_of_a_tight_range_once(tmp_path, run_plan, memory_store):
    numbers = table(
        "shop.numbers",
        [column("code", "integer", generator="random-int", params={"min": "1", "max": "50"}, unique=True)],
        records=50,
    )
    events = run_plan(with_seed(tmp_path, [numbers]))

    assert sorted(values_of(events, "shop.numbers", "code"), key=int) == [str(i) for i in range(1, 51)]


def test_the_only_primary_key_column_is_unique_without_being_marked(tmp_path, run_plan, memory_store):
    numbers = table(
        "shop.numbers",
        [column("code", "integer", generator="random-int", params={"min": "1", "max": "100000"}, pk=True)],
        records=5000,
    )
    events = run_plan(with_seed(tmp_path, [numbers]))

    codes = values_of(events, "shop.numbers", "code")
    assert len(set(codes)) == 5000


def test_a_column_that_is_not_marked_keeps_its_duplicates(tmp_path, run_plan, memory_store):
    numbers = table(
        "shop.numbers", [column("code", "integer", generator="random-int", params={"min": "1", "max": "5"})], records=50
    )
    events = run_plan(with_seed(tmp_path, [numbers]))

    assert len(set(values_of(events, "shop.numbers", "code"))) == 5


def test_a_range_too_small_for_the_records_stops_the_run(tmp_path, run_plan, memory_store):
    numbers = table(
        "shop.numbers",
        [column("code", "integer", generator="random-int", params={"min": "1", "max": "9"}, unique=True)],
        records=10,
    )

    with pytest.raises(RuntimeError, match="shop.numbers.code must be unique, but 1..9 holds only 9 values for 10 records"):
        run_plan(with_seed(tmp_path, [numbers]))


def test_asking_for_uniqueness_leaves_the_values_that_were_unique_alone(tmp_path, run_plan, memory_store):
    def scores(folder, unique):
        people = table(
            "shop.people",
            [column("score", "float", generator="random-float", params={"min": "0", "max": "9", "decimals": "1"}, unique=unique)],
            records=40,
        )
        return values_of(run_plan(with_seed(folder, [people])), "shop.people", "score")

    plain, unique = scores(tmp_path / "a", False), scores(tmp_path / "b", True)
    assert len(set(plain)) < 40 and len(set(unique)) == 40
    # Only the repeated values were drawn again: where a value occurred for the
    # first time, it is still the one the column has without the mark.
    first_occurrences = [index for index, value in enumerate(plain) if value not in plain[:index]]
    assert [unique[index] for index in first_occurrences] == [plain[index] for index in first_occurrences]


def test_a_generator_without_enough_distinct_values_stops_the_run(tmp_path, run_plan, memory_store):
    days = table("shop.days", [column("day", "date", unique=True)], records=400)

    with pytest.raises(RuntimeError, match="shop.days.day must be unique, but .* still occur more than once"):
        run_plan({**with_seed(tmp_path, [days]), "reference_date": "2026-06-30"})


def test_a_custom_generator_is_asked_again_for_its_duplicates(tmp_path, run_plan, memory_store):
    rolled = custom_generator("rolled", "return pd.Series(ctx.rng.integers(0, 60, n))")
    numbers = table("shop.numbers", [column("code", "integer", generator="custom:rolled", unique=True)], records=50)
    events = run_plan(with_seed(tmp_path, [numbers], custom_generators=[rolled]))

    assert len(set(values_of(events, "shop.numbers", "code"))) == 50


def test_a_custom_generator_that_always_answers_the_same_stops_the_run(tmp_path, run_plan, memory_store):
    same = custom_generator("same", 'return pd.Series(["x"] * n)')
    broken = table("shop.broken", [column("code", generator="custom:same", unique=True)], records=5)

    with pytest.raises(RuntimeError, match="shop.broken.code must be unique, but 4 of 5 values still occur more than once"):
        run_plan(with_seed(tmp_path, [broken], custom_generators=[same]))


def test_a_combined_column_cannot_be_drawn_again(tmp_path, run_plan, memory_store):
    people = table(
        "shop.people",
        [
            column("kind", "integer", generator="random-int", params={"min": "1", "max": "2"}),
            column("label", generator="combine", params={"template": "K{kind}"}, own_refs=["kind"], unique=True),
        ],
        records=10,
    )

    with pytest.raises(RuntimeError, match="shop.people.label must be unique, but is built from other columns"):
        run_plan(with_seed(tmp_path, [people]))


def test_a_unique_lookup_column_uses_every_list_row_at_most_once(tmp_path, run_plan, memory_store):
    codes = lookup("codes", ["code", "title"], [(f"C{i}", f"Title {i}", i + 1) for i in range(30)])
    items = table(
        "shop.items",
        [
            column("code", generator="lookup", params={"list": "codes", "column": "code"}, unique=True),
            column("title", generator="lookup", params={"list": "codes", "column": "title"}),
        ],
        records=30,
    )
    events = run_plan(with_seed(tmp_path, [items], lookups=[codes]))

    rows = read_csv(written_file(events, "shop.items"))
    assert sorted(row["code"] for row in rows) == sorted(f"C{i}" for i in range(30))
    # Still one row per record: the title belongs to the code next to it.
    assert all(row["title"] == f"Title {row['code'][1:]}" for row in rows)


def test_more_records_than_list_rows_cannot_be_unique(tmp_path, run_plan, memory_store):
    codes = lookup("codes", ["code"], [("A", 1), ("B", 1), ("C", 0)])
    items = table(
        "shop.items", [column("code", generator="lookup", params={"list": "codes", "column": "code"}, unique=True)], records=3
    )

    with pytest.raises(RuntimeError, match='3 records need distinct rows of lookup list "codes", which has only 2'):
        run_plan(with_seed(tmp_path, [items], lookups=[codes]))


def test_a_unique_foreign_key_gives_every_parent_at_most_one_record(tmp_path, run_plan, store_kind):
    people = table("shop.people", [column("id", "integer")], records=30)
    passports = table(
        "shop.passports",
        [column("no", "integer"), fk_column("person_id", "shop.people", "id", unique=True, null_percent=20)],
        records=25,
    )
    events = run_plan(with_seed(tmp_path, [people, passports]))

    owners = values_of(events, "shop.passports", "person_id")
    named = [owner for owner in owners if owner != ""]
    # A fifth stays without a person; the others each name a different one.
    assert len(owners) - len(named) == 5
    assert len(set(named)) == len(named) == 20
    assert set(named) <= {str(i) for i in range(1, 31)}


def test_more_unique_references_than_parents_stop_the_run(tmp_path, run_plan, memory_store):
    people = table("shop.people", [column("id", "integer")], records=3)
    passports = table("shop.passports", [fk_column("person_id", "shop.people", "id", unique=True)], records=4)

    with pytest.raises(RuntimeError, match="4 records need a parent of their own and shop.people.id has only 3"):
        run_plan(with_seed(tmp_path, [people, passports]))


def test_a_unique_foreign_key_that_decides_the_rows_needs_one_record_per_parent(tmp_path, run_plan, memory_store):
    people = table("shop.people", [column("id", "integer")], records=5)

    def details(per_person):
        return table(
            "shop.details",
            [fk_column("person_id", "shop.people", "id", pk=True)],
            records=per_person,
            driving="person_id",
        )

    events = run_plan(with_seed(tmp_path / "ok", [people, details({"min": 0, "max": 1})]))
    owners = values_of(events, "shop.details", "person_id")
    assert len(set(owners)) == len(owners) <= 5

    with pytest.raises(RuntimeError, match='shop.details.person_id must be unique, but the number of records per record of shop.people is 1..2'):
        run_plan(with_seed(tmp_path / "bad", [people, details({"min": 1, "max": 2})]))


def test_a_composite_key_is_unique_as_a_pair(tmp_path, run_plan, store_kind):
    orders = table("shop.orders", [column("id", "integer")], records=200)
    products = table("shop.products", [column("sku", "integer")], records=6)
    items = table(
        "shop.items",
        [
            fk_column("order_id", "shop.orders", "id", pk=True),
            fk_column("sku", "shop.products", "sku", pk=True),
        ],
        records={"min": 1, "max": 4},
        driving="order_id",
    )
    events = run_plan(with_seed(tmp_path, [orders, products, items]))

    rows = read_csv(written_file(events, "shop.items"))
    pairs = [(row["order_id"], row["sku"]) for row in rows]
    assert len(set(pairs)) == len(pairs)
    # Each column of the pair repeats on its own — only the combination is unique.
    assert len({sku for _, sku in pairs}) == 6
    assert len({order for order, _ in pairs}) == 200 < len(pairs)


def test_a_composite_key_without_enough_combinations_stops_the_run(tmp_path, run_plan, memory_store):
    orders = table("shop.orders", [column("id", "integer")], records=10)
    products = table("shop.products", [column("sku", "integer")], records=2)
    items = table(
        "shop.items",
        [fk_column("order_id", "shop.orders", "id", pk=True), fk_column("sku", "shop.products", "sku", pk=True)],
        records={"min": 3, "max": 3},
        driving="order_id",
    )

    with pytest.raises(RuntimeError, match=r"the primary key \(order_id, sku\) is still not unique for 10 of 30 records"):
        run_plan(with_seed(tmp_path, [orders, products, items]))


def test_unique_values_repeat_with_the_seed(tmp_path, run_plan, memory_store):
    def codes(folder):
        numbers = table(
            "shop.numbers",
            [column("code", "float", generator="random-float", params={"min": "0", "max": "5", "decimals": "1"}, unique=True)],
            records=30,
        )
        return values_of(run_plan(with_seed(folder, [numbers])), "shop.numbers", "code")

    assert codes(tmp_path / "a") == codes(tmp_path / "b")
