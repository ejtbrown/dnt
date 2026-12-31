import { expect, test } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { synchronizeBot } from "../../src/bots/sync.js";
import { botRegistry, type Bot } from "../../src/bots/model.js";
import { agentBossDirectoryKey } from "../../src/bots/agent-boss-directory.js";
import { avatarKey, integrationKey } from "../../src/bots/integrations.js";
import {
  avatarDraftKey,
  generateAvatarDraft,
  type AvatarDraft,
} from "../../src/bots/avatar-drafts.js";
import { admin, fixture } from "../mcp-fixtures.js";
import { Service } from "../../src/api/service.js";
import { MemoryStore } from "../../src/api/store.js";
import { BotInboxes, indexReceivedMail } from "../../src/bots/mail.js";

test("administrators can read mail delivered to a bot’s private admin address", async ({
  page,
}) => {
  const f = fixture();
  const inbox = new MemoryStore();
  const domain = "dnt.ejtbrown.com";
  const service = new Service(
    f.serviceDb,
    f.service.blobs,
    f.service.directory,
    undefined,
    undefined,
    true,
    {
      domain,
      inboxes: new BotInboxes(
        inbox,
        async () => "Verify this account in your browser.",
      ),
    },
  );
  const result = await service.handle({
    method: "POST",
    path: "/api/v1/bots",
    principal: admin,
    headers: { "idempotency-key": randomUUID() },
    body: { name: "CodeMonkey", soul: "", bosses: [admin] },
  });
  expect(result.status).toBe(202);
  await synchronizeBot(
    f.serviceDb,
    { provision: async () => "profile", remove: async () => {} },
    result.body.id,
  );
  await indexReceivedMail(f.serviceDb, inbox, domain, {
    mail: {
      messageId: "verification",
      timestamp: new Date().toISOString(),
      source: "service@example.test",
      commonHeaders: { subject: "Confirm your email address" },
    },
    receipt: { recipients: [`codemonkey-admin@${domain}`] },
  });
  await page.route("**/api/v1/**", async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    const result = await service.handle({
      method: req.method(),
      path: url.pathname,
      principal: admin,
      headers: req.headers(),
      query: Object.fromEntries(url.searchParams),
    });
    await route.fulfill({ status: result.status, json: result.body });
  });
  await page.goto("/");
  await page.getByRole("button", { name: "Bots", exact: true }).click();
  await page
    .getByRole("button", { name: /CodeMonkey Idle|CodeMonkey IAM role ready/ })
    .click();
  await page.getByText("Mail", { exact: true }).click();
  await expect(
    page.getByText(`codemonkey-admin@${domain}`, { exact: true }),
  ).toBeVisible();
  await page
    .getByRole("button", { name: /Confirm your email address/ })
    .click();
  await expect(
    page.getByText("Verify this account in your browser."),
  ).toBeVisible();
  await page.getByRole("button", { name: "Bot inbox", exact: true }).click();
  await expect(page.getByText("No mail on this page.")).toBeVisible();
  await expect(
    page.getByText("Verify this account in your browser."),
  ).toHaveCount(0);
});

test("manage bot enrollment, project access, and deletion from DNT", async ({
  page,
}) => {
  const f = fixture();
  const created = await f.service.handle({
    method: "POST",
    path: "/api/v1/projects",
    principal: admin,
    headers: { "idempotency-key": randomUUID() },
    body: { name: "Bot sandbox", slug: "BOTLAB" },
  });
  expect(created.status).toBe(201);
  await f.serviceDb.commit([
    {
      row: {
        pk: botRegistry,
        sk: agentBossDirectoryKey,
        version: 1,
        value: {
          teamId: "T012345678",
          checkedAt: Date.now(),
          candidates: [
            {
              label: "ChatGPT",
              teamId: "T012345678",
              appId: "A012345678",
              userId: "U012345678",
              botId: null,
            },
            {
              label: "self-Jarvis",
              teamId: "T012345678",
              appId: "A012345679",
              userId: "U012345679",
              botId: "B012345679",
            },
          ],
        },
      },
      expected: null,
    },
  ]);
  const roles = {
    provision: async () =>
      "arn:aws:rolesanywhere:us-east-2:000000000000:profile/test",
    remove: async () => {},
  };
  await page.route("**/api/v1/**", async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    const result = await f.service.handle({
      method: req.method(),
      path: url.pathname,
      principal: admin,
      headers: req.headers(),
      query: Object.fromEntries(url.searchParams),
      body: req.postData() ? req.postDataJSON() : undefined,
    });
    if (result.status === 202 && url.pathname.startsWith("/api/v1/bots"))
      await synchronizeBot(f.serviceDb, roles, (result.body as Bot).id);
    await route.fulfill({
      status: result.status,
      contentType: "application/json",
      body: result.status === 204 ? undefined : JSON.stringify(result.body),
    });
  });

  await page.goto("/");
  await page.getByRole("button", { name: "Bots", exact: true }).click();
  const showDeleted = page.getByRole("checkbox", { name: "Show deleted bots" });
  await expect(showDeleted).not.toBeChecked();
  await page.getByRole("button", { name: "New bot", exact: true }).click();
  await page.getByLabel("Name", { exact: true }).fill("Builder");
  await page
    .getByLabel("SOUL.md")
    .fill("Deliver verified work within project scope.");
  const agentPicker = page.getByRole("combobox", {
    name: "Agent boss",
    exact: true,
  });
  await expect(agentPicker).toBeEnabled();
  await expect(agentPicker.locator("option")).toHaveText([
    "Choose an agent…",
    "ChatGPT (app connection)",
    "self-Jarvis (Slack bot)",
  ]);
  await expect(
    page.getByLabel("Slack workspace ID", { exact: true }),
  ).toHaveCount(0);
  await agentPicker.selectOption({ label: "ChatGPT (app connection)" });
  await page
    .getByRole("button", { name: "Add agent boss", exact: true })
    .click();
  await expect(
    page.getByRole("button", { name: "Remove agent boss ChatGPT" }),
  ).toBeVisible();
  await expect(agentPicker.locator("option")).toHaveText([
    "Choose an agent…",
    "self-Jarvis (Slack bot)",
  ]);
  await page.getByRole("button", { name: "Create bot" }).click();
  await expect(
    page
      .getByRole("status", { name: "" })
      .filter({ hasText: "IAM role ready" }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Remove agent boss ChatGPT" }),
  ).toBeVisible();
  const stored = (await f.serviceDb.query<Bot>(botRegistry, "BOT#", 100))
    .rows[0].value;
  expect(stored.agentBosses).toEqual([
    {
      label: "ChatGPT",
      teamId: "T012345678",
      appId: "A012345678",
      userId: "U012345678",
      botId: null,
    },
  ]);
  await page.getByRole("button", { name: "Remove agent boss ChatGPT" }).click();
  await page.getByRole("button", { name: "Save bot", exact: true }).click();
  await expect(
    page.getByText("No agent bosses configured.", { exact: true }),
  ).toBeVisible();
  await expect
    .poll(
      async () =>
        (await f.serviceDb.query<Bot>(botRegistry, "BOT#", 100)).rows[0].value
          .agentBosses,
    )
    .toEqual([]);
  await expect(page.getByLabel("SOUL.md")).toHaveValue(
    "Deliver verified work within project scope.",
  );
  await page
    .getByRole("region", { name: "Bots" })
    .getByRole("combobox", { name: "Project", exact: true })
    .selectOption("BOTLAB");
  await page
    .getByRole("combobox", { name: "Project role", exact: true })
    .selectOption("Maintainer");
  await page.getByRole("button", { name: "Save project grant" }).click();
  await expect(
    page.getByRole("button", { name: "Revoke BOTLAB" }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Revoke BOTLAB" }).click();
  await expect(page.getByText("No project grants.")).toBeVisible();
  page.once("dialog", (dialog) => dialog.accept());
  await page.getByRole("button", { name: "Delete bot" }).click();
  await expect(
    page.getByRole("heading", { name: "No bots to display" }),
  ).toBeVisible();
  const deletedBot = page
    .getByRole("navigation", { name: "Bot list" })
    .getByRole("button", { name: "Builder Deleted" });
  await expect(deletedBot).toHaveCount(0);
  await showDeleted.check();
  await deletedBot.click();
  await expect(page.getByRole("status")).toHaveText("Deleted");
  await showDeleted.uncheck();
  await expect(deletedBot).toHaveCount(0);
  await expect(page.getByRole("status")).toHaveCount(0);
  expect(
    (await f.serviceDb.query<Bot>(botRegistry, "BOT#", 100)).rows[0].value
      .status,
  ).toBe("deleted");
});

test("bot thumbnails show the current avatar until a generated preview is used", async ({
  page,
}) => {
  const f = fixture();
  const service = f.service;
  const oldImage =
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGMQT3YHAAFWAMLqAByHAAAAAElFTkSuQmCC";
  const newImage =
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGMIVJoOAAHSAQsiWbQxAAAAAElFTkSuQmCC";
  const roles = { provision: async () => "profile", remove: async () => {} };
  async function create(name: string) {
    const { body, status } = await service.handle({
      method: "POST",
      path: "/api/v1/bots",
      principal: admin,
      headers: { "idempotency-key": randomUUID() },
      body: { name, soul: "", bosses: [admin] },
    });
    expect(status).toBe(202);
    const bot = body as Bot;
    await synchronizeBot(f.serviceDb, roles, bot.id);
    return bot.id;
  }
  const id = await create("Builder");
  await create("No avatar");
  await service.blobs.put(avatarKey(id), oldImage);
  await f.serviceDb.commit([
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
  await page.route("**/api/v1/**", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const response = await service.handle({
      method: request.method(),
      path: url.pathname,
      query: Object.fromEntries(url.searchParams),
      principal: admin,
      headers: request.headers(),
    });
    await route.fulfill({
      status: response.status,
      contentType: "application/json",
      body: response.status === 204 ? undefined : JSON.stringify(response.body),
    });
  });

  await page.goto("/");
  await page.getByRole("button", { name: "Bots", exact: true }).click();
  const list = page.getByRole("navigation", { name: "Bot list" });
  const builder = list.getByRole("button", { name: /Builder/ });
  const thumbnail = builder.locator("img");
  const src = (image: string) => `data:image/png;base64,${image}`;
  await expect(thumbnail).toHaveAttribute("src", src(oldImage));
  await expect(builder.locator(".bot-avatar-placeholder")).toHaveCount(0);
  await expect(
    list
      .getByRole("button", { name: /No avatar/ })
      .locator(".bot-avatar-placeholder"),
  ).toBeVisible();
  await builder.click();
  const regenerate = page.getByRole("button", {
    name: "Regenerate Avatar",
    exact: true,
  });
  const detail = page.locator(".bot-heading img");
  const dialog = page.getByRole("dialog", { name: "Regenerate Avatar" });
  const use = dialog.getByRole("button", { name: "Use", exact: true });
  const start = async () => {
    const queued = page.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        response.url().endsWith("/avatar-drafts"),
    );
    await regenerate.click();
    await expect(dialog.getByRole("status")).toBeVisible();
    await expect(use).toBeDisabled();
    expect((await queued).status()).toBe(202);
    const draft = await f.serviceDb.get<AvatarDraft>(
      botRegistry,
      avatarDraftKey(id),
    );
    expect(draft).toBeDefined();
    await generateAvatarDraft(
      f.serviceDb,
      service.blobs,
      id,
      draft!,
      async () => newImage,
    );
    await expect(
      dialog.getByRole("img", { name: "New avatar preview" }),
    ).toHaveAttribute("src", src(newImage));
    await expect(thumbnail).toHaveAttribute("src", src(oldImage));
  };

  await start();
  await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await expect(detail).toHaveAttribute("src", src(oldImage));
  await expect(regenerate).toBeFocused();

  await page.setViewportSize({ width: 390, height: 844 });
  await start();
  await use.click();
  await expect(dialog).toHaveCount(0);
  await expect(detail).toHaveAttribute("src", src(newImage));
  await expect(thumbnail).toHaveAttribute("src", src(newImage));
});
