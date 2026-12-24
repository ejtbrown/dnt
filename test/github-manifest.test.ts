import assert from "node:assert/strict";
import test from "node:test";
import {
  buildGitHubManifest,
  githubManifestSchema,
} from "../src/shared/github-manifest.js";
const productionOrigin = "https://dnt.ejtbrown.com";
const repoId = "12345678-90ab-4cde-8f12-345678901234";
test("production GitHub App manifest has both mandatory canonical URLs, exact DNT callbacks, short unique suffix and minimal permissions", () => {
  const manifest = buildGitHubManifest("ABCDEFGHIJ", repoId, productionOrigin);
  assert.deepEqual(manifest, {
    name: "DNT-ABCDEFGHIJ-1234567890ab4cde",
    url: "https://dnt.ejtbrown.com/",
    hook_attributes: { url: "https://dnt.ejtbrown.com/", active: false },
    redirect_url: "https://dnt.ejtbrown.com/?dnt_github=manifest",
    setup_url: "https://dnt.ejtbrown.com/?dnt_github=install&repoId=" + repoId,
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
  assert.ok(manifest.name.length <= 34);
  assert.notEqual(
    manifest.name,
    buildGitHubManifest(
      "ABCDEFGHIJ",
      "12345678-ffff-4cde-8f12-345678901234",
      productionOrigin,
    ).name,
  );
});
test("manifest validator rejects omitted homepage or webhook URL (the production registration error), and any unsafe URL or permissions", () => {
  const manifest = buildGitHubManifest("WORK", repoId, productionOrigin);
  const { url, ...withoutHome } = manifest;
  for (const candidate of [
    withoutHome,
    { ...manifest, hook_attributes: { active: false } },
    { ...manifest, hook_attributes: { url, active: true } },
    {
      ...manifest,
      hook_attributes: { url: "https://example.invalid/", active: false },
    },
    { ...manifest, url: "not-a-url" },
    { ...manifest, redirect_url: "https://outside.example/redirect" },
    { ...manifest, callback_urls: [] },
    {
      ...manifest,
      callback_urls: [manifest.callback_urls[0] + "&unexpected=1"],
    },
    { ...manifest, setup_url: "https://dnt.ejtbrown.com/?dnt_github=install" },
    { ...manifest, name: "x".repeat(35) },
    {
      ...manifest,
      default_permissions: {
        ...manifest.default_permissions,
        administration: "write",
      },
    },
    { ...manifest, default_events: ["push"] },
  ]) {
    assert.equal(
      githubManifestSchema.safeParse(candidate).success,
      false,
      JSON.stringify(candidate),
    );
  }
  assert.throws(() =>
    buildGitHubManifest("WORK", repoId, "http://dnt.ejtbrown.com"),
  );
  assert.throws(() =>
    buildGitHubManifest("WORK", repoId, "https://dnt.ejtbrown.com/wrong-path"),
  );
  assert.throws(() =>
    buildGitHubManifest("WORK", repoId, "http://127.0.0.1:5199"),
  );
  assert.equal(
    buildGitHubManifest("WORK", repoId, "http://127.0.0.1:5199", true).url,
    "http://127.0.0.1:5199/",
  );
});
