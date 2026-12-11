"""Foreign keys that are filled in afterwards: what lets two tables reference each other."""

import pytest

from conftest import events_of
from plans import column, fk_column, plan, read_csv, table, written_file


def customers(records=30, **main_account):
    """Customers pointing at their main account — a foreign key that waits for the accounts, which point back."""
    return table(
        "bank.customers",
        [
            column("id", "integer", pk=True),
            column("name", "string", generator="choice", params={"values": "Anna, Ben, Cem"}),
            fk_column("main_account", "bank.accounts", "id", **{"fk_deferred": True, **main_account}),
            column("note", "string", generator="choice", params={"values": "x, y"}),
        ],
        records=records,
    )


def accounts(per_customer=(1, 3), kinds="giro, depot"):
    return table(
        "bank.accounts",
        [
            column("id", "integer", pk=True),
            fk_column("owner", "bank.customers", "id"),
            column("kind", "string", generator="choice", params={"values": kinds}),
        ],
        records={"min": per_customer[0], "max": per_customer[1]},
        driving="owner",
    )


def run(tmp_path, run_plan, tables, **extra):
    return run_plan({**plan(tmp_path, tables, **extra), "seed": 5})


def rows_of(events, label):
    return read_csv(written_file(events, label))


def test_two_tables_can_reference_each_other(tmp_path, run_plan, store_kind):
    events = run(tmp_path, run_plan, [customers(), accounts()])

    people, held = rows_of(events, "bank.customers"), rows_of(events, "bank.accounts")
    assert len(people) == 30
    assert 30 <= len(held) <= 90
    # Every account belongs to a customer, as the project's number per customer says...
    assert {row["owner"] for row in held} == {row["id"] for row in people}
    # ...and every customer points at an account that exists — any of them, not necessarily one of their own.
    assert all(row["main_account"] != "" for row in people)
    assert {row["main_account"] for row in people} <= {row["id"] for row in held}
    assert len({row["main_account"] for row in people}) > 1
    # The file keeps the column order of the definition, the late column in its place.
    assert list(people[0]) == ["id", "name", "main_account", "note"]


def test_the_table_that_waits_is_finished_once_the_other_exists(tmp_path, run_plan, memory_store):
    events = run(tmp_path, run_plan, [customers(), accounts()])

    assert [event["table"] for event in events_of(events, "table_start")] == ["bank.customers", "bank.accounts"]
    assert [event["table"] for event in events_of(events, "table_done")] == ["bank.accounts", "bank.customers"]
    assert [(event["table"], event["records"]) for event in events_of(events, "table_done")][1] == ("bank.customers", 30)
    notes = [event["message"] for event in events_of(events, "log") if event.get("table") == "bank.customers"]
    assert "main_account: filled in once bank.accounts exists." in notes
    # Its other columns come first, the late one only after the accounts.
    order = [(event["table"], event["column"]) for event in events_of(events, "column_done")]
    assert order.index(("bank.customers", "note")) < order.index(("bank.accounts", "kind")) < order.index(("bank.customers", "main_account"))


def test_without_the_mark_the_run_says_what_to_do(tmp_path, run_plan, memory_store, capsys):
    with pytest.raises(SystemExit):
        run(tmp_path, run_plan, [customers(fk_deferred=False), accounts()])
    assert "mark one of the two foreign keys as filled in afterwards" in capsys.readouterr().out


def test_a_foreign_key_that_waits_does_not_decide_the_records(tmp_path, run_plan, memory_store):
    # 30 customers, although their foreign key points at a table with far more records.
    events = run(tmp_path, run_plan, [customers(), accounts(per_customer=(3, 3))])
    assert len(rows_of(events, "bank.customers")) == 30
    assert len(rows_of(events, "bank.accounts")) == 90


def test_its_conditions_are_met(tmp_path, run_plan, store_kind):
    conditions = [{"column": "kind", "operator": "=", "value": "giro"}]
    events = run(tmp_path, run_plan, [customers(fk_conditions=conditions), accounts()])

    giro = {row["id"] for row in rows_of(events, "bank.accounts") if row["kind"] == "giro"}
    assert giro
    assert {row["main_account"] for row in rows_of(events, "bank.customers")} <= giro


def test_it_can_have_the_records_it_is_missing_created_in_the_table_it_waits_for(tmp_path, run_plan, memory_store):
    conditions = [{"column": "kind", "operator": "=", "value": "tagesgeld"}]
    events = run(tmp_path, run_plan, [customers(fk_conditions=conditions, fk_create_missing=True), accounts()])

    # No account is of that kind on its own: one is created, and every customer points at it.
    special = [row["id"] for row in rows_of(events, "bank.accounts") if row["kind"] == "tagesgeld"]
    assert len(special) == 1
    assert {row["main_account"] for row in rows_of(events, "bank.customers")} == set(special)


def test_a_unique_one_gets_a_record_for_each_of_its_records_which_exist_by_then(tmp_path, run_plan, store_kind):
    conditions = [{"column": "kind", "operator": "=", "value": "tagesgeld"}]
    events = run(tmp_path, run_plan, [customers(fk_conditions=conditions, fk_create_missing=True, unique=True), accounts()])

    special = [row["id"] for row in rows_of(events, "bank.accounts") if row["kind"] == "tagesgeld"]
    assert len(special) == 30
    assert sorted(row["main_account"] for row in rows_of(events, "bank.customers")) == sorted(special)


def test_it_can_be_unique(tmp_path, run_plan, store_kind):
    events = run(tmp_path, run_plan, [customers(unique=True), accounts(per_customer=(2, 2))])

    taken = [row["main_account"] for row in rows_of(events, "bank.customers")]
    assert len(set(taken)) == len(taken) == 30


def test_its_share_of_empty_values_is_kept(tmp_path, run_plan, store_kind):
    events = run(tmp_path, run_plan, [customers(null_percent=40), accounts()])

    people = rows_of(events, "bank.customers")
    assert sum(1 for row in people if row["main_account"] == "") == 12
    assert {row["main_account"] for row in people} - {""} <= {row["id"] for row in rows_of(events, "bank.accounts")}


def test_a_column_that_reads_it_waits_with_it(tmp_path, run_plan, store_kind):
    people = customers()
    people["columns"].insert(
        1, column("label", "string", generator="combine", params={"template": "K{id}-A{main_account}"}, own_refs=["id", "main_account"])
    )
    events = run(tmp_path, run_plan, [people, accounts()])

    rows = rows_of(events, "bank.customers")
    assert all(row["label"] == f'K{row["id"]}-A{row["main_account"]}' for row in rows)
    assert list(rows[0]) == ["id", "label", "name", "main_account", "note"]
    order = [(event["table"], event["column"]) for event in events_of(events, "column_done")]
    assert order.index(("bank.accounts", "kind")) < order.index(("bank.customers", "main_account")) < order.index(("bank.customers", "label"))


def test_a_column_derived_from_a_late_one_sees_no_gaps_of_the_columns_before(tmp_path, run_plan, memory_store):
    people = customers()
    people["columns"][1]["null_percent"] = 50
    people["columns"].append(
        column("label", "string", generator="combine", params={"template": "{name}/{main_account}"}, own_refs=["name", "main_account"])
    )
    events = run(tmp_path, run_plan, [people, accounts()])

    rows = rows_of(events, "bank.customers")
    assert sum(1 for row in rows if row["name"] == "") == 15
    # As in a table generated in one go: the value is built from the complete record.
    assert all(row["label"].split("/")[0] in ("Anna", "Ben", "Cem") for row in rows)
    assert all(row["label"].split("/")[1] == row["main_account"] for row in rows)


def test_the_other_table_reads_what_is_there_already(tmp_path, run_plan, store_kind):
    held = accounts()
    held["columns"].append(
        column("holder", "string", generator="related", params={"fk": "owner", "column": "name"}, own_refs=["owner"], table_refs=["bank.customers"])
    )
    events = run(tmp_path, run_plan, [customers(), held])

    names = {row["id"]: row["name"] for row in rows_of(events, "bank.customers")}
    assert all(row["holder"] == names[row["owner"]] for row in rows_of(events, "bank.accounts"))


def test_what_is_filled_in_afterwards_cannot_be_read_before(tmp_path, run_plan, memory_store):
    held = accounts()
    held["columns"].append(fk_column("same_as", "bank.customers", "main_account"))
    with pytest.raises(RuntimeError, match=r"bank\.accounts\.same_as: referenced values bank\.customers\.main_account are not available"):
        run(tmp_path, run_plan, [customers(), held])


def test_the_same_seed_gives_the_same_records(tmp_path, run_plan, store_kind):
    first = run(tmp_path / "a", run_plan, [customers(), accounts()])
    second = run(tmp_path / "b", run_plan, [customers(), accounts()])
    for label in ("bank.customers", "bank.accounts"):
        assert rows_of(first, label) == rows_of(second, label)


def test_the_preview_shows_the_late_column(tmp_path, run_plan, memory_store):
    events = run(tmp_path, run_plan, [customers(), accounts()], preview={"table": "bank.customers", "limit": 5})

    shown = events_of(events, "preview")[0]
    assert shown["columns"] == ["id", "name", "main_account", "note"]
    assert len(shown["rows"]) == 5
    assert all(row[2] not in (None, "") for row in shown["rows"])


def test_a_table_without_late_columns_is_generated_as_before(tmp_path, run_plan, memory_store):
    plain = table("bank.customers", [column("id", "integer", pk=True), column("name", "string", generator="choice", params={"values": "Anna, Ben"})], records=30)
    events = run(tmp_path, run_plan, [plain])

    assert [event["table"] for event in events_of(events, "table_done")] == ["bank.customers"]
    assert not [event for event in events_of(events, "log") if "filled in" in event.get("message", "")]
