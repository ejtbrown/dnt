import { socialAction, socialState } from "../shared/social-account.js";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import {
  botKey,
  botRegistry,
  managedBotPrincipal,
  type Bot,
} from "../bots/model.js";
import type { Membership, Project } from "../shared/model.js";
import {
  secretIdSchema,
  secretCatalogInput,
  secretCatalogPatch,
  secretFieldsInput,
  secretGrantInput,
  useInput,
  useResultSchemas,
  vaultMetadataSchema,
  vaultReadSchema,
  type SecretGrant,
  type SecretCatalog,
  type SecretBot,
  type VaultSecretUse,
  type ReelSource,
} from "../shared/secrets.js";
import {
  Conflict,
  type Check,
  type Row,
  type Store,
  type Write,
} from "./store.js";
import type { Request, Response } from "./service.js";
import {
  VaultBridgeError,
  type VaultActor,
  type VaultBridge,
  type VaultRequest,
  type VaultOperation,
} from "./vault-bridge.js";

/** Deliberately isolated from Service.mutate: it hashes POST bodies, persists
 * idempotency responses and records before/after snapshots. None of those
 * mechanisms may receive secret material. */
export class SecretError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}
const oauthId = /^oauth-[a-f0-9]{64}$/;
type Enrollment = {principal:string; label:string; epoch:string};
const enrollmentKey = (id:string) => "SECRET_AGENT#"+id;
type StoredGrant = SecretGrant & { botId: string; membershipEpoch: string };
type Catalog = Omit<SecretCatalog, "grants"> & { grants: StoredGrant[] };
const catalogKey = (id: string) => `SECRET#${id}`;
const epoch = (membership: Membership) =>
  membership.secretAccessEpoch ?? "legacy";
const parsed = <T>(schema: z.ZodType<T>, input: unknown): T => {
  const p = schema.safeParse(input);
  if (!p.success) throw new SecretError(400, "Invalid secret request");
  return p.data;
};
const wire = <T>(schema: z.ZodType<T>, input: unknown): T => {
  const p = schema.safeParse(input);
  if (!p.success) throw new SecretError(502, "Invalid Vault response");
  return p.data;
};
const safe = (body: unknown, status = 200, version?: number): Response => ({
  status,
  body,
  privateResponse: true,
  headers: {
    "cache-control": "no-store",
    ...(version === undefined ? {} : { etag: `"${version}"` }),
  },
});
const expected = (req: Request, min = 0) => {
  const match = /^"(0|[1-9]\d{0,15})"$/.exec(req.headers["if-match"] ?? "");
  if (!match)
    throw new SecretError(428, "If-Match is required; load the latest version");
  const v = Number(match[1]);
  if (!Number.isSafeInteger(v) || v < min)
    throw new SecretError(400, "Invalid version");
  return v;
};
const check = (row: Row<any>): Check => ({
  pk: row.pk,
  sk: row.sk,
  version: row.version,
});

type FileDownload = ReelSource & {
  fileId: string;
  versionId: string;
  filename: string;
  contentType: string;
};
type FileMint = (
  project: Row<Project>,
  membership: Row<Membership>,
  bot: Row<Bot> | undefined,
  fileId: string,
  versionId: string,
  expiresInSeconds?: 300 | 900,
) => Promise<FileDownload>;

export class ProjectSecrets {
  constructor(
    readonly db: Store,
    readonly bridge: VaultBridge | undefined,
    readonly fileMint?: FileMint,
  ) {}

  async handle(
    req: Request,
    project: Row<Project>,
    membership: Row<Membership>,
    bot: Row<Bot> | undefined,
    parts: string[],
  ): Promise<Response> {
    // Only the normal Cognito browser session can manage credentials. MCP,
    // CLI, scheduler and unmanaged IAM identities never acquire human rights.
    const humanAdmin =
      req.path.startsWith("/api/v1/") &&
      req.origin === "web" &&
      req.principal.startsWith("cognito:") &&
      membership.value.role === "Administrator" &&
      !bot;
    const enrolledBot =
      !!bot &&
      req.path.startsWith("/agent/v1/") &&
      req.origin === "agent" &&
      bot.value.status === "ready" &&
      req.principal === `iam:${bot.value.roleArn}`;
    const oauth = req.origin==="mcp" && req.path.startsWith("/api/v1/") &&
      req.principal.startsWith("cognito:") && !bot && req.secretAgent && oauthId.test(req.secretAgent) ? req.secretAgent : undefined;
    if (!humanAdmin && !enrolledBot && !oauth)
      throw new SecretError(403, "Secret permission required");
    // A production install with no authenticated bridge must not pretend to be online.
    if (!this.bridge)
      throw new SecretError(503, "Project Vault integration is not configured");
    if (project.value.deletedAt)
      throw new SecretError(404, "Project not found");

    try {
      return await this.route(
        req,
        project,
        membership,
        enrolledBot ? bot : undefined,
        humanAdmin,
        parts, oauth,
      );
    } catch (error) {
      // Do not let the generic service transaction retry an external Vault write.
      if (error instanceof Conflict)
        throw new SecretError(
          409,
          "Authorization or record changed. Reload before retrying.",
        );
      if (error instanceof SecretError) throw error;
      // Never return/log provider error text. It may contain credential material.
      if (error instanceof VaultBridgeError) {
        if (error.code === "conflict")
          throw new SecretError(
            409,
            "Vault version changed. Inspect metadata before retrying.",
          );
        if (error.code === "not_found")
          throw new SecretError(404, "Secret unavailable");
        if (error.code === "denied")
          throw new SecretError(403, "Secret permission required");
        throw new SecretError(
          503,
          "Vault is unavailable. Check metadata before repeating a write.",
        );
      }
      throw new SecretError(
        503,
        "Vault operation unavailable. Check metadata before repeating a write.",
      );
    }
  }

  private async route(
    req: Request,
    project: Row<Project>,
    membership: Row<Membership>,
    bot: Row<Bot> | undefined,
    humanAdmin: boolean,
    parts: string[], oauth?:string,
  ) {
    const slug = project.value.slug;
    const [id, action, botId, extra] = parts;
    if (extra) throw new SecretError(404, "Secret route not found");
    const actor: VaultActor = {
      principal: oauth ?? req.principal,
      kind: bot || oauth ? "bot" : "user",
      project: slug,
      role:
        membership.value.role === "Administrator"
          ? "Admin"
          : membership.value.role,
    };
    const checks = [
      check(project),
      check(membership),
      ...(bot ? [check(bot)] : []),
    ];
    const requireAdmin = () => {
      if (!humanAdmin)
        throw new SecretError(403, "Project human administrator required");
    };
    const audit = (
      operation: string,
      secretId?: string,
      targetBot?: string,
    ): Write => {
      const at = new Date().toISOString();
      return {
        row: {
          pk: project.pk,
          sk: `SECRET_AUDIT#${at}#${randomUUID()}`,
          version: 1,
          value: {
            at,
            operation,
            principal: req.principal,
            ...(oauth ? {agent:oauth}:{}),
            ...(secretId ? { secretId } : {}),
            ...(targetBot ? { botId: targetBot } : {}),
          },
        },
        expected: null,
      };
    };
    const request = async (
      operation: VaultOperation,
      otherChecks: Check[] = [],
      grant?: SecretGrant,
      requestId = randomUUID(),
    ) => {
      // Authorization is linearized here. An already-authorized operation may
      // finish during revocation, but subsequent requests observe the new grant.
      await this.db.commit(
        [
          audit(
            `authorize.${operation.operation}`,
            "secretId" in operation ? String(operation.secretId) : undefined,
          ),
        ],
        [...checks, ...otherChecks],
      );
      const payload = {
        ...operation,
        project: slug,
        actor,
        requestId,
        ...(grant ? { grant } : {}),
      } as VaultRequest;
      return await this.bridge!.request(payload);
    };

    if (oauth) {
      const sk=enrollmentKey(oauth);
      const enrolled=await this.db.get<Enrollment>(project.pk,sk);
      const current=enrolled && enrolled.value.principal===req.principal && enrolled.value.epoch===epoch(membership.value);
      if (id==="enroll" && !action && req.method==="POST") {
        const {label}=parsed(z.strictObject({label:z.string().regex(/^[A-Za-z0-9 ._-]{1,40}$/)}),req.body);
        if(current && enrolled.value.label!==label) throw new SecretError(409,"Login already registered with a different label");
        if(!current) await this.db.commit([{row:{pk:project.pk,sk,version:(enrolled?.version??0)+1,value:{principal:req.principal,label,epoch:epoch(membership.value)}},expected:enrolled?.version??null},audit("agent.enroll")],checks);
        return safe({id:oauth,label});
      }
      if(!current)throw new SecretError(403,"Enroll this login first");
      checks.push(check(enrolled));
      if(id==="granted" && !action && req.method==="GET"){
        const cursor=req.query?.cursor;
        if(cursor && !/^SECRET#[a-f0-9-]{36}$/.test(cursor))throw new SecretError(400,"Invalid cursor");
        const page=await this.db.query<Catalog>(project.pk,"SECRET#",50,cursor);
        return safe({items:page.rows.flatMap(({value:v})=>!v.deletionPending && v.project===slug &&
          v.grants.some(g=>g.botId===oauth && g.membershipEpoch===epoch(membership.value))?[{id:v.id,name:v.name}]:[]),nextCursor:page.next});
      }
    }
    if (!id && req.method === "GET") {
      requireAdmin();
      const limit = Number(req.query?.limit ?? "50");
      const cursor = req.query?.cursor;
      if (
        !Number.isInteger(limit) ||
        limit < 1 ||
        limit > 100 ||
        (cursor && !/^SECRET#[0-9a-f-]{36}$/.test(cursor))
      )
        throw new SecretError(400, "Invalid pagination");
      const result = await this.db.query<Catalog>(
        project.pk,
        "SECRET#",
        limit,
        cursor,
      );
      return safe({
        items: await Promise.all(
          result.rows.map((row) => this.present(row.value)),
        ),
        nextCursor: result.next,
        synthetic: this.bridge!.synthetic === true,
      });
    }
    if (id === "bots" && !action && req.method === "GET") {
      requireAdmin();
      const result: SecretBot[] = [];
      let after: string | undefined;
      do {
        const page = await this.db.query<Membership>(
          project.pk,
          "MEMBER#",
          100,
          after,
        );
        for (const row of page.rows) {
          const id = managedBotPrincipal(row.value.principal);
          if (!id) continue;
          const bot = await this.db.get<Bot>(botRegistry, botKey(id));
          if (
            bot?.value.status === "ready" &&
            row.value.principal === `iam:${bot.value.roleArn}`
          )
            result.push({ id, name: bot.value.name });
        }
        after = page.next;
      } while (after);
      do {
        const page=await this.db.query<Enrollment>(project.pk,"SECRET_AGENT#",100,after);
        for(const row of page.rows){
          const id=row.sk.slice("SECRET_AGENT#".length);
          if(oauthId.test(id) && await this.enrollmentMember(project.pk,row.value))
            result.push({id,name:"OAuth · "+row.value.label+" · "+row.value.principal+" · "+id});
        }
        after=page.next;
      }while(after);
      return safe({ items: result });
    }
    if (id === "provision" && !action && req.method === "POST") {
      requireAdmin();
      const result = await request({ operation: "provision" });
      return safe(wire(z.strictObject({ ok: z.literal(true) }), result));
    }
    if (!id && req.method === "POST") {
      requireAdmin();
      const input = parsed(secretCatalogInput, req.body);
      const sk = catalogKey(input.id);
      const existing = await this.db.get<Catalog>(project.pk, sk);
      if (existing) {
        if (
          existing.value.name !== input.name ||
          existing.value.description !== input.description
        )
          throw new SecretError(409, "Secret identifier already exists");
        return safe(await this.present(existing.value), 200, existing.version);
      }
      if (await this.db.get(project.pk, `SECRET_ID#${input.id}`))
        throw new SecretError(409, "Secret identifier has been retired");
      // No write of the credential yet. A separate CAS operation can be
      // safely retried after a metadata-only creation or mount failure.
      wire(
        z.strictObject({ ok: z.literal(true) }),
        await request({ operation: "provision" }),
      );
      const at = new Date().toISOString();
      const value: Catalog = {
        ...input,
        project: slug,
        version: 1,
        createdAt: at,
        updatedAt: at,
        grants: [],
      };
      await this.db.commit(
        [
          {
            row: { pk: project.pk, sk, version: value.version, value },
            expected: null,
          },
          {
            row: {
              pk: project.pk,
              sk: `SECRET_ID#${input.id}`,
              version: 1,
              value: {},
            },
            expected: null,
          },
          audit("catalog.created", value.id),
        ],
        checks,
      );
      return safe(await this.present(value), 201, value.version);
    }
    if (!id) throw new SecretError(405, "Unsupported secret operation");
    parsed(secretIdSchema, id);
    const secret = await this.db.get<Catalog>(project.pk, catalogKey(id));
    if (!secret || secret.value.project !== slug)
      throw new SecretError(404, "Secret not found");
    const hardDelete = !action && !botId && req.method === "DELETE";
    const checkDeletion =
      action === "deletion-options" && !botId && req.method === "GET";
    if (
      secret.value.deletionPending &&
      !(
        humanAdmin &&
        (hardDelete || checkDeletion || (!action && req.method === "GET"))
      )
    )
      throw new SecretError(409, "Permanent deletion is pending");
    if (action === "social-account" && !botId && req.method === "POST") {
      requireAdmin();
      const args = parsed(socialAction, req.body);
      try {
        return safe(wire(socialState, await request({operation:"social.account", secretId:id, args}, [check(secret)])));
      } catch (error) {
        if (error instanceof VaultBridgeError) {
          if (error.code === "conflict") throw new SecretError(409, "Connection changed. Reload the connection and verify again.");
          if (error.code === "denied" || error.code === "not_found") throw new SecretError(422, "Account verification failed. Check the login method, token field, Page access and account ID.");
          throw new SecretError(503, "The publishing broker could not complete this request. Check connection status before retrying.");
        }
        throw error;
      }
    }
    if (hardDelete || checkDeletion) {
      requireAdmin();
      const ok = z.strictObject({ ok: z.literal(true) });
      if (checkDeletion) {
        wire(
          ok,
          await request({ operation: "hard_delete_ready", secretId: id }, [
            check(secret),
          ]),
        );
        return safe({ hardDelete: true });
      }
      if (expected(req, 1) !== secret.version)
        throw new SecretError(
          412,
          "Catalog version changed. Reopen the dialog.",
        );
      let pending = secret;
      if (!secret.value.deletionPending) {
        wire(
          ok,
          await request({ operation: "hard_delete_ready", secretId: id }, [
            check(secret),
          ]),
        );
        const version = secret.version + 1;
        pending = {
          ...secret,
          version,
          value: { ...secret.value, version, deletionPending: true },
        };
        await this.db.commit(
          [
            { row: pending, expected: secret.version },
            audit("catalog.deletion_started", id),
          ],
          checks,
        );
      }
      // Keep the catalog locked until the worker acknowledges the idempotent purge.
      wire(
        ok,
        await request({ operation: "hard_delete", secretId: id }, [
          check(pending),
        ]),
      );
      const identity = await this.db.get(project.pk, `SECRET_ID#${id}`);
      await this.db.commit(
        [
          { row: pending, expected: pending.version, remove: true },
          ...(!identity
            ? [
                {
                  row: {
                    pk: project.pk,
                    sk: `SECRET_ID#${id}`,
                    version: 1,
                    value: {},
                  },
                  expected: null,
                },
              ]
            : []),
          audit("catalog.deleted", id),
        ],
        checks,
      );
      return safe({ ok: true });
    }
    const grant = bot || oauth
      ? secret.value.grants.find(
          (g) =>
            g.botId === (oauth ?? bot?.value.id) &&
            g.membershipEpoch === epoch(membership.value),
        )
      : undefined;
    const permission =
      grant &&
      ((grant.read && grant.modelReadable) ||
        grant.write ||
        (grant.use && grant.allowedOperations.length));
    if ((bot || oauth) && !permission)
      throw new SecretError(403, "Secret permission required");
    const trustedGrant = grant
      ? {
          read: grant.read,
          write: grant.write,
          use: grant.use,
          modelReadable: grant.modelReadable,
          allowedOperations: grant.allowedOperations,
        }
      : undefined;
    const secretChecks = [check(secret)];

    if (!action && !botId && req.method === "GET") {
      // Bot metadata must not disclose policy grants or other bot identities.
      const vault = wire(
        vaultMetadataSchema,
        await request(
          { operation: "metadata", secretId: id },
          secretChecks,
          trustedGrant,
        ),
      );
      return safe(
        {
          ...(humanAdmin
            ? await this.present(secret.value)
            : {
                id,
                project: slug,
                name: secret.value.name,
                description: secret.value.description,
                version: secret.version,
              }),
          vault,
        },
        200,
        secret.version,
      );
    }
    if (!action && !botId && req.method === "PATCH") {
      requireAdmin();
      const version = expected(req, 1);
      if (version !== secret.version)
        throw new SecretError(412, "Catalog version changed");
      const input = parsed(secretCatalogPatch, req.body);
      const value = {
        ...secret.value,
        ...input,
        version: version + 1,
        updatedAt: new Date().toISOString(),
      };
      await this.db.commit(
        [
          {
            row: { ...secret, version: value.version, value },
            expected: version,
          },
          audit("catalog.updated", id),
        ],
        checks,
      );
      return safe(await this.present(value), 200, value.version);
    }
    if (action === "grants" && botId && req.method === "PUT") {
      requireAdmin();
      if(!oauthId.test(botId))parsed(secretIdSchema, botId);
      const version = expected(req, 1);
      if (version !== secret.version)
        throw new SecretError(412, "Catalog version changed");
      const permissions = parsed(secretGrantInput, req.body);
      const agent=oauthId.test(botId)?await this.db.get<Enrollment>(project.pk,enrollmentKey(botId)):undefined;
      const target = agent?undefined:await this.db.get<Bot>(botRegistry, botKey(botId));
      const member = agent?await this.enrollmentMember(project.pk,agent.value):
        target &&
        (await this.db.get<Membership>(
          `PRINCIPAL#iam:${target.value.roleArn}`,
          project.pk,
        ));
      const active = agent?!!member:
        target?.value.status === "ready" &&
        member &&
        member.value.project === slug &&
        member.value.principal === `iam:${target.value.roleArn}` &&
        managedBotPrincipal(member.value.principal) === botId;
      const remove =
        !permissions.read && !permissions.write && !permissions.use;
      if (!remove && !active)
        throw new SecretError(
          403,
          "Choose an enrolled bot belonging to this project",
        );
      const grants = secret.value.grants.filter((g) => g.botId !== botId);
      if (!remove)
        grants.push({
          ...permissions,
          botId,
          membershipEpoch: epoch(member!.value),
        });
      if (grants.length > 64)
        throw new SecretError(400, "Too many grants for this secret");
      const value = {
        ...secret.value,
        grants,
        version: version + 1,
        updatedAt: new Date().toISOString(),
      };
      await this.db.commit(
        [
          {
            row: { ...secret, version: value.version, value },
            expected: version,
          },
          audit(remove ? "grant.revoked" : "grant.updated", id, botId),
        ],
        [...checks, ...(!remove ? [check((agent??target)!), ...(member?.pk===membership.pk && member.sk===membership.sk?[]:[check(member!)])] : [])],
      );
      return safe(await this.present(value), 200, value.version);
    }
    if (action === "value" && !botId && req.method === "PUT") {
      if (!humanAdmin && !grant?.write)
        throw new SecretError(403, "Secret write permission required");
      const input = parsed(secretFieldsInput, req.body);
      const metadata = wire(
        vaultMetadataSchema,
        await request(
          {
            operation: "put",
            secretId: id,
            fields: input.fields,
            expectedVersion: expected(req),
          },
          secretChecks,
          trustedGrant,
        ),
      );
      return safe(metadata, 200, metadata.version);
    }
    if (action === "value" && botId === "reveal" && req.method === "POST") {
      if (!humanAdmin && !(grant?.read && grant.modelReadable))
        throw new SecretError(403, "Direct secret read permission required");
      return safe(
        wire(
          vaultReadSchema,
          await request(
            { operation: "get", secretId: id },
            secretChecks,
            trustedGrant,
          ),
        ),
      );
    }
    if (action === "value" && !botId && req.method === "DELETE") {
      requireAdmin();
      const metadata = wire(
        vaultMetadataSchema,
        await request(
          {
            operation: "soft_delete",
            secretId: id,
            expectedVersion: expected(req, 1),
          },
          secretChecks,
        ),
      );
      return safe(metadata, 200, metadata.version);
    }
    if (action === "use" && !botId && req.method === "POST") {
      if ((!bot && !oauth) || !grant?.use)
        throw new SecretError(
          403,
          "Tool-only secret use requires an enrolled bot grant",
        );
      const args = parsed(useInput, req.body);
      if (!grant.allowedOperations.includes(args.operation))
        throw new SecretError(
          403,
          "Operation is not permitted by this secret grant",
        );
      // Reject any extra upstream fields, strings or payloads; only typed
      // operation output may become model-visible. Broker also enforces and
      // strips credentials. Never forward an arbitrary provider response.
      let brokerArgs: VaultSecretUse;
      if (
        args.operation === "instagram.publish_reel" ||
        args.operation === "facebook.publish_reel"
      ) {
        if (!this.fileMint)
          throw new SecretError(503, "Project Files integration unavailable");
        const { fileId, versionId, caption } = args.parameters;
        // Use the original enrolled bot and current role, not the Vault
        // worker or a privileged service identity. Never expose this URL to
        // the caller, and do not let the caller control source metadata.
        let file: FileDownload;
        try {
          file = await this.fileMint(
            project,
            membership,
            bot,
            fileId,
            versionId,
            900,
          );
        } catch (e) {
          const status = (e as { status?: number })?.status;
          throw new SecretError(
            status === 403 || status === 404 ? status : 503,
            "Project media unavailable",
          );
        }
        if (
          file.fileId !== fileId ||
          file.versionId !== versionId ||
          file.contentType !== "video/mp4" ||
          !/\.mp4$/i.test(file.filename) ||
          !Number.isSafeInteger(file.size) ||
          file.size < 24 ||
          file.size > 512 * 1024 * 1024 ||
          !/^[0-9a-f]{64}$/.test(file.sha256)
        )
          throw new SecretError(
            400,
            "Reel requires a verified MP4 file version",
          );
        const { size, sha256, downloadUrl, expiresAt } = file;
        brokerArgs = {
          operation: args.operation,
          parameters: {
            fileId,
            versionId,
            caption,
            source: { size, sha256, downloadUrl, expiresAt },
          },
        };
      } else brokerArgs = args;
      const requestId = randomUUID();
      let raw: unknown;
      try {
        raw = await request(
          { operation: "use", secretId: id, args: brokerArgs },
          secretChecks,
          trustedGrant,
          requestId,
        );
      } catch (error) {
        if (
          args.operation === "instagram.publish" &&
          error instanceof VaultBridgeError &&
          error.code === "indeterminate"
        ) {
          const publicationId =
            "publicationId" in args.parameters
              ? args.parameters.publicationId
              : requestId;
          throw new SecretError(
            503,
            `Instagram publication outcome is uncertain (publication ID ${publicationId}). Do not start another publication or automatically retry; reconcile the existing publication first.`,
          );
        }
        throw error;
      }
      const resultSchema = z.strictObject({
        result: useResultSchemas[args.operation],
      });
      const decoded = wire(resultSchema, raw);
      if (
        args.operation === "instagram.publish" &&
        "publicationId" in decoded.result
      ) {
        const expected =
          "publicationId" in args.parameters
            ? args.parameters.publicationId
            : requestId;
        if (decoded.result.publicationId !== expected)
          throw new SecretError(502, "Invalid Vault publication response");
      }
      return safe(decoded);
    }
    throw new SecretError(405, "Unsupported secret operation");
  }

  private async enrollmentMember(pk:string,enrollment:Enrollment){
    const m=await this.db.get<Membership>("PRINCIPAL#"+enrollment.principal,pk);
    return m && m.value.principal===enrollment.principal && epoch(m.value)===enrollment.epoch ? m:undefined;
  }

  private async present(value: Catalog): Promise<SecretCatalog> {
    const grants = await Promise.all(
      value.grants.map(async (g) => {
        if(oauthId.test(g.botId)){
          const row=await this.db.get<Enrollment>("PROJECT#"+value.project,enrollmentKey(g.botId));
          const {membershipEpoch,...grant}=g;
          return {...grant,active:!!(row && row.value.epoch===membershipEpoch && await this.enrollmentMember(row.pk,row.value))};
        }
        const bot = await this.db.get<Bot>(botRegistry, botKey(g.botId));
        const member =
          bot &&
          (await this.db.get<Membership>(
            `PRINCIPAL#iam:${bot.value.roleArn}`,
            `PROJECT#${value.project}`,
          ));
        const { membershipEpoch, ...grant } = g;
        return {
          ...grant,
          active: !!(
            bot?.value.status === "ready" &&
            member &&
            member.value.project === value.project &&
            member.value.principal === `iam:${bot.value.roleArn}` &&
            epoch(member.value) === membershipEpoch
          ),
        };
      }),
    );
    return { ...value, grants };
  }
}
