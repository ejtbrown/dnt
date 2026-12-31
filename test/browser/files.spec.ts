import { test, expect } from "@playwright/test";
test("Files upload, pinned link, rename, download and delete", async ({
  page,
}) => {
  await page.goto("/");
  await page.getByRole("button", { name: "New project", exact: true }).click();
  await page.getByLabel("Project name").fill("Files QA");
  await page
    .getByLabel("Project key")
    .fill("FI" + Date.now().toString(36).toUpperCase());
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "Create project", exact: true })
    .click();
  await page.getByRole("button", { name: "Files", exact: true }).click();
  await expect(page.getByLabel("Choose file")).toBeEnabled();
  await page
    .getByLabel("Choose file")
    .setInputFiles({
      name: "sample.txt",
      mimeType: "text/plain",
      buffer: Buffer.from("synthetic bytes"),
    });
  await expect(page.getByLabel("Relative file path")).toHaveValue("sample.txt");
  await expect(page.getByRole("button", { name: "Upload", exact: true })).toBeEnabled();
  await page.getByRole("button", { name: "Upload", exact: true }).click();
  await expect(page.getByRole("status")).toContainText("uploaded and verified");
  const link = page.getByRole("link", { name: "sample.txt" });
  const pinned = (await link.getAttribute("href"))!;
  await page.getByRole("button", { name: "Rename", exact: true }).click();
  await page.getByLabel("New file path").fill("folder/renamed.txt");
  await page.getByRole("button", { name: "Save rename" }).click();
  await expect(
    page.getByRole("link", { name: "folder/renamed.txt" }),
  ).toBeVisible();
  await page.goto(pinned);
  await expect(
    page.getByRole("heading", { name: "Linked file version" }),
  ).toBeVisible();
  const wait = page.waitForEvent("download");
  await page.getByRole("button", { name: "Download linked version" }).click();
  const download = await wait;
  expect(await download.failure()).toBeNull();
  await page.getByRole("button", { name: "Delete", exact: true }).click();
  await page.getByRole("button", { name: "Confirm delete" }).click();
  await expect(
    page.getByRole("link", { name: "folder/renamed.txt" }),
  ).toHaveCount(0);
  await page.goto(pinned);
  await expect(
    page.getByRole("heading", { name: "Page unavailable" }),
  ).toBeVisible();
});
