import type { Blobs, Store } from "../api/store.js";
import type { Membership, Project } from "../shared/model.js";
import {
  IntegrationError,
  type IntegrationSecrets,
  type SlackWorkspace,
} from "./integration-clients.js";
import {
  avatarKey,
  integrationKey,
  type BotIntegration,
} from "./integrations.js";
import { botKey, botRegistry, type Bot } from "./model.js";

async function* list<T>(db: Store, pk: string, prefix: string) {
  let next: string | undefined;
  do {
    const page = await db.query<T>(pk, prefix, 50, next);
    yield* page.rows;
    next = page.next;
  } while (next);
}

export async function* enrolledBots(db: Store) {
  for await (const bot of list<Bot>(db, botRegistry, "BOT#")) yield bot.value;
}

async function desiredChannels(db: Store, bot: Bot) {
  const channels = new Set<string>();
  const current = await db.get<Bot>(botRegistry, botKey(bot.id));
  if (current?.value.status !== "ready") return channels;

  for await (const { value: grant } of list<Membership>(
    db,
    `PRINCIPAL#iam:${bot.roleArn}`,
    "PROJECT#",
  )) {
    const project = await db.get<Project>(`PROJECT#${grant.project}`, "META");
    if (project && !project.value.deletedAt)
      for (const channel of project.value.slackChannels ?? [])
        channels.add(channel);
  }
  return channels;
}

const inactive = (bot: Bot) =>
  bot.status === "deleting" || bot.status === "deleted";
const description = (error: unknown, fallback: string) =>
  error instanceof IntegrationError ? error.message : fallback;

type BotSecrets = Pick<IntegrationSecrets, "readBot" | "saveBot" | "deleteBot">;

export async function reconcileIntegration(
  db: Store,
  blobs: Blobs,
  bot: Bot,
  secrets: BotSecrets,
  slack: SlackWorkspace | undefined,
  managerError: string | undefined,
  avatar?: () => Promise<string>,
) {
  const sk = integrationKey(bot.id);
  let previous = await db.get<BotIntegration>(botRegistry, sk);
  let state = previous?.value ?? {};
  if (inactive(bot) && !state.slack && !state.slackError) return;

  async function save(patch: Partial<BotIntegration>) {
    const value = { ...state, ...patch };
    if (JSON.stringify(value) === JSON.stringify(state)) return;
    const row = {
      pk: botRegistry,
      sk,
      version: (previous?.version ?? 0) + 1,
      value,
    };
    await db.commit([{ row, expected: previous?.version ?? null }]);
    previous = row;
    state = value;
  }

  async function syncSlack() {
    if (inactive(bot) && !state.slack) {
      await save({ slackError: undefined });
      return;
    }
    if (!slack) {
      await save({
        slackError:
          managerError ?? "Slack workspace authorization is required.",
      });
      return;
    }
    try {
      let profile = state.slack ?? { teamId: slack.teamId, channels: [] };
      if (profile.teamId !== slack.teamId)
        throw new IntegrationError(
          "This bot is enrolled in a different Slack workspace.",
        );

      // A checkpoint with no app ID can recover from a failure after saving the credential.
      // An uncertain create without a recoverable ID requires operator review.
      let credential =
        profile.creating || (profile.appId && !profile.userId && !inactive(bot))
          ? await secrets.readBot(bot.id)
          : undefined;
      if (credential && credential.teamId !== slack.teamId)
        throw new IntegrationError(
          "The bot credential belongs to a different Slack workspace.",
        );
      if (credential && profile.appId && credential.appId !== profile.appId)
        throw new IntegrationError(
          "The stored credential belongs to a different Slack app.",
        );
      if (profile.creating && !profile.appId) {
        if (!credential)
          throw new IntegrationError(
            "Slack app creation needs review. Check the manager's apps for this bot ID before retrying.",
          );
        profile = { ...profile, creating: undefined, appId: credential.appId };
        await save({ slack: profile });
      }

      if (inactive(bot)) {
        if (profile.appId) await slack.deleteApp(profile.appId);
        // Drop the app checkpoint before deleting the secret, so a failed retry never reads a secret
        // that Secrets Manager has already scheduled for deletion.
        await save({ slack: { teamId: slack.teamId, channels: [] } });
        await secrets.deleteBot(bot.id);
        await save({ slack: undefined, slackError: undefined });
        return;
      }

      if (!state.avatarReady) {
        await save({ slackError: undefined });
        return;
      }
      const current = await db.get<Bot>(botRegistry, botKey(bot.id));
      if (!current || inactive(current.value)) return;
      if (!profile.appId) {
        await save({ slack: { ...profile, creating: true } });
        try {
          credential = {
            ...(await slack.create(current.value)),
            teamId: slack.teamId,
          };
        } catch (error) {
          if (error instanceof IntegrationError && error.definitive)
            await save({ slack: undefined });
          throw error;
        }
        profile = { ...profile, creating: undefined, appId: credential.appId };
        try {
          await secrets.saveBot(bot.id, credential);
        } finally {
          // The app ID is needed for cleanup even if credential storage fails.
          await save({ slack: profile });
        }
      }
      const id = profile.appId!;
      if (!profile.iconSet) {
        await slack.setIcon(id, await blobs.get(avatarKey(bot.id)));
        profile = { ...profile, iconSet: true };
        await save({ slack: profile });
      }
      let user = profile.userId;
      if (!user) {
        let token = credential?.botToken;
        if (!token) {
          token = await slack.install(id);
          await secrets.saveBot(bot.id, {
            ...credential,
            appId: id,
            teamId: slack.teamId,
            botToken: token,
          });
        }
        user = await slack.identify(token);
        profile = { ...profile, userId: user };
        await save({ slack: profile });
      }

      const desired = await desiredChannels(db, bot);
      const membership = new Set(profile.channels);
      const pending = new Set(profile.inviting);
      async function recordChannels() {
        profile = {
          ...profile,
          channels: [...membership].sort(),
          inviting: [...pending].sort(),
        };
        await save({ slack: profile });
      }

      let problem: string | undefined;
      for (const channel of new Set([...membership, ...pending])) {
        if (desired.has(channel)) continue;
        try {
          await slack.kick(channel, user);
          membership.delete(channel);
          pending.delete(channel);
          await recordChannels();
        } catch (error) {
          problem ??= description(
            error,
            "Slack channel removal failed. DNT will retry.",
          );
        }
      }
      for (const channel of desired) {
        if (
          membership.has(channel) ||
          !(await desiredChannels(db, bot)).has(channel)
        )
          continue;
        const uncertain = pending.has(channel);
        pending.add(channel);
        await recordChannels();
        try {
          await slack.invite(channel, user);
          membership.add(channel);
          pending.delete(channel);
          await recordChannels();
        } catch (error) {
          if (
            !uncertain &&
            error instanceof IntegrationError &&
            error.definitive
          ) {
            pending.delete(channel);
            await recordChannels();
          }
          problem ??= description(
            error,
            "Slack channel invitation failed. DNT will retry.",
          );
        }
      }
      await save({ slackError: problem });
    } catch (error) {
      await save({
        slackError: description(
          error,
          "Slack synchronization failed. DNT will retry.",
        ),
      });
    }
  }

  // Existing installations can revoke access while a later avatar request is waiting.
  await syncSlack();
  if (
    inactive(bot) ||
    state.avatarReady ||
    !avatar ||
    (state.avatarRetryAt ?? 0) > Date.now()
  )
    return;
  try {
    const image = await avatar();
    try {
      await blobs.put(avatarKey(bot.id), image, "text/plain; charset=utf-8");
    } catch (error) {
      if (!(error instanceof Error) || error.name !== "PreconditionFailed")
        throw error;
    }
    await save({
      avatarReady: true,
      avatarError: undefined,
      avatarRetryAt: undefined,
    });
  } catch (error) {
    await save({
      avatarError: description(
        error,
        "Avatar generation failed. DNT will retry.",
      ),
      avatarRetryAt: Date.now() + 15 * 60_000,
    });
    return;
  }
  await syncSlack();
}
