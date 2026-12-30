import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { MemoryBlobs, MemoryStore } from "../src/api/store.js";
import { Service } from "../src/api/service.js";
import { MemoryDirectory } from "../src/groups/memory.js";
import {
  avatarPrompt,
  generateAvatar,
  IntegrationError,
  SlackClient,
  type SlackWorkspace,
} from "../src/bots/integration-clients.js";
import {
  avatarKey,
  integrationKey,
  slackMessagingVersion,
  type BotIntegration,
} from "../src/bots/integrations.js";
import {
  avatarDraftKey,
  generateAvatarDraft,
  type AvatarDraft,
} from "../src/bots/avatar-drafts.js";
import { botKey, botRegistry, runnerRoleArn, type Bot } from "../src/bots/model.js";
import { reconcileIntegration } from "../src/bots/reconcile-integrations.js";
import { runnerSlackAccess } from "../src/bots/slack-access.js";
import { synchronizeBot } from "../src/bots/sync.js";

const admin = "cognito:local-developer";
const boss = "cognito:teammate";
const channel = "C0123456789";
const slackUser = "U8765432101";

test("bot avatar previews remain private and only replace an avatar when applied", async () => {
  const db = new MemoryStore();
  const blobs = new MemoryBlobs();
  const service = new Service(db, blobs, new MemoryDirectory(false, [admin]));
  const call = (
    method: string,
    path: string,
    {
      principal = boss,
      body,
      key = randomUUID(),
    }: { principal?: string; body?: unknown; key?: string } = {},
  ) =>
    service.handle({
      method,
      path: "/api/v1" + path,
      body,
      principal,
      headers: { "idempotency-key": key },
    });
  const { id } = (
    await call("POST", "/bots", {
      principal: admin,
      body: { name: "Builder", soul: "", bosses: [boss] },
    })
  ).body as Bot;
  await synchronizeBot(
    db,
    { provision: async () => "profile", remove: async () => {} },
    id,
  );
  await blobs.put(avatarKey(id), "original-image");
  await db.commit([
    {
      row: {
        pk: botRegistry,
        sk: integrationKey(id),
        version: 1,
        value: { avatarReady: true },
      },
      expected: null,
    },
  ]);
  const avatar = `/bots/${id}/avatar`;
  const drafts = `/bots/${id}/avatar-drafts`;
  async function work(generate: () => Promise<string>) {
    const record = await db.get<AvatarDraft>(botRegistry, avatarDraftKey(id));
    assert.ok(record);
    await generateAvatarDraft(db, blobs, id, record, generate);
  }
  const current = async () => (await call("GET", avatar)).body;

  const key = randomUUID();
  const queued = await call("POST", drafts, { key });
  assert.equal(queued.status, 202);
  assert.deepEqual((await call("POST", drafts, { key })).body, queued.body);
  const first = `${drafts}/${queued.body.id}`;
  assert.equal((await call("GET", first)).body.status, "queued");
  assert.equal((await call("GET", first, { principal: admin })).status, 404);
  assert.equal((await call("POST", drafts, { principal: admin })).status, 409);
  assert.equal((await call("PATCH", first)).status, 409);

  let signalStarted!: () => void;
  let finishGeneration!: (image: string) => void;
  const started = new Promise<void>((resolve) => {
    signalStarted = resolve;
  });
  const generate = new Promise<string>((resolve) => {
    finishGeneration = resolve;
  });
  const inFlight = work(async () => {
    signalStarted();
    return generate;
  });
  await started;
  assert.equal((await call("GET", first)).body.status, "generating");
  assert.equal((await call("DELETE", first)).status, 204);
  finishGeneration("discarded-image");
  await inFlight;
  assert.equal((await call("GET", first)).status, 404);
  assert.equal((await current()).image, "original-image");

  const secondId = (await call("POST", drafts)).body.id;
  const second = `${drafts}/${secondId}`;
  await work(async () => "replacement-image");
  assert.equal((await call("GET", second)).body.image, "replacement-image");
  assert.equal((await current()).image, "original-image");
  const applied = await call("PATCH", second);
  assert.equal(applied.status, 200);
  assert.deepEqual((await call("PATCH", second)).body, applied.body);
  assert.deepEqual(await current(), {
    image: "replacement-image",
    avatarVersion: secondId,
  });
  assert.equal(
    (await call("GET", "/bots")).body.items[0].avatarVersion,
    secondId,
  );
});

test("Slack follows native DNT grant, revoke, project deletion and bot deletion", async () => {
  const db = new MemoryStore();
  const blobs = new MemoryBlobs();
  const service = new Service(db, blobs, new MemoryDirectory(false, [admin]));
  const call = (
    method: string,
    path: string,
    body?: unknown,
    version?: number,
    principal = admin,
  ) =>
    service.handle({
      method,
      path: "/api/v1" + path,
      body,
      principal,
      headers: {
        "idempotency-key": randomUUID(),
        ...(version === undefined ? {} : { "if-match": `"${version}"` }),
      },
    });
  const bot = (
    await call("POST", "/bots", {
      name: "Builder",
      soul: "An adventurous astronaut.",
      bosses: [boss],
    })
  ).body as Bot;
  await synchronizeBot(
    db,
    { provision: async () => "profile", remove: async () => {} },
    bot.id,
  );
  const ready = (await call("GET", `/bots/${bot.id}`)).body as Bot;

  for (const slug of ["FIRST", "SECOND"]) {
    assert.equal(
      (await call("POST", "/projects", { slug, name: slug })).status,
      201,
    );
    assert.equal(
      (
        await call(
          "PATCH",
          `/projects/${slug}/slack-channels`,
          { channels: [channel] },
          1,
        )
      ).status,
      200,
    );
    assert.equal(
      (
        await call("POST", `/projects/${slug}/members`, {
          principal: `iam:${bot.roleArn}`,
          role: "User",
        })
      ).status,
      201,
    );
  }

  const operations: string[] = [];
  let lostInvite = false;
  const workspace: SlackWorkspace = {
    teamId: "T123456",
    verify: async () => {},
    create: async () => {
      operations.push("create");
      return { appId: "A123456" };
    },
    update: async () => {},
    lookupBoss: async () => undefined,
    setIcon: async (_id, avatar) => {
      operations.push("icon");
      assert.equal(avatar, "encoded-avatar");
    },
    install: async () => {
      operations.push("install");
      return { botToken: "xoxb-test" };
    },
    identify: async () => slackUser,
    invite: async (id, user) => {
      operations.push(`invite:${id}:${user}`);
      lostInvite = true;
      throw new IntegrationError(
        "Slack returned no invitation response.",
        undefined,
        false,
      );
    },
    kick: async (id, user) => {
      operations.push(`kick:${id}:${user}`);
    },
    deleteApp: async () => {
      operations.push("delete");
    },
  };
  const secrets = {
    readBot: async () => undefined,
    saveBot: async () => {},
    deleteBot: async () => {
      operations.push("delete-secret");
    },
  };
  const path = `/bots/${bot.id}`;
  const run = async (current = ready) =>
    reconcileIntegration(db, blobs, current, secrets, workspace, undefined);
  // An independent Slack setup failure cannot block the avatar.
  await reconcileIntegration(
    db,
    blobs,
    ready,
    secrets,
    undefined,
    undefined,
    async () => "encoded-avatar",
  );
  assert.equal(
    (await call("GET", `${path}/avatar`, undefined, undefined, boss)).body
      .image,
    "encoded-avatar",
  );
  assert.equal(
    (
      await call(
        "GET",
        `${path}/avatar`,
        undefined,
        undefined,
        "cognito:stranger",
      )
    ).status,
    404,
  );
  await run();
  assert.ok(lostInvite);
  assert.deepEqual(operations, [
    "create",
    "icon",
    "install",
    `invite:${channel}:${slackUser}`,
  ]);

  const principal = encodeURIComponent(`iam:${bot.roleArn}`);
  assert.equal(
    (await call("DELETE", `/projects/FIRST/members/${principal}`, undefined, 1))
      .status,
    204,
  );
  await run();
  assert.ok(operations.every((entry) => !entry.startsWith("kick:")));
  const second = await call("GET", "/projects/SECOND");
  assert.equal(
    (await call("DELETE", "/projects/SECOND", undefined, second.body.version))
      .status,
    202,
  );
  await run();
  assert.equal(operations.at(-1), `kick:${channel}:${slackUser}`);
  await run();
  assert.equal(
    operations.filter((entry) => entry.startsWith("kick:")).length,
    1,
  );

  const deletion = await call("DELETE", path, undefined, ready.version);
  assert.equal(deletion.status, 202);
  await run(deletion.body);
  assert.deepEqual(operations.slice(-2), ["delete", "delete-secret"]);
  assert.equal(
    (await call("GET", `${path}/integrations`)).body.slack,
    "removed",
  );
});

test("a lost Slack create response never creates a duplicate app", async () => {
  const db = new MemoryStore();
  const blobs = new MemoryBlobs();
  const id = randomUUID();
  const bot = { id, status: "ready", name: "Builder" } as Bot;
  await db.commit([
    {
      row: {
        pk: botRegistry,
        sk: integrationKey(id),
        value: { avatarReady: true },
        version: 1,
      },
      expected: null,
    },
    {
      row: { pk: botRegistry, sk: `BOT#${id}`, value: bot, version: 1 },
      expected: null,
    },
  ]);
  let creates = 0;
  const workspace = {
    teamId: "T123456",
    create: async () => {
      creates++;
      throw new IntegrationError("Transport failed.", undefined, false);
    },
  } as unknown as SlackWorkspace;
  const secrets = {
    readBot: async () => undefined,
    saveBot: async () => {},
    deleteBot: async () => {},
  };
  await reconcileIntegration(db, blobs, bot, secrets, workspace, undefined);
  await reconcileIntegration(db, blobs, bot, secrets, workspace, undefined);
  const state = await db.get<BotIntegration>(botRegistry, integrationKey(id));
  assert.equal(creates, 1);
  assert.match(state!.value.slackError!, /needs review/);
});

test("the provider requests a cartoon PNG using the bot name and SOUL.md", async () => {
  const png = Buffer.alloc(24);
  png.set(Buffer.from("89504e470d0a1a0a", "hex"));
  png.write("IHDR", 12);
  png.writeUInt32BE(1024, 16);
  png.writeUInt32BE(1024, 20);
  const data = png.toString("base64");
  const avatar = await generateAvatar(
    "fake",
    { name: "Builder", soul: "Astronaut" },
    async (_url, request) => {
      const body = JSON.parse(String(request?.body));
      assert.match(body.prompt, /cartoon/);
      assert.match(body.prompt, /"name":"Builder"/);
      assert.match(body.prompt, /"SOUL.md":"Astronaut"/);
      return Response.json({ data: [{ b64_json: data }] });
    },
  );
  assert.equal(avatar, data);
});

test("a full-size SOUL.md fits the Images API prompt while retaining valid JSON", () => {
  const soul = 'Astronaut 🛰️ "\n'.repeat(2000).slice(0, 32_000);
  const result = avatarPrompt({ name: "Builder", soul });
  assert.ok(result.length <= 32_000);
  const reference = JSON.parse(result.split("\n\n").at(-1)!);
  assert.equal(reference.name, "Builder");
  assert.ok(reference["SOUL.md"].length < soul.length);
  assert.ok(soul.startsWith(reference["SOUL.md"]));
});

test("Slack treats a missing manager and a missing target as different kick outcomes", async () => {
  let present = true;
  const slack = new SlackClient(
    "T123456",
    "xoxp-test",
    async (request, init) => {
      const url = new URL(String(request));
      if (url.pathname.endsWith("conversations.kick"))
        return Response.json({ ok: false, error: "not_in_channel" });
      assert.equal(init?.method, "GET");
      assert.equal(url.searchParams.get("channel"), channel);
      return Response.json({ ok: true, members: present ? [slackUser] : [] });
    },
  );
  await assert.rejects(slack.kick(channel, slackUser), /not_in_channel/);
  present = false;
  await slack.kick(channel, slackUser);
});

test("runner Slack policy uses current project grants and current, verified boss mappings", async () => {
  const db = new MemoryStore();
  const id = randomUUID();
  const boss = "cognito:current";
  const former = "cognito:former";
  const roleArn = `arn:aws:iam::123456789012:role/dnt/bots/dnt-bot-${id}`;
  const agent = {
    label: "App-mediated",
    teamId: "T012345678",
    appId: "A012345679",
    userId: "U012345679",
    botId: null,
  };
  const otherTeam = {
    ...agent,
    label: "Other workspace",
    teamId: "T112345678",
  };
  const bot = {
    id,
    roleArn,
    bosses: [boss],
    agentBosses: [agent, otherTeam],
  } as Bot;
  const botChannel = "C0123456789";
  const unrelated = "C1123456789";
  const now = Date.now();
  const state = {
    slack: {
      teamId: "T012345678",
      appId: "A012345678",
      userId: "U012345678",
      messagingVersion: slackMessagingVersion,
      channels: [botChannel, unrelated],
      dm: {
        checkedAt: now,
        bosses: [boss, former],
        users: { [boss]: "U012345679", [former]: "U012345680" },
      },
    },
  };
  const grants = ["FIRST", "SECOND"].flatMap((project, i) => [
    {
      row: {
        pk: `PRINCIPAL#iam:${roleArn}`,
        sk: `PROJECT#${project}`,
        version: 1,
        value: { project },
      },
      expected: null,
    },
    {
      row: {
        pk: `PROJECT#${project}`,
        sk: "META",
        version: 1,
        value: {
          slackChannels: [botChannel],
          slackGeneralConversation: i === 0,
        },
      },
      expected: null,
    },
  ]);
  await db.commit([
    ...grants,
    {
      row: {
        pk: botRegistry,
        sk: integrationKey(id),
        value: state,
        version: 1,
      },
      expected: null,
    },
  ]);
  const shared = await runnerSlackAccess(db, bot, now);
  await db.commit([
    {
      row: {
        pk: botRegistry,
        sk: botKey(id),
        version: 1,
        value: {
          ...bot,
          name: "Builder",
          status: "ready",
          profileArn: "profile",
        },
      },
      expected: null,
    },
  ]);
  const service = new Service(
    db,
    new MemoryBlobs(),
    new MemoryDirectory(false, [admin]),
    "https://example.test",
    "123456789012",
  );
  const response = await service.handle({
    method: "GET",
    path: "/agent/v1/runner/bots",
    principal: `iam:${runnerRoleArn("123456789012")}`,
    headers: {},
  });
  assert.equal(response.status, 200);
  assert.deepEqual(response.body.items[0].slack, shared);
  assert.deepEqual(shared?.channels, [
    { id: botChannel, generalConversation: false },
  ]);
  assert.deepEqual(shared?.dmUsers, ["U012345679"]);
  assert.deepEqual(shared?.agentBosses, [agent]);
  const legacy = await runnerSlackAccess(
    db,
    { ...bot, agentBosses: undefined },
    now,
  );
  assert.deepEqual(legacy?.agentBosses, []);
  const malformed = await runnerSlackAccess(
    db,
    { ...bot, agentBosses: [{ ...agent, botId: "invalid" }] },
    now,
  );
  assert.deepEqual(malformed?.agentBosses, []);
  const revoked = await runnerSlackAccess(db, { ...bot, agentBosses: [] }, now);
  assert.deepEqual(revoked?.agentBosses, []);
  await db.commit([{ row: grants[2].row, expected: 1, remove: true }]);
  const remaining = await runnerSlackAccess(db, bot, now + 11 * 60_000);
  assert.deepEqual(remaining?.channels, [
    { id: botChannel, generalConversation: true },
  ]);
  assert.deepEqual(remaining?.dmUsers, []);
  assert.deepEqual(
    remaining?.agentBosses,
    [agent],
    "agent tuples do not depend on cached human lookup",
  );
});
