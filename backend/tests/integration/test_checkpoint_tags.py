"""Household-shared checkpoint tags: the vocabulary, its guards, and its pruning."""

from __future__ import annotations

from typing import Any

from app.main import create_app
from fastapi.testclient import TestClient
from tests.conftest import change_password, create_user, csrf, login
from tests.helpers import ADMIN_PASSWORD, USER_PASSWORD, USER_TEMP, provision_user

IDENTITY_A = "cp1_" + "a" * 64
IDENTITY_B = "cp1_" + "b" * 64


def write(client: TestClient, method: str, path: str, **kwargs: Any):
    headers = {"X-CSRF-Token": csrf(client), **kwargs.pop("headers", {})}
    return client.request(method, path, headers=headers, **kwargs)


def create_tag(client: TestClient, name: str, revision: int) -> dict[str, Any]:
    payload = {"name": name, "revision": revision}
    response = write(client, "post", "/api/checkpoint-tags", json=payload)
    assert response.status_code == 201, response.text
    grouping = response.json()
    (tag,) = [tag for tag in grouping["tags"] if tag["name"].casefold() == name.strip().casefold()]
    return tag


def test_vocabulary_starts_empty_and_is_shared(settings_factory, fake_state) -> None:
    settings = settings_factory(enable_background_worker=False)
    with TestClient(create_app(settings)) as owner:
        assert owner.get("/api/checkpoint-tags").status_code == 401
        anonymous = owner.post("/api/checkpoint-tags", json={"name": "x", "revision": 0})
        assert anonymous.status_code == 401
        provision_user(owner, username="tags.owner")
        assert owner.get("/api/checkpoint-tags").json() == {"revision": 0, "tags": []}
        unverified = owner.post("/api/checkpoint-tags", json={"name": "x", "revision": 0})
        assert unverified.status_code == 403

        tag = create_tag(owner, "  portraits ", 0)
        assert tag["name"] == "portraits"
        assert owner.get("/api/checkpoint-tags").json()["revision"] == 1

        assigned = write(
            owner,
            "put",
            f"/api/checkpoint-tags/memberships/{IDENTITY_A}",
            json={"tag_ids": [tag["id"]], "revision": 1},
        )
        assert assigned.status_code == 200
        assert assigned.json()["tags"][0]["identities"] == [IDENTITY_A]

        with TestClient(create_app(settings)) as admin_client:
            login(admin_client, "admin", ADMIN_PASSWORD)
            create_user(admin_client, "tags.housemate", USER_TEMP)
        with TestClient(create_app(settings)) as housemate:
            login(housemate, "tags.housemate", USER_TEMP)
            change_password(housemate, USER_PASSWORD)
            assert housemate.get("/api/checkpoint-tags").json() == assigned.json()


def test_tag_writes_validate_input_and_revisions(settings_factory, fake_state) -> None:
    settings = settings_factory(enable_background_worker=False)
    with TestClient(create_app(settings)) as owner:
        provision_user(owner, username="tags.owner")
        revision = 0
        first = create_tag(owner, "portraits", revision)
        revision += 1

        path = "/api/checkpoint-tags"
        oversized = write(owner, "post", path, json={"name": "x" * 25, "revision": revision})
        assert oversized.status_code == 422
        blank = write(owner, "post", path, json={"name": "   ", "revision": revision})
        assert blank.status_code == 422
        assert blank.json()["error"]["code"] == "checkpoint_tag_name_invalid"
        taken = write(owner, "post", path, json={"name": "PortraitS", "revision": revision})
        assert taken.status_code == 409
        assert taken.json()["error"]["code"] == "checkpoint_tag_name_taken"

        unknown = write(
            owner,
            "put",
            f"/api/checkpoint-tags/memberships/{IDENTITY_A}",
            json={"tag_ids": ["not-a-tag"], "revision": revision},
        )
        assert unknown.status_code == 404
        assert unknown.json()["error"]["code"] == "checkpoint_tag_not_found"
        bad_identity = write(
            owner,
            "put",
            "/api/checkpoint-tags/memberships/cp1_short",
            json={"tag_ids": [first["id"]], "revision": revision},
        )
        assert bad_identity.status_code == 422
        assert bad_identity.json()["error"]["code"] == "checkpoint_identity_invalid"

        for index in range(12):
            create_tag(owner, f"filler-{index}", revision)
            revision += 1
        ids = [tag["id"] for tag in owner.get("/api/checkpoint-tags").json()["tags"]]
        overloaded = write(
            owner,
            "put",
            f"/api/checkpoint-tags/memberships/{IDENTITY_B}",
            json={"tag_ids": ids, "revision": revision},
        )
        assert overloaded.status_code == 422
        assert overloaded.json()["error"]["code"] == "checkpoint_tag_limit"

        stale = write(
            owner,
            "put",
            f"/api/checkpoint-tags/memberships/{IDENTITY_A}",
            json={"tag_ids": [first["id"]], "revision": 0},
        )
        assert stale.status_code == 409
        assert stale.json()["error"]["code"] == "checkpoint_tag_conflict"


def test_rename_keeps_case_insensitive_names_unique(settings_factory, fake_state) -> None:
    settings = settings_factory(enable_background_worker=False)
    with TestClient(create_app(settings)) as owner:
        provision_user(owner, username="tags.owner")
        first = create_tag(owner, "portraits", 0)
        second = create_tag(owner, "anime", 1)

        renamed = write(
            owner,
            "patch",
            f"/api/checkpoint-tags/{second['id']}",
            json={"name": "Portraits", "revision": 2},
        )
        assert renamed.status_code == 409
        recased = write(
            owner,
            "patch",
            f"/api/checkpoint-tags/{second['id']}",
            json={"name": "Anime Mix", "revision": 2},
        )
        assert recased.status_code == 200
        assert [tag["name"] for tag in recased.json()["tags"]] == ["Anime Mix", "portraits"]
        blank = write(
            owner,
            "patch",
            f"/api/checkpoint-tags/{first['id']}",
            json={"name": " ", "revision": 3},
        )
        assert blank.status_code == 422


def test_untagging_prunes_the_vocabulary_and_delete_cascades(settings_factory, fake_state) -> None:
    settings = settings_factory(enable_background_worker=False)
    with TestClient(create_app(settings)) as owner:
        provision_user(owner, username="tags.owner")
        keep = create_tag(owner, "photoreal", 0)
        drop = create_tag(owner, "drafts", 1)
        revision = 2

        for identity in (IDENTITY_A, IDENTITY_B):
            assigned = write(
                owner,
                "put",
                f"/api/checkpoint-tags/memberships/{identity}",
                json={"tag_ids": [keep["id"], drop["id"]], "revision": revision},
            )
            assert assigned.status_code == 200
            revision += 1

        untagged = write(
            owner,
            "put",
            f"/api/checkpoint-tags/memberships/{IDENTITY_A}",
            json={"tag_ids": [keep["id"]], "revision": revision},
        )
        assert untagged.status_code == 200
        assert [tag["name"] for tag in untagged.json()["tags"]] == ["drafts", "photoreal"]
        revision += 1

        emptied = write(
            owner,
            "put",
            f"/api/checkpoint-tags/memberships/{IDENTITY_B}",
            json={"tag_ids": [], "revision": revision},
        )
        assert emptied.status_code == 200
        assert [tag["name"] for tag in emptied.json()["tags"]] == ["photoreal"]
        assert emptied.json()["tags"][0]["identities"] == [IDENTITY_A]

        path = f"/api/checkpoint-tags/{keep['id']}"
        deleted = write(owner, "delete", path, json={"revision": revision + 1})
        assert deleted.status_code == 200
        assert deleted.json() == {"revision": revision + 2, "tags": []}

        missing = write(owner, "delete", path, json={"revision": revision + 2})
        assert missing.status_code == 404
