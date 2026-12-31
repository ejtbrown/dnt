import type { SecretGrant, VaultSecretUse } from "../shared/secrets.js";

export interface VaultActor {
  principal: string;
  kind: "user" | "bot";
  role: "Admin" | "Maintainer" | "User";
  project: string;
}
interface BaseRequest {
  requestId: string;
  project: string;
  actor: VaultActor;
  grant?: SecretGrant;
}
export type VaultOperation =
  | { operation: "social.account"; secretId: string; args: import("../shared/social-account.js").SocialAction }
  | { operation: "provision" }
  | {
      operation: "metadata" | "get" | "hard_delete_ready" | "hard_delete";
      secretId: string;
    }
  | {
      operation: "put";
      secretId: string;
      fields: Record<string, string>;
      expectedVersion: number;
    }
  | { operation: "soft_delete"; secretId: string; expectedVersion: number }
  | { operation: "use"; secretId: string; args: VaultSecretUse };
export type VaultRequest = BaseRequest & VaultOperation;
export type VaultBridgeFailure =
  | "conflict"
  | "not_found"
  | "denied"
  | "unavailable"
  | "invalid_request"
  | "timeout"
  | "indeterminate"
  | "operation_disabled"
  | "not_provisioned";
export class VaultBridgeError extends Error {
  constructor(readonly code: VaultBridgeFailure) {
    super("Vault request failed");
  }
}
/** The live transport must be authenticated, private, encrypted, bounded, and
 * independently enforce the project mount and allowed operations. Without the
 * explicit optional production adapter, project secret routes fail closed. */
export interface VaultBridge {
  readonly synthetic?: boolean;
  request(input: VaultRequest): Promise<unknown>;
}
