# 部署

**网页放 AiWorks（纯静态），接口放 CloudBase 云托管。**

| 部分 | 位置 | 打包命令 | 部署方式 |
|---|---|---|---|
| 接口（`/api/*`，持有密钥） | CloudBase 环境 `zhihus3-d3gnousbk11de082f`（上海，个人版），云托管服务 `tujian` | `npm run pack:cloudbase` → `deploy/cloudbase/` | Claude Code 用 CloudBase MCP 部署（`manageCloudRun deploy`）；也可以在控制台上传文件夹，端口 80 |
| 公开网页 | AiWorks | `npm run pack:aiworks` → `deploy/aiworks/` | Codex 用 AiWorks 部署助手按「纯静态 / build-free」部署，提示词见 `../research/codex_prompt_aiworks_web.md` |

接口地址：`https://tujian-349660-7-1534928479.sh.run.tcloudbase.com`。这个地址写死在 `scripts/pack-aiworks.mjs` 里，可以用 `-- --api=...` 覆盖。

## 为什么这样拆

- **AiWorks 只放网页**：AiWorks 的 HTTP 函数请求超过约 3–5 秒就失败，一次性返回、流式返回、后台任务都试过。我们单个请求要 3–5 秒，所以接口不能放在 AiWorks。
- **网页不放 CloudBase**：2025-10-09 以后新建的环境，用浏览器直接打开默认域名（`*.run.tcloudbase.com`），会先跳到「风险提醒」中间页。这个页面要等 3 秒倒计时才能点「确定访问」，上面还写着「测试域名…请谨慎浏览」。官方说唯一去掉它的办法是绑定备案过的自定义域名，比赛期间来不及。
- **接口照样能用**：中间页只拦浏览器直接打开页面的请求（`Sec-Fetch-Mode: navigate`）。网页里发出的接口请求能直接到达服务。网关会给所有响应加上 `Content-Disposition: attachment`，但 fetch 不理会这个头。
- **自测入口**：CloudBase 的地址本身也能打开网页，第一次要点「确定访问」，只适合我们自己测试用。

## 接口（CloudBase 云托管）

- 镜像：`cloudbase/Dockerfile`（`node:22-alpine`），只复制本地构建好的 `dist/`，云端不跑 `npm install`。设置了 `PORT=80` 和 `HOST=0.0.0.0`。
- 规格：0.25 核 / 0.5GB，最小实例 0，最大实例 1。
  - 最大实例设 1 是因为知乎接口的 2 并发限制是在单个进程内控制的。
  - 从 12-05 提交到评审结束这段时间，**最小实例改成 1**，避免冷启动。
- 环境变量：

  | 名称 | 由谁填 |
  |---|---|
  | `LLM_BASE_URL`、`VISION_MODEL`、`TEXT_MODEL`、`LLM_REASONING=off` | 首次部署时由 MCP 写入；之后改值只在控制台改（重新部署不传 `EnvParams`） |
  | `ZHIHU_ACCESS_SECRET`、`LLM_API_KEY` | 用户在控制台手动填，**不经过 AI 工具调用** |
  | `CORS_ORIGINS`（可选） | 默认 `https://*.aiworks.site,http://localhost:*,http://127.0.0.1:*` |

- 模型（2026-11-18 对比后选定，见 AGENTS.md「模型对比」）：`VISION_MODEL=bytedance-seed/seed-2.0-mini`，`TEXT_MODEL=deepseek/deepseek-v4.1-flash-1017`。线上实际用的模型可在 `/api/health` 的 `models` 里看到。
- 重新部署时**不要传 `EnvParams`**。MCP 的 deploy 会读取远端配置后再合并，用户填的两个密钥能保留下来。
- 检查服务：`/api/health` 应返回 `{"zhihu":"live","llm":"live",...}`。如果显示 `mock`，说明密钥没生效；启动日志里会有一行 `WARNING ... mock mode`。
- 查看日志：MCP `queryCloudRun getProcessLog`，或者在控制台看。
- 打包检查：两个打包脚本共用 `scripts/leak-check.mjs`。一旦发现 `.env`、`data/`、照片、`node_modules`、`.env` 里的任何密钥值，或者 `data/fixtures.json` 里的知乎原文，就删掉输出目录并报错。

## 网页（AiWorks）

- `pack:aiworks` 用 `--base ./` 和 `VITE_API_BASE=<接口地址>` 构建，输出 9 个文件：`index.html`、`assets/`、`kanshan/`。
- 没有 `package.json`，没有服务端，也不需要环境变量。
- 开发时 `VITE_API_BASE` 留空，网页走同源接口，由 Vite 代理到本机 8787 端口。
- 12-05 之前只部署成预览或草稿，避免提前暴露创意。

## 成本（个人版）

- 计价：1000 资源点 = 1 元。云托管 CPU 每核小时 55 点，内存每 GB 小时 32 点。
- 最小规格常驻：每小时约 30 点，每天约 0.7 元。
- 最小实例设为 0 时，没人访问几乎不花钱。
- 出网流量每 GB 0.8 元。刘看山 GIF 现在由 AiWorks 提供，不走 CloudBase 的流量。
- OpenRouter 建议用一个单独的 key，并设置额度上限。

## 参考

- [云托管限制](https://docs.cloudbase.net/run/limitation)：请求 60 秒超时，请求体最大 20MB，必须开启超限按量付费
- [默认域名安全管理公告](https://cloud.tencent.com/announce/detail/2119)
- [中间页说明](https://docs.cloudbase.net/service/alias)
- [服务设置](https://docs.cloudbase.net/run/deploy/service-setting)
- [计费](https://cloud.tencent.com/document/product/876/127357)
