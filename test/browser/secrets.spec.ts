import { test, expect } from "@playwright/test";
test("project human administrator registers, stores, and explicitly reveals synthetic Vault values", async ({
  page,
}) => {
  const slug = `SV${Date.now().toString(36).toUpperCase()}`;
  const marker = "synthetic-browser-fixture-not-a-credential";
  await page.goto("/");
  await page.getByRole("button", { name: "New project", exact: true }).click();
  await page.getByLabel("Project name").fill("Synthetic Vault QA");
  await page.getByLabel("Project key").fill(slug);
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "Create project", exact: true })
    .click();
  await page.getByRole("button", { name: "Secrets", exact: true }).click();
  await expect(page.getByText("Synthetic test Vault:")).toBeVisible();
  await page.getByRole("button", { name: "New secret" }).click();
  await page.getByLabel("Secret name").fill("Fixture");
  await page.getByRole("button", { name: "Register", exact: true }).click();
  await expect(page.getByText("no value stored")).toBeVisible();
  await page.getByLabel("Field 1 name").fill("token");
  await page.getByLabel("Field 1 value").fill(marker);
  await expect(page.getByLabel("Field 1 value")).toHaveAttribute(
    "type",
    "password",
  );
  await page.getByRole("button", { name: "Save new Vault version" }).click();
  await expect(page.getByText("Vault version 1")).toBeVisible();
  await expect(page.getByLabel("Field 1 value")).toHaveValue("");
  await expect(page.getByText(marker, { exact: true })).toHaveCount(0);
  await page.getByText("Reel publishing account", {exact:true}).click();
  await page.getByLabel("Stored token field name").fill("token");
  await page.getByRole("button",{name:"Verify identity"}).click();
  await expect(page.getByText(/Verified Synthetic account/)).toBeVisible();
  await page.getByRole("button",{name:"Connect verified account"}).click();
  await expect(page.getByText(/Connected to Synthetic account/)).toBeVisible();
  await page.getByRole("button",{name:"Check connection"}).click();
  await expect(page.getByText(/Connected to Synthetic account/)).toBeVisible();
  page.once("dialog", dialog=>dialog.accept());
  await page.getByRole("button",{name:"Disconnect account"}).click();
  await expect(page.getByText("No publishing account connected.")).toBeVisible();
  page.once("dialog", (dialog) => dialog.accept());
  await page.getByRole("button", { name: "Reveal values" }).click();
  await expect(page.getByText(marker, { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Hide values" }).click();
  await expect(page.getByText(marker, { exact: true })).toHaveCount(0);
  const storage = await page.evaluate(() =>
    JSON.stringify([localStorage, sessionStorage]),
  );
  expect(storage).not.toContain(marker);
  await page
    .getByRole("navigation", { name: "Project sections" })
    .getByRole("button", { name: /^Board(?: [0-9]+)?$/ })
    .click();
  await page.getByRole("button", { name: "Secrets", exact: true }).click();
  await expect(page.getByText(marker, { exact: true })).toHaveCount(0);
  const remove = page.getByRole("button", {
    name: "Delete stored value for Fixture",
  });
  const dialog = page.getByRole("dialog", { name: "Delete “Fixture”?" });
  await remove.click();
  await expect(
    dialog.getByRole("radio", { name: "Soft delete current version" }),
  ).toBeChecked();
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await page.getByRole("button", { name: "Fixture", exact: true }).click();
  await expect(page.getByText("Vault version 1")).toBeVisible();
  await page
    .getByRole("button", { name: "Delete stored value", exact: true })
    .click();
  await dialog.getByRole("button", { name: "Delete current version" }).click();
  await expect(page.getByText("Vault version 1 (soft-deleted)")).toBeVisible();
  await expect(page.getByRole("button", { name: "Reveal values" })).toHaveCount(
    0,
  );
  await remove.click();
  await expect(
    dialog.getByRole("radio", { name: "Soft delete current version" }),
  ).toBeDisabled();
  await expect(
    dialog.getByRole("button", { name: "Confirm deletion" }),
  ).toBeDisabled();
  await dialog
    .getByRole("radio", { name: "Hard delete entire secret" })
    .check();
  await dialog
    .getByRole("button", { name: "Permanently delete secret" })
    .click();
  await expect(page.getByText("No secrets registered.")).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Fixture", exact: true }),
  ).toHaveCount(0);
});
