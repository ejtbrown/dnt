import { z } from "zod";
export const githubId = z
  .string()
  .regex(/^[1-9]\d{0,39}$/)
  .refine((x) => Number.isSafeInteger(Number(x)));
// Exactly the broker's conservative branch ref validator, case-sensitive and
// literal. Deliberately no wildcard, implicit main, prefix, or fuzzy matching.
export const mergeBaseSchema = z
  .string()
  .min(1)
  .max(200)
  .regex(/^[A-Za-z0-9][A-Za-z0-9._/-]*$/)
  .refine(
    (ref) =>
      !ref.includes("..") &&
      !ref.includes("//") &&
      !ref.endsWith("/") &&
      !ref.endsWith(".") &&
      !ref
        .split("/")
        .some(
          (segment) => segment.startsWith(".") || segment.endsWith(".lock"),
        ),
  );
export const mergeBasesSchema = z
  .array(mergeBaseSchema)
  .max(20)
  .refine((refs) => new Set(refs).size === refs.length);
export const repoGrantSchema = z
  .strictObject({
    read: z.boolean(),
    publish: z.boolean(),
    merge: z.boolean(),
    mergeBases: mergeBasesSchema.default([]),
  })
  .refine((grant) => grant.merge || grant.mergeBases.length === 0);
export type RepoGrant = z.infer<typeof repoGrantSchema>;
export const emptyRepoGrant = (): RepoGrant => ({
  read: false,
  publish: false,
  merge: false,
  mergeBases: [],
});
export const appResult = z.strictObject({
  appId: githubId,
  clientId: z.string().regex(/^[A-Za-z0-9_.-]{8,200}$/),
  appSlug: z.string().regex(/^[a-z0-9][a-z0-9-]{0,99}$/),
  version: z.number().int().positive(),
});
export const installationResult = z.strictObject({
  appId: githubId,
  installationId: githubId,
  repositoryId: githubId,
  authorizedGithubUserId: githubId,
  repository: z.string().max(190),
  permissions: z.strictObject({
    contents: z.enum(["read", "write"]),
    pullRequests: z.enum(["read", "write"]),
  }),
  version: z.number().int().positive(),
});
export const repoUseInput = z.discriminatedUnion("operation", [
  z.strictObject({
    operation: z.literal("github.read"),
    parameters: z.strictObject({
      path: z.string().min(1).max(1000),
      ref: z.string().min(1).max(255),
    }),
  }),
  z.strictObject({
    operation: z.literal("github.publish"),
    parameters: z.strictObject({
      head: z.string().min(1).max(255),
      base: z.string().min(1).max(255),
      title: z.string().min(1).max(256),
      body: z.string().max(16000),
    }),
  }),
  z.strictObject({
    operation: z.literal("github.merge"),
    parameters: z.strictObject({
      number: z.number().int().positive(),
      expectedHeadSha: z.string().regex(/^[0-9a-f]{40}$/),
    }),
  }),
]);
export type RepoUse = z.infer<typeof repoUseInput>;
const sha = z.string().regex(/^[0-9a-f]{40}$/);
export const repoUseResults = {
  "github.read": z.strictObject({
    sha,
    contentBase64: z
      .string()
      .regex(/^[A-Za-z0-9+/]*={0,2}$/)
      .max(100000),
  }),
  "github.publish": z.strictObject({
    number: z.number().int().positive(),
    headSha: sha,
  }),
  "github.merge": z.strictObject({ sha, merged: z.literal(true) }),
} as const;
export type RepoAuthView = {
  repoId: string;
  status:
    | "unconfigured"
    | "awaiting_installation"
    | "authorized"
    | "recovery_required";
  version: number;
  appId?: string;
  clientId?: string;
  appSlug?: string;
  installationId?: string;
  repositoryId?: string;
  authorizedGithubUserId?: string;
  permissions?: { contents: "read" | "write"; pullRequests: "read" | "write" };
  grants: (RepoGrant & { botId: string; active: boolean })[];
  synthetic?: boolean;
};
