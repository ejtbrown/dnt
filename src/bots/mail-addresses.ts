import { createHash } from "node:crypto";
import { Conflict, type Row, type Store, type Write } from "../api/store.js";
import { botKey, botRegistry, type Bot } from "./model.js";

const addresses = "BOT_MAIL_ADDRESS";
const mailboxKey = (id: string) => `MAILBOX#${id}`;
const adminSuffix = "-admin";
const canonicalPattern = /^bot-[0-9a-f]{32}$/;

interface Mailbox {
  canonical: string;
  alias: string;
  aliases: string[];
}

export const botMailbox = (db: Store, id: string) =>
  db.get<Mailbox>(botRegistry, mailboxKey(id));

export async function reserveMailAddresses(
  db: Store,
  bot: Bot,
): Promise<Write[]> {
  const previous = await botMailbox(db, bot.id);
  const canonical =
    previous?.value.canonical ??
    `bot-${createHash("sha256").update(bot.roleArn).digest("hex").slice(0, 32)}`;
  const stem = bot.name
    .normalize("NFKD")
    .replace(/\p{Mark}/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 48)
    .replace(/-$/, "");
  const first =
    !stem || stem.endsWith(adminSuffix) || canonicalPattern.test(stem)
      ? `bot-${bot.id.slice(0, 8)}`
      : stem;
  let alias = first;
  for (let suffix = 0; ; suffix++) {
    const claim = await db.get<{ botId: string }>(addresses, alias);
    if (!claim || claim.value.botId === bot.id) break;
    alias = `${first.slice(0, 42)}-${bot.id.slice(0, 8)}${suffix ? `-${suffix}` : ""}`;
  }
  if (alias === previous?.value.alias) return [];

  const aliases = [...new Set([...(previous?.value.aliases ?? []), alias])];
  const writes: Write[] = [];
  for (const local of [canonical, alias]) {
    const claim = await db.get<{ botId: string }>(addresses, local);
    if (claim?.value.botId === bot.id) continue;
    if (claim) throw new Conflict();
    writes.push({
      row: { pk: addresses, sk: local, version: 1, value: { botId: bot.id } },
      expected: null,
    });
  }
  return [
    ...writes,
    {
      row: {
        pk: botRegistry,
        sk: mailboxKey(bot.id),
        version: (previous?.version ?? 0) + 1,
        value: { canonical, alias, aliases },
      },
      expected: previous?.version ?? null,
    },
  ];
}

export async function ensureBotMailbox(db: Store, id: string) {
  if (await botMailbox(db, id)) return;
  const bot = await db.get<Bot>(botRegistry, botKey(id));
  if (bot?.value.status !== "ready") return;
  const writes = await reserveMailAddresses(db, bot.value);
  if (writes.length)
    await db.commit(writes, [{ pk: bot.pk, sk: bot.sk, version: bot.version }]);
}

export function displayMailAddresses(
  mailbox: Row<Mailbox> | undefined,
  domain: string,
  administrator: boolean,
) {
  if (!mailbox) return null;
  const { canonical, alias, aliases } = mailbox.value;
  return {
    address: `${alias}@${domain}`,
    canonical: `${canonical}@${domain}`,
    ...(administrator
      ? {
          adminAddress: `${alias}${adminSuffix}@${domain}`,
          previousAddresses: aliases
            .filter((local) => local !== alias)
            .map((local) => `${local}@${domain}`),
          previousAdminAddresses: aliases
            .filter((local) => local !== alias)
            .map((local) => `${local}${adminSuffix}@${domain}`),
        }
      : {}),
  };
}

export async function resolveMailRecipient(
  db: Store,
  address: string,
  domain: string,
) {
  const [local, host, extra] = address.split("@");
  if (
    host?.toLowerCase() !== domain ||
    extra !== undefined ||
    local.length > 64
  )
    return;
  const plus = local.indexOf("+");
  const base = (plus === -1 ? local : local.slice(0, plus)).toLowerCase();
  const tag = plus === -1 ? undefined : local.slice(plus + 1);
  if (
    !/^[a-z0-9][a-z0-9-]*$/.test(base) ||
    (tag !== undefined && !/^[A-Za-z0-9!#$%&'*+/=?^_`{|}~.\-]+$/.test(tag))
  )
    return;

  const administrator = base.endsWith(adminSuffix);
  const key = administrator ? base.slice(0, -adminSuffix.length) : base;
  if (administrator && (tag !== undefined || canonicalPattern.test(key)))
    return;
  const claim = await db.get<{ botId: string }>(addresses, key);
  if (!claim) return;
  const bot = await db.get<Bot>(botRegistry, botKey(claim.value.botId));
  if (bot?.value.status !== "ready") return;
  return {
    botId: bot.value.id,
    administrator,
    address: `${base}${tag === undefined ? "" : `+${tag}`}@${domain}`,
    tag,
  };
}
