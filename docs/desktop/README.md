# BeeCount Desktop 规划文档

状态为已确认方案，实际实现和残余缺口见 R2_R4_VALIDATION_REPORT.md。

BeeCount Desktop 是 BeeCount Cloud 的桌面产品入口，支持本地 Cloud 和远程 Cloud 两种运行模式。

## 文档目录

- [产品简报](00-product-brief.md)
- [总体架构](01-architecture.md)
- [运行模式](02-runtime-modes.md)
- [Gateway 协议](03-gateway-protocol.md)
- [实例与存储](04-instance-and-storage.md)
- [本地 Cloud 生命周期](05-local-cloud-lifecycle.md)
- [远程兼容性](06-remote-compatibility.md)
- [数据迁移](07-data-migration.md)
- [安全威胁模型](08-security-threat-model.md)
- [打包与发布](09-packaging-release.md)
- [质量保证](10-qa-plan.md)
- [局域网共享](11-lan-sharing.md)
- [支持与诊断](12-support-runbook.md)
- [版本策略与发布关系](VERSIONING_AND_RELEASE.md)
- [R1 技术验证报告](R1_VALIDATION_REPORT.md)
- [Roadmap](ROADMAP.md)
- [迭代计划](ITERATION_PLAN.md)
- [架构决策记录](DECISIONS.md)
- [发布检查清单](RELEASE_CHECKLIST.md)

## 总体方案

```text
BeeCount Desktop
├── 本地 UI
├── 本地 Rust Gateway
├── Local Cloud 模式
│   └── FastAPI/Python sidecar + SQLite
└── Remote Cloud 模式
    └── 远端 Cloud API / WebSocket
```

桌面端始终加载本地打包的 React UI。Gateway 负责提供静态资源，并把 `/api/*` 和 `/ws` 转发到本地 Cloud 或远程 Cloud。

## 当前范围

本目录只沉淀产品、架构、发布和验收计划，不包含实现代码。所有文档标记为草案，确认后再进入 R1 技术验证。
