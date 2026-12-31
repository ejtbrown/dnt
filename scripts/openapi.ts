import { uploadInput, renameInput } from "../src/shared/files.js";
import { mkdirSync, writeFileSync } from "node:fs";
import { z } from "zod";
import { repoInput, repoPatch } from "../src/shared/repos.js";
import { slackChannelsInput } from "../src/bots/integrations.js";
import {
  agentBossInput,
  botInput,
  botPatch,
  botGrantInput,
} from "../src/bots/model.js";
import {
  docInput,
  commentInput,
  commentPatch,
  commentImportInput,
  reactionInput,
  docPatch,
  itemInput,
  itemPatch,
  itemLabels,
  labelSchema,
  memberInput,
  projectInput,
  sessionLockInput,
  roles,
  states,
  kinds,
} from "../src/shared/model.js";
const ref = (name: string) => ({ $ref: `#/components/schemas/${name}` });
const json = (schema: unknown) => ({ "application/json": { schema } });
const version = { type: "integer", minimum: 1 };
const date = { type: "string", format: "date-time" };
const string = { type: "string" };
const object = (
  properties: Record<string, unknown>,
  required = Object.keys(properties),
) => ({ type: "object", properties, required, additionalProperties: false });
const slackChannels = z.toJSONSchema(slackChannelsInput.shape.channels);
const sessionLock = { type: ["string", "null"], format: "uuid" };
const project = object({
  slug: string,
  name: string,
  description: string,
  sequence: { type: "integer" },
  administrators: { type: "integer", minimum: 1 },
  version,
  createdAt: date,
  updatedAt: date,
});
(project.properties as Record<string, unknown>).sessionLock = sessionLock;
(project.properties as Record<string, unknown>).deletedAt = date;
(project.properties as Record<string, unknown>).slackChannels = slackChannels;
(project.properties as Record<string, unknown>).slackGeneralConversation = {
  type: "boolean",
};
const membership = object({
  project: string,
  principal: string,
  role: { enum: roles },
  version,
});
(membership.properties as Record<string, unknown>).sessionLock = sessionLock;
(membership.properties as Record<string, unknown>).deletedAt = date;
for (const key of ["username", "name", "email"])
  (membership.properties as Record<string, unknown>)[key] = string;
const item = object(
  {
    id: string,
    url: { type: "string", format: "uri" },
    project: string,
    ordinal: { type: "integer", minimum: 1 },
    kind: { enum: kinds },
    parentId: { type: ["string", "null"] },
    title: string,
    description: string,
    state: { enum: states },
    assignee: { type: ["string", "null"] },
    assigneeName: {
      type: "string",
      description: "Registered name of the assigned bot, when available.",
    },
    dueDate: { type: ["string", "null"], format: "date" },
    labels: z.toJSONSchema(itemLabels),
    dependencies: { type: "array", items: string },
    relatedTasks: { type: "array", items: string },
    deletedAt: date,
    version,
    createdAt: date,
    updatedAt: date,
    updatedBy: string,
    attribution: ref("Attribution"),
  },
  [
    "id",
    "url",
    "project",
    "ordinal",
    "kind",
    "parentId",
    "title",
    "description",
    "assignee",
    "labels",
    "version",
    "createdAt",
    "updatedAt",
    "updatedBy",
    "attribution",
  ],
);
const document = object({
  public: { type: "boolean" },
  url: { type: "string", format: "uri" },
  id: { type: "string", format: "uuid" },
  project: string,
  tree: { enum: roles },
  parentId: { type: ["string", "null"] },
  title: string,
  objectKey: string,
  version,
  createdAt: date,
  updatedAt: date,
  updatedBy: string,
  attribution: ref("Attribution"),
});
const bot = object({
  id: { type: "string", format: "uuid" },
  name: string,
  soul: string,
  bosses: { type: "array", items: string },
  roleArn: string,
  version,
  status: { enum: ["provisioning", "ready", "deleting", "deleted"] },
  createdAt: date,
  updatedAt: date,
});
const botHostList = {
  type: "array",
  items: { enum: ["mac-dev", "linux-dev", "win11-dev"] },
};
Object.assign(bot.properties, {
  profileArn: string,
  error: string,
  codexHosts: botHostList,
  avatarVersion: string,
});
const avatarImage = {
  type: "string",
  contentEncoding: "base64",
  contentMediaType: "image/png",
};
const mailSummary = {
  id: string,
  receivedAt: date,
  from: string,
  subject: string,
  recipients: {
    type: "array",
    items: object({ address: string, tag: string }, ["address"]),
  },
};
const schemas: Record<string, unknown> = {
  Bot: bot,
  BotRuntimeProfile: object({
    id: { type: "string", format: "uuid" },
    name: string,
    soul: string,
    bosses: { type: "array", items: string },
    codexHosts: botHostList,
    version,
  }),
  RunnerBotPage: object(
    {
      items: {
        type: "array",
        items: object(
          {
            id: { type: "string", format: "uuid" },
            roleArn: string,
            profileArn: string,
            codexHosts: botHostList,
            version,
            slack: object({
              teamId: string,
              appId: string,
              userId: string,
              dmUsers: { type: "array", items: string },
              channels: {
                type: "array",
                items: object({
                  id: string,
                  generalConversation: { type: "boolean" },
                }),
              },
            }),
          },
          ["id", "roleArn", "profileArn", "codexHosts", "version"],
        ),
      },
      nextCursor: string,
    },
    ["items"],
  ),
  BotPage: object(
    { items: { type: "array", items: ref("Bot") }, nextCursor: string },
    ["items"],
  ),
  BotMailSummary: object(mailSummary),
  BotMailMessage: object({
    ...mailSummary,
    text: { type: ["string", "null"] },
  }),
  BotMailPage: object(
    {
      items: { type: "array", items: ref("BotMailSummary") },
      nextCursor: string,
      addresses: {
        anyOf: [
          object(
            {
              address: string,
              canonical: string,
              adminAddress: string,
              previousAddresses: { type: "array", items: string },
              previousAdminAddresses: { type: "array", items: string },
            },
            ["address", "canonical"],
          ),
          { type: "null" },
        ],
      },
    },
    ["items", "addresses"],
  ),
  AgentBossCandidatePage: object({
    available: { type: "boolean" },
    items: { type: "array", items: z.toJSONSchema(agentBossInput) },
  }),
  BotInput: z.toJSONSchema(botInput),
  BotAvatar: object({
    image: avatarImage,
    avatarVersion: string,
  }),
  BotAvatarDraft: object({ id: { type: "string", format: "uuid" } }),
  BotAvatarPreview: object(
    {
      id: { type: "string", format: "uuid" },
      status: { enum: ["queued", "generating", "ready", "error"] },
      image: avatarImage,
      error: string,
    },
    ["id", "status"],
  ),
  BotAvatarVersion: object({ avatarVersion: string }),
  BotIntegrationStatus: object(
    {
      avatar: { enum: ["pending", "ready", "error"] },
      avatarError: string,
      slack: { enum: ["pending", "ready", "error", "removed"] },
      slackError: string,
      slackChannels: { type: "array", items: slackChannels.items },
    },
    ["avatar", "slack", "slackChannels"],
  ),
  ProjectRepo: object(
    {
      id: { type: "string", format: "uuid" },
      repository: string,
      url: { type: "string", format: "uri" },
      defaultBranch: string,
      githubRepositoryId: { type: "integer", minimum: 1 },
      version,
      createdAt: date,
      updatedAt: date,
    },
    [
      "id",
      "repository",
      "url",
      "defaultBranch",
      "version",
      "createdAt",
      "updatedAt",
    ],
  ),
  ProjectRepoPage: object(
    { items: { type: "array", items: ref("ProjectRepo") }, nextCursor: string },
    ["items"],
  ),
  ProjectRepoInput: z.toJSONSchema(repoInput),
  ProjectRepoPatch: z.toJSONSchema(repoPatch),
  SlackChannelsInput: z.toJSONSchema(slackChannelsInput),
  SlackChannelSettings: object({
    channels: slackChannels,
    generalConversation: { type: "boolean" },
    version,
  }),
  BotPatch: z.toJSONSchema(botPatch),
  BotGrantInput: z.toJSONSchema(botGrantInput),
  Change: object(
    {
      eventId: string,
      sequence: { type: "integer", minimum: 1 },
      project: string,
      action: string,
      target: string,
      at: date,
      resource: object(
        {
          entityType: {
            enum: ["work_item", "document", "comment", "reaction"],
          },
          id: string,
          version,
          itemId: string,
          commentId: string,
          tree: { enum: roles },
          kind: { enum: kinds },
          url: { type: "string", format: "uri" },
        },
        ["entityType", "id", "version"],
      ),
    },
    ["eventId", "sequence", "project", "action", "target", "at"],
  ),
  ChangeGap: object({
    error: string,
    baselineRequired: { const: true },
    watermark: { type: "integer", minimum: 0 },
    checkpoint: string,
    coverage: { type: "object" },
  }),
  ChangePage: object(
    {
      items: { type: "array", items: ref("Change") },
      watermark: { type: "integer", minimum: 0 },
      nextCursor: string,
      checkpoint: string,
      baselineRequired: { type: "boolean" },
      coverage: object({
        firstSequence: { type: ["integer", "null"] },
        historyComplete: { type: "boolean" },
        note: string,
      }),
    },
    ["items", "watermark", "baselineRequired", "coverage"],
  ),
  PublicDocument: object({
    id: { type: "string", format: "uuid" },
    tree: { enum: roles },
    title: string,
    content: string,
    updatedAt: date,
    public: { const: true },
    url: { type: "string", format: "uri" },
  }),
  Attribution: object(
    {
      principal: string,
      userName: string,
      displayName: {
        type: "string",
        description:
          "Registered bot name when the recorded user name is its IAM identity.",
      },
      agentName: { type: "string", maxLength: 80 },
      source: { enum: ["web", "mcp", "agent", "unknown"] },
    },
    ["principal", "userName"],
  ),
  WorkItemComment: object(
    {
      id: { type: "string", format: "uuid" },
      project: string,
      itemId: string,
      url: { type: "string", format: "uri" },
      parentCommentId: { type: ["string", "null"] },
      parentCommentVersion: version,
      importedEvidence: { type: "object" },
      updatedAt: date,
      updatedBy: string,
      editAttribution: ref("Attribution"),
      content: string,
      version,
      createdAt: date,
      createdBy: string,
      attribution: ref("Attribution"),
    },
    [
      "id",
      "project",
      "itemId",
      "content",
      "version",
      "createdAt",
      "createdBy",
      "attribution",
    ],
  ),
  CommentReaction: object(
    {
      id: string,
      project: string,
      itemId: string,
      commentId: string,
      commentVersion: version,
      kind: { enum: ["approval", "acknowledgement"] },
      principal: string,
      attribution: ref("Attribution"),
      createdAt: date,
      version,
      withdrawnAt: date,
    },
    [
      "id",
      "project",
      "itemId",
      "commentId",
      "commentVersion",
      "kind",
      "principal",
      "attribution",
      "createdAt",
      "version",
    ],
  ),
  TextDiff: object({
    simplified: { type: "boolean" },
    parts: {
      type: "array",
      items: object({
        type: { enum: ["unchanged", "added", "removed"] },
        text: string,
      }),
    },
  }),
  DocumentComparison: object({
    from: ref("Document"),
    to: ref("Document"),
    title: ref("TextDiff"),
    content: ref("TextDiff"),
  }),
  Project: project,
  DirectoryUser: object(
    {
      principal: string,
      username: string,
      name: string,
      email: string,
      enabled: { type: "boolean" },
      status: string,
    },
    ["principal", "username", "name", "enabled", "status"],
  ),
  GroupSync: object(
    {
      project: string,
      generation: version,
      status: { enum: ["pending", "syncing", "ready", "deleted", "error"] },
      requestedAt: date,
      completedAt: date,
      error: string,
      missingUsers: { type: "integer" },
    },
    ["project", "generation", "status", "requestedAt"],
  ),
  ProjectGroups: object({
    project: string,
    deleted: { type: "boolean" },
    groups: {
      type: "array",
      items: object({
        role: { enum: roles },
        name: string,
        exists: { type: "boolean" },
        owned: { type: "boolean" },
      }),
    },
    sync: ref("GroupSync"),
  }),
  GroupSyncQueued: object({ project: string, status: { const: "pending" } }),
  SessionLock: object({ sessionLock }),
  Membership: membership,
  Assignee: object({ principal: string, name: string }),
  WorkItem: item,
  Document: document,
  DocumentContent: {
    ...document,
    properties: { ...document.properties, content: string },
    required: [...document.required, "content"],
  },
  Me: object(
    {
      principal: string,
      name: string,
      canCreateProject: { type: "boolean" },
      isDntAdmin: { type: "boolean" },
    },
    ["principal", "canCreateProject", "isDntAdmin"],
  ),
  Audit: object(
    {
      before: {},
      after: {},
      changedFields: { type: "array", items: string },
      action: string,
      target: string,
      targetName: string,
      principal: string,
      at: date,
      attribution: ref("Attribution"),
    },
    ["action", "target", "principal", "at", "attribution"],
  ),
  Error: object(
    { error: string, details: { type: "array", items: { type: "object" } } },
    ["error"],
  ),
};
for (const [name, schema] of Object.entries({
  ProjectInput: projectInput,
  SessionLockInput: sessionLockInput,
  CommentInput: commentInput,
  CommentPatch: commentPatch,
  CommentImportInput: commentImportInput,
  ReactionInput: reactionInput,
  ItemInput: itemInput,
  ItemPatch: itemPatch,
  DocInput: docInput,
  DocPatch: docPatch,
  MemberInput: memberInput,
}))
  schemas[name] = z.toJSONSchema(schema, { io: "input" });
for (const name of [
  "DirectoryUser",
  "Assignee",
  "Membership",
  "WorkItem",
  "Document",
  "Audit",
  "WorkItemComment",
  "CommentReaction",
])
  schemas[`${name}Page`] = object(
    { items: { type: "array", items: ref(name) }, nextCursor: string },
    ["items"],
  );
const pathParameter = (name: string) => ({
  name,
  in: "path",
  required: true,
  schema: ["tree", "role"].includes(name)
    ? { type: "string", enum: roles }
    : ["sessionId","fileId","versionId"].includes(name)
      ? { type: "string", format: "uuid" }
      : string,
});
const header = (name: string, required: boolean, description: string) => ({
  name,
  in: "header",
  required,
  description,
  schema: string,
});
const paths: Record<string, Record<string, unknown>> = {};
function route(
  path: string,
  method: string,
  operationId: string,
  summary: string,
  output?: string,
  input?: string,
  options: { paginated?: boolean; version?: boolean; status?: number } = {},
) {
  const parameters: unknown[] = [...path.matchAll(/\{([^}]+)\}/g)].map((m) =>
    pathParameter(m[1]),
  );
  if (method === "post" && !["completeFileUpload","downloadFileVersion","restoreProjectFile","purgeProjectFile"].includes(operationId))
    parameters.push(
      header(
        "Idempotency-Key",
        true,
        "8–128 letters, numbers, dots, underscores or hyphens. Reuse the same key and body when retrying. Retained indefinitely; scoped to actor and request path.",
      ),
    );
  if (
    options.version ||
    ["setMember", "setBotProjectGrant"].includes(operationId)
  )
    parameters.push(
      header(
        "If-Match",
        !!options.version,
        'Quoted numeric version from a read, for example "2". Required when changing an existing membership.',
      ),
    );
  if (options.paginated)
    parameters.push(
      {
        name: "limit",
        in: "query",
        schema: { type: "integer", minimum: 1, maximum: 100, default: 100 },
      },
      {
        name: "cursor",
        in: "query",
        schema: string,
        description: "Pass nextCursor unchanged from the previous page.",
      },
    );
  if (operationId === "listWorkItems")
    parameters.push({
      name: "label",
      in: "query",
      schema: z.toJSONSchema(labelSchema),
      description:
        "Exact case-insensitive label. Follow nextCursor even when a filtered page is empty.",
    });
  if (path.includes("/mail")) {
    if (options.paginated) {
      const limit = parameters.find((p: any) => p.name === "limit") as any;
      limit.schema = { type: "integer", minimum: 1, maximum: 50, default: 25 };
    }
    if (path.startsWith("/bots/{bot}/"))
      parameters.push({
        name: "box",
        in: "query",
        schema: { type: "string", enum: ["inbox", "admin"], default: "inbox" },
      });
  }
  if (operationId === "listChanges") {
    (parameters.find((p: any) => p.name === "limit") as any).schema.default =
      25;
    const cursor = parameters.find((p: any) => p.name === "cursor") as any;
    cursor.schema = { type: "string", maxLength: 4096 };
    cursor.description =
      "Opaque nextCursor or drained checkpoint; reuse unchanged. A checkpoint starts a new fixed watermark window.";
    parameters.push({
      name: "since",
      in: "query",
      schema: date,
      description:
        "Optional initial timestamp only; cannot combine with cursor. Check coverage before assuming historic completeness.",
    });
  }
  if (operationId === "compareDocumentRevisions")
    parameters.push(
      ...["from", "to"].map((name) => ({
        name,
        in: "query",
        required: true,
        schema: { type: "integer", minimum: 1, maximum: 999999999999 },
      })),
    );
  if (["listProjectUsers", "listBotBossCandidates"].includes(operationId))
    parameters.push({
      name: "search",
      in: "query",
      description: "Email prefix, case-sensitive",
      schema: { type: "string", maxLength: 128 },
    });
  if (
    [
      "listProjectUsers",
      "listProjectGroupUsers",
      "listBotBossCandidates",
    ].includes(operationId)
  ) {
    const limit = parameters.find((p: any) => p.name === "limit") as any;
    limit.schema.maximum = 60;
    limit.schema.default = operationId === "listBotBossCandidates" ? 25 : 60;
  }
  if (operationId === "listAgentBossCandidates")
    parameters.push({
      name: "bot",
      in: "query",
      schema: { type: "string", format: "uuid" },
      description:
        "Exclude the target bot itself and candidates from other workspaces.",
    });
  if (operationId === "listProjects")
    parameters.push({
      name: "includeDeleted",
      in: "query",
      schema: { type: "boolean", default: false },
      description:
        "Include deleted projects only for their former administrators to monitor/retry group cleanup.",
    });
  const responses: Record<string, unknown> = {};
  for (const code of [400, 401, 403, 404, 409, 412, 413, 428, 429, 500, 503])
    responses[code] = {
      description: {
        400: "Invalid request",
        401: "Unauthenticated",
        403: "Insufficient permission",
        404: "Not found or concealed",
        409: "Conflict; retry a create with the same key, or reload",
        412: "Stale version; reload before editing",
        413: "Payload too large",
        428: "Missing If-Match",
        429: "Throttled; back off",
        500: "Internal error",
        503: "Cannot verify current administration-group membership",
      }[code],
      content: json(ref("Error")),
    };
  if (operationId === "listChanges")
    responses[409] = {
      description:
        "Sequence gap: recovery checkpoint must precede a fresh full snapshot, then replay. Do not mark consumed blindly.",
      content: json(ref("ChangeGap")),
    };
  responses[
    options.status ??
      (method === "post" ? 201 : method === "delete" ? 204 : 200)
  ] = {
    description: "Success",
    ...(output
      ? {
          content: json(ref(output)),
          headers: {
            ETag: {
              description: "Quoted record version when returned",
              schema: string,
            },
          },
        }
      : {}),
  };
  if (["deleteBot", "reconcileBot"].includes(operationId))
    responses[200] = {
      description: "Lifecycle already complete",
      content: json(ref("Bot")),
    };
  if (["setMember", "setBotProjectGrant"].includes(operationId))
    responses[200] = {
      description: "Membership updated",
      content: json(ref("Membership")),
    };
  (paths[path] ??= {})[method] = {
    operationId,
    summary,
    parameters,
    ...(path.startsWith("/bots") ||
    path.startsWith("/runner") ||
    path.endsWith("/slack-channels")
      ? { "x-dnt-mcp": false }
      : {}),
    ...(path.startsWith("/bots/self") || path.startsWith("/runner")
      ? { security: [{ sigv4: [] }] }
      : path.startsWith("/bots") || path.endsWith("/slack-channels")
        ? { security: [{ cognito: [] }] }
        : {}),
    ...(input
      ? { requestBody: { required: true, content: json(ref(input)) } }
      : {}),
    responses,
  };
}
route(
  "/me",
  "get",
  "getIdentity",
  "Get the authenticated principal and project-creation capability",
  "Me",
);
route(
  "/projects",
  "get",
  "listProjects",
  "List the caller’s project memberships",
  "MembershipPage",
  undefined,
  { paginated: true },
);
route(
  "/projects",
  "post",
  "createProject",
  "Create a project; current dnt-admin Cognito group membership required",
  "Project",
  "ProjectInput",
);
route(
  "/projects/{project}",
  "get",
  "getProject",
  "Read a project; membership required",
  "Project",
);
route(
  "/projects/{project}/session-lock",
  "get",
  "getProjectSessionLock",
  "Read the current deployment session UUID or null",
  "SessionLock",
);
route(
  "/projects/{project}/session-lock",
  "put",
  "claimProjectSessionLock",
  "Claim an unlocked project or confirm the same session; Maintainer required, another holder returns 409",
  "SessionLock",
  "SessionLockInput",
);
route(
  "/projects/{project}/session-lock/{sessionId}",
  "delete",
  "clearProjectSessionLock",
  "Clear the specified session lock; Maintainer required, another holder returns 409",
  "SessionLock",
  undefined,
  { status: 200 },
);
route(
  "/projects/{project}/items",
  "get",
  "listWorkItems",
  "List work items in shared project ordinal order",
  "WorkItemPage",
  undefined,
  { paginated: true },
);
route(
  "/projects/{project}/items",
  "post",
  "createWorkItem",
  "Create an initiative, epic, or task; Maintainer required",
  "WorkItem",
  "ItemInput",
);
route(
  "/projects/{project}/items/{id}",
  "get",
  "getWorkItem",
  "Read a work item",
  "WorkItem",
);
route(
  "/projects/{project}/items/{id}",
  "patch",
  "updateWorkItem",
  "Update an item using its current version; item kind is immutable",
  "WorkItem",
  "ItemPatch",
  { version: true },
);
route(
  "/projects/{project}/items/{id}/comments",
  "get",
  "listWorkItemComments",
  "List Initiative, Epic or Task comments; project membership required",
  "WorkItemCommentPage",
  undefined,
  { paginated: true },
);
route(
  "/projects/{project}/items/{id}/comments",
  "post",
  "createWorkItemComment",
  "Add a Markdown comment/reply; Maintainer required",
  "WorkItemComment",
  "CommentInput",
);
route(
  "/projects/{project}/items/{id}/comments/{commentId}",
  "patch",
  "updateWorkItemComment",
  "Edit a comment as Maintainer, retaining immutable history",
  "WorkItemComment",
  "CommentPatch",
  { version: true },
);
route(
  "/projects/{project}/items/{id}/comments/{commentId}/revisions",
  "get",
  "listWorkItemCommentRevisions",
  "List immutable comment revisions including Markdown, oldest first; project membership required",
  "WorkItemCommentPage",
  undefined,
  { paginated: true },
);
route(
  "/projects/{project}/items/{id}",
  "delete",
  "deleteWorkItem",
  "Soft-delete a work item; Maintainer required",
  "WorkItem",
  undefined,
  { version: true },
);
route(
  "/projects/{project}/items/{id}/revisions",
  "get",
  "listWorkItemRevisions",
  "List immutable work-item scope/state history",
  "WorkItemPage",
  undefined,
  { paginated: true },
);
route(
  "/projects/{project}/items/{id}/revisions/{revision}",
  "get",
  "getWorkItemRevision",
  "Read an exact historical work-item version",
  "WorkItem",
);
route(
  "/projects/{project}/items/{id}/comments/{commentId}/reactions",
  "get",
  "listCommentReactions",
  "List attributed approval/acknowledgement records for exact revisions",
  "CommentReactionPage",
  undefined,
  { paginated: true },
);
route(
  "/projects/{project}/items/{id}/comments/{commentId}/reactions",
  "post",
  "reactToComment",
  "Approve or acknowledge an exact revision; Maintainer required",
  "CommentReaction",
  "ReactionInput",
);
route(
  "/projects/{project}/items/{id}/comments/{commentId}/reactions/{reactionId}",
  "delete",
  "withdrawCommentReaction",
  "Withdraw your own reaction, retaining audit",
  "CommentReaction",
  undefined,
  { version: true },
);
route(
  "/projects/{project}/items/{id}/comments/import",
  "post",
  "importWorkItemComment",
  "Import historical evidence without creating a live approval",
  "WorkItemComment",
  "CommentImportInput",
);
route(
  "/documents/{reference}",
  "get",
  "resolveDocumentLink",
  "Resolve a direct document link with normal project/tree permissions",
  "DocumentContent",
);
route(
  "/public/documents/{reference}",
  "get",
  "getPublicDocument",
  "Read only the current page by direct link; no authentication or listing; private/deleted/missing pages return 404",
  "PublicDocument",
);
paths["/public/documents/{reference}"].get = {
  ...(paths["/public/documents/{reference}"].get as object),
  security: [],
};
route(
  "/projects/{project}/docs/{tree}/{id}",
  "delete",
  "deleteDocument",
  "Delete a page and revoke public access; same tree permission as editing; delete child pages first; retained revisions are inaccessible",
  undefined,
  undefined,
  { version: true },
);
route(
  "/projects/{project}/docs/{tree}/{id}/compare",
  "get",
  "compareDocumentRevisions",
  "Compare titles and Markdown from any two revisions; current tree permissions apply",
  "DocumentComparison",
);
route(
  "/projects/{project}/docs/{tree}",
  "get",
  "listDocuments",
  "List document metadata in a role-restricted tree",
  "DocumentPage",
  undefined,
  { paginated: true },
);
route(
  "/projects/{project}/docs/{tree}",
  "post",
  "createDocument",
  "Create a Markdown page; same-tree parent only, at most 100 KB UTF-8 content",
  "Document",
  "DocInput",
);
route(
  "/projects/{project}/docs/{tree}/{id}",
  "get",
  "getDocument",
  "Read current document and Markdown body",
  "DocumentContent",
);
route(
  "/projects/{project}/docs/{tree}/{id}",
  "patch",
  "updateDocument",
  "Save a new immutable revision; parent and tree cannot change",
  "Document",
  "DocPatch",
  { version: true },
);
route(
  "/projects/{project}/docs/{tree}/{id}/revisions",
  "get",
  "listDocumentRevisions",
  "List document revision metadata, oldest first",
  "DocumentPage",
  undefined,
  { paginated: true },
);
route(
  "/projects/{project}/docs/{tree}/{id}/revisions/{version}",
  "get",
  "getDocumentRevision",
  "Read a previous revision; save its content with PATCH to restore",
  "DocumentContent",
);
route(
  "/projects/{project}/assignees",
  "get",
  "listAssignees",
  "Current project member names and principal IDs only; Maintainer required",
  "AssigneePage",
  undefined,
  { paginated: true },
);
route(
  "/projects/{project}/repos",
  "get",
  "listProjectRepos",
  "List repositories owned by the project; current project membership required",
  "ProjectRepoPage",
  undefined,
  { paginated: true },
);
route(
  "/projects/{project}/repos",
  "post",
  "addProjectRepo",
  "Register a GitHub repository; DNT and project Administrator permissions required",
  "ProjectRepo",
  "ProjectRepoInput",
);
route(
  "/projects/{project}/repos/{repo}",
  "get",
  "getProjectRepo",
  "Read one repository registered to the project",
  "ProjectRepo",
);
route(
  "/projects/{project}/repos/{repo}",
  "patch",
  "updateProjectRepo",
  "Edit a repository registration; DNT and project Administrator permissions required",
  "ProjectRepo",
  "ProjectRepoPatch",
  { version: true },
);
route(
  "/projects/{project}/repos/{repo}",
  "delete",
  "removeProjectRepo",
  "Remove the registration from DNT; DNT and project Administrator permissions required",
  undefined,
  undefined,
  { version: true },
);
route(
  "/projects/{project}/slack-channels",
  "get",
  "getProjectSlackChannels",
  "Read the project Slack channel IDs as a DNT and project administrator",
  "SlackChannelSettings",
);
route(
  "/projects/{project}/slack-channels",
  "patch",
  "setProjectSlackChannels",
  "Replace the project Slack channel IDs as a DNT and project administrator",
  "SlackChannelSettings",
  "SlackChannelsInput",
  { version: true },
);
route(
  "/projects/{project}/members",
  "get",
  "listMembers",
  "List project members; Administrator required",
  "MembershipPage",
  undefined,
  { paginated: true },
);
route(
  "/projects/{project}/members",
  "post",
  "setMember",
  "Grant or change a role; Administrator required, cannot demote final administrator",
  "Membership",
  "MemberInput",
);
route(
  "/projects/{project}/members/{principal}",
  "delete",
  "removeMember",
  "Remove a membership; URL-encode the principal; preserve final administrator",
  undefined,
  undefined,
  { version: true },
);
route(
  "/projects/{project}/changes",
  "get",
  "listChanges",
  "Read compact sequence-based changes with fixed watermark pagination; current member required, historical coverage explicit",
  "ChangePage",
  undefined,
  { paginated: true },
);
route(
  "/projects/{project}/audit",
  "get",
  "listAuditEvents",
  "Read mutation audit metadata; Administrator required",
  "AuditPage",
  undefined,
  { paginated: true },
);
route(
  "/projects/{project}",
  "delete",
  "deleteProject",
  "Revoke project access and delete managed Cognito groups asynchronously; dnt-admin membership and project Administrator required; records retained, slug reserved",
  "Project",
  undefined,
  { version: true, status: 202 },
);
route(
  "/projects/{project}/groups",
  "get",
  "getProjectGroups",
  "Read managed groups and synchronization status; Administrator required, including after deletion",
  "ProjectGroups",
);
route(
  "/projects/{project}/groups/reconcile",
  "post",
  "reconcileProjectGroups",
  "Queue reconciliation from dnt memberships to Cognito; Administrator required",
  "GroupSyncQueued",
  undefined,
  { status: 202 },
);
route(
  "/projects/{project}/users",
  "get",
  "listProjectUsers",
  "Search existing Cognito users by email prefix; Administrator required",
  "DirectoryUserPage",
  undefined,
  { paginated: true },
);
route(
  "/projects/{project}/groups/{role}/users",
  "get",
  "listProjectGroupUsers",
  "List actual users in a managed Cognito group; Administrator required",
  "DirectoryUserPage",
  undefined,
  { paginated: true },
);
route(
  "/bots",
  "get",
  "listBots",
  "List managed bots visible to the current human user",
  "BotPage",
  undefined,
  { paginated: true },
);
route(
  "/bots",
  "post",
  "createBot",
  "Create a bot and queue IAM enrollment, avatar generation, and Slack enrollment",
  "Bot",
  "BotInput",
  { status: 202 },
);
route(
  "/bots/people",
  "get",
  "listBotBossCandidates",
  "Find enabled human users by email prefix",
  "DirectoryUserPage",
  undefined,
  { paginated: true },
);
route(
  "/bots/agent-boss-candidates",
  "get",
  "listAgentBossCandidates",
  "List current verified Slack agent identities for administrators; discovering an identity does not grant it access",
  "AgentBossCandidatePage",
);
route(
  "/bots/self",
  "get",
  "getBotRuntimeProfile",
  "Read the authenticated bot's current profile through the regional IAM agent API",
  "BotRuntimeProfile",
);
route(
  "/bots/self/mail",
  "get",
  "listOwnBotMail",
  "List messages delivered to the authenticated bot",
  "BotMailPage",
  undefined,
  { paginated: true },
);
route(
  "/bots/self/mail/{message}",
  "get",
  "getOwnBotMail",
  "Read an inbound message delivered to the authenticated bot",
  "BotMailMessage",
);
route(
  "/bots/self/mail/{message}",
  "delete",
  "deleteOwnBotMail",
  "Remove a message from the authenticated bot’s inbox",
);
route(
  "/bots/{bot}/mail",
  "get",
  "listBotMailAsAdmin",
  "List bot or administrator inbox mail as a DNT administrator",
  "BotMailPage",
  undefined,
  { paginated: true },
);
route(
  "/bots/{bot}/mail/{message}",
  "get",
  "getBotMailAsAdmin",
  "Read bot or administrator inbox mail as a DNT administrator",
  "BotMailMessage",
);
route(
  "/bots/{bot}",
  "get",
  "getBot",
  "Read a bot profile and its IAM enrollment status",
  "Bot",
);
route(
  "/bots/{bot}",
  "patch",
  "updateBot",
  "Update a bot profile using its current version",
  "Bot",
  "BotPatch",
  { version: true },
);
route(
  "/bots/{bot}",
  "delete",
  "deleteBot",
  "Revoke bot access and queue AWS identity and Slack app cleanup",
  "Bot",
  undefined,
  { version: true, status: 202 },
);
route(
  "/bots/{bot}/integrations",
  "get",
  "getBotIntegrations",
  "Read avatar and Slack enrollment status as a bot boss or DNT administrator",
  "BotIntegrationStatus",
);
route(
  "/bots/{bot}/avatar",
  "get",
  "getBotAvatar",
  "Read the bot’s private cartoon avatar as a bot boss or DNT administrator",
  "BotAvatar",
);
route(
  "/bots/{bot}/avatar-drafts",
  "post",
  "requestBotAvatarPreview",
  "Queue a private avatar preview without replacing the current avatar",
  "BotAvatarDraft",
  undefined,
  { status: 202 },
);
route(
  "/bots/{bot}/avatar-drafts/{draft}",
  "get",
  "getBotAvatarPreview",
  "Read the status and image of an avatar preview requested by the current user",
  "BotAvatarPreview",
);
route(
  "/bots/{bot}/avatar-drafts/{draft}",
  "patch",
  "applyBotAvatarPreview",
  "Use a completed preview as the bot's current avatar",
  "BotAvatarVersion",
);
route(
  "/bots/{bot}/avatar-drafts/{draft}",
  "delete",
  "cancelBotAvatarPreview",
  "Discard an avatar preview without replacing the current avatar",
);
route(
  "/bots/{bot}/reconcile",
  "post",
  "reconcileBot",
  "Retry an incomplete IAM enrollment or cleanup",
  "Bot",
  undefined,
  { status: 202 },
);
route(
  "/bots/{bot}/projects",
  "get",
  "listBotProjectGrants",
  "List standing project grants for a bot",
  "MembershipPage",
  undefined,
  { paginated: true },
);
route(
  "/bots/{bot}/projects/{project}",
  "post",
  "setBotProjectGrant",
  "Set a standing project grant as a DNT and project administrator",
  "Membership",
  "BotGrantInput",
);
route(
  "/bots/{bot}/projects/{project}",
  "delete",
  "revokeBotProjectGrant",
  "Revoke a standing project grant",
  undefined,
  undefined,
  { version: true },
);

route(
  "/runner/bots",
  "get",
  "listRunnerBots",
  "List ready workload identities for the Skully controller",
  "RunnerBotPage",
  undefined,
  { paginated: true },
);
const fileVersionSchema=object({fileId:string,versionId:string,filename:string,contentType:string,size:{type:"integer"},sha256:string,createdAt:date,url:string});
schemas.FileVersion=fileVersionSchema;
schemas.FileVersionPage=object({items:{type:"array",items:ref("FileVersion")},nextCursor:string},["items"]);
schemas.ProjectFile=object({fileId:string,project:string,tier:{enum:roles},path:string,version,latestVersionId:string,size:{type:"integer"},contentType:string,sha256:string,updatedAt:date,deletedAt:date,purging:{type:"boolean"}},["fileId","project","tier","path","version","updatedAt"]);
schemas.ProjectFilePage=object({items:{type:"array",items:ref("ProjectFile")},nextCursor:string,maxFileSize:{type:"integer"},projectQuota:{type:"integer"}},["items","maxFileSize","projectQuota"]);
schemas.FileUploadInput=z.toJSONSchema(uploadInput);
schemas.FileRenameInput=z.toJSONSchema(renameInput);
schemas.FileUpload=object({fileId:string,versionId:string,uploadUrl:string,headers:{type:"object",additionalProperties:string},expiresAt:date});
schemas.FileDownload=object({...fileVersionSchema.properties,downloadUrl:string,expiresAt:date});
const files="/projects/{project}/files", file=files+"/{fileId}", v=file+"/versions/{versionId}";
schemas.FilePurgeResult=object({purged:{type:"boolean"},version},["purged"]);
route(files+"/trash","get","listDeletedFiles","List deleted tier-authorized files","ProjectFilePage",undefined,{paginated:true});
route(file+"/restore","post","restoreProjectFile","Restore a deleted file","ProjectFile",undefined,{version:true,status:200});
route(file+"/purge","post","purgeProjectFile","Permanently delete all stored versions in resumable steps","FilePurgeResult",undefined,{version:true,status:202});
route(files,"get","listProjectFiles","List authorized role-tiered files","ProjectFilePage",undefined,{paginated:true});
route(file,"get","getProjectFile","Read file metadata","ProjectFile");
route(file+"/versions","get","listFileVersions","List pinned immutable file versions","FileVersionPage",undefined,{paginated:true});
route(v,"get","getFileVersion","Read exact file version metadata","FileVersion");
route(files+"/uploads","post","beginFileUpload","Reserve exact SHA-256 and size; upload directly to signed PUT URL","FileUpload","FileUploadInput");
route(v+"/complete","post","completeFileUpload","Verify bytes and finalize immutable version","FileVersion");
route(v+"/download","post","downloadFileVersion","Mint a short-lived exact version download URL","FileDownload",undefined,{status:200});
route(file,"patch","renameProjectFile","Rename file within current tier","ProjectFile","FileRenameInput",{version:true});
route(file,"delete","deleteProjectFile","Soft-delete file and revoke all pinned links","ProjectFile",undefined,{version:true,status:200});

export const specification = {
  openapi: "3.1.0",
  info: {
    title: "dnt API",
    version: "0.1.0",
    description:
      "Projects, documentation, and work. Bearer tokens use /api/v1; IAM SigV4 uses the regional API Gateway AgentApi endpoint /agent/v1 with the same relative paths. IDs share one sequence across initiatives, epics, and tasks. Lists are paginated; documents have direct-access URLs and optional public sharing of current content; deletion requires a leaf page and revokes its link. No reparent for documentation or hard delete for work items in v1.",
  },
  servers: [
    {
      url: "/api/v1",
      description: "Browser and Cognito clients via CloudFront",
    },
  ],
  security: [{ cognito: [] }, { sigv4: [] }],
  paths,
  components: {
    schemas,
    securitySchemes: {
      cognito: {
        type: "http",
        scheme: "bearer",
        bearerFormat: "Cognito access token",
        description:
          "dnt-browser app client; token_use=access and aws.cognito.signin.user.admin scope required",
      },
      sigv4: {
        type: "apiKey",
        in: "header",
        name: "Authorization",
        description:
          "AWS Signature Version 4, service execute-api; use the AgentApi regional URL",
        "x-amazon-apigateway-authtype": "awsSigv4",
      },
    },
  },
};
mkdirSync("public", { recursive: true });
writeFileSync(
  "public/openapi.json",
  JSON.stringify(specification, null, 2) + "\n",
);
