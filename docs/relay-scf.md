# OpenRouter 中转（腾讯云函数 · 新加坡）

**为什么要中转**：2026-11-25 起，OpenRouter 拒绝从 CloudBase 上海（大陆机房 IP）发来的 API 请求，返回 `HTTP 400 Request path cannot be relayed`。这个 400 由 OpenRouter 的 Cloudflare 节点返回。中转后的链路是：CloudBase → 新加坡云函数 → OpenRouter，OpenRouter 看到的是新加坡 IP。

**中转做什么**：`relay/index.mjs`，零依赖。

- 只转发 `POST /api/v1/chat/completions` 和 `GET /api/v1/key` 这两个路径到 openrouter.ai，其他路径返回 404。
- 请求头 `X-Relay-Token` 必须和函数的 `RELAY_TOKEN` 一致：不带返回 401，函数没配口令时一律返回 503。
- 不保存 key，也不记录请求内容。日志每次只有一行：路径、状态码、耗时。

## 打包

```
python -I scripts/pack_relay.py
```

- 生成 `deploy/relay.zip`，里面的 `scf_bootstrap` 已经带上可执行权限。
- 第一次运行还会生成 `deploy/relay-token.txt`（随机口令）。`deploy/` 不进 git。

## 在腾讯云控制台创建（和 CloudBase 用同一个账号）

1. 打开「云函数 SCF」，**地域选「新加坡」**（不要选中国香港和大陆地域）。新建函数，选「从头开始」。
2. 函数类型选 **Web 函数**；运行环境选 **Node.js 18 或更高**（20、22 也可以，启动文件会自动找）。
3. 函数代码选「本地上传 zip 包」，上传 `deploy/relay.zip`。
4. 高级配置：
   - **执行超时时间：60 秒**。默认值很短，识图一次要 3–5 秒，不改会失败。
   - 内存 128 MB 就够。
   - 环境变量：`RELAY_TOKEN` = `deploy/relay-token.txt` 的内容（整行复制，不要带空格）。
5. 访问方式：开启**函数 URL（公网访问）**，鉴权方式选「不鉴权」。我们用自己的口令，不需要它的鉴权。
6. 创建完成后，用浏览器打开函数 URL，应该看到 `{"ok":true,"relay":"openrouter"}`。

## 接上 CloudBase

- `LLM_BASE_URL` = `<函数 URL>/api/v1`。这个不是密钥，Claude Code 可以用 MCP 改。
- `LLM_RELAY_TOKEN` = 和上面同一个口令。这个是密钥，由用户在 CloudBase 控制台粘贴。
- 后端检测到 `LLM_RELAY_TOKEN` 后，会带上口令请求头，照样关闭推理、统计费用（`server/llm.ts`）。
- 本地开发直连 OpenRouter 时，`LLM_RELAY_TOKEN` 留空即可。

## 已验证（2026-11-25，本机）

- 中转在本机运行：
  - 不带口令或口令错误返回 401，不在白名单的路径返回 404；
  - 后端经中转跑真实调用：6 次聊天和一次完整识图都返回 200，出了原型卡。
- 线上待验证：云函数创建好、CloudBase 配上以后，用旧前端格式做一次冒烟测试。
