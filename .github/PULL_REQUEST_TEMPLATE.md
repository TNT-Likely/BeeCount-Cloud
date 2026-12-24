<!-- 创建与更新 PR 请遵守 BeeCount 家族 PR 规范（质量规范见 https://github.com/TNT-Likely/BeeCount/blob/main/.agents/skills/beecount-pr/references/pr-quality.md ） / Please follow the BeeCount family PR guidelines when creating or updating a PR (see https://github.com/TNT-Likely/BeeCount/blob/main/.agents/skills/beecount-pr/references/pr-quality.md) -->
<!-- 外部贡献提示：PR 标题请用中文 Conventional Commits（如 feat(sync): ...）；较大功能、数据库迁移或同步协议改动请先在 Issue 对齐方案再提 PR。纯文档/.github（Tier S）可免重型测试，代码/前端改动（Tier A/B）请如实填写自测，本地无法执行的项保持 [ ] 并注明原因。
External contributor tip: use Chinese Conventional Commits for PR titles (e.g. feat(sync): ...); align larger features, DB migrations, or sync protocol changes in an Issue before coding. Docs/.github-only PRs (Tier S) skip heavy tests; code/Web UI PRs (Tier A/B) require truthful self-test notes—keep [ ] with reason if blocked locally. -->

## 变更说明 / What & Why

<!-- 这个 PR 做了什么、为什么这么做（建议从用户可见结果写起；多问题按场景列明触发条件、旧行为、原因与修复）/ What does this PR do, and why (start with user-visible impact; for multi-issue PRs list trigger, old behavior, cause, and fix per scenario) -->

## 关联 Issue / Related Issue

<!-- 完整解决默认分支问题用 Closes #123；部分覆盖或前置依赖请用普通引用并说明范围；没有可删除本节 / Use Closes #123 when fully resolved on base; use plain links with scope notes for partial/dependent work; remove this section if none -->

## 自测情况 / Self-tested

<!-- 按实际完成情况如实勾选；不适用（如纯文档/维护改动）或未执行的项请明确标注“不适用”或“未执行”及原因 / Check truthfully; explicitly mark "N/A" or "not run" with reason for inapplicable (e.g. docs/maintenance) or unexecuted items -->

- **实测基线与候选提交 / Baseline & Candidate**：<!-- 填写实测基线 SHA 或版本号，以及候选提交 SHA 或版本号（不适用请注明原因）/ Fill in tested baseline SHA/version and candidate SHA/version (or mark "N/A" with reason) -->
- 验证类型（按实际完成情况如实勾选；不适用或未执行的明确标注）/ Verification type (check truthfully as completed; mark N/A or not run):
  - [ ] 后端测试通过（`pytest`，不适用 / 未执行：） / Backend tests pass (`pytest`, N/A / not run: )
  - [ ] 前端构建与测试通过（`pnpm build` / `pnpm test`，如涉及前端；不适用 / 未执行：） / Frontend build & tests pass (`pnpm build` / `pnpm test`, if frontend is touched; N/A / not run: )
  - [ ] 本地运行验证（写明环境与口径，如 Docker / SQLite / PostgreSQL、API 或 Web 入口；不适用 / 未执行：） / Verified by running locally (specify env & scope, e.g. Docker / SQLite / PostgreSQL, API or Web entry; N/A / not run: )
  - [ ] 不适用或未执行（说明原因）/ N/A or not run (reason: )
- [ ] UI 或可见行为变更（接口行为、页面）：已附同条件前后对照证据——接口行为用同口径请求/响应或脱敏日志摘要对照，页面用并排截图（动态/交互类优先附短录屏或 GIF），并标注实测环境与数据（不适用：） / UI or visible behavior changes (API behavior or web pages): before/after evidence under identical conditions attached — matching-scope request/response or redacted log summaries for API behavior, side-by-side screenshots (prefer short video/GIF for motion/interaction) for pages, with tested env & data labeled (N/A: )

## 贡献者许可条款 / Contributor License Terms

- [ ] 我已阅读并同意贡献者许可条款 / I have read and agree to the [Contributor License Terms](../CONTRIBUTING.md#贡献者许可条款contributor-license-terms)
