import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { Service } from "../src/api/service.js";
import { authenticate } from "../src/api/auth.js";
import {
  Conflict,
  MemoryBlobs,
  MemoryStore,
  type Check,
  type Write,
} from "../src/api/store.js";
import {
  botKey,
  botRegistry,
  managedBotSession,
  type Bot,
} from "../src/bots/model.js";
import { synchronizeBot, type BotRoles } from "../src/bots/sync.js";
import { MemoryDirectory } from "../src/groups/memory.js";

const admin = "cognito:local-developer";
const boss = "cognito:teammate";
const account = "123456789012";
function checkpoint() {
  let release!: () => void;
  const promise = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { promise, release };
}
async function addEpic(
  request: ReturnType<typeof setup>["request"],
  project: string,
) {
  const path = `/projects/${project}/items`;
  const initiative = await request("POST", path, {
    title: "Initiative",
    kind: "Initiative",
  });
  assert.equal(initiative.status, 201);
  const epic = await request("POST", path, {
    title: "Epic",
    kind: "Epic",
    parentId: initiative.body.id,
  });
  assert.equal(epic.status, 201);
  return epic.body.id as string;
}
const fakeProfile = "arn:aws:rolesanywhere:us-east-2:123456789012:profile/test";

function setup(db = new MemoryStore()) {
  const service = new Service(
    db,
    new MemoryBlobs(),
    new MemoryDirectory(false, [admin]),
    "https://example.test",
    account,
  );
  const request = (
    method: string,
    path: string,
    body?: unknown,
    version?: number,
    principal = admin,
    key = randomUUID(),
  ) =>
    service.handle({
      method,
      path: `/${principal.startsWith("iam:") ? "agent" : "api"}/v1${path}`,
      body,
      principal,
      headers: {
        "idempotency-key": key,
        ...(version !== undefined ? { "if-match": `"${version}"` } : {}),
      },
    });
  const create = (key = randomUUID()) =>
    request(
      "POST",
      "/bots",
      { name: "Builder", soul: "Deliver verified changes.", bosses: [boss] },
      undefined,
      admin,
      key,
    );
  const read = async (id: string) =>
    (await request("GET", `/bots/${id}`)).body as Bot;
  return { db, request, create, read };
}

test("bot enrollment is idempotent and grants standing access to a project", async () => {
  const { db, request, create, read } = setup();
  assert.equal(
    (
      await request(
        "POST",
        "/bots",
        { name: "Builder", soul: "", bosses: [boss] },
        undefined,
        boss,
      )
    ).status,
    403,
  );
  const key = randomUUID();
  const created = await create(key);
  assert.equal(created.status, 202);
  const bot: Bot = created.body;
  assert.equal(bot.status, "provisioning");
  assert.equal((await create(key)).body.id, bot.id);
  const principal = `iam:${bot.roleArn}`;
  assert.equal(
    (await request("GET", "/me", undefined, undefined, principal)).status,
    403,
  );

  let provisions = 0;
  const roles: BotRoles = {
    provision: async () => {
      provisions++;
      return fakeProfile;
    },
    remove: async () => {},
  };
  await synchronizeBot(db, roles, bot.id);
  await synchronizeBot(db, roles, bot.id);
  assert.equal(provisions, 1);
  const ready = await read(bot.id);
  assert.equal(ready.status, "ready");
  assert.equal(ready.profileArn, fakeProfile);
  assert.deepEqual(
    (await request("GET", "/bots/self", undefined, undefined, principal)).body,
    {
      id: bot.id,
      name: bot.name,
      soul: bot.soul,
      bosses: bot.bosses,
      codexHosts: [],
      version: ready.version,
    },
  );
  assert.equal((await request("GET", "/bots/self")).status, 403);
  const arn = `arn:aws:sts::${account}:assumed-role/dnt-bot-${bot.id}/cert-session`;
  assert.deepEqual(managedBotSession(arn), { id: bot.id, account });
  const event = {
    rawPath: "/agent/v1/me",
    requestContext: { authorizer: { iam: { userArn: arn } } },
  };
  assert.throws(
    () => authenticate(event, { issuer: "", clientId: "", agentRoles: [] }),
    { status: 403 },
  );
  assert.equal(
    authenticate(event, {
      issuer: "",
      clientId: "",
      agentRoles: [ready.roleArn],
    }),
    principal,
  );

  for (const slug of ["WORK", "OTHER"]) {
    assert.equal(
      (await request("POST", "/projects", { slug, name: slug })).status,
      201,
    );
  }
  const grantPath = `/bots/${bot.id}/projects/WORK`;
  assert.equal(
    (await request("POST", grantPath, { role: "Administrator" })).status,
    400,
  );
  const grant = await request("POST", grantPath, { role: "Maintainer" });
  assert.equal(grant.status, 201);
  assert.equal(
    (
      await request(
        "GET",
        "/projects/OTHER/items",
        undefined,
        undefined,
        principal,
      )
    ).status,
    404,
  );

  const parentId = await addEpic(request, "WORK");
  for (const title of ["Fix the first bug", "Fix the second bug"]) {
    const task = await request(
      "POST",
      "/projects/WORK/items",
      { kind: "Task", title, state: "Implement", parentId },
      undefined,
      principal,
    );
    assert.equal(task.status, 201);
    assert.equal(task.body.updatedBy, principal);
    const delivered = await request(
      "PATCH",
      `/projects/WORK/items/${task.body.id}`,
      { state: "Done" },
      task.body.version,
      principal,
    );
    assert.equal(delivered.status, 200);
    assert.equal(delivered.body.state, "Done");
  }

  const profileEdit = await request(
    "PATCH",
    `/bots/${bot.id}`,
    { name: "New name" },
    ready.version,
    boss,
  );
  assert.equal(profileEdit.status, 200);
  assert.equal(profileEdit.body.roleArn, bot.roleArn);
  assert.equal(
    (
      await request(
        "PATCH",
        `/bots/${bot.id}`,
        { bosses: [admin] },
        profileEdit.body.version,
        boss,
      )
    ).status,
    403,
  );
  assert.equal(
    (await request("DELETE", grantPath, undefined, grant.body.version)).status,
    204,
  );
  assert.equal(
    (
      await request(
        "GET",
        "/projects/WORK/items",
        undefined,
        undefined,
        principal,
      )
    ).status,
    404,
  );

  let deletions = 0;
  roles.remove = async (deleting) => {
    assert.equal(deleting.profileArn, fakeProfile);
    deletions++;
  };
  const deleted = await request(
    "DELETE",
    `/bots/${bot.id}`,
    undefined,
    profileEdit.body.version,
  );
  assert.equal(deleted.status, 202);
  assert.equal(deleted.body.status, "deleting");
  assert.equal(
    (await request("GET", "/me", undefined, undefined, principal)).status,
    403,
  );
  await synchronizeBot(db, roles, bot.id);
  await synchronizeBot(db, roles, bot.id);
  assert.equal(deletions, 1);
  assert.equal((await read(bot.id)).status, "deleted");
});

test("deletion during provisioning wins and cleanup is retried after failure", async () => {
  const { db, create, request, read } = setup();
  const bot: Bot = (await create()).body;
  const started = checkpoint();
  const finish = checkpoint();
  let failures = 0;
  const roles: BotRoles = {
    async provision() {
      started.release();
      await finish.promise;
      return fakeProfile;
    },
    async remove() {
      if (failures++ === 0) throw new Error("Transient AWS error");
    },
  };
  const inFlight = synchronizeBot(db, roles, bot.id);
  await started.promise;
  assert.equal(
    (await request("DELETE", `/bots/${bot.id}`, undefined, bot.version)).status,
    202,
  );
  finish.release();
  await inFlight;
  assert.equal((await read(bot.id)).status, "deleting");
  await assert.rejects(
    synchronizeBot(db, roles, bot.id),
    /Transient AWS error/,
  );
  assert.equal((await read(bot.id)).status, "deleting");
  assert.match((await read(bot.id)).error!, /IAM role synchronization failed/);
  assert.equal(
    (await request("POST", `/bots/${bot.id}/reconcile`)).status,
    202,
  );
  await synchronizeBot(db, roles, bot.id);
  assert.equal((await read(bot.id)).status, "deleted");
});

test("a bot write loses its transaction if enrollment is revoked before commit", async () => {
  const reached = checkpoint();
  const release = checkpoint();
  const db = new (class extends MemoryStore {
    override async commit(writes: Write[], checks: Check[] = []) {
      if (
        checks.some(
          (check) => check.pk === botRegistry && check.sk === botKey(id),
        )
      ) {
        reached.release();
        await release.promise;
      }
      return super.commit(writes, checks);
    }
  })();
  let id = "";
  const { create, request, read } = setup(db);
  const bot: Bot = (await create()).body;
  await synchronizeBot(
    db,
    { provision: async () => fakeProfile, remove: async () => {} },
    bot.id,
  );
  await request("POST", "/projects", { slug: "RACE", name: "Race" });
  const parentId = await addEpic(request, "RACE");
  await request("POST", `/bots/${bot.id}/projects/RACE`, {
    role: "Maintainer",
  });

  id = bot.id;
  const principal = `iam:${bot.roleArn}`;
  const inFlight = request(
    "POST",
    "/projects/RACE/items",
    { title: "Revoked write", kind: "Task", parentId },
    undefined,
    principal,
  );
  const winner = await Promise.race([
    reached.promise.then(() => "commit"),
    inFlight.then((result) => result.status),
  ]);
  assert.equal(winner, "commit");
  const current = await read(id);
  assert.equal(
    (await request("DELETE", `/bots/${id}`, undefined, current.version)).status,
    202,
  );
  release.release();
  assert.equal((await inFlight).status, 403);
  assert.equal(
    (await request("GET", "/projects/RACE/items")).body.items.some(
      (item: { title: string }) => item.title === "Revoked write",
    ),
    false,
  );
});

test("a transient lifecycle transaction conflict keeps the worker retryable", async () => {
  let failUpdate = true;
  const db = new (class extends MemoryStore {
    override async commit(writes: Write[], checks: Check[] = []) {
      if (
        failUpdate &&
        writes.some(({ row }) => row.value.status === "ready")
      ) {
        failUpdate = false;
        throw new Conflict();
      }
      return super.commit(writes, checks);
    }
  })();
  const { create, read } = setup(db);
  const bot: Bot = (await create()).body;
  const roles = { provision: async () => fakeProfile, remove: async () => {} };
  await assert.rejects(synchronizeBot(db, roles, bot.id), Conflict);
  assert.equal((await read(bot.id)).status, "provisioning");
  await synchronizeBot(db, roles, bot.id);
  assert.equal((await read(bot.id)).status, "ready");
});
