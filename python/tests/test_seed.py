"""The seed: the same plan with the same seed produces the same records again."""

import json
import os
from datetime import date, datetime

import pytest

import generate
from conftest import events_of
from plans import column, custom_generator, fk_column, lookup, plan, read_csv, table, written_file


def shop_plan(folder, seed=None, **extra):
    """A plan that draws in every way a run can: counts, numbers, lists, keys, dates, custom code."""
    countries = lookup("countries", ["code", "currency"], [("DE", "EUR", 3), ("CH", "CHF", 1), ("PL", "PLN", 1)])
    rolled = custom_generator(
        "rolled",
        "import random\n"
        "return pd.Series([f'{a}-{b}-{c}' for a, b, c in zip(ctx.rng.integers(0, 100, n), "
        "np.random.randint(0, 100, n), [random.randint(0, 100) for _ in range(n)])])",
    )
    customers = table(
        "shop.customers",
        [
            column("id", "uuid"),
            column("country", generator="lookup", params={"list": "countries", "column": "code"}),
            column("score", "integer", generator="random-int", params={"min": "1", "max": "1000"}),
            column("rate", "float", generator="random-float", params={"min": "0", "max": "1", "decimals": "4"}),
            column("since", "date"),
            column("seen", "datetime"),
            column("active", "boolean"),
            column("mixed", generator="custom:rolled"),
        ],
        records=40,
    )
    orders = table(
        "shop.orders",
        [
            column("id", "integer"),
            fk_column("customer_id", "shop.customers", "id", type="uuid"),
            column("amount", "float"),
        ],
        records={"min": 0, "max": 4},
        driving="customer_id",
    )
    result = plan(folder, [customers, orders], lookups=[countries], custom_generators=[rolled], **extra)
    if seed is not None:
        result["seed"] = seed
    return result


def files_of(folder):
    """Every file a run wrote below `folder`, by name."""
    output = os.path.join(folder, "output")
    contents = {}
    for name in sorted(os.listdir(output)):
        with open(os.path.join(output, name), "rb") as handle:
            contents[name] = handle.read()
    return contents


def test_the_same_seed_gives_the_same_files(tmp_path, run_plan, memory_store):
    run_plan(shop_plan(tmp_path / "a", seed=42, reference_date="2026-06-30"))
    run_plan(shop_plan(tmp_path / "b", seed=42, reference_date="2026-06-30"))

    first, second = files_of(tmp_path / "a"), files_of(tmp_path / "b")
    assert sorted(first) == ["shop_customers.csv", "shop_orders.csv"]
    assert first == second


def test_another_seed_gives_other_files(tmp_path, run_plan, memory_store):
    run_plan(shop_plan(tmp_path / "a", seed=42, reference_date="2026-06-30"))
    run_plan(shop_plan(tmp_path / "b", seed=43, reference_date="2026-06-30"))

    assert files_of(tmp_path / "a")["shop_customers.csv"] != files_of(tmp_path / "b")["shop_customers.csv"]


def test_both_stores_give_the_same_files(tmp_path, monkeypatch, run_plan):
    pytest.importorskip("duckdb")
    run_plan(shop_plan(tmp_path / "duck", seed=7, reference_date="2026-06-30"))
    monkeypatch.setattr(generate, "open_store", lambda temp_root=None: generate.MemoryStore())
    run_plan(shop_plan(tmp_path / "memory", seed=7, reference_date="2026-06-30"))

    assert files_of(tmp_path / "duck") == files_of(tmp_path / "memory")


def test_a_run_without_a_seed_reports_the_one_it_drew(tmp_path, run_plan, memory_store):
    events = run_plan(shop_plan(tmp_path / "a", reference_date="2026-06-30"))
    start = events_of(events, "start")[0]
    assert start["seed_fixed"] is False

    # Entering the reported seed repeats exactly that run.
    repeated = run_plan(shop_plan(tmp_path / "b", seed=start["seed"], reference_date="2026-06-30"))
    assert events_of(repeated, "start")[0] == {**start, "seed_fixed": True}
    assert files_of(tmp_path / "a") == files_of(tmp_path / "b")


def test_two_runs_without_a_seed_differ(tmp_path, run_plan, memory_store):
    run_plan(shop_plan(tmp_path / "a"))
    run_plan(shop_plan(tmp_path / "b"))

    assert files_of(tmp_path / "a")["shop_customers.csv"] != files_of(tmp_path / "b")["shop_customers.csv"]


def test_a_new_column_leaves_the_other_columns_as_they_were(tmp_path, run_plan, memory_store):
    before = shop_plan(tmp_path / "a", seed=5, reference_date="2026-06-30")
    after = shop_plan(tmp_path / "b", seed=5, reference_date="2026-06-30")
    # Inserted in the middle, and drawing itself.
    after["tables"][0]["columns"].insert(2, column("extra", "integer", generator="random-int", params={"min": "1", "max": "9"}))

    rows_before = read_csv(written_file(run_plan(before), "shop.customers"))
    rows_after = read_csv(written_file(run_plan(after), "shop.customers"))
    for row in rows_after:
        del row["extra"]
    assert rows_after == rows_before


def test_a_new_table_leaves_the_other_tables_as_they_were(tmp_path, run_plan, memory_store):
    before = shop_plan(tmp_path / "a", seed=5, reference_date="2026-06-30")
    after = shop_plan(tmp_path / "b", seed=5, reference_date="2026-06-30")
    after["tables"].insert(0, table("shop.added", [column("value", "float")], records=30))
    run_plan(before)
    run_plan(after)

    first, second = files_of(tmp_path / "a"), files_of(tmp_path / "b")
    assert {name: second[name] for name in first} == first


def test_faker_values_repeat_with_the_seed(tmp_path, run_plan, memory_store):
    pytest.importorskip("faker")

    def names(folder, seed):
        people = table(
            "shop.people",
            [
                column("name", generator="faker", params={"provider": "name", "locale": "de_DE"}),
                column("city", generator="faker", params={"provider": "city", "locale": "de_DE"}),
            ],
            records=15,
        )
        events = run_plan({**plan(folder, [people]), "seed": seed})
        return read_csv(written_file(events, "shop.people"))

    assert names(tmp_path / "a", 1) == names(tmp_path / "b", 1)
    assert names(tmp_path / "c", 2) != names(tmp_path / "a", 1)


def test_default_dates_count_back_from_the_reference_date(tmp_path, run_plan, memory_store):
    events = run_plan(shop_plan(tmp_path, seed=1, reference_date="2020-03-01T12:00:00"))

    rows = read_csv(written_file(events, "shop.customers"))
    days = [date.fromisoformat(row["since"]) for row in rows]
    moments = [datetime.fromisoformat(row["seen"]) for row in rows]
    assert date(2019, 3, 2) <= min(days) and max(days) < date(2020, 3, 1)
    assert datetime(2019, 3, 2, 12) <= min(moments) and max(moments) < datetime(2020, 3, 1, 12)


def test_an_unreadable_reference_date_stops_the_run(tmp_path, capsys):
    with pytest.raises(SystemExit) as stopped:
        generate.Runner(plan(tmp_path, [], reference_date="31.01.2026"))

    assert stopped.value.code == 2
    error = json.loads(capsys.readouterr().out)
    assert error["event"] == "error"
    assert error["message"].startswith('Invalid reference date "31.01.2026"')
