import assert from "node:assert/strict";
import test from "node:test";
import { MemoryStore } from "../src/api/store.js";
import {
  agentBossDirectoryKey,
  readAgentBossCandidates,
  slackAgentCandidates,
} from "../src/bots/agent-boss-directory.js";
import { SlackClient } from "../src/bots/integration-clients.js";
import { integrationKey } from "../src/bots/integrations.js";
import { botRegistry, type Bot } from "../src/bots/model.js";
const teamId = "T012345678";
const human = {
  id: "U012345678",
  team_id: teamId,
  deleted: false,
  is_bot: false,
};
const bot = {
  id: "U012345679",
  team_id: teamId,
  deleted: false,
  is_bot: true,
  profile: {
    api_app_id: "A012345679",
    bot_id: "B012345679",
    display_name: "Jarvis",
  },
};
const chat = {
  label: "ChatGPT",
  teamId,
  appId: "A012345678",
  userId: human.id,
  botId: null,
};
test("only exact, current local Slack bot identities and explicitly registered app-mediated users are candidates", () => {
  const candidates = slackAgentCandidates(
    teamId,
    [
      human,
      bot,
      { ...bot, deleted: true, id: "U012345680" },
      { ...bot, team_id: "T912345678", id: "U012345681" },
      { ...bot, id: "U012345682", profile: { display_name: "Unidentified" } },
      { ...bot, id: "U012345683", is_stranger: true },
    ],
    [
      chat,
      { ...chat, userId: "U012345684" },
      { ...chat, teamId: "T912345678" },
      { ...chat, botId: "B012345678" },
    ],
  );
  assert.deepEqual(candidates, [
    chat,
    {
      label: "Jarvis",
      teamId,
      appId: "A012345679",
      botId: "B012345679",
      userId: bot.id,
    },
  ]);
  assert.deepEqual(slackAgentCandidates(teamId, [human], []), []);
});
test("candidate endpoint excludes the target bot and another workspace, and fails closed on stale data", async () => {
  const db = new MemoryStore(),
    t = Date.now();
  const candidates = slackAgentCandidates(teamId, [human, bot], [chat]);
  await db.commit([
    {
      row: {
        pk: botRegistry,
        sk: agentBossDirectoryKey,
        version: 1,
        value: { teamId, checkedAt: t, candidates },
      },
      expected: null,
    },
  ]);
  const target = { id: "test" } as Bot;
  await db.commit([
    {
      row: {
        pk: botRegistry,
        sk: integrationKey(target.id),
        version: 1,
        value: { slack: { teamId, appId: "A012345679", userId: bot.id } },
      },
      expected: null,
    },
  ]);
  assert.deepEqual(await readAgentBossCandidates(db, target, t), {
    available: true,
    items: [chat],
  });
  assert.deepEqual(await readAgentBossCandidates(db, target, t + 600_000), {
    available: false,
    items: [],
  });
  await db.commit([
    {
      row: {
        pk: botRegistry,
        sk: integrationKey(target.id),
        version: 2,
        value: { slack: { teamId: "T912345678" } },
      },
      expected: 1,
    },
  ]);
  assert.deepEqual(await readAgentBossCandidates(db, target, t), {
    available: false,
    items: [],
  });
});
test("Slack directory fetch verifies the workspace and follows cursor pagination", async () => {
  const calls: string[] = [];
  const slack = new SlackClient(teamId, "xoxp-test", async (request, init) => {
    const url = new URL(String(request));
    calls.push(url.pathname);
    if (url.pathname.endsWith("auth.test"))
      return Response.json({ ok: true, team_id: teamId, bot_id: "B012345679" });
    assert.equal(init?.method, "GET");
    if (!url.searchParams.has("cursor"))
      return Response.json({
        ok: true,
        members: [human],
        response_metadata: { next_cursor: "next" },
      });
    assert.equal(url.searchParams.get("cursor"), "next");
    return Response.json({
      ok: true,
      members: [bot],
      response_metadata: { next_cursor: "" },
    });
  });
  assert.deepEqual(await slack.listWorkspaceMembers("xoxb-test"), [human, bot]);
  assert.equal(calls.length, 3);
});
