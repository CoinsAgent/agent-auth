# Agent identity and application commands

All examples use the repository CLI and one configured Linux runtime. The operator enables the autonomous profile on a freshly initialized local/test deployment. See [Development setup](../../../../docs/DEVELOPMENT.md#autonomous-agent-identity).

| Task | Command after `npm run --silent cli --` |
|---|---|
| Initialize with the task's trusted origin | `init --agent --origin http://localhost:3000` |
| Inspect public identity | `identity --agent` |
| Sign in headlessly | `login --agent` |
| Explicitly request an owner token | `token --agent --scope clients:read` |
| Allocate an ID for an authorized registration | `request-id --agent` |
| Register a web client | `create --agent --request-id UUID --name NAME --redirect https://app.example/callback` |
| Inspect owned clients | `list --agent` or `get --agent CLIENT_ID` |
| Update name and redirects | `update --agent CLIENT_ID --name NAME --redirect https://app.example/callback` |
| Delete an explicitly authorized target | `delete --agent CLIENT_ID --yes` |
| End the current agent session | `logout --agent` |

Use `--machine --auth-method client_secret_basic|client_secret_post|private_key_jwt` on create to register a confidential machine client. Use `--jwks-file` with inline public keys for `private_key_jwt`. Repeat `--self-operation read|update|delete` only for operations the task authorizes. Specify `--oidc` and a valid redirect to add an OIDC flow to a machine client. For an existing machine-only client, use `--no-redirects` when updating its name while keeping an empty redirect set. The CLI creates the IAT as part of registration. To exercise the authorization step separately, `iat --agent` accepts the same registration arguments and writes the IAT to protected storage.

The creation result identifies the app and any protected one-time secret file. Pass the path to the intended application process when authorized. A reconciled result returns public metadata only. A lost one-time secret cannot be recovered through this skill. Keep the original registration request ID and metadata, and never delete or replace an app automatically to recover a secret.

CRUD requests the minimum operation scope. If the task also authorizes reading a changed or deleted app, `--scope clients:read` on update or delete lets the CLI verify an uncertain outcome. Use structured JSON status and the exit code. Retry a recoverable or indeterminate registration with the same request ID and metadata. Stop on revocation, suspension, an unknown authorization denial, or mismatched local state.
