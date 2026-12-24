import assert from "node:assert/strict";
import test from "node:test";
import { randomUUID } from "node:crypto";
import { Service, type Request } from "../src/api/service.js";
import { MemoryStore, MemoryBlobs } from "../src/api/store.js";
import { MemoryDirectory } from "../src/groups/memory.js";
import { synchronizeBot } from "../src/bots/sync.js";
import type { Bot } from "../src/bots/model.js";
import { SyntheticGitHub } from "../src/api/synthetic-github.js";
import type {
  RepoAuthorizationBridge,
  RepoAuthRequest,
} from "../src/api/repo-auth-bridge.js";
import { emptyRepoGrant } from "../src/shared/repo-authorization.js";
const admin = "cognito:local-developer",
  assistantAdmin = "cognito:project-admin",
  viewer = "cognito:viewer";
const fakeProfile = "arn:aws:rolesanywhere:us-east-2:123456789012:profile/test";
async function setup(
  bridge: RepoAuthorizationBridge | undefined = new SyntheticGitHub(),
) {
  const db = new MemoryStore(),
    service = new Service(
      db,
      new MemoryBlobs(),
      new MemoryDirectory(true, [admin]),
      "https://dnt.ejtbrown.com",
      "123456789012",
      true,
      undefined,
      undefined,
      bridge,
    );
  const call = (
    method: string,
    path: string,
    body?: unknown,
    version?: number,
    principal = admin,
    origin: Request["origin"] = principal.startsWith("iam:") ? "agent" : "web",
    sessionId = "fixture-session-" + principal,
  ) =>
    service.handle({
      method,
      path: `/${principal.startsWith("iam:") ? "agent" : "api"}/v1${path}`,
      body,
      principal,
      origin,
      sessionId,
      headers: {
        "idempotency-key": randomUUID(),
        ...(version === undefined ? {} : { "if-match": `"${version}"` }),
      },
    });
  for (const slug of ["WORK", "OTHER"])
    assert.equal(
      (await call("POST", "/projects", { slug, name: slug })).status,
      201,
    );
  assert.equal(
    (
      await call("POST", "/projects/WORK/members", {
        principal: assistantAdmin,
        role: "Administrator",
      })
    ).status,
    201,
  );
  assert.equal(
    (
      await call("POST", "/projects/WORK/members", {
        principal: viewer,
        role: "User",
      })
    ).status,
    201,
  );
  const bot = (
    await call("POST", "/bots", {
      name: "Builder",
      soul: "Test only",
      bosses: [admin],
    })
  ).body as Bot;
  await synchronizeBot(
    db,
    { provision: async () => fakeProfile, remove: async () => {} },
    bot.id,
  );
  const principal = `iam:${bot.roleArn}`;
  assert.equal(
    (
      await call("POST", `/bots/${bot.id}/projects/WORK`, {
        role: "Maintainer",
      })
    ).status,
    201,
  );
  const created = await call("POST", "/projects/WORK/repos", {
    repository: "owner/repo",
    defaultBranch: "main",
  });
  assert.equal(created.status, 201);
  const repoId = created.body.id,
    path = `/projects/WORK/repos/${repoId}/authorization`;
  return { call, db, bot, principal, path, repoId };
}
test("manifest state is one-use, short-lived, actor/project/repo bound; role restrictions and registry protections", async () => {
  const { call, db, principal, path, repoId } = await setup();
  assert.equal(
    (await call("GET", path, undefined, undefined, viewer)).status,
    403,
  );
  assert.equal(
    (await call("GET", path, undefined, undefined, principal)).status,
    403,
  );
  assert.equal(
    (await call("GET", path, undefined, undefined, admin, "mcp")).status,
    403,
  );
  assert.equal(
    (
      await call(
        "POST",
        "/projects/WORK/repos",
        { repository: "owner/extra" },
        undefined,
        assistantAdmin,
      )
    ).status,
    403,
  );
  const begin = await call(
    "POST",
    path + "/begin",
    { accountType: "organization" },
    0,
    assistantAdmin,
  );
  assert.equal(begin.status, 200);
  assert.equal(
    begin.body.url,
    "https://github.com/organizations/owner/settings/apps/new",
  );
  assert.deepEqual(begin.body.manifest, {
    name: `DNT-WORK-${repoId.replaceAll("-", "").slice(0, 16)}`,
    url: "https://dnt.ejtbrown.com/",
    hook_attributes: { url: "https://dnt.ejtbrown.com/", active: false },
    redirect_url: "https://dnt.ejtbrown.com/?dnt_github=manifest",
    setup_url: `https://dnt.ejtbrown.com/?dnt_github=install&repoId=${repoId}`,
    callback_urls: ["https://dnt.ejtbrown.com/?dnt_github=oauth"],
    public: false,
    request_oauth_on_install: false,
    setup_on_update: true,
    default_permissions: {
      contents: "write",
      pull_requests: "write",
      metadata: "read",
    },
    default_events: [],
  });
  assert.equal(
    begin.body.manifest.default_permissions.administration,
    undefined,
  );
  assert.equal(
    (
      await call(
        "PATCH",
        `/projects/WORK/repos/${repoId}`,
        { repository: "owner/another" },
        1,
      )
    ).status,
    409,
  );
  const code = "synthetic-one-time-code";
  assert.equal(
    (
      await call(
        "POST",
        path + "/complete",
        { state: begin.body.state, code },
        1,
        admin,
      )
    ).status,
    403,
  );
  assert.equal(
    (
      await call(
        "POST",
        path + "/complete",
        { state: "f".repeat(64), code },
        1,
        assistantAdmin,
      )
    ).status,
    403,
  );
  assert.equal(
    (
      await call(
        "POST",
        path + "/complete",
        { state: begin.body.state, code },
        1,
        assistantAdmin,
        "web",
        "another-session",
      )
    ).status,
    403,
  );
  const complete = await call(
    "POST",
    path + "/complete",
    { state: begin.body.state, code },
    1,
    assistantAdmin,
  );
  assert.equal(complete.status, 200);
  assert.equal(complete.body.status, "awaiting_installation");
  assert.equal(
    (
      await call(
        "POST",
        path + "/complete",
        { state: begin.body.state, code },
        1,
        assistantAdmin,
      )
    ).status,
    412,
  );
  assert.equal((await call("GET", path.replace("WORK", "OTHER"))).status, 404);
  const dump = JSON.stringify([...db.rows]);
  assert.ok(!dump.includes(code));
  assert.ok(!dump.includes(begin.body.state));
});
test("verified identity, project grant, typed actions, revocation and re-enrollment invalidate permissions", async () => {
  const { call, db, bot, principal, path, repoId } = await setup();
  const begin = (
    await call("POST", path + "/begin", { accountType: "personal" }, 0)
  ).body;
  const complete = (
    await call(
      "POST",
      path + "/complete",
      { state: begin.state, code: "synthetic-code" },
      begin.version,
    )
  ).body;
  assert.equal(
    (
      await call(
        "POST",
        path + "/verify",
        { installationId: "789" },
        complete.version,
      )
    ).status,
    400,
  );
  const oauth = (
    await call(
      "POST",
      path + "/oauth_begin",
      { installationId: "789" },
      complete.version,
    )
  ).body;
  assert.equal(
    new URL(oauth.url).searchParams.get("code_challenge_method"),
    "S256",
  );
  const packet = {
    state: oauth.state,
    code: "synthetic-user-code",
    codeVerifier: oauth.codeVerifier,
  };
  assert.equal(
    (
      await call(
        "POST",
        path + "/verify",
        packet,
        oauth.version,
        admin,
        "web",
        "different-session",
      )
    ).status,
    403,
  );
  assert.equal(
    (
      await call(
        "POST",
        path + "/verify",
        { ...packet, codeVerifier: "z".repeat(43) },
        oauth.version,
      )
    ).status,
    403,
  );
  const verify = await call("POST", path + "/verify", packet, oauth.version);
  assert.equal(verify.body.authorizedGithubUserId, "87654");
  assert.ok(!JSON.stringify([...db.rows]).includes(oauth.state));
  assert.ok(!JSON.stringify([...db.rows]).includes(oauth.codeVerifier));
  assert.ok(!JSON.stringify([...db.rows]).includes("synthetic-user-code"));
  assert.equal(verify.status, 200);
  assert.equal(verify.body.repositoryId, "54321");
  assert.equal(verify.body.status, "authorized");
  assert.equal(
    (await call("GET", `/projects/WORK/repos/${repoId}`)).body
      .githubRepositoryId,
    54321,
  );
  const use = {
    operation: "github.read",
    parameters: { path: "README.md", ref: "main" },
  };
  assert.equal(
    (await call("POST", path + "/use", use, undefined, principal)).status,
    403,
  );
  const grant = path + "/grants/" + bot.id;
  assert.equal(
    (
      await call(
        "PUT",
        grant,
        { ...emptyRepoGrant(), read: true },
        verify.body.version,
        principal,
      )
    ).status,
    403,
  );
  const saved = await call(
    "PUT",
    grant,
    { ...emptyRepoGrant(), read: true },
    verify.body.version,
  );
  assert.equal(saved.status, 200);
  assert.deepEqual(
    (await call("POST", path + "/use", use, undefined, principal)).body,
    { sha: "a".repeat(40), contentBase64: "c3ludGhldGlj" },
  );
  assert.equal(
    (
      await call(
        "POST",
        path + "/use",
        {
          operation: "github.merge",
          parameters: { number: 7, expectedHeadSha: "a".repeat(40) },
        },
        undefined,
        principal,
      )
    ).status,
    403,
  );
  assert.equal(
    (
      await call(
        "POST",
        path + "/use",
        { ...use, token: "not-allowed" },
        undefined,
        principal,
      )
    ).status,
    400,
  );
  assert.equal(
    (await call("PUT", grant, emptyRepoGrant(), saved.body.version)).status,
    200,
  );
  assert.equal(
    (await call("POST", path + "/use", use, undefined, principal)).status,
    403,
  );
  // Legacy client omission is accepted, but merge remains denied and publish
  // keeps its existing behavior. No production branch is implicitly allowed.
  const restored = await call(
    "PUT",
    grant,
    { read: false, publish: true, merge: true },
    saved.body.version + 1,
  );
  assert.equal(restored.status, 200);
  assert.deepEqual(restored.body.grants[0].mergeBases, []);
  const publish = (base: string) =>
    call(
      "POST",
      path + "/use",
      {
        operation: "github.publish",
        parameters: { head: "feature", base, title: "Synthetic", body: "" },
      },
      undefined,
      principal,
    );
  const merge = () =>
    call(
      "POST",
      path + "/use",
      {
        operation: "github.merge",
        parameters: { number: 7, expectedHeadSha: "a".repeat(40) },
      },
      undefined,
      principal,
    );
  assert.equal((await publish("main")).status, 200);
  assert.equal((await merge()).status, 403);
  for (const invalid of [
    ["*"],
    ["dev", "dev"],
    ["release/*"],
    ["refs/heads/../main"],
    ["dev.lock"],
    ["/main"],
    ["release/"],
    ["a".repeat(201)],
    Array.from({ length: 21 }, (_, i) => "branch-" + i),
  ]) {
    assert.equal(
      (
        await call(
          "PUT",
          grant,
          { ...emptyRepoGrant(), merge: true, mergeBases: invalid },
          restored.body.version,
        )
      ).status,
      400,
    );
  }
  const allowed = await call(
    "PUT",
    grant,
    {
      ...emptyRepoGrant(),
      read: true,
      publish: true,
      merge: true,
      mergeBases: ["dev", "release/qa"],
    },
    restored.body.version,
  );
  assert.equal(allowed.status, 200);
  assert.deepEqual(allowed.body.grants[0].mergeBases, ["dev", "release/qa"]);
  // Exact target, case and boundaries matter. Broker independently enforces
  // actual fetched PR base, which is not supplied by the model.
  for (const base of ["main", "Dev", "dev/feature", "release/qa-next"]) {
    assert.equal((await publish(base)).status, 200);
    assert.equal((await merge()).status, 403);
  }
  assert.equal((await publish("dev")).status, 200);
  assert.equal((await merge()).status, 200);
  assert.equal((await publish("release/qa")).status, 200);
  assert.equal((await merge()).status, 200);
  // Even a persisted pre-upgrade record with merge flag true but missing
  // allowlist must fail closed while read/publish remain available.
  const persisted = [...db.rows.values()].find(
    (row) => row.sk === "REPO_AUTH#" + repoId,
  )!;
  delete persisted.value.grants[0].mergeBases;
  assert.equal((await merge()).status, 403);
  assert.equal((await publish("main")).status, 200);
  assert.equal(
    (await call("POST", path + "/use", use, undefined, principal)).status,
    200,
  );
  assert.deepEqual((await call("GET", path)).body.grants[0].mergeBases, []);
  assert.equal(
    (
      await call(
        "PUT",
        grant,
        { ...emptyRepoGrant(), merge: true, mergeBases: ["dev"] },
        allowed.body.version,
      )
    ).status,
    200,
  );
  assert.equal((await publish("dev")).status, 403);
  assert.equal(
    (await call("DELETE", `/bots/${bot.id}/projects/WORK`, undefined, 1))
      .status,
    204,
  );
  assert.equal(
    (
      await call("POST", `/bots/${bot.id}/projects/WORK`, {
        role: "Maintainer",
      })
    ).status,
    201,
  );
  assert.equal(
    (
      await call(
        "POST",
        path + "/use",
        {
          operation: "github.merge",
          parameters: { number: 7, expectedHeadSha: "a".repeat(40) },
        },
        undefined,
        principal,
      )
    ).status,
    403,
  );
  assert.ok(!JSON.stringify([...db.rows]).includes("c3ludGhldGlj"));
});
test("malicious/unverified provider data fails closed and broker error cannot leak private material", async () => {
  const fixture = new SyntheticGitHub();
  const bridge = {
    request: async (req: RepoAuthRequest) => {
      if (req.operation === "github.verify_installation")
        return {
          ...((await fixture.request(req)) as object),
          repository: "different/repo",
        };
      return fixture.request(req);
    },
  };
  const { call, path } = await setup(bridge);
  const begin = (
    await call("POST", path + "/begin", { accountType: "personal" }, 0)
  ).body;
  const complete = (
    await call(
      "POST",
      path + "/complete",
      { state: begin.state, code: "synthetic-code" },
      begin.version,
    )
  ).body;
  const oauth = (
    await call(
      "POST",
      path + "/oauth_begin",
      { installationId: "789" },
      complete.version,
    )
  ).body;
  assert.equal(
    (
      await call(
        "POST",
        path + "/verify",
        {
          state: oauth.state,
          code: "synthetic-user-code",
          codeVerifier: oauth.codeVerifier,
        },
        oauth.version,
      )
    ).status,
    403,
  );
  assert.equal((await call("GET", path)).body.status, "recovery_required");
  const failed = await setup({
    request: async () => {
      throw new Error("private-key-marker");
    },
  });
  const b = (
    await failed.call(
      "POST",
      failed.path + "/begin",
      { accountType: "personal" },
      0,
    )
  ).body;
  const r = await failed.call(
    "POST",
    failed.path + "/complete",
    { state: b.state, code: "synthetic-code" },
    b.version,
  );
  assert.equal(r.status, 503);
  assert.ok(!JSON.stringify(r).includes("private-key-marker"));
  assert.equal(
    (await failed.call("GET", failed.path)).body.status,
    "recovery_required",
  );
});

test("unconsumed registration must be cancelled before restart; original state cannot convert an app", async () => {
  const { call, path } = await setup();
  const pending = await call(
    "POST",
    path + "/begin",
    { accountType: "personal" },
    0,
  );
  assert.equal(pending.status, 200);
  assert.equal(
    (
      await call(
        "POST",
        path + "/begin",
        { accountType: "personal" },
        pending.body.version,
      )
    ).status,
    409,
  );
  assert.equal(
    (await call("DELETE", path + "/cancel", undefined, pending.body.version))
      .status,
    200,
  );
  const restarted = await call(
    "POST",
    path + "/begin",
    { accountType: "organization" },
    0,
  );
  assert.equal(restarted.status, 200);
  assert.notEqual(restarted.body.state, pending.body.state);
  assert.equal(
    (
      await call(
        "POST",
        path + "/complete",
        { state: pending.body.state, code: "synthetic-code" },
        restarted.body.version,
      )
    ).status,
    403,
  );
  assert.equal(
    (
      await call(
        "POST",
        path + "/complete",
        { state: restarted.body.state, code: "synthetic-code" },
        restarted.body.version,
      )
    ).status,
    200,
  );
});
