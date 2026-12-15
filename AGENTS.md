# Vaultine — 项目约定（永久记忆）

本文件是**本项目长期生效的开发约定**，任何修改前都必须遵守。新增约定直接追加到这里。

## 1. 项目结构

- `src/`：Rust + axum 后端（REST `/api/*`、S3 路径风格、静态资源托管），单端口 `9000`。
- `web-next/`：**当前使用的前端**（React 19 + Vite + Tailwind CSS v4 + shadcn/ui `base-nova` 风格），构建产物 `web-next/dist` 由后端托管。
- `web/`：旧前端，仅作历史参考，不再维护、不再托管。
- `data/`：运行期对象存储目录与 `.master_key`；`logs/`：运行日志；`run-local.ps1`：本机（非 Docker）启动脚本。

## 2. UI 组件：只用 shadcn/ui，且必须用 MCP 生成

- **唯一 UI 组件来源**：`web-next/src/components/ui/*`（shadcn/ui）。禁止引入其它组件库（HeroUI、MUI、Chakra、antd 等），禁止直接手写 Radix/Base UI 基础组件替代它们。
- **必须通过 shadcn MCP 获取/生成组件**，不允许凭记忆手写组件代码。标准流程（在 `execute` 中调用）：
  1. `tools.shadcn.search_items_in_registries({ query, registries: ["@shadcn"] })`
  2. `tools.shadcn.get_item_examples_from_registries({ query: "<name>-demo", registries: ["@shadcn"] })`
  3. `tools.shadcn.get_add_command_for_items({ items: ["@shadcn/<name>"] })` → 在 `web-next/` 目录执行该命令
  4. 安装后用 `tools.shadcn.get_audit_checklist()` 自检
- 注意：本项目 `components.json` 的 `registries` 为空对象，MCP 会报 “No registries are configured”，**每次调用都要显式传 `registries: ["@shadcn"]`**。
- 需要新组件时优先用 CLI 安装到 `web-next/src/components/ui`，业务代码通过 `@/components/ui/...` 引用；只有确实缺失的能力才在 `web-next/src/components/` 下组合封装（仍必须是 shadcn 组合，不得引入新原语库）。
- 主题：`components.json` → `style: "base-nova"`，`baseColor: "neutral"`，CSS 变量写在 `web-next/src/index.css`；颜色一律用语义 token（`bg-background`、`text-muted-foreground`、`border-border`…），不要写死色值。

## 3. 基础语法：Base UI（不是 Radix）

本项目 shadcn 组件基于 `@base-ui/react`，写组件必须用 **Base UI 语法**：

- 组合用 `render` prop：`<Button render={<a href="…" />}>`；**不存在也不要用 `asChild`**。
- 状态选择器用 `data-*` 属性（`data-[open]`、`data-[state=open]`、`data-[highlighted]`、`data-[disabled]`、`data-[side=top]`），不要写 Radix 的 `data-state` 风格假设。
- Portal/弹层：`Dialog.Portal` + `Backdrop` + `Positioner` + `Popup` 结构（见 `dialog.tsx` / `dropdown-menu.tsx` / `select.tsx`），新弹层照此结构写。
- 新组件不用 `React.forwardRef`，直接函数组件 + `...props` 透传；类名统一走 `cn()`（来自 `cn` 包）。
- 事件回调命名沿用 Base UI：`onOpenChange`、`onValueChange`；受控参数为 `open` / `value` / `defaultValue`。

## 4. 动效：全局必须优雅

- **统一缓动与弹簧**：全部从 `web-next/src/components/motion.tsx` 取（`EASE_OUT`、`EASE_IN_OUT`、`SPRING_SOFT`、`SPRING_SNAPPY`、`SPRING_GENTLE`、`fadeUp`、`fade`、`scaleIn`、`staggerContainer`），不要在各处自定义时长/曲线。
- CSS 侧用 `index.css` 的 `@utility`：`animate-fade-up`、`animate-scale-in`、`page-enter`、`stagger`（配 `--i` 逐项错峰）、`animate-shimmer`、`shadow-soft`、`shadow-float`、`glass`。
- 风格约束：**克制、快速、无回弹炫技**。入场 320–460ms（`cubic-bezier(0.22, 1, 0.36, 1)`），退出 120–180ms 且更快；位移 ≤ 12px，缩放 0.96–0.98，禁止大幅位移、旋转、弹跳、闪烁、彩虹渐变。
- 只动画 `transform` / `opacity`（必要时 `filter`），不动画 `width/height/top/left`；列表/卡片用 stagger 表现层次，页面切换用 `PageTransition` / `page-enter`。
- 必须保留可访问性：`prefers-reduced-motion: reduce` 下关闭循环与装饰动画，但**弹层进出场过渡保留**（否则模态框会闪一下）。
- 交互反馈优先用弹簧（`SPRING_SNAPPY` 用于按钮/开关等即时反馈），过渡优先 `EASE_OUT`。

## 5. 其它约定

- 代码风格与周围文件保持一致；提交信息延续上游风格（英文短句、祈使句）。
- 本机（Windows，无 Docker）启动：`powershell -ExecutionPolicy Bypass -File .\run-local.ps1`；前端改动后先 `cd web-next; npm run build`，后端 `src/` 改动后 `cargo build --release`（PATH 需含 Rust GNU bin 与 WinLibs `mingw64\bin`）。
