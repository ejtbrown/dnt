import { z } from "zod";

export const secretIdSchema = z
  .uuid()
  .refine((value) => value === value.toLowerCase());
export const secretName = z.string().trim().min(1).max(120);
export const secretCatalogInput = z.strictObject({
  id: secretIdSchema,
  name: secretName,
  description: z.string().trim().max(500).default(""),
});
export const secretCatalogPatch = secretCatalogInput.omit({ id: true });
export const allowedSecretOperations = [
  "instagram.read_metrics",
  "instagram.publish",
  "instagram.comment",
  "instagram.publish_reel",
  "facebook.publish_reel",
] as const;
export type SecretOperation = (typeof allowedSecretOperations)[number];
export const secretGrantInput = z
  .strictObject({
    read: z.boolean(),
    write: z.boolean(),
    use: z.boolean(),
    modelReadable: z.boolean(),
    allowedOperations: z
      .array(z.enum(allowedSecretOperations))
      .max(allowedSecretOperations.length),
  })
  .superRefine((grant, context) => {
    if (grant.modelReadable && !grant.read)
      context.addIssue({
        code: "custom",
        message: "Raw exposure requires read access",
      });
    if (grant.allowedOperations.length && !grant.use)
      context.addIssue({
        code: "custom",
        message: "Operations require Use access",
      });
    if (
      new Set(grant.allowedOperations).size !== grant.allowedOperations.length
    )
      context.addIssue({ code: "custom", message: "Duplicate operations" });
  });
export type SecretGrant = z.infer<typeof secretGrantInput>;
export const noSecretGrant = (): SecretGrant => ({
  read: false,
  write: false,
  use: false,
  modelReadable: false,
  allowedOperations: [],
});
export type SecretGrantView = SecretGrant & { botId: string; active: boolean };
export interface SecretCatalog {
  id: string;
  project: string;
  name: string;
  description: string;
  version: number;
  createdAt: string;
  updatedAt: string;
  grants: SecretGrantView[];
  deletionPending?: boolean;
}
export interface SecretBot {
  id: string;
  name: string;
}
export interface SecretVaultMetadata {
  version: number;
  deleted: boolean;
}

const utf8Bytes = (text: string) => new TextEncoder().encode(text).length;
const fieldName = z
  .string()
  .regex(/^[A-Za-z][A-Za-z0-9_.-]{0,63}$/)
  .refine((name) => !["constructor", "prototype", "__proto__"].includes(name));
export const fieldsSchema = z
  .record(
    fieldName,
    z
      .string()
      .min(1)
      .max(8192)
      .refine((value) => utf8Bytes(value) <= 8192),
  )
  .refine(
    (fields) =>
      Object.keys(fields).length >= 1 && Object.keys(fields).length <= 32,
  )
  .refine(
    (fields) =>
      Object.entries(fields).reduce(
        (size, [key, value]) => size + utf8Bytes(key) + utf8Bytes(value),
        0,
      ) <= 16_384,
  );
export const secretFieldsInput = z.strictObject({ fields: fieldsSchema });
export const vaultVersionSchema = z
  .number()
  .int()
  .nonnegative()
  .max(Number.MAX_SAFE_INTEGER);
export const vaultMetadataSchema = z.strictObject({
  version: vaultVersionSchema,
  deleted: z.boolean(),
});
export const vaultReadSchema = z.strictObject({
  version: vaultVersionSchema.positive(),
  fields: fieldsSchema,
});
const socialId = z.string().regex(/^\d{1,32}$/);
// Matches broker request IDs exactly: lower-case canonical UUID version 4.
export const publicationIdSchema = z
  .string()
  .regex(
    /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
  );
const socialText = z
  .string()
  .min(1)
  .max(2200)
  .refine(
    (value) => !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u.test(value),
  );
const imageUrl = z.url().refine((value) => {
  const url = new URL(value);
  return (
    url.protocol === "https:" &&
    !url.username &&
    !url.password &&
    !url.hash &&
    value.length <= 2048
  );
});
const reelParameters = z.strictObject({
  fileId: secretIdSchema,
  versionId: secretIdSchema,
  caption: socialText,
});
export const useInput = z.discriminatedUnion("operation", [
  z.strictObject({
    operation: z.literal("instagram.read_metrics"),
    parameters: z.strictObject({ mediaId: socialId }),
  }),
  z.strictObject({
    operation: z.literal("instagram.publish"),
    parameters: z.union([
      z.strictObject({ imageUrl, caption: socialText }),
      z.strictObject({ publicationId: publicationIdSchema }),
    ]),
  }),
  z.strictObject({
    operation: z.literal("instagram.publish_reel"),
    parameters: reelParameters,
  }),
  z.strictObject({
    operation: z.literal("facebook.publish_reel"),
    parameters: reelParameters,
  }),
  z.strictObject({
    operation: z.literal("instagram.comment"),
    parameters: z.strictObject({
      commentId: socialId,
      message: socialText,
    }),
  }),
]);
export type SecretUse = z.infer<typeof useInput>;
const reelResult = (platform: "instagram" | "facebook") =>
  z.union([
    z.strictObject({
      publicationId: publicationIdSchema,
      status: z.enum(["pending", "failed", "reconcile_required"]),
    }),
    z
      .strictObject({
        publicationId: publicationIdSchema,
        status: z.literal("published"),
        mediaId: socialId,
        permalink: z.string().max(500).url(),
      })
      .refine((x) => {
        const u = new URL(x.permalink);
        return (
          u.protocol === "https:" &&
          !u.username &&
          !u.password &&
          !u.port &&
          !u.search &&
          !u.hash &&
          (platform === "instagram"
            ? ["www.instagram.com", "instagram.com"].includes(u.hostname) &&
              /^\/(?:reel|p)\/[A-Za-z0-9_-]+\/?$/.test(u.pathname)
            : ["www.facebook.com", "facebook.com"].includes(u.hostname) &&
              new RegExp(
                "^/(?:reel/|[A-Za-z0-9._-]+/videos/)" + x.mediaId + "/?$",
              ).test(u.pathname))
        );
      }),
  ]);
export const useResultSchemas = {
  "instagram.read_metrics": z.strictObject({
    metrics: z.strictObject({
      reach: z.number().int().nonnegative(),
      likes: z.number().int().nonnegative(),
      comments: z.number().int().nonnegative(),
    }),
  }),
  "instagram.publish": z.union([
    z.strictObject({ mediaId: socialId }),
    z.strictObject({
      publicationId: publicationIdSchema,
      status: z.literal("pending"),
    }),
  ]),
  "instagram.comment": z.strictObject({ commentId: socialId }),
  "instagram.publish_reel": reelResult("instagram"),
  "facebook.publish_reel": reelResult("facebook"),
} as const;

/** Only the service's role-checked mint may append a trusted media descriptor.
 * The external schema never accepts URLs or source metadata for reel calls. */
export type ReelSource = {
  size: number;
  sha256: string;
  downloadUrl: string;
  expiresAt: string;
};
export type VaultSecretUse =
  | Exclude<
      SecretUse,
      { operation: "instagram.publish_reel" | "facebook.publish_reel" }
    >
  | {
      operation: "instagram.publish_reel" | "facebook.publish_reel";
      parameters: z.infer<typeof reelParameters> & { source: ReelSource };
    };
