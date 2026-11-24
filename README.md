# 万物图鉴

知乎黑客松 S3 · AI×陪伴与交互。拍下身边的一样东西，刘看山去知乎找一个陌生人和它有关的真实经历，摘原文做成一封「来信」，收进你的图鉴。

- 产品、架构、规则、实测记录：[`AGENTS.md`](AGENTS.md)
- 部署：[`docs/deploy-cloudbase.md`](docs/deploy-cloudbase.md)
- 打磨待办与审查请求：[`docs/polish-todo.md`](docs/polish-todo.md)

```
npm install
cp .env.example .env   # 不填 key = 离线模式
npm run dev
```

说明：`AGENTS.md` 里提到的 `../research/` 是本机的调研资料目录，不在仓库里；`data/`（含知乎原文）、`pic_example/`（测试照片）也不提交。刘看山素材（`web/public/kanshan/`）仅限比赛期间使用。
