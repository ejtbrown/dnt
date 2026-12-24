import type {RepoAuthorizationBridge,RepoAuthRequest} from "./repo-auth-bridge.js";
import { createPublicKey } from "node:crypto";
import { SQSClient, SendMessageCommand } from "@aws-sdk/client-sqs";
import { DynamoDBClient, GetItemCommand } from "@aws-sdk/client-dynamodb";
import {
  VaultBridgeTransport,
  VaultBridgeError as TransportError,
} from "./vault-broker/transport.mjs";
import {
  VaultBridgeError,
  type VaultBridge,
  type VaultRequest,
} from "./vault-bridge.js";

type Client = { send: (command: any, options?: any) => Promise<any> };
type Clients = { sqs: Client; ddb: Client };

/** Do not construct an adapter from partially configured infrastructure. The
 * Service returns 503 for secret routes; all unrelated product routes remain
 * available. Only a public RSA key is accepted; there is no shared secret. */
export function configuredVaultBridge(
  env: NodeJS.ProcessEnv = process.env,
  clients?: Clients,
): (VaultBridge & RepoAuthorizationBridge) | undefined {
  const queueUrl = env.VAULT_BRIDGE_QUEUE_URL;
  const tableName = env.VAULT_BRIDGE_RESPONSE_TABLE;
  const publicKeyPem = env.VAULT_BRIDGE_PUBLIC_KEY_PEM;
  if (!queueUrl || !tableName || !publicKeyPem) return undefined;
  try {
    if (
      !/^https:\/\/sqs\.[a-z0-9-]+\.amazonaws\.com\/\d{12}\/dnt-app-vault-requests$/.test(
        queueUrl,
      ) ||
      tableName !== "dnt-data-vault-responses" ||
      !/^-----BEGIN PUBLIC KEY-----\n[A-Za-z0-9+/=\n]+-----END PUBLIC KEY-----\n?$/.test(
        publicKeyPem,
      )
    )
      return undefined;
    const key = createPublicKey(publicKeyPem);
    const bits = key.asymmetricKeyDetails?.modulusLength ?? 0;
    if (key.asymmetricKeyType !== "rsa" || bits < 2048 || bits > 4096)
      return undefined;
    // SQS SendMessage and DDB GetItem share this one bounded deadline. SDK
    // attempts are explicitly capped at one; ambiguous writes must not retry.
    const transport = new VaultBridgeTransport({
      queueUrl,
      tableName,
      publicKeyPem,
      sqs: clients?.sqs ?? new SQSClient({ maxAttempts: 1 }),
      ddb: clients?.ddb ?? new DynamoDBClient({ maxAttempts: 1 }),
      commands: { SendMessageCommand, GetItemCommand },
      timeoutMs: 8_000,
      pollMs: 250,
    });
    return {
      async request(input: VaultRequest | RepoAuthRequest) {
        try {
          return await transport.request(input);
        } catch (error) {
          // The application's SecretError handler recognizes its own error
          // type, not the transport's; never propagate raw SDK/provider text.
          throw new VaultBridgeError(
            error instanceof TransportError ? error.code : "unavailable",
          );
        }
      },
    };
  } catch {
    // No credential, payload or provider error details are ever logged.
    return undefined;
  }
}
