import { createHash } from "node:crypto";
import { fail, VaultBridgeError } from "./protocol.mjs";

const defaultField = "accessToken";
const numeric = (s) => typeof s === "string" && /^[1-9][0-9]{0,31}$/.test(s);
const platformFor = (mode) => (mode === "facebook" ? "facebook" : "instagram");

function connectionKey(project, platform, secretId) {
  const digest = createHash("sha256")
    .update(
      JSON.stringify(["dnt-social-binding-v1", project, platform, secretId]),
    )
    .digest("hex");
  return (
    digest.slice(0, 8) +
    "-" +
    digest.slice(8, 12) +
    "-4" +
    digest.slice(13, 16) +
    "-8" +
    digest.slice(17, 20) +
    "-" +
    digest.slice(20, 32)
  );
}

export function accountToken(fields, field) {
  if (
    !Object.hasOwn(fields, field) ||
    typeof fields[field] !== "string" ||
    !/^[A-Za-z0-9_.-]{20,4096}$/.test(fields[field])
  )
    fail("denied");
  return fields[field];
}

async function getIdentity(http, mode, token, pageId, ctx) {
  const host = mode === "instagram" ? "instagram" : "facebook";
  async function read(path, parameters) {
    const result = await http.request(
      host,
      "GET",
      path,
      token,
      parameters,
      ctx,
    );
    if (result.status !== 200 || !result.body || result.body.error)
      fail("denied");
    return result.body;
  }
  let id, name;
  if (mode === "instagram-facebook") {
    // Page tokens identify themselves. For a user token require the selected
    // Page to be present in the token's managed Page list with content access.
    let page;
    if (pageId) {
      let after;
      do {
        const res = await read("/me/accounts", {
          fields: "id,tasks,instagram_business_account{id,username}",
          limit: "100",
          ...(after ? { after } : {}),
        });
        page = res.data?.find(
          (p) =>
            p.id === pageId &&
            p.tasks?.some((t) =>
              [
                "CREATE_CONTENT",
                "MANAGE",
                "PROFILE_PLUS_CREATE_CONTENT",
                "PROFILE_PLUS_FULL_CONTROL",
              ].includes(t),
            ),
        );
        const next = res.paging?.next && res.paging?.cursors?.after;
        if (page || !next || next === after) break;
        if (
          typeof next !== "string" ||
          next.length > 2048 ||
          ctx.signal?.aborted ||
          Date.now() >= ctx.deadline
        )
          fail("unavailable");
        after = next;
      } while (true);
    } else {
      page = await read("/me", {
        fields: "id,category,instagram_business_account{id,username}",
      });
      if (!page.category) fail("denied");
    }
    id = page?.instagram_business_account?.id;
    name = page?.instagram_business_account?.username;
  } else if (mode === "facebook") {
    const page = await read("/me", { fields: "id,name,category" });
    if (!page.category) fail("denied");
    id = page.id;
    name = page.name;
  } else {
    const response = await read("/me", { fields: "user_id,username" });
    const ig =
      Array.isArray(response.data) && response.data.length === 1
        ? response.data[0]
        : response;
    id = ig.user_id;
    name = ig.username;
  }
  if (
    !numeric(id) ||
    typeof name !== "string" ||
    !name.length ||
    name.length > 200 ||
    /[\x00-\x1f]/.test(name)
  )
    fail("denied");
  return { accountId: id, name, mode };
}

export class SocialAccounts {
  constructor(vault, http, legacy) {
    Object.assign(this, { vault, http, legacy });
  }
  async load(project, platform, secretId, ctx) {
    const key = connectionKey(project, platform, secretId);
    try {
      const row = await this.vault.instagramPublicationGet(project, key, ctx);
      if (row.fields.kind !== "social-account") fail("unavailable");
      return {
        key,
        revision: row.version,
        binding: row.fields.enabled === "yes" ? row.fields : undefined,
      };
    } catch (e) {
      if (!(e instanceof VaultBridgeError) || e.code !== "not_found") throw e;
    }
    const entry = this.legacy.find(
      (b) =>
        b.project === project &&
        b.platform === platform &&
        b.secretId === secretId,
    );
    return {
      key,
      revision: 0,
      binding: entry && {
        ...entry,
        mode: platform,
        name: entry.accountId,
        tokenField: defaultField,
        legacy: true,
      },
    };
  }
  async manage(req, ctx) {
    const { args, project, secretId } = req;
    const state = await this.load(
      project,
      platformFor(args.mode),
      secretId,
      ctx,
    );
    const binding = state.binding;
    const status = {
      revision: state.revision,
      connected: !!binding,
      ...(binding
        ? {
            accountId: binding.accountId,
            name: binding.name,
            mode: binding.mode,
          }
        : {}),
    };
    if (args.action === "status") return status;
    if (args.action !== "verify" && args.revision !== state.revision)
      fail("conflict");
    if (args.action === "disconnect") {
      if (!binding) return status;
      const saved = await this.vault.instagramPublicationPut(
        project,
        state.key,
        { kind: "social-account", enabled: "no" },
        state.revision,
        ctx,
      );
      return { revision: saved.version, connected: false };
    }
    const secret = await this.vault.get(project, secretId, ctx);
    const identity = await this.verify(args, secret.fields, ctx);
    if (args.action === "verify")
      return { revision: state.revision, connected: false, ...identity };
    if (args.accountId !== identity.accountId) fail("denied");
    const fields = {
      kind: "social-account",
      enabled: "yes",
      ...identity,
      tokenField: args.tokenField,
      ...(args.pageId ? { pageId: args.pageId } : {}),
    };
    const saved = await this.vault.instagramPublicationPut(
      project,
      state.key,
      fields,
      state.revision,
      ctx,
    );
    return { revision: saved.version, connected: true, ...identity };
  }
  verify(binding, fields, ctx) {
    return getIdentity(
      this.http,
      binding.mode,
      accountToken(fields, binding.tokenField),
      binding.pageId,
      ctx,
    );
  }
}
