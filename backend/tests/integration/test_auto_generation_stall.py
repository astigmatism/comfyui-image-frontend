"""The idle gate of an enabled auto-generation loop.

An enabled loop that believes work is running looks exactly like one that is about to start, and
the belief was the bug: a row left in flight by a worker that no longer existed held the gate for
as long as the appliance stayed up. The gate has to be bounded, and it has to say what it is
waiting on — otherwise the switch is on, the panel is quiet, and the only person who notices is
the one who was expecting pictures.
"""

from __future__ import annotations

import logging
import time
from datetime import UTC, datetime, timedelta

import pytest
from app.main import create_app
from app.models import AutoGenerationCycle, Generation, GenerationPreparation, GenerationStatus
from fastapi.testclient import TestClient
from sqlalchemy import select
from tests.helpers import create_generation, provision_user, restore_cookie
from tests.integration.test_auto_generation import enable, jobs, tick
from tests.integration.test_prompt_generation import register


@pytest.fixture
def prompt_app(prompt_client):
    return prompt_client


def strand(client, generation_id: str, status: GenerationStatus, *, age: timedelta) -> None:
    """Put a row in an active status the way a worker that died mid-flight left it."""

    started = datetime.now(UTC) - age
    with client.app.state.container.db.session_factory() as session:
        row = session.get(Generation, generation_id)
        row.status = status
        row.accepted_at = started - timedelta(minutes=1)
        row.started_at = started
        if status == GenerationStatus.CANCEL_REQUESTED:
            row.cancel_requested_at = started + timedelta(minutes=5)
        session.commit()


def preparations(client) -> list[GenerationPreparation]:
    with client.app.state.container.db.session_factory() as session:
        return list(session.scalars(select(GenerationPreparation)))


def automatic(client) -> list[Generation]:
    return [job for job in jobs(client) if job.auto_cycle_id is not None]


@pytest.mark.parametrize(
    "status", [GenerationStatus.CANCEL_REQUESTED, GenerationStatus.RUNNING], ids=["cancel", "run"]
)
def test_a_stranded_image_does_not_stop_the_next_prompt_cycle(prompt_app, fake_state, status):
    user, _ = provision_user(prompt_app)
    prompt = register(prompt_app, fake_state)
    stranded = create_generation(prompt_app, "the run that never finished")
    enable(prompt_app, prompt_generation=prompt, quantity=2)
    strand(prompt_app, stranded["id"], status, age=timedelta(hours=8))

    tick(prompt_app, user["id"])

    assert len(preparations(prompt_app)) == 2


def test_a_live_image_holds_the_loop_and_says_what_it_is_waiting_on(prompt_app, fake_state, caplog):
    user, _ = provision_user(prompt_app)
    prompt = register(prompt_app, fake_state)
    live = create_generation(prompt_app, "still rendering")
    enable(prompt_app, prompt_generation=prompt, quantity=2)
    strand(prompt_app, live["id"], GenerationStatus.RUNNING, age=timedelta(minutes=2))
    caplog.set_level(logging.INFO, logger="app.services.auto_generation")

    tick(prompt_app, user["id"])

    assert preparations(prompt_app) == []
    state = prompt_app.get("/api/auto-generation").json()
    assert state["status"] == "waiting"
    assert state["waiting_reason"] == "generation_active"
    assert state["waiting_id"] == live["id"]
    assert 120 <= state["waiting_age_seconds"] < 300
    deferred = [
        record
        for record in caplog.records
        if record.getMessage() == "auto_generation_cycle_deferred"
    ]
    assert deferred, caplog.text
    assert deferred[0].reason == "generation_active"
    assert deferred[0].blocking_id == live["id"]
    assert deferred[0].blocking_status == "running"
    assert 120 <= deferred[0].blocking_age_seconds < 300


def test_a_stalled_prompt_lets_the_loop_start_another_cycle(prompt_app, fake_state):
    # The prompt run is the work in flight here, so the same bound applies to it: a run that
    # stopped making progress cannot hold the loop either.
    user, _ = provision_user(prompt_app)
    prompt = register(prompt_app, fake_state)
    enable(prompt_app, prompt_generation=prompt, quantity=2)
    tick(prompt_app, user["id"])
    assert len(preparations(prompt_app)) == 2
    with prompt_app.app.state.container.db.session_factory() as session:
        for row in session.scalars(select(GenerationPreparation)):
            row.created_at = datetime.now(UTC) - timedelta(hours=8)
        session.commit()

    tick(prompt_app, user["id"])

    assert len(preparations(prompt_app)) == 4


def test_a_fresh_prompt_holds_the_loop_and_names_the_prompt(prompt_app, fake_state, caplog):
    user, _ = provision_user(prompt_app)
    prompt = register(prompt_app, fake_state)
    enable(prompt_app, prompt_generation=prompt, quantity=2)
    tick(prompt_app, user["id"])
    caplog.set_level(logging.INFO, logger="app.services.auto_generation")

    tick(prompt_app, user["id"])

    assert len(preparations(prompt_app)) == 2
    deferred = [
        record
        for record in caplog.records
        if record.getMessage() == "auto_generation_cycle_deferred"
    ]
    assert deferred, caplog.text
    assert deferred[0].reason == "preparation_active"
    assert deferred[0].blocking_status in {"preparing", "refining", "ready"}
    state = prompt_app.get("/api/auto-generation").json()
    assert state["waiting_reason"] == "preparation_active"


def test_a_stalled_row_lets_a_non_prompt_cycle_accept_its_images(app_client):
    user, _ = provision_user(app_client)
    stranded = create_generation(app_client, "the run that never finished")
    enable(app_client, quantity=2)
    strand(app_client, stranded["id"], GenerationStatus.CANCEL_REQUESTED, age=timedelta(hours=8))

    tick(app_client, user["id"])

    assert len(automatic(app_client)) == 2
    assert {job.status for job in automatic(app_client)} == {GenerationStatus.QUEUED}
    assert app_client.get("/api/auto-generation").json()["accepted_count"] == 2


def test_a_live_row_holds_a_non_prompt_cycle_and_reports_it(app_client):
    user, _ = provision_user(app_client)
    live = create_generation(app_client, "still rendering")
    enable(app_client, quantity=2)
    strand(app_client, live["id"], GenerationStatus.RUNNING, age=timedelta(minutes=2))

    tick(app_client, user["id"])

    assert automatic(app_client) == []
    assert app_client.get("/api/auto-generation").json()["waiting_reason"] == "generation_active"


def test_the_idle_bound_is_configurable(app_client):
    # The bound is a setting because the right number depends on the slowest workflow the box
    # runs; it is a bound either way, which is the whole point.
    user, _ = provision_user(app_client)
    stranded = create_generation(app_client, "an hour old")
    enable(app_client, quantity=2)
    strand(app_client, stranded["id"], GenerationStatus.RUNNING, age=timedelta(hours=1))
    app_client.app.state.container.settings.auto_generation_stale_active_seconds = 60.0

    tick(app_client, user["id"])

    assert len(automatic(app_client)) == 2


def test_an_enabled_loop_reaches_its_limit_unattended(settings_factory, fake_state):
    # This is how the feature is used: the switch is left on and nobody comes back. One batch is
    # accepted, the next starts when the previous one finishes, and the loop stops itself.
    settings = settings_factory(enable_background_worker=False)
    with TestClient(create_app(settings)) as first:
        _, cookie = provision_user(first)
        enable(first, quantity=1, max_generations=3)
    settings.enable_background_worker = True
    with TestClient(create_app(settings)) as second:
        deadline = time.monotonic() + 12
        while time.monotonic() < deadline and len(fake_state.submitted) < 3:
            time.sleep(0.05)

        assert len(fake_state.submitted) == 3
        restore_cookie(second, cookie)
        state = second.get("/api/auto-generation").json()
        assert not state["enabled"], state
        assert state["accepted_count"] == 3
        with second.app.state.container.db.session_factory() as session:
            assert len(list(session.scalars(select(AutoGenerationCycle)))) == 3


def test_clicking_the_switch_again_when_it_is_on_leaves_a_trace(app_client, caplog):
    provision_user(app_client)
    state = enable(app_client, quantity=1)
    caplog.set_level(logging.INFO, logger="app.services.auto_generation")

    duplicate = enable(app_client, quantity=1)

    assert duplicate["revision"] == state["revision"]
    unchanged = [
        record
        for record in caplog.records
        if record.getMessage() == "auto_generation_change_unchanged"
    ]
    assert unchanged, caplog.text
    assert unchanged[0].action == "already_on"
