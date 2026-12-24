import { test, expect, type Page } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { fixture, admin } from "../mcp-fixtures.js";

async function setup(page: Page, readOnly = false, restrictedProject = false) {
  const f = fixture();
  const call = async (method: string, path: string, body?: unknown) => {
    const r = await f.service.handle({
      method,
      path: `/api/v1${path}`,
      body,
      principal: admin,
      headers: { "idempotency-key": randomUUID() },
    });
    expect(r.status).toBeLessThan(300);
    return r.body as any;
  };
  for (const slug of ["ONE", "TWO"])
    await call("POST", "/projects", { slug, name: slug });
  const initiative = await call("POST", "/projects/ONE/items", {
    kind: "Initiative",
    title: "Initiative",
  });
  const epic = await call("POST", "/projects/ONE/items", {
    kind: "Epic",
    title: "Epic",
    parentId: initiative.id,
  });
  const task = await call("POST", "/projects/ONE/items", {
    kind: "Task",
    title: "Task",
    parentId: epic.id,
    description: Array.from(
      { length: 50 },
      (_, i) => `Paragraph ${i}. Long description.`,
    ).join("\n\n"),
  });
  await call("POST", `/projects/ONE/items/${task.id}/comments`, {
    content: "Existing comment",
  });
  await page.context().route("**/api/v1/**", async (route) => {
    const req = route.request(),
      url = new URL(req.url());
    const r = await f.service.handle({
      method: req.method(),
      path: url.pathname,
      principal: admin,
      origin: "web",
      headers: req.headers(),
      query: Object.fromEntries(url.searchParams),
      body: req.postData() ? req.postDataJSON() : undefined,
    });
    if (
      (readOnly || restrictedProject) &&
      url.pathname === "/api/v1/projects"
    ) {
      for (const item of (r.body as any).items)
        if (readOnly || item.project === "TWO") item.role = "User";
    }
    await route.fulfill({
      status: r.status,
      contentType: "application/json",
      body: r.status === 204 ? undefined : JSON.stringify(r.body),
    });
  });
  return { task, epic, initiative, call };
}

for (const theme of ["light", "dark"] as const) {
  for (const width of [1280, 390]) {
    test(`${theme} ${width}: readable controls and state accessible beside comment entry`, async ({
      page,
    }) => {
      await page.emulateMedia({ colorScheme: theme });
      await page.setViewportSize({ width, height: 850 });
      const { task, call } = await setup(page);
      await page.goto("/");
      await page.getByRole("button", { name: "Project", exact: true }).click();
      const options = page.locator(".project-options");
      await expect(options).toHaveCSS(
        "background-color",
        theme === "dark" ? "rgb(27, 37, 32)" : "rgb(255, 255, 255)",
      );
      await options.getByRole("button", { name: "ONE", exact: false }).click();
      await page.goto(`/t/${task.id}`);
      const comment = page.getByRole("textbox", {
        name: "Comment",
        exact: true,
      });
      await comment.fill("Draft comment");
      await comment.scrollIntoViewIfNeeded();
      const state = page.getByLabel("State", { exact: true });
      await expect(state).toBeInViewport();
      await expect(
        page.locator(".markdown-editor .cm-editor").last(),
      ).toHaveCSS(
        "background-color",
        theme === "dark" ? "rgb(32, 44, 38)" : "rgb(250, 251, 248)",
      );
      await expect(comment).toHaveCSS(
        "color",
        theme === "dark" ? "rgb(225, 234, 228)" : "rgb(38, 52, 47)",
      );
      const box = await page.getByRole("dialog").boundingBox();
      expect(box!.x).toBeGreaterThanOrEqual(0);
      expect(box!.x + box!.width).toBeLessThanOrEqual(width);
      await page.getByRole("button", { name: "Reply", exact: true }).click();
      await expect(page.locator(".reply-context")).toHaveCSS(
        "background-color",
        theme === "dark" ? "rgb(32, 44, 38)" : "rgb(250, 251, 248)",
      );
      await page
        .getByRole("textbox", { name: "Reply", exact: true })
        .fill("Reply draft");
      await expect(state).toBeInViewport();
      await page.screenshot({ path: `test-results/ui-${theme}-${width}.png` });
      await state.selectOption("Implement");
      await page
        .locator(".dialog-title")
        .getByRole("button", { name: "Save changes" })
        .click();
      await expect(page.getByRole("dialog")).not.toBeVisible();
      expect((await call("GET", `/projects/ONE/items/${task.id}`)).state).toBe(
        "Implement",
      );
    });
  }
}

test("project switching preserves each available navigation section", async ({
  page,
}) => {
  await setup(page);
  await page.goto("/");
  for (const section of [
    "Planning",
    "Documentation",
    "Members",
    "Activity",
    "Board",
  ]) {
    await page
      .locator("nav")
      .getByRole("button", { name: section, exact: false })
      .click();
    for (const project of ["TWO", "ONE"]) {
      await page.getByRole("button", { name: "Project", exact: true }).click();
      await page
        .locator("#project-options")
        .getByRole("button", { name: project, exact: false })
        .click();
      await expect(page.locator("nav .active")).toContainText(section);
      await expect(
        page.getByRole("button", { name: "Project", exact: true }),
      ).toContainText(project);
    }
  }
});

test("mobile navigation can be opened and dismissed by keyboard", async ({
  page,
}) => {
  await setup(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/");
  const toggle = page.getByRole("button", { name: "Workspace navigation" });
  const sections = page.getByRole("navigation", { name: "Project sections" });
  const planning = sections.getByRole("button", { name: "Planning" });

  await expect(
    page.getByRole("button", { name: "Project", exact: true }),
  ).toBeVisible();
  await expect(sections).toBeHidden();
  await toggle.press("Enter");
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
  await planning.press("Escape");
  await expect(sections).toBeHidden();
  await expect(toggle).toBeFocused();

  await toggle.press("Enter");
  await planning.press("Enter");
  await expect(sections).toBeHidden();
  await expect(toggle).toBeFocused();
  await expect(
    page.getByRole("heading", { name: "Planning", exact: true }),
  ).toBeVisible();
});

test("closing a work item returns keyboard focus to its task card", async ({
  page,
}) => {
  const { task } = await setup(page);
  await page.goto("/");
  const card = page.getByRole("button", { name: new RegExp(task.id) });
  await card.press("Enter");
  const dialog = page.getByRole("dialog", { name: task.title });
  await expect(dialog).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(card).toBeFocused();
});

test("Planning search reveals matching tasks and keeps their parent groups", async ({
  page,
}) => {
  const { initiative, epic, task } = await setup(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/");
  await page.getByRole("button", { name: "Workspace navigation" }).click();
  await page.getByRole("button", { name: "Planning", exact: true }).click();
  const hierarchy = page.getByRole("region", { name: "Planning hierarchy" });
  const initiativeToggle = hierarchy.getByRole("button", {
    name: new RegExp(`^Initiative.*${initiative.id}`),
  });
  const epicToggle = hierarchy.getByRole("button", {
    name: new RegExp(`^Epic.*${epic.id}`),
  });
  const taskRow = hierarchy.getByRole("button", { name: new RegExp(task.id) });
  await expect(taskRow).toBeVisible();
  await expect(
    page.getByRole("navigation", { name: "Project sections" }),
  ).toBeHidden();
  // Changing the tab reloads project items and can briefly replace the
  // initial planning nodes. Acquire focus on the current node, not the
  // transient pre-refresh node; the following keyboard behavior remains exact.
  await expect(async () => {
    await initiativeToggle.focus();
    await expect(initiativeToggle).toBeFocused({ timeout: 250 });
  }).toPass({ timeout: 5_000 });
  await initiativeToggle.press("Enter");
  await expect(initiativeToggle).toHaveAttribute("aria-expanded", "false");
  await expect(taskRow).toBeHidden();

  const search = page.getByLabel("Find work items");
  await search.fill(task.id);
  await expect(initiativeToggle).toHaveAttribute("aria-expanded", "true");
  await expect(epicToggle).toBeVisible();
  await expect(taskRow).toBeVisible();
  await expect(page.getByText("1 match", { exact: true })).toBeVisible();
  await expect(page.locator("body")).toHaveJSProperty("scrollWidth", 390);
  await taskRow.press("Enter");
  await expect(page.getByRole("dialog", { name: task.title })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(taskRow).toBeFocused();

  await search.fill("unknown work item");
  await expect(hierarchy.getByText("No matching work items")).toBeVisible();
  await search.clear();
  await expect(initiativeToggle).toHaveAttribute("aria-expanded", "false");
});

test("empty work views show their relevant actions", async ({ page }) => {
  const { task } = await setup(page);
  await page.goto("/");
  await expect(
    page.getByRole("button", { name: new RegExp(task.id) }),
  ).toBeVisible();
  const search = page.getByLabel("Find work items");
  await search.fill("unmatched task");
  await expect(
    page.getByRole("heading", { name: "No matching tasks" }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Clear search", exact: true }).click();
  await expect(search).toBeFocused();
  await expect(
    page.getByRole("button", { name: new RegExp(task.id) }),
  ).toBeVisible();

  await page.getByRole("button", { name: "Project", exact: true }).click();
  await page
    .locator("#project-options")
    .getByRole("button", { name: "TWO", exact: true })
    .click();
  await expect(
    page.getByRole("heading", { name: "No tasks yet", exact: true }),
  ).toBeVisible();
  const newItem = page.getByRole("button", {
    name: "New work item",
    exact: true,
  });
  await expect(newItem).toHaveCount(1);
  await newItem.click();
  await expect(
    page.getByRole("dialog", { name: "New work item" }),
  ).toBeVisible();
  await page.keyboard.press("Escape");

  await page.getByRole("button", { name: "Planning", exact: true }).click();
  await expect(
    page.getByRole("heading", { name: "No initiatives yet", exact: true }),
  ).toBeVisible();
  await page
    .getByRole("button", { name: "Documentation", exact: true })
    .click();
  await expect(
    page.getByRole("heading", { name: "No pages yet", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "New page", exact: true }),
  ).toHaveCount(1);
});

test("derived states remain descriptive and User cannot edit task state", async ({
  page,
}) => {
  const { task, epic, initiative } = await setup(page, true);
  for (const item of [epic, initiative]) {
    await page.goto(`/t/${item.id}`);
    await expect(page.locator(".dialog-title")).toContainText(
      "derived from descendant Tasks",
    );
    await expect(page.getByLabel("State", { exact: true })).toHaveCount(0);
  }
  await page.goto(`/t/${task.id}`);
  await expect(page.getByLabel("State", { exact: true })).toBeDisabled();
  await expect(
    page.locator(".dialog-title").getByRole("button", { name: "Save changes" }),
  ).toBeDisabled();
});

test("switching from an administrative section falls back when the next project is read-only", async ({
  page,
}) => {
  await setup(page, false, true);
  await page.goto("/");
  await page
    .locator("nav")
    .getByRole("button", { name: "Members", exact: true })
    .click();
  await page.getByRole("button", { name: "Project", exact: true }).click();
  await page
    .locator("#project-options")
    .getByRole("button", { name: "TWO", exact: false })
    .click();
  await expect(page.locator("nav .active")).toContainText("Board");
  await expect(
    page.locator("nav").getByRole("button", { name: "Members", exact: true }),
  ).toHaveCount(0);
});

test("session lock UUID can be copied and only locked projects have padlocks", async ({
  page,
  context,
}) => {
  const { call } = await setup(page);
  const sessionId = randomUUID();
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await page.goto("/");
  const status = page.getByRole("region", { name: "Session Lock" });
  await expect(status).toContainText("Unlocked");
  await call("PUT", "/projects/TWO/session-lock", { sessionId });
  const picker = page.getByRole("button", { name: "Project", exact: true });
  await picker.click();
  const options = page.locator("#project-options");
  const locked = options.getByRole("button", { name: /TWO/ });
  await expect(
    locked.getByRole("img", { name: "Session locked" }),
  ).toBeVisible();
  await expect(
    options.getByRole("img", { name: "Session locked" }),
  ).toHaveCount(1);
  await locked.click();
  await expect(status).toContainText(sessionId);
  await status.getByRole("button", { name: "Copy session UUID" }).click();
  await expect(status).toContainText("Copied");
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(
    sessionId,
  );
  await call("DELETE", "/projects/TWO/session-lock/" + sessionId);
  await picker.click();
  await expect(status).toContainText("Unlocked");
  await expect(
    options.getByRole("img", { name: "Session locked" }),
  ).toHaveCount(0);
  await expect(status.getByRole("button")).toHaveCount(0);
});

test("Board nests tasks by initiative and epic, with independent new-tab and clipboard actions", async ({
  page,
  context,
  baseURL,
}) => {
  const { task, epic, initiative, call } = await setup(page);
  const second = await call("POST", "/projects/ONE/items", {
    kind: "Task",
    parentId: epic.id,
    title: "Second task",
    state: "Implement",
  });
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await page.goto("/");
  const concept = page.getByRole("region", { name: "Concept", exact: true });
  const implement = page.getByRole("region", {
    name: "Implement",
    exact: true,
  });
  const group = concept.getByRole("region", {
    name: `Initiative ${initiative.id}`,
  });
  const nested = group.getByRole("region", { name: `Epic ${epic.id}` });
  const card = nested.locator(".task-card");
  await expect(card).toHaveCount(1);
  await expect(
    implement
      .getByRole("region", { name: `Epic ${epic.id}` })
      .getByRole("link", { name: second.title, exact: true }),
  ).toBeVisible();
  const title = card.getByRole("link", { name: task.title, exact: true });
  await expect(title).toHaveAttribute("target", "_blank");
  await expect(title).toHaveAttribute("href", `/t/${task.id}`);
  await card.getByRole("button", { name: "Copy ticket link" }).click();
  await expect
    .poll(() => page.evaluate(() => navigator.clipboard.readText()))
    .toBe(`${baseURL}/t/${task.id}`);
  await expect(page.getByRole("dialog")).toHaveCount(0);
  const popupPromise = page.waitForEvent("popup");
  await title.click();
  const popup = await popupPromise;
  await expect(popup).toHaveURL(new RegExp(`/t/${task.id}$`));
  await expect(popup.getByRole("dialog", { name: task.title })).toBeVisible();
  await popup.close();
  await expect(page).toHaveURL(`${baseURL}/`);
  await nested
    .getByRole("button", { name: `Collapse epic ${epic.id}` })
    .click();
  await expect(card).toBeHidden();
  await page.getByLabel("Find work items").fill(task.title);
  await expect(card).toBeVisible();
  await page.getByLabel("Find work items").clear();
  await expect(card).toBeHidden();
  await nested.getByRole("button", { name: `Expand epic ${epic.id}` }).click();
  await card.dragTo(implement.getByRole("heading", { name: "Implement" }));
  await expect(
    implement
      .getByRole("region", { name: `Epic ${epic.id}` })
      .getByRole("link", { name: task.title, exact: true }),
  ).toBeVisible();
  await expect(concept.locator(".task-card")).toHaveCount(0);
  await page.getByRole("button", { name: "Planning", exact: true }).click();
  const planning = page.getByRole("region", { name: "Planning hierarchy" });
  for (const item of [initiative, epic, task]) {
    const link = planning.getByRole("link", { name: item.title, exact: true });
    await expect(link).toHaveAttribute("target", "_blank");
    await link
      .locator("..")
      .getByRole("button", { name: "Copy ticket link" })
      .click();
    await expect
      .poll(() => page.evaluate(() => navigator.clipboard.readText()))
      .toBe(`${baseURL}/t/${item.id}`);
  }
});

test("Read-only ticket links copy and open cross-project references without changing the current ticket", async ({
  page,
  context,
  baseURL,
}) => {
  const { epic, call } = await setup(page, true);
  const otherInitiative = await call("POST", "/projects/TWO/items", {
    kind: "Initiative",
    title: "Other initiative",
  });
  const otherEpic = await call("POST", "/projects/TWO/items", {
    kind: "Epic",
    title: "Other epic",
    parentId: otherInitiative.id,
  });
  const otherTask = await call("POST", "/projects/TWO/items", {
    kind: "Task",
    title: "Other task",
    parentId: otherEpic.id,
  });
  const linked = await call("POST", "/projects/ONE/items", {
    kind: "Task",
    title: "Related source",
    parentId: epic.id,
    relatedTasks: [otherTask.id],
  });
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await page.goto(`/t/${linked.id}`);
  const dialog = page.getByRole("dialog", { name: linked.title });
  const references = dialog.getByRole("region", { name: "Ticket references" });
  const link = references.getByRole("link", {
    name: otherTask.id,
    exact: true,
  });
  await expect(link).toHaveAttribute("target", "_blank");
  await link
    .locator("..")
    .getByRole("button", { name: "Copy ticket link" })
    .click();
  await expect
    .poll(() => page.evaluate(() => navigator.clipboard.readText()))
    .toBe(`${baseURL}/t/${otherTask.id}`);
  const next = page.waitForEvent("popup");
  await link.click();
  const popup = await next;
  await expect(
    popup.getByRole("dialog", { name: otherTask.title }),
  ).toBeVisible();
  await popup.close();
  await expect(dialog).toBeVisible();
  await expect(page).toHaveURL(`/t/${linked.id}`);
});
