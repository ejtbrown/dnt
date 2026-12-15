import type { Blobs, Row, Store } from "../api/store.js";
import { IntegrationError } from "./integration-clients.js";
import { avatarPreviewKey, type AvatarPreview } from "./integrations.js";
import { botKey, botRegistry, type Bot } from "./model.js";

export const avatarDraftKey = (bot: string) => `BOT_AVATAR_DRAFT#${bot}`;
export const avatarDraftLifetime = 30 * 60_000;

export interface AvatarDraft {
  id: string;
  principal: string;
  status: AvatarPreview["status"] | "applied" | "cancelled";
  expiresAt: number;
  error?: string;
}

export function writeAvatarDraft(
  bot: string,
  current: Row<AvatarDraft> | undefined,
  value: AvatarDraft,
) {
  return {
    row: {
      pk: botRegistry,
      sk: avatarDraftKey(bot),
      version: (current?.version ?? 0) + 1,
      value,
    },
    expected: current?.version ?? null,
  };
}

export async function generateAvatarDraft(
  db: Store,
  blobs: Blobs,
  botId: string,
  draft: Row<AvatarDraft>,
  generate: (bot: Bot) => Promise<string>,
) {
  const bot = await db.get<Bot>(botRegistry, botKey(botId));
  if (
    bot?.value.status !== "ready" ||
    draft.value.status !== "queued" ||
    draft.value.expiresAt <= Date.now()
  )
    return;
  const generating = writeAvatarDraft(botId, draft, {
    ...draft.value,
    status: "generating",
    expiresAt: Date.now() + 4 * 60_000,
  });
  await db.commit(
    [generating],
    [{ pk: bot.pk, sk: bot.sk, version: bot.version }],
  );

  let result: AvatarDraft;
  try {
    const image = await generate(bot.value);
    const current = await db.get<AvatarDraft>(botRegistry, draft.sk);
    if (current?.version !== generating.row.version) return;
    await blobs.put(
      avatarPreviewKey(botId, draft.value.id),
      image,
      "text/plain; charset=utf-8",
    );
    result = {
      ...draft.value,
      status: "ready",
      expiresAt: Date.now() + avatarDraftLifetime,
    };
  } catch (error) {
    result = {
      ...draft.value,
      status: "error",
      expiresAt: Date.now() + avatarDraftLifetime,
      error:
        error instanceof IntegrationError
          ? error.message
          : "Avatar generation failed. Please try again.",
    };
  }
  await db.commit([writeAvatarDraft(botId, generating.row, result)]);
}
