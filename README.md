# Agent Auth

Agent Auth gives a Linux agent a persistent Ethereum wallet identity and authorized WalletGate application management. It provides a deterministic CLI and one canonical Agent Skill for Codex CLI, Claude Code and OpenClaw.

## Installation

Use the exact version and digests from a reviewed GitHub release. Node.js 22.22.0 or later and util-linux flock are needed at runtime. npm 10 or later installs the CLI.

```bash
npm install -g @coinsagent/agent-auth@0.1.0
agent-auth doctor --skill-version 0.1.0
```

Install the matching skill with the executable. Choose one agent and either project or user scope.

```bash
agent-auth setup skills --agent codex --scope project
```

From a machine without the CLI, integrated onboarding installs both the exact CLI version and skill:

```bash
npx --yes --package=@coinsagent/agent-auth@0.1.0 -- agent-auth setup skills --agent codex --scope project --install-cli
```

For skill-only installation, install the `agent-auth` skill from the reviewed Git tag with a compatible installer, for example `gh skill install CoinsAgent/agent-auth agent-auth --pin v0.1.0 --agent codex --scope project`. The matching release also provides a SHA-256 verified skill archive. Copy its `agent-auth/` directory into the runtime's skill location. The skill checks that the CLI is installed before using it.

| Runtime | Project skill root | User skill root |
|---|---|---|
| Codex CLI | `.agents/skills` | `~/.agents/skills` |
| Claude Code | `.claude/skills` | `~/.claude/skills` |
| OpenClaw | `skills/` in the active workspace | `$OPENCLAW_STATE_DIR/skills` or `~/.openclaw/skills` |

Open a fresh agent session after installation. The executable and protected state must be accessible within the actual runtime or its sandbox. For OpenClaw, mount a private persistent state volume for the runtime's OS user when using a disposable execution container.

## Configure and use

Use an explicitly enabled WalletGate development/test issuer. Configure a trusted HTTPS origin or explicit HTTP loopback for a local test. `AGENT_AUTH_ORIGIN` may pre-provision the trusted origin for first initialization. Installation performs no authentication or wallet initialization.

```bash
agent-auth doctor --origin http://127.0.0.1:3000
agent-auth init --origin http://127.0.0.1:3000
agent-auth identity
agent-auth login
agent-auth token --scope clients:read
agent-auth list
agent-auth logout
```

See the [command reference](skills/agent-auth/references/workflow.md) for registration and management. The initial identity binds one runtime to one issuer. Its protected state stays in `${XDG_STATE_HOME:-$HOME/.local/state}/walletgate`, outside the projects, packages and skill directories. Keep the same protected state root across upgrades, rollback and reinstallation. Use separate OS users or properly isolated runtimes for credential isolation.

Upgrade or roll back by selecting a reviewed compatible version and reinstalling its matching skill. Standard software uninstallation leaves state in place. Use logout to revoke the current agent session.

## Development

WalletGate owns the deterministic protocol and storage implementation. Agent Auth consumes a verified compiled artifact and publishes its exact source revision and bundled dependency manifest. The autonomous CLI communicates through the public WalletGate APIs.

Run `npm ci` and `npm run verify` in the independent checkout. Run `npm run audit:bundle` for the bundled dependency audit. To update WalletGate, build the artifact at the reviewed source commit and run `node scripts/import-walletgate.mjs ARTIFACT_DIRECTORY SOURCE_COMMIT MANIFEST_SHA256`. Run `npm run release:prepare` from a committed candidate to produce versioned local artifacts. Release candidates require human review of their source commit, compatibility and digests, followed by protected environment approval for authorized publication.

For an authorized release, dispatch the release workflow against the matching version tag with both inputs blank. Review that run's provenance, source, compatibility and artifact digests. Dispatch the publishing path on the same tag with the prepare run ID and reviewed manifest digest. After a human approves the protected `release` environment, the job verifies and publishes the previously prepared artifacts.

Configure npm trusted publishing for GitHub account `CoinsAgent`, repository `agent-auth`, workflow `release.yml`, and environment `release`, with direct publication permitted. The package maintainer handles first-package bootstrap through a separately authorized registry operation if the package has no settings yet. The GitHub environment must require a human reviewer and disable administrator bypass.
