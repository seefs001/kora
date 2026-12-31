# Kora

English | [中文](README.zh.md)

Kora (`kora` / `dsh`) is an independently maintained, self-hosted multi-engine agent workbench and Cloud Hub built on an **everything-is-a-plugin** [Cordis](https://github.com/cordiverse/cordis) architecture.

> **Upstream lineage**: Kora was originally forked from [deepseek-ai/deepseek-harness](https://github.com/deepseek-ai/deepseek-harness) at `v0.4.1-alpha.1` under the MIT License. Starting from this cutoff, it is developed independently in [seefs001/kora](https://github.com/seefs001/kora) without syncing future upstream releases.

## Key capabilities

- **Built-in workbench (`workbench/*`)**: 34 integrated workbench plugins covering ACP multi-engine orchestration, Foldwork artifacts, Chief of Staff, task board, event router, Git/GitHub panels, Herdr terminals, Paseo Hub, live UI, roles, and snippets.
- **Cloud Hub and remote execution**: standalone remote daemon (`korad` / `dshd`), zero-DB blind E2EE relay (`kora-relay` / `dsh-relay`), Machines UI, and a 24x7 self-hosted deployment stack under [deploy/cloud-hub](deploy/cloud-hub/README.md).
- **Hardened security defaults**: fail-closed session + TOTP/Passkey authentication (`authentication-session`), zero telemetry/analytics/upload egress, and formal TLA+ runtime verification.

Review the [safety notice](SAFETY.md) before running the project.

## Run from source

Install `Node.js` and `pnpm`, then run:

```sh
git clone https://github.com/seefs001/kora.git
cd kora
pnpm install
pnpm run build
pnpm kora web
```

`pnpm run build` prepares repository artifacts. `pnpm kora web` (or its compatibility alias `pnpm dsh web`) starts the Web UI at `http://127.0.0.1:3080` using those built artifacts. Pass `--no-open` to run the server without opening a browser.

## Development

Start with the [development guide](docs/development.md) and [architecture documentation](docs/architecture.md).

`pnpm run dev:web` builds, serves, and rebuilds client bundles on source edits in one terminal, and `make help` lists matching Make targets for Web and Desktop.

For agents, follow [AGENTS.md](AGENTS.md). Security and zero-telemetry invariants are verified with `pnpm run verify-fork`.

## License and notices

[MIT](LICENSE)

Third-party dependencies and their licenses are disclosed in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
