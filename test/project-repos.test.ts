import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { admin, fixture, member } from "./mcp-fixtures.js";

function setup() {
  const { service } = fixture();
  return (
    method: string,
    path: string,
    body?: unknown,
    version?: number,
    principal = admin,
  ) =>
    service.handle({
      method,
      path: `/api/v1${path}`,
      principal,
      body,
      headers: {
        "idempotency-key": randomUUID(),
        ...(version === undefined ? {} : { "if-match": `"${version}"` }),
      },
    });
}

test("DNT repository metadata follows project access and versioned edits", async () => {
  const call = setup();
  assert.equal(
    (await call("POST", "/projects", { slug: "FIRST", name: "First" })).status,
    201,
  );
  const path = "/projects/FIRST/repos";
  assert.equal(
    (await call("GET", path, undefined, undefined, member)).status,
    404,
  );
  assert.equal(
    (
      await call("POST", "/projects/FIRST/members", {
        principal: member,
        role: "Administrator",
      })
    ).status,
    201,
  );
  assert.equal(
    (await call("POST", path, { repository: "test/app" }, undefined, member))
      .status,
    403,
  );
  const created = await call("POST", path, {
    repository: "https://github.com/Test/App.git",
    githubRepositoryId: 12,
  });
  assert.equal(created.status, 201);
  assert.equal(created.body.repository, "Test/App");
  assert.equal(created.body.defaultBranch, "main");
  const detail = `${path}/${created.body.id}`;
  assert.equal(
    (await call("GET", detail, undefined, undefined, member)).body
      .githubRepositoryId,
    12,
  );
  assert.equal(
    (await call("PATCH", detail, { defaultBranch: "release/stable" }, 5))
      .status,
    412,
  );
  const edit = await call(
    "PATCH",
    detail,
    { defaultBranch: "release/stable" },
    1,
  );
  assert.equal(edit.status, 200);
  assert.equal(edit.body.defaultBranch, "release/stable");
  assert.equal(edit.body.repository, "Test/App");
  assert.equal(edit.body.githubRepositoryId, 12);
  assert.equal(
    (await call("PATCH", detail, { defaultBranch: "bad..branch" }, 2)).status,
    400,
  );
  assert.equal(
    (await call("POST", path, { repository: "https://example.com/Test/App" }))
      .status,
    400,
  );
  assert.equal((await call("DELETE", detail, undefined, 2)).status, 204);
  assert.deepEqual((await call("GET", path)).body.items, []);
});

test("one active project owns a GitHub repository across concurrent registrations", async () => {
  const call = setup();
  for (const slug of ["FIRST", "SECOND"])
    assert.equal(
      (await call("POST", "/projects", { slug, name: slug })).status,
      201,
    );
  const paths = ["/projects/FIRST/repos", "/projects/SECOND/repos"];
  const create = await Promise.all(
    paths.map((path, index) =>
      call("POST", path, {
        repository: index ? "example/APP" : "example/app",
        githubRepositoryId: 18,
      }),
    ),
  );
  assert.deepEqual(create.map((result) => result.status).sort(), [201, 409]);
  const index = create.findIndex((result) => result.status === 201);
  const owner = index ? "SECOND" : "FIRST";
  const other = paths[1 - index];
  assert.equal(
    (
      await call("POST", other, {
        repository: "renamed/app",
        githubRepositoryId: 18,
      })
    ).status,
    409,
  );
  const project = await call("GET", `/projects/${owner}`);
  assert.equal(
    (
      await call(
        "DELETE",
        `/projects/${owner}`,
        undefined,
        project.body.version,
      )
    ).status,
    202,
  );
  assert.equal(
    (
      await call("POST", other, {
        repository: "renamed/app",
        githubRepositoryId: 18,
      })
    ).status,
    201,
  );
});
