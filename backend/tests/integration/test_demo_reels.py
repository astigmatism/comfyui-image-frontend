from __future__ import annotations

import copy
import time
from concurrent.futures import ThreadPoolExecutor
from datetime import timedelta
from uuid import uuid4

import pytest
from app.demo_reel_models import DemoReel, DemoReelConfig, DemoReelEntry
from app.main import create_app
from app.models import (
    ACTIVE_STATUSES,
    Artifact,
    Generation,
    GenerationStatus,
    User,
    utcnow,
)
from app.services.demo_reel_activity import SYSTEM_OWNER_ID
from app.services.demo_reels import DemoReelService
from app.services.gallery import GalleryService
from fastapi.testclient import TestClient
from sqlalchemy import select
from tests.conftest import csrf
from tests.helpers import login_ready_admin, provision_user, restore_cookie
from tests.publication_fixtures import moody_lora_library_files

# A settings PUT replaces the whole configuration, so a test that leaves one of these out of its
# payload clears that setting rather than leaving it as it was.
SETTINGS_FIELDS = [
    "revision",
    "paused",
    "rating_user_id",
    "thumbnail_checkpoint_id",
    "qualifying_checkpoint_ids",
    "slots",
    "recipes",
    "strengths",
]


@pytest.fixture
def reel_client(fake_state, settings_factory):
    fake_state.workflow_files = moody_lora_library_files()
    with TestClient(create_app(settings_factory())) as client:
        _, user_cookie = provision_user(client, username="reel.artist")
        admin_cookie = login_ready_admin(client)
        container = client.app.state.container
        client.portal.call(container.worker.start)
        sources = client.get("/api/workflows").json()
        detail = client.get(f"/api/workflows/{sources[0]['source_key']}").json()
        choices = detail["model_selectors"][0]["choices"]
        preferences = client.get("/api/preferences").json()
        response = client.put(
            "/api/preferences",
            headers={"X-CSRF-Token": csrf(client)},
            json={
                "expected_revision": preferences["revision"],
                "checkpoint_tiers": {
                    "A": [choices[0]["checkpoint_id"]],
                    "B": [choices[1]["checkpoint_id"]],
                },
            },
        )
        assert response.status_code == 200, response.text
        yield client, detail, admin_cookie, user_cookie


def configure(client, detail, *, slots=1):
    settings = client.get("/api/admin/demo-reels").json()
    payload = {key: settings[key] for key in SETTINGS_FIELDS}
    payload["slots"] = [
        {
            "id": str(uuid4()),
            "title": f"Slot {index + 1}",
            "prompt": f"portrait {index} of {{subject}}",
            "resolutions": {},
        }
        for index in range(slots)
    ]
    payload["recipes"] = {
        "krea2": {"source_key": detail["source_key"], "parameters": {}, "strength": 1}
    }
    result = client.put(
        "/api/admin/demo-reels", headers={"X-CSRF-Token": csrf(client)}, json=payload
    )
    assert result.status_code == 200, result.text
    control = next(
        control for control in detail["interface"]["inputs"] if control["type"] == "lora_stack"
    )
    identity = control["items"][0]["lora_identity"]
    return result.json(), f"/api/demo-reels/krea2/{identity}"


def reel(client, path):
    """The index entry for the reel at `path`: how a browser finds its collection."""

    identity = path.rsplit("/", 1)[1]
    result = client.get("/api/demo-reels")
    assert result.status_code == 200, result.text
    entry = next((item for item in result.json() if item["lora_identity"] == identity), None)
    assert entry is not None, result.text
    return entry


def images(client, collection_id, **parameters):
    """A collection's images through the door every gallery image arrives by."""

    query = "&".join(
        [
            f"collection_id={collection_id}",
            *(f"{key}={value}" for key, value in parameters.items()),
        ]
    )
    result = client.get(f"/api/generations?{query}")
    assert result.status_code == 200, result.text
    return result.json()["items"]


def tick(client, *, quiet=False):
    service = client.app.state.container.demo_reels
    if quiet:
        service._quiet_reset_requested = False
        with client.app.state.container.db.session_factory() as session:
            session.get(DemoReelConfig, 1).last_activity_at = utcnow() - timedelta(seconds=301)
            session.commit()
    service.step()


def jobs(client):
    with client.app.state.container.db.session_factory() as session:
        return list(
            session.scalars(
                select(Generation)
                .where(Generation.owner_id == SYSTEM_OWNER_ID)
                .order_by(Generation.queue_seq)
            )
        )


def finish(client, generation_id):
    deadline = time.monotonic() + 8
    while time.monotonic() < deadline:
        with client.app.state.container.db.session_factory() as session:
            generation = session.get(Generation, generation_id)
            if generation and generation.status == GenerationStatus.SUCCEEDED:
                break
        time.sleep(0.03)
    else:
        raise AssertionError("Demo Reel generation did not succeed")
    # Returning after completion must preserve the already finished result.
    client.portal.call(client.app.state.container.demo_reels.activity)
    tick(client)


def update(client, settings, **changes):
    payload = {key: settings[key] for key in SETTINGS_FIELDS}
    payload.update(changes)
    return client.put("/api/admin/demo-reels", headers={"X-CSRF-Token": csrf(client)}, json=payload)


def test_idle_admission_order_prompt_strength_random_seeds_and_isolation(reel_client):
    client, detail, _, _ = reel_client
    settings, path = configure(client, detail, slots=2)
    tick(client)
    assert not jobs(client)
    tick(client, quiet=True)
    first = jobs(client)[0]
    assert first.final_prompt == "portrait 0 of Alpha"
    assert first.effective_controls_json["loras"] == [
        {"id": "a", "strength": 1},
        {"id": "b", "strength": 0},
    ]
    seed = first.resolved_seeds_json
    assert seed
    finish(client, first.id)
    view = client.get(f"{path}/status").json()
    assert view["completed"] == 1 and view["expected"] == 4
    assert [entry["slot_id"] for entry in view["entries"]] == [settings["slots"][0]["id"]] * 2 + [
        settings["slots"][1]["id"]
    ] * 2
    tick(client, quiet=True)
    second = jobs(client)[-1]
    assert second.id != first.id and second.checkpoint_id != first.checkpoint_id
    assert second.final_prompt == first.final_prompt
    assert second.resolved_seeds_json != seed
    assert client.get("/api/generations").json()["items"] == []
    assert client.get("/api/collections").json() == []
    assert all(user["id"] != SYSTEM_OWNER_ID for user in client.get("/api/admin/users").json())


def test_browsing_a_reel_is_browsing_a_gallery_and_its_writes_stay_personal(reel_client):
    client, detail, admin_cookie, user_cookie = reel_client
    _, path = configure(client, detail)
    tick(client, quiet=True)
    first = jobs(client)[0]
    finish(client, first.id)
    restore_cookie(client, user_cookie)
    collection_id = reel(client, path)["collection_id"]
    image = images(client, collection_id)[0]
    assert client.get(image["display_artifact"]["content_url"]).status_code == 200
    assert client.get(f"/api/generations/{first.id}").status_code == 200
    # Reading the reel is not owning it: the account's own gallery and collection list stay
    # exactly as they were, and the reel's images arrive only in the reel's own view.
    assert client.get("/api/generations").json()["items"] == []
    assert client.get("/api/collections").json() == []
    assert client.get(f"/api/generations/{first.id}/recall").json()["available"]
    headers = {"X-CSRF-Token": csrf(client)}
    # A favorite, a copy, and a download are the viewer's own acts on somebody else's image, so
    # they need the viewer's own credentials and leave the reel itself untouched.
    assert client.put(f"/api/generations/{first.id}/favorite", json={}).status_code == 403
    assert client.put(f"/api/generations/{first.id}/favorite", headers=headers).status_code == 200
    assert images(client, collection_id)[0]["is_favorite"]
    folder = client.post("/api/collections", headers=headers, json={"name": "Reel copies"})
    assert folder.status_code == 201, folder.text
    destination = folder.json()["id"]
    copied = client.post(
        "/api/gallery/transfer",
        headers=headers,
        json={"operation": "copy", "generation_ids": [first.id], "collection_id": destination},
    )
    assert copied.status_code == 200, copied.text
    clone_id = copied.json()["generation_ids"][0]
    clone_url = client.get(f"/api/generations/{clone_id}").json()["artifacts"][0]["content_url"]
    # Moving it would move the system account's property, and an image that is not yours to move
    # is simply not there.
    assert (
        client.post(
            "/api/gallery/transfer",
            headers=headers,
            json={"operation": "move", "generation_ids": [first.id], "collection_id": destination},
        ).status_code
        == 404
    )
    restore_cookie(client, admin_cookie)
    assert not images(client, collection_id)[0]["is_favorite"]
    assert (
        client.post(
            path + "/actions",
            headers={"X-CSRF-Token": csrf(client)},
            json={"action": "delete", "generation_ids": [first.id]},
        ).status_code
        == 200
    )
    tick(client)
    restore_cookie(client, user_cookie)
    # The copy has its own files and its own owner, so the reel letting go of the image it was
    # built from takes nothing away from the account that copied it.
    assert client.get(clone_url).status_code == 200
    with client.app.state.container.db.session_factory() as session:
        clone = session.get(Generation, clone_id)
        assert clone.owner_id == client.get("/api/auth/session").json()["user"]["id"]
        assert all(
            artifact.owner_id == clone.owner_id
            for artifact in session.scalars(
                select(Artifact).where(Artifact.generation_id == clone_id)
            )
        )
        assert session.get(Generation, first.id) is None


def test_a_reels_wall_reads_in_the_reels_fixed_order_not_in_acceptance_order(reel_client):
    """A reel's collection pages in the reel's own order, whatever order images arrived in.

    The wall is prompt slot first - the order the settings hold the slots in - and within a slot
    the reel's checkpoint order, so a checkpoint graded later slides its images in at its rank
    position inside every slot rather than dumping the newest images at the top, and paging with
    the reel's own cursor keeps reading that same order. The idle worker fills slot by slot across
    every reel in the library, so a reel's images never arrive in wall order on their own.
    """

    client, detail, _, _ = reel_client
    settings, path = configure(client, detail, slots=2)
    choices = detail["model_selectors"][0]["choices"]
    graded = [choices[0]["checkpoint_id"], choices[1]["checkpoint_id"]]

    def produce() -> None:
        """Dispatch until this reel owes no more images."""
        deadline = time.monotonic() + 120
        while time.monotonic() < deadline:
            status = client.get(path + "/status").json()
            if status["completed"] >= status["expected"]:
                return
            tick(client, quiet=True)
            for job in jobs(client):
                if job.status in ACTIVE_STATUSES:
                    finish(client, job.id)
        raise AssertionError("Demo Reel did not produce every image in time")

    def wall(rank_order):
        """The reel's wall as the gallery reads it, asserted to be slot-major in `rank_order`."""
        collection_id = reel(client, path)["collection_id"]
        items = images(client, collection_id)
        ids = {item["id"] for item in items}
        with client.app.state.container.db.session_factory() as session:
            rows = session.execute(
                select(
                    DemoReelEntry.slot_id,
                    DemoReelEntry.checkpoint_id,
                    DemoReelEntry.generation_id,
                ).where(DemoReelEntry.generation_id.in_(ids))
            ).all()
        origin = {row[2]: (row[0], row[1]) for row in rows}
        assert len(origin) == len(items)
        assert [origin[item["id"]] for item in items] == [
            (slot["id"], checkpoint_id)
            for slot in settings["slots"]
            for checkpoint_id in rank_order
        ]
        return items

    produce()
    assert [item["checkpoint_id"] for item in wall(graded)] == [
        graded[0],
        graded[1],
        graded[0],
        graded[1],
    ]

    # Grade a third checkpoint ahead of the second one: its images do not exist yet, and once
    # they do they were made last - acceptance order would put them at the very top.
    fresh = choices[2]["checkpoint_id"]
    preferences = client.get("/api/preferences").json()
    response = client.put(
        "/api/preferences",
        headers={"X-CSRF-Token": csrf(client)},
        json={
            "expected_revision": preferences["revision"],
            "checkpoint_tiers": {"A": [graded[0], fresh], "B": [graded[1]]},
        },
    )
    assert response.status_code == 200, response.text
    produce()
    items = wall([graded[0], fresh, graded[1]])
    assert [item["checkpoint_id"] for item in items] == [
        graded[0],
        fresh,
        graded[1],
        graded[0],
        fresh,
        graded[1],
    ]
    # The wall is not acceptance order: the newest image sits at its rank position inside its
    # slot, and the top of the wall is still the highest-ranked checkpoint's first-slot image.
    newest = max(items, key=lambda item: item["accepted_at"])
    assert newest["id"] != items[0]["id"]
    assert items[0]["checkpoint_id"] == graded[0]

    # Paging with the reel's own cursor keeps reading that same order across pages.
    collection_id = reel(client, path)["collection_id"]
    page_one = client.get(f"/api/generations?collection_id={collection_id}&limit=2").json()
    page_two = client.get(
        f"/api/generations?collection_id={collection_id}&limit=2&cursor={page_one['next_cursor']}"
    ).json()
    assert [item["id"] for item in [*page_one["items"], *page_two["items"]]] == [
        item["id"] for item in items[:4]
    ]


def test_invalidation_reordering_downgrade_and_upgrade(reel_client):
    client, detail, _, _ = reel_client
    settings, path = configure(client, detail, slots=2)
    tick(client, quiet=True)
    first = jobs(client)[0]
    finish(client, first.id)
    slots = copy.deepcopy(settings["slots"])
    slots[0]["title"] = "Renamed only"
    reordered = update(client, settings, slots=slots[::-1])
    assert reordered.status_code == 200
    assert client.get(f"{path}/status").json()["completed"] == 1
    slots[0]["prompt"] = "a new portrait of {subject}"
    changed = update(client, reordered.json(), slots=slots)
    assert changed.status_code == 200
    assert client.get(f"{path}/status").json()["completed"] == 0
    tick(client)
    assert not jobs(client)
    preferences = client.get("/api/preferences").json()
    tiers = preferences["checkpoint_tiers"]
    tiers["C"] = tiers.pop("A")
    assert (
        client.put(
            "/api/preferences",
            headers={"X-CSRF-Token": csrf(client)},
            json={"expected_revision": preferences["revision"], "checkpoint_tiers": tiers},
        ).status_code
        == 200
    )
    assert client.get(f"{path}/status").json()["expected"] == 2
    preferences = client.get("/api/preferences").json()
    tiers["B"] += tiers.pop("C")
    assert (
        client.put(
            "/api/preferences",
            headers={"X-CSRF-Token": csrf(client)},
            json={"expected_revision": preferences["revision"], "checkpoint_tiers": tiers},
        ).status_code
        == 200
    )
    assert client.get(f"{path}/status").json()["expected"] == 4


def test_revisions_system_account_protection_and_cross_reel_denial(reel_client):
    client, detail, _, user_cookie = reel_client
    settings, _ = configure(client, detail)
    stale = update(client, {**settings, "revision": settings["revision"] - 1})
    assert stale.status_code == 409
    assert (
        client.post(
            f"/api/admin/users/{SYSTEM_OWNER_ID}/reset-password",
            headers={"X-CSRF-Token": csrf(client)},
            json={"temporary_password": "ResetPassword123!"},
        ).status_code
        == 403
    )
    assert (
        client.delete(
            f"/api/admin/users/{SYSTEM_OWNER_ID}", headers={"X-CSRF-Token": csrf(client)}
        ).status_code
        == 403
    )
    tick(client, quiet=True)
    first = jobs(client)[0]
    finish(client, first.id)
    loras = next(
        control for control in detail["interface"]["inputs"] if control["type"] == "lora_stack"
    )["items"]
    wrong_path = f"/api/demo-reels/krea2/{loras[1]['lora_identity']}"
    # Reading an image does not depend on which reel it came from, but retiring it does: an
    # administrator acts on the reel that owns the entry, and this LoRA's reel does not.
    assert client.get(f"/api/generations/{first.id}").status_code == 200
    assert (
        client.post(
            wrong_path + "/actions",
            headers={"X-CSRF-Token": csrf(client)},
            json={"action": "regenerate", "generation_ids": [first.id]},
        ).status_code
        == 404
    )
    restore_cookie(client, user_cookie)
    assert client.get("/api/admin/demo-reels").status_code == 403
    assert (
        client.put(
            "/api/admin/demo-reels",
            headers={"X-CSRF-Token": csrf(client)},
            json={key: settings[key] for key in SETTINGS_FIELDS},
        ).status_code
        == 403
    )
    with client.app.state.container.db.session_factory() as session:
        system = session.get(User, SYSTEM_OWNER_ID)
        assert system.is_system


def test_concurrent_admission_and_durable_restart_discard_queued_attempts(reel_client):
    client, detail, _, _ = reel_client
    settings, path = configure(client, detail, slots=2)
    container = client.app.state.container
    client.portal.call(container.worker.stop)
    with container.db.session_factory() as session:
        session.get(DemoReelConfig, 1).last_activity_at = utcnow() - timedelta(seconds=301)
        session.commit()
    container.demo_reels._quiet_reset_requested = False
    with ThreadPoolExecutor(max_workers=2) as pool:
        list(pool.map(lambda _: container.demo_reels.step(), range(2)))
    assert len(jobs(client)) == 1
    first = jobs(client)[0]
    assert first.status == GenerationStatus.QUEUED
    restarted = DemoReelService(container)
    client.portal.call(restarted.recover)
    restarted.step()
    assert not jobs(client)
    assert client.get(f"{path}/status").json()["completed"] == 0
    assert client.get("/api/admin/demo-reels").json()["slots"] == settings["slots"]
    with container.db.session_factory() as session:
        assert all(row.failures == 0 for row in session.scalars(select(DemoReelEntry)))


def test_foreground_work_requires_five_new_quiet_minutes_and_pause_is_revision_checked(reel_client):
    client, detail, _, _ = reel_client
    settings, path = configure(client, detail)
    container = client.app.state.container
    container.demo_reels.foreground_requests = 1
    tick(client, quiet=True)
    assert not jobs(client)
    container.demo_reels.foreground_requests = 0
    tick(client)
    assert not jobs(client)
    headers = {"X-CSRF-Token": csrf(client)}
    paused = client.post(
        path + "/actions",
        headers=headers,
        json={"action": "pause", "revision": settings["revision"]},
    )
    assert paused.status_code == 200
    assert (
        client.post(
            path + "/actions",
            headers=headers,
            json={"action": "resume", "revision": settings["revision"]},
        ).status_code
        == 409
    )
    tick(client, quiet=True)
    assert not jobs(client)
    view = client.get(f"{path}/status").json()
    assert view["paused"] and view["status"] == "paused"
    assert (
        client.post(
            path + "/actions",
            headers=headers,
            json={"action": "resume", "revision": view["revision"]},
        ).status_code
        == 200
    )
    tick(client)
    assert not jobs(client)
    tick(client, quiet=True)
    assert len(jobs(client)) == 1


def test_polling_reads_leave_the_quiet_period_alone_and_reported_input_restarts_it(reel_client):
    client, detail, _, _ = reel_client
    _, path = configure(client, detail)
    container = client.app.state.container
    service = container.demo_reels
    headers = {"X-CSRF-Token": csrf(client)}

    def stamp():
        with container.db.session_factory() as session:
            return session.get(DemoReelConfig, 1).last_activity_at

    # The interface polls several of these every second, and reading cannot extend the quiet
    # period: only the browser's report of real input, or work that holds the GPU, can.
    quiet = stamp()
    for _ in range(3):
        assert client.get("/api/preferences").status_code == 200
        assert client.get("/api/generation-activity").status_code == 200
        assert client.get(f"{path}/status").status_code == 200
    assert stamp() == quiet

    tick(client, quiet=True)
    assert len(jobs(client)) == 1

    assert client.post("/api/activity", headers=headers).status_code == 204
    assert stamp() > quiet
    service.step()
    assert len(jobs(client)) == 1


def test_generate_now_starts_immediately_and_work_returns_the_reel_to_its_timer(reel_client):
    client, detail, _, _ = reel_client
    _, path = configure(client, detail)
    container = client.app.state.container
    client.portal.call(container.worker.stop)
    headers = {"X-CSRF-Token": csrf(client)}

    # Freshly configured, the quiet period is still running, so nothing is produced yet.
    tick(client)
    assert not jobs(client)
    view = client.get(f"{path}/status").json()
    assert not view["on_demand"]
    assert view["idle_remaining_seconds"] > 0

    # "Generate now" starts the worker without waiting the quiet period out.
    result = client.post(
        path + "/actions",
        headers=headers,
        json={"action": "generate_now", "revision": view["revision"]},
    )
    assert result.status_code == 200, result.text
    tick(client)
    assert len(jobs(client)) == 1
    view = client.get(f"{path}/status").json()
    assert view["on_demand"]
    # While the request stands the countdown has nothing to count: the wait was skipped.
    assert view["idle_remaining_seconds"] is None

    # Real work in the application -- even as small as creating a folder -- retires the
    # in-flight attempt and hands the reel back to its automatic routine.
    assert (
        client.post("/api/collections", headers=headers, json={"name": "Work"}).status_code == 201
    )
    view = client.get(f"{path}/status").json()
    assert not view["on_demand"]
    tick(client)
    # The retired attempt is cleaned up, and the timer runs again: nothing new until a full
    # quiet period has passed since the work.
    assert not jobs(client)
    tick(client, quiet=True)
    assert len(jobs(client)) == 1


def test_reported_input_does_not_interrupt_generating_now(reel_client):
    client, detail, _, _ = reel_client
    _, path = configure(client, detail)
    container = client.app.state.container
    client.portal.call(container.worker.stop)
    headers = {"X-CSRF-Token": csrf(client)}

    def stamp():
        with container.db.session_factory() as session:
            return session.get(DemoReelConfig, 1).last_activity_at

    assert (
        client.post(
            path + "/actions",
            headers=headers,
            json={
                "action": "generate_now",
                "revision": client.get(f"{path}/status").json()["revision"],
            },
        ).status_code
        == 200
    )
    tick(client)
    assert len(jobs(client)) == 1
    before = stamp()

    # A mere report of input refreshes the durable timer, but the appliance was told to keep
    # making images while the user is around: the attempt continues and the override stays,
    # so the user can watch the image arrive without holding the mouse perfectly still.
    assert client.post("/api/activity", headers=headers).status_code == 204
    assert stamp() > before
    view = client.get(f"{path}/status").json()
    assert view["on_demand"]
    job = jobs(client)[0]
    assert job.status in ACTIVE_STATUSES
    tick(client)
    assert len(jobs(client)) == 1
    assert jobs(client)[0].id == job.id

    # The same report outside "generate now" still preempts, exactly as it always has. The
    # retired attempt is terminal and cleaned up, so the quiet period produces one fresh job.
    assert (
        client.post(
            path + "/actions",
            headers=headers,
            json={"action": "back_to_auto", "revision": view["revision"]},
        ).status_code
        == 200
    )
    tick(client, quiet=True)
    assert len(jobs(client)) == 1
    second = jobs(client)[0]
    assert second.id != job.id
    reported = stamp()
    assert client.post("/api/activity", headers=headers).status_code == 204
    assert stamp() > reported
    with container.db.session_factory() as session:
        retired = session.get(Generation, second.id)
        assert retired.status in {
            GenerationStatus.CANCELLED_WITHOUT_ARTIFACTS,
            GenerationStatus.CANCEL_REQUESTED,
        }


def test_back_to_auto_hands_the_reel_back_to_the_timer(reel_client):
    client, detail, _, _ = reel_client
    _, path = configure(client, detail)
    container = client.app.state.container
    client.portal.call(container.worker.stop)
    headers = {"X-CSRF-Token": csrf(client)}

    assert (
        client.post(
            path + "/actions",
            headers=headers,
            json={
                "action": "generate_now",
                "revision": client.get(f"{path}/status").json()["revision"],
            },
        ).status_code
        == 200
    )
    tick(client)
    assert len(jobs(client)) == 1

    view = client.get(f"{path}/status").json()
    result = client.post(
        path + "/actions",
        headers=headers,
        json={"action": "back_to_auto", "revision": view["revision"]},
    )
    assert result.status_code == 200, result.text
    view = client.get(f"{path}/status").json()
    assert not view["on_demand"]
    # The click retired the in-progress attempt like any other admin act and reset the
    # quiet period, so the countdown is meaningful again and starts from the full wait.
    assert view["idle_remaining_seconds"] > 0

    tick(client)
    assert not jobs(client)
    tick(client, quiet=True)
    assert len(jobs(client)) == 1


def test_generate_now_is_revision_checked_and_resumes_a_paused_reel(reel_client):
    client, detail, _, _ = reel_client
    settings, path = configure(client, detail)
    container = client.app.state.container
    client.portal.call(container.worker.stop)
    headers = {"X-CSRF-Token": csrf(client)}

    # Paused: the worker is off and the countdown means nothing while the pause holds.
    assert (
        client.post(
            path + "/actions",
            headers=headers,
            json={"action": "pause", "revision": settings["revision"]},
        ).status_code
        == 200
    )
    view = client.get(f"{path}/status").json()
    assert view["paused"] and not view["on_demand"]
    assert view["idle_remaining_seconds"] is None
    tick(client, quiet=True)
    assert not jobs(client)

    # "Generate now" is one intent: a paused worker resumes and starts at once.
    result = client.post(
        path + "/actions",
        headers=headers,
        json={"action": "generate_now", "revision": view["revision"]},
    )
    assert result.status_code == 200, result.text
    view = client.get(f"{path}/status").json()
    assert not view["paused"] and view["on_demand"]
    tick(client)
    assert len(jobs(client)) == 1

    # A stale revision cannot flip the switch from a tab that never reloaded.
    assert (
        client.post(
            path + "/actions",
            headers=headers,
            json={"action": "back_to_auto", "revision": view["revision"] - 1},
        ).status_code
        == 409
    )


def test_the_on_demand_request_belongs_to_the_reel_not_to_the_settings(reel_client):
    client, detail, _, _ = reel_client
    settings, path = configure(client, detail)
    # The shared document describes what every reel has in common. "Generate now" is not one of
    # those things -- it is a request about one collection -- so it is not in the document at all,
    # and saving the document cannot set it.
    assert "generate_now" not in settings
    assert "on_demand" not in settings

    # The request travels the reel's own route and the reel's own status reports it.
    assert (
        client.post(
            path + "/actions",
            headers={"X-CSRF-Token": csrf(client)},
            json={"action": "generate_now", "revision": settings["revision"]},
        ).status_code
        == 200
    )
    view = client.get(f"{path}/status").json()
    assert view["on_demand"] and view["idle_remaining_seconds"] is None
    # The other reel in the library is unaffected: one collection asking says nothing about
    # another, which is the whole difference from the appliance-wide flag this replaced.
    other = next(
        (
            entry
            for entry in client.get("/api/demo-reels").json()
            if entry["lora_identity"] != path.rsplit("/", 1)[1]
        ),
        None,
    )
    assert other is not None
    other_view = client.get(
        f"/api/demo-reels/{other['library_key']}/{other['lora_identity']}/status"
    ).json()
    assert not other_view["on_demand"]

    # An act bumps the revision, and a settings save from before it conflicts rather than
    # clobbering what somebody else just changed.
    assert (
        client.post(
            path + "/actions",
            headers={"X-CSRF-Token": csrf(client)},
            json={"action": "back_to_auto", "revision": view["revision"]},
        ).status_code
        == 200
    )
    stale = update(client, client.get("/api/admin/demo-reels").json())
    assert stale.status_code == 200, stale.text
    assert not client.get(f"{path}/status").json()["on_demand"]


def test_generate_now_survives_a_restart(reel_client):
    client, detail, _, _ = reel_client
    settings, path = configure(client, detail)
    container = client.app.state.container
    client.portal.call(container.worker.stop)

    assert (
        client.post(
            f"{path}/actions",
            headers={"X-CSRF-Token": csrf(client)},
            json={"action": "generate_now", "revision": settings["revision"]},
        ).status_code
        == 200
    )
    tick(client)
    first = jobs(client)[0]
    assert len(jobs(client)) == 1

    # A restart discards the unfinished attempt like any other, but the decision to generate
    # now is durable: it survives, and the worker picks the slot up again at once.
    restarted = DemoReelService(container)
    client.portal.call(restarted.recover)
    with container.db.session_factory() as session:
        reel = session.scalar(select(DemoReel))
        assert reel is not None and reel.on_demand
    restarted.step()
    jobs_after = jobs(client)
    assert len(jobs_after) == 1
    assert jobs_after[0].id != first.id


def test_an_on_demand_reel_is_generated_ahead_of_the_others(reel_client):
    """Asking one collection for its images now puts that collection first.

    The appliance-wide flag this replaced only skipped the quiet period, so pressing it on any
    reel left the worker to fill whichever reel the global order happened to reach first — which
    could be another LoRA's. The request now belongs to the collection it was made on.
    """

    client, detail, _, _ = reel_client
    _, path = configure(client, detail)
    headers = {"X-CSRF-Token": csrf(client)}

    # Beta is the library's second LoRA, so the appliance's own order puts Alpha's images first.
    # Asking for Beta is the only thing that changes that.
    beta = next(entry for entry in client.get("/api/demo-reels").json() if entry["label"] == "Beta")
    beta_path = f"/api/demo-reels/{beta['library_key']}/{beta['lora_identity']}"
    assert (
        client.post(
            f"{beta_path}/actions",
            headers=headers,
            json={
                "action": "generate_now",
                "revision": client.get(f"{path}/status").json()["revision"],
            },
        ).status_code
        == 200
    )

    # No quiet tick: the request replaces the wait on its own, and it replaces it for this reel.
    tick(client)
    first = jobs(client)[-1]
    assert "Beta" in first.final_prompt
    finish(client, first.id)
    tick(client)
    assert "Beta" in jobs(client)[-1].final_prompt


def test_an_on_demand_request_ends_when_the_collection_is_complete(reel_client):
    """The appliance hands itself back to the timer once the collection is finished.

    A request that stayed set would keep skipping the quiet period forever, so completing the
    reel it was made for is what retires it.
    """

    client, detail, _, _ = reel_client
    _, path = configure(client, detail)

    assert (
        client.post(
            f"{path}/actions",
            headers={"X-CSRF-Token": csrf(client)},
            json={
                "action": "generate_now",
                "revision": client.get(f"{path}/status").json()["revision"],
            },
        ).status_code
        == 200
    )
    # Complete the collection first, by the ordinary route: two graded checkpoints, one slot.
    # Each `finish` reports activity, and real work ends an on-demand request like any other, so
    # the request is made again afterwards -- which is the situation under test.
    for _ in range(2):
        tick(client, quiet=True)
        finish(client, jobs(client)[-1].id)
    view = client.get(f"{path}/status").json()
    assert view["completed"] == view["expected"] == 2
    assert not view["on_demand"]

    # A request made for a collection that is already complete has nothing to dispatch to.
    assert (
        client.post(
            f"{path}/actions",
            headers={"X-CSRF-Token": csrf(client)},
            json={"action": "generate_now", "revision": view["revision"]},
        ).status_code
        == 200
    )
    assert client.get(f"{path}/status").json()["on_demand"]

    # The worker's next look is what retires it, rather than it standing forever and skipping the
    # quiet period for a collection that owes nothing.
    tick(client)
    view = client.get(f"{path}/status").json()
    assert not view["on_demand"]
    # With nothing left to make and no request standing, the quiet period is what waits again.
    assert view["idle_remaining_seconds"] > 0


def test_three_failures_have_persisted_backoff_then_allow_other_work_and_manual_retry(reel_client):
    client, detail, _, _ = reel_client
    _, path = configure(client, detail)
    container = client.app.state.container
    client.portal.call(container.worker.stop)
    entry_id = None
    for failures in range(1, 4):
        tick(client, quiet=True)
        job = jobs(client)[0]
        with container.db.session_factory() as session:
            entry = session.scalar(
                select(DemoReelEntry).where(DemoReelEntry.generation_id == job.id)
            )
            entry_id = entry.id
            session.get(Generation, job.id).status = GenerationStatus.FAILED_WITHOUT_ARTIFACTS
            session.commit()
        client.portal.call(container.demo_reels.activity)
        tick(client)
        with container.db.session_factory() as session:
            entry = session.get(DemoReelEntry, entry_id)
            assert entry.failures == failures
            assert entry.next_retry_at is not None
            entry.next_retry_at = utcnow() - timedelta(seconds=1)
            session.commit()
    with container.db.session_factory() as session:
        assert session.get(DemoReelEntry, entry_id).state == "failed"
    tick(client, quiet=True)
    assert jobs(client)[0].checkpoint_id != job.checkpoint_id
    assert (
        client.post(
            path + "/actions", headers={"X-CSRF-Token": csrf(client)}, json={"action": "retry"}
        ).status_code
        == 200
    )
    with container.db.session_factory() as session:
        assert session.get(DemoReelEntry, entry_id).failures == 0


def test_compatible_catalog_metadata_preserves_images_but_render_changes_require_recipe_review(
    reel_client,
):
    client, detail, _, _ = reel_client
    settings, path = configure(client, detail)
    tick(client, quiet=True)
    first = jobs(client)[0]
    finish(client, first.id)
    from app.models import WorkflowProfile

    with client.app.state.container.db.session_factory() as session:
        profile = session.get(WorkflowProfile, first.workflow_profile_id)
        graph = copy.deepcopy(profile.source_api_json)
        graph["99"]["_meta"] = {"title": "A harmless new caption"}
        graph["99"]["inputs"].update(
            label="Updated LoRA caption", description="New guidance", group="Models", order=42
        )
        graph["201"]["inputs"]["description"] = "A revised final-image description"
        profile.source_api_json = graph
        session.commit()
    assert client.get(f"{path}/status").json()["completed"] == 1
    with client.app.state.container.db.session_factory() as session:
        profile = session.get(WorkflowProfile, first.workflow_profile_id)
        graph = copy.deepcopy(profile.source_api_json)
        graph["99"]["inputs"]["changed_render_behavior"] = True
        profile.source_api_json = graph
        session.commit()
    view = client.get(f"{path}/status").json()
    assert view["completed"] == 0
    assert any("Rendering workflow changed" in (entry["error"] or "") for entry in view["entries"])
    # An explicit recipe save accepts the changed rendering graph.
    saved = update(client, settings)
    assert saved.status_code == 200, saved.text
    assert all(
        entry["state"] == "missing" for entry in client.get(f"{path}/status").json()["entries"]
    )


def test_a_copy_that_fails_halfway_leaves_the_reel_and_both_galleries_alone(
    reel_client, monkeypatch
):
    client, detail, _, user_cookie = reel_client
    _, path = configure(client, detail)
    tick(client, quiet=True)
    first = jobs(client)[0]
    finish(client, first.id)
    original = GalleryService._copy_generation

    def fail_after_copy(*args, **kwargs):
        original(*args, **kwargs)
        raise OSError("simulated destination failure")

    monkeypatch.setattr(GalleryService, "_copy_generation", fail_after_copy)
    restore_cookie(client, user_cookie)
    with pytest.raises(OSError, match="destination failure"):
        client.post(
            "/api/gallery/transfer",
            headers={"X-CSRF-Token": csrf(client)},
            json={"operation": "copy", "generation_ids": [first.id], "collection_id": None},
        )
    # The copy is one act or none: the reel still has the image it was copied from, the account
    # has no half-written clone, and the files the clone had reached are gone with it.
    assert client.get(f"{path}/status").json()["completed"] == 1
    assert client.get("/api/generations").json()["items"] == []
    with client.app.state.container.db.session_factory() as session:
        assert len(list(session.scalars(select(Generation)))) == 1


def test_strength_and_resolution_invalidation_and_a_kept_copy_survives(reel_client):
    client, detail, _, _ = reel_client
    settings, path = configure(client, detail)
    tick(client, quiet=True)
    first = jobs(client)[0]
    finish(client, first.id)
    with client.app.state.container.db.session_factory() as session:
        signatures = {entry.id: entry.signature for entry in session.scalars(select(DemoReelEntry))}
    identity = path.rsplit("/", 1)[1]
    saved = update(client, settings, strengths={"krea2": {identity: 0.5}})
    assert saved.status_code == 200
    assert client.get(f"{path}/status").json()["completed"] == 0
    with client.app.state.container.db.session_factory() as session:
        changed = [
            entry
            for entry in session.scalars(select(DemoReelEntry))
            if signatures[entry.id] != entry.signature
        ]
        assert len(changed) == 2  # Only the target LoRA's A and B combinations.
    tick(client, quiet=True)
    replacement = jobs(client)[-1]
    assert replacement.effective_controls_json["loras"][0]["strength"] == 0.5
    finish(client, replacement.id)
    # Keeping a reel image is a copy, not a move: the reel goes on showing the image it made,
    # and the copy belongs to the account that asked for it.
    folder = client.post(
        "/api/collections", headers={"X-CSRF-Token": csrf(client)}, json={"name": "Worth keeping"}
    )
    assert folder.status_code == 201, folder.text
    copied = client.post(
        "/api/gallery/transfer",
        headers={"X-CSRF-Token": csrf(client)},
        json={
            "operation": "copy",
            "generation_ids": [replacement.id],
            "collection_id": folder.json()["id"],
        },
    )
    assert copied.status_code == 200, copied.text
    kept = copied.json()["generation_ids"][0]
    assert client.get(f"{path}/status").json()["completed"] == 1
    # Retiring an image from the reel is the reel's own act, and it is the reel that then wants
    # another picture in the slot it emptied. The copy it had fed keeps its own files.
    assert (
        client.post(
            path + "/actions",
            headers={"X-CSRF-Token": csrf(client)},
            json={"action": "delete", "generation_ids": [replacement.id]},
        ).status_code
        == 200
    )
    assert client.get(f"{path}/status").json()["completed"] == 0
    tick(client)
    assert client.get(f"/api/generations/{kept}").status_code == 200
    settings = saved.json()
    slots = copy.deepcopy(settings["slots"])
    slots[0]["resolutions"] = {"krea2": {"width": 512, "height": 512}}
    resized = update(client, settings, slots=slots)
    assert resized.status_code == 200, resized.text
    slots[0]["resolutions"] = {"krea2": {"seed": 1}}
    assert update(client, resized.json(), slots=slots).status_code == 422


def test_shared_download_and_prompt_rerun_create_personal_work_without_changing_reel(reel_client):
    client, detail, _, user_cookie = reel_client
    _, path = configure(client, detail)
    tick(client, quiet=True)
    first = jobs(client)[0]
    finish(client, first.id)
    restore_cookie(client, user_cookie)
    headers = {
        "X-CSRF-Token": csrf(client),
        "X-CIF-Generation-Protocol": "3",
        "Idempotency-Key": str(uuid4()),
    }
    selection = {"generation_ids": [first.id]}
    archive = client.post("/api/gallery/download", headers=headers, json=selection)
    assert archive.status_code == 200, archive.text
    assert archive.content.startswith(b"PK")
    preview = client.post(path + "/prompt-rerun/preview", headers=headers, json=selection)
    assert preview.status_code == 200 and preview.json()["prompt_count"] == 1
    parameters = {
        control["id"]: control.get("default")
        for control in detail["interface"]["inputs"]
        if control["type"] != "seed" and control.get("semantic_role") != "positive_prompt"
    }
    payload = {
        **selection,
        "folder_name": "Personal reel re-run",
        "source_key": detail["source_key"],
        "revision": detail["revision"],
        "parameters": parameters,
        "demo_reel": {"library_key": "krea2", "lora_identity": path.rsplit("/", 1)[1]},
    }
    rerun = client.post("/api/gallery/prompt-rerun", headers=headers, json=payload)
    assert rerun.status_code == 201, rerun.text
    assert len(rerun.json()["items"]) == 1
    assert client.get(f"{path}/status").json()["completed"] == 1
    item = rerun.json()["items"][0]["generation"]
    assert client.get(f"/api/generations/{item['id']}").status_code == 200


def reel_stack(detail) -> list[dict]:
    control = next(item for item in detail["interface"]["inputs"] if item["type"] == "lora_stack")
    return control["items"]


def switch(client, identity, *, enabled, cookie=None):
    """An administrator takes one LoRA out of the Demo Reel, or puts it back."""

    if cookie is not None:
        restore_cookie(client, cookie)
    return client.put(
        f"/api/admin/lora-library/krea2/demo-reel/{identity}",
        headers={"X-CSRF-Token": csrf(client)},
        json={"enabled": enabled},
    )


def test_disabling_a_lora_erases_its_images_and_leaves_the_reel_to_the_others(reel_client):
    client, detail, _, _ = reel_client
    items = reel_stack(detail)
    _, path = configure(client, detail, slots=2)
    identity = path.rsplit("/", 1)[1]
    tick(client, quiet=True)
    produced = jobs(client)[0]
    finish(client, produced.id)
    container = client.app.state.container
    with container.db.session_factory() as session:
        files = [
            stored
            for artifact in session.scalars(
                select(Artifact).where(Artifact.generation_id == produced.id)
            )
            for stored in (artifact.storage_path, artifact.thumbnail_path)
            if stored
        ]
    assert files and client.get(f"{path}/status").json()["completed"] == 1

    answer = switch(client, identity, enabled=False)
    assert answer.status_code == 200, answer.text
    assert answer.json() == {
        "library_key": "krea2",
        "lora_identity": identity,
        "demo_reel_enabled": False,
        "images_removed": 1,
        "changed": True,
    }

    # Erased, not hidden: no card, no work, and no file on disk.
    view = client.get(f"{path}/status").json()
    assert view["status"] == "off" and view["demo_reel_enabled"] is False
    assert (view["entries"], view["expected"], view["completed"]) == ([], 0, 0)
    with container.db.session_factory() as session:
        assert session.get(Generation, produced.id) is None
    assert not any((container.assets.data_dir / stored).is_file() for stored in files)

    # The LoRA gallery is told, so its menu can offer to put the LoRA back.
    excluded = {
        item["id"]: item["demo_reel_enabled"]
        for item in client.get("/api/admin/lora-library").json()["libraries"][0]["items"]
    }
    assert excluded[items[0]["id"]] is False and excluded[items[1]["id"]] is True
    assert client.get("/api/admin/demo-reels").json()["disabled_reels"] == 1

    # Generation continues for everybody else and never enables the disabled LoRA again.
    for _ in range(3):
        tick(client, quiet=True)
        finish(client, jobs(client)[-1].id)
    assert client.get(f"{path}/status").json()["entries"] == []
    assert jobs(client)
    assert all(
        any(
            entry["id"] == items[0]["id"] and entry["strength"] == 0
            for entry in job.effective_controls_json["loras"]
        )
        for job in jobs(client)
    )
    settings = client.get("/api/admin/demo-reels").json()
    assert settings["progress"]["completed"] > 0 and settings["disabled_reels"] == 1


def test_rejoining_the_demo_reel_starts_the_lora_over(reel_client):
    client, detail, _, _ = reel_client
    _, path = configure(client, detail)
    identity = path.rsplit("/", 1)[1]
    tick(client, quiet=True)
    finish(client, jobs(client)[0].id)
    assert client.get(f"{path}/status").json()["completed"] == 1

    assert switch(client, identity, enabled=False).status_code == 200
    assert switch(client, identity, enabled=True).json()["demo_reel_enabled"] is True

    # Nothing is restored: the reel has the same work to do it had before.
    view = client.get(f"{path}/status").json()
    assert view["demo_reel_enabled"] is True and view["completed"] == 0 and view["expected"] == 2
    assert {entry["state"] for entry in view["entries"]} == {"missing"}
    tick(client, quiet=True)
    finish(client, jobs(client)[-1].id)
    assert client.get(f"{path}/status").json()["completed"] == 1


def test_only_an_administrator_may_switch_a_loras_demo_reel(reel_client):
    client, detail, admin_cookie, user_cookie = reel_client
    _, path = configure(client, detail)
    identity = path.rsplit("/", 1)[1]
    url = f"/api/admin/lora-library/krea2/demo-reel/{identity}"

    assert switch(client, identity, enabled=False, cookie=user_cookie).status_code == 403
    restore_cookie(client, admin_cookie)
    assert client.put(url, json={"enabled": False}).status_code == 403
    assert (
        client.put(
            "/api/admin/lora-library/krea2/demo-reel/lr1_missing",
            headers={"X-CSRF-Token": csrf(client)},
            json={"enabled": False},
        ).status_code
        == 404
    )
    assert (
        client.put(
            f"/api/admin/lora-library/notebook/demo-reel/{identity}",
            headers={"X-CSRF-Token": csrf(client)},
            json={"enabled": False},
        ).status_code
        == 404
    )

    assert switch(client, identity, enabled=False).json()["changed"] is True
    again = switch(client, identity, enabled=False)
    assert again.status_code == 200 and again.json()["changed"] is False
    assert client.get(f"{path}/status").json()["status"] == "off"


def test_the_first_slot_of_every_lora_is_filled_before_the_next_slot(reel_client):
    """The idle loop works prompt slot by prompt slot, not LoRA by LoRA.

    A LoRA's picture in the library is one of its first slot's images, so the whole library
    should be showing pictures long before any single reel has finished.
    """

    client, detail, _, _ = reel_client
    _, path = configure(client, detail, slots=2)
    # The fixture grades the first two checkpoints A and B, and only graded checkpoints are
    # generated, in that rank order.
    graded = [choice["checkpoint_id"] for choice in detail["model_selectors"][0]["choices"][:2]]
    attempts: list[tuple[str, str]] = []
    for _ in range(8):
        tick(client, quiet=True)
        latest = jobs(client)[-1]
        attempts.append((latest.final_prompt, latest.checkpoint_id))
        finish(client, latest.id)

    assert attempts == [
        (f"portrait {slot} of {lora}", checkpoint)
        for slot in range(2)
        for lora in ("Alpha", "Beta")
        for checkpoint in graded
    ]
    view = client.get(f"{path}/status").json()
    assert view["completed"] == view["expected"] == 4


def developed(client) -> set[str]:
    """The checkpoints the reel is being asked for, read from the entries it holds."""

    with client.app.state.container.db.session_factory() as session:
        return {str(entry.checkpoint_id) for entry in session.scalars(select(DemoReelEntry))}


def rows(client) -> list[dict]:
    return client.get("/api/admin/demo-reels").json()["thumbnail_checkpoint_choices"]


def test_a_chosen_checkpoint_list_develops_only_those_checkpoints(reel_client):
    """Which checkpoints are developed is a choice; which ones qualify stays a grade.

    The list narrows the graded checkpoints and never widens them: a checkpoint nobody ranks A or
    B cannot be developed by naming it, while the automatic setting holds no list at all, so a
    checkpoint graded next week joins on its own.
    """

    client, detail, _, _ = reel_client
    settings, _ = configure(client, detail)
    choices = detail["model_selectors"][0]["choices"]
    graded = [choice["checkpoint_id"] for choice in choices[:2]]
    ungraded = choices[2]["checkpoint_id"]

    automatic = client.get("/api/admin/demo-reels").json()
    assert automatic["qualifying_checkpoint_ids"] is None
    assert [row["id"] for row in automatic["thumbnail_checkpoint_choices"]] == graded
    assert [row["developing"] for row in automatic["thumbnail_checkpoint_choices"]] == [True, True]
    # What a settings row has to say beside its tick: the grade, the family, and why a tick may
    # still be producing nothing.
    assert [row["tier"] for row in automatic["thumbnail_checkpoint_choices"]] == ["A", "B"]
    assert all(row["library_key"] == "krea2" for row in automatic["thumbnail_checkpoint_choices"])
    assert all(row["note"] is None and row["images"] == 0 for row in rows(client))
    assert developed(client) == set(graded)

    saved = update(client, settings, qualifying_checkpoint_ids=[graded[1]])
    assert saved.status_code == 200, saved.text
    assert saved.json()["qualifying_checkpoint_ids"] == [graded[1]]
    assert [row["developing"] for row in saved.json()["thumbnail_checkpoint_choices"]] == [
        False,
        True,
    ]
    assert developed(client) == {graded[1]}
    tick(client, quiet=True)
    assert {job.checkpoint_id for job in jobs(client)} == {graded[1]}

    # A checkpoint outside the grades is refused rather than stored waiting for a grade it may
    # never earn, and it is not even offered — the list is a narrowing of the graded set.
    assert ungraded not in {row["id"] for row in rows(client)}
    rejected = update(client, saved.json(), qualifying_checkpoint_ids=[graded[0], ungraded])
    assert rejected.status_code == 422
    assert rejected.json()["error"]["code"] == "demo_reel_checkpoints_invalid"
    assert developed(client) == {graded[1]}

    # Duplicates collapse, and automatic returns as a NULL rather than as a list of everything
    # graded at the moment the button was pressed.
    doubled = update(client, saved.json(), qualifying_checkpoint_ids=[graded[1], graded[1]])
    assert doubled.json()["qualifying_checkpoint_ids"] == [graded[1]]
    restored = update(client, doubled.json(), qualifying_checkpoint_ids=None)
    assert restored.json()["qualifying_checkpoint_ids"] is None
    assert developed(client) == set(graded)


def test_leaving_a_checkpoint_out_removes_the_images_it_had_made(reel_client):
    """A checkpoint left out of the list stops being part of the shared gallery.

    This is the one destructive thing these settings do, and it is the rule an administrator
    already knows from switching a model family or a single LoRA off: the images leave every
    account's reel, their files go with them, and nothing is generated to replace them.
    """

    client, detail, _, _ = reel_client
    settings, path = configure(client, detail)
    tick(client, quiet=True)
    kept = jobs(client)[0]
    finish(client, kept.id)
    tick(client, quiet=True)
    dropped = jobs(client)[-1]
    assert dropped.checkpoint_id != kept.checkpoint_id
    finish(client, dropped.id)
    assert client.get(f"{path}/status").json()["completed"] == 2

    saved = update(client, settings, qualifying_checkpoint_ids=[kept.checkpoint_id])
    assert saved.status_code == 200, saved.text
    assert developed(client) == {kept.checkpoint_id}
    view = client.get(f"{path}/status").json()
    assert [entry["checkpoint_id"] for entry in view["entries"] if entry["generation_id"]] == [
        kept.checkpoint_id
    ]
    assert view["completed"] == view["expected"] == 1
    assert rows(client)[0]["images"] == 1
    with client.app.state.container.db.session_factory() as session:
        assert session.get(Generation, dropped.id).pending_delete is True
    client.app.state.container.demo_reels.cleanup()
    with client.app.state.container.db.session_factory() as session:
        assert session.get(Generation, dropped.id) is None


def test_an_empty_checkpoint_list_develops_nothing(reel_client):
    """An empty list is a decision, not a form that forgot to send anything.

    Nothing is generated and the shared gallery is empty until a checkpoint is put back on the
    list, which is what clearing it says; the automatic state stays one button away.
    """

    client, detail, _, _ = reel_client
    settings, path = configure(client, detail)
    saved = update(client, settings, qualifying_checkpoint_ids=[])
    assert saved.status_code == 200, saved.text
    assert saved.json()["qualifying_checkpoint_ids"] == []
    assert developed(client) == set()
    assert [row["developing"] for row in rows(client)] == [False, False]
    assert client.get(f"{path}/status").json()["expected"] == 0
    tick(client, quiet=True)
    assert not [job for job in jobs(client) if job.status == GenerationStatus.QUEUED]


def test_a_reel_is_browsed_with_the_gallery_s_own_doors(reel_client):
    """Every layout a reel can be browsed with reads the reel's rows through its own query.

    None of these doors is reel code: the whole-view selection, the By-checkpoint sections, and
    the grouped runs each had to learn that the rows in front of them belong to the system
    account, and each of them decides separately which half of what it reads is the viewer's own.
    """

    client, detail, admin_cookie, user_cookie = reel_client
    _, path = configure(client, detail)
    tick(client, quiet=True)
    finish(client, jobs(client)[0].id)
    tick(client, quiet=True)
    finish(client, jobs(client)[-1].id)
    collection_id = reel(client, path)["collection_id"]
    items = client.get(f"/api/gallery/items?collection_id={collection_id}")
    assert items.status_code == 200, items.text
    # A reel has no subfolders, so a whole-view selection is exactly the images it holds.
    # The whole-view door answers with the same set the paged door walks, in its own order.
    assert sorted(item["id"] for item in items.json()["generations"]) == sorted(
        item["id"] for item in images(client, collection_id)
    )
    assert items.json()["collection_ids"] == []
    checkpoints = client.get(f"/api/gallery/checkpoints?collection_id={collection_id}")
    assert checkpoints.status_code == 200, checkpoints.text
    assert sorted(item["generation_count"] for item in checkpoints.json()) == [1, 1]
    grouped = client.get(
        f"/api/gallery/prompt-groups/{images(client, collection_id)[0]['id']}/members"
        f"?collection_id={collection_id}"
    )
    assert grouped.status_code == 200, grouped.text
    # Both images came from one slot's prompt, so the grouped layout finds one run of two.
    assert len(grouped.json()["items"]) == 2
    # Filters are the looking account's own: the same reel is filtered by the ranks that account
    # graded and the images that account favorited, and its choices are invisible to the other.
    restore_cookie(client, user_cookie)
    headers = {"X-CSRF-Token": csrf(client)}
    # The account looking at the reel has graded nothing, so hiding rank B hides none of these
    # images for them; the account that graded these checkpoints hides its own rank B.
    assert len(images(client, collection_id, excluded_checkpoint_ranks="B")) == 2
    assert images(client, collection_id, favorites_only="true") == []
    favorite = images(client, collection_id)[0]["id"]
    assert client.put(f"/api/generations/{favorite}/favorite", headers=headers).status_code == 200
    assert [item["id"] for item in images(client, collection_id, favorites_only="true")] == [
        favorite
    ]
    restore_cookie(client, admin_cookie)
    assert images(client, collection_id, favorites_only="true") == []
    assert len(images(client, collection_id, excluded_checkpoint_ranks="B")) == 1


def test_somebody_elses_image_is_not_yours_to_destroy(reel_client):
    client, detail, _, user_cookie = reel_client
    _, path = configure(client, detail)
    tick(client, quiet=True)
    first = jobs(client)[0]
    finish(client, first.id)
    restore_cookie(client, user_cookie)
    headers = {"X-CSRF-Token": csrf(client)}
    # Reading a reel is shared; emptying it is not. The personal doors that would take an image
    # away do not find one that belongs to the system account, and the door that can is behind
    # the administrator gate.
    assert (
        client.post(
            "/api/gallery/delete", headers=headers, json={"generation_ids": [first.id]}
        ).status_code
        == 404
    )
    assert (
        client.post(
            f"/api/generations/{first.id}/move", headers=headers, json={"collection_id": None}
        ).status_code
        == 404
    )
    assert (
        client.post(
            path + "/actions",
            headers=headers,
            json={"action": "pause", "revision": 0},
        ).status_code
        == 403
    )
    assert client.get(f"{path}/status").json()["completed"] == 1


def test_one_selection_empties_a_reel_and_the_idle_loop_fills_it_again(reel_client):
    client, detail, _, _ = reel_client
    _, path = configure(client, detail)
    identity = path.rsplit("/", 1)[1]

    def reel_entries():
        with client.app.state.container.db.session_factory() as session:
            return list(
                session.scalars(
                    select(DemoReelEntry)
                    .join(DemoReel, DemoReel.id == DemoReelEntry.reel_id)
                    .where(DemoReel.library_key == "krea2", DemoReel.lora_identity == identity)
                    .order_by(DemoReelEntry.display_order)
                )
            )

    # The graded fixture develops one slot across two checkpoints, so this reel holds two
    # entries. Fill them the way the idle loop does — one accepted attempt per pass, finished
    # before the next — without assuming which LoRA the loop reaches first.
    tick(client, quiet=True)
    for _ in range(6):
        entries = reel_entries()
        if entries and all(entry.state == "ready" for entry in entries):
            break
        tick(client, quiet=True)
        finish(client, jobs(client)[-1].id)
    entries = reel_entries()
    assert [entry.state for entry in entries] == ["ready", "ready"]
    ids = [entry.generation_id for entry in entries]
    view = client.get(f"{path}/status").json()
    assert view["completed"] == view["expected"] == 2
    # One selection is one act. The personal door still would not find either image, because
    # emptying what everybody is reading is not a personal act; the reel's own door takes the
    # whole selection at once.
    assert (
        client.post(
            "/api/gallery/delete",
            headers={"X-CSRF-Token": csrf(client)},
            json={"generation_ids": ids},
        ).status_code
        == 404
    )
    result = client.post(
        path + "/actions",
        headers={"X-CSRF-Token": csrf(client)},
        json={"action": "delete", "generation_ids": ids},
    )
    assert result.status_code == 200, result.text
    view = client.get(f"{path}/status").json()
    assert view["completed"] == 0
    assert [entry["state"] for entry in view["entries"]] == ["missing", "missing"]
    assert all(entry["generation_id"] is None for entry in view["entries"])
    # The emptied slots ask the idle loop for fresh random replacements, one per pass, and the
    # pictures it made are new rows: the retired ones are cleaned up like any other.
    tick(client, quiet=True)
    replacement = jobs(client)[-1]
    finish(client, replacement.id)
    tick(client, quiet=True)
    second_replacement = jobs(client)[-1]
    finish(client, second_replacement.id)
    view = client.get(f"{path}/status").json()
    assert view["completed"] == view["expected"] == 2
    assert all(entry["generation_id"] for entry in view["entries"])
    assert {entry["generation_id"] for entry in view["entries"]}.isdisjoint(ids)
    with client.app.state.container.db.session_factory() as session:
        assert all(session.get(Generation, item_id) is None for item_id in ids)


def test_a_selection_can_retire_a_reel_image_that_is_still_queued(reel_client):
    client, detail, _, _ = reel_client
    _, path = configure(client, detail)
    container = client.app.state.container
    # With the dispatcher stopped the accepted attempt stays queued, so the entry is retired
    # while it is still in flight rather than after it finished.
    client.portal.call(container.worker.stop)
    tick(client, quiet=True)
    first = jobs(client)[0]
    assert first.status == GenerationStatus.QUEUED
    with container.db.session_factory() as session:
        entry = session.scalar(select(DemoReelEntry).where(DemoReelEntry.generation_id == first.id))
    assert entry is not None and entry.state == "running"
    # An image that has not finished yet is still the reel's to retire: the personal doors do
    # not find it, and the reel's own door cancels it and asks for another in its place.
    result = client.post(
        path + "/actions",
        headers={"X-CSRF-Token": csrf(client)},
        json={"action": "delete", "generation_ids": [first.id]},
    )
    assert result.status_code == 200, result.text
    with container.db.session_factory() as session:
        generation = session.get(Generation, first.id)
        retired = session.get(DemoReelEntry, entry.id)
        assert generation.pending_delete is True
        assert generation.status == GenerationStatus.CANCELLED_WITHOUT_ARTIFACTS
        assert retired.state == "missing"
        assert retired.failures == 0 and retired.next_retry_at is None and retired.error is None
    # The slot asks for its replacement like any emptied one, and the cancelled row is cleaned up.
    tick(client, quiet=True)
    replacement = jobs(client)[-1]
    assert replacement.id != first.id
    with container.db.session_factory() as session:
        assert session.get(Generation, first.id) is None
        retired = session.get(DemoReelEntry, entry.id)
        assert retired.generation_id == replacement.id and retired.state == "running"


def test_the_reel_index_lists_what_is_being_developed_for_whomever_is_looking(reel_client):
    client, detail, admin_cookie, user_cookie = reel_client
    _, path = configure(client, detail)
    tick(client, quiet=True)
    finish(client, jobs(client)[0].id)
    identity = path.rsplit("/", 1)[1]
    entry = reel(client, path)
    assert entry["library_key"] == "krea2"
    assert entry["label"] and entry["subject"]
    assert entry["image_count"] == 1
    assert entry["can_manage"] is True
    # The picture a reel gives its LoRA is served from the library's own address, so a tile and
    # the LoRA it belongs to can never disagree about what the LoRA looks like.
    client.app.state.container.demo_reels.thumbnails(force=True)
    entry = reel(client, path)
    assert entry["image_url"] is not None
    assert client.get(entry["image_url"]).status_code == 200
    restore_cookie(client, user_cookie)
    # An ordinary account browses the same index and sees that it may not manage it.
    assert reel(client, path)["can_manage"] is False
    assert reel(client, path)["image_count"] == 1
    restore_cookie(client, admin_cookie)
    # A LoRA taken out of the Demo Reel leaves the index at once, and the address its images
    # were browsed by empties with them.
    collection_id = entry["collection_id"]
    assert switch(client, identity, enabled=False).status_code == 200
    assert identity not in [item["lora_identity"] for item in client.get("/api/demo-reels").json()]
    assert images(client, collection_id) == []
    assert client.get(f"{path}/status").status_code == 200


def test_the_reel_index_carries_each_reel_s_dialog_group_and_its_position(reel_client):
    client, detail, _, user_cookie = reel_client
    configure(client, detail)
    tick(client)
    headers = {"X-CSRF-Token": csrf(client)}
    original = client.get("/api/lora-library/krea2/groups").json()
    assert len(original["assignments"]) == 2
    # Two groups whose names sort against the order they were created in, so the index cannot
    # accidentally look like it honours the dialog without carrying the dialog's own order.
    first = client.post(
        "/api/admin/lora-library/krea2/groups",
        json={"revision": original["revision"], "name": "Portraits"},
        headers=headers,
    ).json()
    portraits = first["groups"][0]["id"]
    second = client.post(
        "/api/admin/lora-library/krea2/groups",
        json={"revision": first["revision"], "name": "Characters"},
        headers=headers,
    ).json()
    characters = second["groups"][0]["id"]
    revision = second["revision"]
    entries = client.get("/api/demo-reels").json()
    identities = {item["label"]: item["lora_identity"] for item in entries}
    assert set(identities) == {"Alpha", "Beta"}
    for label, group in [("Alpha", characters), ("Beta", portraits)]:
        assigned = client.put(
            f"/api/admin/lora-library/krea2/group-memberships/{identities[label]}",
            json={"revision": revision, "group_id": group},
            headers=headers,
        )
        assert assigned.status_code == 200, assigned.text
        revision = assigned.json()["revision"]
    entries = {item["label"]: item for item in client.get("/api/demo-reels").json()}
    # Every entry names the group the LoRA dialog shows its reel under, and where that group
    # stands in the dialog's order. With no order of its own the dialog sorts alphabetically,
    # so Characters comes before Portraits.
    assert entries["Alpha"]["group_id"] == characters
    assert entries["Alpha"]["group_name"] == "Characters"
    assert entries["Alpha"]["group_order"] == 0
    assert entries["Beta"]["group_id"] == portraits
    assert entries["Beta"]["group_name"] == "Portraits"
    assert entries["Beta"]["group_order"] == 1
    # The list itself stays alphabetical; the dialog's order travels with the entries.
    assert [item["label"] for item in client.get("/api/demo-reels").json()] == ["Alpha", "Beta"]
    # An explicit dialog order wins: move Portraits ahead of Characters and the index follows.
    reordered = client.put(
        "/api/admin/lora-library/krea2/group-order",
        json={"revision": revision, "group_ids": [portraits, characters, "uncategorized"]},
        headers=headers,
    )
    assert reordered.status_code == 200, reordered.text
    entries = {item["label"]: item for item in client.get("/api/demo-reels").json()}
    assert entries["Beta"]["group_order"] == 0
    assert entries["Alpha"]["group_order"] == 1
    # The groups are shared reading, so an ordinary account sees the same names and positions.
    restore_cookie(client, user_cookie)
    entries = client.get("/api/demo-reels").json()
    assert {item["label"]: item["group_name"] for item in entries} == {
        "Alpha": "Characters",
        "Beta": "Portraits",
    }


def test_a_reels_gallery_lookup_heads_its_sections_with_the_prompt_slots_title(reel_client):
    client, detail, _, _ = reel_client
    _, path = configure(client, detail)
    tick(client, quiet=True)
    finish(client, jobs(client)[0].id)
    entry = reel(client, path)
    # The reel's gallery heads each of its prompt runs with the slot's own title, so the lookup
    # carries it: the first slot of the fixture is titled "Slot 1".
    generation = jobs(client)[0]
    result = client.post(
        "/api/gallery/prompt-groups/lookup",
        headers={"X-CSRF-Token": csrf(client)},
        json={"collection_id": entry["collection_id"], "generation_ids": [generation.id]},
    )
    assert result.status_code == 200, result.text
    rows = result.json()
    assert len(rows) == 1
    assert rows[0]["generation_id"] == generation.id
    assert rows[0]["group"]["slot_title"] == "Slot 1"
    # An unnamed slot reads as its prompt number, the way the gallery's own headings do.
    settings = client.get("/api/admin/demo-reels").json()
    renamed = update(
        client,
        settings,
        slots=[{**slot, "title": ""} for slot in settings["slots"]],
    )
    assert renamed.status_code == 200, renamed.text
    result = client.post(
        "/api/gallery/prompt-groups/lookup",
        headers={"X-CSRF-Token": csrf(client)},
        json={"collection_id": entry["collection_id"], "generation_ids": [generation.id]},
    )
    assert result.status_code == 200, result.text
    assert result.json()[0]["group"]["slot_title"] == "Prompt 1"
