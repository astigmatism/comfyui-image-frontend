"""What one structured log line is allowed to say.

The formatter is the boundary between an exception and the log line an operator reads at 3 a.m.
It copies a fixed set of fields and quotes the driver about why a write failed, and both halves
are deliberate: the account's own text stays out, and a database that says *why* it refused gets
to say so.
"""

import json
import logging
import sqlite3

from app.main import JsonFormatter
from sqlalchemy.exc import OperationalError


def line(record: logging.LogRecord) -> dict[str, object]:
    return json.loads(JsonFormatter().format(record))


def record(message: str = "generation_task_failed", **extra: object) -> logging.LogRecord:
    item = logging.LogRecord(
        name="app.services.queue_worker",
        level=logging.WARNING,
        pathname="queue_worker.py",
        lineno=1,
        msg=message,
        args=(),
        exc_info=None,
    )
    for key, value in extra.items():
        setattr(item, key, value)
    return item


def with_exception(exc: BaseException) -> logging.LogRecord:
    try:
        raise exc
    # A real traceback is the point here, so the exception is raised and caught, not built.
    except BaseException as raised:
        item = record()
        item.exc_info = (type(raised), raised, raised.__traceback__)
        return item
    raise AssertionError("unreachable")


def busy_database(tmp_path) -> sqlite3.OperationalError:
    """The real refusal this appliance lived on: a second writer timed out on the lock."""

    holder = sqlite3.connect(f"{tmp_path}/locked.db", timeout=0.1)
    other = sqlite3.connect(f"{tmp_path}/locked.db", timeout=0.1)
    holder.execute("CREATE TABLE generations (id)")
    holder.commit()
    holder.execute("BEGIN IMMEDIATE")
    holder.execute("INSERT INTO generations VALUES (1)")
    try:
        other.execute("INSERT INTO generations VALUES (2)")
    except sqlite3.OperationalError as error:
        return error
    raise AssertionError("the second writer was not blocked")


def test_a_locked_database_says_why(tmp_path) -> None:
    failure = line(
        with_exception(OperationalError("UPDATE generations", {}, busy_database(tmp_path)))
    )

    assert failure["exception"] == "OperationalError"
    assert failure["exception_message"] == "database is locked"
    assert failure["exception_code"] == "SQLITE_BUSY"


def test_a_driver_code_is_still_reported_without_its_name(tmp_path) -> None:
    original = busy_database(tmp_path)
    code = original.sqlite_errorcode
    del original.sqlite_errorname

    failure = line(with_exception(OperationalError("UPDATE generations", {}, original)))

    assert failure["exception_code"] == str(code)


def test_an_exception_that_is_not_the_driver_stays_silent_about_its_text() -> None:
    # SEC-007/SEC-008: an arbitrary message can carry the account's prompt, its folder name, or
    # a rendered parameter list. Only the driver layer is quoted.
    failure = line(with_exception(ValueError("Mira explores a quiet forest")))

    assert failure["exception"] == "ValueError"
    assert "exception_message" not in failure
    assert "Mira explores a quiet forest" not in json.dumps(failure)


def test_why_an_idle_loop_is_idle_survives_the_formatter() -> None:
    failure = line(
        record(
            "auto_generation_cycle_deferred",
            actor_user_id="170c366b-1bc0-4acd-9177-4b9195587ec3",
            reason="generation_active",
            blocking_id="4e5a57c4-d56f-4a54-b85c-d7f46db42017",
            blocking_status="cancel_requested",
            blocking_age_seconds=28800.0,
        )
    )

    assert failure["reason"] == "generation_active"
    assert failure["blocking_id"] == "4e5a57c4-d56f-4a54-b85c-d7f46db42017"
    assert failure["blocking_status"] == "cancel_requested"
    assert failure["blocking_age_seconds"] == 28800.0


def test_a_monitor_names_itself() -> None:
    failure = line(
        record(
            "monitor_stopped",
            monitor="orphan-reconciliation",
            exception_class="OperationalError",
        )
    )

    assert failure["monitor"] == "orphan-reconciliation"


def test_unlisted_context_does_not_reach_the_line() -> None:
    failure = line(record("example_event", prompt="Mira explores a quiet forest"))

    assert "prompt" not in failure
