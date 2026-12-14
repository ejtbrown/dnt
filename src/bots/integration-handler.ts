import { DynamoStore, S3Blobs } from "../api/aws-store.js";
import {
  generateAvatar,
  IntegrationError,
  IntegrationSecrets,
  SlackClient,
} from "./integration-clients.js";
import { integrationKey, type BotIntegration } from "./integrations.js";
import { CognitoDirectory } from "../groups/cognito.js";
import { botRegistry } from "./model.js";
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
  // Handle revocations before spending time on any new image generations.
  bots.sort((left, right) => {
    const retiring = (status: string) =>
      Number(status === "deleting" || status === "deleted");
    return (
      retiring(right.status) - retiring(left.status) ||
      left.createdAt.localeCompare(right.createdAt)
    );
  });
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
      const state = await db.get<BotIntegration>(
        botRegistry,
        integrationKey(bot.id),
      );
      if (
        !state?.value.avatarReady &&
        (state?.value.avatarRetryAt ?? 0) <= Date.now()
      )
        pending.push(bot);
    } catch (error) {
      console.error(
        "Bot integration state update failed",
        bot.id,
        error instanceof Error ? error.name : "Error",
      );
    }
  }

  if (!pending.length || context.getRemainingTimeInMillis() < 145_000) return;
  const key = await secrets.openAIKey().catch(() => undefined);
  await Promise.all(
    pending.slice(0, 2).map(async (bot) => {
      try {
        await reconcileIntegration(
          db,
          blobs,
          bot,
          secrets,
          slack,
          managerError,
          async () => {
            if (!key)
              throw new IntegrationError(
                "The OpenAI avatar credential could not be loaded.",
              );
            return generateAvatar(key, bot);
          },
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
