import {
  CreateProfileCommand,
  DeleteProfileCommand,
  GetProfileCommand,
  ListTagsForResourceCommand,
  paginateListProfiles,
  RolesAnywhereClient,
  type ProfileDetail,
} from "@aws-sdk/client-rolesanywhere";
import {
  AttachRolePolicyCommand,
  CreateRoleCommand,
  DeleteRoleCommand,
  DetachRolePolicyCommand,
  GetRoleCommand,
  IAMClient,
  type Role,
} from "@aws-sdk/client-iam";
import { botRoleName, botRolePath, type Bot } from "./model.js";
import type { BotRoles } from "./sync.js";

const ownershipTag = "DntBotId";
const isError = (error: unknown, name: string) =>
  error instanceof Error && error.name === name;

export class IamBotRoles implements BotRoles {
  constructor(
    private trustAnchor: string,
    private accessPolicy: string,
    private client: IAMClient = new IAMClient({}),
    // Profile creation has no idempotency token. Retry via the worker's
    // reconcile path, which looks up owned profiles before creating one.
    private profiles: RolesAnywhereClient = new RolesAnywhereClient({
      maxAttempts: 1,
    }),
  ) {}

  private async find(bot: Bot) {
    try {
      const { Role: role } = await this.client.send(
        new GetRoleCommand({ RoleName: botRoleName(bot.id) }),
      );
      if (!role) throw new Error("Missing IAM role data");
      this.verify(bot, role);
      return role;
    } catch (error) {
      if (isError(error, "NoSuchEntityException")) return undefined;
      throw error;
    }
  }

  private verify(bot: Bot, role: Role) {
    if (
      role.Arn !== bot.roleArn ||
      role.PermissionsBoundary?.PermissionsBoundaryArn !== this.accessPolicy ||
      !role.Tags?.some(
        ({ Key, Value }) => Key === ownershipTag && Value === bot.id,
      )
    )
      throw new Error("Refusing to modify an IAM role outside DNT enrollment");
  }

  async provision(bot: Bot) {
    if (!this.trustAnchor) {
      const error = new Error("Configure the DNT bot trust anchor.");
      error.name = "BotTrustAnchorMissing";
      throw error;
    }
    const RoleName = botRoleName(bot.id);
    if (!(await this.find(bot))) {
      try {
        const { Role: role } = await this.client.send(
          new CreateRoleCommand({
            RoleName,
            Path: botRolePath,
            Description: `DNT bot ${bot.id}`,
            MaxSessionDuration: 3600,
            PermissionsBoundary: this.accessPolicy,
            Tags: [{ Key: ownershipTag, Value: bot.id }],
            AssumeRolePolicyDocument: JSON.stringify({
              Version: "2012-10-17",
              Statement: [
                {
                  Effect: "Allow",
                  Principal: { Service: "rolesanywhere.amazonaws.com" },
                  Action: [
                    "sts:AssumeRole",
                    "sts:SetSourceIdentity",
                    "sts:TagSession",
                  ],
                  Condition: {
                    ArnEquals: { "aws:SourceArn": this.trustAnchor },
                    StringEquals: {
                      "aws:PrincipalTag/x509Subject/CN": RoleName,
                    },
                  },
                },
              ],
            }),
          }),
        );
        if (!role) throw new Error("Missing IAM role data");
        this.verify(bot, role);
      } catch (error) {
        if (
          !isError(error, "EntityAlreadyExistsException") ||
          !(await this.find(bot))
        )
          throw error;
      }
    }
    await this.client.send(
      new AttachRolePolicyCommand({ RoleName, PolicyArn: this.accessPolicy }),
    );
    const existing = await this.ownedProfiles(bot);
    const enabled = existing.find((profile) => profile.enabled);
    if (enabled?.profileArn) return enabled.profileArn;
    if (existing.length)
      throw new Error("The DNT Roles Anywhere profile is disabled");

    const { profile } = await this.profiles.send(
      new CreateProfileCommand({
        name: RoleName,
        roleArns: [bot.roleArn],
        enabled: true,
        acceptRoleSessionName: false,
        durationSeconds: 900,
        tags: [{ key: ownershipTag, value: bot.id }],
      }),
    );
    if (!profile?.profileArn)
      throw new Error("Missing Roles Anywhere profile ARN");
    return profile.profileArn;
  }

  private async ownedProfiles(bot: Bot) {
    const profiles = new Map<string, ProfileDetail>();
    if (bot.profileArn) {
      try {
        const { profile } = await this.profiles.send(
          new GetProfileCommand({
            profileId: bot.profileArn.split("/").at(-1),
          }),
        );
        if (profile?.profileArn) profiles.set(profile.profileArn, profile);
      } catch (error) {
        if (!isError(error, "ResourceNotFoundException")) throw error;
      }
    }
    // Find resources from an interrupted attempt that created a profile before
    // the registry recorded its ARN. Verify provider-side ownership before use.
    for await (const page of paginateListProfiles(
      { client: this.profiles },
      {},
    ))
      for (const profile of page.profiles ?? [])
        if (profile.name === botRoleName(bot.id) && profile.profileArn)
          profiles.set(profile.profileArn, profile);
    const owned: ProfileDetail[] = [];
    for (const [resourceArn, profile] of profiles) {
      if (
        !profile.profileId ||
        profile.roleArns?.length !== 1 ||
        profile.roleArns[0] !== bot.roleArn
      )
        continue;
      try {
        const { tags } = await this.profiles.send(
          new ListTagsForResourceCommand({ resourceArn }),
        );
        if (
          tags?.some(
            ({ key, value }) => key === ownershipTag && value === bot.id,
          )
        )
          owned.push(profile);
      } catch (error) {
        if (!isError(error, "ResourceNotFoundException")) throw error;
      }
    }
    return owned;
  }

  async remove(bot: Bot) {
    for (const profile of await this.ownedProfiles(bot)) {
      try {
        await this.profiles.send(
          new DeleteProfileCommand({ profileId: profile.profileId }),
        );
      } catch (error) {
        if (!isError(error, "ResourceNotFoundException")) throw error;
      }
    }
    if (!(await this.find(bot))) return;
    const RoleName = botRoleName(bot.id);
    try {
      await this.client.send(
        new DetachRolePolicyCommand({ RoleName, PolicyArn: this.accessPolicy }),
      );
      await this.client.send(new DeleteRoleCommand({ RoleName }));
    } catch (error) {
      if (!isError(error, "NoSuchEntityException")) throw error;
      // A missing policy association and a missing role can return the same error.
      if (await this.find(bot))
        await this.client.send(new DeleteRoleCommand({ RoleName }));
    }
  }
}
