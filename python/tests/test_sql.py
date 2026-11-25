"""SQL output: INSERT scripts and CREATE TABLE per dialect, and the load script of a run."""

import os

import pandas as pd
import pytest

import generate
import sql_writer
from conftest import events_of
from plans import column, fk_column, plan, table, written_file


def runner_for(tmp_path, *definitions, **plan_extra):
    runner = generate.Runner(plan(tmp_path, definitions, **plan_extra))
    runner.out_dir = str(tmp_path)
    return runner


def things(sql, schema="shop"):
    """A table with a column of every kind of type, one of them hidden."""
    return table(
        f"{schema}.things",
        [
            column("id", "integer", pk=True),
            column("name"),
            column("amount", "decimal"),
            column("active", "boolean"),
            column("day", "date"),
            column("at", "datetime"),
            column("clock", "time"),
            column("doc", "json"),
            column("secret", hidden=True),
        ],
        output={"format": "sql", "sql": sql},
    )


def things_frame():
    return pd.DataFrame(
        {
            "id": pd.array([1, 2], dtype="Int64"),
            "name": pd.Series(["O'Hara\\x", None], dtype=object),
            "amount": [1.5, float("nan")],
            "active": pd.array([True, None], dtype="boolean"),
            "day": pd.to_datetime(["2026-01-31", None]),
            "at": pd.to_datetime(["2026-01-31 10:15:00", None]),
            "clock": pd.to_timedelta([10 * 3600 + 15 * 60, None], unit="s"),
            "doc": pd.Series(['{"a": 1}', None], dtype=object),
            "secret": ["x", "y"],
        }
    )


def script_of(tmp_path, sql, schema="shop"):
    definition = things(sql, schema)
    return generate.Runner(plan(tmp_path, [definition])).render_sql(definition, things_frame()).splitlines()


# The first record as each dialect writes it; the second one is all NULL but its key.
FIRST_ROW = {
    "ansi": """(1, 'O''Hara\\x', 1.5, TRUE, DATE '2026-01-31', TIMESTAMP '2026-01-31 10:15:00', TIME '10:15:00', '{"a": 1}')""",
    "postgres": """(1, 'O''Hara\\x', 1.5, TRUE, DATE '2026-01-31', TIMESTAMP '2026-01-31 10:15:00', TIME '10:15:00', '{"a": 1}')""",
    "bigquery": """(1, 'O\\'Hara\\\\x', 1.5, TRUE, DATE '2026-01-31', DATETIME '2026-01-31 10:15:00', TIME '10:15:00', JSON '{"a": 1}')""",
    "sqlserver": """(1, N'O''Hara\\x', 1.5, 1, '2026-01-31', '2026-01-31T10:15:00', '10:15:00', N'{"a": 1}')""",
    "mysql": """(1, 'O''Hara\\\\x', 1.5, TRUE, '2026-01-31', '2026-01-31 10:15:00', '10:15:00', '{"a": 1}')""",
}
TABLE_NAME = {
    "ansi": '"shop"."things"',
    "postgres": '"shop"."things"',
    "bigquery": "`shop.things`",
    "sqlserver": "[shop].[things]",
    "mysql": "`shop`.`things`",
}
COLUMN_LIST = {
    "ansi": '"id", "name", "amount", "active", "day", "at", "clock", "doc"',
    "postgres": '"id", "name", "amount", "active", "day", "at", "clock", "doc"',
    "bigquery": "`id`, `name`, `amount`, `active`, `day`, `at`, `clock`, `doc`",
    "sqlserver": "[id], [name], [amount], [active], [day], [at], [clock], [doc]",
    "mysql": "`id`, `name`, `amount`, `active`, `day`, `at`, `clock`, `doc`",
}
NULL_ROW = "(2, NULL, NULL, NULL, NULL, NULL, NULL, NULL)"


@pytest.mark.parametrize("dialect", sorted(FIRST_ROW))
def test_each_dialect_writes_names_and_values_its_own_way(tmp_path, dialect):
    lines = script_of(tmp_path, {"dialect": dialect, "batch_size": 10})

    head = f"INSERT INTO {TABLE_NAME[dialect]} ({COLUMN_LIST[dialect]}) VALUES"
    start = lines.index(head)
    # The hidden column is neither named nor written.
    assert lines[start:start + 3] == [head, f"  {FIRST_ROW[dialect]},", f"  {NULL_ROW};"]


def test_ansi_writes_one_statement_per_record_by_default(tmp_path):
    lines = script_of(tmp_path, {"dialect": "ansi"})

    assert len(lines) == 2
    assert all(line.startswith('INSERT INTO "shop"."things" (') and line.endswith(");") for line in lines)


CREATE_TABLES = {
    "ansi": [
        'DROP TABLE "shop"."things";',
        'CREATE TABLE "shop"."things" (',
        '  "id" BIGINT NOT NULL,',
        '  "name" VARCHAR(255),',
        '  "amount" DECIMAL(18,4),',
        '  "active" BOOLEAN,',
        '  "day" DATE,',
        '  "at" TIMESTAMP,',
        '  "clock" TIME,',
        '  "doc" CLOB,',
        '  PRIMARY KEY ("id")',
        ");",
    ],
    "bigquery": [
        "DROP TABLE IF EXISTS `shop.things`;",
        "CREATE TABLE `shop.things` (",
        "  `id` INT64 NOT NULL,",
        "  `name` STRING,",
        "  `amount` NUMERIC,",
        "  `active` BOOL,",
        "  `day` DATE,",
        "  `at` DATETIME,",
        "  `clock` TIME,",
        "  `doc` JSON,",
        "  PRIMARY KEY (`id`) NOT ENFORCED",
        ");",
    ],
    "postgres": [
        'DROP TABLE IF EXISTS "shop"."things";',
        'CREATE TABLE "shop"."things" (',
        '  "id" BIGINT NOT NULL,',
        '  "name" VARCHAR(255),',
        '  "amount" NUMERIC(18,4),',
        '  "active" BOOLEAN,',
        '  "day" DATE,',
        '  "at" TIMESTAMP,',
        '  "clock" TIME,',
        '  "doc" JSONB,',
        '  PRIMARY KEY ("id")',
        ");",
    ],
    "sqlserver": [
        "SET NOCOUNT ON;",
        "DROP TABLE IF EXISTS [shop].[things];",
        "CREATE TABLE [shop].[things] (",
        "  [id] BIGINT NOT NULL,",
        "  [name] NVARCHAR(255),",
        "  [amount] DECIMAL(18,4),",
        "  [active] BIT,",
        "  [day] DATE,",
        "  [at] DATETIME2,",
        "  [clock] TIME,",
        "  [doc] NVARCHAR(MAX),",
        "  PRIMARY KEY ([id])",
        ");",
        "GO",
    ],
    "mysql": [
        "DROP TABLE IF EXISTS `shop`.`things`;",
        "CREATE TABLE `shop`.`things` (",
        "  `id` BIGINT NOT NULL,",
        "  `name` VARCHAR(255),",
        "  `amount` DECIMAL(18,4),",
        "  `active` BOOLEAN,",
        "  `day` DATE,",
        "  `at` DATETIME,",
        "  `clock` TIME,",
        "  `doc` JSON,",
        "  PRIMARY KEY (`id`)",
        ");",
    ],
}


@pytest.mark.parametrize("dialect", sorted(CREATE_TABLES))
def test_each_dialect_creates_the_table_with_its_own_types(tmp_path, dialect):
    lines = script_of(tmp_path, {"dialect": dialect, "create_table": "drop_create"})

    expected = CREATE_TABLES[dialect]
    assert lines[: len(expected)] == expected


def test_create_without_drop_and_without_constraints(tmp_path):
    lines = script_of(tmp_path, {"dialect": "postgres", "create_table": "create", "constraints": False})

    assert lines[0] == 'CREATE TABLE "shop"."things" ('
    assert not any("PRIMARY KEY" in line or "DROP" in line for line in lines)


def test_a_unique_column_gets_a_constraint_where_the_database_has_one(tmp_path):
    definition = table(
        "shop.people",
        [column("id", "integer", pk=True), column("mail", unique=True)],
        output={"format": "sql", "sql": {"dialect": "postgres", "create_table": "create"}},
    )
    frame = pd.DataFrame({"id": [1], "mail": ["a@b.c"]})
    runner = generate.Runner(plan(tmp_path, [definition]))
    assert '  CONSTRAINT "uq_people_mail" UNIQUE ("mail")' in runner.render_sql(definition, frame).splitlines()

    definition["output"]["sql"]["dialect"] = "bigquery"
    lines = runner.render_sql(definition, frame).splitlines()
    assert lines[0] == "-- mail is unique; bigquery has no constraint to say so."
    assert not any("UNIQUE (" in line for line in lines)


SCHEMA_NAMES = [
    ("ansi", "a.b.c", '"a_b"."c"."things"'),
    ("ansi", "", '"things"'),
    ("postgres", "a.b.c", '"a_b_c"."things"'),
    ("mysql", "a.b", "`a_b`.`things`"),
    ("sqlserver", "db.dbo", "[db].[dbo].[things]"),
    ("bigquery", "project.dataset", "`project.dataset.things`"),
    ("bigquery", "a.b.c", "`a_b.c.things`"),
]


@pytest.mark.parametrize("dialect, schema, expected", SCHEMA_NAMES)
def test_a_schema_deeper_than_the_database_allows_is_joined(tmp_path, dialect, schema, expected):
    definition = table(f"{schema}.things" if schema else "things", [column("id", "integer")], output={"format": "sql", "sql": {"dialect": dialect}})
    text = generate.Runner(plan(tmp_path, [definition])).render_sql(definition, pd.DataFrame({"id": [1]}))

    assert text.startswith(("SET NOCOUNT ON;\n" if dialect == "sqlserver" else "") + f"INSERT INTO {expected} (")


def test_the_table_name_can_be_given_as_a_template(tmp_path):
    lines = script_of(tmp_path, {"dialect": "postgres", "table_name": "staging.{table}_{records}"})

    assert lines[0].startswith('INSERT INTO "staging"."things_2" (')


def test_an_identifier_with_a_quote_in_it_stays_one_identifier(tmp_path):
    definition = table("shop.odd", [column('a"b', "integer")], output={"format": "sql", "sql": {"dialect": "postgres"}})
    text = generate.Runner(plan(tmp_path, [definition])).render_sql(definition, pd.DataFrame({'a"b': [1]}))

    assert '("a""b") VALUES' in text


BATCHES = [
    ("postgres", 0, 2500, [1000, 1000, 500]),
    ("postgres", 2000, 2500, [2000, 500]),
    ("bigquery", 0, 1200, [500, 500, 200]),
    # SQL Server refuses more than 1000 rows per statement, whatever is asked for.
    ("sqlserver", 5000, 2500, [1000, 1000, 500]),
    ("ansi", 0, 3, [1, 1, 1]),
]


@pytest.mark.parametrize("dialect, batch_size, records, expected", BATCHES)
def test_inserts_are_cut_into_batches(tmp_path, dialect, batch_size, records, expected):
    definition = table("shop.n", [column("id", "integer")], output={"format": "sql", "sql": {"dialect": dialect, "batch_size": batch_size}})
    text = generate.Runner(plan(tmp_path, [definition])).render_sql(definition, pd.DataFrame({"id": range(records)}))

    sizes = [statement.count("(") - 1 for statement in text.split("INSERT INTO")[1:]]
    assert sizes == expected


def test_a_transaction_wraps_the_inserts(tmp_path):
    lines = script_of(tmp_path, {"dialect": "postgres", "transaction": True, "create_table": "create"})

    assert lines[lines.index(");") + 1] == "BEGIN;"
    assert lines[-1] == "COMMIT;"


def test_sql_server_separates_batches_but_not_inside_a_transaction(tmp_path):
    definition = table("shop.n", [column("id", "integer")], output={"format": "sql", "sql": {"dialect": "sqlserver", "batch_size": 1}})
    runner = generate.Runner(plan(tmp_path, [definition]))
    lines = runner.render_sql(definition, pd.DataFrame({"id": range(250)})).splitlines()
    # After every hundred statements, and once at the end.
    assert [index for index, line in enumerate(lines) if line == "GO"] == [101, 202, 253]

    definition["output"]["sql"]["transaction"] = True
    lines = runner.render_sql(definition, pd.DataFrame({"id": range(250)})).splitlines()
    assert lines.count("GO") == 1 and lines[-2:] == ["COMMIT;", "GO"]


def test_values_that_do_not_fit_their_type_are_written_as_text(tmp_path):
    definition = table(
        "shop.odd",
        [column("count", "integer"), column("price", "float"), column("day", "date")],
        output={"format": "sql", "sql": {"dialect": "postgres"}},
    )
    frame = pd.DataFrame({"count": ["many"], "price": [float("inf")], "day": ["someday"]})
    text = generate.Runner(plan(tmp_path, [definition])).render_sql(definition, frame)

    # No number an SQL database would refuse, and no date it could not read.
    assert text.strip().endswith("VALUES ('many', NULL, 'someday');")


def test_line_ending_and_encoding_of_the_file(tmp_path):
    definition = table(
        "shop.people",
        [column("name")],
        output={"format": "sql", "sql": {"dialect": "mysql", "line_ending": "crlf", "encoding": "cp1252"}},
    )
    path = runner_for(tmp_path, definition).write_output(definition, pd.DataFrame({"name": ["Müller"]}), 1)

    assert path.endswith("shop_people.sql")
    with open(path, "rb") as handle:
        assert handle.read() == "INSERT INTO `shop`.`people` (`name`) VALUES ('Müller');\r\n".encode("cp1252")


def test_an_empty_table_is_only_created(tmp_path):
    definition = table("shop.none", [column("id", "integer", pk=True)], output={"format": "sql", "sql": {"dialect": "postgres", "create_table": "create"}})
    text = generate.Runner(plan(tmp_path, [definition])).render_sql(definition, pd.DataFrame({"id": pd.Series([], dtype="int64")}))

    assert text == 'CREATE TABLE "shop"."none" (\n  "id" BIGINT NOT NULL,\n  PRIMARY KEY ("id")\n);\n'


def shop_tables(dialect, create="create"):
    sql = {"format": "sql", "sql": {"dialect": dialect, "create_table": create}}
    customers = table("shop.customers", [column("id", "integer", pk=True), column("name")], records=3, output=sql)
    orders = table(
        "shop.orders",
        [
            column("id", "integer", pk=True),
            fk_column("customer_id", "shop.customers", "id"),
            fk_column("customer_name", "shop.customers", "name", type="string"),
            fk_column("parent_id", "shop.orders", "id", null_percent=100),
        ],
        records={"min": 1, "max": 1},
        driving="customer_id",
        output=sql,
    )
    return customers, orders


def test_the_load_script_names_the_order_and_adds_the_foreign_keys(tmp_path, run_plan, memory_store):
    customers, orders = shop_tables("postgres")
    events = run_plan({**plan(tmp_path, [orders, customers]), "seed": 1})

    done = events_of(events, "done")[0]
    assert [os.path.basename(path) for path in done["extra_files"]] == ["load_order.sql"]
    # One entry per table still: the load script is no table's file.
    assert [entry["table"] for entry in done["files"]] == ["shop.customers", "shop.orders"]
    with open(done["extra_files"][0], encoding="utf-8") as handle:
        assert handle.read().splitlines() == [
            "-- Load order of the tables written as SQL (postgres): parents first.",
            "",
            "\\i shop_customers.sql",
            "\\i shop_orders.sql",
            "",
            "-- Foreign keys, once every table is loaded.",
            'ALTER TABLE "shop"."orders" ADD CONSTRAINT "fk_orders_customer_id" FOREIGN KEY ("customer_id") REFERENCES "shop"."customers" ("id");',
            "-- shop.orders.customer_name -> shop.customers.name: not added, the referenced column is neither the primary key nor unique.",
            # A table may reference itself: the key is added after the data.
            'ALTER TABLE "shop"."orders" ADD CONSTRAINT "fk_orders_parent_id" FOREIGN KEY ("parent_id") REFERENCES "shop"."orders" ("id");',
        ]
    # The table's own script holds no foreign key.
    with open(written_file(events, "shop.orders"), encoding="utf-8") as handle:
        assert "FOREIGN KEY" not in handle.read()


def test_bigquery_foreign_keys_are_not_enforced_and_its_load_order_is_a_comment(tmp_path, run_plan, memory_store):
    customers, orders = shop_tables("bigquery")
    events = run_plan({**plan(tmp_path, [customers, orders]), "seed": 1})

    with open(events_of(events, "done")[0]["extra_files"][0], encoding="utf-8") as handle:
        lines = handle.read().splitlines()
    assert lines[2:4] == ["-- 1. shop_customers.sql", "-- 2. shop_orders.sql"]
    assert lines[6] == (
        "ALTER TABLE `shop.orders` ADD CONSTRAINT `fk_orders_customer_id` FOREIGN KEY (`customer_id`) "
        "REFERENCES `shop.customers` (`id`) NOT ENFORCED;"
    )


def test_a_parent_that_is_not_sql_is_named_instead_of_referenced(tmp_path, run_plan, memory_store):
    customers, orders = shop_tables("mysql")
    customers["output"] = {"file_name": "", "format": "csv"}
    events = run_plan({**plan(tmp_path, [customers, orders]), "seed": 1})

    with open(events_of(events, "done")[0]["extra_files"][0], encoding="utf-8") as handle:
        text = handle.read()
    assert "SOURCE shop_orders.sql;" in text and "shop_customers" not in text.split("\n\n")[1]
    assert "-- shop.orders.customer_id -> shop.customers.id: not added, the referenced table is not part of these scripts." in text


def test_a_parent_whose_script_does_not_create_its_keys_is_named_instead_of_referenced(tmp_path, run_plan, memory_store):
    customers, orders = shop_tables("postgres")
    for sql in ({"create_table": "none"}, {"create_table": "create", "constraints": False}):
        customers["output"] = {**customers["output"], "sql": {**customers["output"]["sql"], **sql}}
        events = run_plan({**plan(tmp_path, [customers, orders]), "seed": 1})

        with open(events_of(events, "done")[0]["extra_files"][0], encoding="utf-8") as handle:
            lines = handle.read().splitlines()
        assert "-- shop.orders.customer_id -> shop.customers.id: not added, the script of the referenced table does not create it with its keys." in lines
        # The key onto the table itself stays: its script creates it with its keys.
        assert any('FOREIGN KEY ("parent_id")' in line for line in lines)


def test_tables_that_are_only_filled_get_a_load_order_without_keys(tmp_path, run_plan, memory_store):
    customers, orders = shop_tables("postgres", create="none")
    events = run_plan({**plan(tmp_path, [customers, orders]), "seed": 1})

    with open(events_of(events, "done")[0]["extra_files"][0], encoding="utf-8") as handle:
        assert "FOREIGN KEY" not in handle.read()


def test_every_dialect_gets_a_load_script_of_its_own(tmp_path, run_plan, memory_store):
    customers, _ = shop_tables("postgres")
    other = table("shop.other", [column("id", "integer")], records=1, output={"format": "sql", "sql": {"dialect": "mysql"}})
    events = run_plan({**plan(tmp_path, [customers, other]), "seed": 1})

    names = sorted(os.path.basename(path) for path in events_of(events, "done")[0]["extra_files"])
    assert names == ["load_order_mysql.sql", "load_order_postgres.sql"]


def test_a_run_without_sql_writes_no_load_script(tmp_path, run_plan, memory_store):
    events = run_plan(plan(tmp_path, [table("shop.plain", [column("id", "integer")], records=1)]))

    assert events_of(events, "done")[0]["extra_files"] == []


def test_a_long_constraint_name_is_cut_and_stays_distinct():
    first = sql_writer.constraint_name("fk", "t" * 40, "a" * 40)
    second = sql_writer.constraint_name("fk", "t" * 40, "a" * 39 + "b")

    assert len(first) == len(second) == 60 and first != second


def test_a_file_generator_can_wrap_the_sql_script(tmp_path):
    wrapper = {
        "name": "wrapped",
        "extension": "sql",
        "structure": "none",
        "write": 'return "-- header\\n" + ctx.as_sql(dialect="postgres")',
    }
    definition = table("shop.days", [column("day", "date")], output={"format": "custom:wrapped", "csv": {"date_format": "%d.%m.%Y"}})
    runner = runner_for(tmp_path, definition, file_generators=[wrapper])
    path = runner.write_output(definition, pd.DataFrame({"day": pd.to_datetime(["2026-01-31"])}), 1)

    with open(path, encoding="utf-8") as handle:
        # The typed records, not the text the CSV settings make of them.
        assert handle.read() == "-- header\nINSERT INTO \"shop\".\"days\" (\"day\") VALUES (DATE '2026-01-31');\n"
