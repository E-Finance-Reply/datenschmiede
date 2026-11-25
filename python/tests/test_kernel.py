"""The notebook kernel: cells run in one namespace, and a method cell is tried out with the test values."""

import pytest

import notebook_kernel


@pytest.fixture(autouse=True)
def fresh_namespace():
    """Every test starts with the namespace a new notebook has."""
    saved = dict(notebook_kernel.NAMESPACE)
    yield
    notebook_kernel.NAMESPACE.clear()
    notebook_kernel.NAMESPACE.update(saved)


TEST_FRAME = 'import pandas as pd\ndf = pd.DataFrame({"id": [1, 2], "day": pd.to_datetime(["2026-01-31", "2026-02-01"])})'


def test_variables_survive_between_cells_and_the_last_expression_is_shown():
    notebook_kernel.run_cell("extra", "answer = 6 * 7")

    assert notebook_kernel.run_cell("extra", "print('thinking')\nanswer") == ["thinking", "42"]


def test_a_generate_cell_is_called_with_the_test_values():
    notebook_kernel.run_cell("scratch", 'params = {"word": "x"}\nn = 3')
    outputs = notebook_kernel.run_cell("generate", 'def generate(params, n, ctx):\n    ctx.log("called")\n    return [params["word"]] * n')

    assert outputs == ["log: called", "[0] x", "[1] x", "[2] x"]


def test_a_write_cell_is_called_with_the_test_frame_and_renders_like_a_run():
    notebook_kernel.run_cell("scratch", TEST_FRAME)
    outputs = notebook_kernel.run_cell(
        "write",
        'def write(df, ctx):\n    ctx.log(ctx.records, ctx.columns)\n    return "# head\\n" + ctx.as_csv(df, delimiter="|", quote_all=False)',
    )

    assert outputs == ["log: 2 ['id', 'day']", "# head", "id|day", "1|2026-01-31", "2|2026-02-01", ""]


def test_a_write_cell_can_render_the_typed_records_as_sql():
    notebook_kernel.run_cell("scratch", TEST_FRAME)
    outputs = notebook_kernel.run_cell("write", 'def write(df, ctx):\n    return ctx.as_sql(dialect="mysql", batch_size=1)')

    assert outputs[0] == "INSERT INTO `test` (`id`, `day`) VALUES (1, '2026-01-31 00:00:00');"


def test_a_write_cell_returning_bytes_reports_their_number():
    notebook_kernel.run_cell("scratch", TEST_FRAME)

    assert notebook_kernel.run_cell("write", 'def write(df, ctx):\n    return b"abc"') == ["<3 bytes>"]


def test_a_write_cell_without_a_test_frame_says_what_is_missing():
    outputs = notebook_kernel.run_cell("write", "def write(df, ctx):\n    return ''")

    assert outputs == ['Define a pandas DataFrame named "df" in the test values cell to try write(df, ctx).']


def test_a_missing_package_does_not_end_the_kernel():
    notebook_kernel.run_cell("scratch", TEST_FRAME)

    with pytest.raises(RuntimeError, match="A Python package this cell needs is not installed"):
        notebook_kernel.run_cell("write", "import sys\ndef write(df, ctx):\n    sys.exit(3)")
