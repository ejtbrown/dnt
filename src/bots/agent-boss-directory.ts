import { z } from "zod";
import type { Store } from "../api/store.js";
import { integrationKey, type BotIntegration } from "./integrations.js";
import {
  agentBossInput,
  agentBossKey,
  botRegistry,
  type AgentBoss,
  type Bot,
} from "./model.js";

// Metadata only; no Slack credentials, emails, or messages are stored here.
// App-mediated identities are separately registered by a trusted operator
// from authenticated sender metadata, never inferred from an app's bot user.
export const agentBossDirectoryKey = "AGENT_BOSS_DIRECTORY";
export const agentBossRegistrationsKey = "AGENT_BOSS_REGISTRATIONS";
export const agentBossDirectoryLifetime = 10 * 60_000;
export const agentBossDirectoryRefresh = 5 * 60_000;
const directoryInput = z.object({
  teamId: z.string().regex(/^T[A-Z0-9]{8,31}$/),
  checkedAt: z.number().finite(),
  candidates: z.array(agentBossInput).max(500),
});
export type AgentBossDirectory = z.infer<typeof directoryInput>;
export type AgentBossCandidatePage = { available: boolean; items: AgentBoss[] };

type SlackMember = {
  id?: unknown;
  team_id?: unknown;
  deleted?: unknown;
  is_bot?: unknown;
  is_app_user?: unknown;
  is_stranger?: unknown;
  name?: unknown;
  real_name?: unknown;
  profile?: {
    api_app_id?: unknown;
    bot_id?: unknown;
    display_name?: unknown;
    real_name?: unknown;
  };
};
function activeLocal(member: SlackMember, teamId: string) {
  return (
    member.team_id === teamId &&
    member.deleted === false &&
    member.is_stranger !== true
  );
}
export function slackAgentCandidates(
  teamId: string,
  members: SlackMember[],
  registrations: unknown,
): AgentBoss[] {
  const result = new Map<string, AgentBoss>();
  function add(input: unknown) {
    const parsed = agentBossInput.safeParse(input);
    if (parsed.success && parsed.data.teamId === teamId)
      result.set(agentBossKey(parsed.data), parsed.data);
  }
  const humans = new Set<unknown>();
  for (const m of members) {
    if (!activeLocal(m, teamId)) continue;
    if (m.is_bot === true) {
      const label = [
        m.profile?.display_name,
        m.profile?.real_name,
        m.real_name,
        m.name,
      ].find((v): v is string => typeof v === "string" && !!v.trim());
      add({
        label: label?.trim().slice(0, 100),
        teamId,
        appId: m.profile?.api_app_id,
        userId: m.id,
        botId: m.profile?.bot_id,
      });
    } else if (m.is_bot === false && m.is_app_user !== true) humans.add(m.id);
  }
  // Only a previously verified app-mediated tuple can be offered, and its
  // human sender must still be active in this exact workspace.
  if (Array.isArray(registrations))
    for (const registration of registrations) {
      const parsed = agentBossInput.safeParse(registration);
      if (
        parsed.success &&
        parsed.data.botId === null &&
        humans.has(parsed.data.userId)
      )
        add(parsed.data);
    }
  if (result.size > 500)
    throw new Error("Slack agent directory exceeds its supported size");
  return [...result.values()].sort(
    (a, b) =>
      a.label.localeCompare(b.label) ||
      agentBossKey(a).localeCompare(agentBossKey(b)),
  );
}

export async function readAgentBossCandidates(
  db: Store,
  target?: Bot,
  now = Date.now(),
): Promise<AgentBossCandidatePage> {
  const stored = await db.get<AgentBossDirectory>(
    botRegistry,
    agentBossDirectoryKey,
  );
  const parsed = directoryInput.safeParse(stored?.value);
  if (
    !parsed.success ||
    parsed.data.checkedAt > now ||
    now - parsed.data.checkedAt >= agentBossDirectoryLifetime
  )
    return { available: false, items: [] };
  const directory = parsed.data;
  const state =
    target &&
    (await db.get<BotIntegration>(botRegistry, integrationKey(target.id)));
  const slack = state?.value.slack;
  if (slack && slack.teamId !== directory.teamId)
    return { available: false, items: [] };
  return {
    available: true,
    items: directory.candidates.filter(
      (boss) =>
        boss.teamId === directory.teamId &&
        !(slack?.appId === boss.appId && slack?.userId === boss.userId),
    ),
  };
}
