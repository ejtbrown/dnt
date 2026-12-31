import { ProjectFiles, type FileStorage } from "./project-files.js";
import {RepoAuthorization,repoAuthorizationKey} from "./repo-authorization.js";
import type {RepoAuthorizationBridge} from "./repo-auth-bridge.js";
import { ProjectSecrets, SecretError } from "./secrets.js";
import type { VaultBridge } from "./vault-bridge.js";
import {
  agentBossKey,
  type AgentBoss,
  botId,
  botInput,
  botPatch,
  botGrantInput,
  botKey,
  botRegistry,
  botRoleArn,
  managedBotPrincipal,
  runnerRoleArn,
  type Bot,
} from "../bots/model.js";
import {
  avatarKey,
  avatarPreviewKey,
  avatarVersion,
  integrationKey,
  integrationStatus,
  slackChannelsInput,
  type AvatarPreview,
  type BotIntegration,
} from "../bots/integrations.js";
import {
  avatarDraftKey,
  avatarDraftLifetime,
  writeAvatarDraft,
  type AvatarDraft,
} from "../bots/avatar-drafts.js";
import { runnerSlackAccess } from "../bots/slack-access.js";
import { readAgentBossCandidates } from "../bots/agent-boss-directory.js";
import { requestBotSync } from "../bots/sync.js";
import {
  changeKey,
  encodeChangeCursor,
  decodeChangeCursor,
  validSince,
  type ChangeEvent,
  type ChangeCoverage,
} from "./changes.js";
import {
  repoId,
  repoInput,
  repoKey,
  repoOwnerKeys,
  repoOwners,
  repoPatch,
  repoPrefix,
  repositoryName,
  type ProjectRepo,
  type RepoOwner,
} from "../shared/repos.js";
import { compareText } from "../shared/diff.js";
import {
  parseDocumentReference,
  documentLink,
  itemLink,
} from "../shared/links.js";
import {
  projectGroups,
  syncKey,
  type Directory,
  type GroupSync,
} from "../groups/model.js";
import { requestSync, isOwned } from "../groups/sync.js";
import { createHash, randomUUID } from "node:crypto";
import {
  botMailbox,
  displayMailAddresses,
  reserveMailAddresses,
} from "../bots/mail-addresses.js";
import { inboxMailId, mailRetentionSeconds, type BotInboxes } from "../bots/mail.js";
import { ZodError } from "zod";
import {
  projectInput,
  sessionLockInput,
  sessionIdSchema,
  agentNameSchema,
  commentInput,
  commentImportInput,
  commentPatch,
  reactionInput,
  type CommentReaction,
  type WorkItemComment,
  type Attribution,
  itemInput,
  itemPatch,
  labelSchema,
  docInput,
  docPatch,
  memberInput,
  slugSchema,
  roles,
  rank,
  type Project,
  type Membership,
  type WorkItem,
  type Document,
  type Role,
} from "../shared/model.js";
import {
  Conflict,
  type Store,
  type Blobs,
  type Row,
  type Write,
  type Check,
} from "./store.js";

export class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}
export interface Request {
  method: string;
  path: string;
  principal: string;
  // Trusted adapter context, never copied from HTTP headers or request bodies.
  userName?: string;
  agentName?: string;
  origin?: "web" | "mcp" | "agent";
  // Signed Cognito session identifier from trusted API adapter; never caller-provided.
  sessionId?: string;
  headers: Record<string, string | undefined>;
  query?: Record<string, string | undefined>;
  body?: unknown;
}
export interface Response {
  status: number;
  body: any;
  headers?: Record<string, string>;
  privateResponse?: true;
}
const projectKey = (slug: string) => `PROJECT#${slug}`;
const memberKey = (principal: string, slug: string) => ({
  pk: `PRINCIPAL#${principal}`,
  sk: `PROJECT#${slug}`,
});
const now = () => new Date().toISOString();
const digest = (text: string) =>
  createHash("sha256").update(text).digest("hex");
const row = <T>(
  pk: string,
  sk: string,
  value: T & { version: number },
): Row<T> => ({ pk, sk, version: value.version, value });
const need = <T>(value: T | undefined, message = "Not found"): T => {
  if (value === undefined) throw new HttpError(404, message);
  return value;
};
const itemKey = (slug: string, id: string) => {
  const match = id.match(/^([A-Z][A-Z0-9]{1,9})-([1-9]\d{0,11})$/);
  if (!match || match[1] !== slug)
    throw new HttpError(404, "Work item not found");
  return `ITEM#${match[2].padStart(12, "0")}`;
};
const docKey = (tree: string, id: string) => {
  if (!/^[0-9a-f-]{36}$/.test(id))
    throw new HttpError(404, "Document not found");
  return `DOC#${tree}#${id}`;
};

export class Service {
  constructor(
    readonly db: Store,
    readonly blobs: Blobs,
    readonly directory: Directory,
    readonly origin = "http://localhost:5173",
    readonly botAccount = "000000000000",
    readonly botEnrollmentEnabled = true,
    readonly mail?: { domain: string; inboxes: BotInboxes },
    readonly vault?: VaultBridge,
    readonly repoAuthorizationBridge?: RepoAuthorizationBridge,
    readonly fileStorage?: FileStorage,
    readonly fileMaxSize?: number,
    readonly fileQuota?: number,
  ) {}
  async handle(req: Request): Promise<Response> {
    for (let attempt = 0; attempt < 5; attempt++) {
      try {
        const response = await this.dispatch(req);
        // Secret responses are already narrowly validated; do not recursively enrich raw field maps.
        if (response.privateResponse) {
          const { privateResponse, ...safe } = response;
          return safe;
        }
        return { ...response, body: await this.presentResponse(response.body) };
      } catch (error) {
        if (error instanceof Conflict && attempt < 4) {
          await new Promise((resolve) =>
            setTimeout(resolve, 5 + Math.random() * 25),
          );
          continue;
        }
        if (error instanceof HttpError || error instanceof SecretError)
          return { status: error.status, body: { error: error.message } };
        if (error instanceof ZodError)
          return {
            status: 400,
            body: {
              error: "Invalid request",
              details: error.issues.map((i) => ({
                path: i.path,
                message: i.message,
              })),
            },
          };
        if (error instanceof Conflict)
          return { status: 409, body: { error: error.message } };
        // Never include tokens, document bodies, or untrusted request data in logs.
        console.error(
          JSON.stringify({
            error: error instanceof Error ? error.name : "UnknownError",
          }),
        );
        return { status: 500, body: { error: "Internal error" } };
      }
    }
    throw new Error("Unreachable");
  }
  private async presentResponse(body: unknown) {
    const names = new Map<string, Promise<string | undefined>>();
    const pending: Promise<void>[] = [];
    const showBotName = (
      result: Record<string, unknown>,
      field: string,
      principal: unknown,
    ) => {
      if (typeof principal !== "string" || !managedBotPrincipal(principal))
        return;
      let name = names.get(principal);
      if (!name) {
        // Display enrichment is best effort, including after a committed write.
        name = this.registeredBotName(principal).catch(() => undefined);
        names.set(principal, name);
      }
      pending.push(
        name.then((label) => {
          if (label) result[field] = label;
        }),
      );
    };
    const present = (value: any, displayNames = true): any => {
      if (Array.isArray(value))
        return value.map((entry) => present(entry, displayNames));
      if (!value || typeof value !== "object") return value;
      const audit =
        typeof value.action === "string" &&
        typeof value.at === "string" &&
        typeof value.target === "string";
      const result = Object.fromEntries(
        Object.entries(value).map(([key, entry]) => [
          key,
          present(
            entry,
            displayNames && !(audit && (key === "before" || key === "after")),
          ),
        ]),
      );
      if (typeof value.id === "string" && roles.includes(value.tree))
        result.url = `${this.origin}${documentLink(value.tree, value.id)}`;
      else if (
        typeof value.id === "string" &&
        typeof value.ordinal === "number" &&
        value.kind
      ) {
        result.url = `${this.origin}${itemLink(value.id)}`;
        if (displayNames) {
          result.labels ??= [];
          showBotName(result, "assigneeName", value.assignee);
        }
      }
      if (
        typeof value.itemId === "string" &&
        typeof value.id === "string" &&
        typeof value.content === "string"
      )
        result.url = `${this.origin}${itemLink(value.itemId)}#comment-${value.id}`;
      if (displayNames && audit)
        showBotName(result, "targetName", value.target);
      if (
        displayNames &&
        typeof value.principal === "string" &&
        (value.userName === value.principal ||
          value.userName === value.principal.slice(4))
      )
        showBotName(result, "displayName", value.principal);
      return result;
    };
    const result = present(body);
    await Promise.all(pending);
    return result;
  }
  async isDntAdmin(principal: string) {
    try {
      return await this.directory.isDntAdmin(principal);
    } catch (error) {
      console.error(
        JSON.stringify({
          error: error instanceof Error ? error.name : "DirectoryError",
        }),
      );
      throw new HttpError(
        503,
        "Cannot verify dnt-admin membership. Try again.",
      );
    }
  }
  async requireDntAdmin(principal: string) {
    if (!(await this.isDntAdmin(principal)))
      throw new HttpError(
        403,
        "Membership in the dnt-admin Cognito group is required to create or delete projects",
      );
  }
  async memberDetails(principal: string) {
    if (!principal.startsWith("cognito:")) return {};
    const user = await this.directory.resolve(principal);
    if (!user)
      throw new HttpError(
        400,
        "Cognito user does not exist; select an existing account",
      );
    return {
      username: user.username,
      name: user.name,
      ...(user.email ? { email: user.email } : {}),
    };
  }
  async membership(principal: string, slug: string, minimum: Role = "User") {
    const key = memberKey(principal, slug);
    const membership = await this.db.get<Membership>(key.pk, key.sk);
    // Conceal whether projects exist from non-members.
    if (!membership) throw new HttpError(404, "Project not found");
    if (rank(membership.value.role) < rank(minimum))
      throw new HttpError(403, `${minimum} permission required`);
    return membership;
  }
  requireRole(membership: Row<Membership>, minimum: Role) {
    if (rank(membership.value.role) < rank(minimum))
      throw new HttpError(403, `${minimum} permission required`);
  }
  expected(req: Request, current: Row<any>) {
    const header = req.headers["if-match"];
    if (!header)
      throw new HttpError(
        428,
        "If-Match is required; use the quoted version from the latest read",
      );
    if (header !== `"${current.version}"`)
      throw new HttpError(412, "Version changed. Reload before saving.");
  }
  async page<T>(pk: string, prefix: string, req: Request) {
    const raw = req.query?.limit ?? "100";
    if (!/^\d+$/.test(raw) || +raw < 1 || +raw > 100)
      throw new HttpError(400, "limit must be between 1 and 100");
    const after = req.query?.cursor;
    if (after && (after.length > 500 || !after.startsWith(prefix)))
      throw new HttpError(400, "Invalid cursor");
    const result = await this.db.query<T>(pk, prefix, +raw, after);
    return { items: result.rows.map((r) => r.value), nextCursor: result.next };
  }
  attribution(req: Request): Attribution {
    return {
      principal: req.principal,
      source: req.origin ?? "unknown",
      userName: req.userName?.trim() || req.principal,
      ...(req.agentName === undefined
        ? {}
        : { agentName: agentNameSchema.parse(req.agentName) }),
    };
  }
  async mutate(
    req: Request,
    membership: Row<Membership> | undefined,
    project: Row<Project> | undefined,
    work: (attribution: Attribution) => Promise<{
      response: Response;
      writes: Write[];
      action: string;
      target: string;
      before?: unknown;
      after?: unknown;
      checks?: Check[];
    }>,
    workspace?: string,
  ): Promise<Response> {
    const actingBot = await this.requireActiveBot(req.principal);
    const attribution: Attribution = actingBot
      ? {
          principal: req.principal,
          userName: actingBot.value.name,
          source: "agent",
        }
      : this.attribution(req);
    let idempotency: { pk: string; hash: string } | undefined;
    if (req.method === "POST") {
      const token = req.headers["idempotency-key"];
      if (!token || !/^[\w.-]{8,128}$/.test(token))
        throw new HttpError(
          400,
          "Idempotency-Key must contain 8–128 letters, numbers, dots, underscores or hyphens",
        );
      idempotency = {
        pk: `IDEMP#${digest(`${req.principal}\n${req.path}\n${token}`)}`,
        hash: digest(
          JSON.stringify(req.body ?? null) +
            `\nsource:${attribution.source ?? "unknown"}` +
            (attribution.agentName === undefined
              ? ""
              : `\nagentName:${JSON.stringify(attribution.agentName)}`),
        ),
      };
      const old = await this.db.get<{
        hash: string;
        response: Response;
        source?: string;
      }>(idempotency.pk, "RESULT");
      if (old) {
        const legacyHash = digest(
          JSON.stringify(req.body ?? null) +
            (attribution.agentName === undefined
              ? ""
              : `\nagentName:${JSON.stringify(attribution.agentName)}`),
        );
        const legacyReplay =
          old.value.source === undefined &&
          old.value.response.body?.attribution?.source === undefined &&
          old.value.hash === legacyHash;
        if (old.value.hash !== idempotency.hash && !legacyReplay)
          throw new HttpError(
            409,
            "Idempotency-Key was used with a different request",
          );
        return old.value.response;
      }
    }
    const {
      response,
      writes,
      action,
      target,
      before,
      after,
      checks: extraChecks = [],
    } = await work(attribution);
    const pk =
      workspace ??
      project?.pk ??
      writes.find((w) => w.row.sk === "META")!.row.pk;
    if (
      project &&
      !writes.some((w) => w.row.pk === project.pk && w.row.sk === "META")
    ) {
      const value = {
        ...project.value,
        version: project.version + 1,
        updatedAt: now(),
      };
      writes.push({
        row: row(project.pk, "META", value),
        expected: project.version,
      });
    }
    if (
      [
        "project.created",
        "project.deleted",
        "membership.set",
        "membership.removed",
        "groups.reconciled",
      ].includes(action)
    )
      writes.push(await requestSync(this.db, pk.slice("PROJECT#".length)));
    writes.push({
      row: {
        pk,
        sk: `AUDIT#${now()}#${randomUUID()}`,
        version: 1,
        value: {
          action,
          target,
          ...(before === undefined ? {} : { before }),
          ...(after === undefined ? {} : { after }),
          ...(before || after
            ? {
                changedFields: [
                  ...new Set([
                    ...Object.keys((before ?? {}) as object),
                    ...Object.keys((after ?? {}) as object),
                  ]),
                ].filter(
                  (key) =>
                    JSON.stringify((before as any)?.[key]) !==
                    JSON.stringify((after as any)?.[key]),
                ),
              }
            : {}),
          principal: req.principal,
          attribution,
          at: now(),
        },
      },
      expected: null,
    });
    if (!workspace) {
      const committedProject = writes.find(
        (w) => w.row.pk === pk && w.row.sk === "META",
      )!.row;
      const sequence = committedProject.version;
      if (!Number.isSafeInteger(sequence) || sequence < 1)
        throw new Error("Invalid project sequence");
      const coverage = await this.db.get<ChangeCoverage>(pk, "CHANGE_FEED");
      if (!coverage)
        writes.push({
          row: {
            pk,
            sk: "CHANGE_FEED",
            version: 1,
            value: { firstSequence: sequence },
          },
          expected: null,
        });
      const change: ChangeEvent = {
        eventId: `${pk}/${changeKey(sequence)}`,
        sequence,
        project: pk.slice("PROJECT#".length),
        action,
        // Project membership is an invalidation event, not a directory disclosure.
        target: action.startsWith("membership.")
          ? pk.slice("PROJECT#".length)
          : target,
        at: now(),
      };
      const entity = (after ?? before) as any;
      if (entity?.id && Number.isSafeInteger(entity.version)) {
        if (action.startsWith("item."))
          change.resource = {
            entityType: "work_item",
            id: entity.id,
            version: entity.version,
            kind: entity.kind,
          };
        else if (action.startsWith("document."))
          change.resource = {
            entityType: "document",
            id: entity.id,
            version: entity.version,
            tree: entity.tree,
          };
        else if (action.startsWith("comment."))
          change.resource = {
            entityType: entity.commentId ? "reaction" : "comment",
            id: entity.id,
            version: entity.version,
            itemId: entity.itemId,
            ...(entity.commentId ? { commentId: entity.commentId } : {}),
          };
      }
      writes.push({
        row: { pk, sk: changeKey(sequence), version: 1, value: change },
        expected: null,
      });
    }
    // Retain deduplication records. Never silently repeat a create after TTL expiry.
    if (idempotency)
      writes.push({
        row: {
          pk: idempotency.pk,
          sk: "RESULT",
          version: 1,
          value: {
            hash: idempotency.hash,
            response,
            source: attribution.source ?? "unknown",
          },
        },
        expected: null,
      });
    const checks =
      membership &&
      !writes.some(
        (w) => w.row.pk === membership.pk && w.row.sk === membership.sk,
      )
        ? [
            {
              pk: membership.pk,
              sk: membership.sk,
              version: membership.version,
            },
          ]
        : [];
    if (actingBot) extraChecks.push(actingBot);
    for (const check of extraChecks) {
      if (
        !writes.some((w) => w.row.pk === check.pk && w.row.sk === check.sk) &&
        !checks.some((c) => c.pk === check.pk && c.sk === check.sk)
      )
        checks.push(check);
    }
    await this.db.commit(writes, checks);
    return response;
  }
  async changes(req: Request, project: Row<Project>): Promise<Response> {
    const slug = project.pk.slice("PROJECT#".length);
    const rawLimit = req.query?.limit ?? "25";
    if (!/^\d+$/.test(rawLimit) || +rawLimit < 1 || +rawLimit > 100)
      throw new HttpError(400, "limit must be between 1 and 100");
    const cursor = req.query?.cursor;
    let since = req.query?.since;
    if (
      (cursor !== undefined && since !== undefined) ||
      (since !== undefined && !validSince(since))
    )
      throw new HttpError(
        400,
        "since must be an ISO timestamp and is allowed only without cursor",
      );
    let knownHistoryGap = false;
    let after = 0,
      watermark = project.version;
    if (cursor !== undefined) {
      try {
        const decoded = decodeChangeCursor(
          cursor,
          req.principal,
          slug,
          project.version,
        );
        after = decoded.after;
        knownHistoryGap = decoded.historyGap === true;
        if (decoded.mode === "page") watermark = decoded.watermark;
        since = decoded.since;
      } catch {
        throw new HttpError(400, "Invalid change cursor");
      }
    }
    const coverage = await this.db.get<ChangeCoverage>(
      project.pk,
      "CHANGE_FEED",
    );
    const result =
      after < watermark
        ? await this.db.range<ChangeEvent>(
            project.pk,
            changeKey(after + 1),
            changeKey(watermark),
            +rawLimit,
          )
        : { rows: [] };
    const last = result.rows.at(-1)?.value.sequence ?? after;
    // A Dynamo LastEvaluatedKey can point at the final row; avoid a redundant
    // empty page at the watermark. Empty pages due to since are still resumable.
    const more = !!result.next && last < watermark;
    const token = encodeChangeCursor({
      v: 1,
      principal: req.principal,
      project: slug,
      mode: more ? "page" : "checkpoint",
      after: more ? last : watermark,
      watermark,
      ...(more && since !== undefined ? { since } : {}),
      ...(knownHistoryGap ? { historyGap: true } : {}),
    });
    // Recheck after storage reads so revocation during pagination cannot return
    // a page under stale authorization. There is inevitably a read/response race.
    const currentMembership = await this.membership(req.principal, slug);
    const currentProject = need(await this.db.get<Project>(project.pk, "META"));
    if (
      currentProject.value.deletedAt &&
      currentMembership.value.role !== "Administrator"
    )
      throw new HttpError(404, "Project not found");
    const firstSequence = coverage?.value.firstSequence ?? null;
    // During rolling deployment or rollback an old writer may advance META
    // without producing an event. Never checkpoint silently across that gap.
    let expectedSequence = Math.max(after + 1, firstSequence ?? watermark + 1);
    let gap = false;
    for (const event of result.rows) {
      if (
        event.value.sequence !== expectedSequence ||
        event.sk !== changeKey(expectedSequence)
      )
        gap = true;
      expectedSequence = event.value.sequence + 1;
    }
    if (!more && expectedSequence <= watermark) gap = true;
    if (gap)
      return {
        status: 409,
        body: {
          error:
            "Change history gap; capture this recovery checkpoint, take a fresh full snapshot, then replay. Do not mark consumed before the snapshot succeeds",
          baselineRequired: true,
          watermark,
          checkpoint: encodeChangeCursor({
            v: 1,
            principal: req.principal,
            project: slug,
            mode: "checkpoint",
            historyGap: true,
            after: watermark,
            watermark,
          }),
          coverage: {
            firstSequence,
            historyComplete: false,
            note: "At least one mutation has no change event, possibly from an old writer during rollout or rollback. No historical events are invented.",
          },
        },
      };
    const historyComplete = firstSequence === 1 && !knownHistoryGap;
    return {
      status: 200,
      body: {
        items: result.rows
          .map((r) => r.value)
          .filter(
            (e) => since === undefined || Date.parse(e.at) >= Date.parse(since),
          ),
        watermark,
        ...(more ? { nextCursor: token } : { checkpoint: token }),
        baselineRequired: !historyComplete,
        coverage: {
          firstSequence,
          historyComplete,
          note: historyComplete
            ? "Change history starts at project creation. since filters only the initial window; future checkpoints use sequence ordering."
            : "History is incomplete (pre-installation history or a previously detected gap). Take a current content snapshot, then replay changes from its starting checkpoint; this API does not certify snapshot completion.",
        },
      },
    };
  }
  async requireActiveBot(principal: string) {
    const id = managedBotPrincipal(principal);
    if (!id) return;
    const bot = await this.db.get<Bot>(botRegistry, botKey(id));
    if (
      bot?.value.status !== "ready" ||
      principal !== `iam:${bot.value.roleArn}`
    )
      throw new HttpError(403, "Bot identity is inactive");
    return bot;
  }
  async registeredBotName(principal: string | null) {
    const id = principal && managedBotPrincipal(principal);
    if (!id) return;
    const bot = await this.db.get<Bot>(botRegistry, botKey(id));
    return bot && principal === `iam:${bot.value.roleArn}`
      ? bot.value.name
      : undefined;
  }
  async botMail(req: Request, bot: Bot, webAdmin: boolean, message?: string) {
    if (!this.mail) throw new HttpError(404, "Bot mail is unavailable");
    const { domain, inboxes } = this.mail;
    const box = req.query?.box ?? "inbox";
    if (box !== "inbox" && box !== "admin")
      throw new HttpError(400, "Invalid mailbox");
    if (!webAdmin && box === "admin")
      throw new HttpError(403, "This mailbox requires a DNT administrator");
    if (message && !inboxMailId.test(message))
      throw new HttpError(404, "Mail not found");
    if (message && req.method === "DELETE" && !webAdmin) {
      await inboxes.delete(bot.id, message);
      return { status: 204, body: null };
    }
    if (req.method !== "GET")
      throw new HttpError(405, "Unsupported mailbox operation");
    if (message) {
      const body = need(
        await inboxes.get(bot.id, box === "admin", message),
        "Mail not found",
      );
      if (webAdmin) {
        const at = now();
        await inboxes.store.commit([
          {
            row: {
              pk: `BOT_MAIL_AUDIT#${bot.id}`,
              sk: `${at}#${randomUUID()}`,
              version: 1,
              expiresAt: Math.floor(Date.now() / 1000) + mailRetentionSeconds,
              value: { principal: req.principal, at, box, message },
            },
            expected: null,
          },
        ]);
      }
      return { status: 200, body };
    }
    const rawLimit = req.query?.limit ?? "25";
    const cursor = req.query?.cursor;
    if (!/^\d+$/.test(rawLimit) || +rawLimit < 1 || +rawLimit > 50)
      throw new HttpError(400, "limit must be between 1 and 50");
    if (cursor && !inboxMailId.test(cursor))
      throw new HttpError(400, "Invalid cursor");
    const page = await inboxes.list(bot.id, box === "admin", +rawLimit, cursor);
    const addresses = displayMailAddresses(
      await botMailbox(this.db, bot.id),
      domain,
      webAdmin,
    );
    return { status: 200, body: { ...page, addresses } };
  }
  async bots(req: Request, path: string[]): Promise<Response> {
    if (
      !req.path.startsWith("/api/v1/") ||
      !req.principal.startsWith("cognito:")
    )
      throw new HttpError(403, "Bot management requires a human DNT account");
    const admin = await this.isDntAdmin(req.principal);
    const [id, section, subject] = path;
    const { method } = req;
    if (!id && method === "GET") {
      const page = await this.page<Bot>(botRegistry, "BOT#", req);
      const visible = page.items.filter(
        (bot) =>
          admin ||
          (bot.status !== "deleted" && bot.bosses.includes(req.principal)),
      );
      return {
        status: 200,
        body: {
          ...page,
          items: await Promise.all(
            visible.map(async (bot) => {
              if (bot.status === "deleting" || bot.status === "deleted")
                return bot;
              const state = await this.db.get<BotIntegration>(
                botRegistry,
                integrationKey(bot.id),
              );
              const version = avatarVersion(state?.value);
              return version ? { ...bot, avatarVersion: version } : bot;
            }),
          ),
        },
      };
    }
    if (id === "agent-boss-candidates" && !section && method === "GET") {
      if (!admin) throw new HttpError(403, "Only a DNT administrator can choose agent bosses");
      const targetId = req.query?.bot;
      let target: Bot | undefined;
      if (targetId) {
        if (!botId.safeParse(targetId).success) throw new HttpError(400, "Invalid bot ID");
        target = (await this.db.get<Bot>(botRegistry, botKey(targetId)))?.value;
        if (!target || target.status !== "ready") throw new HttpError(404, "Bot not found");
      }
      return { status: 200, body: await readAgentBossCandidates(this.db, target), privateResponse: true };
    }
    if (!id && method === "POST") {
      if (!admin)
        throw new HttpError(403, "Only a DNT administrator can create bots");
      if (!this.botEnrollmentEnabled)
        throw new HttpError(
          503,
          "Configure the IAM Roles Anywhere trust anchor before creating a bot",
        );
      const input = botInput.parse(req.body);
      await this.verifyBosses(input.bosses);
      if (input.agentBosses?.length) input.agentBosses = await this.verifyAgentBosses(input.agentBosses);
      return this.mutate(
        req,
        undefined,
        undefined,
        async () => {
          const id = randomUUID();
          const bot: Bot = {
            ...input,
            id,
            roleArn: botRoleArn(this.botAccount, id),
            version: 1,
            status: "provisioning",
            createdAt: now(),
            updatedAt: now(),
          };
          return {
            response: { status: 202, body: bot, headers: { etag: '"1"' } },
            action: "bot.created",
            target: id,
            after: bot,
            writes: [
              { row: row(botRegistry, botKey(id), bot), expected: null },
              await requestBotSync(this.db, id),
              ...(await reserveMailAddresses(this.db, bot)),
            ],
          };
        },
        botRegistry,
      );
    }
    if (id === "people" && !section && method === "GET" && admin) {
      const limit = req.query?.limit ?? "25";
      const search = req.query?.search ?? "";
      const cursor = req.query?.cursor;
      if (
        !/^\d+$/.test(limit) ||
        +limit < 1 ||
        +limit > 60 ||
        search.length > 128 ||
        (cursor?.length ?? 0) > 4096
      )
        throw new HttpError(400, "Invalid directory search");
      const page = await this.directory.users(search, +limit, cursor);
      return {
        status: 200,
        body: { ...page, items: page.items.filter((user) => user.enabled) },
      };
    }
    if (!id || !botId.safeParse(id).success)
      throw new HttpError(404, "Bot not found");
    const bot = await this.db.get<Bot>(botRegistry, botKey(id));
    if (!bot || (!admin && !bot.value.bosses.includes(req.principal)))
      throw new HttpError(404, "Bot not found");
    if (section === "mail" && path.length <= 3) {
      if (!admin)
        throw new HttpError(403, "Bot mail requires a DNT administrator");
      return this.botMail(req, bot.value, true, subject);
    }
    if (!section && method === "GET")
      return {
        status: 200,
        body: bot.value,
        headers: { etag: `"${bot.version}"` },
      };
    if (section === "integrations" && path.length === 2 && method === "GET") {
      const state = await this.db.get<BotIntegration>(
        botRegistry,
        integrationKey(id),
      );
      return {
        status: 200,
        body: integrationStatus(
          state?.value ?? {},
          ["deleting", "deleted"].includes(bot.value.status),
        ),
      };
    }
    if (section === "avatar" && path.length === 2 && method === "GET") {
      const state = await this.db.get<BotIntegration>(
        botRegistry,
        integrationKey(id),
      );
      if (
        !state?.value.avatarReady ||
        ["deleting", "deleted"].includes(bot.value.status)
      )
        throw new HttpError(404, "Bot avatar not found");
      return {
        status: 200,
        body: {
          image: await this.blobs.get(
            avatarKey(id, state.value.avatarRevision),
          ),
          avatarVersion: avatarVersion(state.value),
        },
      };
    }
    if (section === "avatar-drafts" && path.length <= 3)
      return this.botAvatarDraft(req, bot, subject);
    if (section === "projects" && path.length <= 3) {
      const principal = `iam:${bot.value.roleArn}`;
      if (!subject && method === "GET")
        return {
          status: 200,
          body: await this.page<Membership>(
            `PRINCIPAL#${principal}`,
            "PROJECT#",
            req,
          ),
        };
      if (!admin)
        throw new HttpError(
          403,
          "Only a DNT administrator can change bot grants",
        );
      const project = slugSchema.parse(subject);
      const base = `/api/v1/projects/${project}/members`;
      if (method === "POST") {
        const input = botGrantInput.parse(req.body);
        return this.dispatch({
          ...req,
          path: base,
          body: { ...input, principal },
        });
      }
      if (method === "DELETE")
        return this.dispatch({
          ...req,
          path: `${base}/${encodeURIComponent(principal)}`,
        });
    }
    if (!section && method === "PATCH") {
      const patch = botPatch.parse(req.body);
      if (patch.codexHosts && !admin)
        throw new HttpError(
          403,
          "Only a DNT administrator can change Codex host access",
        );
      if (
        (patch.bosses !== undefined || patch.agentBosses !== undefined) &&
        !admin
      )
        throw new HttpError(403, "Only a DNT administrator can change bosses");
      if (patch.bosses) await this.verifyBosses(patch.bosses);
      if (patch.agentBosses) patch.agentBosses = await this.verifyAgentBosses(patch.agentBosses, bot.value);
      if (bot.value.status !== "ready")
        throw new HttpError(409, "Wait for IAM enrollment before editing");
      this.expected(req, bot);
      return this.mutate(
        req,
        undefined,
        undefined,
        async () => {
          const value: Bot = {
            ...bot.value,
            ...patch,
            version: bot.version + 1,
            updatedAt: now(),
          };
          return {
            response: {
              status: 200,
              body: value,
              headers: { etag: `"${value.version}"` },
            },
            action: "bot.updated",
            target: id,
            before: bot.value,
            after: value,
            writes: [
              {
                row: row(botRegistry, botKey(id), value),
                expected: bot.version,
              },
              ...(patch.name === undefined
                ? []
                : await reserveMailAddresses(this.db, value)),
            ],
          };
        },
        botRegistry,
      );
    }
    if (
      admin &&
      ((!section && method === "DELETE") ||
        (section === "reconcile" && path.length === 2 && method === "POST"))
    ) {
      if (bot.value.status === "deleted")
        return { status: 200, body: bot.value };
      const deleting = method === "DELETE";
      if (!deleting && bot.value.status === "ready")
        return { status: 200, body: bot.value };
      if (deleting) this.expected(req, bot);
      return this.mutate(
        req,
        undefined,
        undefined,
        async () => {
          const value: Bot = {
            ...bot.value,
            status: deleting ? "deleting" : bot.value.status,
            error: undefined,
            version: bot.version + 1,
            updatedAt: now(),
          };
          return {
            response: {
              status: 202,
              body: value,
              headers: { etag: `"${value.version}"` },
            },
            action: deleting ? "bot.deleted" : "bot.reconciled",
            target: id,
            writes: [
              {
                row: row(botRegistry, botKey(id), value),
                expected: bot.version,
              },
              await requestBotSync(this.db, id),
            ],
          };
        },
        botRegistry,
      );
    }
    throw new HttpError(405, "Method not allowed");
  }
  private async botAvatarDraft(
    req: Request,
    bot: Row<Bot>,
    draftId?: string,
  ): Promise<Response> {
    const id = bot.value.id;
    const sk = avatarDraftKey(id);
    const { method, principal } = req;
    const botCheck = { pk: bot.pk, sk: bot.sk, version: bot.version };
    if (method !== "DELETE" && bot.value.status !== "ready")
      throw new HttpError(
        409,
        "The bot must be active to regenerate its avatar",
      );

    if (!draftId && method === "POST") {
      return this.mutate(
        req,
        undefined,
        undefined,
        async () => {
          const current = await this.db.get<AvatarDraft>(botRegistry, sk);
          const active = current?.value;
          if (
            active &&
            active.expiresAt > Date.now() &&
            ["queued", "generating", "ready"].includes(active.status)
          ) {
            if (active.principal !== principal)
              throw new HttpError(
                409,
                "This bot already has an avatar preview in progress",
              );
            return {
              response: { status: 202, body: { id: active.id } },
              action: "bot.avatar.preview.requested",
              target: id,
              writes: [],
              checks: [botCheck],
            };
          }
          const draft: AvatarDraft = {
            id: randomUUID(),
            principal,
            status: "queued",
            expiresAt: Date.now() + avatarDraftLifetime,
          };
          return {
            response: { status: 202, body: { id: draft.id } },
            action: "bot.avatar.preview.requested",
            target: id,
            writes: [writeAvatarDraft(id, current, draft)],
            checks: [botCheck],
          };
        },
        botRegistry,
      );
    }

    const current = await this.db.get<AvatarDraft>(botRegistry, sk);
    const draft = current?.value;
    if (
      !current ||
      !draft ||
      draft.id !== draftId ||
      draft.principal !== principal
    )
      throw new HttpError(404, "Avatar preview not found");
    if (method === "DELETE") {
      if (draft.status === "applied")
        throw new HttpError(409, "This avatar has already been applied");
      if (draft.status !== "cancelled")
        await this.db.commit([
          writeAvatarDraft(id, current, { ...draft, status: "cancelled" }),
        ]);
      return { status: 204, body: null };
    }
    if (method === "PATCH" && draft.status === "applied")
      return { status: 200, body: { avatarVersion: draft.id } };
    if (
      draft.status === "applied" ||
      draft.status === "cancelled" ||
      draft.expiresAt <= Date.now()
    )
      throw new HttpError(404, "Avatar preview is no longer available");
    if (method === "GET") {
      const preview: AvatarPreview = {
        id: draft.id,
        status: draft.status,
        error: draft.error,
        ...(draft.status === "ready" && {
          image: await this.blobs.get(avatarPreviewKey(id, draft.id)),
        }),
      };
      return { status: 200, body: preview };
    }
    if (method !== "PATCH") throw new HttpError(405, "Method not allowed");
    if (draft.status !== "ready")
      throw new HttpError(
        409,
        "Wait for the avatar preview before applying it",
      );

    const image = await this.blobs.get(avatarPreviewKey(id, draft.id));
    try {
      await this.blobs.put(
        avatarKey(id, draft.id),
        image,
        "text/plain; charset=utf-8",
      );
    } catch (error) {
      if (!(error instanceof Error) || error.name !== "PreconditionFailed")
        throw error;
    }
    return this.mutate(
      req,
      undefined,
      undefined,
      async () => {
        const integration = await this.db.get<BotIntegration>(
          botRegistry,
          integrationKey(id),
        );
        return {
          response: { status: 200, body: { avatarVersion: draft.id } },
          action: "bot.avatar.updated",
          target: id,
          writes: [
            writeAvatarDraft(id, current, { ...draft, status: "applied" }),
            {
              row: {
                pk: botRegistry,
                sk: integrationKey(id),
                version: (integration?.version ?? 0) + 1,
                value: {
                  ...integration?.value,
                  avatarReady: true,
                  avatarRevision: draft.id,
                  avatarError: undefined,
                  avatarRetryAt: undefined,
                },
              },
              expected: integration?.version ?? null,
            },
          ],
          checks: [botCheck],
        };
      },
      botRegistry,
    );
  }
  private async verifyAgentBosses(bosses: AgentBoss[], target?: Bot) {
    const existing = new Map((target?.agentBosses ?? []).map((boss) => [agentBossKey(boss), boss]));
    if (bosses.every((boss) => existing.has(agentBossKey(boss))))
      return bosses.map((boss) => existing.get(agentBossKey(boss))!);
    const directory = await readAgentBossCandidates(this.db, target);
    if (!directory.available)
      throw new HttpError(409, "Slack agent directory is not current. Reload candidates and try again.");
    const candidates = new Map(directory.items.map((boss) => [agentBossKey(boss), boss]));
    return bosses.map((boss) => {
      const key = agentBossKey(boss);
      const verified = existing.get(key) ?? candidates.get(key);
      if (!verified) throw new HttpError(400, "Choose an existing Slack agent from the candidate list");
      return verified;
    });
  }
  private async verifyBosses(bosses: string[]) {
    const users = await Promise.all(
      bosses.map((principal) => this.directory.resolve(principal)),
    );
    if (users.some((user) => !user?.enabled))
      throw new HttpError(400, "Choose enabled human DNT users as bot bosses");
  }
  private async projectRepos(
    req: Request,
    project: Row<Project>,
    membership: Row<Membership>,
    id?: string,
  ): Promise<Response> {
    const { method } = req;
    if (method === "GET" && !id)
      return {
        status: 200,
        body: await this.page<ProjectRepo>(project.pk, repoPrefix, req),
      };

    if (id && !repoId.safeParse(id).success)
      throw new HttpError(404, "Repository not found");
    if (method === "GET" && id) {
      const repo = need(
        await this.db.get<ProjectRepo>(project.pk, repoKey(id)),
        "Repository not found",
      );
      return {
        status: 200,
        body: repo.value,
        headers: { etag: `"${repo.version}"` },
      };
    }
    if (
      (!id && method !== "POST") ||
      (id && !["PATCH", "DELETE"].includes(method))
    )
      throw new HttpError(405, "Method not allowed");

    this.requireRole(membership, "Administrator");
    if (!(await this.isDntAdmin(req.principal)))
      throw new HttpError(
        403,
        "Only DNT administrators can manage repository ownership",
      );

    return this.mutate(req, membership, project, async () => {
      const previous = id
        ? need(
            await this.db.get<ProjectRepo>(project.pk, repoKey(id)),
            "Repository not found",
          )
        : undefined;
      if (previous) {
        this.expected(req, previous);
        if (await this.db.get(project.pk,repoAuthorizationKey(previous.value.id))) {
          throw new HttpError(409,"Repository authorization exists. Registry identity cannot be edited or removed until operator decommissioning.");
        }
      }
      const projectSlug = project.value.slug;
      const before = previous?.value;
      const repoId = id ?? randomUUID();
      const time = now();
      const version = (previous?.version ?? 0) + 1;
      let after: ProjectRepo | undefined;
      if (method !== "DELETE") {
        const input = before
          ? repoPatch.parse(req.body)
          : repoInput.parse(req.body);
        const repository = input.repository
          ? repositoryName(input.repository)
          : before!.repository;
        after = {
          id: repoId,
          repository,
          url: `https://github.com/${repository}`,
          defaultBranch: input.defaultBranch ?? before?.defaultBranch ?? "main",
          githubRepositoryId:
            input.githubRepositoryId === null
              ? undefined
              : (input.githubRepositoryId ?? before?.githubRepositoryId),
          version,
          createdAt: before?.createdAt ?? time,
          updatedAt: time,
        };
      }
      const writes: Write[] = [];
      if (after) {
        for (const key of repoOwnerKeys(after)) {
          const claim = await this.db.get<RepoOwner>(repoOwners, key);
          if (claim?.value.project === projectSlug && claim.value.id === repoId)
            continue;
          if (claim) {
            const owner = await this.db.get<Project>(
              projectKey(claim.value.project),
              "META",
            );
            if (owner && !owner.value.deletedAt)
              throw new HttpError(
                409,
                "This GitHub repository already belongs to a DNT project",
              );
          }
          writes.push({
            row: {
              pk: repoOwners,
              sk: key,
              version: (claim?.version ?? 0) + 1,
              value: { project: projectSlug, id: repoId },
            },
            expected: claim?.version ?? null,
          });
        }
      }
      const retained = new Set(after ? repoOwnerKeys(after) : []);
      for (const key of before ? repoOwnerKeys(before) : []) {
        if (retained.has(key)) continue;
        const claim = await this.db.get<RepoOwner>(repoOwners, key);
        if (claim?.value.project === projectSlug && claim.value.id === repoId)
          writes.push({ row: claim, expected: claim.version, remove: true });
      }
      writes.push(
        after
          ? {
              row: row(project.pk, repoKey(repoId), after),
              expected: previous?.version ?? null,
            }
          : { row: previous!, expected: previous!.version, remove: true },
      );
      return {
        response: after
          ? {
              status: previous ? 200 : 201,
              body: after,
              headers: { etag: `"${version}"` },
            }
          : { status: 204, body: null },
        writes,
        action: `repository.${after ? (previous ? "updated" : "added") : "removed"}`,
        target: repoId,
        before,
        after,
      };
    });
  }

  async dispatch(req: Request): Promise<Response> {
    let path: string[];
    try {
      path = req.path
        .replace(/^\/(api|agent)\/v1\/?/, "")
        .split("/")
        .filter(Boolean)
        .map(decodeURIComponent);
    } catch {
      throw new HttpError(400, "Invalid path encoding");
    }
    if (!/^\/(api|agent)\/v1(?:\/|$)/.test(req.path))
      throw new HttpError(404, "Not found");
    const [resource, slug, child, id, action, revision] = path;
    const method = req.method;
    if (
      resource === "public" &&
      slug === "documents" &&
      child &&
      path.length === 3 &&
      method === "GET"
    )
      return this.readPublicDocument(child);
    if (!req.principal) throw new HttpError(401, "Authentication required");
    if (req.principal === `iam:${runnerRoleArn(this.botAccount)}`) {
      if (
        !req.path.startsWith("/agent/v1/") ||
        method !== "GET" ||
        resource !== "runner" ||
        slug !== "bots" ||
        child
      )
        throw new HttpError(
          403,
          "This identity only reads the runner registry",
        );
      const page = await this.page<Bot>(botRegistry, "BOT#", req);
      return {
        status: 200,
        body: {
          ...page,
          items: await Promise.all(
            page.items
              .filter((bot) => bot.status === "ready" && bot.profileArn)
              .map(async (bot) => {
                const slack = await runnerSlackAccess(this.db, bot);
                return {
                  id: bot.id,
                  roleArn: bot.roleArn,
                  profileArn: bot.profileArn,
                  codexHosts: bot.codexHosts ?? [],
                  version: bot.version,
                  ...(slack ? { slack } : {}),
                };
              }),
          ),
        },
      };
    }
    const activeBot = await this.requireActiveBot(req.principal);
    if (
      resource === "bots" &&
      slug === "self" &&
      child === "mail" &&
      path.length <= 4
    ) {
      if (!activeBot || !req.path.startsWith("/agent/v1/"))
        throw new HttpError(
          403,
          "This route requires an enrolled bot identity",
        );
      return this.botMail(req, activeBot.value, false, id);
    }
    if (resource === "bots" && slug === "self" && !child && method === "GET") {
      if (!activeBot || !req.path.startsWith("/agent/v1/"))
        throw new HttpError(
          403,
          "This route requires an enrolled bot identity",
        );
      const {
        id,
        name,
        soul,
        bosses,
        codexHosts = [],
        version,
      } = activeBot.value;
      return {
        status: 200,
        body: { id, name, soul, bosses, codexHosts, version },
        headers: { etag: `"${version}"` },
      };
    }
    if (resource === "bots") return this.bots(req, path.slice(1));
    if (
      resource === "documents" &&
      slug &&
      path.length === 2 &&
      method === "GET"
    ) {
      const location = await this.locateDocument(slug);
      return this.dispatch({
        ...req,
        path: `/api/v1/projects/${location.project}/docs/${location.tree}/${location.id}`,
      });
    }
    if (resource === "me" && path.length === 1 && method === "GET") {
      const isDntAdmin = await this.isDntAdmin(req.principal);
      return {
        status: 200,
        body: {
          principal: req.principal,
          ...(activeBot ? { name: activeBot.value.name } : {}),
          isDntAdmin,
          canCreateProject: isDntAdmin,
        },
      };
    }
    if (resource !== "projects") throw new HttpError(404, "Not found");
    if (!slug) {
      if (method === "GET") {
        const includeDeleted = req.query?.includeDeleted;
        if (
          includeDeleted !== undefined &&
          !["true", "false"].includes(includeDeleted)
        )
          throw new HttpError(400, "includeDeleted must be true or false");
        const page = await this.page<Membership>(
          `PRINCIPAL#${req.principal}`,
          "PROJECT#",
          req,
        );
        const visible = await Promise.all(
          page.items.map(async (m) => {
            const project = await this.db.get<Project>(
              projectKey(m.project),
              "META",
            );
            if (!project) return undefined;
            if (!project.value.deletedAt)
              return { ...m, sessionLock: project.value.sessionLock ?? null };
            return includeDeleted === "true" && m.role === "Administrator"
              ? { ...m, deletedAt: project.value.deletedAt }
              : undefined;
          }),
        );
        return {
          status: 200,
          body: { ...page, items: visible.filter(Boolean) },
        };
      }
      if (method !== "POST") throw new HttpError(405, "Method not allowed");
      await this.requireDntAdmin(req.principal);
      const input = projectInput.parse(req.body);
      return this.mutate(req, undefined, undefined, async () => {
        const pk = projectKey(input.slug);
        if (await this.db.get(pk, "META"))
          throw new HttpError(409, "Project slug already exists");
        const project: Project = {
          ...input,
          sessionLock: null,
          sequence: 0,
          administrators: 1,
          version: 1,
          createdAt: now(),
          updatedAt: now(),
        };
        const membership: Membership = {
          ...(await this.memberDetails(req.principal)),
          principal: req.principal,
          project: input.slug,
          role: "Administrator",
          version: 1,
        };
        const key = memberKey(req.principal, input.slug);
        return {
          response: { status: 201, body: project, headers: { etag: '"1"' } },
          action: "project.created",
          target: input.slug,
          writes: [
            { row: row(pk, "META", project), expected: null },
            { row: row(key.pk, key.sk, membership), expected: null },
            {
              row: row(pk, `MEMBER#${req.principal}`, membership),
              expected: null,
            },
          ],
        };
      });
    }
    slugSchema.parse(slug);
    const pk = projectKey(slug);
    // Read the project lock before authorization: it also prevents membership ABA races.
    const existingProject = await this.db.get<Project>(pk, "META");
    const membership = await this.membership(req.principal, slug);
    const project = need(existingProject);
    if (child === "changes" && !id && path.length === 3 && method === "GET") {
      // Deleted content remains inaccessible; only Administrators can read its
      // terminal project invalidation, consistent with group tombstone access.
      if (project.value.deletedAt && membership.value.role !== "Administrator")
        throw new HttpError(404, "Project not found");
      return this.changes(req, project);
    }
    if (child === "groups" || child === "users") {
      this.requireRole(membership, "Administrator");
      if (
        child === "groups" &&
        id === "reconcile" &&
        path.length === 4 &&
        method === "POST"
      )
        return this.mutate(req, membership, project, async () => ({
          response: { status: 202, body: { project: slug, status: "pending" } },
          writes: [],
          action: "groups.reconciled",
          target: slug,
        }));
      if (child === "groups" && !id && method === "GET") {
        const sync = need(
          await this.db.get<GroupSync>(pk, syncKey(slug).sk),
          "Project synchronization not found",
        );
        const groups = await Promise.all(
          projectGroups(slug).map(async (g) => {
            const existing = await this.directory!.group(g.name);
            return {
              ...g,
              exists: !!existing,
              owned: !!existing && isOwned(existing, this.origin, slug, g.role),
            };
          }),
        );
        return {
          status: 200,
          body: {
            project: slug,
            deleted: !!project.value.deletedAt,
            groups,
            sync: sync.value,
          },
        };
      }
      if (project.value.deletedAt)
        throw new HttpError(404, "Project not found");
      if (
        method === "GET" &&
        ((child === "users" && !id) ||
          (child === "groups" && action === "users" && path.length === 5))
      ) {
        const limit = req.query?.limit ?? "60";
        if (!/^\d+$/.test(limit) || +limit < 1 || +limit > 60)
          throw new HttpError(400, "limit must be between 1 and 60");
        const cursor = req.query?.cursor;
        if (cursor && cursor.length > 4096)
          throw new HttpError(400, "Invalid cursor");
        if (child === "users") {
          const search = req.query?.search ?? "";
          if (search.length > 128)
            throw new HttpError(400, "Search is too long");
          return {
            status: 200,
            body: await this.directory.users(search, +limit, cursor),
          };
        }
        const group = projectGroups(slug).find((g) => g.role === id);
        if (!group) throw new HttpError(400, "Invalid project role");
        const existing = await this.directory.group(group.name);
        if (!existing) return { status: 200, body: { items: [] } };
        if (!isOwned(existing, this.origin, slug, group.role))
          throw new HttpError(409, "Group belongs to another application");
        return {
          status: 200,
          body: await this.directory.groupUsers(group.name, +limit, cursor),
        };
      }
      throw new HttpError(405, "Method not allowed");
    }
    if (project.value.deletedAt) throw new HttpError(404, "Project not found");
    const projectFiles = new ProjectFiles(this.db, this.fileStorage, this.origin, this.fileMaxSize, this.fileQuota);
    if (child === "files")
      return projectFiles.handle(req, project, membership, activeBot, path.slice(3));
    if (child === "secrets")
      return new ProjectSecrets(
        this.db,this.vault,
        this.fileStorage ? projectFiles.mintDownload.bind(projectFiles) : undefined,
      ).handle(
        req,
        project,
        membership,
        activeBot,
        path.slice(3),
      );
    if (!child && method === "DELETE") {
      this.requireRole(membership, "Administrator");
      await this.requireDntAdmin(req.principal);
      this.expected(req, project);
      return this.mutate(req, membership, project, async () => {
        const value = {
          ...project.value,
          deletedAt: now(),
          updatedAt: now(),
          version: project.version + 1,
        };
        return {
          response: { status: 202, body: value },
          writes: [{ row: row(pk, "META", value), expected: project.version }],
          action: "project.deleted",
          target: slug,
        };
      });
    }
    if (!child && method === "GET")
      return {
        status: 200,
        body: {
          ...project.value,
          sessionLock: project.value.sessionLock ?? null,
        },
        headers: { etag: `"${project.version}"` },
      };
    if (child === "session-lock") {
      const sessionLock = project.value.sessionLock ?? null;
      if (method === "GET" && path.length === 3)
        return { status: 200, body: { sessionLock } };
      const claim = method === "PUT" && path.length === 3;
      const clear = method === "DELETE" && path.length === 4;
      if (!claim && !clear) throw new HttpError(405, "Method not allowed");
      this.requireRole(membership, "Maintainer");
      const sessionId = claim
        ? sessionLockInput.parse(req.body).sessionId
        : sessionIdSchema.parse(id);
      if (sessionLock !== null && sessionLock !== sessionId)
        throw new HttpError(
          409,
          "Another Codex session holds the project lock",
        );
      const next = claim ? sessionId : null;
      if (sessionLock === next) return { status: 200, body: { sessionLock } };
      return this.mutate(req, membership, project, async () => ({
        response: { status: 200, body: { sessionLock: next } },
        action: claim
          ? "project.session_lock.claimed"
          : "project.session_lock.cleared",
        target: slug,
        before: { sessionLock },
        after: { sessionLock: next },
        writes: [
          {
            row: row(pk, "META", {
              ...project.value,
              sessionLock: next,
              version: project.version + 1,
              updatedAt: now(),
            }),
            expected: project.version,
          },
        ],
      }));
    }
    if(child === "repos" && id && path[4] === "authorization") return new RepoAuthorization(this.db,this.repoAuthorizationBridge,this.origin).handle(req,project,membership,activeBot,id,path.slice(5));
    if (child === "repos" && path.length <= 4)
      return this.projectRepos(req, project, membership, id);
    if (child === "slack-channels" && path.length === 3) {
      this.requireRole(membership, "Administrator");
      if (!(await this.isDntAdmin(req.principal)))
        throw new HttpError(
          403,
          "Only DNT administrators can manage Slack channel mappings",
        );
      if (method === "GET")
        return {
          status: 200,
          body: {
            channels: project.value.slackChannels ?? [],
            generalConversation:
              project.value.slackGeneralConversation ?? false,
            version: project.version,
          },
          headers: { etag: `"${project.version}"` },
        };
      if (method === "PATCH") {
        this.expected(req, project);
        const { channels, generalConversation } = slackChannelsInput.parse(
          req.body,
        );
        return this.mutate(req, membership, project, async () => {
          const value = {
            ...project.value,
            slackChannels: channels.sort(),
            slackGeneralConversation:
              generalConversation ??
              project.value.slackGeneralConversation ??
              false,
            version: project.version + 1,
            updatedAt: now(),
          };
          return {
            response: {
              status: 200,
              body: {
                channels: value.slackChannels,
                generalConversation: value.slackGeneralConversation,
                version: value.version,
              },
              headers: { etag: `"${value.version}"` },
            },
            writes: [
              { row: row(pk, "META", value), expected: project.version },
            ],
            action: "project.slack_channels.updated",
            target: slug,
            before: {
              channels: project.value.slackChannels ?? [],
              generalConversation:
                project.value.slackGeneralConversation ?? false,
            },
            after: {
              channels: value.slackChannels,
              generalConversation: value.slackGeneralConversation,
            },
          };
        });
      }
      throw new HttpError(405, "Method not allowed");
    }
    if (child === "assignees" && !id && path.length === 3 && method === "GET") {
      this.requireRole(membership, "Maintainer");
      const page = await this.page<Membership>(pk, "MEMBER#", req);
      const items = await Promise.all(
        page.items.map(async ({ principal, name }) => ({
          principal,
          name: (await this.registeredBotName(principal)) ?? (name || principal),
        })),
      );
      const currentMember = await this.membership(req.principal, slug);
      this.requireRole(currentMember, "Maintainer");
      const currentProject = await this.db.get<Project>(pk, "META");
      if (!currentProject || currentProject.value.deletedAt)
        throw new HttpError(404, "Project not found");
      if (currentProject.version !== project.version)
        throw new HttpError(
          409,
          "Project changed while reading assignees. Retry the read.",
        );
      return {
        status: 200,
        body: { ...page, items },
      };
    }
    if (child === "members") {
      this.requireRole(membership, "Administrator");
      if (!id && method === "GET") {
        const page = await this.page<Membership>(pk, "MEMBER#", req);
        return {
          status: 200,
          body: {
            ...page,
            items: await Promise.all(
              page.items.map(async (member) => ({
                ...member,
                name:
                  (await this.registeredBotName(member.principal)) ?? member.name,
              })),
            ),
          },
        };
      }
      if (!id && method === "POST") {
        const input = memberInput.parse(req.body);
        const assignedBot = await this.requireActiveBot(input.principal);
        if (assignedBot && input.role === "Administrator")
          throw new HttpError(400, "Bots can have User or Maintainer access");
        return this.mutate(req, membership, project, async () => {
          const key = memberKey(input.principal, slug);
          const old = await this.db.get<Membership>(key.pk, key.sk);
          if (old) this.expected(req, old);
          else if (req.headers["if-match"])
            throw new HttpError(412, "Membership no longer exists");
          const administrators =
            project.value.administrators +
            (input.role === "Administrator" ? 1 : 0) -
            (old?.value.role === "Administrator" ? 1 : 0);
          if (administrators < 1)
            throw new HttpError(409, "A project must retain an administrator");
          const value: Membership = {
            ...(assignedBot
              ? { name: assignedBot.value.name }
              : await this.memberDetails(input.principal)),
            ...input,
            ...(assignedBot ? { secretAccessEpoch: randomUUID() } : {}),
            project: slug,
            version: (old?.version ?? 0) + 1,
          };
          return {
            response: { status: old ? 200 : 201, body: value },
            action: "membership.set",
            target: input.principal,
            checks: assignedBot ? [assignedBot] : [],
            writes: [
              {
                row: row(key.pk, key.sk, value),
                expected: old?.version ?? null,
              },
              {
                row: row(pk, `MEMBER#${input.principal}`, value),
                expected: old?.version ?? null,
              },
              {
                row: row(pk, "META", {
                  ...project.value,
                  administrators,
                  version: project.version + 1,
                  updatedAt: now(),
                }),
                expected: project.version,
              },
            ],
          };
        });
      }
      if (id && !action && method === "DELETE") {
        const key = memberKey(id, slug);
        const old = need(await this.db.get<Membership>(key.pk, key.sk));
        this.expected(req, old);
        return this.mutate(req, membership, project, async () => {
          const administrators =
            project.value.administrators -
            (old.value.role === "Administrator" ? 1 : 0);
          if (administrators < 1)
            throw new HttpError(409, "A project must retain an administrator");
          return {
            response: { status: 204, body: null },
            action: "membership.removed",
            target: id,
            writes: [
              { row: old, expected: old.version, remove: true },
              {
                row: { ...old, pk, sk: `MEMBER#${id}` },
                expected: old.version,
                remove: true,
              },
              {
                row: row(pk, "META", {
                  ...project.value,
                  administrators,
                  version: project.version + 1,
                  updatedAt: now(),
                }),
                expected: project.version,
              },
            ],
          };
        });
      }
    }
    if (child === "items" && id && action === "revisions" && method === "GET") {
      need(
        await this.db.get<WorkItem>(pk, itemKey(slug, id)),
        "Work item not found",
      );
      const prefix = `ITEM_REV#${id}#`;
      if (!revision) {
        return {
          status: 200,
          body: await this.page<WorkItem>(pk, prefix, req),
        };
      }
      if (!/^[1-9]\d{0,11}$/.test(revision) || path.length !== 6)
        throw new HttpError(400, "Invalid revision");
      const snapshot = need(
        await this.db.get<WorkItem>(
          pk,
          `${prefix}${revision.padStart(12, "0")}`,
        ),
        "Revision not found",
      ).value;
      return {
        status: 200,
        body: snapshot,
      };
    }
    if (
      child === "items" &&
      id &&
      action === "comments" &&
      [5, 6, 7, 8].includes(path.length)
    ) {
      const item = need(
        await this.db.get<WorkItem>(pk, itemKey(slug, id)),
        "Work item not found",
      );
      if (
        item.value.deletedAt &&
        method !== "GET" &&
        !(method === "DELETE" && path[6] === "reactions" && path.length === 8)
      )
        throw new HttpError(409, "Cannot change a deleted item");
      const prefix = `COMMENT#${itemKey(slug, id)}#`;
      const importing =
        path[5] === "import" && path.length === 6 && method === "POST";
      const commentId = importing ? undefined : path[5];
      const revisionPrefix = (cid: string) =>
        `COMMENT_REV#${itemKey(slug, id)}#${cid}#`;
      if (commentId) {
        if (!/^[0-9a-f-]{36}$/.test(commentId))
          throw new HttpError(404, "Comment not found");
        const indexKey = `COMMENT_ID#${itemKey(slug, id)}#${commentId}`;
        const index = need(
          await this.db.get<{ key: string }>(pk, indexKey),
          "Comment not found",
        );
        const old = need(
          await this.db.get<WorkItemComment>(pk, index.value.key),
          "Comment not found",
        );
        if (path[6] === "reactions") {
          const reactionPrefix = `REACTION#${itemKey(slug, id)}#${commentId}#`;
          if (path.length === 7 && method === "GET")
            return {
              status: 200,
              body: await this.page<CommentReaction>(pk, reactionPrefix, req),
            };
          if (path.length === 7 && method === "POST") {
            this.requireRole(membership, "Maintainer");
            const input = reactionInput.parse(req.body);
            return this.mutate(req, membership, project, async (attribution) => {
              if (input.commentVersion !== old.version)
                throw new HttpError(
                  412,
                  "Comment changed. Read the exact revision before reacting.",
                );
              // Distinct idempotency keys from two tabs must not create duplicate
              // active consent. The project-version transaction serializes this check.
              let after: string | undefined;
              do {
                const page = await this.db.query<CommentReaction>(
                  pk,
                  reactionPrefix,
                  100,
                  after,
                );
                if (
                  page.rows.some(
                    (r) =>
                      r.value.principal === req.principal &&
                      r.value.commentVersion === input.commentVersion &&
                      r.value.kind === input.kind &&
                      !r.value.withdrawnAt,
                  )
                )
                  throw new HttpError(
                    409,
                    "You already have this active reaction. Refresh the comment before changing it.",
                  );
                after = page.next;
              } while (after);
              const value: CommentReaction = {
                ...input,
                id: randomUUID(),
                project: slug,
                itemId: id,
                commentId,
                principal: req.principal,
                attribution,
                createdAt: now(),
                version: 1,
              };
              return {
                response: { status: 201, body: value },
                action: `comment.${input.kind}`,
                target: `${id}/${commentId}`,
                after: value,
                writes: [
                  {
                    row: row(pk, `${reactionPrefix}${value.id}`, value),
                    expected: null,
                  },
                  // A conditional no-op prevents an approval racing a comment edit.
                  { row: old, expected: old.version },
                ],
              };
            });
          }
          if (path.length === 8 && method === "DELETE") {
            const reaction = need(
              await this.db.get<CommentReaction>(
                pk,
                `${reactionPrefix}${path[7]}`,
              ),
              "Reaction not found",
            );
            if (reaction.value.principal !== req.principal)
              throw new HttpError(
                403,
                "Only the reacting principal may withdraw a reaction",
              );
            this.expected(req, reaction);
            if (reaction.value.withdrawnAt)
              throw new HttpError(409, "Reaction already withdrawn");
            // Withdrawing one's own prior consent is allowed for any current
            // project member, including a principal demoted to read-only User.
            return this.mutate(req, membership, project, async () => {
              const value = {
                ...reaction.value,
                withdrawnAt: now(),
                version: reaction.version + 1,
              };
              return {
                response: { status: 200, body: value },
                action: "comment.reaction.withdrawn",
                target: `${id}/${commentId}`,
                before: reaction.value,
                after: value,
                writes: [
                  {
                    row: row(pk, reaction.sk, value),
                    expected: reaction.version,
                  },
                ],
              };
            });
          }
          throw new HttpError(405, "Method not allowed");
        }
        if (path[6] === "revisions" && path.length === 7 && method === "GET") {
          const page = await this.page<WorkItemComment>(
            pk,
            revisionPrefix(commentId),
            req,
          );
          return { status: 200, body: page };
        }
        if (path.length !== 6 || method !== "PATCH")
          throw new HttpError(405, "Method not allowed");
        this.requireRole(membership, "Maintainer");
        this.expected(req, old);
        const input = commentPatch.parse(req.body);
        return this.mutate(req, membership, project, async (attribution) => {
          const value: WorkItemComment = {
            ...old.value,
            ...input,
            itemId: id,
            version: old.version + 1,
            updatedAt: now(),
            updatedBy: req.principal,
            editAttribution: attribution,
          };
          const writes: Write[] = [
            { row: row(pk, old.sk, value), expected: old.version },
            {
              row: row(
                pk,
                `${revisionPrefix(commentId)}${String(value.version).padStart(12, "0")}`,
                value,
              ),
              expected: null,
            },
          ];
          return {
            response: { status: 200, body: value },
            writes,
            before: old.value,
            after: value,
            action: "comment.updated",
            target: `${id}/${commentId}`,
          };
        });
      }
      if (path.length !== 5 && !importing)
        throw new HttpError(404, "Not found");
      if (method === "GET")
        return {
          status: 200,
          body: await this.page<WorkItemComment>(pk, prefix, req),
        };
      if (method === "POST") {
        this.requireRole(membership, "Maintainer");
        const parsed = importing
          ? commentImportInput.parse(req.body)
          : commentInput.parse(req.body);
        const { content, parentCommentId, parentCommentVersion } = parsed;
        const input = {
          content,
          ...(parentCommentId === undefined ? {} : { parentCommentId }),
          ...(parentCommentVersion === undefined
            ? {}
            : { parentCommentVersion }),
        };
        return this.mutate(req, membership, project, async (attribution) => {
          let parent: Row<WorkItemComment> | undefined;
          if (input.parentCommentId) {
            const index = need(
              await this.db.get<{ key: string }>(
                pk,
                `COMMENT_ID#${itemKey(slug, id)}#${input.parentCommentId}`,
              ),
              "Parent comment not found on this item",
            );
            parent = need(
              await this.db.get<WorkItemComment>(pk, index.value.key),
            );
            if (
              input.parentCommentVersion &&
              input.parentCommentVersion !== parent.version
            )
              throw new HttpError(
                412,
                "Parent comment changed. Read it before replying.",
              );
          } else if (input.parentCommentVersion)
            throw new HttpError(
              400,
              "Parent comment version requires a parent comment",
            );
          const value: WorkItemComment = {
            ...input,
            ...(parent ? { parentCommentVersion: parent.version } : {}),
            ...(importing
              ? {
                  importedEvidence: {
                    historical: true as const,
                    source: (parsed as any).source,
                    historicalApprovals: (parsed as any).historicalApprovals,
                    importedAt: now(),
                    importedBy: req.principal,
                  },
                }
              : {}),
            id: randomUUID(),
            project: slug,
            itemId: id,
            version: 1,
            createdAt: now(),
            createdBy: req.principal,
            attribution,
          };
          const key = `${prefix}${value.createdAt}#${value.id}`;
          return {
            response: { status: 201, body: value },
            after: value,
            action: importing ? "comment.imported" : "comment.created",
            target: id,
            checks: parent
              ? [{ pk: parent.pk, sk: parent.sk, version: parent.version }]
              : [],
            writes: [
              {
                row: row(pk, key, value),
                expected: null,
              },
              {
                row: {
                  pk,
                  sk: `COMMENT_ID#${itemKey(slug, id)}#${value.id}`,
                  version: 1,
                  value: { key },
                },
                expected: null,
              },
              {
                row: row(pk, `${revisionPrefix(value.id)}000000000001`, value),
                expected: null,
              },
            ],
          };
        });
      }
    }
    if (child === "items" && !action) {
      if (!id && method === "GET")
        return {
          status: 200,
          body: await this.itemPage(pk, req, project),
        };
      if (!id && method === "POST") {
        const input = itemInput.parse(req.body);
        this.requireRole(membership, "Maintainer");
        return this.mutate(req, membership, project, async (attribution) => {
          const checks = await this.validateItem(
            slug,
            input,
            true,
            req.principal,
          );
          const ordinal = input.ordinal ?? project.value.sequence + 1;
          if (ordinal > 999999999999)
            throw new HttpError(409, "Project identifier space exhausted");
          const value: WorkItem = {
            ...input,
            state:
              input.kind === "Task" ? (input.state ?? "Concept") : undefined,
            id: `${slug}-${ordinal}`,
            ordinal,
            project: slug,
            version: 1,
            createdAt: now(),
            updatedAt: now(),
            updatedBy: req.principal,
            attribution,
          };
          return {
            response: { status: 201, body: value, headers: { etag: '"1"' } },
            after: value,
            checks,
            action: "item.created",
            target: value.id,
            writes: [
              { row: row(pk, itemKey(slug, value.id), value), expected: null },
              {
                row: row(pk, `ITEM_REV#${value.id}#000000000001`, value),
                expected: null,
              },
              {
                row: row(pk, "META", {
                  ...project.value,
                  sequence: Math.max(project.value.sequence, ordinal),
                  version: project.version + 1,
                  updatedAt: now(),
                }),
                expected: project.version,
              },
            ],
          };
        });
      }
      if (id) {
        const current = need(
          await this.db.get<WorkItem>(pk, itemKey(slug, id)),
          "Work item not found",
        );
        if (current.value.deletedAt)
          throw new HttpError(404, "Work item not found");
        if (method === "GET")
          return {
            status: 200,
            body: (await this.derivedItems([current.value], req, project))[0],
            headers: { etag: `"${current.version}"` },
          };
        if (method === "PATCH") {
          this.requireRole(membership, "Maintainer");
          this.expected(req, current);
          const patch = itemPatch.parse(req.body);
          return this.mutate(req, membership, project, async (attribution) => {
            const value = {
              ...current.value,
              ...patch,
              version: current.version + 1,
              updatedAt: now(),
              updatedBy: req.principal,
              attribution,
            };
            const checks = await this.validateItem(
              slug,
              value,
              value.assignee !== current.value.assignee,
              req.principal,
              {
                dependencies: patch.dependencies !== undefined,
                relatedTasks: patch.relatedTasks !== undefined,
              },
            );
            return {
              response: {
                status: 200,
                body: value,
                headers: { etag: `"${value.version}"` },
              },
              before: current.value,
              after: value,
              checks,
              action: "item.updated",
              target: id,
              writes: [
                { row: row(pk, current.sk, value), expected: current.version },
                ...(await this.itemRevisionWrites(pk, current.value, value)),
              ],
            };
          });
        }
        if (method === "DELETE") {
          this.requireRole(membership, "Maintainer");
          this.expected(req, current);
          return this.mutate(req, membership, project, async (attribution) => {
            const value = {
              ...current.value,
              deletedAt: now(),
              updatedAt: now(),
              updatedBy: req.principal,
              attribution,
              version: current.version + 1,
            };
            let after: string | undefined;
            do {
              const page = await this.db.query<WorkItem>(
                pk,
                "ITEM#",
                100,
                after,
              );
              if (
                page.rows.some(
                  (r) => !r.value.deletedAt && r.value.parentId === id,
                )
              )
                throw new HttpError(
                  409,
                  "Delete child items before deleting this item",
                );
              after = page.next;
            } while (after);
            return {
              response: { status: 204, body: null },
              action: "item.deleted",
              target: id,
              before: current.value,
              after: value,
              writes: [
                { row: row(pk, current.sk, value), expected: current.version },
                ...(await this.itemRevisionWrites(pk, current.value, value)),
              ],
            };
          });
        }
      }
    }
    if (child === "docs" && id && roles.includes(id as Role)) {
      const tree = id as Role;
      if (method !== "GET") this.requireRole(membership, "Maintainer");
      const documentId = action;
      if (!documentId && method === "GET")
        return {
          status: 200,
          body: await this.page<Document>(pk, `DOC#${tree}#`, req),
        };
      if (!documentId && method === "POST") {
        const input = docInput.parse(req.body);
        return this.mutate(req, membership, project, async (attribution) => {
          if (input.parentId)
            need(
              await this.db.get(pk, docKey(tree, input.parentId)),
              "Parent document not found in this tree",
            );
          const uuid = randomUUID();
          const objectKey = `${slug}/${tree}/${uuid}/${randomUUID()}.md`;
          await this.blobs.put(objectKey, input.content);
          const value: Document = {
            id: uuid,
            project: slug,
            tree,
            parentId: input.parentId,
            title: input.title,
            public: input.public,
            objectKey,
            version: 1,
            createdAt: now(),
            updatedAt: now(),
            updatedBy: req.principal,
            attribution,
          };
          return {
            response: { status: 201, body: value, headers: { etag: '"1"' } },
            after: value,
            action: "document.created",
            target: uuid,
            writes: [
              { row: row(pk, docKey(tree, uuid), value), expected: null },
              {
                row: row(`DOCUMENT#${uuid}`, "LOCATION", {
                  project: slug,
                  tree,
                  version: 1,
                }),
                expected: null,
              },
              {
                row: row(pk, `REV#${tree}#${uuid}#000000000001`, value),
                expected: null,
              },
            ],
          };
        });
      }
      if (documentId) {
        const current = need(
          await this.db.get<Document>(pk, docKey(tree, documentId)),
          "Document not found",
        );
        if (!revision && method === "DELETE") {
          this.expected(req, current);
          return this.mutate(req, membership, project, async () => {
            let after: string | undefined;
            do {
              const page = await this.db.query<Document>(
                pk,
                `DOC#${tree}#`,
                100,
                after,
              );
              if (page.rows.some((r) => r.value.parentId === documentId))
                throw new HttpError(
                  409,
                  "Delete child pages before deleting this page",
                );
              after = page.next;
            } while (after);
            const location = need(
              await this.db.get(`DOCUMENT#${documentId}`, "LOCATION"),
            );
            return {
              response: { status: 204, body: undefined },
              before: current.value,
              action: "document.deleted",
              target: documentId,
              writes: [
                { row: current, expected: current.version, remove: true },
                { row: location, expected: location.version, remove: true },
              ],
            };
          });
        }
        if (method === "GET" && revision === "compare" && path.length === 6) {
          const numbers = [req.query?.from, req.query?.to];
          if (numbers.some((n) => !n || !/^[1-9]\d{0,11}$/.test(n)))
            throw new HttpError(
              400,
              "from and to must be positive revision numbers",
            );
          const [from, to] = await Promise.all(
            numbers.map(async (n) => {
              const record = need(
                await this.db.get<Document>(
                  pk,
                  `REV#${tree}#${documentId}#${n!.padStart(12, "0")}`,
                ),
                "Revision not found",
              );
              return {
                ...record.value,
                content: await this.blobs.get(record.value.objectKey),
              };
            }),
          );
          const { content: before, ...fromMetadata } = from;
          const { content: after, ...toMetadata } = to;
          return {
            status: 200,
            body: {
              from: fromMetadata,
              to: toMetadata,
              title: compareText(from.title, to.title),
              content: compareText(before, after),
            },
          };
        }
        if (method === "GET" && revision === "revisions") {
          if (!path[6])
            return {
              status: 200,
              body: await this.page<Document>(
                pk,
                `REV#${tree}#${documentId}#`,
                req,
              ),
            };
          if (!/^[1-9]\d{0,11}$/.test(path[6]))
            throw new HttpError(400, "Invalid revision");
          const old = need(
            await this.db.get<Document>(
              pk,
              `REV#${tree}#${documentId}#${path[6].padStart(12, "0")}`,
            ),
          );
          return {
            status: 200,
            body: {
              ...old.value,
              content: await this.blobs.get(old.value.objectKey),
            },
          };
        }
        if (!revision && method === "GET")
          return {
            status: 200,
            body: {
              ...current.value,
              content: await this.blobs.get(current.value.objectKey),
            },
            headers: { etag: `"${current.version}"` },
          };
        if (!revision && method === "PATCH") {
          this.expected(req, current);
          const patch = docPatch.parse(req.body);
          return this.mutate(req, membership, project, async (attribution) => {
            const objectKey =
              patch.content === undefined
                ? current.value.objectKey
                : `${slug}/${tree}/${documentId}/${randomUUID()}.md`;
            if (patch.content !== undefined)
              await this.blobs.put(objectKey, patch.content);
            const value: Document = {
              ...current.value,
              title: patch.title ?? current.value.title,
              public: patch.public ?? current.value.public,
              objectKey,
              version: current.version + 1,
              updatedAt: now(),
              updatedBy: req.principal,
              attribution,
            };
            return {
              response: {
                status: 200,
                body: value,
                headers: { etag: `"${value.version}"` },
              },
              before: current.value,
              after: value,
              action: "document.updated",
              target: documentId,
              writes: [
                { row: row(pk, current.sk, value), expected: current.version },
                {
                  row: row(
                    pk,
                    `REV#${tree}#${documentId}#${String(value.version).padStart(12, "0")}`,
                    value,
                  ),
                  expected: null,
                },
              ],
            };
          });
        }
      }
    }
    if (child === "audit" && !id && method === "GET") {
      this.requireRole(membership, "Administrator");
      return { status: 200, body: await this.page(pk, "AUDIT#", req) };
    }
    throw new HttpError(404, "Not found");
  }
  async locateDocument(reference: string) {
    const parsed = need(
      parseDocumentReference(reference),
      "Document not found",
    );
    const location = need(
      await this.db.get<{ project: string; tree: Role }>(
        `DOCUMENT#${parsed.id}`,
        "LOCATION",
      ),
      "Document not found",
    );
    if (location.value.tree !== parsed.tree)
      throw new HttpError(404, "Document not found");
    return { ...parsed, project: location.value.project };
  }
  async readPublicDocument(reference: string): Promise<Response> {
    const location = await this.locateDocument(reference);
    const pk = projectKey(location.project);
    const current = need(
      await this.db.get<Document>(pk, docKey(location.tree, location.id)),
      "Document not found",
    );
    const project = await this.db.get<Project>(pk, "META");
    if (current.value.public !== true || !project || project.value.deletedAt)
      throw new HttpError(404, "Document not found");
    const { id, tree, title, updatedAt, objectKey } = current.value;
    return {
      status: 200,
      headers: {
        "cache-control": "no-store",
        "x-robots-tag": "noindex, nofollow",
      },
      // Public readers get the current page only: no storage keys, authors, history or project navigation.
      body: {
        id,
        tree,
        title,
        updatedAt,
        public: true,
        content: await this.blobs.get(objectKey),
      },
    };
  }
  async itemPage(pk: string, req: Request, project: Row<Project>) {
    const label = labelSchema.optional().parse(req.query?.label)?.toLowerCase();
    const result = await this.page<WorkItem>(pk, "ITEM#", req);
    return {
      ...result,
      items: await this.derivedItems(
        result.items.filter(
          (item) =>
            !item.deletedAt &&
            (!label ||
              item.labels?.some((value) => value.toLowerCase() === label)),
        ),
        req,
        project,
      ),
    };
  }
  // Aggregate from a complete, current project snapshot, not just this list page.
  // META changes on every mutation; checking the original lock after all reads
  // rejects torn snapshots, concurrent moves/deletions and membership ABA races.
  async derivedItems(items: WorkItem[], req: Request, project: Row<Project>) {
    let all: WorkItem[] = [];
    if (items.some((item) => item.kind !== "Task")) {
      let after: string | undefined;
      do {
        const page = await this.db.query<WorkItem>(
          project.pk,
          "ITEM#",
          100,
          after,
        );
        all.push(
          ...page.rows.map((r) => r.value).filter((item) => !item.deletedAt),
        );
        after = page.next;
      } while (after);
    }
    const children = new Map<string, WorkItem[]>();
    for (const item of all) {
      if (item.parentId)
        children.set(item.parentId, [
          ...(children.get(item.parentId) ?? []),
          item,
        ]);
    }
    const state = (item: WorkItem): WorkItem["state"] => {
      const tasks =
        item.kind === "Epic"
          ? (children.get(item.id) ?? []).filter(
              (child) => child.kind === "Task",
            )
          : (children.get(item.id) ?? [])
              .filter((child) => child.kind === "Epic")
              .flatMap((epic) =>
                (children.get(epic.id) ?? []).filter(
                  (child) => child.kind === "Task",
                ),
              );
      // An empty container is Concept, never vacuously Done.
      if (tasks.length === 0 || tasks.every((task) => task.state === "Concept"))
        return "Concept";
      if (tasks.every((task) => task.state === "Done")) return "Done";
      return "Implement";
    };
    await this.membership(req.principal, project.value.slug);
    const current = await this.db.get<Project>(project.pk, "META");
    if (!current || current.value.deletedAt)
      throw new HttpError(404, "Project not found");
    if (current.version !== project.version)
      throw new HttpError(
        409,
        "Project changed while reading hierarchy. Retry the read.",
      );
    return items.map((item) =>
      item.kind === "Task" ? item : { ...item, state: state(item) },
    );
  }
  async itemRevisionWrites(
    pk: string,
    before: WorkItem,
    after: WorkItem,
  ): Promise<Write[]> {
    const key = (v: number) =>
      `ITEM_REV#${before.id}#${String(v).padStart(12, "0")}`;
    const writes: Write[] = [
      { row: row(pk, key(after.version), after), expected: null },
    ];
    // Backfill the last known pre-upgrade snapshot, never invent older history.
    if (!(await this.db.get(pk, key(before.version))))
      writes.push({
        row: row(pk, key(before.version), before),
        expected: null,
      });
    return writes;
  }
  async validateTaskLinks(
    value: Partial<WorkItem>,
    principal: string,
    fields = { dependencies: true, relatedTasks: true },
  ) {
    const checks = new Map<string, Check>();
    const load = async (id: string) => {
      const slug = id.split("-")[0];
      const member = await this.membership(principal, slug);
      const project = need(
        await this.db.get<Project>(projectKey(slug), "META"),
      );
      if (project.value.deletedAt)
        throw new HttpError(404, "Linked project not found");
      // Retain the first observed version: overwriting it could hide a graph
      // mutation between reads of two linked tasks in the same remote project.
      if (!checks.has(member.pk + member.sk))
        checks.set(member.pk + member.sk, {
          pk: member.pk,
          sk: member.sk,
          version: member.version,
        });
      if (!checks.has(project.pk + project.sk))
        checks.set(project.pk + project.sk, {
          pk: project.pk,
          sk: project.sk,
          version: project.version,
        });
      if (checks.size > 70)
        throw new HttpError(400, "Too many linked projects");
      const target = need(
        await this.db.get<WorkItem>(projectKey(slug), itemKey(slug, id)),
        "Linked work item not found",
      );
      if (target.value.deletedAt)
        throw new HttpError(
          400,
          "Relationships must reference active work items",
        );
      return target.value;
    };
    for (const id of new Set([
      ...(fields.dependencies ? (value.dependencies ?? []) : []),
      ...(fields.relatedTasks ? (value.relatedTasks ?? []) : []),
    ])) {
      if (id === value.id)
        throw new HttpError(400, "A work item cannot link to itself");
      await load(id);
    }
    // Reject dependency cycles; related links deliberately carry no scheduling semantics.
    const visited = new Set<string>();
    const visit = async (id: string): Promise<void> => {
      if (id === value.id) throw new HttpError(400, "Dependency cycle");
      if (visited.has(id)) return;
      if (visited.size >= 500)
        throw new HttpError(
          400,
          "Dependency graph too large to validate safely",
        );
      visited.add(id);
      const item = await load(id);
      for (const dependency of item.dependencies ?? []) await visit(dependency);
    };
    if (fields.dependencies)
      for (const id of value.dependencies ?? []) await visit(id);
    return [...checks.values()];
  }
  async validateItem(
    slug: string,
    value: Pick<WorkItem, "kind" | "parentId" | "state" | "assignee"> &
      Partial<WorkItem>,
    validateAssignee = true,
    principal?: string,
    linkFields = { dependencies: true, relatedTasks: true },
  ) {
    if (value.kind !== "Task" && value.dueDate)
      throw new HttpError(400, "Only tasks have due dates");
    const checks = principal
      ? await this.validateTaskLinks(value, principal, linkFields)
      : [];
    if (value.kind !== "Task" && value.state !== undefined)
      throw new HttpError(400, "Only tasks have a workflow state");
    if (value.kind === "Initiative") {
      if (value.parentId)
        throw new HttpError(400, "Initiatives cannot have a parent");
    } else {
      if (!value.parentId)
        throw new HttpError(400, `${value.kind} requires a parent`);
      const parent = need(
        await this.db.get<WorkItem>(
          projectKey(slug),
          itemKey(slug, value.parentId),
        ),
        "Parent not found",
      );
      if (parent.value.deletedAt) throw new HttpError(400, "Parent is deleted");
      if (parent.value.kind !== (value.kind === "Task" ? "Epic" : "Initiative"))
        throw new HttpError(400, "Invalid parent type");
    }
    if (validateAssignee && value.assignee) {
      const key = memberKey(value.assignee, slug);
      if (!(await this.db.get(key.pk, key.sk)))
        throw new HttpError(400, "Assignee must be a project member");
    }
    return checks;
  }
}
