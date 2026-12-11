"""
Builders for plan dictionaries — the JSON the extension host hands to
python/generate.py (see the Plan types in src/project/run.ts). Only what a test
names differs from the defaults, so a test shows exactly what it is about.
"""

import csv


def column(name, type="string", generator=None, params=None, own_refs=(), table_refs=(), **extra):
    """One plan column; without `generator` it gets the default of its data type."""
    result = {
        "name": name,
        "type": type,
        "pk": False,
        "fk": False,
        "fk_table": "",
        "fk_column": "",
        "hidden": False,
        "generator": None,
    }
    if generator:
        result["generator"] = {
            "id": generator,
            "params": dict(params or {}),
            "table_refs": list(table_refs),
            "own_column_refs": list(own_refs),
        }
    result.update(extra)
    return result


def fk_column(name, table, target, type="integer", **extra):
    """A foreign key column pointing at `table`.`target`."""
    return column(name, type, generator="foreign-key", fk=True, fk_table=table, fk_column=target, **extra)


def condition(column, operator="=", value="", connector="and"):
    """One condition of a relationship on a column of the referenced table."""
    return {"column": column, "operator": operator, "value": value, "connector": connector}


def relation(name="", share=None, missing=(), **keys):
    """
    One relationship of a plan table: per foreign key column (the keyword) the
    conditions the referenced record has to meet. `share` is its share of the
    table's records, as a weight next to those of the others; `missing` names
    the foreign key columns that have the records they are missing created in
    the table they point at.
    """
    return {
        "name": name,
        "share": share,
        "keys": [
            {"column": column, "conditions": list(conditions), "create_missing": column in missing}
            for column, conditions in keys.items()
        ],
    }


def table(label, columns, records=10, driving=None, driving_lookup=None, output=None, relations=None):
    """
    One plan table. `driving` names the foreign key column that decides the row
    count — `records` is then the number of rows per parent row, as
    `{"min": …, "max": …}`.

    A column may carry `fk_conditions`: the conditions of its foreign key —
    and `fk_create_missing`, to have the records it is missing created. They
    make up ONE relationship of the table, all columns together — what a table
    file from before the relationships says (see toLegacyRelation in
    src/table/toml.ts). `relations` lists the relationships as they are.
    """
    schema, _, name = label.rpartition(".")
    if relations is None:
        keys = [
            {
                "column": c["name"],
                "conditions": [{"connector": "and", **entry} for entry in c["fk_conditions"]],
                "create_missing": bool(c.get("fk_create_missing")),
            }
            for c in columns
            if c.get("fk_conditions")
        ]
        relations = [{"name": "", "share": None, "keys": keys}] if keys else []
    columns = [{key: value for key, value in c.items() if key not in ("fk_conditions", "fk_create_missing")} for c in columns]
    result = {
        "path": f"{label}.td",
        "schema": schema,
        "name": name,
        "label": label,
        "records": records,
        "driving_fk": None,
        "driving_fk_column": None,
        "driving_lookup": driving_lookup,
        "missing_records": [],
        "relations": relations,
        "columns": columns,
        "output": {"file_name": "", "format": "csv", **(output or {})},
    }
    if driving:
        source = next(c for c in columns if c["name"] == driving)
        result["driving_fk"] = {"table": source["fk_table"], "column": source["fk_column"]}
        result["driving_fk_column"] = driving
    return result


def lookup(name, columns, rows):
    """A lookup list; every row is `(values…, weight)`."""
    return {
        "name": name,
        "columns": list(columns),
        "rows": [{"values": [str(v) for v in row[:-1]], "weight": str(row[-1])} for row in rows],
    }


def custom_generator(name, generate, parse_params=""):
    """A custom column generator; `generate` is the body of generate(params, n, ctx)."""
    return {
        "name": name,
        "parameters": [],
        "generate": generate,
        "parse_params": parse_params,
        "display_value": "",
        "validate": "",
    }


def attach_missing(tables):
    """
    Tells every table which relationships of the others want the records they
    are missing created in it — what attachMissingRecords in
    src/project/plan.ts does for a real plan. Counted anew on every call, so a
    table can be part of more than one plan.
    """
    by_label = {entry["label"]: entry for entry in tables}
    for entry in tables:
        entry["missing_records"] = []
    for entry in tables:
        columns = {c["name"]: c for c in entry["columns"]}
        for number, own in enumerate(entry.get("relations") or []):
            for key in own.get("keys") or []:
                source = columns.get(key["column"])
                target = by_label.get(source["fk_table"]) if source and key.get("create_missing") else None
                if target is not None and target is not entry:
                    target["missing_records"].append({"table": entry["label"], "column": key["column"], "relation": number})


def plan(project_dir, tables, lookups=(), custom_generators=(), file_generators=(), **extra):
    """A complete plan writing below `project_dir`."""
    tables = list(tables)
    attach_missing(tables)
    return {
        "project_dir": str(project_dir),
        "output_path": "",
        "project_name": "test",
        "tables": list(tables),
        "lookups": list(lookups),
        "custom_generators": list(custom_generators),
        "file_generators": list(file_generators),
        **extra,
    }


def read_csv(path, delimiter=";"):
    """The rows of a generated CSV file as dictionaries (all values are text)."""
    with open(path, encoding="utf-8", newline="") as handle:
        return list(csv.DictReader(handle, delimiter=delimiter))


def written_file(events, label):
    """Path of the file a run wrote for one table."""
    done = next(event for event in events if event["event"] == "done")
    return next(entry["file"] for entry in done["files"] if entry["table"] == label)
