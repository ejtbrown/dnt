import { test, expect } from "@playwright/test";
test("synthetic GitHub App registration and callback verify exact repository and expose grants only after verification", async ({
  page,
  context,
}) => {
  const slug = `GA${Date.now().toString(36).toUpperCase()}`;
  const repo = `synthetic/fixture-${Date.now()}`;
  const repoNumericId = String(Date.now());
  await page.goto("/");
  await page.getByRole("button", { name: "New project", exact: true }).click();
  await page
    .getByLabel("Project name")
    .fill("Synthetic GitHub authorization QA");
  await page.getByLabel("Project key").fill(slug);
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "Create project", exact: true })
    .click();
  await page.getByRole("button", { name: "Repos", exact: true }).click();
  await page
    .getByRole("button", { name: "Add repository", exact: true })
    .click();
  await page.getByLabel("GitHub repository", { exact: true }).fill(repo);
  await page
    .getByLabel("GitHub repository ID (optional)", { exact: true })
    .fill(repoNumericId);
  await page
    .getByRole("button", { name: "Register repository", exact: true })
    .click();
  await page
    .getByRole("button", { name: `GitHub authorization ${repo}` })
    .click();
  await expect(page.getByText(/Synthetic GitHub fixture/)).toBeVisible();
  const started = page.waitForResponse(
    (r) =>
      r.url().endsWith("/authorization/begin") &&
      r.request().method() === "POST",
  );
  await page
    .getByRole("button", { name: "Register GitHub App", exact: true })
    .click();
  const begin = await (await started).json();
  await expect(
    page.getByText("Complete app creation in GitHub.", { exact: false }),
  ).toBeVisible();
  const callback = await context.newPage();
  await callback.goto(
    new URL(
      `/?dnt_github=manifest&state=${begin.state}&code=synthetic-callback-code`,
      page.url(),
    ).href,
  );
  await expect(callback.getByText("Return to your DNT tab")).toBeVisible();
  await expect(callback).toHaveURL(new URL("/", page.url()).href);
  await callback.close();
  await expect(
    page.getByText("awaiting installation", { exact: true }),
  ).toBeVisible();
  await page.getByLabel("GitHub installation ID").fill("789");
  const oauthStarted = page.waitForResponse(
    (r) =>
      r.url().endsWith("/authorization/oauth_begin") &&
      r.request().method() === "POST",
  );
  await page
    .getByRole("button", {
      name: "Verify as GitHub administrator",
      exact: true,
    })
    .click();
  const oauth = await (await oauthStarted).json();
  await expect(
    page.getByText("Complete GitHub user authorization.", { exact: false }),
  ).toBeVisible();
  const oauthCallback = await context.newPage();
  await oauthCallback.goto(
    new URL(
      `/?dnt_github=oauth&state=${oauth.state}&code=synthetic-user-code`,
      page.url(),
    ).href,
  );
  await expect(oauthCallback.getByText("Return to your DNT tab")).toBeVisible();
  await oauthCallback.close();
  await expect(page.getByText("authorized", { exact: true })).toBeVisible();
  await expect(
    page.getByText(new RegExp("Verified repository ID " + repoNumericId)),
  ).toBeVisible();
  await expect(
    page.getByRole("heading", { name: "Bot repository permissions" }),
  ).toBeVisible();
  const storage = await page.evaluate(() =>
    JSON.stringify([localStorage, sessionStorage]),
  );
  expect(storage).not.toContain(begin.state);
  expect(storage).not.toContain(oauth.state);
  expect(storage).not.toContain(oauth.codeVerifier);
  expect(storage).not.toContain("synthetic-user-code");
  expect(storage).not.toContain("synthetic-callback-code");
});
