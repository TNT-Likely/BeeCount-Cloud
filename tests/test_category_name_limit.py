"""分类名称上限(BeeCount#741,Cloud 侧)。

新增 / 改名的名称 ≤ CATEGORY_NAME_MAX_LENGTH(码点计);存量超长分类在名称
未变化时照常可编辑;引用存量超长分类的交易写入、导入、MCP 记账不受连带影响。
"""
from __future__ import annotations

import json
from datetime import datetime, timezone
from types import SimpleNamespace
from unittest.mock import ANY

import pytest
from mcp.server.fastmcp.exceptions import ToolError
from sqlalchemy import select
from test_category_delete_validation import (
    _latest_change_id,
    _login_web,
    _register,
    _seed_ledger,
)
from test_category_parent_links import categories, create, push, write
from test_mcp_attachments import ledger as ledger
from test_mcp_attachments import run
from test_user_global_sync import _make_client

from src.category_names import (
    CATEGORY_NAME_MAX_LENGTH,
    CATEGORY_NAME_TOO_LONG_ERROR_CODE,
    CATEGORY_NAME_TOO_LONG_ERROR_TYPE,
    category_name_too_long,
)
from src.main import app
from src.mcp import capability_tools as capabilities
from src.mcp import server
from src.mcp.tools import read_tools as rt
from src.mcp.tools import write_tools as wt
from src.models import Ledger, MCPWriteOperation, ReadTxProjection, UserCategoryProjection
from src.services.import_data import ImportFieldMapping, apply_mapping, parse_csv_text
from src.services.import_data.cache import clear_all
from src.services.import_data.transformer import (
    CATEGORY_NAME_TOO_LONG_ERROR_CODE as IMPORT_CATEGORY_NAME_TOO_LONG_CODE,
)

LIMIT = CATEGORY_NAME_MAX_LENGTH
# 收紧之前(上限 255)由 Web / 导入 / MCP 建下的名称。
LEGACY_NAME = "这是早期通过CSV导入带进来的超长分类名称之一"
# 导入文件里这次会新建的超长分类名(24 个字)。
IMPORT_LONG_CATEGORY = "这是一个超过二十个字的全新分类名称来自导入文件"
# ZWJ 家庭 emoji:可见 1 个字符 = 5 个码点。
FAMILY_EMOJI = "\U0001f468\u200d\U0001f469\u200d\U0001f467"


@pytest.fixture
def workspace():
    client, sessions = _make_client()
    owner = _register(client, "category-name-limit@example.com")
    ledger_id = "L_CATEGORY_NAME_LIMIT"
    _seed_ledger(client, owner["access_token"], owner["device_id"], ledger_id)
    web = _login_web(client, "category-name-limit@example.com")
    try:
        yield client, web["access_token"], owner, ledger_id, sessions
    finally:
        app.dependency_overrides.clear()


def row_of(ws, sync_id):
    return next(c for c in categories(ws) if c["id"] == sync_id)


def seed_legacy_category(ws, name=LEGACY_NAME, sync_id="cat_legacy_long", **fields):
    """存量超长分类。/sync/push 不经过 write schema,是这类名称的真实来路。"""
    assert len(name) > LIMIT
    push(ws, sync_id, {"name": name, "kind": "expense", "level": 1, **fields})
    return sync_id


def create_tx(ws, ledger_id, sync_id, **extra):
    client, token, _, _, _ = ws
    response = client.post(
        f"/api/v1/write/ledgers/{ledger_id}/transactions",
        headers={"Authorization": f"Bearer {token}"},
        json={
            "base_change_id": _latest_change_id(client, token, ledger_id),
            "amount": 12.5,
            "happened_at": datetime.now(timezone.utc).isoformat(),
            "category_id": sync_id,
            "category_name": LEGACY_NAME,
            "category_kind": "expense",
            **extra,
        },
    )
    assert response.status_code == 200, response.text
    return response.json()["entity_id"]


def category_names_in_ledger(sessions, ledger_external_id):
    with sessions() as db:
        return [
            name
            for name in db.scalars(
                select(ReadTxProjection.category_name)
                .join(Ledger, Ledger.id == ReadTxProjection.ledger_id)
                .where(Ledger.external_id == ledger_external_id)
            )
        ]


def test_category_name_too_long_counts_code_points_after_trim():
    assert LIMIT == 20
    assert not category_name_too_long("餐" * LIMIT)
    assert category_name_too_long("餐" * (LIMIT + 1))
    assert not category_name_too_long(f"  {'餐' * LIMIT} ")
    # 名称未变化(存量超长分类)不算超限;变成另一个超长名字才算。
    assert not category_name_too_long(LEGACY_NAME, current_name=f" {LEGACY_NAME}")
    assert category_name_too_long(LEGACY_NAME + "二", current_name=LEGACY_NAME)
    assert category_name_too_long(LEGACY_NAME)


@pytest.mark.parametrize(
    ("label", "at_limit", "over_limit"),
    [
        ("hanzi", "餐" * LIMIT, "餐" * (LIMIT + 1)),
        ("ascii", "a" * LIMIT, "a" * (LIMIT + 1)),
        # 服务端按码点计:emoji 也是 20 个通过、21 个被拒。
        ("emoji", "😀" * LIMIT, "😀" * (LIMIT + 1)),
        # 已知残余差异:4 个家庭 emoji(20 码点)通过,5 个(25 码点)被拒 ——
        # App / Web 表单按可见字符计,同样的 5 个在客户端仍在 20 以内。
        ("zwj-family-emoji", FAMILY_EMOJI * 4, FAMILY_EMOJI * 5),
    ],
)
def test_create_accepts_limit_and_rejects_one_over(workspace, label, at_limit, over_limit):
    assert len(at_limit) == LIMIT and len(over_limit) > LIMIT
    assert write(workspace, "POST", name=at_limit, kind="expense", level=1).status_code == 200

    response = write(workspace, "POST", name=over_limit, kind="expense", level=1)
    assert response.status_code == 422, response.text
    body = response.json()
    assert body["error"]["code"] == "VALIDATION_ERROR"
    [error] = body["validation"]
    assert error["loc"] == ["body", "name"]
    assert f"at most {LIMIT} characters" in error["msg"]
    # 机器可读的原因:网页据此给出本地化提示,而不是通用的「操作失败」。
    assert error["type"] == CATEGORY_NAME_TOO_LONG_ERROR_TYPE
    assert error["ctx"] == {"max_length": LIMIT}
    assert [c["name"] for c in categories(workspace)] == [at_limit]


def test_create_limit_measures_trimmed_name_and_blank_name_is_unchanged(workspace):
    at_limit = "餐" * LIMIT
    assert (
        write(workspace, "POST", name=f"  {at_limit}  ", kind="expense", level=1).status_code == 200
    )
    assert [c["name"] for c in categories(workspace)] == [at_limit]

    # 首尾空白不计入;可见字数超了一个就拒。
    response = write(workspace, "POST", name=f"  {'面' * (LIMIT + 1)}  ", kind="expense", level=1)
    assert response.status_code == 422, response.text

    # 纯空白仍走原有的 mutator 校验,状态码不因本次收紧而变。
    response = write(workspace, "POST", name="   ", kind="expense", level=1)
    assert response.status_code == 400, response.text
    assert response.json()["error"]["code"] == "WRITE_VALIDATION_FAILED"


def test_update_keeps_legacy_long_category_editable_when_name_is_unchanged(workspace):
    sync_id = seed_legacy_category(workspace)
    row = row_of(workspace, sync_id)
    assert len(row["name"]) > LIMIT

    # Web 表单保存时把整个表单原样回传,包括没改动的 name。
    response = write(
        workspace, "PATCH", f"/{sync_id}",
        name=LEGACY_NAME, kind=row["kind"], level=row["level"], sort_order=2,
        icon="restaurant", icon_type="material", parent_name=None, parent_sync_id=None,
    )
    assert response.status_code == 200, response.text
    row = row_of(workspace, sync_id)
    assert (row["name"], row["icon"], row["sort_order"]) == (LEGACY_NAME, "restaurant", 2)

    # 名称两侧带空白也视为未变化(先 strip 再比,与落库口径一致)。
    response = write(workspace, "PATCH", f"/{sync_id}", name=f"  {LEGACY_NAME} ", sort_order=3)
    assert response.status_code == 200, response.text

    # 不带 name 的局部更新同样放行。
    assert write(workspace, "PATCH", f"/{sync_id}", icon="coffee").status_code == 200
    row = row_of(workspace, sync_id)
    assert (row["name"], row["icon"], row["sort_order"]) == (LEGACY_NAME, "coffee", 3)


@pytest.mark.parametrize("new_name_index", [0, 1, 2])
def test_update_rejects_new_name_over_limit(workspace, new_name_index):
    sync_id = seed_legacy_category(workspace)
    new_names = {
        0: "面" * (LIMIT + 1),  # 换成另一个超长名字
        1: LEGACY_NAME + "二",  # 更长
        2: LEGACY_NAME[:-1],  # 变短了但仍在 20 以上
    }
    response = write(
        workspace, "PATCH", f"/{sync_id}", name=new_names[new_name_index], icon="coffee"
    )
    assert response.status_code == 400, response.text
    body = response.json()
    # 专属 code(不是笼统的 WRITE_VALIDATION_FAILED):网页据此给出具体原因。
    assert body["error"]["code"] == CATEGORY_NAME_TOO_LONG_ERROR_CODE
    assert f"at most {LIMIT} characters" in body["error"]["message"]
    assert row_of(workspace, sync_id)["name"] == LEGACY_NAME
    assert row_of(workspace, sync_id)["icon"] != "coffee"


def test_create_category_mutator_refuses_overlong_names_as_last_resort():
    """写接口在 schema 层、导入在预览阶段先拦;mutator 保证没有入口能绕过。"""
    from src.snapshot_mutator import create_category as mutate_create_category

    empty = {"items": [], "count": 0}
    with pytest.raises(ValueError, match=f"at most {LIMIT} characters"):
        mutate_create_category(empty, {"name": IMPORT_LONG_CATEGORY, "kind": "expense"})
    target, sync_id = mutate_create_category(empty, {"name": "餐" * LIMIT, "kind": "expense"})
    assert sync_id.startswith("cat_") and target["categories"][0]["name"] == "餐" * LIMIT


def test_update_rejects_new_name_over_limit_for_normal_category(workspace):
    sync_id = create(workspace, "餐饮")
    response = write(workspace, "PATCH", f"/{sync_id}", name="餐" * (LIMIT + 1))
    assert response.status_code == 400, response.text
    assert row_of(workspace, sync_id)["name"] == "餐饮"
    assert write(workspace, "PATCH", f"/{sync_id}", name="餐" * LIMIT).status_code == 200
    assert row_of(workspace, sync_id)["name"] == "餐" * LIMIT


def test_legacy_long_category_renames_within_limit_and_cascades_across_ledgers(workspace):
    client, token, owner, ledger_id, sessions = workspace
    second_ledger = "L_CATEGORY_NAME_LIMIT_2"
    _seed_ledger(client, owner["access_token"], owner["device_id"], second_ledger)
    sync_id = seed_legacy_category(workspace)
    child = create(workspace, "子分类", level=2, parent_sync_id=sync_id)
    create_tx(workspace, ledger_id, sync_id)
    create_tx(workspace, second_ledger, sync_id)

    new_name = "餐" * LIMIT
    response = write(workspace, "PATCH", f"/{sync_id}", name=new_name)
    assert response.status_code == 200, response.text

    assert row_of(workspace, sync_id)["name"] == new_name
    assert row_of(workspace, child)["parent_name"] == new_name
    assert row_of(workspace, child)["parent_sync_id"] == sync_id
    for target in (ledger_id, second_ledger):
        assert category_names_in_ledger(sessions, target) == [new_name]


def test_transactions_referencing_legacy_long_category_keep_writing(workspace):
    client, token, _, ledger_id, sessions = workspace
    sync_id = seed_legacy_category(workspace)
    tx_id = create_tx(workspace, ledger_id, sync_id)

    response = client.patch(
        f"/api/v1/write/ledgers/{ledger_id}/transactions/{tx_id}",
        headers={"Authorization": f"Bearer {token}"},
        json={
            "base_change_id": _latest_change_id(client, token, ledger_id),
            "category_id": sync_id,
            "category_name": LEGACY_NAME,
            "category_kind": "expense",
            "note": "later edit",
        },
    )
    assert response.status_code == 200, response.text

    response = client.post(
        f"/api/v1/write/ledgers/{ledger_id}/transactions/batch",
        headers={"Authorization": f"Bearer {token}"},
        json={
            "base_change_id": _latest_change_id(client, token, ledger_id),
            "auto_ai_tag": False,
            "transactions": [{
                "amount": 7,
                "happened_at": datetime.now(timezone.utc).isoformat(),
                "category_id": sync_id,
                "category_name": LEGACY_NAME,
                "category_kind": "expense",
            }],
        },
    )
    assert response.status_code == 200, response.text

    # 单笔新建 + 批量新建(中间那次 PATCH 改的是同一笔)。
    assert category_names_in_ledger(sessions, ledger_id) == [LEGACY_NAME] * 2


def test_import_rows_referencing_legacy_long_category_keep_working(workspace):
    clear_all()
    client, token, _, ledger_id, sessions = workspace
    seed_legacy_category(workspace)
    csv = f"类型,金额,时间,分类,备注\n支出,35.00,2024-05-01 12:30,{LEGACY_NAME},合成数据\n"
    headers = {"Authorization": f"Bearer {token}"}

    upload = client.post(
        "/api/v1/import/upload",
        files={"file": ("legacy.csv", csv.encode("utf-8"), "text/csv")},
        data={"target_ledger_id": ledger_id},
        headers=headers,
    )
    assert upload.status_code == 200, upload.text
    # 导入预览认得这个既有分类,不会试图再建一个。
    assert LEGACY_NAME in upload.json()["stats"]["categories"]["matched_names"]

    done = client.post(f"/api/v1/import/{upload.json()['import_token']}/execute", headers=headers)
    assert "event: error" not in done.text, done.text
    assert "event: complete" in done.text, done.text
    assert category_names_in_ledger(sessions, ledger_id) == [LEGACY_NAME]
    assert len(row_of(workspace, "cat_legacy_long")["name"]) > LIMIT
    clear_all()


IMPORT_MAPPING = ImportFieldMapping(
    tx_type="类型", amount="金额", happened_at="时间",
    category_name="一级分类", subcategory_name="二级分类",
)
IMPORT_ROWS = (
    f"支出,10,2024-05-01 10:00,{IMPORT_LONG_CATEGORY},",  # L2 一级超长,账本里没有
    f"支出,20,2024-05-02 10:00,{LEGACY_NAME},",  # L3 一级超长,但账本里已有
    f"支出,30,2024-05-03 10:00,餐饮,{IMPORT_LONG_CATEGORY}",  # L4 二级超长
    f"收入,40,2024-05-04 10:00,{IMPORT_LONG_CATEGORY},",  # L5 收入域没有同名分类
    f"转账,50,2024-05-05 10:00,{IMPORT_LONG_CATEGORY},",  # L6 转账不建分类
    "支出,60,2024-05-06 10:00,餐饮,",  # L7 正常
)
IMPORT_CODE = IMPORT_CATEGORY_NAME_TOO_LONG_CODE


def import_errors(existing_category_keys):
    data = parse_csv_text(raw_text="类型,金额,时间,一级分类,二级分类\n" + "\n".join(IMPORT_ROWS) + "\n")
    txs, errors, _ = apply_mapping(
        rows=data.rows, mapping=IMPORT_MAPPING, existing_category_keys=existing_category_keys
    )
    return txs, errors


def test_import_transform_reports_overlong_new_category_per_row():
    txs, errors = import_errors({(LEGACY_NAME, "expense")})
    assert [(e.code, e.row_number, e.field_name) for e in errors] == [
        (IMPORT_CODE, 2, "category_name"),
        (IMPORT_CODE, 4, "subcategory_name"),
        (IMPORT_CODE, 5, "category_name"),
    ]
    assert all(IMPORT_LONG_CATEGORY in e.message for e in errors)
    # 出错的行不进 txs;引用既有超长分类的行、转账行、正常行照常可导入。
    assert [tx.source_row_number for tx in txs] == [3, 6, 7]

    # 还不知道导入到哪个账本(None)时不校验:选好账本会重新预览。
    assert import_errors(None)[1] == []


def import_csv_upload(workspace, csv, *, target=True):
    client, token, _, ledger_id, _ = workspace
    response = client.post(
        "/api/v1/import/upload",
        files={"file": ("names.csv", csv.encode("utf-8"), "text/csv")},
        data={"target_ledger_id": ledger_id} if target else {},
        headers={"Authorization": f"Bearer {token}"},
    )
    assert response.status_code == 200, response.text
    return response.json()


def sse_events(text):
    events = []
    for block in text.split("\n\n"):
        lines = block.splitlines()
        event = next((line[6:].strip() for line in lines if line.startswith("event:")), "")
        data = "".join(line[5:].strip() for line in lines if line.startswith("data:"))
        if event:
            events.append((event, json.loads(data)))
    return events


def test_import_preview_reports_overlong_new_category_and_execute_refuses(workspace):
    clear_all()
    client, token, _, ledger_id, sessions = workspace
    seed_legacy_category(workspace)
    csv = "类型,金额,时间,分类\n" + "\n".join([
        f"支出,10,2024-05-01 10:00,{IMPORT_LONG_CATEGORY}",
        f"支出,20,2024-05-02 10:00,{LEGACY_NAME}",
        f"支出,30,2024-05-03 10:00,{IMPORT_LONG_CATEGORY}",
    ]) + "\n"
    headers = {"Authorization": f"Bearer {token}"}

    summary = import_csv_upload(workspace, csv)
    stats = summary["stats"]
    # 预览阶段按行报错;引用既有超长分类的那一行不受影响。
    assert [(e["code"], e["row_number"], e["field_name"]) for e in stats["parse_errors"]] == [
        (IMPORT_CODE, 2, "category_name"),
        (IMPORT_CODE, 4, "category_name"),
    ]
    assert stats["parse_errors_total"] == 2 and stats["total_rows"] == 1
    assert IMPORT_LONG_CATEGORY not in stats["categories"]["new_names"]
    assert LEGACY_NAME in stats["categories"]["matched_names"]

    # 执行沿用现有「预览 → 执行」机制:开事务前重跑同一套行校验,有错就整单不执行。
    done = client.post(f"/api/v1/import/{summary['import_token']}/execute", headers=headers)
    assert sse_events(done.text)[0] == (
        "error",
        {"code": IMPORT_CODE, "row_number": 2, "field_name": "category_name",
         "message": stats["parse_errors"][0]["message"], "raw_line": ANY, "total_errors": 2},
    )
    assert [event for event, _ in sse_events(done.text)] == ["error"]
    assert [c["name"] for c in categories(workspace)] == [LEGACY_NAME]
    assert category_names_in_ledger(sessions, ledger_id) == []
    clear_all()


def test_import_without_target_ledger_defers_category_name_check(workspace):
    clear_all()
    client, token, _, ledger_id, _ = workspace
    csv = f"类型,金额,时间,分类\n支出,10,2024-05-01 10:00,{IMPORT_LONG_CATEGORY}\n"
    headers = {"Authorization": f"Bearer {token}"}

    # 还没选账本时无法区分「新建」与「已有」,先不报,避免误报。
    summary = import_csv_upload(workspace, csv, target=False)
    assert summary["target_ledger_id"] is None
    assert summary["stats"]["parse_errors_total"] == 0

    # 选好账本重新预览,按行报出来。
    preview = client.post(
        f"/api/v1/import/{summary['import_token']}/preview",
        headers=headers,
        json={"target_ledger_id": ledger_id},
    )
    assert preview.status_code == 200, preview.text
    assert [(e["code"], e["row_number"]) for e in preview.json()["stats"]["parse_errors"]] == [
        (IMPORT_CODE, 2)
    ]
    clear_all()


def test_import_preview_reports_overlong_new_category_for_excel_too(workspace):
    """Excel 与 CSV 走同一个 transformer,预览同样按行报。"""
    import io

    from openpyxl import Workbook

    clear_all()
    client, token, _, ledger_id, _ = workspace
    workbook = Workbook()
    sheet = workbook.active
    sheet.append(["类型", "金额", "时间", "分类"])
    sheet.append(["支出", 10, "2024-05-01 10:00", IMPORT_LONG_CATEGORY])
    sheet.append(["支出", 20, "2024-05-02 10:00", "餐饮"])
    buffer = io.BytesIO()
    workbook.save(buffer)

    response = client.post(
        "/api/v1/import/upload",
        files={"file": ("names.xlsx", buffer.getvalue(),
                        "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet")},
        data={"target_ledger_id": ledger_id},
        headers={"Authorization": f"Bearer {token}"},
    )
    assert response.status_code == 200, response.text
    stats = response.json()["stats"]
    assert [(e["code"], e["row_number"]) for e in stats["parse_errors"]] == [(IMPORT_CODE, 2)]
    assert stats["total_rows"] == 1 and stats["categories"]["new_names"] == ["餐饮"]
    clear_all()


def mcp_context(ctx, scopes=("mcp:read", "mcp:write")):
    return SimpleNamespace(
        request_context=SimpleNamespace(
            request=SimpleNamespace(
                scope={"bc_mcp_user": ctx.user, "bc_mcp_scopes": set(scopes)}
            )
        )
    )


def seed_mcp_legacy_category(ctx, sync_id="cat_legacy_long"):
    with ctx.sessions() as db:
        db.add(UserCategoryProjection(
            user_id=ctx.user.id, sync_id=sync_id, name=LEGACY_NAME, kind="expense", level=1,
        ))
        db.commit()
    return sync_id


def mcp_category(ctx, sync_id):
    return next(c for c in rt.list_categories(ctx.user) if c["id"] == sync_id)


def test_mcp_create_category_tool_layer_enforces_the_limit(ledger):
    tool = server.mcp._tool_manager._tools["create_category"]
    # 上限写进入参 schema,LLM 调用前就能看到。
    assert tool.parameters["properties"]["name"]["maxLength"] == LIMIT

    with pytest.raises(ToolError, match=f"at most {LIMIT} characters"):
        run(tool.run({"name": "x" * (LIMIT + 1), "ledger_id": ledger.ledger_id},
                     context=mcp_context(ledger)))
    assert not any(c["name"].startswith("x") for c in rt.list_categories(ledger.user))

    created = run(tool.run({"name": f" {'y' * LIMIT} ", "ledger_id": ledger.ledger_id},
                           context=mcp_context(ledger)))
    assert created["name"] == "y" * LIMIT
    assert mcp_category(ledger, created["sync_id"])["name"] == "y" * LIMIT


def test_mcp_manage_category_rejects_long_new_name_with_a_clear_error(ledger):
    with pytest.raises(ValueError, match=f"category name must be at most {LIMIT} characters"):
        run(capabilities.manage_category(
            ledger.user, action="create", ledger_id=ledger.ledger_id,
            data=capabilities.CategoryFields(name="餐" * (LIMIT + 1), kind="expense"),
        ))
    assert not any(c["name"].startswith("餐") for c in rt.list_categories(ledger.user))
    # 被拒的请求不落操作记录:错误要在保存计划之前就返回给调用方。
    with ledger.sessions() as db:
        assert db.scalars(select(MCPWriteOperation)).all() == []

    created = run(capabilities.manage_category(
        ledger.user, action="create", ledger_id=ledger.ledger_id,
        data=capabilities.CategoryFields(name="餐" * LIMIT, kind="expense"),
    ))
    assert created["status"] == "completed"


def test_mcp_manage_category_update_allows_unchanged_legacy_long_name(ledger):
    sync_id = seed_mcp_legacy_category(ledger)

    updated = run(capabilities.manage_category(
        ledger.user, action="update", ledger_id=ledger.ledger_id, category_id=sync_id,
        data=capabilities.CategoryFields(name=LEGACY_NAME, icon="restaurant"),
    ))
    assert updated["status"] == "completed", updated
    assert (mcp_category(ledger, sync_id)["name"], mcp_category(ledger, sync_id)["icon"]) == (
        LEGACY_NAME, "restaurant",
    )

    with pytest.raises(ValueError, match=f"category name must be at most {LIMIT} characters"):
        run(capabilities.manage_category(
            ledger.user, action="update", ledger_id=ledger.ledger_id, category_id=sync_id,
            data=capabilities.CategoryFields(name="面" * (LIMIT + 1)),
        ))
    assert mcp_category(ledger, sync_id)["name"] == LEGACY_NAME


def test_mcp_transaction_referencing_legacy_long_category_keeps_writing(ledger):
    sync_id = seed_mcp_legacy_category(ledger)
    created = run(wt.create_transaction(
        ledger.user, amount=18, category=LEGACY_NAME, category_id=sync_id,
        happened_at="2026-01-02T12:00:00+08:00", ledger_id=ledger.ledger_id,
    ))
    assert created["status"] == "created", created
    assert rt.get_transaction(ledger.user, created["sync_ids"][0])["category_name"] == LEGACY_NAME


def test_mcp_bookkeeping_context_advertises_the_same_category_name_limit(ledger):
    context = capabilities.get_bookkeeping_context(ledger.user, ledger.ledger_id)
    assert context["max_category_name_length"] == LIMIT
