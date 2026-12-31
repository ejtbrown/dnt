# Authorized project reel publishing

OpenClaw uses two narrowly typed social publishing operations, `instagram.publish_reel` and `facebook.publish_reel`. They are separate from Instagram's existing image publishing operation and require distinct explicit tool-only Use grants on the corresponding project secret. They do not grant a new role, direct credential read, or access to another project's files.

## Handoff

1. An authorized project user uploads the approved MP4 to DNT Files, in a tier the intended bot can read. Do not hand off a mutable filename, temporary signed URL, or Slack attachment.
2. Copy the stable authenticated **version link**, `/f/PROJECT/FILE_UUID/VERSION_UUID`, into a request addressed to the project's authorized social bot in Slack, with the requested caption and destination(s). The bot must already accept that sender as a boss.
3. Invoke `dnt_instagram_publish_reel` and/or `dnt_facebook_publish_reel` with the project slug, the relevant secret's catalog UUID, the file UUID, version UUID, and caption. The registry's original bot principal is authenticated for every call.
4. A pending result means provider encoding or reconciliation is ongoing. The tool polls the same receipt at one-minute intervals for normal processing. Continue later with exactly the same arguments if still pending. A published result contains the verified platform media ID and public permalink. **Do not report pending, failed, denied, or reconcile_required as publication success.**
5. The same immutable file version can be published at most once per enrolled project, platform, and destination account. Reusing it with a changed caption is denied; a new approved version is required for a deliberate new post. If a response was lost, repeat the exact arguments to inspect/reconcile the existing receipt, never manufacture a new file version as a retry.

## Account setup (disabled by default)

In **Secrets**, open the stored credential and expand **Reel publishing account**. Choose Facebook Page, Instagram Login, or Instagram through Facebook Login. Enter the field name holding the token. For Instagram through Facebook Login with a user token, also enter the Facebook Page ID. Use **Verify identity** to see the provider-confirmed name and numeric ID, then **Connect verified account**. Verification makes read-only calls. The broker repeats the identity check at connection and publication. The provider still enforces publishing scopes and app review when publishing.

Use **Check connection** to inspect an existing binding and **Disconnect account** to revoke it. The connected account is scoped to this project, credential and platform. The existing Bot permissions form controls who may use it. Enable Tool-only Use and the platform’s Reel operation for the intended bot.

The broker release must support `social.account` and its trusted `reelFileOrigin` must be set at deployment. Connections take effect without a restart. Existing host-configured bindings are shown and remain usable until replaced or disabled in the UI. Account rotations use the existing Store or rotate values form.

## Data transfer and durability

DNT alone re-authorizes the bot and mints a short-lived download for the exact, SHA-256 verified immutable S3 object inside the encrypted broker envelope. The worker checks the enrolled Files bucket and exact project/role-tier/file/version key, and streams the MP4 to independently verify its header, byte count and full SHA-256 before it sends that download URL to the enrolled Meta provider. Transfers that exceed the bounded broker request deadline fail before publication, rather than posting unverified bytes. No signed URL, file bytes, provider token, raw provider response, or caption is placed into model context by the worker or stored in the operation ledger. S3 stays private; a grant authorizes a narrow, expiring GET for the intended media transfer. The bot receives only a typed publication receipt. Existing project Vault CAS-protected publication state is domain-separated by project, platform, account and immutable version, including a digest of caption and content. The write-ahead state prevents duplicate public mutation after an ambiguous timeout. Facebook's known video ID can be reconciled by status and verified permalink. If Instagram says an exact container was published but its media ID was lost, return reconcile_required rather than guessing or republishing. An operator can inspect the enrolled account's media interface to reconcile it. Do not delete the ledger or retry a different version to bypass this case.

Mock validation covers the complete typed operations without any actual external post, credential grant or public file exposure.

The two typed reel operations use a bounded 22-second encrypted broker envelope within the 28-second DNT API invocation. Existing credentials and GitHub operations retain their 8-second envelope and single-attempt semantics.
Media must be fast enough to stream and SHA-256 verify within the remaining deadline (approximately 13 seconds before overhead, reserving time for provider work). The 512 MiB storage limit does not imply every file will publish within that time. If preflight cannot finish, publication fails before transfer to Meta; shorten/re-encode the reel or retry the unchanged approved operation when connectivity improves.

### Worker release

For the one-time upgrade from the OAuth broker release, run `sudo bash infra/vault-worker/social/install.sh` from this release on the Vault host. The installer stages and tests the worker, preserves its config and existing grants, and restores the previous unit on an activation failure. After activation, administrators manage each account entirely in Secrets.
