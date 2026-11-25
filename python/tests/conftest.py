"""
Shared set-up of the runner tests: makes python/generate.py importable and
offers the two things nearly every test needs — running a plan and reading the
events it reports.
"""

import json
import os
import sys

import pytest

# The runner is a single script next to this folder, not an installed package.
sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))

import generate  # noqa: E402 — needs the path set above


@pytest.fixture(params=["memory", "duckdb"])
def store_kind(request, monkeypatch):
    """
    Runs a test once per store for finished tables. Both must behave the same:
    which one a run uses only depends on whether the duckdb package is there.
    """
    if request.param == "memory":
        monkeypatch.setattr(generate, "open_store", lambda temp_root=None: generate.MemoryStore())
    else:
        pytest.importorskip("duckdb")
    return request.param


@pytest.fixture
def memory_store(monkeypatch):
    """Keeps finished tables in memory, so a test does not depend on duckdb being installed."""
    monkeypatch.setattr(generate, "open_store", lambda temp_root=None: generate.MemoryStore())


@pytest.fixture
def run_plan(capsys):
    """
    Runs a plan the way main() does and returns the events it reported on
    stdout, in order. Errors are not turned into an `error` event here: a
    RuntimeError reaches the test as it is, fail() as SystemExit.
    """

    def run(plan):
        runner = generate.Runner(plan)
        try:
            runner.run()
        finally:
            runner.store.close()
        return [json.loads(line) for line in capsys.readouterr().out.splitlines() if line.strip()]

    return run


def events_of(events, kind):
    """The events of one kind, in the order they were reported."""
    return [event for event in events if event["event"] == kind]
