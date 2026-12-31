import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { Service, type Request } from "../src/api/service.js";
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
  runnerRoleArn,
  type Bot,
} from "../src/bots/model.js";
import {
  agentBossDirectoryKey,
  agentBossDirectoryLifetime,
} from "../src/bots/agent-boss-directory.js";
import { synchronizeBot, type BotRoles } from "../src/bots/sync.js";
import { MemoryDirectory } from "../src/groups/memory.js";
import {
  attributionLabel,
  type AuditEvent,
  type WorkItem,
} from "../src/shared/model.js";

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
    actor?: Pick<Request, "userName" | "agentName" | "origin">,
  ) =>
    service.handle({
      method,
      path: `/${principal.startsWith("iam:") ? "agent" : "api"}/v1${path}`,
      body,
      principal,
      ...actor,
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

test("agent bosses are exact Slack identities chosen only by a DNT administrator", async () => {
  const { db, request, read } = setup();
  const chat = {
    label: "ChatGPT",
    teamId: "T012345678",
    appId: "A012345678",
    userId: "U012345678",
    botId: null,
  };
  const jarvis = {
    label: "Self",
    teamId: chat.teamId,
    appId: "A012345679",
    userId: "U012345679",
    botId: "B012345678",
  };
  const input = {
    name: "Builder",
    soul: "",
    bosses: [boss],
    agentBosses: [chat, jarvis],
  };
  const directoryRow = {
    pk: botRegistry,
    sk: agentBossDirectoryKey,
    version: 1,
    value: {
      teamId: chat.teamId,
      checkedAt: Date.now(),
      candidates: [chat, jarvis],
    },
  };
  await db.commit([{ row: directoryRow, expected: null }]);
  const candidates = await request("GET", "/bots/agent-boss-candidates");
  assert.deepEqual(candidates.body, { available: true, items: [chat, jarvis] });
  assert.equal(
    (
      await request(
        "GET",
        "/bots/agent-boss-candidates",
        undefined,
        undefined,
        boss,
      )
    ).status,
    403,
  );
  assert.equal(
    (
      await request("POST", "/bots", {
        ...input,
        agentBosses: [{ ...chat, userId: "U123456789" }],
      })
    ).status,
    400,
  );

  for (const agentBosses of [
    [{ ...chat, appId: "*" }],
    [{ ...chat, teamId: "T" }],
    [{ ...chat, userId: "cognito:teammate" }],
    [{ ...jarvis, botId: "U012345678" }],
    [{ ...chat, botId: undefined }],
    [chat, { ...chat, label: "Duplicate" }],
  ]) {
    const result = await request("POST", "/bots", { ...input, agentBosses });
    assert.equal(result.status, 400);
  }
  assert.equal(
    (await request("POST", "/bots", input, undefined, boss)).status,
    403,
  );
  const created = await request("POST", "/bots", input);
  assert.equal(created.status, 202);
  const bot: Bot = created.body;
  assert.deepEqual(bot.agentBosses, [chat, jarvis]);
  await synchronizeBot(
    db,
    { provision: async () => fakeProfile, remove: async () => {} },
    bot.id,
  );
  const ready = await read(bot.id);
  const url = `/bots/${bot.id}`;
  assert.equal(
    (await request("GET", url, undefined, undefined, boss)).status,
    200,
  );
  assert.equal(
    (await request("PATCH", url, { agentBosses: [] }, ready.version, boss))
      .status,
    403,
  );
  assert.equal(
    (await request("PATCH", url, { agentBosses: [chat] }, ready.version, boss))
      .status,
    403,
  );
  const botPrincipal = `iam:${bot.roleArn}`;
  assert.equal(
    (await request("GET", url, undefined, undefined, botPrincipal)).status,
    403,
  );
  assert.equal(
    (
      await request(
        "PATCH",
        url,
        { agentBosses: [chat] },
        ready.version,
        botPrincipal,
      )
    ).status,
    403,
  );
  assert.equal(
    (
      await request(
        "GET",
        url,
        undefined,
        undefined,
        `iam:${runnerRoleArn(account)}`,
      )
    ).status,
    403,
  );
  const updated = await request(
    "PATCH",
    url,
    { agentBosses: [jarvis] },
    ready.version,
  );
  assert.equal(updated.status, 200);
  assert.deepEqual(updated.body.bosses, [boss]);
  assert.deepEqual(updated.body.agentBosses, [jarvis]);
  const named = await request(
    "PATCH",
    url,
    { name: "Renamed" },
    updated.body.version,
    boss,
  );
  assert.equal(named.status, 200);
  assert.deepEqual(
    named.body.agentBosses,
    [jarvis],
    "human profile edits preserve agent grants",
  );
  // A stale directory blocks new grants, but not preserving or removing existing grants.
  await db.commit([
    {
      row: {
        ...directoryRow,
        version: 2,
        value: {
          ...directoryRow.value,
          checkedAt: Date.now() - agentBossDirectoryLifetime,
        },
      },
      expected: 1,
    },
  ]);
  assert.deepEqual((await request("GET", "/bots/agent-boss-candidates")).body, {
    available: false,
    items: [],
  });
  assert.equal(
    (
      await request(
        "PATCH",
        url,
        { agentBosses: [chat, jarvis] },
        named.body.version,
      )
    ).status,
    409,
  );
  const cleared = await request(
    "PATCH",
    url,
    { agentBosses: [] },
    named.body.version,
  );
  assert.equal(cleared.status, 200);
  assert.deepEqual(cleared.body.agentBosses, []);
  assert.deepEqual(cleared.body.bosses, [boss]);
});

test("managed bots stamp the registry identity on DNT records and activity", async () => {
  const { db, request, create, read } = setup();
  const bot = (await create()).body as Bot;
  await synchronizeBot(db, { provision: async () => fakeProfile, remove: async () => {} }, bot.id);
  const principal = `iam:${bot.roleArn}`;
  await request("POST", "/projects", { slug: "WORK", name: "Work" });
  await request("POST", `/bots/${bot.id}/projects/WORK`, { role: "Maintainer" });
  const parentId = await addEpic(request, "WORK");
  const asBot = (method: string, path: string, body: unknown, version?: number) =>
    request(method, path, body, version, principal, randomUUID(), {
      userName: "Erick Brown",
      agentName: "Jarvis",
      origin: "mcp",
    });
  const builder = { principal, userName: "Builder", source: "agent" };
  const task = await asBot("POST", "/projects/WORK/items", {
    kind: "Task", title: "Verify the report", parentId, assignee: principal,
  });
  assert.equal(task.status, 201);
  assert.deepEqual(task.body.attribution, builder);
  assert.equal(task.body.assigneeName, "Builder");
  const path = `/projects/WORK/items/${task.body.id}`;
  const comment = await asBot("POST", `${path}/comments`, { content: "Initial results." });
  assert.equal(comment.status, 201);
  assert.deepEqual(comment.body.attribution, builder);
  const document = await asBot("POST", "/projects/WORK/docs/User", { title: "Report", content: "Draft" });
  assert.equal(document.status, 201);
  assert.deepEqual(document.body.attribution, builder);

  const profile = await read(bot.id);
  const renamed = await request("PATCH", `/bots/${bot.id}`, { name: "Reviewer" }, profile.version, boss);
  assert.equal(renamed.status, 200);
  const reviewer = { ...builder, userName: "Reviewer" };
  const edited = await asBot("PATCH", `${path}/comments/${comment.body.id}`, { content: "Verified results." }, 1);
  assert.equal(edited.status, 200);
  assert.deepEqual(edited.body.attribution, builder);
  assert.deepEqual(edited.body.editAttribution, reviewer);
  const delivered = await asBot("PATCH", path, { state: "Done" }, 1);
  assert.equal(delivered.status, 200);
  assert.deepEqual(delivered.body.attribution, reviewer);
  const revisedDocument = await asBot("PATCH", `/projects/WORK/docs/User/${document.body.id}`, { content: "Verified" }, 1);
  assert.equal(revisedDocument.status, 200);
  assert.deepEqual(revisedDocument.body.attribution, reviewer);

  for (const endpoint of ["assignees", "members"]) {
    const listing = await request("GET", `/projects/WORK/${endpoint}`);
    assert.equal(listing.body.items.find((member: { principal: string }) => member.principal === principal)?.name, "Reviewer");
  }
  const revision = (await request("GET", `${path}/revisions/1`)).body;
  assert.deepEqual(revision.attribution, builder);
  assert.equal(revision.assignee, principal);
  assert.equal(revision.assigneeName, "Reviewer");
  assert.equal((await request("GET", path)).body.assigneeName, "Reviewer");
  assert.equal(
    (await request("GET", "/projects/WORK/items")).body.items.find(
      (item: WorkItem) => item.id === task.body.id,
    )?.assigneeName,
    "Reviewer",
  );
  const identity = await request("GET", "/me", undefined, undefined, principal);
  assert.deepEqual(identity.body, {
    principal,
    name: "Reviewer",
    isDntAdmin: false,
    canCreateProject: false,
  });
  const audit: AuditEvent[] = (await request("GET", "/projects/WORK/audit")).body
    .items;
  const grant = audit.find(
    (event) => event.action === "membership.set" && event.target === principal,
  );
  assert.equal(grant?.targetName, "Reviewer");
  const actors = audit.filter((event: { principal: string }) => event.principal === principal);
  assert.equal(actors.length, 6);
  assert.deepEqual(actors.find((event: { action: string }) => event.action === "comment.created")?.attribution, builder);
  assert.deepEqual(actors.find((event: { action: string }) => event.action === "comment.updated")?.attribution, reviewer);

  const historical = await db.get<WorkItem>(
    "PROJECT#WORK",
    `ITEM_REV#${task.body.id}#000000000001`,
  );
  assert.ok(historical);
  await db.commit([
    {
      row: {
        ...historical,
        version: historical.version + 1,
        value: {
          ...historical.value,
          attribution: { ...builder, userName: principal },
        },
      },
      expected: historical.version,
    },
  ]);
  const legacy = (await request("GET", `${path}/revisions/1`)).body as WorkItem;
  assert.equal(legacy.attribution.principal, principal);
  assert.equal(legacy.attribution.userName, principal);
  assert.equal(attributionLabel(legacy.attribution), "Reviewer");
});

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
