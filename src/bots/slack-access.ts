import type { Store } from "../api/store.js";
import type { Membership, Project } from "../shared/model.js";
import {
  integrationKey,
  slackMessagingVersion,
  type BotIntegration,
} from "./integrations.js";
import { agentBossesInput, botRegistry, type Bot } from "./model.js";

export async function projectSlackAccess(db: Store, roleArn: string) {
  const channels = new Map<string, boolean>();
  let next: string | undefined;
  do {
    const page = await db.query<Membership>(
      `PRINCIPAL#iam:${roleArn}`,
      "PROJECT#",
      50,
      next,
    );
    for (const { value: grant } of page.rows) {
      const project = await db.get<Project>(`PROJECT#${grant.project}`, "META");
      if (!project || project.value.deletedAt) continue;
      for (const channel of project.value.slackChannels ?? []) {
        const participates = project.value.slackGeneralConversation === true;
        channels.set(channel, (channels.get(channel) ?? true) && participates);
      }
    }
    next = page.next;
  } while (next);
  return channels;
}

export async function runnerSlackAccess(db: Store, bot: Bot, now = Date.now()) {
  const state = await db.get<BotIntegration>(
    botRegistry,
    integrationKey(bot.id),
  );
  const slack = state?.value.slack;
  if (
    !slack?.appId ||
    !slack.userId ||
    slack.messagingVersion !== slackMessagingVersion
  )
    return undefined;
  const desired = await projectSlackAccess(db, bot.roleArn);
  const confirmed = new Set(slack.channels);
  const channels = [...desired]
    .filter(([id]) => confirmed.has(id))
    .map(([id, generalConversation]) => ({ id, generalConversation }))
    .sort((a, b) => a.id.localeCompare(b.id));

  // Apply current DNT bosses even when the cached Slack identity lookup ran before an edit.
  const mappings =
    slack.dm && now - slack.dm.checkedAt < 10 * 60_000 ? slack.dm.users : {};
  const dmUsers = [
    ...new Set(bot.bosses.map((boss) => mappings[boss]).filter(Boolean)),
  ].sort();
  return {
    teamId: slack.teamId,
    appId: slack.appId,
    userId: slack.userId,
    channels,
    dmUsers,
    // Scope exact agent identities to this bot's current Slack workspace,
    // without extending its existing channel or human DNT privileges.
    // Legacy records and malformed persisted inputs fail closed.
    agentBosses: (
      agentBossesInput.safeParse(bot.agentBosses ?? []).data ?? []
    ).filter((boss) => boss.teamId === slack.teamId),
  };
}
