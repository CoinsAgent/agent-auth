# Agent identity and application commands

Use the matching installed Agent Auth CLI in a Linux runtime. The operator enables autonomous management on a freshly initialized development or test WalletGate deployment.

| Task | Command after `agent-auth` |
|---|---|
| Initialize with the task's trusted origin | `init --origin http://localhost:3000` |
| Inspect public identity | `identity` |
| Sign in headlessly | `login` |
| Explicitly request an owner token | `token --scope clients:read` |
| Allocate an ID for an authorized registration | `request-id` |
| Register a web client | `create --request-id UUID --name NAME --redirect https://app.example/callback` |
| Inspect owned clients | `list` or `get CLIENT_ID` |
| Update name and redirects | `update CLIENT_ID --name NAME --redirect https://app.example/callback` |
| Delete an explicitly authorized target | `delete CLIENT_ID --yes` |
| End the current agent session | `logout` |

Use `--machine --auth-method client_secret_basic|client_secret_post|private_key_jwt` on create to register a confidential machine client. Use `--jwks-file` with inline public keys for `private_key_jwt`. Repeat `--self-operation read|update|delete` only for operations the task authorizes. Specify `--oidc` and a valid redirect to add an OIDC flow to a machine client. For an existing machine-only client, use `--no-redirects` when updating its name while keeping an empty redirect set. The CLI creates the IAT as part of registration. To exercise the authorization step separately, `iat` accepts the same registration arguments and writes the IAT to protected storage.

The creation result identifies the app and any protected one-time secret file. Pass the path to the intended application process when authorized. A reconciled result returns public metadata only. A lost one-time secret cannot be recovered through this skill. Keep the original registration request ID and metadata, and never delete or replace an app automatically to recover a secret.

CRUD requests the minimum operation scope. If the task also authorizes reading a changed or deleted app, `--scope clients:read` on update or delete lets the CLI verify an uncertain outcome. Use structured JSON status and the exit code. Retry a recoverable or indeterminate registration with the same request ID and metadata. Stop on revocation, suspension, an unknown authorization denial, or mismatched local state.
