import { VaultBridgeError } from "./vault-bridge.js";
import type {
  RepoAuthorizationBridge,
  RepoAuthRequest,
} from "./repo-auth-bridge.js";
/** Synthetic only, no network. Never use real GitHub manifest codes. */
export class SyntheticGitHub implements RepoAuthorizationBridge {
  readonly synthetic = true;
  private registered = new Map<string, number>();
  private pullRequestBases = new Map<string, string>();
  async request(req: RepoAuthRequest): Promise<unknown> {
    const key = req.project + ":" + req.args.repoId;
    switch (req.operation) {
      case "github.convert_manifest":
        if (
          req.actor.kind !== "user" ||
          req.actor.role !== "Admin" ||
          this.registered.has(key)
        )
          throw new Error("Denied");
        this.registered.set(key, 1);
        return {
          appId: "12345",
          appSlug: "synthetic-dnt-app",
          clientId: "Iv1.synthetic-client",
          version: 1,
        };
      case "github.verify_installation":
        if (
          req.actor.kind !== "user" ||
          req.actor.role !== "Admin" ||
          this.registered.get(key) !== req.expectedVersion
        )
          throw new Error("Denied");
        this.registered.set(key, 2);
        return {
          appId: req.args.appId,
          installationId: req.args.installationId,
          repositoryId: req.args.expectedRepositoryId ?? "54321",
          repository: req.args.repository,
          authorizedGithubUserId: "87654",
          permissions: { contents: "write", pullRequests: "write" },
          version: 2,
        };
      case "github.repository_use":
        if (req.actor.kind !== "bot" || this.registered.get(key) !== 2)
          throw new Error("Denied");
        if (req.args.operation === "github.read" && req.repositoryGrant.read)
          return { sha: "a".repeat(40), contentBase64: "c3ludGhldGlj" };
        if (
          req.args.operation === "github.publish" &&
          req.repositoryGrant.publish
        ) {
          this.pullRequestBases.set(key, req.args.parameters.base);
          return { number: 7, headSha: "a".repeat(40) };
        }
        if (
          req.args.operation === "github.merge" &&
          req.repositoryGrant.merge
        ) {
          if (
            !req.repositoryGrant.mergeBases?.includes(
              this.pullRequestBases.get(key) ?? "",
            )
          )
            throw new VaultBridgeError("denied");
          return { sha: "b".repeat(40), merged: true };
        }
        throw new Error("Denied");
    }
  }
}
