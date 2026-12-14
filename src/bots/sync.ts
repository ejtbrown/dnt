import { Conflict, type Store, type Write } from "../api/store.js";
import { botKey, botRegistry, botSyncKey, type Bot } from "./model.js";

export interface BotRoles {
  provision(bot: Bot): Promise<string | undefined>;
  remove(bot: Bot): Promise<void>;
}

export async function requestBotSync(db: Store, id: string): Promise<Write> {
  const sk = botSyncKey(id);
  const previous = await db.get(botRegistry, sk);
  return {
    row: {
      pk: botRegistry,
      sk,
      version: (previous?.version ?? 0) + 1,
      value: { id },
    },
    expected: previous?.version ?? null,
  };
}

// The worker is serialized. Read current intent on every delivery, including replay.
export async function synchronizeBot(db: Store, roles: BotRoles, id: string) {
  const bot = await db.get<Bot>(botRegistry, botKey(id));
  if (!bot || bot.value.status === "ready" || bot.value.status === "deleted")
    return;

  const update = async (
    status: Bot["status"],
    error?: string,
    profileArn = bot.value.profileArn,
  ) => {
    const version = bot.version + 1;
    const value = {
      ...bot.value,
      version,
      status,
      error,
      profileArn,
      updatedAt: new Date().toISOString(),
    };
    await db.commit([
      { row: { ...bot, version, value }, expected: bot.version },
    ]);
  };
  const superseded = async () =>
    (await db.get(bot.pk, bot.sk))?.version !== bot.version;

  try {
    if (bot.value.status === "deleting") {
      await roles.remove(bot.value);
      await update("deleted");
    } else {
      const profileArn = await roles.provision(bot.value);
      await update("ready", undefined, profileArn);
    }
  } catch (error) {
    if (error instanceof Conflict) {
      if (await superseded()) return;
      throw error;
    }
    const reason =
      error instanceof Error && error.name === "BotTrustAnchorMissing"
        ? "The IAM Roles Anywhere trust anchor has not been configured."
        : "IAM role synchronization failed. Retry or check the worker logs.";
    if (bot.value.error !== reason) {
      try {
        await update(bot.value.status, reason);
      } catch (writeError) {
        if (writeError instanceof Conflict && (await superseded())) return;
        throw writeError;
      }
    }
    throw error;
  }
}
