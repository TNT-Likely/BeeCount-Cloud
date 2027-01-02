# Web 组件契约

`apps/web/src` 和 `packages/web-features/src` 的业务界面统一使用 `@beecount/ui`。新增交互或改动已有控件时，必须使用组件库。没有合适组件时，先在 `packages/ui/src/ui` 补齐可复用的实现，从 `packages/ui/src/index.ts` 导出，再接入页面。

| 交互 | 使用的组件 |
| --- | --- |
| 操作、图标按钮、可选择的标签 | `Button`，图标来自 `lucide-react`。仅图标的按钮提供可访问名称，切换按钮提供 `aria-pressed` |
| 文本、表单标题、勾选 | `Input`、`Textarea`、`Label`、`Checkbox` |
| 筛选、排序、单选目标 | `Select`、`SelectTrigger`、`SelectValue`、`SelectContent`、`SelectItem` |
| 更多操作、展开内容 | `DropdownMenu` 配合 `DropdownMenuTrigger asChild` 和 `Button`，折叠内容用 `Accordion` |
| 确认、输入、反馈 | `Dialog`、已有的 `ConfirmDialog`、`Alert`、`useToast` |

业务代码禁止直接使用浏览器原生表单控件、按钮、展开菜单和对话框，包括 `alert`、`confirm`、`prompt`。加 CSS、改用 `createElement`、给 `div` 加点击事件都不能替代组件。保留表单、导航、标题、链接等语义结构。组件库内部可使用语义 HTML 和 Radix 实现统一的外观、键盘操作和读屏支持。

卡片主操作与置顶、更多菜单等次操作分别聚焦，避免按钮嵌套。菜单应能用键盘打开、用 Escape 关闭并恢复焦点。提交前检查浅色、深色、窄屏、长文本、只读及禁用状态。

## 自动检查

在 `frontend` 下执行 `pnpm -C apps/web exec vitest run src/uiContract.test.ts`。常规 `pnpm test` 和 CI 的 `test:unit` 也会执行该检查。

检查使用 TypeScript 语法树识别 JSX 控件、直接创建原生控件的调用和浏览器弹窗调用。存量清单 [legacyNativeControls.json](apps/web/src/legacyNativeControls.json) 按文件、控件种类和起始节点指纹逐个匹配。每个条目只能匹配一次。迁移后按报错提示删除对应条目，最后一项迁移后删除文件条目。**清单只减不增**，不得为新功能添加例外或重新生成清单来通过检查。评审时还要核对组件的使用方式和真实界面。
