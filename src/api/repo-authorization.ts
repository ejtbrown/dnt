import { randomUUID, randomBytes, createHash } from "node:crypto";
import { z } from "zod";
import {
  botKey,
  botRegistry,
  managedBotPrincipal,
  type Bot,
} from "../bots/model.js";
import type { Project, Membership } from "../shared/model.js";
import {
  repoKey,
  repoOwners,
  type ProjectRepo,
  type RepoOwner,
} from "../shared/repos.js";
import {
  appResult,
  installationResult,
  githubId,
  repoGrantSchema,
  mergeBasesSchema,
  repoUseInput,
  repoUseResults,
  type RepoAuthView,
  type RepoGrant,
} from "../shared/repo-authorization.js";
import type { Request, Response } from "./service.js";
import {
  Conflict,
  type Row,
  type Store,
  type Write,
  type Check,
} from "./store.js";
import type {
  RepoAuthorizationBridge,
  RepoAuthRequest,
} from "./repo-auth-bridge.js";
import { VaultBridgeError, type VaultActor } from "./vault-bridge.js";
import { SecretError } from "./secrets.js";
type Stored = Omit<RepoAuthView, "grants" | "synthetic"> & {
  vaultVersion?: number;
  grants: (Omit<RepoGrant, "mergeBases"> & {
    mergeBases?: string[];
    botId: string;
    epoch: string;
  })[];
  manifest?: {
    stateHash: string;
    principal: string;
    sessionHash: string;
    expires: number;
    repoVersion: number;
  };
  oauth?: {
    stateHash: string;
    verifierHash: string;
    principal: string;
    sessionHash: string;
    expires: number;
    repoVersion: number;
    installationId: string;
  };
};
const authKey = (id: string) => "REPO_AUTH#" + id;
const check = (row: Row<any>): Check => ({
  pk: row.pk,
  sk: row.sk,
  version: row.version,
});
const hash = (s: string) => createHash("sha256").update(s).digest("hex");
const epoch = (m: Membership) => m.secretAccessEpoch ?? "legacy";
const parse = <T>(schema: z.ZodType<T>, data: unknown, upstream = false): T => {
  const r = schema.safeParse(data);
  if (!r.success)
    throw new SecretError(
      upstream ? 502 : 400,
      upstream
        ? "Invalid GitHub broker response"
        : "Invalid repository authorization request",
    );
  return r.data;
};
const safe = (body: unknown, status = 200): Response => ({
  status,
  body,
  privateResponse: true,
  headers: { "cache-control": "no-store" },
});
const ver = (req: Request) => {
  const match = /^"(0|[1-9]\d{0,15})"$/.exec(req.headers["if-match"] ?? "");
  if (!match) throw new SecretError(428, "If-Match is required");
  return Number(match[1]);
};
const stateSchema = z.string().regex(/^[a-f0-9]{64}$/);
const catalog = (repoId: string): Stored => ({
  repoId,
  status: "unconfigured",
  version: 0,
  grants: [],
});
export class RepoAuthorization {
  constructor(
    private db: Store,
    private bridge: RepoAuthorizationBridge | undefined,
    private origin: string,
  ) {}
  async handle(
    req: Request,
    project: Row<Project>,
    membership: Row<Membership>,
    bot: Row<Bot> | undefined,
    id: string,
    parts: string[],
  ): Promise<Response> {
    const admin =
      req.origin === "web" &&
      req.path.startsWith("/api/v1/") &&
      req.principal.startsWith("cognito:") &&
      membership.value.role === "Administrator" &&
      !bot;
    const agent =
      req.origin === "agent" &&
      req.path.startsWith("/agent/v1/") &&
      !!bot &&
      bot.value.status === "ready" &&
      req.principal === `iam:${bot.value.roleArn}`;
    if (!admin && !agent)
      throw new SecretError(
        403,
        "Repository authorization requires an enrolled bot or human project administrator",
      );
    if (!this.bridge)
      throw new SecretError(
        503,
        "GitHub authorization broker is not configured",
      );
    const signedSession =
      typeof req.sessionId === "string" &&
      req.sessionId.length > 0 &&
      req.sessionId.length <= 512
        ? req.sessionId
        : undefined;
    const sessionHash = signedSession ? hash(signedSession) : undefined;
    try {
      const repo = await this.db.get<ProjectRepo>(
        project.pk,
        repoKey(parse(z.uuid(), id)),
      );
      if (!repo) throw new SecretError(404, "Repository not found");
      const row = await this.db.get<Stored>(project.pk, authKey(id));
      const old = row?.value ?? catalog(id);
      const [action, target, extra] = parts;
      if (extra)
        throw new SecretError(404, "Repository authorization route not found");
      const slug = project.value.slug;
      const checks = [
        check(project),
        check(membership),
        check(repo),
        ...(bot ? [check(bot)] : []),
      ];
      const actor: VaultActor = {
        project: slug,
        principal: req.principal,
        kind: bot ? "bot" : "user",
        role:
          membership.value.role === "Administrator"
            ? "Admin"
            : membership.value.role,
      };
      const audit = (action: string, botId?: string): Write => ({
        row: {
          pk: project.pk,
          sk: `REPO_AUTH_AUDIT#${new Date().toISOString()}#${randomUUID()}`,
          version: 1,
          value: {
            repoId: id,
            principal: req.principal,
            action,
            ...(botId ? { botId } : {}),
          },
        },
        expected: null,
      });
      const save = async (
        value: Stored,
        previous = row,
        extraChecks: Check[] = [],
        extraWrites: Write[] = [],
      ) => {
        const version = (previous?.version ?? 0) + 1;
        value = { ...value, version };
        const write = {
          row: { pk: project.pk, sk: authKey(id), version, value },
          expected: previous?.version ?? null,
        };
        await this.db.commit(
          [write, audit(action ?? "updated", target), ...extraWrites],
          [
            ...checks.filter(
              (c) =>
                !extraWrites.some(
                  (w) => w.row.pk === c.pk && w.row.sk === c.sk,
                ),
            ),
            ...extraChecks,
          ],
        );
        return write.row;
      };
      const request = async (input: RepoAuthRequest) =>
        await this.bridge!.request(input);
      const adminOnly = () => {
        if (!admin || !sessionHash)
          throw new SecretError(
            403,
            "Human project administrator with authenticated session required",
          );
      };
      const current = () => {
        if (ver(req) !== old.version)
          throw new SecretError(412, "Authorization changed; reload");
      };
      const present = async (value: Stored): Promise<RepoAuthView> => {
        const { manifest, oauth, vaultVersion, grants, ...view } = value;
        return {
          ...view,
          synthetic: this.bridge!.synthetic === true,
          grants: await Promise.all(
            grants.map(async (g) => {
              const target = await this.db.get<Bot>(
                botRegistry,
                botKey(g.botId),
              );
              const m =
                target &&
                (await this.db.get<Membership>(
                  `PRINCIPAL#iam:${target.value.roleArn}`,
                  project.pk,
                ));
              const { epoch: binding, ...grant } = g;
              const bases = mergeBasesSchema.safeParse(g.mergeBases ?? []);
              return {
                ...grant,
                mergeBases: g.merge && bases.success ? bases.data : [],
                active: !!(
                  target?.value.status === "ready" &&
                  m &&
                  epoch(m.value) === binding
                ),
              };
            }),
          ),
        };
      };
      if (!action && req.method === "GET") {
        adminOnly();
        return safe(await present(old));
      }
      if (action === "bots" && !target && req.method === "GET") {
        adminOnly();
        const bots = [];
        let after: string | undefined;
        do {
          const page = await this.db.query<Membership>(
            project.pk,
            "MEMBER#",
            100,
            after,
          );
          for (const m of page.rows) {
            const id = managedBotPrincipal(m.value.principal);
            if (!id) continue;
            const b = await this.db.get<Bot>(botRegistry, botKey(id));
            if (
              b?.value.status === "ready" &&
              m.value.principal === `iam:${b.value.roleArn}`
            )
              bots.push({ id, name: b.value.name });
          }
          after = page.next;
        } while (after);
        return safe({ items: bots });
      }
      if (action === "begin" && !target && req.method === "POST") {
        adminOnly();
        current();
        if (old.status !== "unconfigured")
          throw new SecretError(409,"An App is already registered or needs operator recovery");
        if(old.manifest)throw new SecretError(409,"Cancel the previous unconsumed registration before starting another");

        const { accountType } = parse(
          z.strictObject({ accountType: z.enum(["personal", "organization"]) }),
          req.body,
        );
        const owner = repo.value.repository.split("/")[0];
        const state = randomBytes(32).toString("hex");
        const saved = await save(
          {
            ...old,
            manifest: {
              stateHash: hash(state),
              principal: req.principal,
              sessionHash: sessionHash!,
              expires: Date.now() + 10 * 60_000,
              repoVersion: repo.version,
            },
          },
          row,
          [],
          [
            {
              row: {
                ...project,
                version: project.version + 1,
                value: {
                  ...project.value,
                  version: project.version + 1,
                  updatedAt: new Date().toISOString(),
                },
              },
              expected: project.version,
            },
          ],
        );
        const callback = new URL("/", this.origin);
        callback.searchParams.set("dnt_github", "manifest");
        const setup = new URL("/", this.origin);
        setup.searchParams.set("dnt_github", "install");
        setup.searchParams.set("repoId", id);
        const oauthCallback = new URL("/", this.origin);
        oauthCallback.searchParams.set("dnt_github", "oauth");
        const manifest = {
          name: `DNT-${slug}-${id.slice(0, 8)}`,
          url: this.origin,
          redirect_url: callback.href,
          setup_url: setup.href,
          callback_urls: [oauthCallback.href],
          hook_attributes: { active: false },
          public: false,
          request_oauth_on_install: false,
          setup_on_update: true,
          default_permissions: {
            contents: "write",
            pull_requests: "write",
            metadata: "read",
          },
          default_events: [],
        };
        const url =
          accountType === "personal"
            ? "https://github.com/settings/apps/new"
            : `https://github.com/organizations/${owner}/settings/apps/new`;
        return safe({ state, manifest, url, version: saved.version });
      }
      if (action === "cancel" && !target && req.method === "DELETE") {
        adminOnly();
        current();
        if (old.status !== "unconfigured" || !row)
          throw new SecretError(
            409,
            "Registered applications require operator decommissioning",
          );
        await this.db.commit(
          [{ row, expected: row.version, remove: true }, audit("cancelled")],
          checks,
        );
        return safe(await present(catalog(id)));
      }
      if (action === "complete" && !target && req.method === "POST") {
        adminOnly();
        current();
        const input = parse(
          z.strictObject({
            state: stateSchema,
            code: z.string().regex(/^[A-Za-z0-9_-]{8,256}$/),
          }),
          req.body,
        );
        const pending = old.manifest;
        if (
          old.status !== "unconfigured" ||
          !pending ||
          pending.principal !== req.principal ||
          pending.sessionHash !== sessionHash ||
          pending.expires < Date.now() ||
          pending.repoVersion !== repo.version ||
          pending.stateHash !== hash(input.state)
        )
          throw new SecretError(
            403,
            "Invalid or expired manifest authorization",
          );
        // Consume state BEFORE external exchange, so replay or ambiguous conversion cannot mint a second app.
        const { manifest: used, ...withoutManifest } = old;
        const consumed = await save({
          ...withoutManifest,
          status: "recovery_required",
        });
        const result = parse(
          appResult,
          await request({
            project: slug,
            actor,
            requestId: randomUUID(),
            operation: "github.convert_manifest",
            args: { repoId: id, manifestCode: input.code },
            expectedVersion: 0,
          }),
          true,
        );
        const verified = await save(
          {
            ...consumed.value,
            status: "awaiting_installation",
            appId: result.appId,
            appSlug: result.appSlug,
            clientId: result.clientId,
            vaultVersion: result.version,
          },
          consumed,
        );
        return safe(await present(verified.value));
      }
      if (action === "oauth_begin" && !target && req.method === "POST") {
        adminOnly();
        current();
        if (
          !old.appId ||
          !old.clientId ||
          !old.vaultVersion ||
          old.status !== "awaiting_installation"
        )
          throw new SecretError(409, "Complete App registration first");
        const { installationId } = parse(
          z.strictObject({ installationId: githubId }),
          req.body,
        );
        const state = randomBytes(32).toString("hex"),
          codeVerifier = randomBytes(32).toString("base64url");
        const codeChallenge = createHash("sha256")
          .update(codeVerifier)
          .digest("base64url");
        const saved = await save({
          ...old,
          oauth: {
            stateHash: hash(state),
            verifierHash: hash(codeVerifier),
            principal: req.principal,
            sessionHash: sessionHash!,
            expires: Date.now() + 10 * 60_000,
            repoVersion: repo.version,
            installationId,
          },
        });
        const redirectUri = new URL("/", this.origin);
        redirectUri.searchParams.set("dnt_github", "oauth");
        const url = new URL("https://github.com/login/oauth/authorize");
        for (const [k, v] of Object.entries({
          client_id: old.clientId,
          redirect_uri: redirectUri.href,
          state,
          code_challenge: codeChallenge,
          code_challenge_method: "S256",
          ...(repo.value.githubRepositoryId
            ? { repository_id: String(repo.value.githubRepositoryId) }
            : {}),
        }))
          url.searchParams.set(k, v);
        return safe({
          state,
          codeVerifier,
          url: url.href,
          version: saved.version,
        });
      }
      if (action === "verify" && !target && req.method === "POST") {
        adminOnly();
        current();
        if (
          !old.appId ||
          !old.vaultVersion ||
          old.status !== "awaiting_installation"
        )
          throw new SecretError(409, "Complete App registration first");
        const input = parse(
          z.strictObject({
            state: stateSchema,
            code: z.string().regex(/^[A-Za-z0-9_-]{8,256}$/),
            codeVerifier: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
          }),
          req.body,
        );
        const pending = old.oauth;
        if (
          !pending ||
          pending.principal !== req.principal ||
          pending.sessionHash !== sessionHash ||
          pending.expires < Date.now() ||
          pending.repoVersion !== repo.version ||
          pending.stateHash !== hash(input.state) ||
          pending.verifierHash !== hash(input.codeVerifier)
        )
          throw new SecretError(
            403,
            "Invalid or expired GitHub user authorization",
          );
        const installationId = pending.installationId;
        const redirectUri = new URL("/", this.origin);
        redirectUri.searchParams.set("dnt_github", "oauth");
        // Consume the state before code exchange. No code, verifier or token persists.
        const { oauth: usedOAuth, ...withoutOAuth } = old;
        const consumed = await save({
          ...withoutOAuth,
          status: "recovery_required",
        });
        let result: z.infer<typeof installationResult>;
        try {
          result = parse(
            installationResult,
            await request({
              project: slug,
              actor,
              requestId: randomUUID(),
              operation: "github.verify_installation",
              args: {
                repoId: id,
                appId: old.appId,
                installationId,
                userAuthorizationCode: input.code,
                codeVerifier: input.codeVerifier,
                redirectUri: redirectUri.href,
                repository: repo.value.repository,
                ...((old.repositoryId ?? repo.value.githubRepositoryId)
                  ? {
                      expectedRepositoryId: String(
                        old.repositoryId ?? repo.value.githubRepositoryId,
                      ),
                    }
                  : {}),
              },
              expectedVersion: old.vaultVersion,
            }),
            true,
          );
        } catch (error) {
          // A definite authorization refusal happens before the broker stores
          // a binding. Consume the old state but let the admin try fresh consent.
          if (error instanceof VaultBridgeError && error.code === "denied") {
            await save(
              { ...consumed.value, status: "awaiting_installation" },
              consumed,
            );
            throw new SecretError(
              403,
              "GitHub user must administer the exact installed repository. Start fresh authorization with the correct account.",
            );
          }
          throw error;
        }
        if (
          result.appId !== old.appId ||
          result.installationId !== installationId ||
          result.repository.toLowerCase() !==
            repo.value.repository.toLowerCase() ||
          (old.repositoryId && result.repositoryId !== old.repositoryId) ||
          (repo.value.githubRepositoryId &&
            result.repositoryId !== String(repo.value.githubRepositoryId))
        )
          throw new SecretError(
            403,
            "Installed repository identity does not match registry",
          );
        const numeric = Number(result.repositoryId);
        if (!Number.isSafeInteger(numeric))
          throw new SecretError(
            503,
            "GitHub repository ID exceeds registry range",
          );
        const key = `GITHUB#${result.repositoryId}`;
        const owner = await this.db.get<RepoOwner>(repoOwners, key);
        if (owner && (owner.value.project !== slug || owner.value.id !== id))
          throw new SecretError(
            409,
            "Verified repository belongs to another project",
          );
        const extraWrites: Write[] = [];
        if (!owner)
          extraWrites.push({
            row: {
              pk: repoOwners,
              sk: key,
              version: 1,
              value: { project: slug, id },
            },
            expected: null,
          });
        if (repo.value.githubRepositoryId !== numeric)
          extraWrites.push({
            row: {
              ...repo,
              version: repo.version + 1,
              value: {
                ...repo.value,
                githubRepositoryId: numeric,
                version: repo.version + 1,
                updatedAt: new Date().toISOString(),
              },
            },
            expected: repo.version,
          });
        const bound = await save(
          {
            ...consumed.value,
            status: "authorized",
            installationId,
            repositoryId: result.repositoryId,
            authorizedGithubUserId: result.authorizedGithubUserId,
            permissions: result.permissions,
            vaultVersion: result.version,
            grants: [],
          },
          consumed,
          owner ? [check(owner)] : [],
          extraWrites,
        );
        return safe(await present(bound.value));
      }
      if (action === "grants" && target && req.method === "PUT") {
        adminOnly();
        current();
        if (old.status !== "authorized")
          throw new SecretError(409, "Verify installation first");
        const grant = parse(repoGrantSchema, req.body);
        parse(z.uuid(), target);
        const b = await this.db.get<Bot>(botRegistry, botKey(target));
        const m =
          b &&
          (await this.db.get<Membership>(
            `PRINCIPAL#iam:${b.value.roleArn}`,
            project.pk,
          ));
        const remove = !grant.read && !grant.publish && !grant.merge;
        if (
          !remove &&
          (!b ||
            b.value.status !== "ready" ||
            !m ||
            m.value.project !== slug ||
            managedBotPrincipal(m.value.principal) !== target)
        )
          throw new SecretError(403, "Bot must be enrolled in this project");
        if (
          !remove &&
          (grant.publish || grant.merge) &&
          (old.permissions?.contents !== "write" ||
            old.permissions?.pullRequests !== "write")
        )
          throw new SecretError(
            403,
            "Installation has insufficient write permissions",
          );
        const grants = old.grants.filter((g) => g.botId !== target);
        if (!remove)
          grants.push({ ...grant, botId: target, epoch: epoch(m!.value) });
        if (grants.length > 64)
          throw new SecretError(400, "Too many repository grants");
        return safe(
          await present(
            (
              await save(
                { ...old, grants },
                row,
                remove ? [] : [check(b!), check(m!)],
              )
            ).value,
          ),
        );
      }
      if (action === "use" && !target && req.method === "POST") {
        if (
          !agent ||
          !bot ||
          !row ||
          old.status !== "authorized" ||
          !old.repositoryId
        )
          throw new SecretError(403, "Authorized enrolled bot required");
        const g = old.grants.find(
          (g) =>
            g.botId === bot.value.id && g.epoch === epoch(membership.value),
        );
        if (!g) throw new SecretError(403, "Repository permission required");
        const args = parse(repoUseInput, req.body);
        const needed =
          args.operation === "github.read"
            ? "read"
            : args.operation === "github.publish"
              ? "publish"
              : "merge";
        if (!g[needed])
          throw new SecretError(403, "Repository operation not permitted");
        const persistedBases = mergeBasesSchema.safeParse(g.mergeBases ?? []);
        const mergeBases =
          g.merge && persistedBases.success ? persistedBases.data : [];
        if (needed === "merge" && mergeBases.length === 0)
          throw new SecretError(
            403,
            "Merge requires explicitly permitted target branches",
          );

        await this.db.commit(
          [audit("use." + args.operation)],
          [...checks, check(row)],
        );
        const result = await request({
          project: slug,
          actor,
          requestId: randomUUID(),
          operation: "github.repository_use",
          args: { ...args, repoId: id, repositoryId: old.repositoryId },
          repositoryGrant: {
            repoId: id,
            repositoryId: old.repositoryId,
            read: g.read,
            publish: g.publish,
            merge: g.merge,
            mergeBases,
          },
        });
        return safe(
          parse<unknown>(repoUseResults[args.operation], result, true),
        );
      }
      throw new SecretError(
        405,
        "Unsupported repository authorization operation",
      );
    } catch (e) {
      if (e instanceof SecretError) throw e;
      if (e instanceof VaultBridgeError && e.code === "denied")
        throw new SecretError(
          403,
          "Repository operation denied by broker or branch policy",
        );
      if (e instanceof Conflict)
        throw new SecretError(
          409,
          "Authorization changed; reload before retrying",
        );
      throw new SecretError(
        503,
        "GitHub broker unavailable; inspect authorization before repeating an action",
      );
    }
  }
}
export const repoAuthorizationKey = authKey;
