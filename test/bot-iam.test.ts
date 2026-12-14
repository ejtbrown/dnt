import assert from "node:assert/strict";
import test from "node:test";
import {
  AttachRolePolicyCommand,
  CreateRoleCommand,
  DeleteRoleCommand,
  DetachRolePolicyCommand,
  GetRoleCommand,
  IAMClient,
  type Role,
} from "@aws-sdk/client-iam";
import {
  CreateProfileCommand,
  DeleteProfileCommand,
  ListProfilesCommand,
  ListTagsForResourceCommand,
  RolesAnywhereClient,
  type ProfileDetail,
} from "@aws-sdk/client-rolesanywhere";
import { IamBotRoles } from "../src/bots/iam.js";
import { botRoleArn, botRoleName, type Bot } from "../src/bots/model.js";

test("AWS enrollment binds a role to the bot certificate and removes only its owned resources", async (t) => {
  const account = "123456789012";
  const id = "a11b3bca-616f-4023-b902-1572409f1f8f";
  const trustAnchor = `arn:aws:rolesanywhere:us-east-2:${account}:trust-anchor/bootstrap`;
  const accessPolicy = `arn:aws:iam::${account}:policy/dnt-bot-access`;
  const roleArn = botRoleArn(account, id);
  const profileArn = `arn:aws:rolesanywhere:us-east-2:${account}:profile/bot`;
  const now = new Date().toISOString();
  const bot: Bot = {
    id,
    roleArn,
    name: "Builder",
    soul: "",
    bosses: [],
    status: "provisioning",
    version: 1,
    createdAt: now,
    updatedAt: now,
  };
  const iam = new IAMClient({ region: "us-east-2" });
  const profiles = new RolesAnywhereClient({ region: "us-east-2" });
  let role: Role | undefined;
  let profile: ProfileDetail | undefined;
  let attached = false;
  let creations = 0;
  const missingRole = Object.assign(new Error("Role missing"), {
    name: "NoSuchEntityException",
  });
  const foreignProfile = {
    name: botRoleName(id),
    profileArn: profileArn + "-foreign",
    profileId: "foreign",
    roleArns: [roleArn],
    enabled: true,
  };
  t.mock.method(iam, "send", async (command: unknown) => {
    if (command instanceof GetRoleCommand) {
      if (!role) throw missingRole;
      return { Role: role };
    }
    if (command instanceof CreateRoleCommand) {
      assert.equal(command.input.PermissionsBoundary, accessPolicy);
      const trust = JSON.parse(command.input.AssumeRolePolicyDocument!);
      assert.deepEqual(trust.Statement[0].Condition, {
        ArnEquals: { "aws:SourceArn": trustAnchor },
        StringEquals: { "aws:PrincipalTag/x509Subject/CN": botRoleName(id) },
      });
      role = {
        Arn: roleArn,
        RoleName: botRoleName(id),
        Path: "/dnt/bots/",
        RoleId: id,
        CreateDate: new Date(),
        Tags: command.input.Tags,
        PermissionsBoundary: { PermissionsBoundaryArn: accessPolicy },
      };
      return { Role: role };
    }
    if (
      command instanceof AttachRolePolicyCommand ||
      command instanceof DetachRolePolicyCommand
    ) {
      assert.equal(command.input.PolicyArn, accessPolicy);
      attached = command instanceof AttachRolePolicyCommand;
      return {};
    }
    if (command instanceof DeleteRoleCommand) {
      assert.equal(attached, false);
      role = undefined;
      return {};
    }
    throw new Error("Unexpected IAM operation");
  });
  t.mock.method(profiles, "send", async (command: unknown) => {
    if (command instanceof ListProfilesCommand)
      return { profiles: [foreignProfile, ...(profile ? [profile] : [])] };
    if (command instanceof ListTagsForResourceCommand)
      return {
        tags:
          command.input.resourceArn === profileArn
            ? [{ key: "DntBotId", value: id }]
            : [],
      };
    if (command instanceof CreateProfileCommand) {
      creations++;
      assert.deepEqual(command.input.roleArns, [roleArn]);
      assert.equal(command.input.durationSeconds, 900);
      profile = { ...foreignProfile, profileArn, profileId: "owned" };
      return { profile };
    }
    if (command instanceof DeleteProfileCommand) {
      assert.equal(command.input.profileId, "owned");
      profile = undefined;
      return {};
    }
    throw new Error("Unexpected Roles Anywhere operation");
  });

  const roles = new IamBotRoles(trustAnchor, accessPolicy, iam, profiles);
  assert.equal(await roles.provision(bot), profileArn);
  assert.equal(await roles.provision(bot), profileArn);
  assert.equal(creations, 1);
  await roles.remove(bot);
  await roles.remove(bot);
  assert.equal(role, undefined);
  assert.equal(profile, undefined);
});
