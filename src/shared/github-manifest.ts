import { z } from "zod";

/** The exact intentionally narrow GitHub App manifest DNT supports. GitHub
 * documents both homepage url and hook_attributes.url as required (the latter
 * when providing hook_attributes). Webhooks stay explicitly inactive, even
 * though GitHub defaults active to true. No event subscriptions or repository
 * administration/organization/account permissions are requested. */
const uuid = z
  .string()
  .regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
const webUrl = z.url().refine((value) => {
  let u: URL;
  try {
    u = new URL(value);
  } catch {
    return false;
  }
  return (
    !u.username &&
    !u.password &&
    !u.hash &&
    (u.protocol === "https:" ||
      (u.protocol === "http:" &&
        ["localhost", "127.0.0.1", "[::1]"].includes(u.hostname)))
  );
});
export const githubManifestSchema = z
  .strictObject({
    name: z
      .string()
      .min(1)
      .max(34)
      .regex(/^[A-Za-z0-9-]+$/),
    url: webUrl,
    redirect_url: webUrl,
    setup_url: webUrl,
    callback_urls: z.tuple([webUrl]),
    hook_attributes: z.strictObject({ url: webUrl, active: z.literal(false) }),
    public: z.literal(false),
    request_oauth_on_install: z.literal(false),
    setup_on_update: z.literal(true),
    default_permissions: z.strictObject({
      contents: z.literal("write"),
      pull_requests: z.literal("write"),
      metadata: z.literal("read"),
    }),
    default_events: z.tuple([]),
  })
  .superRefine((value, ctx) => {
    let home: URL, setup: URL;
    try {
      home = new URL(value.url);
      setup = new URL(value.setup_url);
    } catch {
      ctx.addIssue({ code: "custom", message: "Invalid GitHub manifest URL" });
      return;
    }
    if (
      home.origin === "null" ||
      !["http:", "https:"].includes(home.protocol)
    ) {
      ctx.addIssue({
        code: "custom",
        message: "Invalid GitHub homepage origin",
      });
      return;
    }
    const expected = (kind: string, id?: string) => {
      const u = new URL("/", home.origin);
      u.searchParams.set("dnt_github", kind);
      if (id) u.searchParams.set("repoId", id);
      return u.href;
    };
    const setupId = setup.searchParams.get("repoId");
    if (
      value.url !== new URL("/", home.origin).href ||
      value.hook_attributes.url !== value.url ||
      value.redirect_url !== expected("manifest") ||
      value.callback_urls[0] !== expected("oauth") ||
      !uuid.safeParse(setupId).success ||
      value.setup_url !== expected("install", setupId!)
    ) {
      ctx.addIssue({
        code: "custom",
        message:
          "GitHub App homepage, inactive webhook URL and DNT callback destinations must be canonical and match",
      });
    }
  });
export type GitHubManifest = z.infer<typeof githubManifestSchema>;

export function buildGitHubManifest(
  project: string,
  repoId: string,
  origin: string,
  synthetic = false,
): GitHubManifest {
  const slug = z
    .string()
    .regex(/^[A-Z][A-Z0-9]{1,9}$/)
    .parse(project);
  uuid.parse(repoId);
  const source = new URL(webUrl.parse(origin));
  if (
    source.pathname !== "/" ||
    source.search ||
    source.hash ||
    source.username ||
    source.password ||
    (!synthetic && source.protocol !== "https:")
  )
    throw new Error("Invalid DNT public origin");
  const home = new URL("/", source.origin).href;
  const callback = (kind: string, id?: string) => {
    const u = new URL(home);
    u.searchParams.set("dnt_github", kind);
    if (id) u.searchParams.set("repoId", id);
    return u.href;
  };
  return githubManifestSchema.parse({
    name: `DNT-${slug}-${repoId.replaceAll("-", "").slice(0, 16)}`,
    url: home,
    hook_attributes: { url: home, active: false },
    redirect_url: callback("manifest"),
    setup_url: callback("install", repoId),
    callback_urls: [callback("oauth")],
    public: false,
    request_oauth_on_install: false,
    setup_on_update: true,
    // metadata is read-only, required for identity checks; no admin access.
    default_permissions: {
      contents: "write",
      pull_requests: "write",
      metadata: "read",
    },
    default_events: [],
  });
}
