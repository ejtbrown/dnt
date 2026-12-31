import test from "node:test";
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { Service } from "../src/api/service.js";
import { MemoryStore, MemoryBlobs } from "../src/api/store.js";
import { MemoryDirectory } from "../src/groups/memory.js";
import { HttpError } from "../src/api/service.js";
import type { FileStorage } from "../src/api/project-files.js";
import { S3Client } from "@aws-sdk/client-s3";
import { S3ProjectFiles } from "../src/api/file-storage.js";

const admin = "cognito:operator",
  user = "cognito:member",
  maintainer = "cognito:maintainer";
const sha256 = createHash("sha256").update("abc").digest("hex");
function fake(): FileStorage {
  const staged = new Map<string, { size: number; sha256: string }>();
  const committed = new Set<string>();
  return {
    async discard(key) {
      committed.delete(key);
    },
    async upload(key, input) {
      staged.set(key, { size: input.size, sha256: input.sha256 });
      return { uploadUrl: "https://example.com/" + key, headers: {} };
    },
    async verifyAndCommit(staging, destination, input) {
      assert.deepEqual(staged.get(staging), {
        size: input.size,
        sha256: input.sha256,
      });
      committed.add(destination);
    },
    async download(key) {
      if (!committed.has(key)) throw new HttpError(404, "Not found");
      return "https://example.com/" + key;
    },
  };
}
async function setup(quota = 10000, storage = fake()) {
  const db = new MemoryStore(),
    service = new Service(
      db,
      new MemoryBlobs(),
      new MemoryDirectory(true, [admin]),
      "https://dnt.example.com",
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      storage,
      1000,
      quota,
    );
  const req = (
    method: string,
    path: string,
    body?: unknown,
    principal = admin,
    version?: number,
    query?: Record<string, string>,
  ) =>
    service.handle({
      method,
      path: "/api/v1" + path,
      body,
      principal,
      headers: {
        "idempotency-key": randomUUID(),
        ...(version ? { "if-match": `"${version}"` } : {}),
      },
      query,
    });
  for (const slug of ["ROOT", "OTHER"]) {
    assert.equal(
      (await req("POST", "/projects", { slug, name: slug })).status,
      201,
    );
  }
  for (const [principal, role] of [
    [user, "User"],
    [maintainer, "Maintainer"],
  ])
    await req("POST", "/projects/ROOT/members", { principal, role });
  return { req, db, service };
}
const input = {
  tier: "User",
  path: "reels/example.mp4",
  size: 3,
  sha256,
  contentType: "video/mp4",
};
test("files enforce tier inheritance, immutable versions, project boundaries and current grants", async () => {
  const { req } = await setup();
  const base = "/projects/ROOT/files";
  const upload = (await req("POST", base + "/uploads", input, user)).body;
  const file = `${base}/${upload.fileId}`,
    v = `${file}/versions/${upload.versionId}`;
  assert.equal(
    (await req("POST", v + "/complete", undefined, maintainer)).status,
    404,
  );
  assert.equal(
    (await req("POST", v + "/complete", undefined, user)).status,
    201,
  );
  const pinned = (await req("POST", v + "/download", undefined, maintainer))
    .body;
  assert.equal(pinned.sha256, sha256);
  assert.match(pinned.downloadUrl, /objects\/ROOT\//);
  assert.equal(
    (await req("POST", v.replace("ROOT", "OTHER") + "/download")).status,
    404,
  );
  assert.equal(
    (
      await req(
        "POST",
        base + "/uploads",
        { ...input, tier: "Maintainer" },
        user,
      )
    ).status,
    404,
  );
  assert.equal(
    (
      await req(
        "POST",
        base + "/uploads",
        { ...input, tier: "Administrator" },
        maintainer,
      )
    ).status,
    404,
  );
  const privateFile = (
    await req("POST", base + "/uploads", { ...input, tier: "Administrator" })
  ).body;
  assert.equal(
    (
      await req(
        "POST",
        `${base}/${privateFile.fileId}/versions/${privateFile.versionId}/complete`,
      )
    ).status,
    201,
  );
  assert.equal(
    (await req("GET", `${base}/${privateFile.fileId}`, undefined, maintainer))
      .status,
    404,
  );
  const listed = await req("GET", base, undefined, user, undefined, {
    limit: "1",
  });
  assert.equal(listed.body.items.length, 1);
  assert.ok(!JSON.stringify(listed.body).includes(privateFile.fileId));
  const replacement = (
    await req(
      "POST",
      base + "/uploads",
      { ...input, fileId: upload.fileId },
      maintainer,
    )
  ).body;
  assert.notEqual(replacement.versionId, upload.versionId);
  assert.equal(
    (
      await req(
        "POST",
        `${file}/versions/${replacement.versionId}/complete`,
        undefined,
        maintainer,
      )
    ).status,
    201,
  );
  assert.equal(
    (await req("GET", file + "/versions", undefined, user)).body.items.length,
    2,
  );
  assert.equal(
    (await req("PATCH", file, { path: "new/example.mp4" }, user, 2)).status,
    200,
  );
  assert.equal(
    (await req("POST", v + "/download", undefined, user)).status,
    200,
  );
  assert.equal(
    (await req("PATCH", file, { path: "../bad" }, user, 3)).status,
    400,
  );
  const member = (await req("GET", "/projects/ROOT/members")).body.items.find(
    (m: any) => m.principal === user,
  );
  assert.equal(
    (
      await req(
        "DELETE",
        "/projects/ROOT/members/" + encodeURIComponent(user),
        undefined,
        admin,
        member.version,
      )
    ).status,
    204,
  );
  assert.equal(
    (await req("POST", v + "/download", undefined, user)).status,
    404,
  );
  assert.equal(
    (await req("DELETE", file, undefined, maintainer, 3)).status,
    200,
  );
  assert.equal(
    (await req("POST", v + "/download", undefined, admin)).status,
    404,
  );
  assert.equal((await req("GET", base)).body.items.length, 1);
});
test("file paths and quota fail closed, stale edits cannot mutate files", async () => {
  const { req } = await setup(3);
  const base = "/projects/ROOT/files";
  for (const path of [
    "../foo",
    "/foo",
    "a//b",
    "a\\b",
    "a/./b",
    "a/../b",
    "a/",
  ])
    assert.equal(
      (await req("POST", base + "/uploads", { ...input, path })).status,
      400,
      path,
    );
  const { fileId, versionId } = (await req("POST", base + "/uploads", input))
    .body;
  const file = base + "/" + fileId;
  assert.equal(
    (await req("POST", base + "/uploads", { ...input, path: "b" })).status,
    413,
  );
  assert.equal(
    (await req("POST", file + "/versions/" + versionId + "/complete")).status,
    201,
  );
  assert.equal(
    (await req("PATCH", file, { path: "new" }, admin, 100)).status,
    412,
  );
  assert.equal(
    (await req("POST", base + "/uploads", { ...input, path: "b" })).status,
    413,
  );
});
test("S3 uploads are signed for exact bytes and single use; GET is attachment with five-minute expiry", async () => {
  const storage = new S3ProjectFiles(
    "dnt-test-project-files",
    new S3Client({
      region: "us-east-2",
      credentials: {
        accessKeyId: "FAKEACCESSKEY",
        secretAccessKey: "FAKESECRET",
        sessionToken: "FAKESESSION",
      },
    }),
  );
  const upload = await storage.upload(
    "staging/ROOT/one/two",
    { size: 3, sha256 },
    900,
  );
  const url = new URL(upload.uploadUrl);
  assert.equal(
    url.hostname,
    "dnt-test-project-files.s3.us-east-2.amazonaws.com",
  );
  assert.equal(url.searchParams.get("X-Amz-Expires"), "900");
  assert.match(
    url.searchParams.get("X-Amz-SignedHeaders")!,
    /content-length;content-type;host;if-none-match;x-amz-checksum-sha256/,
  );
  assert.equal(upload.headers["if-none-match"], "*");
  assert.equal(
    upload.headers["x-amz-checksum-sha256"],
    Buffer.from(sha256, "hex").toString("base64"),
  );
  const download = new URL(
    await storage.download("objects/ROOT/one/two", "file name.mp4", 300),
  );
  assert.equal(download.searchParams.get("X-Amz-Expires"), "300");
  assert.match(
    download.searchParams.get("response-content-disposition")!,
    /^attachment/,
  );
  assert.equal(
    download.searchParams.get("response-content-type"),
    "application/octet-stream",
  );
});
test("concurrent reservations are serialized, replay has stable IDs, purge reclaims quota, trash restore is safe", async () => {
  const { req } = await setup(3);
  const base = "/projects/ROOT/files";
  const [a, b] = await Promise.all([
    req("POST", base + "/uploads", input),
    req("POST", base + "/uploads", input),
  ]);
  assert.deepEqual([a.status, b.status].sort(), [201, 409]);
  const upload = (a.status === 201 ? a : b).body;
  const file = base + "/" + upload.fileId;
  assert.equal(
    (await req("POST", file + "/versions/" + upload.versionId + "/complete"))
      .status,
    201,
  );
  assert.equal((await req("DELETE", file, undefined, admin, 1)).status, 200);
  assert.equal((await req("GET", base + "/trash")).body.items.length, 1);
  assert.equal(
    (await req("POST", file + "/restore", undefined, admin, 2)).status,
    200,
  );
  assert.equal((await req("DELETE", file, undefined, admin, 3)).status, 200);
  const fenced = await req("POST", file + "/purge", undefined, admin, 4);
  assert.equal(fenced.status, 202);
  assert.equal(
    (await req("POST", file + "/restore", undefined, admin, 5)).status,
    409,
  );
  assert.equal(
    (await req("POST", file + "/purge", undefined, admin, 5)).status,
    202,
  );
  assert.equal(
    (await req("POST", file + "/purge", undefined, admin, 5)).body.purged,
    true,
  );
  assert.equal(
    (await req("POST", base + "/uploads", { ...input, path: "reclaimed" }))
      .status,
    201,
  );
});
test("expired reservations reclaim exact quota and orphan keys, but cannot delete committed versions", async () => {
  const deleted: string[] = [];
  const storage = fake();
  const discard = storage.discard;
  storage.discard = async (key) => {
    deleted.push(key);
    await discard(key);
  };
  const { db, req } = await setup(6, storage);
  const base = "/projects/ROOT/files";
  const committed = (await req("POST", base + "/uploads", input)).body;
  assert.equal(
    (
      await req(
        "POST",
        base +
          "/" +
          committed.fileId +
          "/versions/" +
          committed.versionId +
          "/complete",
      )
    ).status,
    201,
  );
  const open = (
    await req("POST", base + "/uploads", { ...input, path: "abandoned" })
  ).body;
  // Advance only the persisted expiry index, maintaining exact same reservation IDs.
  for (const [key, r] of [...db.rows]) {
    if (r.value.versionId === open.versionId && r.value.expires) {
      if (r.sk.startsWith("FILEEXPIRY#")) {
        db.rows.delete(key);
        r.sk =
          "FILEEXPIRY#" +
          String(Date.now() - 120000).padStart(13, "0") +
          "#" +
          open.versionId;
      }
      r.value.expires = Date.now() - 120000;
      db.rows.set(db.key(r.pk, r.sk), r);
    }
  }
  const { ProjectFiles } = await import("../src/api/project-files.js");
  await new ProjectFiles(
    db,
    storage,
    "https://dnt.example.com",
  ).garbageCollect();
  assert.deepEqual(deleted, [
    `objects/ROOT/user/${open.fileId}/${open.versionId}`,
  ]);
  assert.equal(
    (
      await req(
        "POST",
        base +
          "/" +
          committed.fileId +
          "/versions/" +
          committed.versionId +
          "/download",
      )
    ).status,
    200,
  );
  assert.equal(
    (await req("POST", base + "/uploads", { ...input, path: "after-expiry" }))
      .status,
    201,
  );
});
test("upload idempotency does not reserve quota twice or disclose another principal's reservation", async () => {
  const { service } = await setup(3);
  const op = {
    method: "POST",
    path: "/api/v1/projects/ROOT/files/uploads",
    principal: admin,
    body: input,
    headers: { "idempotency-key": "same-upload-key" },
  };
  const [a, b] = await Promise.all([service.handle(op), service.handle(op)]);
  assert.equal(a.status, 201);
  assert.equal(b.status, 201);
  assert.equal(a.body.fileId, b.body.fileId);
  assert.equal(a.body.versionId, b.body.versionId);
  assert.equal(
    (await service.handle({ ...op, body: { ...input, path: "different" } }))
      .status,
    409,
  );
  assert.equal((await service.handle({ ...op, principal: user })).status, 409);
});
