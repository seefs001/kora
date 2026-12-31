# Kora

[English](README.md) | 中文

Kora（`kora` / `dsh`）是一个独立维护、面向自托管场景的多引擎 Agent 工作台与 Cloud Hub，构建于**一切皆插件**的 [Cordis](https://github.com/cordiverse/cordis) 架构之上。

> **上游渊源**：Kora 最初基于 MIT 协议分叉自 [deepseek-ai/deepseek-harness](https://github.com/deepseek-ai/deepseek-harness) 的 `v0.4.1-alpha.1` 版本。自该基线起，本项目在 [seefs001/kora](https://github.com/seefs001/kora) 独立演进，不再合入后续上游提交。

## 核心能力

- **内置工作台（`workbench/*`）**：集成 34 个工作台插件，覆盖 ACP 多引擎编排、Foldwork 作品、Chief of Staff、任务看板、事件路由、Git/GitHub 面板、Herdr 终端、Paseo Hub、Live UI、角色与片段管理。
- **Cloud Hub 与远程执行**：提供独立远程守护进程（`korad` / `dshd`）、零数据库盲中继（`kora-relay` / `dsh-relay`）、Machines 管理界面，以及位于 [deploy/cloud-hub](deploy/cloud-hub/README.zh.md) 的 24x7 自托管部署栈。
- **默认安全加固**：fail-closed 会话与 TOTP/Passkey 认证（`authentication-session`）、零遥测/零分析/零上传外发，以及 Host 运行时 TLA+ 形式化校验。

运行本项目前，请阅读[安全说明](SAFETY.zh.md)。

## 从源码运行

安装 `Node.js` 与 `pnpm` 后运行：

```sh
git clone https://github.com/seefs001/kora.git
cd kora
pnpm install
pnpm run build
pnpm kora web
```

`pnpm run build` 会准备仓库产物。`pnpm kora web`（或其兼容别名 `pnpm dsh web`）会使用已构建产物在 `http://127.0.0.1:3080` 启动 Web UI。传入 `--no-open` 可仅启动服务而不打开浏览器。

## 开发

请从[开发指南](docs/development.zh.md)与[架构文档](docs/architecture.zh.md)开始。

`pnpm run dev:web` 可在单个终端内完成构建、启动服务并在源码修改时自动重编客户端产物，`make help` 列出了对应的 Web 与 Desktop Make 目标。

智能体协作规范见 [AGENTS.md](AGENTS.md)。安全与零遥测不变量通过 `pnpm run verify-fork` 校验。

## 开源协议与声明

[MIT](LICENSE)

第三方依赖及其许可证声明见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。
