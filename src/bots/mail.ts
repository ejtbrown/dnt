import { Conflict, type Store } from "../api/store.js";
import { resolveMailRecipient } from "./mail-addresses.js";

export const mailRetentionSeconds = 30 * 24 * 60 * 60;
const messageKey = (id: string) => `MESSAGE#${id}`;
const mailboxPartition = (bot: string, administrator: boolean) =>
  `BOT_MAIL#${bot}#${administrator ? "ADMIN" : "INBOX"}`;
export const sesMailId = /^[A-Za-z0-9_.-]{1,128}$/;
export const inboxMailId = /^\d{13}-[A-Za-z0-9_.-]{1,128}$/;
export const mailObjectPrefix = "inbound/";

export interface MailAddress {
  address: string;
  tag?: string;
}

export interface MailSummary {
  id: string;
  receivedAt: string;
  from: string;
  subject: string;
  recipients: MailAddress[];
}

export interface MailMessage extends MailSummary {
  text: string | null;
}

interface Delivery {
  message?: MailSummary;
  sesId: string;
}

export interface SesNotification {
  mail: {
    messageId: string;
    timestamp: string;
    source: string;
    commonHeaders?: { subject?: string; from?: string[] };
  };
  receipt: {
    recipients: string[];
    spamVerdict?: { status: string };
    virusVerdict?: { status: string };
  };
}

const cleanHeader = (value: string) =>
  value.replace(/[\x00-\x1f\x7f]/g, " ").slice(0, 400);
const currentTime = () => Math.floor(Date.now() / 1000);

export async function indexReceivedMail(
  registry: Store,
  inbox: Store,
  domain: string,
  delivery: SesNotification,
) {
  const { mail, receipt } = delivery;
  const at = Date.parse(mail.timestamp);
  const expiresAt = Math.floor(at / 1000) + mailRetentionSeconds;
  if (
    !sesMailId.test(mail.messageId) ||
    !Number.isFinite(at) ||
    expiresAt <= currentTime()
  )
    return false;
  if (
    receipt.spamVerdict?.status === "FAIL" ||
    receipt.virusVerdict?.status === "FAIL"
  )
    return false;
  const matches = await Promise.all(
    receipt.recipients.map((address) =>
      resolveMailRecipient(registry, address, domain),
    ),
  );
  const administrative = new Set(matches.flatMap((match) => match?.administrator ? [match.botId] : []));
  const recipients = new Map<string, Map<string, MailAddress>>();
  for (const match of matches) {
    if (!match || (!match.administrator && administrative.has(match.botId)))
      continue;
    const pk = mailboxPartition(match.botId, match.administrator);
    const addresses = recipients.get(pk) ?? new Map<string, MailAddress>();
    addresses.set(match.address, {
      address: match.address,
      ...(match.tag === undefined ? {} : { tag: match.tag }),
    });
    recipients.set(pk, addresses);
  }
  const id = `${String(9_999_999_999_999 - at).padStart(13, "0")}-${mail.messageId}`;
  for (const [pk, addresses] of recipients) {
    const message: MailSummary = {
      id,
      receivedAt: new Date(at).toISOString(),
      from: cleanHeader(mail.commonHeaders?.from?.[0] ?? mail.source),
      subject: cleanHeader(mail.commonHeaders?.subject ?? ""),
      recipients: [...addresses.values()],
    };
    const sk = messageKey(id);
    try {
      await inbox.commit([
        {
          row: {
            pk,
            sk,
            version: 1,
            value: { message, sesId: mail.messageId },
            expiresAt,
          },
          expected: null,
        },
      ]);
    } catch (error) {
      if (!(error instanceof Conflict) || !(await inbox.get(pk, sk)))
        throw error;
    }
  }
  return recipients.size > 0;
}

export class BotInboxes {
  constructor(
    readonly store: Store,
    readonly text: (sesId: string) => Promise<string | null>,
  ) {}

  async list(
    bot: string,
    administrator: boolean,
    limit: number,
    cursor?: string,
  ) {
    const page = await this.store.query<Delivery>(
      mailboxPartition(bot, administrator),
      "MESSAGE#",
      limit,
      cursor ? messageKey(cursor) : undefined,
    );
    const now = currentTime();
    return {
      items: page.rows.flatMap((row) =>
        row.value.message && (row.expiresAt ?? 0) > now
          ? [row.value.message]
          : [],
      ),
      nextCursor: page.next?.slice("MESSAGE#".length),
    };
  }

  async get(bot: string, administrator: boolean, id: string) {
    const row = await this.store.get<Delivery>(
      mailboxPartition(bot, administrator),
      messageKey(id),
    );
    if ((row?.expiresAt ?? 0) <= currentTime() || !row?.value.message) return;
    return { ...row.value.message, text: await this.text(row.value.sesId) };
  }

  async delete(bot: string, id: string) {
    const row = await this.store.get<Delivery>(
      mailboxPartition(bot, false),
      messageKey(id),
    );
    if ((row?.expiresAt ?? 0) <= currentTime() || !row?.value.message) return;
    await this.store.commit([
      {
        row: {
          ...row,
          version: row.version + 1,
          value: { sesId: row.value.sesId },
        },
        expected: row.version,
      },
    ]);
  }
}
