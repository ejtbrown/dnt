import { z } from "zod";

export const socialMode = z.enum([
  "instagram",
  "instagram-facebook",
  "facebook",
]);
export type SocialMode = z.infer<typeof socialMode>;
const id = z.string().regex(/^[1-9][0-9]{0,31}$/);
const version = z.number().int().nonnegative();
const mode = socialMode;
const credential = {
  tokenField: z
    .string()
    .regex(/^[A-Za-z][A-Za-z0-9_.-]{0,63}$/)
    .refine((s) => !["constructor", "prototype"].includes(s)),
  pageId: id.optional(),
};
export const socialAction = z
  .discriminatedUnion("action", [
    z.strictObject({ action: z.literal("status"), mode }),
    z.strictObject({ action: z.literal("verify"), mode, ...credential }),
    z.strictObject({
      action: z.literal("connect"),
      mode,
      ...credential,
      accountId: id,
      revision: version,
    }),
    z.strictObject({
      action: z.literal("disconnect"),
      mode,
      revision: version,
    }),
  ])
  .refine(
    (a) => !("pageId" in a && a.pageId) || a.mode === "instagram-facebook",
  );
export type SocialAction = z.infer<typeof socialAction>;
export const socialState = z.strictObject({
  revision: version,
  connected: z.boolean(),
  mode: mode.optional(),
  accountId: id.optional(),
  name: z.string().min(1).max(200).optional(),
});
export type SocialState = z.infer<typeof socialState>;
