import type { Blobs, Store } from "../api/store.js";
import type { Directory } from "../groups/model.js";
import { projectSlackAccess } from "./slack-access.js";
import {
  IntegrationError,
  type IntegrationSecrets,
  type SlackWorkspace,
} from "./integration-clients.js";
import {
  avatarKey,
  integrationKey,
  slackMessagingVersion,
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
  const current = await db.get<Bot>(botRegistry, botKey(bot.id));
  return current?.value.status === "ready"
    ? projectSlackAccess(db, current.value.roleArn)
    : new Map<string, boolean>();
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
  directory?: Pick<Directory, "resolve">,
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
        profile.creating ||
        (profile.appId &&
          !inactive(bot) &&
          (!profile.userId ||
            profile.messagingVersion !== slackMessagingVersion))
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
        profile = {
          ...profile,
          creating: undefined,
          appId: credential.appId,
          messagingVersion: slackMessagingVersion,
        };
        try {
          await secrets.saveBot(bot.id, credential);
        } finally {
          // The app ID is needed for cleanup even if credential storage fails.
          await save({ slack: profile });
        }
      }
      const id = profile.appId!;
      if (
        !profile.iconSet ||
        profile.iconAvatarRevision !== state.avatarRevision
      ) {
        await slack.setIcon(
          id,
          await blobs.get(avatarKey(bot.id, state.avatarRevision)),
        );
        profile = {
          ...profile,
          iconSet: true,
          iconAvatarRevision: state.avatarRevision,
        };
        await save({ slack: profile });
      }
      let user = profile.userId;
      const upgrading = profile.messagingVersion !== slackMessagingVersion;
      if (upgrading) await slack.update(id, current.value);
      if (!user || upgrading) {
        if (!credential?.botToken || upgrading) {
          const installation = await slack.install(id);
          credential = {
            appId: id,
            teamId: slack.teamId,
            botToken: installation.botToken,
            appToken: installation.appToken ?? credential?.appToken,
          };
          await secrets.saveBot(bot.id, credential);
        }
        const verifiedUser = await slack.identify(credential.botToken!);
        if (user && user !== verifiedUser)
          throw new IntegrationError(
            "The Slack installation returned a different bot identity.",
          );
        user = verifiedUser;
        profile = {
          ...profile,
          userId: user,
          messagingVersion: slackMessagingVersion,
        };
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
      for (const channel of desired.keys()) {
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
      const bosses = [...current.value.bosses].sort();
      if (
        directory &&
        (!profile.dm ||
          profile.dm.checkedAt + 5 * 60_000 <= Date.now() ||
          JSON.stringify(profile.dm.bosses) !== JSON.stringify(bosses))
      ) {
        try {
          const token = (credential ?? (await secrets.readBot(bot.id)))
            ?.botToken;
          if (!token)
            throw new IntegrationError(
              "The Slack bot credential is unavailable for boss DMs.",
            );
          const users: Record<string, string> = {};
          for (const principal of bosses) {
            const account = await directory.resolve(principal);
            if (!account?.enabled || !account.emailVerified || !account.email)
              continue;
            const slackUser = await slack.lookupBoss(token, account.email);
            if (slackUser) users[principal] = slackUser;
          }
          profile = {
            ...profile,
            dm: { checkedAt: Date.now(), bosses, users },
          };
          await save({ slack: profile });
        } catch (error) {
          problem ??= description(
            error,
            "Slack boss identity lookup failed. DNT will retry.",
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
