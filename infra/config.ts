import { readFileSync } from "node:fs";
import { createPublicKey } from "node:crypto";
import { z } from "zod";
export const configSchema = z
  .object({
    fileMaxBytes: z.number().int().positive().max(512 * 1024 ** 2).optional(),
    fileProjectQuotaBytes: z.number().int().positive().max(Number.MAX_SAFE_INTEGER).optional(),
    account: z.string().regex(/^\d{12}$/),
    region: z.string().regex(/^[a-z]{2}-[a-z]+-\d$/),
    domain: z.string().regex(/^[a-z0-9.-]+$/),
    zoneName: z.string(),
    botMail: z.boolean().optional(),
    hostedZoneId: z.string().regex(/^Z[A-Z0-9]+$/),
    repository: z.string().regex(/^[\w.-]+\/[\w.-]+$/),
    repositoryOwnerId: z.string().regex(/^\d+$/),
    repositoryId: z.string().regex(/^\d+$/),
    runnerActorIds: z.array(z.string().regex(/^\d+$/)).min(1),
    connectionArn: z
      .string()
      .regex(
        /^arn:aws:code(connections|star-connections):[a-z0-9-]+:\d{12}:connection\/[a-f0-9-]+$/,
      ),
    cognitoPoolId: z.string(),
    cognitoClientId: z.string(),
    mcpCognitoClientId: z.string(),
    mcpClientMetadataUrls: z.array(z.url().startsWith("https://")).min(1),
    authDomain: z.url().startsWith("https://"),
    botTrustAnchorArn: z
      .string()
      .regex(
        /^arn:aws:rolesanywhere:[a-z0-9-]+:\d{12}:trust-anchor\/[a-f0-9-]{36}$/,
      )
      .optional(),
    vaultBridge: z
      .strictObject({
        queueUrl: z.url().startsWith("https://"),
        tableName: z.literal("dnt-data-vault-responses"),
        githubRepositoryAuthorization: z.boolean().optional(),
        publicKeyPem: z.string().refine((pem) => {
          if (
            !/^-----BEGIN PUBLIC KEY-----\n[A-Za-z0-9+/=\n]+-----END PUBLIC KEY-----\n?$/.test(
              pem,
            )
          )
            return false;
          try {
            const key = createPublicKey(pem);
            const bits = key.asymmetricKeyDetails?.modulusLength ?? 0;
            return (
              key.asymmetricKeyType === "rsa" && bits >= 2048 && bits <= 4096
            );
          } catch {
            return false;
          }
        }, "Use an RSA public key PEM only"),
      })
      .optional(),
    agentRoles: z.array(
      z.string().regex(/^arn:aws:iam::\d{12}:role\/[\w+=,.@/-]+$/),
    ),
  })
  .refine(
    (config) =>
      !config.botTrustAnchorArn ||
      config.botTrustAnchorArn.startsWith(
        `arn:aws:rolesanywhere:${config.region}:${config.account}:`,
      ),
    {
      path: ["botTrustAnchorArn"],
      message: "Use a trust anchor in the DNT account and region",
    },
  )
  .refine(
    (config) =>
      !config.vaultBridge ||
      config.vaultBridge.queueUrl ===
        "https://sqs." +
          config.region +
          ".amazonaws.com/" +
          config.account +
          "/dnt-app-vault-requests",
    {
      path: ["vaultBridge", "queueUrl"],
      message:
        "Use the project's exact same-account regional Vault bridge queue",
    },
  );
export type Config = z.infer<typeof configSchema>;
export function loadConfig(): Config {
  return configSchema.parse(
    JSON.parse(readFileSync("config/deploy.json", "utf8")),
  );
}

export function deploymentOidcSubject(config: Config): string {
  const [owner, repository] = config.repository.split("/");
  return `repo:${owner}@${config.repositoryOwnerId}/${repository}@${config.repositoryId}:ref:refs/heads/main`;
}
