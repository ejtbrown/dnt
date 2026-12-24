# Project Secrets

Project Secrets is an administrator-only web workspace for managing a project’s secret catalog and explicitly granting enrolled bots access. The authoritative credential value belongs to Vault KV v2, never the DNT DynamoDB/catalog. Each uppercase project slug maps to a dedicated lowercase Vault mount `dnt-<slug>` and each secret uses a UUID path.

## Authorization

- A human Cognito web-session project Administrator may register and edit catalog metadata, explicitly reveal values, rotate complete field maps, soft-delete current versions and configure bot grants. Human OAuth MCP sessions and arbitrary IAM identities are not granted access.
- Bot access requires the authenticated managed IAM role, ready bot registry status, project membership and a per-secret grant. Project membership alone grants nothing. Bots cannot edit grants or provision mounts. Removing and then re-enrolling a bot intentionally invalidates existing grants by changing the membership epoch.
- Read and model visibility must both be enabled before a raw credential can be returned by the bot API. Write-only never implies Read. Tool-only Use requires an explicit operation allowlist. The bridge independently validates the trusted actor and grant and provides narrow typed results. Raw visibility is an exceptional explicit administrative choice; tools should ordinarily never receive a credential into the model context.
- Names, descriptions and field names are not secret metadata. For credential material use value fields only. The interface does not automatically fetch values and the explicit reveal is cleared on hide, navigation or after 30 seconds. Values are never session drafts.
- Secret-specific audit rows record the principal, action, record UUID, target bot when applicable, and time, not credential values, request payloads, or results. These operations bypass generic mutation idempotency hashes, snapshots and change feed.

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
| DELETE /{id}/value       | Soft-delete current value (human only, Vault If-Match).                                                          |
| POST /{id}/use           | Enrolled bot only, requires Use and allowed typed operation.                                                     |

All successful responses are no-store. An expected version is an integer represented as HTTP `If-Match: "N"`. Catalog and Vault versions are independent. On failed or indeterminate mutation, inspect metadata before attempting anything again. No automatic retry of external mutations. A permission change denies subsequent operations; an already authorized in-flight request may still finish. A soft delete affects exactly the requested Vault version, not concurrently written newer versions. Reload authoritative metadata after deletion. A soft delete is not irreversible destruction or revocation of a credential at its issuing provider. Rotate compromised credentials with their issuing provider.

## Production bridge

The optional vaultBridge section of config/deploy.json enables the SQS/DynamoDB transport for the existing API Lambda only. It contains the regional exact-name request queue URL, the exact-name response table, and the pinned RSA **public** PEM; it must never contain private material. The optional configuration fails closed with 503 on secret routes if missing or invalid. The separate broker authenticates the actual API producer's IAM role identity, decrypts the request, and independently validates the actor/project/grant. DNT has only sqs:SendMessage on the named request queue and dynamodb:GetItem on the named private response table. No worker runtime credentials belong in DNT. Do not replace the API service role without coordinating the producer-identity pin at the broker.

The transport is injected through VaultBridge.request(VaultRequest). Each request uses one unique UUID, per-request AES-GCM keys and an RSA-OAEP-wrapped request key. The request and response data remain encrypted in the AWS bridge resources; plaintext request data is not logged or persisted by DNT. Response polling is bounded to eight seconds, with exactly one SDK attempt and no retry after an ambiguous send or response. DNT validates response shapes and returns sanitized errors. Secret field values are limited to 8 KiB each, and the aggregate UTF-8 field names and values to 16 KiB. Provision verifies the existing project mount and token, never creates a mount through an administrator request.

The production broker, queue and response table are separately provisioned and must be verified before enabling this configuration. The worker's mount and provider-operation boundaries remain authoritative; the synthetic adapter is not evidence of provider availability.

For local testing only, `DNT_SYNTHETIC_VAULT=true npm run dev` enables an in-memory fixture with a conspicuous warning. Never enter real credentials into this fixture. Its values disappear on restart while local catalog metadata can remain. Browser test config explicitly enables this isolated synthetic fixture. Real Vault, AWS and social services are not contacted by these tests.
