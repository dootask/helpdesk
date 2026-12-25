# helpdesk — DooTask 工单中心插件

TanStack Start（Vite + Nitro SSR）+ React 19 + Tailwind v4 + shadcn/ui + SQLite（`better-sqlite3` WAL）单进程全栈插件，协议 v2，挂载路径 `/apps/helpdesk`。

## 常用命令（均在 `src/` 下执行）

- `npx tsc --noEmit` — 类型检查（`pnpm build` 不做类型检查，改完务必自查）
- `pnpm test` — Vitest 单元测试
- `pnpm build` — 构建客户端与 Nitro SSR 产物（构建后核对 `.output/public/assets/styles-*.css` 与服务端引用哈希一致）
- `pnpm generate-routes` — 增删 `src/src/routes/` 路由文件后重新生成 `routeTree.gen.ts`
- 本地镜像：`bash <dootask-skills>/skills/create-plugin/scripts/build_image.sh . <版本>`

## 目录结构

- `config.yml`、`logo.svg`、`README*.md` — 顶层商店元数据
- `<版本>/`（如 `0.3.0/`）— A 型真实版本目录（`config.yml`、`docker-compose.yml`、`nginx.conf`、`openapi.yaml`、`ai-kb/`、`CHANGELOG*.md`），发版前须先提交
- `src/` — 全栈工程（业务代码在 `src/src/`，别名 `#/`）

## 关键约定与避坑

- **basePath 四处一致**：`vite.config.ts` 的 `base: '/apps/helpdesk/'`、路由 `basepath`、`nginx.conf`（`/apps/helpdesk/assets/` 剥前缀在前，`/apps/helpdesk/` 不剥在后，设 `client_max_body_size 64m`）、`config.yml` 的 `menu_items.url`。
- **内部/外部隐私隔离**：`/portal`、`/track/$token` 与 `/api/portal*`、`/api/public/*` 严禁泄露任何内部备注（`visibility === 'internal'`）、自动分派系统日志、研发任务关联、未公开 FAQ（`published = 0`）或主工单 `trackToken`。
- **上传安全**：公开附件禁用 `.html/.js/.php/.svg/.exe/.sh`；门户自定义 Logo 仅允许 `png/jpg/webp/gif`（禁用 `.svg` 防 XSS）。
- **鉴权与主程序调用**：管理端接口仅认 `Authorization: Bearer <dta_...>`；服务端 `DooTaskClient.get/post` 路径必须带 `/api/` 前缀，而 `config.yml` 的 `permissions` 不带 `api/`。
- **SQLite 与构建**：连接挂在 `globalThis[Symbol.for('helpdesk.db.singleton')]`；表结构走幂等迁移；`styles.css` 首行保留 `@import 'tailwindcss' source('./');`、自定义类放 `@layer components`；保留 `src/.gitignore` 与 `src/.dockerignore`；`Dockerfile` 含原生 `better-sqlite3`，保持 `FROM node:20 AS builder`。
- **公开页 `iframe` 嵌入**：`/portal` 与 `/track/$token` 透传 `?embed=1&hideHeader=1&theme=&lang=&queue=`，生成嵌入代码时同步附带匹配的 `color-scheme` 以保证深色透明透底。
