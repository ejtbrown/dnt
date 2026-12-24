import { test, expect } from "@playwright/test";
import { createServer, type Server } from "node:http";
let callbackServer: Server | undefined;
test.afterEach(async () => {
  if (callbackServer) {
    const server = callbackServer;
    callbackServer = undefined;
    await new Promise<void>((resolve, reject) =>
      server.close((error) => (error ? reject(error) : resolve())),
    );
  }
});
import {
  fixture,
  begin,
  origin,
  clientId,
  redirectUri,
  formRequest,
} from "../mcp-fixtures.js";

for (const client of [
  { id: clientId, name: "ChatGPT", callback: redirectUri },
  {
    id: "https://dnt.ejtbrown.com/dnt-cli-client.json",
    name: "DNT CLI",
    callback: "http://127.0.0.1:41239/callback",
  },
]) {
  for (const decision of ["approve", "deny"] as const) {
    test(`OAuth consent ${decision} submits the browser origin and returns to ${client.name}`, async ({
      page,
      context,
    }) => {
      // Stub the upstream identity provider; exercise the real consent HTML,
      // browser-generated headers/cookies, HTTP origin guard and OAuth broker.
      const f = fixture({
        id: client.id,
        name: client.name,
        redirects: [client.callback],
      });
      const start = await begin(
        f,
        "dnt:read dnt:write",
        client.id,
        client.callback,
      );
      const [name, value] = start.cookie.split("=");
      await context.addCookies([
        {
          name,
          value,
          url: origin,
          secure: true,
          httpOnly: true,
          sameSite: "Lax",
        },
      ]);
      await page.route(`${origin}/**`, async (route) => {
        const request = route.request();
        const response = await f.http(
          new Request(request.url(), {
            method: request.method(),
            headers: await request.allHeaders(),
            ...(request.postData() ? { body: request.postData() } : {}),
          }),
        );
        await route.fulfill({
          status: response.status,
          headers: Object.fromEntries(response.headers),
          body: await response.text(),
        });
      });
      if (client.name === "DNT CLI") {
        callbackServer = createServer((request, response) => {
          if (!request.url?.startsWith("/callback?")) {
            response.writeHead(404).end();
            return;
          }
          response.writeHead(200, {
            "content-type": "text/html",
            "cache-control": "no-store",
          });
          response.end("Returned to DNT CLI");
        });
        await new Promise<void>((resolve, reject) => {
          callbackServer!.once("error", reject);
          callbackServer!.listen(41239, "127.0.0.1", resolve);
        });
      } else {
        await page.route(`${client.callback}?**`, (route) =>
          route.fulfill({
            contentType: "text/html",
            body: "Returned to ChatGPT",
          }),
        );
      }
      const callback = await page.goto(
        `${origin}/oauth/callback?${new URLSearchParams({ state: start.state, code: "upstream-code" })}`,
      );
      expect(callback!.status()).toBe(200);
      const submitted = page.waitForResponse(
        (response) => response.url() === `${origin}/oauth/consent`,
      );
      await page
        .getByRole("button", {
          name: decision === "approve" ? "Allow connection" : "Cancel",
          exact: true,
        })
        .click();
      const response = await submitted;
      const headers = await response.request().allHeaders();
      expect(headers.origin).toBe(origin);
      // Never disclose the upstream authorization code or state in Referer.
      expect(headers.referer).toBe(`${origin}/`);
      expect(response.status()).toBe(302);
      await expect(page).toHaveURL(new RegExp(`^${client.callback}\\?`));
      const returned = new URL(page.url());
      expect(returned.searchParams.get("iss")).toBe(origin);
      expect(returned.searchParams.get("state")).toBe(start.query.state);
      expect((await context.cookies(origin)).some((c) => c.name === name)).toBe(
        false,
      );
      if (decision === "deny") {
        expect(returned.searchParams.get("error")).toBe("access_denied");
        expect(returned.searchParams.has("code")).toBe(false);
      } else {
        expect(returned.searchParams.has("error")).toBe(false);
        const token = await f.http(
          formRequest("/oauth/token", {
            client_id: client.id,
            resource: `${origin}/mcp`,
            grant_type: "authorization_code",
            code: returned.searchParams.get("code")!,
            code_verifier: start.verifier,
            redirect_uri: client.callback,
          }),
        );
        expect(token.status).toBe(200);
        expect(
          await f.broker.authenticate((await token.json()).access_token),
        ).toBeDefined();
      }
    });
  }
}
