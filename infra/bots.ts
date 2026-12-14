import { PolicyStatement } from "aws-cdk-lib/aws-iam";
import { botRolePath } from "../src/bots/model.js";
import type { Config } from "./config.js";

export function botEnrollmentPolicies(config: Config, accessPolicyArn: string) {
  const roles = `arn:aws:iam::${config.account}:role${botRolePath}dnt-bot-*`;
  const profiles = `arn:aws:rolesanywhere:${config.region}:${config.account}:profile/*`;
  const taggedRequest = { Null: { "aws:RequestTag/DntBotId": "false" } };
  return [
    new PolicyStatement({
      actions: ["iam:CreateRole"],
      resources: [roles],
      conditions: {
        ...taggedRequest,
        StringEquals: { "iam:PermissionsBoundary": accessPolicyArn },
      },
    }),
    new PolicyStatement({
      actions: ["iam:TagRole"],
      resources: [roles],
      conditions: taggedRequest,
    }),
    new PolicyStatement({
      // IAM evaluates a lookup of a missing role against its default path.
      actions: ["iam:GetRole"],
      resources: [roles, `arn:aws:iam::${config.account}:role/dnt-bot-*`],
    }),
    new PolicyStatement({
      actions: ["iam:DeleteRole"],
      resources: [roles],
    }),
    new PolicyStatement({
      actions: ["iam:AttachRolePolicy", "iam:DetachRolePolicy"],
      resources: [roles],
      conditions: { ArnEquals: { "iam:PolicyARN": accessPolicyArn } },
    }),
    new PolicyStatement({
      actions: ["iam:PassRole"],
      resources: [roles],
      conditions: {
        StringEquals: { "iam:PassedToService": "rolesanywhere.amazonaws.com" },
      },
    }),
    new PolicyStatement({
      actions: ["rolesanywhere:CreateProfile"],
      resources: ["*"],
      conditions: taggedRequest,
    }),
    new PolicyStatement({
      actions: ["rolesanywhere:TagResource"],
      resources: [profiles],
      conditions: taggedRequest,
    }),
    new PolicyStatement({
      actions: [
        "rolesanywhere:ListProfiles",
        "rolesanywhere:ListTagsForResource",
      ],
      resources: ["*"],
    }),
    new PolicyStatement({
      actions: ["rolesanywhere:GetProfile", "rolesanywhere:DeleteProfile"],
      resources: [profiles],
      conditions: { Null: { "aws:ResourceTag/DntBotId": "false" } },
    }),
  ];
}
