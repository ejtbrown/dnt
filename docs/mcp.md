# dnt MCP

The production MCP endpoint is **https://dnt.ejtbrown.com/mcp**. It exposes every current product operation through the same service and project authorization rules as the web UI and REST API. MCP does not grant access merely because someone can sign in.

## Connect ChatGPT and your Dot

1. Open [ChatGPT Plugins](https://chatgpt.com/plugins), choose the plus button, then **Add custom MCP server**.
2. Name it **dnt**, enter `https://dnt.ejtbrown.com/mcp`, and select OAuth authentication with **Client ID Metadata Document (CIMD)** registration if offered. The server trusts ChatGPT's published client identifier `https://chatgpt.com/oauth/client.json`; no client secret is needed.
3. Create and install the plugin. Connect your account, sign in at `login.auth.ejtbrown.com/signin`, complete any required password/MFA steps, and approve the requested access on dnt's consent page.
4. Enable the installed plugin for your Dot in the client. Custom plugin availability and use are subject to your account/workspace policy. In a new conversation, select `@dnt` and ask it to list your projects.
5. For writes, grant both `dnt:read` and `dnt:write`. Read-only connections can browse but cannot mutate. The client controls any additional confirmation prompts for write tools.

This follows OpenAI's [custom MCP connection instructions](https://developers.openai.com/plugins/deploy/connect-chatgpt#test-an-mcp-server-optional) and [authentication requirements](https://developers.openai.com/plugins/build/auth). The endpoint supports the published ChatGPT MCP requirements; installing it, completing the human login, and verifying tool selection in your particular Dot remain client-side steps. After tool/auth changes, refresh the plugin's metadata and start a new conversation.

Example prompts:

- “List my dnt projects and show the tasks that need attention.”
- “Create an initiative and epic for the release, then a task under that epic.”
- “Move ROOT-3 to Review using its current version.”
- “Read the User documentation tree and update the installation guide.”
- “Show this page's revisions and restore revision 2 as a new revision.”
- “Grant this Cognito principal Maintainer access to ROOT.”

## Complete tool catalog

| Tools                                                                                                                 | Product capability                                                                                         |
| --------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| `get_identity`, `get_profile`                                                                                         | Current principal, project creation eligibility, stable account profile                                    |
| `list_projects`, `get_project`, `create_project`, `delete_project`                                                    | Project discovery, creation, and soft deletion                                                             |
| `get_project_session_lock`, `claim_project_session_lock`, `clear_project_session_lock` | Check, claim, and release project deployment ownership by Codex session UUID |
| `list_work_items`, `get_work_item`, `create_work_item`, `update_work_item`                                            | Initiatives, Epics, Tasks, hierarchy, assignment, descriptions, all five task states                       |
| `list_documents`, `get_document`, `create_document`, `update_document`, `delete_document`                             | All three nested documentation trees, Markdown content, opt-in public sharing, and page deletion           |
| `resolve_document_link`, `get_public_document`                                                                        | Resolve direct document links with project permissions, or read the public projection of a shared page     |
| `list_document_revisions`, `get_document_revision`, `compare_document_revisions`, `restore_document_revision`         | Revision history, historical reads, arbitrary title/Markdown comparisons, restoration as a new revision    |
| `list_work_item_comments`, `create_work_item_comment`, `update_work_item_comment`, `list_work_item_comment_revisions` | Markdown comments on all work item kinds, edits, immutable history, author and editor attribution          |
| `list_members`, `set_member`, `remove_member`                                                                         | Project role grants, role changes, and revocation                                                          |
| `list_project_users`, `get_project_groups`, `list_project_group_users`, `reconcile_project_groups`                    | Search existing Cognito accounts, inspect group membership and synchronization, retry provisioning/cleanup |
| `list_audit_events`                                                                                                   | Mutation audit history                                                                                     |

A regression test compares their operation identifiers with every operation in `public/openapi.json` and exercises the full lifecycle using the official MCP client. Profile and restoration are additional convenience tools. The product currently has no attachments, full-text search, hard deletion of projects/items, or identity invitations; MCP does not imply those capabilities.

Creates require an `idempotencyKey`; reuse the same key and identical input only when retrying the same create. Updates and removals require `expectedVersion` from a recent read. Existing membership changes also require that version. Lists accept `limit` (default 25, maximum 100; Cognito user listings maximum 60) and `cursor`; continue using `nextCursor` until absent. Large results may require a smaller page size. Successful product results are returned both as JSON text and under `structuredContent.result`. The profile tool returns its declared top-level profile object. Tool failures have `isError: true`; permission and conflict errors preserve the API status in their text.

## Agent attribution on every write

Every write tool requires a top-level `agentName`. Supply your agent's name on **every** mutation, including project creation, task creation/updates, comments, documentation creation/updates/restoration, and membership grants/removal. Read tools do not accept this parameter. The name is trimmed, limited to 80 characters, and must be a single line without control or direction-changing characters.

```json
{
  "project": "ROOT",
  "id": "ROOT-3",
  "patch": { "state": "Review" },
  "expectedVersion": 2,
  "agentName": "Release Assistant"
}
```

For `update_work_item`, this records an attribution such as **Erick Brown via Release Assistant**. dnt derives the user name from the authenticated account; agents cannot supply or override it. The original immutable principal remains the authorization and audit identity. `agentName` is a self-reported display label, never a permission or verified agent identity. It is scoped to a single call so two agents sharing an OAuth connection cannot overwrite each other's names.

Attribution snapshots are saved with every mutation's audit event, each document revision, work-item updates, and comments. The UI uses them in document history, page and work-item bylines, work item comments and their edit history, and the Administrator's Activity view. Restoration records the agent performing the restoration; the source revision keeps its original author. A later human or untagged edit replaces the current byline without carrying forward an earlier agent name.

Reuse the same `agentName`, input, and idempotency key on retries. Reusing a create key with a different agent name returns a conflict and never rewrites the original attribution. Write calls without `agentName` are rejected. The server also records the MCP transport source; the name itself remains self-reported. When a display name is unavailable, dnt uses a verified account email if present, otherwise the principal.

Refresh the dnt plugin's tool metadata in ChatGPT to discover the new arguments and comment tools. Ask your agent to use its chosen name on every dnt write.

Comments are available on Initiatives, Epics, and Tasks through `list_work_item_comments` and `create_work_item_comment`, and GET/POST `/projects/{project}/items/{id}/comments`. Project members can read and post. The author or a project Administrator can edit with `update_work_item_comment` or PATCH `.../comments/{commentId}`, requiring the current version. `list_work_item_comment_revisions` and GET `.../comments/{commentId}/revisions` expose every saved version. Lists are paginated oldest first. Markdown is limited to 20,000 characters and preserved without trimming. The UI renders it safely and offers syntax-colored source editing, preview, and history. Original authorship and editor attribution are separate. REST bodies cannot set either attribution.

`compare_document_revisions` takes `project`, `tree`, `documentId`, `fromRevision`, and `toRevision` (for example 3 and 20). REST uses GET `/projects/{project}/docs/{tree}/{id}/compare?from=3&to=20`. The result includes both revisions’ metadata and ordered `title`/`content` segments (`unchanged`, `added`, `removed`). Removing added segments reconstructs the exact earlier text; removing removed segments reconstructs the later text. Comparisons preserve whitespace and line endings. A bounded computation falls back to complete removed/added text for large changes and sets `simplified: true`. Historical reads and comparisons require current project membership. Restoring creates a new revision and leaves all prior versions intact.

## Transport and authorization

The server implements stateless MCP Streamable HTTP with the official TypeScript SDK. It negotiates supported protocol versions (including `2025-11-25`), returns JSON responses to POST, and acknowledges notifications with 202. It does not maintain session IDs, SSE streams, or server-to-client subscriptions. Clients send `Accept: application/json, text/event-stream`. Discovery (`initialize`, `tools/list`) is public; all tool execution requires an OAuth bearer token. GET returns an authentication challenge or 405 when authenticated.

Public metadata:

- Resource: `https://dnt.ejtbrown.com/.well-known/oauth-protected-resource/mcp`
- Authorization server: `https://dnt.ejtbrown.com/.well-known/oauth-authorization-server`
- Issuer: `https://dnt.ejtbrown.com`
- Canonical OAuth resource: `https://dnt.ejtbrown.com/mcp`

Tool definitions advertise OAuth scopes, read/write and destructive-action annotations, and output schemas. Missing authorization returns `mcp/www_authenticate`; invalid bearer credentials return HTTP 401 with `WWW-Authenticate`. A profile tool is marked `openai/profile`. OAuth redirects include the issuer parameter for ChatGPT's stable callback. Request origins are checked, and CloudFront caching is disabled for MCP, OAuth, and discovery.

Catalog schemas use portable regular expressions. Agent-name Unicode category checks run on the server rather than being advertised as JavaScript-only `\p{...}` patterns, which some MCP clients cannot import. Tests compile every published schema pattern with Python's standard regex engine. Discovery logs record known RPC methods, status/error codes, protocol/content negotiation, and tool count; they omit credentials, parameters, and tool results.

The OAuth broker uses authorization codes with mandatory S256 PKCE and exact resource/redirect binding. The shared sign-in broker is the upstream identity provider, backed by the existing Cognito pool and its dedicated confidential `dnt-mcp-browser` client. Only the identity broker holds that client secret. dnt independently verifies PKCE and the broker-signed ID token's signature, issuer, audience and nonce; its Cognito subject remains unchanged. Explicit browser consent, an HttpOnly/Secure cookie, and a CSRF token bind each approval to the person signing in. Upstream identity tokens are verified and discarded; they are never passed to an MCP client.

The consent HTML uses `Referrer-Policy: strict-origin` so native browser form submissions retain dnt's origin without disclosing the callback path, authorization code, or state in referrers. CloudFront preserves those origin-provided policies and applies its fallback policies to responses without them. Other OAuth responses retain `no-referrer`. Applying `no-referrer` to the consent page makes browsers send `Origin: null` on its form POST, which dnt rejects. Its Content Security Policy permits form navigation to dnt and the validated client's callback origin, because browsers also check the form's redirect destination. Browser regression tests exercise both Allow connection and Cancel through the HTTP handler, including the authorization-code exchange after approval.

MCP access tokens last 15 minutes. Refresh tokens rotate on every use, and reuse revokes the entire grant family. A connection expires absolutely after 30 days and must then be connected again. Refresh checks that the Cognito identity remains enabled and in a usable status. Project membership changes apply on every tool call; disabling a Cognito account blocks refresh, with already-issued access tokens valid for at most 15 minutes. Tokens are opaque random values, with only hashes stored in a dedicated DynamoDB table. Expiry is enforced in code as well as by DynamoDB TTL.

Parallel MCP reads are supported. OAuth refresh must be coordinated by the client across all workers sharing a connection: use one in-flight refresh, atomically publish the replacement token pair, and let waiting reads use that pair. A worker that sees a newer token generation should use it instead of refreshing the old generation. Do not submit the same refresh token again after an ambiguous network outcome, and do not automatically replay mutations. A genuine `invalid_grant` requires reconnection, not a refresh retry loop. Serializing a caller's reads is a temporary containment measure if its refresh coordination is unknown; it is not a DNT server concurrency requirement.

The focused `test/mcp-concurrency.test.ts` acceptance test sends concurrent reads through the public HTTP handler using the official MCP client, then repeats them after two ordinary single-use refreshes with a controlled expiry clock. It also checks that narrowed read-only scope still prevents writes. This test does not simulate duplicate refreshes and does not establish how an external client's workers coordinate credentials. Live connector acceptance should use ordinary authorized reads without recording tokens or forcing credential reuse.

Clients can revoke a connection using form-encoded POST to `/oauth/revoke` with their `client_id` and an access or refresh `token`. This revokes the grant family. Removing a plugin in ChatGPT removes the client connection; whether it also invokes server revocation is client behavior. Do not assume uninstall alone immediately revokes already issued credentials.

Only explicitly trusted CIMD document URLs in `mcpClientMetadataUrls` are fetched. The default is ChatGPT's stable document. Redirects must exactly match that document. The server advertises public-client authentication (`none`) and uses PKCE; it selects that supported method from ChatGPT's plural auth-method list even when its declared preferred method is `private_key_jwt`. Dynamic client registration and client secrets are not implemented. Other MCP clients require their HTTPS metadata document to be added deliberately and must support this OAuth flow. The enrolled DNT CLI has its own public metadata at `https://dnt.ejtbrown.com/dnt-cli-client.json`; only that client may use the exact native loopback callback `http://127.0.0.1:41239/callback`. Existing PKCE, consent, expiry, scope, and revocation rules remain unchanged. Run a separate user login per machine, never share refresh tokens between machines. AWS agents can continue using the existing SigV4 regional REST endpoint; those credentials are not MCP bearer tokens.

## Deploy and verify

Register `config/cognito-mcp-application.json` in the shared identity project. Set `mcpCognitoClientId` to the identity stack's `BrowserClientIddntmcp` output, `cognitoClientId` to `BrowserClientIddnt`, and `authDomain` to `BrowserLoginIssuer`. Bootstrap the updated runtime permissions boundary once with administrator credentials before releasing the application through the normal GitHub Actions → CodeBuild → CDK pipeline. The new Lambda needs `cognito-idp:AdminGetUser` only on the configured pool. The retained OAuth table is on demand, with TTL and point-in-time recovery.

Run `npm run check` for transport, full product parity, OAuth consent/PKCE/replay/rotation/revocation, Cognito signature verification, permission, and infrastructure checks. Browser tests cover the existing UI. `npm run smoke:mcp` verifies the deployed endpoint with a temporary synthetic account that has no memberships; see the script for its exact isolated OAuth record cleanup. It requires operator AWS credentials. It does not sign in as a real person or prove the human MFA flow.

For manual verification, connect the plugin and exercise discovery, sign-in, permitted reads/writes, denied cross-project access and denied User writes, stale versions, and refresh. Inspect logs for errors without recording tokens or authorization codes. The server never logs request bodies or tokens.

### Investigating connector disconnects

The MCP Lambda emits `mcp_request_started` and `mcp_request_completed` records, replacing the former discovery-only log. Each contains the Gateway request ID, an allowlisted route and HTTP method. Completion adds status, fixed category, allowlisted RPC method/error code, OAuth grant type/rejection reason, and duration capped at 120 seconds. No headers, bodies, query strings, identities, token hashes, arbitrary exception text, or response contents are logged. OAuth reasons are internal only; protocol responses and rejection decisions are unchanged. Existing log retention, IAM and alarms are unchanged. Do not alert on aggregate HTTP 400 counts: the same recurring pattern was present during successful reads.

For the next naturally occurring disconnect, record its UTC time and any Gateway request ID already supplied by the client; do not collect credentials or retry a refresh token. Use the existing API access and MCP Lambda log groups in a short time window. In CloudWatch Logs Insights, this aggregate query on the MCP group shows the categories without emitting request identifiers or content:

```text
fields event, category, status, rpcMethod, oauthGrant, oauthError, oauthReason
| filter event = "mcp_request_completed"
| stats count(*) as requests by category, status, rpcMethod, oauthGrant, oauthError, oauthReason
```

For an individual Gateway-generated request ID, filter that exact ID in both existing groups and inspect only `requestId`, `event`, `route`, `httpMethod`, `status`, `category`, `rpcMethod`, `rpcErrorCode`, `oauthGrant`, `oauthError`, `oauthReason` and `durationMs`. Allow for log-delivery delay. An arrival without completion points to interruption/timeout or missing logs. Completion and Gateway status disagreement points beyond the completed handler. `invalid_json`, `invalid_rpc`, `batch_rejected` and `protocol_unsupported` distinguish transport rejections; `rpc_error`, `tool_error` and `tool_authentication_required` also capture errors inside HTTP 200. `oauth_rejected` with `refresh_used` identifies the existing used-refresh branch, but cannot identify which client worker submitted it or why. `refresh_invalid` groups missing/expired refresh records and client/resource mismatch; `grant_invalid` groups missing/expired/revoked grants and binding mismatch. No token or account correlation is collected.

A Gateway request with no Lambda arrival is a delivery/logging question; absence alone is not proof of a client defect. A client error with successful server completion may have occurred after the server response. The server cannot observe a request that never reached Gateway, distinguish every caller disconnect, or identify external refresh-worker coordination. Preserve these uncertainties when reporting a cause. Never generate failure traffic or credential reuse to validate telemetry; use ordinary authorized reads and the isolated classifier/redaction tests.

OAuth recovery requires care: restoring an old OAuth table can resurrect revoked grants or used refresh tokens. Prefer a fresh empty OAuth table and require reconnection after recovery rather than restoring old credential state. Product data recovery is independent.

## Project Cognito groups

Project creation queues `dnt-proj-<SLUG>-admin`, `dnt-proj-<SLUG>-maintainer`, and `dnt-proj-<SLUG>-viewer` in the shared pool. Use `list_project_users` to find an existing account by email prefix, then `set_member` with its immutable principal. Roles map Administrator → admin, Maintainer → maintainer, User → viewer. User is read-only for tasks and all documentation trees. Maintainer edits content in every tree; Administrator additionally manages membership. Each person has one assigned role; higher roles inherit lower permissions. IAM principals remain dnt-only memberships.

`set_member` and `remove_member` change access immediately and queue Cognito synchronization. Poll `get_project_groups` for `ready`; use `list_project_group_users` to inspect actual group users. dnt memberships remain authoritative. External Cognito changes do not grant dnt access and are overwritten by reconciliation. Retry errors with `reconcile_project_groups` and a new idempotency key. These administration tools require project Administrator permission. All write tools accept `agentName` and record attribution.

`delete_project` requires the current project version. It immediately removes access and hides the project from listings, then deletes its three managed groups asynchronously. Data and audit records remain retained for recovery; the slug stays reserved. Former project administrators can continue calling `get_project_groups` and `reconcile_project_groups` after deletion to verify or retry cleanup. Wait for status `deleted`. There is no self-service project restoration or hard purge.

Use `list_projects` with `includeDeleted: true` to discover deleted projects you administered and resume cleanup checks after reconnecting. Deleted entries include `deletedAt`; they cannot be opened for content. The web sidebar offers the same list under Deleted projects.

## Global administration

`create_project` requires current membership in the shared Cognito `dnt-admin` group. `delete_project` requires that membership plus Administrator access to the target project. `get_identity` exposes `isDntAdmin` and `canCreateProject` for discovery. These checks apply to every MCP/API call, including creation retries, and fail closed if Cognito is unavailable. They do not trust token group claims. Existing connections reflect group removal without a token refresh; IAM principals cannot create or delete projects. Project group synchronization never changes the global `dnt-admin` group. Identity operators manage this global membership in Cognito.

## Direct links and public pages

Work item and document responses include `url`. Work items use `/t/<project>-<ordinal>`; documents use `/d/<user|maintainer|admin>-<UUID>`. Pass the portion after `/d/` as `reference` to `resolve_document_link` to read the page with normal project membership, or `get_public_document` to read only its current public title and Markdown. There is no public listing or history. The public REST read is GET `/api/v1/public/documents/{reference}`, without authentication; MCP tool execution still uses account linking.

Documents default to `public: false`. Set `input.public` on `create_document`, or `patch.public` on `update_document`, to publish or revoke. Publication changes are versioned and attributed like edits. Restoring content preserves the current publication choice. Public access never grants edit or history access. Deleted pages, private pages, and pages in deleted projects return the same public 404 response.

`delete_document` requires the current `expectedVersion` and Maintainer or Administrator. Delete children first; deleting a parent with children fails without changing it. Deletion removes the current page and direct-link lookup atomically; immutable revisions remain private and unavailable through the product. Supply `agentName` on publication changes and deletion as on every write.

## Workflow extensions

`list_work_item_revisions` and `get_work_item_revision` expose immutable task scope/state history. Work item create/patch schemas support `dueDate` (optional calendar date), `dependencies` and `relatedTasks` (full Task IDs), plus `Cancelled`. `delete_work_item` is a version-checked soft deletion with retained revisions.

`create_work_item_comment.input.parentCommentId` and optional `parentCommentVersion` create replies to comments or replies; the server records the exact parent revision. `react_to_comment` requires explicit `approval` or `acknowledgement` and current `commentVersion`. `list_comment_reactions` exposes the distinction and any withdrawal; `withdraw_comment_reaction` can only withdraw the caller's own reaction. Every write requires `agentName`; approvals must not be inferred from unrelated content or the agent display name.

`import_work_item_comment` retains source metadata and historical approval labels without impersonating the original actor or creating new live approval. See [workflow.md](workflow.md). Actual Jira migration is separate and must be verified.

Task and document changes also produce a private [metadata-only SNS feed](change-events.md). MCP remains stateless HTTP; this does not create a persistent notification connection or automatically wake a ChatGPT dot. An authorized event receiver must be connected separately.

## Incremental change discovery

`list_changes` provides compact per-project mutation metadata. Follow every `nextCursor`, then save the terminal `checkpoint` for the next poll. Check `baselineRequired` and historical coverage; use `since` only on an initial request. Current membership is enforced. See [consumer and initial-snapshot protocol](change-feed.md).
