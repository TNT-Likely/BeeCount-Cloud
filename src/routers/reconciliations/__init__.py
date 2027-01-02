from fastapi import APIRouter

from . import drafts, reports

router = APIRouter()
router.include_router(drafts.router)
router.include_router(reports.router)
