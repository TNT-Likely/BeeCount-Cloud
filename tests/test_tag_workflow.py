# ruff: noqa: F811
"""Tag workflows through the real App and Web write endpoints."""

import json
from datetime import datetime, timedelta, timezone
from uuid import uuid4

from test_mcp_attachments import ledger, run  # noqa: F401
from test_recurring_app_cloud import app_session, read_tools, route, rules, sample, submit


def event(kind, identifier, body, *, t=None, book=None, fields=None, action="upsert"):
    return dict(
        action=action,
        entity_type=kind,
        entity_sync_id=identifier,
        ledger_id=book,
        updated_at=(t or datetime.now(timezone.utc)).isoformat(),
        changed_fields=fields,
        operation_id=str(uuid4()),
        payload=body,
    )


def tag(key="t1", **fields):
    return event("tag", key, {"syncId": key, "name": key, "color": "#007f66", **fields})


def tx(ctx, ids, *, key="qa-tx", **options):
    return event(
        "transaction",
        key,
        dict(
            syncId=key,
            type="expense",
            amount=32,
            happenedAt="2026-12-31T10:00:00Z",
            tags=",".join(ids),
            tagIds=ids,
        ),
        book=ctx.ledger_id,
        **options,
    )


def push(ctx, headers, *changes):
    response = ctx.client.post(
        "/api/v1/sync/push",
        headers={**headers, "X-BeeCount-Recurring": "cloud-v1"},
        json=dict(device_id=headers["X-Device-ID"], return_results=True, changes=list(changes)),
    )
    assert response.status_code == 200, response.status_code
    return response.json()


def full(ctx, headers):
    res = ctx.client.get("/api/v1/sync/full", headers=headers, params={"ledger_id": ctx.ledger_id})
    assert res.status_code == 200, res.status_code
    return json.loads(res.json()["snapshot"]["payload"]["content"])


def pull(ctx, headers):
    res = ctx.client.get(
        "/api/v1/sync/pull",
        headers=headers,
        params={"since": 0, "restore_device_id": headers["X-Device-ID"]},
    )
    assert res.status_code == 200, res.status_code
    return res.json()["changes"]


def test_metadata_round_trip(ledger):
    phone = app_session(ledger)
    second = app_session(ledger, "second")
    result = push(ledger, phone, tag(sortOrder=17, pinned=True))
    assert result["accepted"] == 1
    pulled = next(c["payload"] for c in pull(ledger, second) if c["entity_type"] == "tag")
    row = full(ledger, second)["tags"][0]
    assert pulled.get("sortOrder") == 17
    assert row["sortOrder"] == 17 and "pinned" not in row


def test_two_offline_additions(ledger):
    a, b = app_session(ledger, "a"), app_session(ledger, "b")
    base = datetime.now(timezone.utc) - timedelta(seconds=12)
    assert push(ledger, a, tag(), tag("t2"), tag("t3"), tx(ledger, ["t1"], t=base))["accepted"] == 4
    claims = []
    for i, (device, additional) in enumerate([(a, "t2"), (b, "t3")], 1):
        change = tx(
            ledger, ["t1", additional], t=base + timedelta(seconds=i), fields=["tagIds", "tags"]
        )
        change["payload"]["tagEdit"] = {"op": "append", "base": ["t1"]}
        receipt = push(ledger, device, change)
        assert push(ledger, device, change)["accepted"] == 1
        claims.append(receipt["results"][0]["status"])
    final = full(ledger, a)["items"][0]["tagIds"]
    assert claims == ["accepted", "accepted"] and final == ["t1", "t2", "t3"]


def test_rule_only_reference_on_delete(ledger):
    phone = app_session(ledger)
    assert push(ledger, phone, tag())["accepted"] == 1
    draft = sample()
    draft["data"]["transaction"]["tag_ids"] = ["t1"]
    submit(ledger, draft, phone)
    result = push(ledger, phone, event("tag", "t1", {}, action="delete"))
    ref = (
        ledger.client.get(route(ledger), headers=phone)
        .json()["items"][0]["data"]["rule"]["transaction"]
        .get("tag_ids")
    )
    output = run(rules.execute_due_rules(now=datetime(2030, 1, 6, tzinfo=timezone.utc)))
    posted = output[0].get("operation", {}).get("sync_ids", [])
    actual = read_tools.get_transaction(ledger.user, posted[0])["tag_ids"] if posted else None
    assert (
        ref == ["t1"]
        and len(posted) == 1
        and actual == ["t1"]
        and result["results"][0]["reason"] == "tag_linked"
    )


def test_web_vs_mobile(ledger):
    phone = app_session(ledger)
    path = f"/api/v1/write/ledgers/{ledger.ledger_id}/tags"
    create = ledger.client.post(
        path, headers=ledger.headers, json={"base_change_id": 0, "name": "sample"}
    )
    assert create.status_code == 200
    tid = create.json()["entity_id"]
    move = tx(ledger, [tid])
    move["payload"]["tags"] = "sample"
    assert push(ledger, phone, move)["accepted"] == 1
    web = ledger.client.request(
        "DELETE", path + "/" + tid, headers=ledger.headers, json={"base_change_id": 0}
    )
    mobile = push(ledger, phone, event("tag", tid, {}, action="delete"))
    assert (
        400 <= web.status_code < 500
        and mobile["rejected"] == 1
        and full(ledger, phone)["items"][0]["tagIds"] == [tid]
    )


def test_delayed_transaction_after_delete(ledger):
    a, b = app_session(ledger, "a"), app_session(ledger, "b")
    assert push(ledger, a, tag())["accepted"] == 1
    pending = tx(ledger, ["t1"])
    assert push(ledger, a, event("tag", "t1", {}, action="delete"))["accepted"] == 1
    response = push(ledger, b, pending)
    snapshot = full(ledger, a)
    assert (
        not snapshot["tags"]
        and not snapshot["items"]
        and response["results"][0]["reason"] == "tag_unavailable"
    )


def test_editor_tag_scope(ledger):
    owner = app_session(ledger)
    assert push(ledger, owner, tag("ownerTag", sortOrder=21))["accepted"] == 1
    _, _, web = ledger.register("editor@example.com")
    login = ledger.client.post(
        "/api/v1/auth/login",
        json=dict(
            email="editor@example.com",
            password="private-unit-test",
            client_type="app",
            device_name="member",
        ),
    )
    assert login.status_code == 200
    auth = login.json()
    editor = {"Authorization": "Bearer " + auth["access_token"], "X-Device-ID": auth["device_id"]}
    invitation = ledger.client.post(
        f"/api/v1/ledgers/{ledger.ledger_id}/invites",
        headers=ledger.headers,
        json={"role": "editor", "expires_in_hours": 24},
    )
    assert invitation.status_code == 201
    accepted = ledger.client.post(
        "/api/v1/invites/" + invitation.json()["code"] + "/accept", headers=web
    )
    assert accepted.status_code == 200
    resources = ledger.client.get(
        f"/api/v1/ledgers/{ledger.ledger_id}/shared-resources", headers=editor
    ).json()["tags"]
    assert push(ledger, editor, tag("personal"))["accepted"] == 1
    result = push(ledger, editor, tx(ledger, ["personal"]))
    view = full(ledger, owner)
    assert not view["items"] and result["rejected"] == 1
    assert resources[0]["sort_order"] == 21


def test_web_rename_after_sort(ledger):
    phone = app_session(ledger)
    second = app_session(ledger, "second")
    result = push(ledger, phone, tag(sortOrder=17))
    assert result["accepted"] == 1
    web = ledger.client.patch(
        f"/api/v1/write/ledgers/{ledger.ledger_id}/tags/t1",
        headers=ledger.headers,
        json={"base_change_id": 0, "name": "renamed"},
    )
    assert web.status_code == 200, web.status_code
    events = [c["payload"] for c in pull(ledger, second) if c["entity_type"] == "tag"]
    assert events[-1].get("name") == "renamed" and events[-1]["sortOrder"] == 17


def test_paused_rule_delete_via_web(ledger):
    phone = app_session(ledger)
    path = f"/api/v1/write/ledgers/{ledger.ledger_id}/tags"
    response = ledger.client.post(
        path, headers=ledger.headers, json={"base_change_id": 0, "name": "subscription"}
    )
    assert response.status_code == 200
    sid = response.json()["entity_id"]
    draft = sample()
    draft["data"]["transaction"]["tag_ids"] = [sid]
    row = submit(ledger, draft, phone)
    paused = submit(
        ledger,
        {
            "action": "pause",
            "expected_revision": row["revision"],
            "record_id": row["id"],
            "confirm": True,
        },
        phone,
    )
    assert paused["status"] == "paused"
    web = ledger.client.request(
        "DELETE", path + "/" + sid, headers=ledger.headers, json={"base_change_id": 0}
    )
    rule = ledger.client.get(route(ledger), headers=phone).json()["items"][0]
    ref = rule["data"]["rule"]["transaction"].get("tag_ids")
    assert web.status_code == 409 and ref == [sid] and full(ledger, phone)["tags"]


def test_two_ledger_web_delete(ledger):
    phone = app_session(ledger)
    path = f"/api/v1/write/ledgers/{ledger.ledger_id}/tags"
    response = ledger.client.post(
        path, headers=ledger.headers, json={"base_change_id": 0, "name": "journey"}
    )
    assert response.status_code == 200
    sid = response.json()["entity_id"]
    change = tx(ledger, [sid])
    change["ledger_id"] = "qa-other"
    change["payload"]["tags"] = "journey"
    assert push(ledger, phone, change)["accepted"] == 1
    web = ledger.client.request(
        "DELETE", path + "/" + sid, headers=ledger.headers, json={"base_change_id": 0}
    )
    result = ledger.client.get("/api/v1/sync/full", headers=phone, params={"ledger_id": "qa-other"})
    data = json.loads(result.json()["snapshot"]["payload"]["content"])
    assert web.status_code == 409 and sid in data["items"][0].get("tagIds", [])


def command(ctx, headers, **values):
    return ctx.client.post("/api/v1/tags/workflow", headers=headers, json=values)


def test_preview_covers_other_ledgers_rules_merge_redirect_and_replay(ledger):
    a = app_session(ledger)
    change = tx(ledger, ["t1", "t2"])
    change["ledger_id"] = "second"
    assert push(ledger, a, tag(), tag("t2"), change)["accepted"] == 3
    draft = sample()
    draft["data"]["transaction"]["tag_ids"] = ["t1"]
    submit(ledger, draft, a)
    intent = dict(action="merge", ids=["t1"], target="t2")
    p = command(ledger, a, **intent).json()
    assert (p["transactions"], p["duplicates"], p["rules"]) == (1, 1, 1)
    assert p["ledgers"][0]["id"] == "second"
    assert push(ledger, a, tx(ledger, ["t1"]))["accepted"] == 1
    key = str(uuid4())
    assert command(ledger, a, **intent, preview=p["preview"], operation_id=key).status_code == 409
    p = command(ledger, a, **intent).json()
    assert p["transactions"] == 2
    for _ in range(2):
        result = command(ledger, a, **intent, preview=p["preview"], operation_id=key)
        assert result.status_code == 200 and result.json()["committed"]
    assert (
        command(
            ledger, a, action="delete", ids=["t2"], preview=p["preview"], operation_id=key
        ).status_code
        == 409
    )
    assert full(ledger, a)["items"][0]["tagIds"] == ["t2"]
    assert push(ledger, a, tx(ledger, ["t1"], key="retry"))["accepted"] == 1
    assert all(t["tagIds"] == ["t2"] for t in full(ledger, a)["items"])
    output = run(rules.execute_due_rules(now=datetime(2030, 1, 6, tzinfo=timezone.utc)))
    posted = output[0]["operation"]["sync_ids"]
    assert len(posted) == 1 and read_tools.get_transaction(ledger.user, posted[0])["tag_ids"] == [
        "t2"
    ]


def test_stale_replacement_is_not_an_append(ledger):
    a, b = app_session(ledger, "a"), app_session(ledger, "b")
    assert push(ledger, a, tag(), tag("t2"), tag("t3"), tx(ledger, ["t1", "t2"]))["accepted"] == 4
    change = tx(ledger, ["t3"], fields=["tags", "tagIds", "tagEdit"])
    change["payload"]["tagEdit"] = dict(base=["t1"], op="replace")
    result = push(ledger, b, change)["results"][0]
    assert result["reason"] == "tag_conflict" and result["winner"]["payload"]["tagIds"] == [
        "t1",
        "t2",
    ]
    change["payload"]["tagEdit"]["base"] = ["t1", "t2"]
    assert push(ledger, b, change)["accepted"] == 1
    assert full(ledger, a)["items"][0]["tagIds"] == ["t3"]
    change["payload"]["tagIds"] = []
    assert push(ledger, b, change)["results"][0]["reason"] == "operation_identity_mismatch"


def test_pin_order_and_clean(ledger):
    a = app_session(ledger)
    assert push(ledger, a, tag(), tag("t2"))["accepted"] == 2
    assert command(
        ledger, a, action="pin", ids=["t1"], pinned=True, operation_id=str(uuid4())
    ).json()["pinned"]
    intent = dict(action="order", ids=["t2", "t1"])
    p = command(ledger, a, **intent).json()
    assert (
        command(ledger, a, **intent, preview=p["preview"], operation_id=str(uuid4())).status_code
        == 200
    )
    rows = ledger.client.get("/api/v1/tags/library", headers=ledger.headers).json()["tags"]
    assert [r["id"] for r in rows] == ["t2", "t1"] and rows[1]["pinned"]
    assert push(ledger, a, tx(ledger, ["t1"]))["accepted"] == 1
    assert command(ledger, a, action="clean", ids=["t1", "t2"]).status_code == 409
    assert len(full(ledger, a)["tags"]) == 2
    intent = dict(action="delete", ids=["t1"])
    p = command(ledger, a, **intent).json()
    assert (
        command(ledger, a, **intent, preview=p["preview"], operation_id=str(uuid4())).status_code
        == 200
    )
    assert not full(ledger, a)["items"][0].get("tagIds")


def test_workspace_filters_are_exact_and_do_not_count_twice(ledger):
    phone = app_session(ledger)
    assert (
        push(
            ledger,
            phone,
            tag("a_1"),
            tag("aX1"),
            tag("b"),
            tx(ledger, ["a_1", "b"]),
            tx(ledger, ["aX1"], key="second"),
            tx(ledger, [], key="none"),
        )["accepted"]
        == 6
    )

    def count(match, *ids):
        response = ledger.client.get(
            "/api/v1/read/workspace/transactions",
            headers=ledger.headers,
            params={"tag_match": match, "tag_ids": list(ids)},
        )
        assert response.status_code == 200
        return response.json()["total"]

    assert count("any", "a_1", "b") == 1
    assert count("all", "aX1", "b") == 0
    assert count("all", "a_1", "b") == 1
    assert count("untagged") == 1


def test_comma_tag_keeps_its_identity_in_web_and_csv(ledger):
    import csv
    import io

    phone = app_session(ledger)
    assert push(ledger, phone, tag(name="周一,上海"), tx(ledger, ["t1"]))["accepted"] == 2
    for prefix in ("workspace", f"ledgers/{ledger.ledger_id}"):
        response = ledger.client.get(f"/api/v1/read/{prefix}/transactions", headers=ledger.headers)
        assert response.status_code == 200
        rows = response.json()
        if prefix == "workspace":
            rows = rows["items"]
        assert rows[0]["tags_list"] == ["周一,上海"]
        assert rows[0]["tag_ids"] == ["t1"]
    result = ledger.client.get("/api/v1/read/workspace/transactions.csv", headers=ledger.headers)
    assert result.status_code == 200
    row = list(csv.reader(io.StringIO(result.text)))[1]
    assert 'beecount-tags:v1:["周一,上海"]' in row


def test_web_append_preserves_mobile_changes_and_stale_replace_conflicts(ledger):
    phone = app_session(ledger)
    assert (
        push(ledger, phone, tag(), tag("t2"), tag("t3"), tx(ledger, ["t1", "t2"]))["accepted"] == 4
    )
    path = f"/api/v1/write/ledgers/{ledger.ledger_id}/transactions/qa-tx"
    body = dict(
        base_change_id=0,
        tags=["t1", "t3"],
        tag_ids=["t1", "t3"],
        tag_edit=dict(op="append", base=["t1"]),
    )
    assert ledger.client.patch(path, headers=ledger.headers, json=body).status_code == 200
    assert full(ledger, phone)["items"][0]["tagIds"] == ["t1", "t2", "t3"]
    body.update(tags=[], tag_ids=[], tag_edit=dict(op="clear", base=["t1"]))
    assert ledger.client.patch(path, headers=ledger.headers, json=body).status_code == 409
    assert full(ledger, phone)["items"][0]["tagIds"] == ["t1", "t2", "t3"]


def test_name_only_rule_keeps_unregistered_labels_through_merge_and_execution(ledger):
    phone = app_session(ledger)
    assert push(ledger, phone, tag(), tag("t2"))["accepted"] == 2
    draft = sample()
    draft["data"]["transaction"]["tags"] = [" T1 ", "临时", "t2"]
    submit(ledger, draft, phone)
    intent = dict(action="merge", ids=["t1"], target="t2")
    preview = command(ledger, phone, **intent).json()
    assert (preview["rules"], preview["duplicates"]) == (1, 1)
    result = command(ledger, phone, **intent, preview=preview["preview"], operation_id=str(uuid4()))
    assert result.status_code == 200
    rule = ledger.client.get(route(ledger), headers=phone).json()["items"][0]
    tx_data = rule["data"]["rule"]["transaction"]
    assert tx_data["tags"] == ["t2", "临时"]
    assert tx_data.get("tag_ids") is None

    output = run(rules.execute_due_rules(now=datetime(2030, 1, 6, tzinfo=timezone.utc)))
    posted = output[0]["operation"]["sync_ids"]
    assert len(posted) == 1
    snapshot = full(ledger, phone)
    by_id = {item["syncId"]: item["name"] for item in snapshot["tags"]}
    assert [by_id[key] for key in snapshot["items"][0]["tagIds"]] == ["t2", "临时"]


def test_name_only_rule_survives_mobile_and_web_rename_and_targeted_delete(ledger):
    phone = app_session(ledger)
    assert push(ledger, phone, tag())["accepted"] == 1
    draft = sample()
    draft["data"]["transaction"]["tags"] = ["周一,上海", "t1"]
    before = submit(ledger, draft, phone)
    assert push(ledger, phone, tag(name="出差"))["accepted"] == 1
    path = f"/api/v1/write/ledgers/{ledger.ledger_id}/tags/t1"
    result = ledger.client.patch(
        path, headers=ledger.headers, json={"base_change_id": 0, "name": "差旅"}
    )
    assert result.status_code == 200
    rule = ledger.client.get(route(ledger), headers=phone).json()["items"][0]
    assert rule["revision"] == before["revision"] + 2
    assert rule["data"]["rule"]["transaction"]["tags"] == ["周一,上海", "差旅"]
    assert command(ledger, phone, action="clean", ids=["t1"]).status_code == 409
    intent = dict(action="delete", ids=["t1"])
    preview = command(ledger, phone, **intent).json()
    assert preview["rules"] == 1
    result = command(ledger, phone, **intent, preview=preview["preview"], operation_id=str(uuid4()))
    assert result.status_code == 200
    rule = ledger.client.get(route(ledger), headers=phone).json()["items"][0]
    assert rule["data"]["rule"]["transaction"]["tags"] == ["周一,上海"]
