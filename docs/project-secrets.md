# Project Secrets

Project Secrets is an administrator-only web workspace for managing a project’s secret catalog and explicitly granting enrolled bots access. The authoritative credential value belongs to Vault KV v2, never the DNT DynamoDB/catalog. Each uppercase project slug maps to a dedicated lowercase Vault mount `dnt-<slug>` and each secret uses a UUID path.

## Authorization

- A human Cognito web-session project Administrator may register and edit catalog metadata, explicitly reveal values, rotate complete field maps, soft-delete current versions and configure bot grants. OAuth sessions never inherit administrator access. Arbitrary IAM identities have no access.
- Bot access requires the authenticated managed IAM role, ready bot registry status, project membership and a per-secret grant. Project membership alone grants nothing. Bots cannot edit grants or provision mounts. Removing and then re-enrolling a bot intentionally invalidates existing grants by changing the membership epoch.
- Read and model visibility must both be enabled before a raw credential can be returned by the bot API. Write-only never implies Read. Tool-only Use requires an explicit operation allowlist. The bridge independently validates the trusted actor and grant and provides narrow typed results. Raw visibility is an exceptional explicit administrative choice; tools should ordinarily never receive a credential into the model context.
- Names, descriptions and field names are not secret metadata. For credential material use value fields only. The interface does not automatically fetch values and the explicit reveal is cleared on hide, navigation or after 30 seconds. Values are never session drafts.
- Secret-specific audit rows record the principal, action, record UUID, target bot when applicable, and time, not credential values, request payloads, or results. These operations bypass generic mutation idempotency hashes, snapshots and change feed.

Select **Delete value** next to a secret in the catalog, or **Delete stored value** at the top of its editor. The dialog defaults to soft deletion when a current value exists. Soft deletion keeps the catalog, grants, and version history. Explicitly choosing **Hard delete entire secret** removes all KV versions, Vault key metadata, the catalog entry, and its grants. The UUID is retired. Audit records remain. A hard delete that loses its acknowledgement stays pending and can be completed by reopening the dialog.

## Interface

Relative to `/api/v1/projects/{project}/secrets` (human administrator), or `/agent/v1/projects/{project}/secrets` (registered bot using corresponding IAM identity):

| Method / relative path   | Semantics                                                                                                        |
| ------------------------ | ---------------------------------------------------------------------------------------------------------------- |
| GET /                    | Paginated catalog metadata (human only).                                                                         |
| GET /bots                | Eligible enrolled bots (human only).                                                                             |
| POST /provision          | Verify pre-provisioned project mount (human only).                                                               |
| POST /                   | Register catalog ID, name, description (human only). The same ID and metadata may be submitted again.            |
| GET /{id}                | Authorized catalog and Vault version metadata, no values. Bot response excludes other grants.                    |
| PATCH /{id}              | Edit name/description (human only, catalog If-Match).                                                            |
| PUT /{id}/grants/{botId} | Replace one grant (human only, catalog If-Match). All false revokes.                                             |
| PUT /{id}/value          | Store the entire field map. Vault If-Match, 0 for initial value, subsequent current version. Bot requires Write. |
| POST /{id}/value/reveal  | Explicit raw read. Bot requires Read AND raw/model-readable.                                                     |
| GET /{id}/deletion-options | Check whether the project worker and Vault policy support permanent deletion (human only). |
| DELETE /{id} | Permanently remove the entire secret (human only, catalog If-Match). |
| DELETE /{id}/value       | Soft-delete current value (human only, Vault If-Match).                                                          |
| POST /{id}/use           | Enrolled bot only, requires Use and allowed typed operation.                                                     |

All successful responses are no-store. An expected version is an integer represented as HTTP `If-Match: "N"`. Catalog and Vault versions are independent. On failed or indeterminate mutation, inspect metadata before attempting anything again. No automatic retry of external mutations. A permission change denies subsequent operations; an already authorized in-flight request may still finish. A soft delete affects exactly the requested Vault version, not concurrently written newer versions. Reload authoritative metadata after deletion. A soft delete is not irreversible destruction or revocation of a credential at its issuing provider. Rotate compromised credentials with their issuing provider.

## Production bridge

The optional vaultBridge section of config/deploy.json enables the SQS/DynamoDB transport for the existing API Lambda only. It contains the regional exact-name request queue URL, the exact-name response table, and the pinned RSA **public** PEM; it must never contain private material. The optional configuration fails closed with 503 on secret routes if missing or invalid. The separate broker authenticates the actual API producer's IAM role identity, decrypts the request, and independently validates the actor/project/grant. DNT has only sqs:SendMessage on the named request queue and dynamodb:GetItem on the named private response table. No worker runtime credentials belong in DNT. Do not replace the API service role without coordinating the producer-identity pin at the broker.

The transport is injected through VaultBridge.request(VaultRequest). Each request uses one unique UUID, per-request AES-GCM keys and an RSA-OAEP-wrapped request key. The request and response data remain encrypted in the AWS bridge resources; plaintext request data is not logged or persisted by DNT. Response polling is bounded to eight seconds, with exactly one SDK attempt and no retry after an ambiguous send or response. DNT validates response shapes and returns sanitized errors. Secret field values are limited to 8 KiB each, and the aggregate UTF-8 field names and values to 16 KiB. Provision verifies the existing project mount and token, never creates a mount through an administrator request.

The production broker, queue and response table are separately provisioned and must be verified before enabling this configuration. The worker's mount and provider-operation boundaries remain authoritative; the synthetic adapter is not evidence of provider availability.

For local testing only, `DNT_SYNTHETIC_VAULT=true npm run dev` enables an in-memory fixture with a conspicuous warning. Never enter real credentials into this fixture. Its values disappear on restart while local catalog metadata can remain. Browser test config explicitly enables this isolated synthetic fixture. Real Vault, AWS and social services are not contacted by these tests.

## Instagram publication continuation

An enrolled bot with per-secret Tool-only Use and allowed `instagram.publish` sends one start request to `POST /agent/v1/projects/{project}/secrets/{id}/use`:

```json
{
  "operation": "instagram.publish",
  "parameters": {
    "imageUrl": "https://approved-media.example/photo.jpg",
    "caption": "Example caption"
  }
}
```

The broker validates its explicit project, secret, Instagram professional account, allowed operation, and operator-controlled static public HTTPS media origin/path (JPEG only, no signed query, redirects, proxy or arbitrary URL) before the provider call. A successful prepare returns only:

```json
{ "result": { "publicationId": "<opaque UUID v4>", "status": "pending" } }
```

Keep the same opaque publication ID; wait at least one minute before repeating an authorized continuation request containing only `{"operation":"instagram.publish","parameters":{"publicationId":"<same UUID v4>"}}`. The worker binds continuation to the original project, secret, bot identity and account, uses CAS to reserve the poll interval, and limits the processing window. A completed result is `{"result":{"mediaId":"<numeric ID>"}}`. Never reconstruct another start request because a publication is pending or its result is uncertain. A definite indeterminate error includes the safe publication ID; stop and reconcile the existing publication with account records before deciding whether any further action is needed. No access token, container ID or provider error is returned to the model. Grant revocation prevents subsequent use/resume. Pending state belongs to broker-only Vault paths, not DNT records.

The actual Meta provider remains disabled by default. Deployment requires the compatible producer schema and worker release together, provisioned provider-specific account/secret and approved static image origin, explicit owner authorization/account enrollment, verified permissions and a controlled synthetic or owner-authorized acceptance test before enabling any live account operation. No real Meta account is enrolled by the application or these tests.

## Deploying permanent deletion

DNT checks the worker and the project token's capability on the selected UUID before offering hard deletion. Soft deletion continues to work with an older worker.

On the Vault host, stage a copy of the installed broker source and its tests. From that copy, run `git apply --check /path/to/infra/vault-worker/hard-delete.patch`, apply the patch, and run `node --test test/*.test.mjs`. Deploy the tested worker through the existing single-consumer service. The patch preserves the worker's installed provider adapters. The worker processes requests serially and records retired UUIDs before a purge so a delayed initial write cannot recreate the secret.

Run `bash infra/vault-worker/enable-hard-delete.sh PROJECT [PROJECT ...]` from an authenticated Vault operator shell for the enrolled projects. Include this step when provisioning new project policies. The script preserves existing policy text and adds metadata deletion for hexadecimal-leading key names. The worker independently restricts the operation to a UUID. Internal marker, GitHub and Instagram keys use reserved underscore prefixes.

Verify with a newly registered disposable entry containing two synthetic versions. Soft-delete the current version and confirm that the entry remains. Reopen the dialog and permanently delete the entry. Confirm the catalog lookup returns 404 and the exact KV metadata path is absent. Use a new UUID for each check.

## OAuth agents

Each OAuth grant has a server-derived fingerprint. Refresh preserves it. A new login or device creates another identity. A copied login cache shares its identity. Never copy it across machines.

1. In ChatGPT call enroll_secret_agent with the project and a label. In the current CLI use `dnt secrets enroll --project PT --label mac-dev` on each device with its own label.
2. As a web administrator reload Secrets. Compare the entire fingerprint returned by enrollment with the dropdown. Labels are self-reported. All permissions default off.
3. Select a secret and save only the necessary permissions. Use gives access only to explicitly listed provider operations. Raw read including CLI exec requires Read AND model visibility. Any program run with this permission can disclose every field. Write permits replacing all fields with an expected version. Never send real values through chat or shell arguments.
4. Verify with list_granted_secrets and get_granted_secret_metadata. Turn all permissions off to revoke a grant. OAuth revocation disables that login. A stale enrollment entry alone cannot authenticate.

The API Lambda handles /mcp, checking access and grant records with GetItem. OAuth issuance and refresh stay on the OAuth Lambda. Neither the OAuth login nor an agent label confers human secret administration. The worker treats oauth- fingerprints as grant-bound bots. Apply infra/vault-worker/oauth-agents.patch to the staged worker, test, and restart through the existing worker service. Older workers reject this principal. Do not enable grants until the deployed worker has been verified.
