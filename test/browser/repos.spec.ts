import { test, expect } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { fixture, admin } from "../mcp-fixtures.js";

test("a DNT administrator registers and edits a repository from the project Repos page", async ({
  page,
}) => {
  const f = fixture();
  const project = await f.service.handle({
    method: "POST",
    path: "/api/v1/projects",
    principal: admin,
    headers: { "idempotency-key": randomUUID() },
    body: { slug: "REPOS", name: "Repository testing" },
  });
  expect(project.status).toBe(201);
  await page.route("**/api/v1/**", async (route) => {
    const req = route.request();
    const url = new URL(req.url());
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
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.goto("/");
  // Additional project navigation may put Sign out below the scrollable sidebar viewport.
  // Confirm the session via the visible project action this scenario exercises.
  await expect(
    page.getByRole("button", { name: "Repos", exact: true }),
  ).toBeEnabled();
  await page.getByRole("button", { name: "Repos", exact: true }).click();
  await expect(
    page.getByRole("heading", { name: "Repositories", exact: true }),
  ).toBeVisible();
  await page
    .getByRole("button", { name: "Add repository", exact: true })
    .click();
  await page
    .getByLabel("GitHub repository", { exact: true })
    .fill("https://github.com/example/demo");
  await page
    .getByRole("button", { name: "Register repository", exact: true })
    .click();
  await expect(
    page.getByRole("link", { name: "example/demo" }),
  ).toHaveAttribute("href", "https://github.com/example/demo");
  await page
    .getByRole("button", { name: "Edit example/demo", exact: true })
    .click();
  await page.getByLabel("Default branch", { exact: true }).fill("dev");
  await page
    .getByRole("button", { name: "Save repository", exact: true })
    .click();
  await expect(
    page.getByRole("list", { name: "Registered repositories" }),
  ).toContainText("dev");
});
