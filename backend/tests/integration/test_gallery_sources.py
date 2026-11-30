"""By-source gallery grouping: one aggregate per view, and membership a section can name back."""

from app.models import Favorite, Generation, UserPreference
from sqlalchemy import func, select
from tests.conftest import csrf
from tests.helpers import login_ready_admin, provision_user, restore_cookie
from tests.integration.test_gallery_selection import folder, transfer
from tests.integration.test_prompt_groups import seed_runs

FIRST = "a" * 64
SECOND = "b" * 64
PAINT = "Legacy Paint"
SKETCH = "Legacy Sketch"
PAINT_GROUP = f"name:{PAINT}"
SKETCH_GROUP = f"name:{SKETCH}"
# Only the second published source's generations are ranked, so excluding that rank removes
# exactly one source from the aggregate.
RANKED = "cp1_" + "0" * 63 + "1"


def sources_fixture(client, prompts=None, ranked=False):
    """Eight generations over four sources: two published, two predating source recording.

    Acceptance order is seed order, so the newest activity per source runs sketch, paint, second,
    first — which is the order the aggregate must answer in.
    """
    user, cookie = provision_user(client)
    ids = seed_runs(client, prompts or ["prompt"] * 8)
    keys = [FIRST] * 3 + [SECOND] * 2 + [None, None, None]
    names = ["Portrait v2"] * 3 + ["Landscape v1"] * 2 + [PAINT, PAINT, SKETCH]
    with client.app.state.container.db.session_factory() as session:
        for generation_id, source_key, name in zip(ids, keys, names, strict=True):
            item = session.get(Generation, generation_id)
            item.workflow_display_name = name
            item.status = "succeeded"
            if source_key is None:
                # Exactly what the publication migration left behind: no recorded source at all.
                item.generation_source_json = {}
            else:
                item.generation_source_json = {
                    **item.generation_source_json,
                    "source_key": source_key,
                }
            if ranked and source_key == SECOND:
                item.checkpoint_id = RANKED
        if ranked:
            preference = session.get(UserPreference, user["id"])
            if preference is None:
                preference = UserPreference(user_id=user["id"])
                session.add(preference)
            preference.checkpoint_tiers_json = {"F": [RANKED]}
        session.commit()
    return (
        user,
        cookie,
        {
            FIRST: ids[0:3],
            SECOND: ids[3:5],
            PAINT_GROUP: ids[5:7],
            SKETCH_GROUP: ids[7:],
        },
    )


def counts(client, **parameters):
    response = client.get("/api/gallery/sources", params=parameters)
    assert response.status_code == 200, response.text
    return {item["source_key"]: item["generation_count"] for item in response.json()}


def test_source_counts_list_every_source_in_the_view_newest_activity_first(app_client):
    client = app_client
    sources_fixture(client)
    response = client.get("/api/gallery/sources")
    assert response.status_code == 200, response.text
    assert response.json() == [
        {"source_key": SKETCH_GROUP, "generation_count": 1},
        {"source_key": PAINT_GROUP, "generation_count": 2},
        {"source_key": SECOND, "generation_count": 2},
        {"source_key": FIRST, "generation_count": 3},
    ]
    # The retained workflow name is what names an unrecorded source's group, so a browser can name
    # a section back to the server exactly as it rendered it.
    unrecorded = client.get("/api/gallery/items", params={"source_key": PAINT_GROUP}).json()
    assert len(unrecorded["generations"]) == 2


def test_source_counts_follow_folder_scope_favorites_ranks_and_pending_delete(app_client):
    client = app_client
    _, cookie, by_source = sources_fixture(client, ranked=True)
    destination = folder(client, "Archive")
    assert (
        transfer(client, "move", [by_source[FIRST][2]], destination=destination["id"]).status_code
        == 200
    )
    assert counts(client) == {SKETCH_GROUP: 1, PAINT_GROUP: 2, SECOND: 2, FIRST: 2}
    assert counts(client, collection_id=destination["id"]) == {FIRST: 1}
    headers = {"X-CSRF-Token": csrf(client)}
    assert (
        client.post(
            "/api/gallery/favorite",
            headers=headers,
            json={"generation_ids": [by_source[FIRST][0], by_source[SECOND][0]]},
        ).status_code
        == 200
    )
    assert counts(client, favorites_only="true") == {FIRST: 1, SECOND: 1}
    # Seven generations remain in Home, two of them favorited.
    assert sum(counts(client, unfavorited_only="true").values()) == 5
    assert counts(client, excluded_checkpoint_ranks="F") == {
        SKETCH_GROUP: 1,
        PAINT_GROUP: 2,
        FIRST: 2,
    }
    with client.app.state.container.db.session_factory() as session:
        session.get(Generation, by_source[SECOND][1]).pending_delete = True
        session.commit()
    assert counts(client)[SECOND] == 1

    # Another owner's view is counted alone: nothing of theirs is revealed, and nothing of this
    # view is offered to them.
    login_ready_admin(client)
    assert client.get("/api/gallery/sources").json() == []
    assert client.get(f"/api/gallery/sources?collection_id={destination['id']}").status_code == 404
    restore_cookie(client, cookie)
    assert counts(client) == {SKETCH_GROUP: 1, PAINT_GROUP: 2, SECOND: 1, FIRST: 2}


def test_source_membership_pages_and_inventories_are_the_sections_a_browser_rendered(app_client):
    client = app_client
    _, _, by_source = sources_fixture(client)
    folder(client, "Archive")
    for source_key, ids in by_source.items():
        page = client.get("/api/generations", params={"source_key": source_key}).json()["items"]
        assert [item["id"] for item in page] == list(reversed(ids))
        inventory = client.get("/api/gallery/items", params={"source_key": source_key}).json()
        assert {item["id"] for item in inventory["generations"]} == set(ids)
        # A section lists generation cards only: a folder tile would offer a subtree whose contents
        # ignore the source the section is about.
        assert inventory["collection_ids"] == []
    assert client.get("/api/generations?source_key=short").status_code == 422
    assert client.get("/api/gallery/items?source_key=name%3A").status_code == 422
    assert client.get("/api/gallery/sources?source_key=nope").status_code == 422
    assert client.get("/api/generations?source_key=%s" % ("f" * 64)).json()["items"] == []


def test_whole_source_selection_reaches_unloaded_members_and_expires_with_membership(app_client):
    client = app_client
    _, _, by_source = sources_fixture(client)
    headers = {"X-CSRF-Token": csrf(client)}
    ids = by_source[FIRST]
    payload = {"scope": {"collection_id": None, "source_key": FIRST}, "generation_ids": ids}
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


def test_whole_source_selection_ignores_the_explicit_id_cap(app_client):
    client = app_client
    provision_user(client)
    ids = seed_runs(client, ["painted"] * 520 + ["other"] * 8)
    with client.app.state.container.db.session_factory() as session:
        for index, generation_id in enumerate(ids):
            item = session.get(Generation, generation_id)
            item.status = "succeeded"
            item.generation_source_json = {
                **item.generation_source_json,
                "source_key": FIRST if index < 520 else SECOND,
            }
        session.commit()
    headers = {"X-CSRF-Token": csrf(client)}
    favorites = client.post(
        "/api/gallery/favorite",
        headers=headers,
        json={"scope": {"collection_id": None, "source_key": FIRST}, "generation_ids": ids[:520]},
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
