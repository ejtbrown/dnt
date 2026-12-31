import assert from "node:assert/strict";
import test from "node:test";
import { randomUUID } from "node:crypto";
// @ts-expect-error JavaScript worker module shared with the operator release.
import { SocialAccounts } from "../src/api/vault-broker/social-accounts.mjs";
import { authorizeRequest } from "../src/api/vault-broker/protocol.mjs";
import { VaultBridgeError } from "../src/api/vault-broker/transport.mjs";

test("only a project human administrator can manage the publishing account", () => {
  const project = "MSB";
  const base = {
    requestId: randomUUID(),
    project,
    secretId: randomUUID(),
    operation: "social.account" as const,
    args: { action: "status" as const, mode: "facebook" as const },
  };
  const user = {
    kind: "user" as const,
    role: "Admin" as const,
    principal: "cognito:test",
    project,
  };
  authorizeRequest({ ...base, actor: user });
  assert.throws(() =>
    authorizeRequest({ ...base, actor: { ...user, role: "Maintainer" } }),
  );
  assert.throws(() =>
    authorizeRequest({
      ...base,
      actor: { ...user, kind: "bot", principal: "oauth-" + "a".repeat(64) },
      grant: {
        read: true,
        write: true,
        use: true,
        modelReadable: true,
        allowedOperations: [],
      },
    }),
  );
});

test("verified binding, account pinning, disconnect, project isolation and concurrent edits", async () => {
  const rows = new Map<
    string,
    { version: number; fields: Record<string, string> }
  >();
  const vault = {
    async get() {
      return { fields: { token: "synthetic-token-0000000000000" } };
    },
    async instagramPublicationGet(p: string, k: string) {
      const r = rows.get(p + k);
      if (!r) throw new VaultBridgeError("not_found");
      return r;
    },
    async instagramPublicationPut(
      p: string,
      k: string,
      fields: Record<string, string>,
      revision: number,
    ) {
      if ((rows.get(p + k)?.version ?? 0) !== revision)
        throw new VaultBridgeError("conflict");
      const row = { version: revision + 1, fields };
      rows.set(p + k, row);
      return row;
    },
  };
  let accountId = "111";
  const http = {
    async request(host: string, method: string, path: string) {
      assert.equal(host, "facebook");
      assert.equal(method, "GET");
      assert.equal(path, "/me");
      return {
        status: 200,
        body: {
          id: "999",
          category: "Retail",
          instagram_business_account: { id: accountId, username: "demo" },
        },
      };
    },
  };
  const service = new SocialAccounts(vault, http, []);
  const project = "MSB",
    secretId = randomUUID(),
    mode = "instagram-facebook";
  const call = (action: string, extra: object = {}, scope = project) =>
    service.manage(
      { project: scope, secretId, args: { action, mode, ...extra } },
      {},
    );
  const tokenField = "token";
  const found = await call("verify", { tokenField });
  assert.equal(found.name, "demo");
  assert.equal(found.connected, false);
  const connect = { tokenField, accountId, revision: 0 };
  accountId = "222";
  await assert.rejects(call("connect", connect), { code: "denied" });
  accountId = "111";
  await call("connect", connect);
  assert.equal((await call("status")).connected, true);
  assert.equal((await call("status", {}, "OTHER")).connected, false);
  await assert.rejects(call("connect", connect), { code: "conflict" });
  await call("disconnect", { revision: 1 });
  assert.equal((await call("status")).connected, false);
  assert.doesNotMatch(JSON.stringify([...rows.values()]), /synthetic-token/);
});
