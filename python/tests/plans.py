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


def table(label, columns, records=10, driving=None, driving_lookup=None, output=None):
    """
    One plan table. `driving` names the foreign key column that decides the row
    count — `records` is then the number of rows per parent row, as
    `{"min": …, "max": …}`.
    """
    schema, _, name = label.rpartition(".")
    result = {
        "path": f"{label}.td",
        "schema": schema,
        "name": name,
        "label": label,
        "records": records,
        "driving_fk": None,
        "driving_fk_column": None,
        "driving_lookup": driving_lookup,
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


def plan(project_dir, tables, lookups=(), custom_generators=(), file_generators=(), **extra):
    """A complete plan writing below `project_dir`."""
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
