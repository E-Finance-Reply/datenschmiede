"""A foreign key to the table itself: hierarchies of records that point at records of their own table."""

import pytest

from plans import column, fk_column, lookup, plan, read_csv, table, written_file


def with_seed(folder, tables, **extra):
    return {**plan(folder, tables, **extra), "seed": 21}


def staff(records=200, **boss):
    """Employees with a number of their own and the number of their superior."""
    return table(
        "hr.staff",
        [
            # Declared first on purpose in some tests below; here the key comes first.
            column("nr", "integer", pk=True),
            fk_column("boss", "hr.staff", "nr", **boss),
            column("name"),
        ],
        records=records,
    )


def rows_of(tmp_path, run_plan, definition, **extra):
    events = run_plan(with_seed(tmp_path, [definition], **extra))
    return read_csv(written_file(events, definition["label"]))


def levels(rows, key="nr", parent="boss"):
    """Level of every record by its key: 1 for a record without a parent."""
    parents = {row[key]: row[parent] for row in rows}
    result = {}

    def level(value, seen=()):
        if value in result:
            return result[value]
        assert value not in seen, "the references run in a circle"
        above = parents[value]
        result[value] = 1 if above == "" else level(above, seen + (value,)) + 1
        return result[value]

    for value in parents:
        level(value)
    return result


def test_every_record_points_at_a_record_before_it(tmp_path, run_plan, memory_store):
    rows = rows_of(tmp_path, run_plan, staff())

    position = {row["nr"]: index for index, row in enumerate(rows)}
    assert rows[0]["boss"] == ""
    for index, row in enumerate(rows[1:], start=1):
        assert row["boss"] in position, "a superior that does not exist"
        assert position[row["boss"]] < index, "a superior further down in the file"


def test_without_a_share_of_roots_there_is_one_tree(tmp_path, run_plan, memory_store):
    rows = rows_of(tmp_path, run_plan, staff())

    assert sum(row["boss"] == "" for row in rows) == 1
    # A tree that grew at random is neither a chain nor flat.
    depth = max(levels(rows).values())
    assert 3 <= depth <= 40


def test_the_empty_share_is_the_share_of_roots(tmp_path, run_plan, memory_store):
    rows = rows_of(tmp_path, run_plan, staff(null_percent=10))

    roots = sum(row["boss"] == "" for row in rows)
    # Exactly 10 % of 200 — and the first record, which is a root either way.
    assert roots in (20, 21)
    assert rows[0]["boss"] == ""


@pytest.mark.parametrize("max_depth", [1, 2, 3, 5])
def test_the_depth_is_limited(tmp_path, run_plan, memory_store, max_depth):
    definition = staff(records=500)
    definition["columns"][1]["generator"]["params"]["max_depth"] = str(max_depth)
    rows = rows_of(tmp_path, run_plan, definition)

    found = levels(rows)
    assert max(found.values()) == max_depth
    if max_depth == 1:
        assert all(row["boss"] == "" for row in rows)
    # Limiting the depth does not add roots beyond what the levels force.
    if max_depth > 1:
        assert sum(row["boss"] == "" for row in rows) == 1


def test_a_depth_that_is_no_number_stops_the_run(tmp_path, run_plan, memory_store):
    definition = staff()
    definition["columns"][1]["generator"]["params"]["max_depth"] = "deep"

    with pytest.raises(RuntimeError, match="maximum depth"):
        run_plan(with_seed(tmp_path, [definition]))


def test_a_unique_reference_gives_chains(tmp_path, run_plan, memory_store):
    rows = rows_of(tmp_path, run_plan, staff(records=60, unique=True, null_percent=10))

    bosses = [row["boss"] for row in rows if row["boss"] != ""]
    assert len(bosses) == len(set(bosses)), "a superior with two direct reports"
    assert sum(row["boss"] == "" for row in rows) >= 6


def test_unique_chains_respect_the_depth(tmp_path, run_plan, memory_store):
    definition = staff(records=50, unique=True)
    definition["columns"][1]["generator"]["params"]["max_depth"] = "4"
    rows = rows_of(tmp_path, run_plan, definition)

    found = levels(rows)
    assert max(found.values()) == 4
    bosses = [row["boss"] for row in rows if row["boss"] != ""]
    assert len(bosses) == len(set(bosses))


def test_the_key_is_generated_first_wherever_it_is_declared(tmp_path, run_plan, memory_store):
    definition = table(
        "hr.staff",
        [fk_column("boss", "hr.staff", "nr"), column("name"), column("nr", "integer", pk=True)],
        records=40,
    )
    rows = rows_of(tmp_path, run_plan, definition)

    numbers = {row["nr"] for row in rows}
    assert all(row["boss"] in numbers for row in rows[1:])


def test_a_text_key_works_like_a_number(tmp_path, run_plan, memory_store):
    definition = table(
        "shop.categories",
        [
            column("code", generator="sequence", params={"pattern": "C-###"}, pk=True),
            fk_column("parent", "shop.categories", "code", type="string", null_percent=20),
        ],
        records=50,
    )
    rows = rows_of(tmp_path, run_plan, definition)

    codes = {row["code"] for row in rows}
    assert all(row["parent"] == "" or row["parent"] in codes for row in rows)
    assert max(levels(rows, "code", "parent").values()) >= 2


def test_a_column_cannot_be_its_own_parent(tmp_path, run_plan, memory_store):
    definition = table("hr.staff", [fk_column("nr", "hr.staff", "nr")], records=5)

    with pytest.raises(RuntimeError, match="references itself"):
        run_plan(with_seed(tmp_path, [definition]))


def test_the_same_seed_gives_the_same_hierarchy(tmp_path, run_plan, memory_store):
    first = rows_of(tmp_path / "a", run_plan, staff(null_percent=5))
    second = rows_of(tmp_path / "b", run_plan, staff(null_percent=5))

    assert [row["boss"] for row in first] == [row["boss"] for row in second]


def test_a_hierarchy_can_have_children_in_another_table(tmp_path, run_plan, store_kind):
    people = staff(records=30)
    tasks = table(
        "hr.tasks",
        [fk_column("owner", "hr.staff", "nr"), column("title")],
        records={"min": 2, "max": 2},
        driving="owner",
    )
    events = run_plan(with_seed(tmp_path, [tasks, people]))

    assert len(read_csv(written_file(events, "hr.tasks"))) == 60
    assert len(read_csv(written_file(events, "hr.staff"))) == 30


def test_a_lookup_row_is_not_inherited_from_the_own_table(tmp_path, run_plan, memory_store):
    definition = table(
        "hr.staff",
        [
            column("nr", "integer", pk=True),
            fk_column("boss", "hr.staff", "nr"),
            column("site", generator="lookup", params={"list": "sites", "column": "city"}),
        ],
        records=300,
    )
    sites = lookup("sites", ["city"], [("Kiel", 50), ("Ulm", 50)])
    rows = rows_of(tmp_path, run_plan, definition, lookups=[sites])

    # Everyone draws a site of their own: with inheritance all would share the root's.
    assert {row["site"] for row in rows} == {"Kiel", "Ulm"}


def test_an_empty_table_stays_empty(tmp_path, run_plan, memory_store):
    assert rows_of(tmp_path, run_plan, staff(records=0)) == []
