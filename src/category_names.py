"""分类名称长度上限 —— App / Web 表单 / 后端 / MCP / 导入共用的唯一口径。

- 计数单位是 Unicode 码点(Python ``len``),按去掉首尾空白后的名称计,与
  ``snapshot_mutator._normalize_name`` 的落库口径一致。
- App 与 Web 表单按「用户可见字符」(grapheme)计数。ZWJ 组合 emoji、带变体
  选择符 / 肤色修饰的 emoji 是「一个可见字符占多个码点」,这类输入在服务端
  可能比客户端更早被拒 —— 已知残余差异。
- 只约束「新名字」:存量超长分类(早期 Web / 导入 / MCP 带入)在名称未变化时
  不受影响,仍可改图标 / 排序 / 父级,交易与导入也照常引用它。
- 入口分工:写接口在 schema 层拦(422,带机器可读 type);改名在
  ``snapshot_mutator.update_category`` 比对旧名后拦(400,带专属 code);导入在
  预览阶段按行报错;``snapshot_mutator.create_category`` 兜底。``/sync/push``
  不校验。
"""
from __future__ import annotations

from pydantic_core import PydanticCustomError

CATEGORY_NAME_MAX_LENGTH = 20
CATEGORY_NAME_LIMIT_MESSAGE = (
    f"category name must be at most {CATEGORY_NAME_MAX_LENGTH} characters"
)
# 网页按这两个标识把错误本地化:新建是 422 的 validation[].type,改名是 400 的 error.code。
CATEGORY_NAME_TOO_LONG_ERROR_TYPE = "category_name_too_long"
CATEGORY_NAME_TOO_LONG_ERROR_CODE = "CATEGORY_NAME_TOO_LONG"


def category_name_too_long(name: str, *, current_name: str | None = None) -> bool:
    """``name`` 作为新名字是否超过上限。

    ``current_name`` 是该分类当前(库里)的名称:传入且与新名字相同时视为
    「名称未变化」,一律放行。新建时传 ``None``。
    """
    normalized = name.strip()
    if len(normalized) <= CATEGORY_NAME_MAX_LENGTH:
        return False
    return current_name is None or normalized != current_name.strip()


def category_name_limit_error() -> PydanticCustomError:
    """给 pydantic 校验器抛的错:``type`` 机器可读,``ctx`` 带上限数字。"""
    return PydanticCustomError(
        CATEGORY_NAME_TOO_LONG_ERROR_TYPE,
        CATEGORY_NAME_LIMIT_MESSAGE,
        {"max_length": CATEGORY_NAME_MAX_LENGTH},
    )
