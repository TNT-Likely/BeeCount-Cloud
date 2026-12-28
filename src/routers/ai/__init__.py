"""AI 子路由聚合。

- A1: /ask — 文档 Q&A,见 .docs/web-cmdk-ai-doc-search.md
- B2: /parse-tx-image — 截图记账,见 .docs/web-cmdk-ai-paste-screenshot.md
- B3: /parse-tx-text — 文字记账,见 .docs/web-cmdk-ai-paste-text.md
- /discover-models — 上游 `/models` 代理发现与国内合规过滤
- /test-provider — 服务商/模型连通性测试
"""
from fastapi import APIRouter

from . import ask, discover_models, parse_tx_image, parse_tx_text, test_provider

router = APIRouter()
router.include_router(ask.router)
router.include_router(discover_models.router)
router.include_router(parse_tx_image.router)
router.include_router(parse_tx_text.router)
router.include_router(test_provider.router)

__all__ = ["router"]
