"""
Relationships of a table: for all its foreign keys at once, which records each
of them can point at — any number of them per table, their conditions joined by
`and` and `or`.
"""

import json

import pytest

from conftest import events_of
from plans import column, condition, custom_generator, fk_column, lookup, plan, read_csv, relation, table, written_file

# Returns exactly the values a test names (see test_fk_conditions.py).
FIXED = custom_generator(
    "fixed",
    "import json\n"
    "return pd.Series(json.loads(params['values']), dtype=object if params.get('kind') == 'text' else None)",
)


def fixed(name, type, values, kind=""):
    return column(name, type, generator="custom:fixed", params={"values": json.dumps(values), "kind": kind})


#                 1        2        3           4        5      6        7      8
STATUS = ["aktiv", "aktiv", "gesperrt", "aktiv", "neu", "aktiv", None, "gesperrt"]
COUNTRY = ["DE", "AT", "DE", "CH", "DE", "DE", "AT", "DE"]
LIMIT = [100, 500, 1000, 250, 0, 5000, 750, None]
VIP = [True, False, False, True, False, True, False, False]
GERMAN = {"1", "3", "5", "6", "8"}
AUSTRIAN = {"2", "7"}

#          1     2     3     4     5     6
MARKET = ["DE", "DE", "AT", "AT", "CH", "DE"]


def customers():
    """Eight customers whose values are known, so a test can say which of them a condition lets through."""
    return table(
        "shop.customers",
        [
            column("id", "integer", pk=True),
            fixed("status", "string", STATUS, "text"),
            fixed("country", "string", COUNTRY, "text"),
            fixed("limit", "integer", LIMIT),
            fixed("vip", "boolean", VIP),
        ],
        records=8,
    )


def products():
    """Six products, each sold in one country."""
    return table("shop.products", [column("id", "integer", pk=True), fixed("market", "string", MARKET, "text")], records=6)


def orders(relations, records=300, driving=None, **extra):
    """Orders of a customer for a product, as the relationships say."""
    return table(
        "shop.orders",
        [
            column("no", "integer"),
            fk_column("customer_id", "shop.customers", "id", **extra),
            fk_column("product_id", "shop.products", "id"),
        ],
        records=records,
        driving=driving,
        relations=relations,
    )


def run(tmp_path, run_plan, tables, **extra):
    return run_plan({**plan(tmp_path, tables, custom_generators=[FIXED], **extra), "seed": 5})


def rows_of(events, label="shop.orders"):
    return read_csv(written_file(events, label))


def ordered(tmp_path, run_plan, relations, **settings):
    """The orders a run writes for the given relationships."""
    return rows_of(run(tmp_path, run_plan, [customers(), products(), orders(relations, **settings)]))


# --- Conditions joined by `and` and `or` --------------------------------------

JOINED = [
    # Either of two.
    ([condition("country", "=", "AT"), condition("country", "=", "CH", "or")], "2 4 7"),
    # `and` binds tighter than `or`: (aktiv and DE) or vip.
    ([condition("status", "=", "aktiv"), condition("country", "=", "DE"), condition("vip", "=", "true", "or")], "1 4 6"),
    # ...also where the `or` comes first: AT or (aktiv and CH).
    ([condition("country", "=", "AT"), condition("status", "=", "aktiv", "or"), condition("country", "=", "CH")], "2 4 7"),
    # Three alternatives.
    ([condition("limit", ">=", "1000"), condition("status", "=", "neu", "or"), condition("id", "=", "2", "or")], "2 3 5 6"),
    # A connector on the first condition means nothing.
    ([condition("country", "=", "CH", "or")], "4"),
    # Written in capitals, or with blanks around it.
    ([condition("country", "=", "AT"), condition("country", "=", "CH", " OR ")], "2 4 7"),
]


@pytest.mark.parametrize("conditions,expected", JOINED)
def test_conditions_are_joined_by_and_and_or(tmp_path, run_plan, memory_store, conditions, expected):
    rows = ordered(tmp_path, run_plan, [relation(customer_id=conditions)])

    assert {row["customer_id"] for row in rows} == set(expected.split())


def test_a_record_that_meets_no_alternative_is_never_pointed_at(tmp_path, run_plan, store_kind):
    conditions = [condition("status", "=", "neu"), condition("limit", ">", "4000", "or")]

    assert {row["customer_id"] for row in ordered(tmp_path, run_plan, [relation(customer_id=conditions)])} == {"5", "6"}


# --- Several relationships of one table ---------------------------------------

BY_COUNTRY = [
    relation("DE", customer_id=[condition("country", "=", "DE")], product_id=[condition("market", "=", "DE")]),
    relation("AT", customer_id=[condition("country", "=", "AT")], product_id=[condition("market", "=", "AT")]),
]


def test_every_record_belongs_to_one_relationship_with_all_its_foreign_keys(tmp_path, run_plan, store_kind):
    # A link table: the customer and the product of a record have to fit each other.
    rows = ordered(tmp_path, run_plan, BY_COUNTRY)

    country = dict(zip(map(str, range(1, 9)), COUNTRY))
    market = dict(zip(map(str, range(1, 7)), MARKET))
    assert len(rows) == 300
    assert all(country[row["customer_id"]] == market[row["product_id"]] for row in rows)
    assert {row["customer_id"] for row in rows} == GERMAN | AUSTRIAN
    assert {row["product_id"] for row in rows} == {"1", "2", "6", "3", "4"}


def test_a_fixed_number_of_records_is_shared_out_evenly(tmp_path, run_plan, memory_store):
    rows = ordered(tmp_path, run_plan, BY_COUNTRY, records=301)

    german = [row["customer_id"] in GERMAN for row in rows]
    # One relationship after the other, the first one taking what is left over.
    assert german == [True] * 151 + [False] * 150


def by_country(german, austrian):
    """The two relationships of BY_COUNTRY with a share each."""
    return [{**entry, "share": share} for entry, share in zip(BY_COUNTRY, (german, austrian))]


SHARES = [
    # Per cent.
    ((70, 30), 300, 210),
    # Weights: what counts is one next to the other.
    ((30, 30), 300, 150),
    ((2, 1), 300, 200),
    ((0.5, 1.5), 300, 75),
    # A share of 0 gets no record at all.
    ((0, 5), 300, 0),
    ((100, 0), 300, 300),
    # Whole records: what is left over goes to the one that lost the most by rounding down...
    ((1, 2), 10, 3),
    ((2, 1), 10, 7),
    # ...and to the first one where both lost the same.
    ((1, 1), 7, 4),
]


@pytest.mark.parametrize(("shares", "records", "german"), SHARES, ids=[f"{a}:{b} of {n}" for (a, b), n, _g in SHARES])
def test_a_fixed_number_of_records_is_shared_out_by_the_shares(tmp_path, run_plan, memory_store, shares, records, german):
    rows = ordered(tmp_path, run_plan, by_country(*shares), records=records)

    assert [row["customer_id"] in GERMAN for row in rows] == [True] * german + [False] * (records - german)
    assert {row["customer_id"] for row in rows} <= GERMAN | AUSTRIAN


def test_three_shares_add_up_to_the_records_of_the_table(tmp_path, run_plan, memory_store):
    relations = [
        relation("DE", share=1, customer_id=[condition("country", "=", "DE")]),
        relation("AT", share=1, customer_id=[condition("country", "=", "AT")]),
        relation("CH", share=1, customer_id=[condition("country", "=", "CH")]),
    ]
    rows = ordered(tmp_path, run_plan, relations, records=100)

    assert [row["customer_id"] for row in rows].count("4") == 33
    assert sum(row["customer_id"] in GERMAN for row in rows) == 34
    assert sum(row["customer_id"] in AUSTRIAN for row in rows) == 33


def test_shares_do_not_count_where_a_foreign_key_decides_the_records(tmp_path, run_plan, memory_store):
    plain = ordered(tmp_path / "plain", run_plan, BY_COUNTRY, records={"min": 3, "max": 3}, driving="customer_id")
    shared = ordered(tmp_path / "shared", run_plan, by_country(90, 10), records={"min": 3, "max": 3}, driving="customer_id")

    assert shared == plain


def test_a_relationship_without_an_entry_for_a_foreign_key_does_not_restrict_it(tmp_path, run_plan, memory_store):
    relations = [relation("DE", customer_id=[condition("country", "=", "DE")]), relation("any")]
    rows = ordered(tmp_path, run_plan, relations, records=400)

    assert {row["customer_id"] for row in rows[:200]} == GERMAN
    assert {row["customer_id"] for row in rows[200:]} == {str(number) for number in range(1, 9)}
    assert {row["product_id"] for row in rows} == {str(number) for number in range(1, 7)}


def test_a_foreign_key_no_relationship_restricts_is_drawn_as_without_them(tmp_path, run_plan, memory_store):
    plain = ordered(tmp_path / "plain", run_plan, [])
    restricted = ordered(tmp_path / "restricted", run_plan, [relation("a", customer_id=[condition("vip", "=", "true")]), relation("b")])

    assert [row["product_id"] for row in restricted] == [row["product_id"] for row in plain]


def test_one_relationship_is_what_conditions_on_the_columns_were(tmp_path, run_plan, memory_store):
    conditions = [{"column": "status", "operator": "=", "value": "aktiv"}]
    before = table(
        "shop.orders",
        [column("no", "integer"), fk_column("customer_id", "shop.customers", "id", fk_conditions=conditions), fk_column("product_id", "shop.products", "id")],
        records=300,
    )
    old = rows_of(run(tmp_path / "old", run_plan, [customers(), products(), before]))
    new = ordered(tmp_path / "new", run_plan, [relation(customer_id=[condition("status", "=", "aktiv")])])

    assert new == old


def test_a_relationship_that_finds_nothing_leaves_its_records_without_a_parent(tmp_path, run_plan, memory_store):
    relations = [relation("DE", customer_id=[condition("country", "=", "DE")]), relation("FR", customer_id=[condition("country", "=", "FR")])]
    events = run(tmp_path, run_plan, [customers(), products(), orders(relations, records=20)])
    rows = rows_of(events)

    assert {row["customer_id"] for row in rows[:10]} <= GERMAN
    assert [row["customer_id"] for row in rows[10:]] == [""] * 10
    notes = [event["message"] for event in events_of(events, "log") if event.get("table") == "shop.orders"]
    assert any('customer_id (relationship "FR"): none of the 8 records of shop.customers meets country = "FR"' in note for note in notes)


def test_a_relationship_without_a_name_is_told_by_its_position(tmp_path, run_plan, memory_store):
    relations = [relation(customer_id=[condition("country", "=", "DE")]), relation(customer_id=[condition("country", "=", "FR")])]
    events = run(tmp_path, run_plan, [customers(), products(), orders(relations, records=20)])

    assert any('(relationship "2")' in event["message"] for event in events_of(events, "log"))


# --- The foreign key that decides the records ---------------------------------


def per_customer(rows):
    counts = {}
    for row in rows:
        counts[row["customer_id"]] = counts.get(row["customer_id"], 0) + 1
    return counts


def test_every_relationship_creates_records_for_the_records_it_can_point_at(tmp_path, run_plan, store_kind):
    rows = ordered(tmp_path, run_plan, BY_COUNTRY, records={"min": 3, "max": 3}, driving="customer_id")

    # Three per German and per Austrian customer, none for the Swiss one.
    assert per_customer(rows) == {number: 3 for number in GERMAN | AUSTRIAN}
    market = dict(zip(map(str, range(1, 7)), MARKET))
    country = dict(zip(map(str, range(1, 9)), COUNTRY))
    assert all(country[row["customer_id"]] == market[row["product_id"]] for row in rows)


def test_a_record_two_relationships_can_point_at_gets_records_from_both(tmp_path, run_plan, memory_store):
    relations = [
        relation("active", customer_id=[condition("status", "=", "aktiv")], product_id=[condition("market", "=", "CH")]),
        relation("everyone", product_id=[condition("market", "=", "AT")]),
    ]
    rows = ordered(tmp_path, run_plan, relations, records={"min": 1, "max": 1}, driving="customer_id")

    # One record for every customer, and a second one — with the Swiss product — for the active ones.
    assert per_customer(rows) == {str(number): 2 if STATUS[number - 1] == "aktiv" else 1 for number in range(1, 9)}
    assert [row["product_id"] for row in rows[:4]] == ["5"] * 4
    assert {row["product_id"] for row in rows[4:]} == {"3", "4"}


def test_a_unique_deciding_foreign_key_needs_relationships_that_exclude_each_other(tmp_path, run_plan, memory_store):
    relations = [relation("a", customer_id=[condition("status", "=", "aktiv")]), relation("b", customer_id=[condition("country", "=", "DE")])]

    with pytest.raises(RuntimeError, match="more than one relationship of shop.orders creates a record for the same record"):
        ordered(tmp_path, run_plan, relations, records={"min": 1, "max": 1}, driving="customer_id", unique=True)


def test_a_unique_deciding_foreign_key_is_fine_with_relationships_that_do(tmp_path, run_plan, memory_store):
    rows = ordered(tmp_path, run_plan, BY_COUNTRY, records={"min": 1, "max": 1}, driving="customer_id", unique=True)

    assert sorted(row["customer_id"] for row in rows) == sorted(GERMAN | AUSTRIAN)


def test_records_created_for_other_tables_take_turns_among_the_relationships(tmp_path, run_plan, memory_store):
    definition = orders(BY_COUNTRY, records={"min": 1, "max": 1}, driving="customer_id")
    # Eleven invoices, each for an order of its own: four more than the seven there are.
    invoices = table(
        "shop.invoices",
        [fk_column("order_no", "shop.orders", "no", unique=True)],
        records=11,
        relations=[relation(order_no=[condition("no", ">=", "0")], missing=("order_no",))],
    )
    rows = rows_of(run(tmp_path, run_plan, [customers(), products(), definition, invoices]))

    assert len(rows) == 7 + 4
    assert [row["customer_id"] in GERMAN for row in rows[7:]] == [True, False, True, False]
    market = dict(zip(map(str, range(1, 7)), MARKET))
    country = dict(zip(map(str, range(1, 9)), COUNTRY))
    assert all(country[row["customer_id"]] == market[row["product_id"]] for row in rows)


# --- A foreign key that has to be unique --------------------------------------


def test_a_unique_foreign_key_takes_every_parent_once_across_all_relationships(tmp_path, run_plan, store_kind):
    # Four active customers, two of them German: the narrower relationship is served first.
    relations = [relation("DE", customer_id=[condition("country", "=", "DE")]), relation("active", customer_id=[condition("status", "=", "aktiv")])]
    rows = ordered(tmp_path, run_plan, relations, records=6, unique=True)

    taken = [row["customer_id"] for row in rows]
    assert len(set(taken)) == 6
    assert set(taken[:3]) <= GERMAN
    assert set(taken[3:]) <= {"1", "2", "4", "6"}


def test_a_unique_foreign_key_says_which_relationship_finds_too_few(tmp_path, run_plan, memory_store):
    relations = [relation("DE", customer_id=[condition("country", "=", "DE")]), relation("AT", customer_id=[condition("country", "=", "AT")])]

    with pytest.raises(RuntimeError, match=r'customer_id \(relationship "AT"\) must be unique, but 5 records need a parent'):
        ordered(tmp_path, run_plan, relations, records=10, unique=True)


def test_a_preview_gives_every_relationship_as_many_records_as_its_unique_foreign_key_can_serve(tmp_path, run_plan, memory_store):
    relations = [relation("DE", customer_id=[condition("country", "=", "DE")]), relation("AT", customer_id=[condition("country", "=", "AT")])]
    tables = [customers(), products(), orders(relations, records=20, unique=True)]
    events = run(tmp_path, run_plan, tables, preview={"table": "shop.orders", "limit": 20})

    rows = events_of(events, "preview")[0]["rows"]
    # Ten records each were asked for; there are five German customers and two Austrian ones.
    assert len(rows) == 7
    assert {row[1] for row in rows[:5]} == GERMAN
    assert {row[1] for row in rows[5:]} == AUSTRIAN


def test_a_preview_leaves_for_a_wider_relationship_what_a_narrower_one_does_not_take(tmp_path, run_plan, memory_store):
    relations = [relation("everyone"), relation("AT", customer_id=[condition("country", "=", "AT")])]
    tables = [customers(), products(), orders(relations, records=20, unique=True)]
    events = run(tmp_path, run_plan, tables, preview={"table": "shop.orders", "limit": 20})

    rows = events_of(events, "preview")[0]["rows"]
    assert len(rows) == 8
    assert len({row[1] for row in rows}) == 8
    assert {row[1] for row in rows[6:]} == AUSTRIAN


# --- A table led by a lookup list ---------------------------------------------


@pytest.mark.parametrize(("shares", "german"), [((None, None), 3), ((2, 1), 4), ((1, 5), 1)], ids=["even", "2:1", "1:5"])
def test_the_rows_of_a_leading_list_are_shared_out_as_well(tmp_path, run_plan, memory_store, shares, german):
    codes = lookup("codes", ["code"], [(f"C{number}", 1) for number in range(1, 7)])
    definition = table(
        "shop.orders",
        [column("code", generator="lookup", params={"list": "codes", "column": "code"}), fk_column("customer_id", "shop.customers", "id")],
        driving_lookup="codes",
        relations=[
            relation("DE", share=shares[0], customer_id=[condition("country", "=", "DE")]),
            relation("AT", share=shares[1], customer_id=[condition("country", "=", "AT")]),
        ],
    )
    rows = rows_of(run(tmp_path, run_plan, [customers(), definition], lookups=[codes]))

    assert [row["code"] for row in rows] == [f"C{number}" for number in range(1, 7)]
    assert [row["customer_id"] in GERMAN for row in rows] == [True] * german + [False] * (6 - german)


# --- A foreign key to the table itself ----------------------------------------


def staff(relations, records=300, max_depth="", **boss):
    reference = fk_column("boss", "hr.staff", "nr", **boss)
    if max_depth:
        reference["generator"]["params"]["max_depth"] = max_depth
    return table(
        "hr.staff",
        [reference, column("nr", "integer", pk=True), column("role", generator="choice", params={"values": "manager, lead, clerk, clerk"})],
        records=records,
        relations=relations,
    )


TEAMS = [relation("to a manager", boss=[condition("role", "=", "manager")]), relation("to a lead", boss=[condition("role", "=", "lead")])]


@pytest.mark.parametrize("settings", [{}, {"max_depth": "3"}, {"unique": True}])
def test_in_a_hierarchy_every_record_finds_its_parent_among_those_of_its_relationship(tmp_path, run_plan, memory_store, settings):
    events = run_plan({**plan(tmp_path, [staff(TEAMS, **settings)]), "seed": 9})
    rows = read_csv(written_file(events, "hr.staff"))

    role = {row["nr"]: row["role"] for row in rows}
    assert {role[row["boss"]] for row in rows[:150] if row["boss"]} == {"manager"}
    assert {role[row["boss"]] for row in rows[150:] if row["boss"]} == {"lead"}
    # A superior always stands before the records below it.
    number = {row["nr"]: index for index, row in enumerate(rows)}
    assert all(number[row["boss"]] < index for index, row in enumerate(rows) if row["boss"])
    if settings.get("unique"):
        bosses = [row["boss"] for row in rows if row["boss"]]
        assert len(set(bosses)) == len(bosses)


# --- A foreign key that is filled in afterwards -------------------------------


def test_a_foreign_key_filled_in_afterwards_still_knows_the_relationship_of_its_record(tmp_path, run_plan, store_kind):
    owners = table(
        "bank.customers",
        [column("id", "integer", pk=True), fk_column("main_account", "bank.accounts", "id", fk_deferred=True)],
        records=40,
        relations=[relation("giro", main_account=[condition("kind", "=", "giro")]), relation("depot", main_account=[condition("kind", "=", "depot")])],
    )
    accounts = table(
        "bank.accounts",
        [
            column("id", "integer", pk=True),
            fk_column("customer_id", "bank.customers", "id"),
            column("kind", generator="choice", params={"values": "giro, depot, tagesgeld"}),
        ],
        records={"min": 3, "max": 3},
        driving="customer_id",
    )
    events = run_plan({**plan(tmp_path, [owners, accounts]), "seed": 5})

    kind = {row["id"]: row["kind"] for row in read_csv(written_file(events, "bank.accounts"))}
    rows = read_csv(written_file(events, "bank.customers"))
    assert {kind[row["main_account"]] for row in rows[:20]} == {"giro"}
    assert {kind[row["main_account"]] for row in rows[20:]} == {"depot"}
