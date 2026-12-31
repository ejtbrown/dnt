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
    const options = {
      queueUrl,
      tableName,
      publicKeyPem,
      sqs: clients?.sqs ?? new SQSClient({ maxAttempts: 1 }),
      ddb: clients?.ddb ?? new DynamoDBClient({ maxAttempts: 1 }),
      commands: { SendMessageCommand, GetItemCommand },
      pollMs: 250,
    };
    const transport = new VaultBridgeTransport({...options,timeoutMs:8_000});
    // Reel preflight hashes the approved DNT object before asking Meta to ingest it.
    // Preserve the existing short timeout for secrets and GitHub operations; only
    // these two typed broker operations receive the extended bounded window.
    const reelTransport = new VaultBridgeTransport({...options,timeoutMs:22_000});
    return {
      async request(input: VaultRequest | RepoAuthRequest) {
        try {
          const isReel=input.operation==="use"&&
            (input.args.operation==="instagram.publish_reel"||input.args.operation==="facebook.publish_reel");
          return await (isReel || input.operation === "social.account" ? reelTransport : transport).request(input);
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
