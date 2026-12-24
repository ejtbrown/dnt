import assert from "node:assert/strict";
import { test, expect } from "@playwright/test";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { webFormAction } from "../../src/shared/web-security.js";

for (const kind of ["personal", "organization"] as const) {
  test(`native GitHub ${kind} manifest POST navigates a detached tab under deployed form CSP`, async ({
    page,
    context,
    baseURL,
  }) => {
    let received:
      | { url: string; method: string; body: string; referer?: string }
      | undefined;
    const mock = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on("data", (chunk) => chunks.push(Buffer.from(chunk)));
      req.on("end", () => {
        received = {
          url: req.url!,
          method: req.method!,
          body: Buffer.concat(chunks).toString(),
          referer: req.headers.referer,
        };
        const fields = new URLSearchParams(received.body);
        let manifest: any;
        // Unlike an echo fixture, emulate the documented GitHub manifest
        // validator: both homepage and inactive webhook URL are mandatory,
        // and the exact safe DNT callback and operation configuration matters.
        try {
          assert.deepEqual([...fields.keys()], ["manifest"]);
          manifest = JSON.parse(fields.get("manifest") ?? "{}");
          const home = new URL("/", baseURL!).href;
          assert.match(manifest.name, /^[A-Za-z0-9-]{1,34}$/);
          assert.equal(manifest.url, home);
          assert.deepEqual(manifest.hook_attributes, {
            url: home,
            active: false,
          });
          assert.equal(
            manifest.redirect_url,
            new URL("/?dnt_github=manifest", home).href,
          );
          assert.deepEqual(manifest.callback_urls, [
            new URL("/?dnt_github=oauth", home).href,
          ]);
          const setup = new URL(manifest.setup_url);
          const repoId = setup.searchParams.get("repoId");
          assert.match(repoId ?? "", /^[a-f0-9-]{36}$/);
          assert.equal(
            setup.href,
            new URL(`/?dnt_github=install&repoId=${repoId}`, home).href,
          );
          assert.deepEqual(manifest.default_permissions, {
            contents: "write",
            pull_requests: "write",
            metadata: "read",
          });
          assert.deepEqual(manifest.default_events, []);
          assert.equal(manifest.public, false);
          assert.equal(manifest.request_oauth_on_install, false);
          assert.equal(manifest.setup_on_update, true);
          assert.match(
            new URL(req.url!, "http://localhost").searchParams.get("state") ??
              "",
            /^[a-f0-9]{64}$/,
          );
        } catch {
          res
            .writeHead(422, { "content-type": "text/plain" })
            .end(
              "Invalid GitHub App configuration: missing or invalid documented manifest field",
            );
          return;
        }
        const callback = new URL(manifest.redirect_url);
        callback.searchParams.set(
          "state",
          new URL(req.url!, "http://localhost").searchParams.get("state") ?? "",
        );
        callback.searchParams.set("code", "synthetic-new-github-code");
        res.writeHead(200, {
          "content-type": "text/html",
          "cache-control": "no-store",
        });
        res.end(
          `<html><body><h1>Mock GitHub App registration</h1><a href="${callback.href.replaceAll("&", "&amp;")}">Finish mock registration</a></body></html>`,
        );
      });
    });
    await new Promise<void>((resolve, reject) => {
      mock.once("error", reject);
      mock.listen(0, "127.0.0.1", resolve);
    });
    try {
      const capturedOrigin = `http://127.0.0.1:${(mock.address() as AddressInfo).port}`;
      // Actual Chromium native form submission to the GitHub origin is intercepted
      // before network access. Relay the real method, body and headers to a
      // separate controlled HTTP origin for inspection; never send GitHub a request.
      await context.route("https://github.com/**", async (route) => {
        const req = route.request();
        const dest = new URL(req.url());
        const response = await fetch(
          capturedOrigin + dest.pathname + dest.search,
          {
            method: req.method(),
            body: req.postData() ?? undefined,
            headers: {
              "content-type":
                req.headers()["content-type"] ??
                "application/x-www-form-urlencoded",
              ...(req.headers()["referer"]
                ? { referer: req.headers()["referer"] }
                : {}),
            },
          },
        );
        await route.fulfill({
          status: response.status,
          contentType: "text/html",
          body: await response.text(),
        });
      });
      // Vite needs its own dev script policies. Apply the exact production form
      // directive and referrer policy, the security behavior relevant here.
      await page.route(
        (url) =>
          url.origin === new URL(baseURL!).origin && url.pathname === "/",
        async (route) => {
          if (route.request().resourceType() !== "document") {
            await route.continue();
            return;
          }
          const response = await route.fetch();
          await route.fulfill({
            response,
            headers: {
              ...response.headers(),
              "content-security-policy": webFormAction,
              "referrer-policy": "no-referrer",
            },
          });
        },
      );
      // Exercise the production form branch using otherwise real local DNT
      // synthetic backend; override only the fixture marker on the status GET.
      await page.route("**/authorization", async (route) => {
        if (route.request().method() !== "GET") {
          await route.continue();
          return;
        }
        const response = await route.fetch();
        await route.fulfill({
          response,
          json: { ...(await response.json()), synthetic: false },
        });
      });
      const slug = `GF${Date.now().toString(36).toUpperCase()}`;
      const repo = `fixture-org/form-${Date.now()}`;
      await page.goto("/");
      await page
        .getByRole("button", { name: "New project", exact: true })
        .click();
      await page.getByLabel("Project name").fill("Native form QA");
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
        .getByRole("button", { name: "Register repository", exact: true })
        .click();
      await page
        .getByRole("button", { name: `GitHub authorization ${repo}` })
        .click();
      await page
        .getByRole("combobox", { name: "GitHub App owner", exact: true })
        .selectOption(kind);
      const before = context.pages().length;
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
        page.getByRole("button", { name: "Continue to GitHub", exact: true }),
      ).toBeVisible();
      expect(context.pages()).toHaveLength(before); // No async blank popup.
      const popupPromise = context.waitForEvent("page");
      await page
        .getByRole("button", { name: "Continue to GitHub", exact: true })
        .click();
      const popup = await popupPromise;
      await expect(
        popup.getByRole("heading", { name: "Mock GitHub App registration" }),
      ).toBeVisible();
      const expectedPath =
        kind === "personal"
          ? "/settings/apps/new"
          : "/organizations/fixture-org/settings/apps/new";
      const dest = new URL(popup.url());
      expect(dest.origin).toBe("https://github.com");
      expect(dest.pathname).toBe(expectedPath);
      expect(dest.searchParams.get("state")).toBe(begin.state);
      expect(received?.method).toBe("POST");
      expect(new URL(received!.url, capturedOrigin).pathname).toBe(
        expectedPath,
      );
      expect(
        new URL(received!.url, capturedOrigin).searchParams.get("state"),
      ).toBe(begin.state);
      const fields = new URLSearchParams(received?.body);
      expect([...fields.keys()]).toEqual(["manifest"]);
      expect(JSON.parse(fields.get("manifest")!)).toEqual(begin.manifest);
      expect(received?.referer).toBeUndefined();
      expect(await popup.evaluate(() => window.opener === null)).toBe(true);
      await popup
        .getByRole("link", { name: "Finish mock registration" })
        .click();
      await expect(
        popup.getByRole("heading", { name: "Return to your DNT tab" }),
      ).toBeVisible();
      await expect(
        page.getByText("awaiting installation", { exact: true }),
      ).toBeVisible();
      await popup.close();
    } finally {
      await new Promise<void>((resolve, reject) =>
        mock.close((err) => (err ? reject(err) : resolve())),
      );
    }
  });
}
