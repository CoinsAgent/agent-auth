---
name: agent-auth
description: Use the WalletGate CLI to initialize a persistent agent identity, sign in headlessly, and register or manage applications owned by that identity on an enabled local or test issuer. Use walletgate-cli for human-delegated management.
---

Use `npm run --silent cli -- <command> --agent ...` from this repository. The supported runtime has one persistent agent identity and one trusted WalletGate issuer. Initialize only when the task calls for a new identity and the trusted issuer is known. Use `identity` to inspect an existing identity.

Read [the command reference](references/workflow.md) for registration, management, credential handoff, and retry behavior. Use the same registration request ID and metadata when resuming an interrupted registration. Only perform mutations the task authorizes. Delete requires the exact owned client ID and `--yes` after the task authorizes permanent deletion.

Delegate signing, token exchange and recovery to the CLI. Treat credential paths as handoff information for authorized processes. Keep wallet keys, cookies, tokens and client credentials out of model context and logs. When the CLI reports an indeterminate outcome, retain the request ID or target and report the result accurately.
