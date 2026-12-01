# Agent Auth

Agent Auth gives a Linux agent a persistent Ethereum wallet identity and authorized WalletGate application management. It provides a deterministic CLI and one canonical Agent Skill for Codex CLI, Claude Code and OpenClaw.

## Installation

Use the exact version and SHA-256 digests from a reviewed [GitHub Release](https://github.com/CoinsAgent/agent-auth/releases). Agent Auth uses Node.js 22.22.0 or later and Linux `flock`. npm 10.9.9 is the tested CLI installer. Distribution requires no npmjs.com account or login. The pinned third-party Skills installer uses anonymous public npm downloads.

Download `agent-auth-0.1.0.tgz` and `SHA256SUMS`. Compare the tarball SHA-256 with the reviewed digest before running it. For an immutable release, GitHub CLI can verify the release and the local asset.

```bash
gh release verify v0.1.0 --repo CoinsAgent/agent-auth
gh release verify-asset v0.1.0 agent-auth-0.1.0.tgz --repo CoinsAgent/agent-auth
npm install --global --offline --ignore-scripts ./agent-auth-0.1.0.tgz
agent-auth doctor --skill-version 0.1.0
```

After verifying the exact immutable asset, you can also give its versioned URL directly to npm.

```bash
npm install --global --ignore-scripts --no-audit --no-fund \
  https://github.com/CoinsAgent/agent-auth/releases/download/v0.1.0/agent-auth-0.1.0.tgz
```

If your npm configuration restricts URL installs, use the verified local download. Use a user-writable npm prefix and put its `bin` directory on PATH for a persistent installation.

Install the matching skill with the installed executable. Use `--global` for user scope or `--scope project` from the intended project.

```bash
agent-auth setup skills --agent codex --scope project
```

On a machine without the CLI, run onboarding from a verified download. Set `REVIEWED_SHA256` to the reviewed tarball digest. Setup uses the verified local file for persistent installation and installs its matching skill.

```bash
npm exec --yes --ignore-scripts --package=./agent-auth-0.1.0.tgz -- \
  agent-auth setup --agent codex --global --tarball ./agent-auth-0.1.0.tgz --sha256 "$REVIEWED_SHA256"
```

For onboarding directly from a verified immutable GitHub release, use its exact URL.

```bash
npm exec --yes --ignore-scripts \
  --package=https://github.com/CoinsAgent/agent-auth/releases/download/v0.1.0/agent-auth-0.1.0.tgz -- \
  agent-auth setup --agent codex --global
```

For skill-only installation, check the selected destination for an existing `agent-auth` skill before running the noninteractive installer. Select the reviewed Git tag or substitute its full reviewed commit. Omit `--global` for project scope.

```bash
npx --yes skills@1.9.1 add CoinsAgent/agent-auth@v0.1.0 \
  --skill agent-auth --agent codex --global --copy --yes
```

The release also includes `agent-auth-skill-0.1.0.tar.gz`. Verify its SHA-256 and copy the extracted `agent-auth/` directory to the selected runtime location. The skill checks for a compatible CLI on first use. For the other supported targets, use the `claude-code` or `openclaw` selector.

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

Upgrade or roll back by selecting a reviewed compatible release and installing its verified tarball and matching pinned skill. Use `npm uninstall --global @coinsagent/agent-auth` to remove the CLI. For a skill installed directly with Skills CLI, use `npx --yes skills@1.9.1 remove agent-auth --agent codex --global --yes` for the matching target and scope. For a setup or manual copy, remove the selected skill directory. Software uninstallation retains the protected wallet state. Use logout to revoke the current agent session.

## Development

WalletGate owns the deterministic protocol and storage implementation. Agent Auth consumes a verified compiled artifact and publishes its exact source revision and bundled dependency manifest. The autonomous CLI communicates through the public WalletGate APIs.

Run `npm ci` and `npm run verify` in the independent checkout. Run `npm run audit:bundle` for the bundled dependency audit. To update WalletGate, build the artifact at the reviewed source commit and run `node scripts/import-walletgate.mjs ARTIFACT_DIRECTORY SOURCE_COMMIT MANIFEST_SHA256`. Run `npm run release:prepare` from a clean, committed candidate to produce versioned local artifacts.

## Release workflow

1. Dispatch the GitHub release workflow with `operation=prepare` on `main` for rehearsal or on the exact version tag for publication. Review the successful run's two source revisions, compatibility, SBOM, attestations, asset inventory and SHA-256 digests.
2. In an authorized rehearsal, dispatch `operation=rehearse` on the same ref with the reviewed `candidate_run_id` and `candidate_digest`. Exercise waiting, rejection and cancellation using separate runs. Approve a fresh run to verify the same candidate's files in the protected `release` environment. The rehearsal has read-only access to release content.
3. For a separately authorized public release, dispatch `operation=publish` on the matching version tag with that tag's reviewed preparation run ID and manifest digest. A human approves the protected `release` environment. The job revalidates the prior attested assets and exact tag, then uploads to a draft. It makes the draft public after verifying the complete set. If an upload fails, preserve the reviewed files and inspect the draft before retrying.

The `release` environment requires a human reviewer and administrator bypass disabled. Enable GitHub release immutability before an authorized public release to support verified URL onboarding. GitHub Releases is the sole distribution destination.
