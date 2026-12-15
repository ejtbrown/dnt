import { expect, test } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { synchronizeBot } from "../../src/bots/sync.js";
import { botRegistry, type Bot } from "../../src/bots/model.js";
import { admin, fixture } from "../mcp-fixtures.js";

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
  await page.getByRole("button", { name: "Create bot" }).click();
  await expect(page.getByRole("status")).toHaveText("IAM role ready");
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
