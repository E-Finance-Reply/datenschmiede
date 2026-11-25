"""The small helpers around names, cells and fields — and the two stores for finished tables."""

import pandas as pd
import pytest

import generate

FILE_NAMES = [
    ("report", "report"),
    ('a<b>c:d"e/f\\g|h?i*j', "a_b_c_d_e_f_g_h_i_j"),
    ("  spaced.  ", "spaced"),
    ("...", "output"),
    ("", "output"),
]


@pytest.mark.parametrize("name, expected", FILE_NAMES)
def test_sanitize_filename(name, expected):
    assert generate.sanitize_filename(name) == expected


PATH_SEGMENTS = [("..", ".."), (".", "."), ("a:b", "a_b"), ("  ", "_"), ("ok", "ok")]


@pytest.mark.parametrize("part, expected", PATH_SEGMENTS)
def test_sanitize_path_segment(part, expected):
    assert generate.sanitize_path_segment(part) == expected


SHEET_NAMES = [
    ("Sales", "Sales"),
    ("a[b]:c*d?e/f\\g", "a_b__c_d_e_f_g"),
    ("", "Sheet1"),
    ("x" * 40, "x" * 31),
]


@pytest.mark.parametrize("name, expected", SHEET_NAMES)
def test_sanitize_sheet_name(name, expected):
    assert generate.sanitize_sheet_name(name) == expected


CELLS = [("A1", (0, 0)), ("B3", (2, 1)), (" aa10 ", (9, 26)), ("", (0, 0)), ("3B", (0, 0)), ("A0", (0, 0))]


@pytest.mark.parametrize("ref, expected", CELLS)
def test_parse_cell_ref(ref, expected):
    assert generate.parse_cell_ref(ref) == expected


XML_NAMES = [("Order", "Order"), ("order id", "order_id"), ("1st", "_1st"), ("", "value"), ("a-b.c", "a-b.c")]


@pytest.mark.parametrize("name, expected", XML_NAMES)
def test_sanitize_xml_name(name, expected):
    assert generate.sanitize_xml_name(name) == expected


FIELDS = [
    ("ab", {"width": 5, "align": "left", "pad": " "}, True, "ab   "),
    ("ab", {"width": 5, "align": "right", "pad": "0"}, True, "000ab"),
    ("abcdefg", {"width": 3, "align": "left", "pad": " "}, True, "abc"),
    ("abcdefg", {"width": 3, "align": "right", "pad": " "}, True, "efg"),
    ("abcdefg", {"width": 3, "align": "left", "pad": " "}, False, "abcdefg"),
    ("ab", {"width": 0, "align": "left", "pad": " "}, True, ""),
    ("ab", {"width": 4, "align": "left", "pad": ""}, True, "ab  "),
]


@pytest.mark.parametrize("text, field, truncate, expected", FIELDS)
def test_pad_fixed(text, field, truncate, expected):
    assert generate.pad_fixed(text, field, truncate) == expected


JSON_VALUES = [
    (5, "auto", 5),
    (5, "string", "5"),
    ("7", "integer", 7),
    ("7,5", "number", 7.5),
    ("seven", "integer", "seven"),
    ("ja", "boolean", True),
    ("no", "boolean", False),
    (None, "string", None),
    (float("nan"), "number", None),
]


@pytest.mark.parametrize("value, value_type, expected", JSON_VALUES)
def test_json_scalar(value, value_type, expected):
    assert generate.json_scalar(value, value_type) == expected


@pytest.fixture(params=["memory", "duckdb"])
def store(request, tmp_path):
    if request.param == "memory":
        yield generate.MemoryStore()
        return
    duckdb = pytest.importorskip("duckdb")
    import tempfile

    opened = generate.DuckStore(duckdb, tempfile.TemporaryDirectory(dir=tmp_path))
    yield opened
    opened.close()


def test_a_store_hands_back_the_columns_it_was_given(store):
    store.put("shop.people", pd.DataFrame({"id": [3, 1, 2], 'odd "name"': ["a", "b", "c"]}))

    # In the order they were stored: later tables join against them by position.
    assert list(store.column("shop.people", "id")) == [3, 1, 2]
    assert list(store.column("shop.people", 'odd "name"')) == ["a", "b", "c"]
    assert store.column("shop.people", "missing") is None
    assert store.column("shop.unknown", "id") is None


def test_the_memory_store_releases_what_is_no_longer_needed():
    store = generate.MemoryStore()
    store.put("a", pd.DataFrame({"x": [1]}))
    store.put("b", pd.DataFrame({"x": [2]}))

    store.release({"b"})

    assert store.column("a", "x") is None
    assert list(store.column("b", "x")) == [2]
