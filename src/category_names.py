"""分类名称长度上限 —— App / Web 表单 / 后端 / MCP 共用的唯一口径。

- 计数单位是 Unicode 码点(Python ``len``),按去掉首尾空白后的名称计,与
  ``snapshot_mutator._normalize_name`` 的落库口径一致。
- App 与 Web 表单按「用户可见字符」(grapheme)计数。ZWJ 组合 emoji、带变体
  选择符 / 肤色修饰的 emoji 是「一个可见字符占多个码点」,这类输入在服务端
  可能比客户端更早被拒 —— 已知残余差异。
- 只约束「新名字」:存量超长分类(早期 Web / 导入 / MCP 带入)在名称未变化时
  不受影响,仍可改图标 / 排序 / 父级。
"""
from __future__ import annotations

CATEGORY_NAME_MAX_LENGTH = 20
CATEGORY_NAME_LIMIT_MESSAGE = (
    f"category name must be at most {CATEGORY_NAME_MAX_LENGTH} characters"
)


def category_name_too_long(name: str, *, current_name: str | None = None) -> bool:
    """``name`` 作为新名字是否超过上限。

    ``current_name`` 是该分类当前(库里)的名称:传入且与新名字相同时视为
    「名称未变化」,一律放行。新建时传 ``None``。
    """
    normalized = name.strip()
    if len(normalized) <= CATEGORY_NAME_MAX_LENGTH:
        return False
    return current_name is None or normalized != current_name.strip()
