import assert from "node:assert/strict";
import { randomUUID, createHash } from "node:crypto";
import test from "node:test";
import { Service, type Request } from "../src/api/service.js";
import { MemoryBlobs, MemoryStore } from "../src/api/store.js";
import { MemoryDirectory } from "../src/groups/memory.js";
import { synchronizeBot } from "../src/bots/sync.js";
import type { Bot } from "../src/bots/model.js";
import { SyntheticVault } from "../src/api/synthetic-vault.js";
import { noSecretGrant, useInput } from "../src/shared/secrets.js";
import { ProjectSecrets } from "../src/api/secrets.js";
import { botKey, botRegistry } from "../src/bots/model.js";
import type { Membership, Project } from "../src/shared/model.js";
import {
  VaultBridgeError,
  type VaultBridge,
  type VaultRequest,
} from "../src/api/vault-bridge.js";

const admin = "cognito:local-developer";
const viewer = "cognito:viewer";
const maintainer = "cognito:maintainer";
const marker = "synthetic-value-" + randomUUID();
const fakeProfile = "arn:aws:rolesanywhere:us-east-2:123456789012:profile/test";
async function setup(bridge?: VaultBridge) {
  const db = new MemoryStore();
  const blobs = new MemoryBlobs();
  const service = new Service(
    db,
    blobs,
    new MemoryDirectory(true, [admin]),
    "https://example.test",
    "123456789012",
    true,
    undefined,
    bridge,
  );
  const call = (
    method: string,
    path: string,
    body?: unknown,
    version?: number,
    principal = admin,
    origin: Request["origin"] = principal.startsWith("iam:") ? "agent" : "web",
  ) =>
    service.handle({
      method,
      path: `/${principal.startsWith("iam:") ? "agent" : "api"}/v1${path}`,
      body,
      principal,
      origin,
      headers: {
        "idempotency-key": randomUUID(),
        ...(version === undefined ? {} : { "if-match": `"${version}"` }),
      },
    });
  for (const slug of ["WORK", "OTHER"])
    assert.equal(
      (await call("POST", "/projects", { slug, name: slug })).status,
      201,
    );
  for (const [principal, role] of [
    [viewer, "User"],
    [maintainer, "Maintainer"],
  ])
    assert.equal(
      (await call("POST", "/projects/WORK/members", { principal, role }))
        .status,
      201,
    );
  const bot = (
    await call("POST", "/bots", {
      name: "Builder",
      soul: "Test only",
      bosses: [admin],
    })
  ).body as Bot;
  await synchronizeBot(
    db,
    { provision: async () => fakeProfile, remove: async () => {} },
    bot.id,
  );
  const principal = `iam:${bot.roleArn}`;
  assert.equal(
    (
      await call("POST", `/bots/${bot.id}/projects/WORK`, {
        role: "Maintainer",
      })
    ).status,
    201,
  );
  const id = randomUUID(),
    path = `/projects/WORK/secrets/${id}`;
  return { service, call, db, blobs, bot, principal, id, path };
}
test("secret catalog is restricted to human administrators, fails closed, never grants by project Maintainer role", async () => {
  const { call, principal } = await setup(new SyntheticVault());
  for (const actor of [viewer, maintainer, principal])
    assert.equal(
      (await call("GET", "/projects/WORK/secrets", undefined, undefined, actor))
        .status,
      403,
    );
  assert.equal(
    (
      await call(
        "GET",
        "/projects/WORK/secrets",
        undefined,
        undefined,
        admin,
        "mcp",
      )
    ).status,
    403,
  );
  const missing = await setup();
  assert.equal(
    (await missing.call("GET", "/projects/WORK/secrets")).status,
    503,
  );
});
test("project-bound grant, write only, explicit raw read, CAS, revocation and sanitized tool use", async () => {
  const { call, db, bot, principal, id, path } = await setup(
    new SyntheticVault(),
  );
  const creation = await call("POST", "/projects/WORK/secrets", {
    id,
    name: "Synthetic fixture",
    description: "No sensitive metadata",
  });
  assert.equal(creation.status, 201);
  assert.equal(
    (
      await call("POST", "/projects/WORK/secrets", {
        id,
        name: "Synthetic fixture",
        description: "No sensitive metadata",
      })
    ).status,
    200,
  );
  assert.equal(
    (await call("GET", path, undefined, undefined, principal)).status,
    403,
  );
  const grantPath = `${path}/grants/${bot.id}`;
  assert.equal(
    (
      await call(
        "PUT",
        grantPath,
        { ...noSecretGrant(), write: true },
        1,
        principal,
      )
    ).status,
    403,
  );
  assert.equal(
    (
      await call(
        "PUT",
        grantPath,
        { ...noSecretGrant(), modelReadable: true },
        1,
      )
    ).status,
    400,
  );
  assert.equal(
    (await call("PUT", grantPath, { ...noSecretGrant(), write: true }, 1))
      .status,
    200,
  );
  const payload = { fields: { token: marker, id: "synthetic-id" } };
  assert.equal(
    (await call("PUT", path + "/value", payload, undefined, principal)).status,
    428,
  );
  assert.deepEqual(
    (await call("PUT", path + "/value", payload, 0, principal)).body,
    { version: 1, deleted: false },
  );
  assert.equal(
    (await call("PUT", path + "/value", payload, 0, principal)).status,
    409,
  );
  assert.equal(
    (await call("POST", path + "/value/reveal", {}, undefined, principal))
      .status,
    403,
  );
  assert.equal(
    (
      await call(
        "GET",
        path.replace("WORK", "OTHER"),
        undefined,
        undefined,
        principal,
      )
    ).status,
    404,
  );
  assert.equal(
    (
      await call(
        "POST",
        path + "/use",
        {
          operation: "instagram.publish",
          parameters: {
            imageUrl: "https://example.test/x.jpg",
            caption: "synthetic",
          },
        },
        undefined,
        principal,
      )
    ).status,
    403,
  );
  assert.equal(
    (
      await call(
        "PUT",
        grantPath,
        {
          ...noSecretGrant(),
          use: true,
          allowedOperations: ["instagram.read_metrics"],
        },
        2,
      )
    ).status,
    200,
  );
  assert.equal(
    (await call("POST", path + "/value/reveal", {}, undefined, principal))
      .status,
    403,
  );
  const use = await call(
    "POST",
    path + "/use",
    { operation: "instagram.read_metrics", parameters: { mediaId: "123" } },
    undefined,
    principal,
  );
  assert.equal(use.status, 200);
  assert.deepEqual(use.body, {
    result: { metrics: { likes: 2, comments: 0, reach: 4 } },
  });
  assert.equal(use.headers!["cache-control"], "no-store");
  assert.equal(
    (
      await call(
        "POST",
        path + "/use",
        {
          operation: "instagram.publish",
          parameters: {
            imageUrl: "https://example.test/x.jpg",
            caption: "synthetic",
          },
        },
        undefined,
        principal,
      )
    ).status,
    403,
  );
  assert.equal(
    (
      await call(
        "PUT",
        grantPath,
        { ...noSecretGrant(), read: true, modelReadable: true },
        3,
      )
    ).status,
    200,
  );
  const revealed = await call(
    "POST",
    path + "/value/reveal",
    {},
    undefined,
    principal,
  );
  assert.deepEqual(revealed.body, { version: 1, fields: payload.fields });
  assert.equal(revealed.headers!["cache-control"], "no-store");
  assert.equal((await call("PUT", grantPath, noSecretGrant(), 4)).status, 200);
  assert.equal(
    (await call("POST", path + "/value/reveal", {}, undefined, principal))
      .status,
    403,
  );
  assert.equal(
    (await call("DELETE", path + "/value", undefined, 1)).status,
    200,
  );
  assert.equal((await call("POST", path + "/value/reveal", {})).status, 404);
  const dumped = JSON.stringify([...db.rows]);
  assert.ok(!dumped.includes(marker));
  assert.ok(
    !dumped.includes(
      createHash("sha256").update(JSON.stringify(payload)).digest("hex"),
    ),
  );
  assert.ok(dumped.includes("SECRET_AUDIT#"));
});
test("membership removal/re-enrollment invalidates existing grant and cross-project bot grants are denied", async () => {
  const { call, bot, principal, id, path } = await setup(new SyntheticVault());
  assert.equal(
    (await call("POST", "/projects/WORK/secrets", { id, name: "Fixture" }))
      .status,
    201,
  );
  const otherId = randomUUID();
  assert.equal(
    (
      await call("POST", "/projects/OTHER/secrets", {
        id: otherId,
        name: "Other fixture",
      })
    ).status,
    201,
  );
  assert.equal(
    (
      await call(
        "PUT",
        `/projects/OTHER/secrets/${otherId}/grants/${bot.id}`,
        { ...noSecretGrant(), write: true },
        1,
      )
    ).status,
    403,
  );
  assert.equal(
    (
      await call(
        "PUT",
        `${path}/grants/${bot.id}`,
        { ...noSecretGrant(), write: true },
        1,
      )
    ).status,
    200,
  );
  assert.equal(
    (await call("DELETE", `/bots/${bot.id}/projects/WORK`, undefined, 1))
      .status,
    204,
  );
  assert.equal(
    (
      await call("POST", `/bots/${bot.id}/projects/WORK`, {
        role: "Maintainer",
      })
    ).status,
    201,
  );
  assert.equal(
    (
      await call(
        "PUT",
        path + "/value",
        { fields: { token: marker } },
        0,
        principal,
      )
    ).status,
    403,
  );
  assert.equal((await call("GET", path)).body.grants[0].active, false);
});
test("provider failures and arbitrary tool results cannot disclose credentials", async () => {
  const synthetic = new SyntheticVault();
  const bridge = {
    request: async (req: VaultRequest) => {
      if (req.operation === "put") throw new Error(marker);
      if (req.operation === "use")
        return { result: { metrics: { likes: 1 }, token: marker } };
      return synthetic.request(req);
    },
  };
  const { call, db, bot, principal, id, path } = await setup(bridge);
  assert.equal(
    (await call("POST", "/projects/WORK/secrets", { id, name: "Fixture" }))
      .status,
    201,
  );
  const failed = await call(
    "PUT",
    path + "/value",
    { fields: { token: marker } },
    0,
  );
  assert.equal(failed.status, 503);
  assert.ok(!JSON.stringify(failed).includes(marker));
  assert.equal(
    (
      await call(
        "PUT",
        `${path}/grants/${bot.id}`,
        {
          ...noSecretGrant(),
          use: true,
          allowedOperations: ["instagram.read_metrics"],
        },
        1,
      )
    ).status,
    200,
  );
  const invalid = await call(
    "POST",
    path + "/use",
    { operation: "instagram.read_metrics", parameters: { mediaId: "123" } },
    undefined,
    principal,
  );
  assert.equal(invalid.status, 502);
  assert.ok(!JSON.stringify(invalid).includes(marker));
  assert.ok(!JSON.stringify([...db.rows]).includes(marker));
});
test("legacy elevated bot and unmanaged IAM identity cannot acquire administrator secret privileges", async () => {
  const { call, db, principal, id, path, bot } = await setup(
    new SyntheticVault(),
  );
  assert.equal(
    (await call("POST", "/projects/WORK/secrets", { id, name: "Fixture" }))
      .status,
    201,
  );
  // Current APIs prohibit Administrator grants to managed bots. Model an old
  // malformed imported membership directly in the isolated memory store.
  for (const [pk, sk] of [
    [`PRINCIPAL#${principal}`, "PROJECT#WORK"],
    ["PROJECT#WORK", `MEMBER#${principal}`],
  ]) {
    const row = db.rows.get(db.key(pk, sk))!;
    db.rows.set(db.key(pk, sk), {
      ...row,
      value: { ...row.value, role: "Administrator" },
    });
  }
  assert.equal(
    (
      await call(
        "GET",
        "/projects/WORK/secrets",
        undefined,
        undefined,
        principal,
      )
    ).status,
    403,
  );
  assert.equal(
    (
      await call(
        "PUT",
        `${path}/grants/${bot.id}`,
        { ...noSecretGrant(), write: true },
        1,
        principal,
      )
    ).status,
    403,
  );
  const unmanaged = "iam:arn:aws:iam::123456789012:role/synthetic-unmanaged";
  assert.equal(
    (
      await call("POST", "/projects/WORK/members", {
        principal: unmanaged,
        role: "Administrator",
      })
    ).status,
    201,
  );
  assert.equal(
    (
      await call(
        "GET",
        "/projects/WORK/secrets",
        undefined,
        undefined,
        unmanaged,
      )
    ).status,
    403,
  );
});

test("Instagram publication continuation is scoped, grant-bound, and never exposes stored credentials", async () => {
  const { call, db, bot, principal, id, path } = await setup(
    new SyntheticVault(),
  );
  const prepare = {
    operation: "instagram.publish",
    parameters: {
      imageUrl: "https://example.invalid/synthetic.jpg",
      caption: "synthetic-caption-not-persisted",
    },
  };
  const grant = {
    ...noSecretGrant(),
    use: true,
    allowedOperations: ["instagram.publish"],
  };
  assert.equal(
    (
      await call("POST", "/projects/WORK/secrets", {
        id,
        name: "Synthetic social account",
      })
    ).status,
    201,
  );
  assert.equal(
    (
      await call(
        "PUT",
        path + "/value",
        { fields: { accessToken: marker, accountId: "123" } },
        0,
      )
    ).status,
    200,
  );
  assert.equal(
    (await call("PUT", path + "/grants/" + bot.id, grant, 1)).status,
    200,
  );
  const pending = await call(
    "POST",
    path + "/use",
    prepare,
    undefined,
    principal,
  );
  assert.equal(pending.status, 200);
  assert.equal(pending.body.result.status, "pending");
  const publicationId = pending.body.result.publicationId;
  assert.match(
    publicationId,
    /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
  );
  const resume = {
    operation: "instagram.publish",
    parameters: { publicationId },
  };
  assert.equal(
    (
      await call(
        "POST",
        path + "/use",
        { ...resume, parameters: { publicationId, caption: "another" } },
        undefined,
        principal,
      )
    ).status,
    400,
  );
  assert.equal(
    (
      await call(
        "POST",
        path + "/use",
        {
          ...resume,
          parameters: { publicationId: publicationId.toUpperCase() },
        },
        undefined,
        principal,
      )
    ).status,
    400,
  );
  assert.equal((await call("POST", path + "/use", resume)).status, 403);
  assert.equal(
    (await call("POST", path + "/value/reveal", {}, undefined, principal))
      .status,
    403,
  );
  const otherId = randomUUID(),
    otherPath = "/projects/WORK/secrets/" + otherId;
  assert.equal(
    (
      await call("POST", "/projects/WORK/secrets", {
        id: otherId,
        name: "Other synthetic",
      })
    ).status,
    201,
  );
  assert.equal(
    (
      await call(
        "PUT",
        otherPath + "/value",
        { fields: { accessToken: marker, accountId: "123" } },
        0,
      )
    ).status,
    200,
  );
  assert.equal(
    (await call("PUT", otherPath + "/grants/" + bot.id, grant, 1)).status,
    200,
  );
  assert.equal(
    (await call("POST", otherPath + "/use", resume, undefined, principal))
      .status,
    403,
  );
  const final = await call("POST", path + "/use", resume, undefined, principal);
  assert.deepEqual(final.body, { result: { mediaId: "123456789" } });
  assert.equal(final.headers!["cache-control"], "no-store");
  assert.deepEqual(
    (await call("POST", path + "/use", resume, undefined, principal)).body,
    final.body,
  );
  assert.equal(
    (await call("PUT", path + "/grants/" + bot.id, noSecretGrant(), 2)).status,
    200,
  );
  assert.equal(
    (await call("POST", path + "/use", resume, undefined, principal)).status,
    403,
  );
  const dump = JSON.stringify([...db.rows]);
  for (const value of [
    marker,
    publicationId,
    prepare.parameters.caption,
    prepare.parameters.imageUrl,
  ])
    assert.ok(!dump.includes(value));
});

test("Instagram publish responses reject wrong continuation IDs and ambiguous operations never replay", async () => {
  const real = new SyntheticVault();
  let count = 0,
    mode = "wrong";
  const bridge: VaultBridge = {
    request: async (req: VaultRequest) => {
      if (
        req.operation === "use" &&
        req.args.operation === "instagram.publish"
      ) {
        count++;
        if (mode === "wrong")
          return { result: { publicationId: randomUUID(), status: "pending" } };
        if (mode === "leak")
          return {
            result: {
              publicationId: req.requestId,
              status: "pending",
              accessToken: marker,
            },
          };
        if (mode === "uncertain") throw new VaultBridgeError("indeterminate");
      }
      return real.request(req);
    },
  };
  const { call, bot, principal, id, path } = await setup(bridge);
  assert.equal(
    (await call("POST", "/projects/WORK/secrets", { id, name: "Synthetic" }))
      .status,
    201,
  );
  assert.equal(
    (
      await call(
        "PUT",
        path + "/grants/" + bot.id,
        {
          ...noSecretGrant(),
          use: true,
          allowedOperations: ["instagram.publish"],
        },
        1,
      )
    ).status,
    200,
  );
  const prepare = {
    operation: "instagram.publish",
    parameters: {
      imageUrl: "https://example.invalid/synthetic.jpg",
      caption: "fixture",
    },
  };
  assert.equal(
    (await call("POST", path + "/use", prepare, undefined, principal)).status,
    502,
  );
  mode = "leak";
  const leak = await call("POST", path + "/use", prepare, undefined, principal);
  assert.equal(leak.status, 502);
  assert.ok(!JSON.stringify(leak).includes(marker));
  mode = "uncertain";
  const uncertain = await call(
    "POST",
    path + "/use",
    prepare,
    undefined,
    principal,
  );
  assert.equal(uncertain.status, 503);
  assert.match(uncertain.body.error, /Do not start another publication/);
  assert.match(uncertain.body.error, /publication ID [0-9a-f-]{36}/);
  assert.equal(count, 3);
});

test("permanent deletion is admin-only, fences writes after an uncertain purge, and retires the UUID", async () => {
  const vault = new SyntheticVault();
  let interrupt = true;
  const bridge: VaultBridge = {
    async request(input) {
      const result = await vault.request(input);
      if (input.operation === "hard_delete" && interrupt) {
        interrupt = false;
        throw new VaultBridgeError("indeterminate");
      }
      return result;
    },
  };
  const { call, path, id, principal, bot } = await setup(bridge);
  const collection = "/projects/WORK/secrets";
  const entry = { id, name: "Disposable" };
  assert.equal((await call("POST", collection, entry)).status, 201);
  assert.equal(
    (await call("PUT", path + "/value", { fields: { token: marker } }, 0))
      .status,
    200,
  );
  assert.equal(
    (
      await call(
        "PUT",
        path + "/grants/" + bot.id,
        { ...noSecretGrant(), write: true },
        1,
      )
    ).status,
    200,
  );
  assert.equal(
    (await call("DELETE", path, undefined, 2, principal)).status,
    403,
  );
  assert.equal(
    (await call("DELETE", path, undefined, 2, maintainer)).status,
    403,
  );
  assert.equal((await call("DELETE", path)).status, 428);
  assert.equal((await call("DELETE", path, undefined, 1)).status, 412);
  assert.equal((await call("DELETE", path, undefined, 2)).status, 503);
  assert.equal(
    (
      await call(
        "PUT",
        path + "/value",
        { fields: { token: marker } },
        0,
        principal,
      )
    ).status,
    409,
  );
  assert.equal((await call("DELETE", path, undefined, 3)).status, 200);
  assert.equal((await call("GET", path)).status, 404);
  assert.equal((await call("POST", collection, entry)).status, 409);
  assert.equal((await call("POST", path + "/value/reveal", {})).status, 404);
});

test("Reel use requires an explicit platform grant and role-checked exact version mint, with no source URL in caller/result", async () => {
  const fileId = randomUUID(),
    versionId = randomUUID(),
    token = "synthetic-private-media-url";
  const real = new SyntheticVault();
  let dispatched = 0,
    minted = 0,
    denyFile = false,
    wrongType = false,
    leak = false;
  const bridge: VaultBridge = {
    async request(req) {
      if (
        req.operation === "use" &&
        (req.args.operation === "instagram.publish_reel" ||
          req.args.operation === "facebook.publish_reel")
      ) {
        dispatched++;
        const p = req.args.parameters;
        assert.equal(p.fileId, fileId);
        assert.equal(p.versionId, versionId);
        assert.equal(p.source.sha256, "a".repeat(64));
        assert.equal(p.source.downloadUrl, token);
        assert.equal(req.actor.kind, "bot");
        assert.equal(req.project, "WORK");
        return {
          result: {
            publicationId: req.requestId,
            status: "pending",
            ...(leak ? { downloadUrl: token } : {}),
          },
        };
      }
      return real.request(req);
    },
  };
  const { call, db, bot, id, path, principal } = await setup(bridge);
  assert.equal(
    (await call("POST", "/projects/WORK/secrets", { id, name: "Reel test" }))
      .status,
    201,
  );
  const project = (await db.get<Project>("PROJECT#WORK", "META"))!;
  const membership = (await db.get<Membership>(
    `PRINCIPAL#${principal}`,
    "PROJECT#WORK",
  ))!;
  const readyBot = (await db.get<Bot>(botRegistry, botKey(bot.id)))!;
  const secrets = new ProjectSecrets(
    db,
    bridge,
    async (p, m, b, f, v, expiry) => {
      minted++;
      assert.equal(p.value.slug, "WORK");
      assert.equal(m.value.principal, principal);
      assert.equal(b?.value.id, bot.id);
      assert.equal(f, fileId);
      assert.equal(v, versionId);
      assert.equal(expiry, 900);
      if (denyFile) throw Object.assign(new Error("no role"), { status: 403 });
      return {
        fileId,
        versionId,
        filename: "approved.mp4",
        contentType: wrongType ? "image/png" : "video/mp4",
        size: 64,
        sha256: "a".repeat(64),
        downloadUrl: token,
        expiresAt: new Date().toISOString(),
      };
    },
  );
  const parameters = { fileId, versionId, caption: "approved" };
  const request = (operation: string, extra = {}) =>
    secrets.handle(
      {
        method: "POST",
        path: `/agent/v1/projects/WORK/secrets/${id}/use`,
        principal,
        origin: "agent",
        headers: {},
        body: { operation, parameters: { ...parameters, ...extra } },
      },
      project,
      membership,
      readyBot,
      [id, "use"],
    );
  assert.equal(
    useInput.safeParse({
      operation: "instagram.publish_reel",
      parameters: { ...parameters, source: { downloadUrl: token } },
    }).success,
    false,
  );
  await assert.rejects(request("instagram.publish_reel"), { status: 403 });
  assert.equal(minted, 0);
  assert.equal(
    (
      await call(
        "PUT",
        path + "/grants/" + bot.id,
        {
          ...noSecretGrant(),
          use: true,
          allowedOperations: ["instagram.publish_reel"],
        },
        1,
      )
    ).status,
    200,
  );
  await assert.rejects(request("facebook.publish_reel"), { status: 403 });
  assert.equal(minted, 0);
  await assert.rejects(
    request("instagram.publish_reel", { downloadUrl: token }),
    { status: 400 },
  );
  assert.equal(minted, 0);
  denyFile = true;
  await assert.rejects(request("instagram.publish_reel"), { status: 403 });
  assert.equal(dispatched, 0);
  denyFile = false;
  wrongType = true;
  await assert.rejects(request("instagram.publish_reel"), { status: 400 });
  assert.equal(dispatched, 0);
  wrongType = false;
  const result = await request("instagram.publish_reel");
  assert.equal(result.status, 200);
  assert.equal(result.body.result.status, "pending");
  assert.ok(!JSON.stringify(result).includes(token));
  assert.ok(!JSON.stringify([...db.rows]).includes(token));
  leak = true;
  await assert.rejects(request("instagram.publish_reel"), { status: 502 });
  assert.equal(dispatched, 2);
});

test("OAuth grants isolate two sessions of the same member and remain revocable",async()=>{
  const {service,call,path,id}=await setup(new SyntheticVault());
  const root="/projects/WORK/secrets";
  const a="oauth-"+"a".repeat(64), b="oauth-"+"b".repeat(64);
  const send=(secretAgent:string,tail:string,body?:unknown,method="POST")=>service.handle({
    method,path:"/api/v1"+root+tail,body,principal:admin,origin:"mcp",secretAgent,headers:{}});
  assert.equal((await call("POST",root+"/provision")).status,200);
  assert.equal((await call("POST",root,{id,name:"fixture"})).status,201);
  assert.equal((await call("PUT",path+"/value",{fields:{token:marker}},0)).status,200);
  for(const login of [a,b]){
    assert.equal((await send(login,"/enroll",{label:"Codex"})).status,200);
    assert.equal((await send(login,"/"+id+"/value/reveal")).status,403);
  }
  const url=path+"/grants/"+a;
  assert.equal((await call("PUT",url,{...noSecretGrant(),read:true},1)).status,200);
  assert.equal((await send(a,"/"+id+"/value/reveal")).status,403);
  assert.equal((await call("PUT",url,{...noSecretGrant(),read:true,modelReadable:true},2)).status,200);
  assert.equal((await send(a,"/"+id+"/value/reveal")).body.fields.token,marker);
  assert.equal((await send(b,"/"+id+"/value/reveal")).status,403);
  assert.equal((await send(b,"/granted",undefined,"GET")).body.items.length,0);
  assert.equal((await send(a,"/"+id+"/value",{},"PUT")).status,403);
  assert.equal((await call("PUT",url,noSecretGrant(),3)).status,200);
  assert.equal((await send(a,"/"+id+"/value/reveal")).status,403);
});
