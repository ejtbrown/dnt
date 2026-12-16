import { DynamoStore, S3Blobs } from "../api/aws-store.js";
import {
  generateAvatar,
  IntegrationError,
  IntegrationSecrets,
  SlackClient,
} from "./integration-clients.js";
import { integrationKey, type BotIntegration } from "./integrations.js";
import {
  avatarDraftKey,
  generateAvatarDraft,
  type AvatarDraft,
} from "./avatar-drafts.js";
import { CognitoDirectory } from "../groups/cognito.js";
import { botRegistry } from "./model.js";
import { ensureBotMailbox } from "./mail-addresses.js";
import {
  enrolledBots,
  reconcileIntegration,
} from "./reconcile-integrations.js";

const db = new DynamoStore(process.env.TABLE_NAME!);
const blobs = new S3Blobs(process.env.CONTENT_BUCKET!);
const secrets = new IntegrationSecrets();
const directory = new CognitoDirectory(process.env.COGNITO_POOL_ID!);

export async function handler(
  _event: unknown,
  context: { getRemainingTimeInMillis(): number },
) {
  let slack: SlackClient | undefined;
  let managerError: string | undefined;
  try {
    const manager = await secrets.manager();
    if (manager) {
      const client = new SlackClient(manager.teamId, manager.userToken);
      await client.verify();
      slack = client;
    }
  } catch (error) {
    managerError =
      error instanceof IntegrationError
        ? error.message
        : "The Slack manager credential could not be loaded.";
  }

  const bots = [];
  for await (const bot of enrolledBots(db)) bots.push(bot);
  if (process.env.MAIL_DOMAIN) {
    for (const bot of bots) {
      if (bot.status !== "ready") continue;
      try {
        await ensureBotMailbox(db, bot.id);
      } catch (error) {
        console.error(
          "Bot mailbox enrollment will retry",
          error instanceof Error ? error.name : "Error",
        );
      }
    }
  }
  // Handle revocations before spending time on any new image generations.
  bots.sort((left, right) => {
    const retiring = (status: string) =>
      Number(status === "deleting" || status === "deleted");
    return (
      retiring(right.status) - retiring(left.status) ||
      left.createdAt.localeCompare(right.createdAt)
    );
  });
  const previews = [];
  const pending = [];
  for (const bot of bots) {
    if (context.getRemainingTimeInMillis() < 155_000) break;
    try {
      await reconcileIntegration(
        db,
        blobs,
        bot,
        secrets,
        slack,
        managerError,
        undefined,
        directory,
      );
      if (bot.status === "deleting" || bot.status === "deleted") continue;
      if (bot.status === "ready") {
        const draft = await db.get<AvatarDraft>(
          botRegistry,
          avatarDraftKey(bot.id),
        );
        if (
          draft?.value.status === "queued" &&
          draft.value.expiresAt > Date.now()
        ) {
          previews.push({ bot, draft });
          continue;
        }
      }
      const state = await db.get<BotIntegration>(
        botRegistry,
        integrationKey(bot.id),
      );
      if (
        !state?.value.avatarReady &&
        (state?.value.avatarRetryAt ?? 0) <= Date.now()
      )
        pending.push({ bot, draft: undefined });
    } catch (error) {
      console.error(
        "Bot integration state update failed",
        bot.id,
        error instanceof Error ? error.name : "Error",
      );
    }
  }

  const jobs = [...previews, ...pending].slice(0, 2);
  if (!jobs.length || context.getRemainingTimeInMillis() < 145_000) return;
  const key = await secrets.openAIKey().catch(() => undefined);
  await Promise.all(
    jobs.map(async ({ bot, draft }) => {
      function generate(current: typeof bot) {
        if (!key)
          throw new IntegrationError(
            "The OpenAI avatar credential could not be loaded.",
          );
        return generateAvatar(key, current);
      }
      try {
        if (draft) {
          await generateAvatarDraft(db, blobs, bot.id, draft, generate);
          return;
        }
        await reconcileIntegration(
          db,
          blobs,
          bot,
          secrets,
          slack,
          managerError,
          () => generate(bot),
          directory,
        );
      } catch (error) {
        console.error(
          "Bot avatar state update failed",
          bot.id,
          error instanceof Error ? error.name : "Error",
        );
      }
    }),
  );
}
