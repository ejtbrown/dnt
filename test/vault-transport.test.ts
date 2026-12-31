import type { RepoAuthRequest } from "../src/api/repo-auth-bridge.js";
import test from "node:test";
import assert from "node:assert/strict";
import { generateKeyPairSync, randomUUID } from "node:crypto";
import { SendMessageCommand } from "@aws-sdk/client-sqs";
import { GetItemCommand } from "@aws-sdk/client-dynamodb";
import { configuredVaultBridge } from "../src/api/vault-transport.js";
import {
  VaultBridgeError,
  type VaultActor,
  type VaultRequest,
} from "../src/api/vault-bridge.js";
import {
  authorizeRequest,
  openRequest,
  sealResponse,
} from "../src/api/vault-broker/protocol.mjs";
import {
  fieldsSchema,
  secretGrantInput,
  useInput,
} from "../src/shared/secrets.js";

const legacyUse = (input: unknown) => {
  const a = useInput.parse(input);
  if (
    a.operation === "instagram.publish_reel" ||
    a.operation === "facebook.publish_reel"
  )
    throw new Error("Legacy fixture cannot use reel operation");
  return a;
};
const { privateKey, publicKey } = generateKeyPairSync("rsa", {
  modulusLength: 2048,
  publicKeyEncoding: { type: "spki", format: "pem" },
  privateKeyEncoding: { type: "pkcs8", format: "pem" },
});
const env = {
  VAULT_BRIDGE_QUEUE_URL:
    "https://sqs.us-east-2.amazonaws.com/000000000000/dnt-app-vault-requests",
  VAULT_BRIDGE_RESPONSE_TABLE: "dnt-data-vault-responses",
  VAULT_BRIDGE_PUBLIC_KEY_PEM: publicKey,
};
const marker = "synthetic-not-a-real-credential";
const actor: VaultActor = {
  principal: "cognito:synthetic-user",
  project: "FIXTURE",
  role: "Admin",
  kind: "user",
};
const getRequest: VaultRequest = {
  requestId: randomUUID(),
  project: "FIXTURE",
  actor,
  secretId: randomUUID(),
  operation: "get",
};
const putRequest: VaultRequest = {
  ...getRequest,
  operation: "put",
  expectedVersion: 0,
  fields: { key: marker },
};
const botActor: VaultActor = {
  principal:
    "iam:arn:aws:iam::000000000000:role/dnt/bots/dnt-bot-" + randomUUID(),
  kind: "bot",
  project: "FIXTURE",
  role: "Maintainer",
};
const grant = secretGrantInput.parse({
  read: true,
  write: true,
  use: true,
  modelReadable: true,
  allowedOperations: ["instagram.read_metrics"],
});
function fixture(
  input: VaultRequest | RepoAuthRequest,
  result: unknown,
  options: {
    sendFailure?: boolean;
    readFailure?: boolean;
    tamper?: boolean;
  } = {},
) {
  let item: unknown;
  let sends = 0,
    reads = 0;
  let queueCiphertext = "",
    tableCiphertext = "";
  const bridge = configuredVaultBridge(env, {
    sqs: {
      async send(
        command: SendMessageCommand,
        options?: { abortSignal?: AbortSignal },
      ) {
        sends++;
        assert.ok(command instanceof SendMessageCommand);
        assert.ok(options?.abortSignal);
        assert.equal(command.input.QueueUrl, env.VAULT_BRIDGE_QUEUE_URL);
        queueCiphertext = command.input.MessageBody!;
        assert.ok(!queueCiphertext.includes(marker));
        if (optionsArgument.sendFailure) throw new Error(marker);
        const opened = openRequest(queueCiphertext, privateKey);
        assert.deepEqual(opened.request, input);
        const reel=input.operation==="use"&&(input.args.operation==="instagram.publish_reel"||input.args.operation==="facebook.publish_reel");
        assert.equal(opened.expiresAt-opened.issuedAt,reel?22000:8000);
        tableCiphertext = sealResponse(
          input.requestId,
          opened.responseKey,
          result,
        );
        opened.responseKey.fill(0);
        assert.ok(!tableCiphertext.includes(marker));
        if (optionsArgument.tamper)
          tableCiphertext = tableCiphertext.replace(/"tag":"./, '"tag":"!');
        item = {
          requestId: { S: input.requestId },
          state: { S: "complete" },
          expiresAt: { N: String(Math.ceil(Date.now() / 1000) + 30) },
          body: { S: tableCiphertext },
        };
        return {};
      },
    },
    ddb: {
      async send(
        command: GetItemCommand,
        options?: { abortSignal?: AbortSignal },
      ) {
        reads++;
        assert.ok(command instanceof GetItemCommand);
        assert.ok(options?.abortSignal);
        assert.equal(command.input.TableName, env.VAULT_BRIDGE_RESPONSE_TABLE);
        assert.equal(command.input.ConsistentRead, true);
        assert.deepEqual(command.input.Key, {
          requestId: { S: input.requestId },
        });
        if (optionsArgument.readFailure) throw new Error(marker);
        return { Item: item };
      },
    },
  });
  const optionsArgument = options;
  assert.ok(bridge);
  return {
    bridge,
    counts: () => ({ sends, reads }),
    ciphertext: () => ({ queueCiphertext, tableCiphertext }),
  };
}
test("missing, malformed or private key environment fails closed without a network call", () => {
  for (const value of [
    {},
    { ...env, VAULT_BRIDGE_QUEUE_URL: "" },
    { ...env, VAULT_BRIDGE_PUBLIC_KEY_PEM: privateKey },
    { ...env, VAULT_BRIDGE_RESPONSE_TABLE: "some-other-table" },
    { ...env, VAULT_BRIDGE_QUEUE_URL: "https://example.invalid/not-a-queue" },
  ]) {
    assert.equal(configuredVaultBridge(value), undefined);
  }
});
test("encrypt and decrypt a synthetic credential request and response without plaintext in wire storage", async () => {
  const put = fixture(putRequest, {
    ok: true,
    value: { version: 1, deleted: false },
  });
  assert.deepEqual(await put.bridge.request(putRequest), {
    version: 1,
    deleted: false,
  });
  assert.deepEqual(put.counts(), { sends: 1, reads: 1 });
  assert.ok(
    Object.values(put.ciphertext()).every((v) => v && !v.includes(marker)),
  );
  const get = fixture(getRequest, {
    ok: true,
    value: { version: 1, fields: { key: marker } },
  });
  assert.deepEqual(await get.bridge.request(getRequest), {
    version: 1,
    fields: { key: marker },
  });
  assert.ok(
    Object.values(get.ciphertext()).every((v) => v && !v.includes(marker)),
  );
});
test("all typed broker errors map to sanitized DNT bridge errors", async () => {
  for (const code of [
    "conflict",
    "not_found",
    "denied",
    "unavailable",
    "invalid_request",
    "timeout",
    "indeterminate",
    "operation_disabled",
    "not_provisioned",
  ]) {
    const f = fixture(getRequest, { ok: false, code });
    await assert.rejects(
      f.bridge.request(getRequest),
      (e: unknown) =>
        e instanceof VaultBridgeError &&
        e.code === code &&
        e.message === "Vault request failed",
    );
    assert.deepEqual(f.counts(), { sends: 1, reads: 1 });
  }
});
test("ambiguous send, read and tampered responses never retry and expose no wire/provider data", async () => {
  for (const options of [
    { sendFailure: true },
    { readFailure: true },
    { tamper: true },
  ]) {
    const f = fixture(
      putRequest,
      { ok: true, value: { version: 1, deleted: false } },
      options,
    );
    await assert.rejects(
      f.bridge.request(putRequest),
      (e: unknown) =>
        e instanceof VaultBridgeError &&
        e.code === "indeterminate" &&
        !e.message.includes(marker),
    );
    assert.equal(f.counts().sends, 1);
    assert.equal(f.counts().reads, "sendFailure" in options ? 0 : 1);
  }
});
test("DNT principal/grant shape survives encrypted transport, and denied grant never sends", async () => {
  const req: VaultRequest = {
    requestId: randomUUID(),
    project: "FIXTURE",
    actor: botActor,
    grant,
    secretId: randomUUID(),
    operation: "use",
    args: legacyUse({
      operation: "instagram.read_metrics",
      parameters: { mediaId: "123" },
    }),
  };
  const answer = { result: { metrics: { likes: 1, comments: 2, reach: 3 } } };
  const active = fixture(req, { ok: true, value: answer });
  assert.deepEqual(await active.bridge.request(req), answer);
  const denied = {
    ...req,
    grant: { ...grant, use: false, allowedOperations: [] },
  };
  const inactive = fixture(denied, { ok: true, value: answer });
  await assert.rejects(
    inactive.bridge.request(denied),
    (e: unknown) => e instanceof VaultBridgeError && e.code === "denied",
  );
  assert.deepEqual(inactive.counts(), { sends: 0, reads: 0 });
});
test("DNT value and operation limits match the stricter wire schema", () => {
  const key = "value";
  const utf8 = "é".repeat(4096);
  const good = fieldsSchema.parse({ [key]: utf8 });
  assert.doesNotThrow(() =>
    authorizeRequest({
      ...putRequest,
      operation: "put",
      fields: good,
      expectedVersion: 0,
    }),
  );
  assert.equal(fieldsSchema.safeParse({ [key]: utf8 + "é" }).success, false);
  assert.equal(
    fieldsSchema.safeParse({ a: "a".repeat(8192), b: "b".repeat(8192) })
      .success,
    false,
  );
  for (const args of [
    {
      operation: "instagram.read_metrics",
      parameters: { mediaId: "1".repeat(32) },
    },
    {
      operation: "instagram.publish",
      parameters: {
        imageUrl: "https://example.invalid/photo.jpg",
        caption: "synthetic caption",
      },
    },
    {
      operation: "instagram.comment",
      parameters: { commentId: "123", message: "synthetic" },
    },
  ]) {
    const parsed = legacyUse(args);
    assert.doesNotThrow(() =>
      authorizeRequest({
        requestId: randomUUID(),
        project: "FIXTURE",
        actor: botActor,
        grant: { ...grant, allowedOperations: [parsed.operation] },
        secretId: randomUUID(),
        operation: "use",
        args: parsed,
      }),
    );
  }
  for (const args of [
    {
      operation: "instagram.read_metrics",
      parameters: { mediaId: "1".repeat(33) },
    },
    {
      operation: "instagram.publish",
      parameters: {
        imageUrl: "https://example.invalid/photo.jpg",
        caption: "",
      },
    },
    {
      operation: "instagram.comment",
      parameters: { commentId: "123", message: "\u0000" },
    },
  ])
    assert.equal(useInput.safeParse(args).success, false);
});

test("GitHub OAuth verification and bot grants pass through the existing encrypted producer only", async () => {
  const repoId = randomUUID();
  const verify: RepoAuthRequest = {
    requestId: randomUUID(),
    project: "FIXTURE",
    actor,
    operation: "github.verify_installation",
    expectedVersion: 1,
    args: {
      repoId,
      appId: "12345",
      installationId: "789",
      repository: "owner/repo",
      expectedRepositoryId: "54321",
      userAuthorizationCode: "synthetic-not-a-real-credential",
      codeVerifier: "A".repeat(43),
      redirectUri: "https://dnt.ejtbrown.com/?dnt_github=oauth",
    },
  };
  const answer = {
    appId: "12345",
    installationId: "789",
    repositoryId: "54321",
    repository: "owner/repo",
    authorizedGithubUserId: "87654",
    permissions: { contents: "write", pullRequests: "write" },
    version: 2,
  };
  const f = fixture(verify, { ok: true, value: answer });
  assert.deepEqual(await f.bridge.request(verify), answer);
  assert.deepEqual(f.counts(), { sends: 1, reads: 1 });
  assert.ok(
    Object.values(f.ciphertext()).every(
      (value) =>
        !value.includes(marker) && !value.includes(verify.args.codeVerifier),
    ),
  );
  const bot: RepoAuthRequest = {
    requestId: randomUUID(),
    project: "FIXTURE",
    actor: botActor,
    operation: "github.repository_use",
    args: {
      repoId,
      repositoryId: "54321",
      operation: "github.merge",
      parameters: { number: 7, expectedHeadSha: "a".repeat(40) },
    },
    repositoryGrant: {
      repoId,
      repositoryId: "54321",
      read: false,
      publish: false,
      merge: false,
    },
  };
  const denied = fixture(bot, {
    ok: true,
    value: { sha: "b".repeat(40), merged: true },
  });
  await assert.rejects(
    denied.bridge.request(bot),
    (e: unknown) => e instanceof VaultBridgeError && e.code === "denied",
  );
  assert.deepEqual(denied.counts(), { sends: 0, reads: 0 });
});

test("Instagram publish continuation uses the same exact ID across encrypted broker responses", async () => {
  const publicationId = randomUUID();
  const start: VaultRequest = {
    requestId: publicationId,
    project: "FIXTURE",
    actor: botActor,
    secretId: randomUUID(),
    operation: "use",
    grant: { ...grant, allowedOperations: ["instagram.publish"] },
    args: legacyUse({
      operation: "instagram.publish",
      parameters: {
        imageUrl: "https://example.invalid/fixture.jpg",
        caption: marker,
      },
    }),
  };
  const pending = { result: { publicationId, status: "pending" } };
  const first = fixture(start, { ok: true, value: pending });
  assert.deepEqual(await first.bridge.request(start), pending);
  const resume: VaultRequest = {
    ...start,
    requestId: randomUUID(),
    args: legacyUse({
      operation: "instagram.publish",
      parameters: { publicationId },
    }),
  };
  assert.doesNotThrow(() => authorizeRequest(resume));
  const waiting = fixture(resume, { ok: true, value: pending });
  assert.deepEqual(await waiting.bridge.request(resume), pending);
  const done = fixture(resume, {
    ok: true,
    value: { result: { mediaId: "123" } },
  });
  assert.deepEqual(await done.bridge.request(resume), {
    result: { mediaId: "123" },
  });
  const wrong = fixture(resume, {
    ok: true,
    value: { result: { publicationId: randomUUID(), status: "pending" } },
  });
  await assert.rejects(
    wrong.bridge.request(resume),
    (e: unknown) => e instanceof VaultBridgeError && e.code === "indeterminate",
  );
  for (const args of [
    { publicationId: publicationId.toUpperCase() },
    { publicationId, caption: "invalid" },
    { publicationId: "not-uuid" },
  ])
    assert.equal(
      useInput.safeParse({ operation: "instagram.publish", parameters: args })
        .success,
      false,
    );
  assert.ok(
    Object.values(first.ciphertext()).every((s) => !s.includes(marker)),
  );
});

test("merge grants require explicit exact target branch list before an encrypted request can be sent", async () => {
  const repoId = randomUUID();
  const candidate: RepoAuthRequest = {
    requestId: randomUUID(),
    project: "FIXTURE",
    actor: botActor,
    operation: "github.repository_use",
    args: {
      repoId,
      repositoryId: "54321",
      operation: "github.merge",
      parameters: { number: 7, expectedHeadSha: "a".repeat(40) },
    },
    repositoryGrant: {
      repoId,
      repositoryId: "54321",
      read: true,
      publish: true,
      merge: true,
    },
  };
  for (const mergeBases of [undefined, [], ["release/*"], ["dev", "dev"]]) {
    const req: RepoAuthRequest = {
      ...candidate,
      repositoryGrant: {
        ...candidate.repositoryGrant,
        ...(mergeBases === undefined ? {} : { mergeBases }),
      },
    };
    const denied = fixture(req, {
      ok: true,
      value: { sha: "b".repeat(40), merged: true },
    });
    await assert.rejects(denied.bridge.request(req));
    assert.deepEqual(denied.counts(), { sends: 0, reads: 0 });
  }
  const allowed: RepoAuthRequest = {
    ...candidate,
    repositoryGrant: {
      ...candidate.repositoryGrant,
      mergeBases: ["dev", "release/qa"],
    },
  };
  const active = fixture(allowed, {
    ok: true,
    value: { sha: "b".repeat(40), merged: true },
  });
  assert.deepEqual(await active.bridge.request(allowed), {
    sha: "b".repeat(40),
    merged: true,
  });
  assert.deepEqual(active.counts(), { sends: 1, reads: 1 });
  const read: RepoAuthRequest = {
    ...candidate,
    args: {
      repoId,
      repositoryId: "54321",
      operation: "github.read",
      parameters: { path: "README.md", ref: "main" },
    },
  };
  const old = fixture(read, {
    ok: true,
    value: { sha: "b".repeat(40), contentBase64: "c3ludGhldGlj" },
  });
  assert.deepEqual(await old.bridge.request(read), {
    sha: "b".repeat(40),
    contentBase64: "c3ludGhldGlj",
  });
});

test("only exact pinned reel operations receive extended 22s broker envelope and no retry",async()=>{
  for(const operation of ["instagram.publish_reel","facebook.publish_reel"] as const){
    const req:VaultRequest={requestId:randomUUID(),project:"FIXTURE",actor:botActor,secretId:randomUUID(),operation:"use",grant:{...grant,allowedOperations:[operation]},args:{operation,parameters:{fileId:randomUUID(),versionId:randomUUID(),caption:"synthetic reel",source:{size:64,sha256:"a".repeat(64),downloadUrl:"https://dnt-data-files.s3.us-east-2.amazonaws.com/objects/FIXTURE/user/file/version?X-Amz-Signature=fake",expiresAt:new Date(Date.now()+900000).toISOString()}}}};
    const ok=fixture(req,{ok:true,value:{result:{publicationId:req.requestId,status:"pending"}}});
    assert.deepEqual(await ok.bridge.request(req),{result:{publicationId:req.requestId,status:"pending"}});
    assert.deepEqual(ok.counts(),{sends:1,reads:1});
    const ambiguous=fixture(req,{ok:true,value:{result:{publicationId:req.requestId,status:"pending"}}},{sendFailure:true});
    await assert.rejects(ambiguous.bridge.request(req));
    assert.deepEqual(ambiguous.counts(),{sends:1,reads:0});
  }
});
