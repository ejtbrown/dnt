import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { Service } from "../src/api/service.js";
import { MemoryBlobs, MemoryStore } from "../src/api/store.js";
import {
  botMailbox,
  resolveMailRecipient,
} from "../src/bots/mail-addresses.js";
import { BotInboxes, indexReceivedMail } from "../src/bots/mail.js";
import type { Bot } from "../src/bots/model.js";
import { synchronizeBot } from "../src/bots/sync.js";
import { MemoryDirectory } from "../src/groups/memory.js";

const domain = "dnt.ejtbrown.com";
const admin = "cognito:local-developer";
const boss = "cognito:teammate";

function fixture() {
  const registry = new MemoryStore();
  const inbox = new MemoryStore();
  const inboxes = new BotInboxes(inbox, async (id) => `Test body for ${id}`);
  const service = new Service(
    registry,
    new MemoryBlobs(),
    new MemoryDirectory(false, [admin]),
    `https://${domain}`,
    "123456789012",
    true,
    { domain, inboxes },
  );
  const request = (
    principal: string,
    path: string,
    method = "GET",
    query?: Record<string, string>,
    body?: unknown,
    version?: number,
  ) =>
    service.handle({
      principal,
      path: principal.startsWith("iam:")
        ? `/agent/v1${path}`
        : `/api/v1${path}`,
      method,
      query,
      body,
      headers: {
        "idempotency-key": randomUUID(),
        "if-match": version === undefined ? undefined : `"${version}"`,
      },
    });
  const create = async (name: string) => {
    const result = await request(admin, "/bots", "POST", undefined, {
      name,
      soul: "",
      bosses: [boss],
    });
    assert.equal(result.status, 202);
    const bot = result.body as Bot;
    await synchronizeBot(
      registry,
      { provision: async () => "test-profile", remove: async () => {} },
      bot.id,
    );
    return (await request(admin, `/bots/${bot.id}`)).body as Bot;
  };
  return { registry, inbox, request, create };
}

test("tagged and administrative addresses follow the mailbox through renames and collisions", async () => {
  const { registry, request, create } = fixture();
  const bot = await create("CodeMonkey");
  const mailbox = (await botMailbox(registry, bot.id))!.value;
  assert.match(mailbox.canonical, /^bot-[a-f0-9]{32}$/);
  const renamed = await request(
    boss,
    `/bots/${bot.id}`,
    "PATCH",
    undefined,
    { name: "BuildMonkey" },
    bot.version,
  );
  assert.equal(renamed.status, 200);
  const conflictingBot = await create("CodeMonkey");
  assert.notEqual(
    (await botMailbox(registry, conflictingBot.id))!.value.alias,
    "codemonkey",
  );
  for (const address of [
    `${mailbox.canonical}@${domain}`,
    `codemonkey+test123@${domain}`,
    `buildmonkey+Test.42@${domain}`,
  ]) {
    const match = await resolveMailRecipient(registry, address, domain);
    assert.equal(match?.botId, bot.id);
    assert.equal(match?.administrator, false);
  }
  for (const alias of ["codemonkey-admin", "buildmonkey-admin"]) {
    const match = await resolveMailRecipient(
      registry,
      `${alias}@${domain}`,
      domain,
    );
    assert.equal(match?.botId, bot.id);
    assert.equal(match?.administrator, true);
  }
  assert.equal(
    await resolveMailRecipient(
      registry,
      `codemonkey-admin+test@${domain}`,
      domain,
    ),
    undefined,
  );
  assert.equal(
    await resolveMailRecipient(
      registry,
      "codemonkey+test@ejtbrown.com",
      domain,
    ),
    undefined,
  );
  const ending = await create("BuildMonkey Admin");
  assert.notEqual(
    (await botMailbox(registry, ending.id))!.value.alias,
    "buildmonkey-admin",
  );
  const deleted = await request(
    admin,
    `/bots/${bot.id}`,
    "DELETE",
    undefined,
    undefined,
    renamed.body.version,
  );
  assert.equal(deleted.status, 202);
  assert.equal(
    await resolveMailRecipient(registry, `codemonkey-admin@${domain}`, domain),
    undefined,
  );
});

test("only a DNT administrator can see or read the admin address and its messages", async () => {
  const { registry, inbox, request, create } = fixture();
  const bot = await create("CodeMonkey");
  const otherBot = await create("Reader");
  const principal = `iam:${bot.roleArn}`;
  const adminPath = `/bots/${bot.id}/mail`;
  const agentPath = "/bots/self/mail";
  const tagged = `codemonkey+test123@${domain}`;
  const adminAddress = `codemonkey-admin@${domain}`;
  const notification = (id: string, recipients: string[]) => ({
    mail: {
      messageId: id,
      timestamp: new Date().toISOString(),
      source: "sender@example.test",
      commonHeaders: { subject: "Verification" },
    },
    receipt: { recipients },
  });
  const normal = notification("tagged-mail", [tagged]);
  await indexReceivedMail(registry, inbox, domain, normal);
  await indexReceivedMail(
    registry,
    inbox,
    domain,
    notification("admin-mail", [adminAddress, tagged]),
  );

  const asAdmin = await request(admin, adminPath, "GET", { box: "admin" });
  assert.equal(asAdmin.status, 200);
  assert.equal(asAdmin.body.addresses.adminAddress, adminAddress);
  assert.equal(asAdmin.body.items.length, 1);
  const adminId = asAdmin.body.items[0].id;
  const adminMail = await request(admin, `${adminPath}/${adminId}`, "GET", {
    box: "admin",
  });
  assert.equal(adminMail.body.text, "Test body for admin-mail");
  assert.equal(
    (await inbox.query(`BOT_MAIL_AUDIT#${bot.id}`, "", 10)).rows.length,
    1,
  );

  const asBot = await request(principal, agentPath);
  assert.equal(asBot.body.items.length, 1);
  assert.deepEqual(asBot.body.items[0].recipients, [
    { address: tagged, tag: "test123" },
  ]);
  assert.ok(!JSON.stringify(asBot.body).includes(adminAddress));
  const regularId = asBot.body.items[0].id;
  assert.equal(
    (await request(principal, `${agentPath}/${regularId}`)).body.text,
    "Test body for tagged-mail",
  );
  assert.equal(
    (await request(principal, agentPath, "GET", { box: "admin" })).status,
    403,
  );
  assert.equal(
    (await request(principal, `${agentPath}/${adminId}`)).status,
    404,
  );
  assert.equal(
    (
      await request(principal, `${agentPath}/${adminId}`, "DELETE", {
        box: "admin",
      })
    ).status,
    403,
  );
  assert.equal(
    (await request(`iam:${otherBot.roleArn}`, `${agentPath}/${regularId}`))
      .status,
    404,
  );
  assert.equal((await request(boss, adminPath)).status, 403);
  assert.equal(
    (await request(principal, `${agentPath}/${regularId}`, "DELETE")).status,
    204,
  );
  await indexReceivedMail(registry, inbox, domain, normal);
  assert.deepEqual((await request(principal, agentPath)).body.items, []);
  assert.equal(
    (await request(admin, `${adminPath}/${adminId}`, "GET", { box: "admin" }))
      .status,
    200,
  );
});
