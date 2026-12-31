# Deploy and operate dnt

## Current prerequisites

The checked-in configuration targets account `264702148921`, region `us-east-2`, and `dnt.ejtbrown.com`. The shared Cognito pool and login domain are owned by the sibling `ejtbrown-cognito` project.

For a new installation:

1. Configure an invitation-only Cognito pool and HTTPS login domain. Register the public clients described by `config/cognito-application.json` and `config/cognito-mcp-application.json`, adjusting their redirects to your domain. The second client is dedicated to MCP account linking.
2. Set all values in `config/deploy.json`: account, region, hosted zone, domain, repository, immutable GitHub repository/owner IDs, trusted runner actor IDs, CodeConnections ARN, pool/client IDs, `mcpCognitoClientId`, trusted `mcpClientMetadataUrls`, and auth domain. Pool/client IDs are public identifiers; client secrets must never enter this browser application.
3. Declare `dnt-admin` in the shared identity service group manifest, then add the initial operator to that Cognito group. dnt verifies current membership when creating or deleting projects; there is no deployment allowlist. Creation gives that account project Administrator rights, and deletion requires both permissions.
4. Grant your CodeConnections GitHub App access to the repository and configure GitHub's AWS OIDC provider. Limit the App's repository selection because connection-token access is scoped to the connection.
5. Register externally managed agent IAM role ARNs in `agentRoles`. DNT-managed bots enroll automatically when `botTrustAnchorArn` is configured.

## Initial tooling setup

With Node.js 24 and administrator credentials for the target account:

```sh
npm ci
npm run check
AWS_PROFILE=default npm run bootstrap
```

`bootstrap` verifies the account, displays the tooling diff, deploys `dnt-tooling`, then creates dedicated `dnt-cdk-toolkit` bootstrap stacks with qualifier `dntkit001` in `us-east-2` and `us-east-1`. It attaches the dnt CloudFormation execution policy instead of the default AdministratorAccess policy. It does not modify another project's CDK toolkit.

The CodeBuild project is a GitHub Actions runner using the existing CodeConnections GitHub connection. Its ambient role can retrieve that connection's runner/source token and write its logs. It cannot deploy. [AWS CodeBuild runner workflow](https://docs.aws.amazon.com/codebuild/latest/userguide/action-runner.html).

The separate GitHub OIDC deployment role trusts only `repo:ejtbrown@9349498/dnt@1451000902:ref:refs/heads/main`, with the STS audience. The tooling stack is not included in routine application deployment. Treat future tooling/policy changes as an administrator operation using the bootstrap command after review.

## Application release

Publish an initial baseline to GitHub, install the PR-only main ruleset with `npm run protect-main`, and release the implementation through a pull request. The ruleset requires a successful `validate` check and blocks force pushes and branch deletion. It requires no additional reviewer for a single-owner repository.

- Pull requests from this repository run `npm run check` and the browser workflow tests on CodeBuild, without deployment permissions. Fork PRs are skipped. CodeBuild additionally requires the triggering GitHub actor to be in `runnerActorIds` (initially only the owner), so changing a fork’s workflow cannot bypass the runner’s server-side gate. Review external contributions before copying them to a trusted branch; add collaborator IDs deliberately.
- A merged pull request to `main` runs the same checks, assumes the dnt deployment role through GitHub OIDC, and runs `npm run deploy`.
- Deployment jobs are serialized and are not cancelled halfway through infrastructure changes.
- `deploy` verifies the account and both Cognito clients, synthesizes stacks, displays diffs, deploys certificate/data, then deploys the application using the certificate output and Cognito parameters.
- Before assuming AWS credentials, the workflow verifies that its commit is the merge result of a pull request to this repository’s `main`. Direct pushes and manual executions do not qualify.

The routine stacks are:

| Stack             | Region      | Owns                                                  |
| ----------------- | ----------- | ----------------------------------------------------- |
| `dnt-certificate` | `us-east-1` | ACM certificate and validation                        |
| `dnt-data`        | `us-east-2` | Product and OAuth DynamoDB tables, content bucket     |
| `dnt-app`         | `us-east-2` | API, Lambda, web bucket, CloudFront, DNS, logs, alarm |

The synth output contains the reviewable CloudFormation templates in ignored `cdk.out/`. Strong cross-stack references deliberately protect the data stack's exported resources. Do not rename stateful constructs or remove references without a migration plan.

## First project and sign-in

For MCP installation, OAuth lifetimes, complete tool coverage, and verification, see [the MCP guide](mcp.md).

After deployment, obtain `AgentApi`, `AgentInvokeArn`, `McpUrl`, and `Url` from `dnt-app` outputs. Open the site and sign in using the invited account. Complete the temporary-password change and Cognito MFA enrollment, then create the first project in the workspace.

Additional people must first be invited through the shared Cognito process. The app does not send invitations or create users. Have each person sign in and copy their `cognito:<sub>` identity from the workspace, or obtain their subject from the shared pool's user record. A project Administrator grants that identity membership. Never use email addresses as membership keys.

For an agent role, attach an IAM policy with `execute-api:Invoke` limited to the actual `AgentInvokeArn`. Add the canonical role ARN to the deployment's `agentRoles`, deploy, then grant `iam:arn:aws:iam::ACCOUNT:role/PATH/ROLE` the appropriate project role. Do not grant application-data bucket access to agents; all operations use the API.

## DNT-managed bot identities

Configure `botTrustAnchorArn` in `config/deploy.json` with the canonical IAM Roles Anywhere trust anchor ARN in the DNT AWS account and region. Deploy the updated tooling boundary before the application stack using the existing bootstrap procedure. An empty setting keeps new bot enrollment unavailable.

A DNT administrator can create a bot in **Bots**. DNT commits the bot and its enrollment request together. The existing stream worker provisions an IAM role under `/dnt/bots/` and an IAM Roles Anywhere profile limited to that role. The bot ID is permanent and the role trusts a certificate whose subject common name is `dnt-bot-<id>` from the configured trust anchor. Issue and install that certificate and its private key on the runner through the trusted CA workflow. DNT returns the role and profile ARNs after enrollment. The runner can poll `GET /agent/v1/bots/self` with the bot’s own temporary AWS credentials to retrieve its current profile and version. The `dnt-openclaw-runner` workload identity can read the ready-bot registry at `GET /agent/v1/runner/bots` so Skully can reconcile its installed bots. Bot profiles include the Codex hosts granted by DNT administrators.

Bot administrators configure **Agent bosses (Slack)** by selecting a named candidate and saving the bot. The integration worker refreshes the workspace directory every five minutes using the existing Slack member-read capability. It offers active local bot users only when Slack returns the exact app, user, and bot IDs; no new scopes are requested. The candidate list is administrator-only; the target bot itself is excluded. A cache older than ten minutes is unavailable for new grants, but existing grants may still be preserved or removed. API writes revalidate newly added tuples against the current candidate directory. No candidate is granted access merely by discovery.

App-mediated senders require a separate trusted registration because the app's own bot user is not the identity used when an app posts on behalf of a human. For an installation where the operator has independently verified the exact authenticated event sender tuple, maintain the private DNT data record with partition key `BOTS`, sort key `AGENT_BOSS_REGISTRATIONS`, numeric record version, and value containing an array of `{label, teamId, appId, userId, botId: null}` registrations. Use a conditional versioned write and retain the verification evidence privately; never commit deployment-specific sender IDs to the public repository. Discovery includes such a registration only while the exact human user is active in the configured workspace. Neither message text nor a user-supplied mention is proof of identity. A ChatGPT app-mediated sender and the ChatGPT Slack bot may therefore appear as separate candidates. There is no automatic authorization or change to credential, project, channel, or DNT management grants.

The authenticated runner registry includes `slack.agentBosses` (an empty list when not configured), filtered to the bot's current workspace. `slack.dmUsers` remains the current, verified human boss mapping. The runtime must distinguish direct human sends from app-mediated identities, match all four agent identity fields on authenticated event envelopes, and enforce existing allowed channel/project boundaries independently. Do not infer human authorization from an app-mediated user's ID or accept sender claims in message text. A removed or malformed tuple fails closed on the next successful policy reconciliation; missing fields on legacy records do not create grants.

A DNT administrator who administers a project can grant that project to a bot as User or Maintainer. The permissions apply throughout the project. The existing application role rules apply to all work and all callers. DNT checks current membership on each request and checks it again at mutation commit. The IAM role grants invocation of the DNT agent API. DNT records each bot write with the role's authenticated principal and the bot's registered name at the time of the write. Skully records delegated Codex results through that same bot identity. Additional AWS access requires its own IAM policy design.

Deletion denies new DNT requests immediately. The worker then deletes the owned Roles Anywhere profile and IAM role. The DNT bot record stays as a tombstone, and retained project membership history cannot reactivate it. **Retry IAM synchronization** queues another attempt when AWS cleanup or provisioning fails. Inspect the shared group/identity worker logs and failure queue for details. Never remove a role or profile that is missing the bot ownership tag.

## Bot inbound mail

With `botMail` enabled, `npm run bootstrap` provisions the SES identity for
`dnt.ejtbrown.com` and publishes DNS verification records. Release the app after
SES verifies the domain. The app provisions the MX record, a private S3 bucket
with 30-day expiration, and the mailbox API. Then use administrator AWS
credentials to run `npm run activate:bot-mail`. This checks the deployed rule
and looks for another active regional receipt rule set before activation.

Existing ready bots receive addresses on the next integration reconciliation.
Send a tagged test message to the bot address and another to its `-admin`
address. In **Bots → Mail**, check both inboxes as a DNT administrator, then
verify the bot IAM API sees only the tagged test message. Prior aliases continue
to deliver after a rename. The UI renders mail as plain text, and Skully reads
it during existing bot runs.

## Live smoke checks

Run `AWS_PROFILE=default npm run smoke:storage` after the data stack exists to test the real DynamoDB/S3 adapters and service behavior. It isolates all records and objects under a random namespace and cleans only its own exact keys, including S3 versions. It does not test API Gateway authentication.

Perform these additional checks after initial deployment and relevant infrastructure or authentication changes:

1. Sign in through Cognito with an invited user, including the shared MFA/passkey flow. Confirm the exact callback and logout behavior. Reloading starts a new code flow because tokens stay in memory. DNT silently reauthorizes through a top-level `prompt=none` PKCE redirect before its short-lived access token expires. Only UI selections, unsaved form/comment drafts, original revision numbers, and idempotency keys are held temporarily in tab session storage; tokens remain in memory. Restoration is bound to the original account and current permissions are fetched again. Renewal waits for active API requests to settle and never replays a write. If SSO has expired, sign-in is cancelled, or a freshly renewed token is rejected, automatic attempts stop and an explicit sign-in choice retains the drafts. A full tab close ends session-storage recovery. Explicit Sign out clears the snapshot and shared broker session. The broker’s fixed seven-day deadline and 15-minute token lifetime remain unchanged.

2. Confirm missing tokens, ID tokens, wrong app-client tokens, and unknown project identities cannot read content.
3. Create an initiative, epic, and task. Retry a POST with the same key and verify the original ID returns. Send two edits with the same `If-Match` and verify one fails.
4. Confirm a User can read every documentation tree and old revisions but cannot create/edit/delete content. Confirm a Maintainer can edit every tree and cannot manage membership. Confirm users can withdraw only their own prior reactions.
5. Exercise an IAM role's `/me`, project listing, and a permitted task edit. Verify the stable role identity matches its membership.
6. Verify private S3 URLs fail, `/api/*` responses are uncached, callback routing loads the SPA, and API failures remain JSON.
7. Check Lambda/API Gateway logs and CloudFront request metrics, provision operational alarm notifications, and test a restore into separate resources before relying on backups.

The tests cover service-level concurrency, authorization, revisions, pagination, and important synthesized resource settings. They do not prove AWS service policy execution or DynamoDB/S3 failure behavior end to end.

## Recovery and retention

DynamoDB point-in-time recovery restores to a new table. Restore S3 content alongside it and verify all committed revision pointers. Switch the application to restored resources through an explicit CDK migration; a new table name alone does not reconnect the stack automatically. If a table is restored to an earlier point, stop writes and account for identifiers already issued afterward before resuming; reusing old ordinals is unsafe.

S3 versioning and immutable content keys retain prior document bodies. Failed writes may leave orphan objects. Do not add blanket object-expiration rules; historical revisions can still reference old objects. In-app restoration writes a new revision using old content, preserving history.

Application rollback should deploy the prior compatible commit and its assets; it does not reverse data writes. Avoid incompatible schema changes without an explicit migration and rollback plan. Stateful resources remain retained on deletion, and stack/table deletion protection is enabled. Disabling those controls is not a routine cleanup step.

## Project group worker rollout and verification

Changes to the runtime boundary or CloudFormation execution policy require the operator to run `npm run bootstrap` with administrator credentials before merging an application release. This release adds shared-pool directory/group permissions, stream consumption, an SQS failure destination, and event-source mapping deployment permissions. The groups do not attach IAM roles, so the worker needs no `iam:PassRole`. The action baseline was checked with IAM Policy Autopilot against `src/groups/cognito.ts`, narrowed to the configured pool, and separated into HTTP read-only and worker write privileges.

After deployment, `npm run smoke:groups` exercises real DynamoDB transactions, the deployed stream worker, and Cognito group creation, administrator assignment, IAM denial, and deletion in a randomly named temporary project. It uses an existing enabled dnt-admin account in the in-process service, verifies creator group membership and denial for a synthetic IAM project administrator, and never creates/invites users. It does not bypass API authentication over HTTP. The script removes only records it created after confirming group deletion. If cleanup fails, it prints the temporary project slug for recovery and retains the outbox/records. Run `npm run smoke:mcp` separately to verify the deployed HTTP MCP catalog and authorization, and `npm run smoke:storage` for document storage.

For a persistent sync error, check Members → Cognito groups and the GroupWorker logs. Resolve any group ownership collision without taking over another application's group, then choose Retry synchronization. `GroupFailuresQueue` in the application stack outputs identifies exhausted events; its payload references stream failures and may require inspecting the original project row. A long-running `syncing` state after a timeout can also be retried. Existing projects need one explicit reconciliation after upgrading from a release without group synchronization. At this rollout the production data table contained no existing projects.

### dnt-admin rollout

The shared Cognito repository owns the `dnt-admin` declaration in `config/auth.json`. Deploy that manifest and add the existing operator to the group before releasing dnt enforcement. Update dnt's operator-owned runtime boundary with `npm run bootstrap` to allow `AdminListGroupsForUser` on the configured pool; HTTP Lambdas receive this read permission and the project worker does not need it. The SDK action is verified with IAM Policy Autopilot. `projectCreators` and `PROJECT_CREATORS` are removed, including their authorization fallback.

Group membership is checked through Cognito on each privileged request, including idempotent creation retries. Membership changes apply to an existing authenticated session without waiting for token refresh. A failed directory lookup denies the operation with 503. IAM identities and disabled/deleted accounts cannot satisfy this requirement. A request already authorized and in flight may finish during a concurrent group removal. Group membership itself is administered by identity operators, never by a project membership endpoint.

## Workflow and event release

This release adds immutable work-item revisions, explicit nested decision reactions and the [metadata-only change feed](change-events.md). Review and apply the scoped tooling-policy change before merging the application release: the runtime boundary adds `sns:Publish` only on `dnt-app-changes`, and the deployment policy adds topic resource management only for that exact topic. No subscriptions are created automatically. Run the full check and browser suite on the exact release commit, then verify the stream worker and an explicitly authorized receiver before retiring polling.

All project members now read all documentation trees. The trees are content audiences, not security partitions. User is strictly read-only, Maintainer can add/edit/soft-delete work items and add/edit/delete documents and add/edit comments, and Administrator additionally manages project membership. A project membership grant invites an existing enabled shared-Cognito account; DNT does not create new accounts or send enrollment email. Original author/actor labels remain historical; transport provenance (`web`, `agent`, `mcp`) is server-assigned, but a `web` API token is not proof of an interactive human action.

Ordinary reloads and private entry points also try `prompt=none` once. A per-tab noncredential stop flag prevents automatic attempts after errors, cancellation or explicit logout; successful sign-in clears it. Anonymous public document links stay public without an unsolicited redirect. Renewal rechecks active requests after asynchronous PKCE preparation immediately before capturing drafts and navigating.

### Bot avatars and Slack

The bot integration worker checks DNT once per minute when idle. It generates a square cartoon PNG from the bot name and SOUL.md using the OpenAI Images API. DNT stores the PNG in its private content bucket and loads it on the bot's page for administrators and the bot's bosses. The image stays with that identity after later profile edits. Store the dedicated avatar-generation API key in Secrets Manager in us-east-2 under `dnt/avatars/openai`. Skully uses a separate API key stored under `dnt/openclaw/openai`.

To turn on automatic Slack enrollment, create a private **DNT Bot Manager** app in the project workspace and authorize it once with a workspace-level user who can install apps, invite and remove members, and belongs to the project channels. Give its user token the following scopes.

```yaml
display_information:
  name: DNT Bot Manager
oauth_config:
  scopes:
    user:
      - app_configurations:write
      - managed_apps:install
      - channels:read
      - channels:write
      - groups:read
      - groups:write
settings:
  org_deploy_enabled: false
  token_rotation_enabled: false
```

Store the user OAuth token and workspace ID in the DNT account's Secrets Manager in us-east-2 under `dnt/slack/manager` as JSON with `userToken` and `teamId`. Slack's workspace policy still governs app installation. Approvals requested by that policy must be resolved in Slack. [Slack Add to Slack setup](https://docs.slack.dev/app-management/add-to-slack/getting-started/).

A DNT administrator who is also a project administrator can edit that project's channel IDs under **Members → Slack project channels**. Each bot has its own app and icon. Its managed channel membership is the union of its current project grants. Clearing a mapping, revoking a grant, or deleting a project prompts removal when the bot has no remaining grant for that channel. Bot deletion removes the Slack app and schedules deletion of the credential under `dnt/slack/bots/<bot-id>`. Slack displays the app identity, and a Socket Mode client can consume the bot-specific credentials from Secrets Manager with its own authorized access.

If Slack reports that app creation needs review, use the DNT bot UUID in the Slack app description to locate any app left by the interrupted request. After confirming which app belongs to that bot, an operator can restore the checkpoint by writing the app ID and workspace ID as `appId` and `teamId` in `dnt/slack/bots/<bot-id>`. Include the app-level token as `appToken` if available. If Slack confirms that no app was created, clear the pending creation checkpoint in the bot's integration row before retrying.

Skully connects each bot to Slack with its own Socket Mode credentials. A bot handles @mentions in its DNT-authorized channels and follow-ups in threads it starts. Its DM allowlist uses Slack members whose email matches a verified DNT boss email in the same workspace. A boss without a matching active Slack account stays outside the DM allowlist.

In **Members → Slack project channels**, an administrator can enable replies to general conversation. This starts disabled. When two of a bot’s projects share a channel, both project settings must allow general conversation for the bot to reply to unmentioned posts there.

### Project repositories

Use **Repos** inside a project to register the GitHub repositories it owns.
Project members can view the registry. A DNT administrator who also administers
the project can add, edit, or remove registrations. A repository belongs to one
active project. Removing a registration removes the relationship from DNT and
Skully while retaining the repository on GitHub.

Skully uses the repository name and branch from DNT. Use the GitHub repository
ID when connecting a private repository to an installed GitHub App. The app
credential stays in Skully's repository-level credential configuration. The
project registry carries repository metadata and never carries keys or tokens.
