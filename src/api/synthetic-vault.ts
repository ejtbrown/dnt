import { createHash } from "node:crypto";
import {
  VaultBridgeError,
  type VaultBridge,
  type VaultRequest,
} from "./vault-bridge.js";
import type { SecretVaultMetadata } from "../shared/secrets.js";

/** Isolated test/development adapter only. Never persisted, never enabled
 * implicitly in production. Reset on process restart. Use synthetic values ONLY. */
export class SyntheticVault implements VaultBridge {
  readonly synthetic = true;
  private social = new Map<string, import("../shared/social-account.js").SocialState>();
  private retired = new Set<string>();
  private projects = new Set<string>();
  private publications = new Map<
    string,
    { project: string; secretId: string; principal: string }
  >();
  private records = new Map<
    string,
    { metadata: SecretVaultMetadata; fields: Record<string, string> }
  >();
  async request(input: VaultRequest): Promise<unknown> {
    const { actor, operation, project, grant } = input;
    const user =
      actor.kind === "user" &&
      actor.role === "Admin" &&
      actor.principal.startsWith("cognito:");
    const bot = actor.kind === "bot" && (actor.principal.startsWith("iam:") || /^oauth-[a-f0-9]{64}$/.test(actor.principal));
    if (actor.project !== project || (!user && !bot))
      throw new VaultBridgeError("denied");
    if (operation === "provision") {
      if (!user) throw new VaultBridgeError("denied");
      this.projects.add(project);
      return { ok: true };
    }
    if (!this.projects.has(project))
      throw new VaultBridgeError("not_provisioned");
    const key = JSON.stringify([project, input.secretId]);
    const record = this.records.get(key);
    const metadata = record?.metadata ?? { version: 0, deleted: false };
    switch (operation) {
      case "social.account": {
        if (!user) throw new VaultBridgeError("denied");
        const a=input.args;
        const socialKey=JSON.stringify([key,a.mode==="facebook"?"facebook":"instagram"]);
        const state=this.social.get(socialKey)??{connected:false,revision:0};
        if(a.action==="status")return state;
        if(a.action!=="verify" && a.revision!==state.revision)throw new VaultBridgeError("conflict");
        if(a.action==="disconnect"){
          const next={revision:state.revision+Number(state.connected),connected:false};
          this.social.set(socialKey,next);return next;
        }
        if(!record || !Object.hasOwn(record.fields,a.tokenField) || metadata.deleted)throw new VaultBridgeError("denied");
        const accountId=a.mode==="facebook"?"100123456":"200123456";
        const verified={mode:a.mode,accountId,name:"Synthetic account",connected:false,revision:state.revision};
        if(a.action==="verify")return verified;
        if(a.accountId!==accountId)throw new VaultBridgeError("denied");
        const next={...verified,revision:state.revision+1,connected:true};
        this.social.set(socialKey,next);return next;
      }
      case "hard_delete_ready":
        if (!user) throw new VaultBridgeError("denied");
        return { ok: true };
      case "hard_delete":
        if (!user) throw new VaultBridgeError("denied");
        this.retired.add(key);
        this.records.delete(key);
        return { ok: true };
      case "metadata":
        if (
          !user &&
          !(grant?.write || grant?.use || (grant?.read && grant.modelReadable))
        )
          throw new VaultBridgeError("denied");
        return structuredClone(metadata);
      case "put":
        if (!user && !grant?.write) throw new VaultBridgeError("denied");
        if (this.retired.has(key) || metadata.version !== input.expectedVersion)
          throw new VaultBridgeError("conflict");
        const next = { version: metadata.version + 1, deleted: false };
        this.records.set(key, {
          metadata: next,
          fields: structuredClone(input.fields),
        });
        return structuredClone(next);
      case "soft_delete":
        if (!user) throw new VaultBridgeError("denied");
        if (!record || record.metadata.version !== input.expectedVersion)
          throw new VaultBridgeError("conflict");
        const deleted = { ...metadata, deleted: true };
        this.records.set(key, { metadata: deleted, fields: {} });
        return structuredClone(deleted);
      case "get":
        if (!user && !(grant?.read && grant.modelReadable))
          throw new VaultBridgeError("denied");
        if (!record || metadata.deleted)
          throw new VaultBridgeError("not_found");
        return {
          version: metadata.version,
          fields: structuredClone(record.fields),
        };
      case "use":
        if (
          !bot ||
          !grant?.use ||
          !grant.allowedOperations.includes(input.args.operation)
        )
          throw new VaultBridgeError("denied");
        if (!record || metadata.deleted)
          throw new VaultBridgeError("not_found");
        if (input.args.operation === "instagram.read_metrics")
          return { result: { metrics: { likes: 2, comments: 0, reach: 4 } } };
        if (input.args.operation === "instagram.publish") {
          if ("publicationId" in input.args.parameters) {
            const id = input.args.parameters.publicationId;
            const pending = this.publications.get(id);
            if (
              !pending ||
              pending.project !== project ||
              pending.secretId !== input.secretId ||
              pending.principal !== actor.principal
            )
              throw new VaultBridgeError("denied");
            // Fixture completes immediately on resume. Real worker enforces
            // its one-minute poll period, CAS and provider-state checks.
            return { result: { mediaId: "123456789" } };
          }
          this.publications.set(input.requestId, {
            project,
            secretId: input.secretId,
            principal: actor.principal,
          });
          return {
            result: { publicationId: input.requestId, status: "pending" },
          };
        }
        if (
          input.args.operation === "instagram.publish_reel" ||
          input.args.operation === "facebook.publish_reel"
        ) {
          // Never report a synthetic public post. This deterministic pending
          // receipt exercises continuation without a real account or network.
          const p = input.args.parameters;
          const h = createHash("sha256")
            .update(
              JSON.stringify([
                project,
                input.secretId,
                input.args.operation,
                p.fileId,
                p.versionId,
              ]),
            )
            .digest("hex");
          const publicationId =
            h.slice(0, 8) +
            "-" +
            h.slice(8, 12) +
            "-4" +
            h.slice(13, 16) +
            "-8" +
            h.slice(17, 20) +
            "-" +
            h.slice(20, 32);
          return { result: { publicationId, status: "pending" } };
        }
        return { result: { commentId: "123456789" } };
    }
  }
}
