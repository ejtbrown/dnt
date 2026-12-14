import { z } from "zod";

export const botRegistry = "BOTS";
export const runnerRoleName = "dnt-openclaw-runner";
export const runnerRoleArn = (account: string) =>
  `arn:aws:iam::${account}:role/${runnerRoleName}`;
export const codexHosts = ["mac-dev", "linux-dev", "win11-dev"] as const;
export const botRolePath = "/dnt/bots/";
export const botId = z.uuid();
export const botRoleName = (id: string) => `dnt-bot-${id}`;
export const botRoleArn = (account: string, id: string) =>
  `arn:aws:iam::${account}:role${botRolePath}${botRoleName(id)}`;
export const botKey = (id: string) => `BOT#${id}`;
export const botSyncKey = (id: string) => `BOT_SYNC#${id}`;

const roleSuffix = /\/dnt-bot-([0-9a-f-]+)\/?$/;
const parseRoleId = (arn: string) => {
  const id = roleSuffix.exec(arn)?.[1];
  return id && botId.safeParse(id).success ? id : undefined;
};

export function managedBotPrincipal(principal: string) {
  if (!/^iam:arn:aws:iam::\d{12}:role\/dnt\/bots\//.test(principal))
    return undefined;
  return parseRoleId(principal);
}

export function managedBotSession(arn: unknown) {
  if (typeof arn !== "string") return undefined;
  const session =
    /^arn:aws:sts::(\d{12}):assumed-role\/(dnt-bot-[^/]+)\/[^/]+$/.exec(arn);
  const id = session && parseRoleId(`/${session[2]}`);
  return id ? { id, account: session[1] } : undefined;
}

export const botInput = z.strictObject({
  name: z.string().trim().min(1).max(100),
  soul: z.string().max(32_000),
  codexHosts: z
    .array(z.enum(codexHosts))
    .max(3)
    .refine(
      (hosts) => new Set(hosts).size === hosts.length,
      "Choose each host once",
    )
    .optional(),
  bosses: z
    .array(
      z
        .string()
        .max(300)
        .regex(/^cognito:[^\s#]+$/),
    )
    .min(1)
    .max(20)
    .refine(
      (bosses) => new Set(bosses).size === bosses.length,
      "Choose each boss once",
    ),
});
export const botPatch = botInput.partial();
export type BotInput = z.infer<typeof botInput>;
export interface Bot extends BotInput {
  id: string;
  roleArn: string;
  profileArn?: string;
  status: "provisioning" | "ready" | "deleting" | "deleted";
  error?: string;
  version: number;
  createdAt: string;
  updatedAt: string;
}

export const botGrantInput = z.strictObject({
  role: z.enum(["User", "Maintainer"]),
});
