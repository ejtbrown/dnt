import { z } from "zod";

export const integrationKey = (id: string) => `BOT_INTEGRATION#${id}`;
export const avatarKey = (id: string, revision?: string) =>
  `bot-avatars/${id}${revision ? `/${revision}` : ""}.png.base64`;
export const avatarPreviewPrefix = "bot-avatars/previews/";
export const avatarPreviewKey = (id: string, revision: string) =>
  `${avatarPreviewPrefix}${id}/${revision}.png.base64`;
export const avatarOpenAISecret = "dnt/avatars/openai";
export const slackManagerSecret = "dnt/slack/manager";
export const slackMessagingVersion = 1;
export const slackUserId = z.string().regex(/^[UW][A-Z0-9]+$/);
export const slackBotSecretPrefix = "dnt/slack/bots/";
export const slackChannel = z.string().regex(/^[CG][A-Z0-9]{8,31}$/);
export const slackChannelsInput = z.strictObject({
  channels: z
    .array(slackChannel)
    .max(20)
    .refine((channels) => new Set(channels).size === channels.length, {
      message: "Enter each Slack channel only once",
    }),
  generalConversation: z.boolean().optional(),
});

export interface BotIntegration {
  avatarReady?: boolean;
  avatarRevision?: string;
  avatarError?: string;
  avatarRetryAt?: number;
  slack?: {
    teamId: string;
    creating?: boolean;
    appId?: string;
    iconSet?: boolean;
    iconAvatarRevision?: string;
    messagingVersion?: number;
    dm?: { checkedAt: number; bosses: string[]; users: Record<string, string> };
    userId?: string;
    // Record an invitation before sending it so a lost response can still be revoked.
    channels: string[];
    inviting?: string[];
  };
  slackError?: string;
}

export interface AvatarImage {
  image: string;
  avatarVersion: string;
}

export interface AvatarPreview {
  id: string;
  status: "queued" | "generating" | "ready" | "error";
  image?: string;
  error?: string;
}

export function avatarVersion(state?: BotIntegration) {
  return state?.avatarReady ? (state.avatarRevision ?? "original") : undefined;
}

export interface IntegrationStatus {
  avatar: "pending" | "ready" | "error";
  avatarError?: string;
  slack: "pending" | "ready" | "error" | "removed";
  slackError?: string;
  slackChannels: string[];
}

export function integrationStatus(
  state: BotIntegration,
  deleting: boolean,
): IntegrationStatus {
  return {
    avatar: state.avatarReady
      ? "ready"
      : state.avatarError
        ? "error"
        : "pending",
    avatarError: state.avatarError,
    slack: state.slackError
      ? "error"
      : deleting && !state.slack
        ? "removed"
        : !deleting && state.slack?.userId && !state.slack.inviting?.length
          ? "ready"
          : "pending",
    slackError: state.slackError,
    slackChannels: state.slack?.channels ?? [],
  };
}
