"""Chains of linked records: one record per step, each joined to exactly the records of the steps next to it."""

import pytest

from conftest import events_of
from plans import column, fk_column, plan, read_csv, table, written_file


def where(*conditions):
    return [{"column": name, "operator": operator, "value": value} for name, operator, value in conditions]


def chain(tables, name, count, steps, index=0):
    """
    Hands the tables the groups of one chain, the way buildChainGroups in
    src/project/chains.ts does. A step is `(table, conditions)` — and, from the
    second on, `(table, conditions, (carrying table, foreign key column))`.
    """
    by_label = {t["label"]: t for t in tables}
    labels = [step[0] for step in steps]
    groups = [
        {
            "id": f"chain:{index}:{number}",
            "chain": name,
            "step": number + 1,
            "count": count,
            "conditions": list(step[1]),
            "table": "",
            "column": "",
            "links": [],
            "keep": [],
            "claim": None,
        }
        for number, step in enumerate(steps)
    ]
    for number, step in enumerate(steps):
        if number == 0:
            continue
        carrier, name_of_column = step[2]
        child = number if carrier == labels[number] else number - 1
        parent = number - 1 if child == number else number
        carrying = by_label[labels[child]]
        fk = next(c for c in carrying["columns"] if c["name"] == name_of_column)
        groups[child]["links"].append({"column": name_of_column, "table": labels[parent], "group": groups[parent]["id"]})
        if fk["fk_column"] not in groups[parent]["keep"]:
            groups[parent]["keep"].append(fk["fk_column"])
        for condition in fk.get("fk_conditions") or []:
            if condition not in groups[parent]["conditions"]:
                groups[parent]["conditions"].append(condition)
        if carrying.get("driving_fk_column") == name_of_column:
            groups[child]["claim"] = name_of_column
    for label, group in zip(labels, groups):
        by_label[label].setdefault("additional_records", []).append(group)
    return tables


def customers(records=40, **extra):
    columns = {
        "id": column("id", "integer", pk=True),
        "status": column("status", "string", generator="choice", params={"values": "neu, gesperrt"}),
        "country": column("country", "string", generator="choice", params={"values": "DE, AT"}),
    }
    columns.update(extra)
    return table("shop.customers", list(columns.values()), records=records)


def orders(records=100, per_customer=None, **customer_id):
    return table(
        "shop.orders",
        [
            column("no", "integer", pk=True),
            fk_column("customer_id", "shop.customers", "id", **customer_id),
            column("state", "string", generator="choice", params={"values": "open, paid"}),
        ],
        records={"min": per_customer[0], "max": per_customer[1]} if per_customer else records,
        driving="customer_id" if per_customer else None,
    )


def positions(per_order=(1, 2)):
    return table(
        "shop.positions",
        [
            column("id", "integer", pk=True),
            fk_column("order_no", "shop.orders", "no"),
            column("kind", "string", generator="choice", params={"values": "ware, porto"}),
        ],
        records={"min": per_order[0], "max": per_order[1]},
        driving="order_no",
    )


def accounts(records=30):
    return table(
        "bank.accounts",
        [
            column("id", "integer", pk=True),
            column("kind", "string", generator="choice", params={"values": "privat, firma"}),
            column("country", "string", generator="choice", params={"values": "DE, AT"}),
        ],
        records=records,
    )


def transfers(records=80, **from_account):
    return table(
        "bank.transfers",
        [
            column("id", "integer", pk=True),
            fk_column("from_account", "bank.accounts", "id", **from_account),
            fk_column("to_account", "bank.accounts", "id"),
            column("purpose", "string", generator="choice", params={"values": "miete, lohn"}),
        ],
        records=records,
    )


def run(tmp_path, run_plan, tables, **extra):
    return run_plan({**plan(tmp_path, tables, **extra), "seed": 21})


def rows_of(events, label):
    return read_csv(written_file(events, label))


def having(rows, name, value):
    return [row for row in rows if row[name] == value]


def test_a_chain_adds_one_record_per_step_and_joins_them(tmp_path, run_plan, store_kind):
    tables = chain(
        [customers(), orders()],
        "Aktive mit Lieferung",
        5,
        [
            ("shop.customers", where(("status", "=", "aktiv"), ("country", "=", "CH"))),
            ("shop.orders", where(("state", "=", "shipped")), ("shop.orders", "customer_id")),
        ],
    )
    events = run(tmp_path, run_plan, tables)

    people, placed = rows_of(events, "shop.customers"), rows_of(events, "shop.orders")
    assert (len(people), len(placed)) == (45, 105)
    # The tables' own records are as they would be without the chain...
    assert {row["status"] for row in people[:40]} <= {"neu", "gesperrt"}
    assert {row["state"] for row in placed[:100]} <= {"open", "paid"}
    # ...and the chain's come on top: each meets its step, and each order points at ITS customer.
    assert [(row["status"], row["country"]) for row in people[40:]] == [("aktiv", "CH")] * 5
    assert [row["state"] for row in placed[100:]] == ["shipped"] * 5
    assert [row["customer_id"] for row in placed[100:]] == [row["id"] for row in people[40:]]
    notes = [event["message"] for event in events_of(events, "log")]
    assert '5 additional records for chain "Aktive mit Lieferung", step 1 that meet status = "aktiv" and country = "CH".' in notes
    assert '5 additional records for chain "Aktive mit Lieferung", step 2 that meet state = "shipped".' in notes


def test_a_step_without_conditions_is_just_a_record(tmp_path, run_plan, memory_store):
    tables = chain([customers(), orders()], "Paar", 3, [("shop.customers", []), ("shop.orders", [], ("shop.orders", "customer_id"))])
    events = run(tmp_path, run_plan, tables)

    people, placed = rows_of(events, "shop.customers"), rows_of(events, "shop.orders")
    assert [row["customer_id"] for row in placed[100:]] == [row["id"] for row in people[40:]] == ["41", "42", "43"]
    assert '3 additional records for chain "Paar", step 1.' in [event["message"] for event in events_of(events, "log")]


def test_the_direction_follows_the_foreign_key_not_the_order_of_the_steps(tmp_path, run_plan, memory_store):
    # The same chain told from the order: the foreign key still is the order's.
    tables = chain(
        [customers(), orders()],
        "Rückwärts",
        4,
        [("shop.orders", where(("state", "=", "shipped"))), ("shop.customers", where(("status", "=", "aktiv")), ("shop.orders", "customer_id"))],
    )
    events = run(tmp_path, run_plan, tables)

    people, placed = rows_of(events, "shop.customers"), rows_of(events, "shop.orders")
    assert [row["customer_id"] for row in having(placed, "state", "shipped")] == [row["id"] for row in having(people, "status", "aktiv")]
    assert len(having(people, "status", "aktiv")) == 4


def test_a_record_joined_through_the_deciding_foreign_key_is_one_of_those_its_parent_gets_anyway(tmp_path, run_plan, store_kind):
    tables = chain(
        [customers(), orders(per_customer=(1, 3))],
        "Kunde mit Lieferung",
        6,
        [("shop.customers", where(("status", "=", "aktiv"))), ("shop.orders", where(("state", "=", "shipped")), ("shop.orders", "customer_id"))],
    )
    events = run(tmp_path, run_plan, tables)

    people, placed = rows_of(events, "shop.customers"), rows_of(events, "shop.orders")
    active = [row["id"] for row in having(people, "status", "aktiv")]
    assert len(people) == 46 and len(active) == 6
    per_customer = {key: [row for row in placed if row["customer_id"] == key] for key in {row["id"] for row in people}}
    # Nobody gets more orders than the project allows — the chain's order is among them, not on top.
    assert all(1 <= len(found) <= 3 for found in per_customer.values())
    assert len(placed) == sum(len(found) for found in per_customer.values())
    # Each customer of the chain has exactly one shipped order: the first of theirs.
    assert all([row["state"] for row in per_customer[key]].count("shipped") == 1 for key in active)
    assert all(per_customer[key][0]["state"] == "shipped" for key in active)
    assert [row["customer_id"] for row in having(placed, "state", "shipped")] == active
    notes = [event["message"] for event in events_of(events, "log")]
    assert '6 of the records taken for chain "Kunde mit Lieferung", step 2 that meet state = "shipped".' in notes


def test_a_parent_that_would_get_no_record_gets_the_one_the_chain_needs(tmp_path, run_plan, memory_store):
    tables = chain(
        [customers(), orders(per_customer=(0, 1))],
        "Kunde mit Lieferung",
        8,
        [("shop.customers", where(("status", "=", "aktiv"))), ("shop.orders", where(("state", "=", "shipped")), ("shop.orders", "customer_id"))],
    )
    events = run(tmp_path, run_plan, tables)

    people, placed = rows_of(events, "shop.customers"), rows_of(events, "shop.orders")
    active = [row["id"] for row in having(people, "status", "aktiv")]
    assert [row["customer_id"] for row in having(placed, "state", "shipped")] == active
    assert len({row["customer_id"] for row in placed}) == len(placed)
    # The table's own customers still go without one now and then.
    assert len({row["customer_id"] for row in placed}) < len(people)


def test_a_chain_runs_through_several_tables(tmp_path, run_plan, store_kind):
    tables = chain(
        [customers(), orders(per_customer=(1, 2)), positions()],
        "Bis zur Position",
        4,
        [
            ("shop.customers", where(("status", "=", "aktiv"))),
            ("shop.orders", where(("state", "=", "shipped")), ("shop.orders", "customer_id")),
            ("shop.positions", where(("kind", "=", "geschenk")), ("shop.positions", "order_no")),
        ],
    )
    events = run(tmp_path, run_plan, tables)

    people, placed, lines = (rows_of(events, label) for label in ("shop.customers", "shop.orders", "shop.positions"))
    active, shipped, gifts = having(people, "status", "aktiv"), having(placed, "state", "shipped"), having(lines, "kind", "geschenk")
    assert len(active) == len(shipped) == len(gifts) == 4
    assert [row["customer_id"] for row in shipped] == [row["id"] for row in active]
    assert [row["order_no"] for row in gifts] == [row["no"] for row in shipped]


def test_a_link_table_joins_a_table_to_itself_step_by_step(tmp_path, run_plan, store_kind):
    tables = chain(
        [accounts(), transfers()],
        "Geldkreislauf",
        5,
        [
            ("bank.accounts", where(("kind", "=", "quelle"))),
            ("bank.transfers", where(("purpose", "=", "eins")), ("bank.transfers", "from_account")),
            # What joins a transfer to the account AFTER it is its other foreign key.
            ("bank.accounts", where(("kind", "=", "mitte")), ("bank.transfers", "to_account")),
            ("bank.transfers", where(("purpose", "=", "zwei")), ("bank.transfers", "from_account")),
            ("bank.accounts", where(("kind", "=", "ziel"), ("country", "=", "KY")), ("bank.transfers", "to_account")),
        ],
    )
    events = run(tmp_path, run_plan, tables)

    held, moved = rows_of(events, "bank.accounts"), rows_of(events, "bank.transfers")
    assert (len(held), len(moved)) == (45, 90)
    source, middle, target = (having(held, "kind", kind) for kind in ("quelle", "mitte", "ziel"))
    first, second = having(moved, "purpose", "eins"), having(moved, "purpose", "zwei")
    assert [len(found) for found in (source, middle, target, first, second)] == [5] * 5
    assert [(row["from_account"], row["to_account"]) for row in first] == [(a["id"], b["id"]) for a, b in zip(source, middle)]
    assert [(row["from_account"], row["to_account"]) for row in second] == [(a["id"], b["id"]) for a, b in zip(middle, target)]
    assert {row["country"] for row in target} == {"KY"}


def mutual_customers(records=30, **main_account):
    return table(
        "bank.customers",
        [
            column("id", "integer", pk=True),
            column("segment", "string", generator="choice", params={"values": "retail, affluent"}),
            fk_column("main_account", "bank.accounts", "id", **{"fk_deferred": True, **main_account}),
        ],
        records=records,
    )


def mutual_accounts(per_customer=(1, 3)):
    return table(
        "bank.accounts",
        [
            column("id", "integer", pk=True),
            fk_column("owner", "bank.customers", "id"),
            column("kind", "string", generator="choice", params={"values": "giro, spar"}),
        ],
        records={"min": per_customer[0], "max": per_customer[1]},
        driving="owner",
    )


def mutual_chain(count=5, **main_account):
    """customer → account → customer → account, each arrow the foreign key of the record it starts from."""
    return chain(
        [mutual_customers(**main_account), mutual_accounts()],
        "Kette",
        count,
        [
            ("bank.customers", where(("segment", "=", "vip"))),
            ("bank.accounts", where(("kind", "=", "depot")), ("bank.customers", "main_account")),
            ("bank.customers", where(("segment", "=", "firma")), ("bank.accounts", "owner")),
            ("bank.accounts", where(("kind", "=", "kredit")), ("bank.customers", "main_account")),
        ],
    )


def test_a_chain_goes_back_and_forth_between_two_tables_that_reference_each_other(tmp_path, run_plan, store_kind):
    events = run(tmp_path, run_plan, mutual_chain())

    people, held = rows_of(events, "bank.customers"), rows_of(events, "bank.accounts")
    vip, firm = having(people, "segment", "vip"), having(people, "segment", "firma")
    depot, credit = having(held, "kind", "depot"), having(held, "kind", "kredit")
    assert [len(found) for found in (vip, firm, depot, credit)] == [5] * 4
    assert len(people) == 40
    # customer → account → customer → account, record by record.
    assert [row["main_account"] for row in vip] == [row["id"] for row in depot]
    assert [row["owner"] for row in depot] == [row["id"] for row in firm]
    assert [row["main_account"] for row in firm] == [row["id"] for row in credit]
    # Everything else is as the tables are: every account has an owner, every customer a main account that exists.
    assert {row["owner"] for row in held} <= {row["id"] for row in people}
    assert {row["main_account"] for row in people} <= {row["id"] for row in held}
    per_customer = {key: sum(1 for row in held if row["owner"] == key) for key in {row["id"] for row in people}}
    # Five accounts came on top (the last step's), each with some owner; the others are within 1..3 per customer.
    assert len(held) == sum(per_customer.values())
    assert all(1 <= count <= 4 for count in per_customer.values())


def test_the_links_of_a_chain_are_spared_by_the_share_of_empty_values(tmp_path, run_plan, memory_store):
    events = run(tmp_path, run_plan, mutual_chain(null_percent=60))

    people, held = rows_of(events, "bank.customers"), rows_of(events, "bank.accounts")
    # The share is drawn over all records; the ones of the chain keep their link, the rest stays empty.
    empty = [row for row in people if row["main_account"] == ""]
    assert 14 <= len(empty) <= 24
    assert not [row for row in empty if row["segment"] in ("vip", "firma")]
    assert [row["main_account"] for row in having(people, "segment", "vip")] == [row["id"] for row in having(held, "kind", "depot")]
    assert [row["main_account"] for row in having(people, "segment", "firma")] == [row["id"] for row in having(held, "kind", "kredit")]


def test_a_unique_foreign_key_keeps_the_links_and_shares_out_the_rest(tmp_path, run_plan, store_kind):
    events = run(tmp_path, run_plan, mutual_chain(unique=True))

    people, held = rows_of(events, "bank.customers"), rows_of(events, "bank.accounts")
    taken = [row["main_account"] for row in people]
    assert len(set(taken)) == len(taken) == 40
    assert [row["main_account"] for row in having(people, "segment", "vip")] == [row["id"] for row in having(held, "kind", "depot")]
    assert [row["main_account"] for row in having(people, "segment", "firma")] == [row["id"] for row in having(held, "kind", "kredit")]


def test_the_same_seed_gives_the_same_chains(tmp_path, run_plan, store_kind):
    first = run(tmp_path / "a", run_plan, mutual_chain())
    second = run(tmp_path / "b", run_plan, mutual_chain())
    for label in ("bank.customers", "bank.accounts"):
        assert rows_of(first, label) == rows_of(second, label)


def test_the_records_outside_the_chain_stay_what_they_were(tmp_path, run_plan, memory_store):
    plain = run(tmp_path / "a", run_plan, [customers(), orders()])
    chained = run(
        tmp_path / "b",
        run_plan,
        chain(
            [customers(), orders()],
            "Paar",
            5,
            [("shop.customers", where(("status", "=", "aktiv"))), ("shop.orders", [], ("shop.orders", "customer_id"))],
        ),
    )
    assert rows_of(chained, "shop.customers")[:40] == rows_of(plain, "shop.customers")
    assert [row["no"] for row in rows_of(chained, "shop.orders")[:100]] == [row["no"] for row in rows_of(plain, "shop.orders")]


def test_several_chains_keep_their_records_apart(tmp_path, run_plan, memory_store):
    tables = [customers(), orders()]
    chain(tables, "A", 3, [("shop.customers", where(("status", "=", "a"))), ("shop.orders", where(("state", "=", "a")), ("shop.orders", "customer_id"))])
    chain(tables, "B", 2, [("shop.customers", where(("status", "=", "b"))), ("shop.orders", where(("state", "=", "b")), ("shop.orders", "customer_id"))], index=1)
    events = run(tmp_path, run_plan, tables)

    people, placed = rows_of(events, "shop.customers"), rows_of(events, "shop.orders")
    assert (len(people), len(placed)) == (45, 105)
    for mark, count in (("a", 3), ("b", 2)):
        assert len(having(people, "status", mark)) == count
        assert [row["customer_id"] for row in having(placed, "state", mark)] == [row["id"] for row in having(people, "status", mark)]


def test_the_conditions_of_the_foreign_key_hold_for_the_record_it_is_made_to_point_at(tmp_path, run_plan, memory_store):
    conditions = where(("country", "=", "CH"))
    tables = chain(
        [customers(), orders(fk_conditions=conditions)],
        "Paar",
        4,
        [("shop.customers", where(("status", "=", "aktiv"))), ("shop.orders", where(("state", "=", "shipped")), ("shop.orders", "customer_id"))],
    )
    events = run(tmp_path, run_plan, tables)

    people, placed = rows_of(events, "shop.customers"), rows_of(events, "shop.orders")
    assert [(row["status"], row["country"]) for row in people[40:]] == [("aktiv", "CH")] * 4
    # Every order points at a customer from CH — and only the chain's are.
    assert {row["customer_id"] for row in placed} == {row["id"] for row in people[40:]}
    assert [row["customer_id"] for row in having(placed, "state", "shipped")] == [row["id"] for row in people[40:]]


@pytest.mark.parametrize(
    "tables, message",
    [
        (
            # A value that the generator of the column never yields, and that is only fenced in.
            lambda: chain([customers(), orders()], "K", 2, [("shop.customers", where(("country", "!=", "DE"), ("country", "!=", "AT")))]),
            r'Chain "K", step 1: country != "DE" and country != "AT": 2 of the 2 additional records of shop\.customers still do not meet it',
        ),
        (
            lambda: chain([customers(), orders()], "K", 2, [("shop.customers", where(("nix", "=", "1")))]),
            r'Chain "K", step 1: nix = "1" cannot be met by additional records — shop\.customers has no column "nix"',
        ),
        (
            # Two orders of one chain for the same customer, where every customer may have one at most.
            lambda: chain(
                [customers(), orders(per_customer=(0, 1))],
                "K",
                2,
                [
                    ("shop.orders", []),
                    ("shop.customers", [], ("shop.orders", "customer_id")),
                    ("shop.orders", [], ("shop.orders", "customer_id")),
                ],
            ),
            r'Chain "K", step 3: a record of shop\.customers would need 2 records of shop\.orders, but the project allows 1 at most',
        ),
        (
            # The same, with a foreign key that does not decide the records but has to be unique.
            lambda: chain(
                [customers(), orders(unique=True, records=20)],
                "K",
                2,
                [
                    ("shop.orders", []),
                    ("shop.customers", [], ("shop.orders", "customer_id")),
                    ("shop.orders", [], ("shop.orders", "customer_id")),
                ],
            ),
            r"Column shop\.orders\.customer_id must be unique, but a chain joins \d+ records of shop\.orders to the same record of shop\.customers",
        ),
    ],
)
def test_what_cannot_be_created_stops_the_run(tmp_path, run_plan, memory_store, tables, message):
    with pytest.raises(RuntimeError, match=message):
        run(tmp_path, run_plan, tables())


def test_a_record_without_a_key_cannot_be_pointed_at(tmp_path, run_plan, memory_store):
    people = customers(code=column("code", "string", generator="choice", params={"values": "A1, B2"}))
    placed = table(
        "shop.orders",
        [column("no", "integer", pk=True), fk_column("customer_code", "shop.customers", "code", type="string")],
        records=20,
    )
    tables = chain(
        [people, placed],
        "K",
        3,
        [("shop.customers", where(("code", "=", ""))), ("shop.orders", [], ("shop.orders", "customer_code"))],
    )
    with pytest.raises(RuntimeError, match=r'Chain "K", step 2: 3 of the records of shop\.customers it joins have no value in code to point at'):
        run(tmp_path, run_plan, tables)
