"""By-checkpoint gallery grouping: one aggregate per view, and membership a section can name."""

from app.models import Favorite, Generation, UserPreference
from sqlalchemy import func, select
from tests.conftest import csrf
from tests.helpers import login_ready_admin, provision_user, restore_cookie
from tests.integration.test_gallery_selection import folder, transfer
from tests.integration.test_prompt_groups import seed_runs

FIRST = "cp1_" + "a" * 64
SECOND = "cp1_" + "b" * 64
# Generations accepted before checkpoint identity existed have no identity to group by, and share
# one honest bucket instead of being guessed apart by whatever name their workflow retained.
UNKEYED = "unkeyed"


def checkpoints_fixture(client, prompts=None, ranked=False):
    """Eight generations over three checkpoints: two identified, three without an identity.

    Acceptance order is seed order, so the newest activity per checkpoint runs unkeyed, second,
    first — which is the order the aggregate must answer in. Workflow names deliberately cross the
    groups: one checkpoint spans two workflow names, and one workflow name spans two checkpoints,
    because the checkpoint decides the group and the name does not.
    """
    user, cookie = provision_user(client)
    ids = seed_runs(client, prompts or ["prompt"] * 8)
    identities = [FIRST, FIRST, FIRST, SECOND, SECOND, None, "", None]
    names = [
        "Portrait v2",
        # The same checkpoint under the name a republish gave it: still one checkpoint group.
        "Portrait v3",
        "Portrait v2",
        # A different checkpoint inside the workflow name the section above shares.
        "Portrait v2",
        "Landscape v1",
        "Legacy Paint",
        "Legacy Paint",
        "Legacy Sketch",
    ]
    with client.app.state.container.db.session_factory() as session:
        for generation_id, checkpoint_id, name in zip(ids, identities, names, strict=True):
            item = session.get(Generation, generation_id)
            item.workflow_display_name = name
            item.status = "succeeded"
            item.checkpoint_id = checkpoint_id
        if ranked:
            preference = session.get(UserPreference, user["id"])
            if preference is None:
                preference = UserPreference(user_id=user["id"])
                session.add(preference)
            # The second checkpoint alone is ranked, so excluding that rank removes exactly one
            # group from the view.
            preference.checkpoint_tiers_json = {"F": [SECOND]}
        session.commit()
    return (
        user,
        cookie,
        {
            FIRST: ids[0:3],
            SECOND: ids[3:5],
            UNKEYED: ids[5:],
        },
    )


def counts(client, **parameters):
    response = client.get("/api/gallery/checkpoints", params=parameters)
    assert response.status_code == 200, response.text
    return {item["checkpoint_key"]: item["generation_count"] for item in response.json()}


def test_checkpoint_counts_list_every_checkpoint_in_the_view_newest_activity_first(app_client):
    client = app_client
    checkpoints_fixture(client)
    response = client.get("/api/gallery/checkpoints")
    assert response.status_code == 200, response.text
    assert response.json() == [
        {"checkpoint_key": UNKEYED, "generation_count": 3},
        {"checkpoint_key": SECOND, "generation_count": 2},
        {"checkpoint_key": FIRST, "generation_count": 3},
    ]
    # A checkpoint with no identity is a group the server can name even though no card can name it,
    # so a browser can resolve the section it drew from its loaded cards.
    unkeyed = client.get("/api/gallery/items", params={"checkpoint_key": UNKEYED}).json()
    assert len(unkeyed["generations"]) == 3


def test_checkpoint_counts_follow_folder_scope_favorites_ranks_and_pending_delete(app_client):
    client = app_client
    _, cookie, by_checkpoint = checkpoints_fixture(client, ranked=True)
    destination = folder(client, "Archive")
    assert (
        transfer(
            client, "move", [by_checkpoint[FIRST][2]], destination=destination["id"]
        ).status_code
        == 200
    )
    assert counts(client) == {UNKEYED: 3, SECOND: 2, FIRST: 2}
    assert counts(client, collection_id=destination["id"]) == {FIRST: 1}
    headers = {"X-CSRF-Token": csrf(client)}
    assert (
        client.post(
            "/api/gallery/favorite",
            headers=headers,
            json={"generation_ids": [by_checkpoint[FIRST][0], by_checkpoint[SECOND][0]]},
        ).status_code
        == 200
    )
    assert counts(client, favorites_only="true") == {FIRST: 1, SECOND: 1}
    # Seven generations remain in Home, two of them favorited.
    assert sum(counts(client, unfavorited_only="true").values()) == 5
    assert counts(client, excluded_checkpoint_ranks="F") == {UNKEYED: 3, FIRST: 2}
    # Excluding C means excluding every unassigned checkpoint, and a generation with no identity is
    # unassigned, so their groups drop out too rather than leaving a section that lists nothing.
    # Only the checkpoint this account ranked F survives that filter.
    assert counts(client, excluded_checkpoint_ranks="C") == {SECOND: 2}
    with client.app.state.container.db.session_factory() as session:
        session.get(Generation, by_checkpoint[SECOND][1]).pending_delete = True
        session.commit()
    assert counts(client)[SECOND] == 1

    # Another owner's view is counted alone: nothing of theirs is revealed, and nothing of this
    # view is offered to them.
    login_ready_admin(client)
    assert client.get("/api/gallery/checkpoints").json() == []
    assert (
        client.get(f"/api/gallery/checkpoints?collection_id={destination['id']}").status_code == 404
    )
    restore_cookie(client, cookie)
    assert counts(client) == {UNKEYED: 3, SECOND: 1, FIRST: 2}


def test_checkpoint_membership_pages_and_inventories_are_the_sections_a_browser_rendered(
    app_client,
):
    client = app_client
    _, _, by_checkpoint = checkpoints_fixture(client)
    folder(client, "Archive")
    for checkpoint_key, ids in by_checkpoint.items():
        page = client.get("/api/generations", params={"checkpoint_key": checkpoint_key}).json()[
            "items"
        ]
        assert [item["id"] for item in page] == list(reversed(ids))
        inventory = client.get(
            "/api/gallery/items", params={"checkpoint_key": checkpoint_key}
        ).json()
        assert {item["id"] for item in inventory["generations"]} == set(ids)
        # A section lists generation cards only: a folder tile would offer a subtree whose contents
        # ignore the checkpoint the section is about.
        assert inventory["collection_ids"] == []
    # A bare published-source key is not a checkpoint identity, and neither is the old spelling of
    # a group that had no identity to offer.
    assert client.get("/api/generations?checkpoint_key=short").status_code == 422
    assert client.get("/api/generations?checkpoint_key=%s" % ("a" * 64)).status_code == 422
    assert client.get("/api/generations?checkpoint_key=name%3ALegacy+Paint").status_code == 422
    assert client.get("/api/gallery/items?checkpoint_key=unkeyed%20").status_code == 422
    assert client.get("/api/gallery/checkpoints?checkpoint_key=nope").status_code == 422
    assert (
        client.get("/api/generations?checkpoint_key=%s" % ("cp1_" + "f" * 64)).json()["items"] == []
    )


def test_whole_checkpoint_selection_reaches_unloaded_members_and_expires_with_membership(
    app_client,
):
    client = app_client
    _, _, by_checkpoint = checkpoints_fixture(client)
    headers = {"X-CSRF-Token": csrf(client)}
    ids = by_checkpoint[FIRST]
    payload = {"scope": {"collection_id": None, "checkpoint_key": FIRST}, "generation_ids": ids}
    favorites = client.post("/api/gallery/favorite", headers=headers, json=payload)
    assert favorites.status_code == 200, favorites.text
    assert set(favorites.json()["generation_ids"]) == set(ids)
    destination = folder(client, "Archive")
    assert transfer(client, "move", [ids[0]], destination=destination["id"]).status_code == 200
    assert client.post("/api/gallery/favorite", headers=headers, json=payload).status_code == 409
    assert (
        client.post(
            "/api/gallery/favorite", headers=headers, json={**payload, "generation_ids": ids[1:]}
        ).status_code
        == 200
    )
    with client.app.state.container.db.session_factory() as session:
        assert session.scalar(select(func.count()).select_from(Favorite)) == 3


def test_whole_checkpoint_selection_ignores_the_explicit_id_cap(app_client):
    client = app_client
    provision_user(client)
    ids = seed_runs(client, ["first"] * 520 + ["other"] * 8)
    with client.app.state.container.db.session_factory() as session:
        for index, generation_id in enumerate(ids):
            item = session.get(Generation, generation_id)
            item.status = "succeeded"
            item.checkpoint_id = FIRST if index < 520 else SECOND
        session.commit()
    headers = {"X-CSRF-Token": csrf(client)}
    favorites = client.post(
        "/api/gallery/favorite",
        headers=headers,
        json={
            "scope": {"collection_id": None, "checkpoint_key": FIRST},
            "generation_ids": ids[:520],
        },
    )
    assert favorites.status_code == 200, favorites.text
    assert set(favorites.json()["generation_ids"]) == set(ids[:520])
    # Same 520 IDs without the scope that froze them: the ordinary per-request cap applies.
    assert (
        client.post(
            "/api/gallery/favorite", headers=headers, json={"generation_ids": ids[:520]}
        ).status_code
        == 422
    )
    with client.app.state.container.db.session_factory() as session:
        assert session.scalar(select(func.count()).select_from(Favorite)) == 520
