# 贡献指南 / Contributing

感谢你对 BeeCount Cloud 的关注！欢迎通过 Issue 反馈问题、通过 Pull Request 贡献代码。

## 提交 PR

1. Fork 本仓库并创建特性分支，开发环境与运行方式见 [README](README.md)；
2. **先对齐再动大改动**：较大功能、数据库 Schema / Alembic 迁移或同步协议改动（S3/S4 级）请先在 Issue 中与维护者对齐方案，再动手编码提 PR，避免返工；
3. **标题规范**：PR 标题须使用中文 [Conventional Commits](https://www.conventionalcommits.org/zh-hans/v1.0.0/)（如 `feat(sync): ...`、`fix(web): ...`），末尾不加标点；
4. **分层自测要求**：
   - 纯文档 / `.github` 维护改动（Tier S）无需运行重型后端/前端测试；
   - 后端 / API 改动（Tier A）请运行相关 `pytest` / `ruff` / `mypy` 检查并说明结果；Web 前端界面改动（Tier B）请遵守 [Web 组件契约](frontend/README.md)，同时验证 `pnpm build` / `pnpm test` 并建议附前后对照截图；
   - 如受本地环境限制某项未能执行，请**保持 `[ ]` 未勾选**，并勾选「不适用或未执行」注明原因，切勿勾选 `[x]` 后又标注未执行；
5. 在 PR 描述中说明变更内容与动机，并勾选 PR 模板中的贡献者许可条款确认框。

## 贡献者许可条款（Contributor License Terms）

BeeCount Cloud 采用 GNU Affero General Public License v3.0 only（`AGPL-3.0-only`，见 [LICENSE](LICENSE)），并由项目维护者保留提供书面商业例外授权与独立运营官方服务的权利。为使项目与维护模式可持续，向本仓库提交贡献（PR / patch / 翻译等）即表示你同意：

1. 你的贡献以仓库 [LICENSE](LICENSE)（`AGPL-3.0-only`）授权；
2. 你授予项目维护者（sunxiao / [TNT-Likely](https://github.com/TNT-Likely)）一项**非独占、永久、不可撤销、免费、全球范围**的权利，可以任何条款（包括商业许可条款）使用、修改、分发及**再许可**你的贡献；
3. 你确认贡献是你的原创作品，或你有权按上述条款提交。

你保留自己贡献的著作权，这不是版权转让。若不同意上述条款，请不要提交贡献。

---

## Contributing (English)

Thanks for your interest in BeeCount Cloud! Issues and pull requests are welcome.

### Submitting a PR

1. Fork the repository and create a feature branch (see [README](README.md) for development setup);
2. **Align large changes in an Issue first**: for larger features, database schema / Alembic migrations, or sync protocol changes (S3/S4), please open an Issue and align on the design with the maintainer before coding a PR;
3. **PR title convention**: PR titles must follow Chinese [Conventional Commits](https://www.conventionalcommits.org/) (e.g. `feat(sync): ...`, `fix(web): ...`) with no trailing punctuation;
4. **Tiered self-test expectations**:
   - Docs / `.github`-only maintenance PRs (Tier S) can skip heavy backend/frontend test suites;
   - Backend / API changes (Tier A) should run relevant `pytest` / `ruff` / `mypy` checks and report results; Web UI changes (Tier B) must follow the [Web component contract](frontend/README.md) and verify `pnpm build` / `pnpm test` and ideally attach before/after screenshots;
   - If local environment limitations prevent running a check, **keep `[ ]` unchecked** and check "N/A or not run" with your reason instead of checking `[x]`;
5. Describe the what & why in your PR body, and check the Contributor License Terms box in the PR template.

### Contributor License Terms

BeeCount Cloud is licensed under the GNU Affero General Public License v3.0 only (`AGPL-3.0-only`, see [LICENSE](LICENSE)), while the project maintainer retains the right to offer written commercial license exceptions and operate official services. To keep the project sustainable, by submitting a contribution (PR / patch / translation, etc.) to this repository, you agree that:

1. Your contribution is licensed under the repository [LICENSE](LICENSE) (`AGPL-3.0-only`);
2. You grant the project maintainer (sunxiao / [TNT-Likely](https://github.com/TNT-Likely)) a **non-exclusive, perpetual, irrevocable, royalty-free, worldwide** right to use, modify, distribute and **sublicense** your contribution under any terms, including commercial license terms;
3. Your contribution is your original work, or you have the right to submit it under these terms.

You retain the copyright of your contribution — this is not a copyright assignment. If you do not agree with these terms, please do not submit contributions.
