import assert from "node:assert/strict";
import { randomUUID, createHash } from "node:crypto";
import test from "node:test";
import { Service, type Request } from "../src/api/service.js";
import { MemoryBlobs, MemoryStore } from "../src/api/store.js";
import { MemoryDirectory } from "../src/groups/memory.js";
import { synchronizeBot } from "../src/bots/sync.js";
import type { Bot } from "../src/bots/model.js";
import { SyntheticVault } from "../src/api/synthetic-vault.js";
import { noSecretGrant } from "../src/shared/secrets.js";
import type { VaultBridge, VaultRequest } from "../src/api/vault-bridge.js";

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
  return { call, db, blobs, bot, principal, id, path };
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
