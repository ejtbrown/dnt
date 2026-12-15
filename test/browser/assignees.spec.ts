import { test, expect } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { fixture, admin } from "../mcp-fixtures.js";
import { synchronizeBot } from "../../src/bots/sync.js";
import type { Bot } from "../../src/bots/model.js";
test("assignment finds full names and saves only the selected principal", async ({
  page,
}) => {
  const f = fixture();
  f.directory.accounts.set("cognito:duplicate", {
    principal: "cognito:duplicate",
    username: "duplicate",
    name: "Teammate",
    enabled: true,
    status: "CONFIRMED",
  });
  const call = async (method: string, path: string, body?: unknown) =>
    (
      await f.service.handle({
        method,
        path: `/api/v1${path}`,
        body,
        principal: admin,
        headers: { "idempotency-key": randomUUID() },
      })
    ).body as any;
  await call("POST", "/projects", { slug: "PICK", name: "Picker" });
  await call("POST", "/projects/PICK/members", {
    principal: "cognito:teammate",
    role: "Maintainer",
  });
  await call("POST", "/projects/PICK/members", {
    principal: "cognito:duplicate",
    role: "Maintainer",
  });
  const i = await call("POST", "/projects/PICK/items", {
    kind: "Initiative",
    title: "I",
  });
  const e = await call("POST", "/projects/PICK/items", {
    kind: "Epic",
    title: "E",
    parentId: i.id,
  });
  const t = await call("POST", "/projects/PICK/items", {
    kind: "Task",
    title: "T",
    parentId: e.id,
  });
  let saved: any;
  await page.route("**/api/v1/**", async (route) => {
    const req = route.request(),
      url = new URL(req.url());
    if (req.method() === "PATCH" && url.pathname.endsWith(`/items/${t.id}`))
      saved = req.postDataJSON();
    const res = await f.service.handle({
      method: req.method(),
      path: url.pathname,
      principal: admin,
      origin: "web",
      headers: req.headers(),
      query: Object.fromEntries(url.searchParams),
      body: req.postData() ? req.postDataJSON() : undefined,
    });
    await route.fulfill({
      status: res.status,
      contentType: "application/json",
      body: res.status === 204 ? undefined : JSON.stringify(res.body),
    });
  });
  await page.goto(`/t/${t.id}`);
  await page.getByLabel("Assignee (optional)").fill("Team");
  await page
    .getByRole("button", { name: "Teammate cognito:teammate", exact: true })
    .click();
  await expect(page.getByLabel("Assignee (optional)")).toHaveValue("Teammate");
  await page.getByRole("button", { name: "Save changes", exact: true }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  expect(saved.assignee).toBe("cognito:teammate");
  await page.goto(`/t/${t.id}`);
  await expect(page.getByLabel("Assignee (optional)")).toHaveValue("Teammate");
  await page.getByLabel("Assignee (optional)").fill("Not a project member");
  await page.getByRole("button", { name: "Save changes", exact: true }).click();
  await expect(page.getByRole("dialog")).toHaveCount(1);
  await page.getByLabel("Assignee (optional)").fill("");
  await page.getByRole("button", { name: "Save changes", exact: true }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  expect(saved.assignee).toBeNull();
});

test("shows bot names in assignments, project membership, and activity", async ({
  page,
}) => {
  const f = fixture();
  async function call(method: string, path: string, body?: unknown) {
    const response = await f.service.handle({
      method,
      path: `/api/v1${path}`,
      body,
      principal: admin,
      headers: { "idempotency-key": randomUUID() },
    });
    expect(response.status).toBeLessThan(300);
    return response.body;
  }
  await call("POST", "/projects", { slug: "NAMES", name: "Bot display names" });
  const bots: Bot[] = [];
  for (const soul of ["Reviews changes", "Builds changes"]) {
    const bot: Bot = await call("POST", "/bots", {
      name: "Scout",
      soul,
      bosses: [admin],
    });
    await synchronizeBot(
      f.serviceDb,
      {
        provision: async () => "profile",
        remove: async () => {},
      },
      bot.id,
    );
    await call("POST", `/bots/${bot.id}/projects/NAMES`, {
      role: "Maintainer",
    });
    bots.push(bot);
  }
  const reader = "cognito:teammate";
  const unknown = "iam:arn:aws:iam::000000000000:role/legacy-dnt-agent";
  for (const principal of [reader, unknown])
    await call("POST", "/projects/NAMES/members", { principal, role: "User" });
  const path = "/projects/NAMES/items";
  const initiative = await call("POST", path, {
    kind: "Initiative",
    title: "Initiative",
  });
  const epic = await call("POST", path, {
    kind: "Epic",
    title: "Epic",
    parentId: initiative.id,
  });
  const task = await call("POST", path, {
    kind: "Task",
    title: "Review the report",
    parentId: epic.id,
  });
  let viewer = admin;
  let savedAssignee: string | undefined;
  await page.route("**/api/v1/**", async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    const body = req.postData() ? req.postDataJSON() : undefined;
    if (req.method() === "PATCH" && url.pathname.endsWith(`/items/${task.id}`))
      savedAssignee = body.assignee;
    const res = await f.service.handle({
      method: req.method(),
      path: url.pathname,
      principal: viewer,
      headers: req.headers(),
      query: Object.fromEntries(url.searchParams),
      body,
    });
    await route.fulfill({
      status: res.status,
      contentType: "application/json",
      body: res.status === 204 ? undefined : JSON.stringify(res.body),
    });
  });

  await page.goto(`/t/${task.id}`);
  const assignee = page.getByLabel("Assignee (optional)");
  await assignee.fill("Scout");
  const options = page.getByRole("list", { name: "Matching project members" });
  await expect(options.getByRole("button")).toHaveCount(2);
  await expect(options).not.toContainText("iam:arn:");
  await options
    .getByRole("button", { name: `Scout Bot ID ${bots[0].id}` })
    .click();
  await expect(assignee).toHaveValue("Scout");
  await page.getByRole("button", { name: "Save changes", exact: true }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  expect(savedAssignee).toBe(`iam:${bots[0].roleArn}`);
  await expect(
    page.getByRole("button", { name: /Review the report.*Scout/ }),
  ).toBeVisible();

  await page.getByRole("button", { name: "Members", exact: true }).click();
  const members = page.getByRole("region", { name: "Members with access" });
  await expect(
    members.getByRole("combobox", {
      name: `Role for Scout, Bot ID ${bots[0].id}`,
    }),
  ).toBeVisible();
  await expect(members).not.toContainText(bots[0].roleArn);
  await expect(members).toContainText(unknown);
  await page.getByRole("button", { name: "Activity", exact: true }).click();
  const grants = page
    .getByRole("region", { name: "Project activity" })
    .locator("article")
    .filter({
      has: page.getByRole("heading", { name: "Set membership" }),
    });
  await expect(grants.getByText("Scout", { exact: true })).toHaveCount(2);

  viewer = reader;
  await page.goto(`/t/${task.id}`);
  await expect(assignee).toBeDisabled();
  await expect(assignee).toHaveValue("Scout");
  await expect(page.getByRole("dialog")).not.toContainText(bots[0].roleArn);
});
