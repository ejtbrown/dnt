import type { VaultActor } from "./vault-bridge.js";
import type { RepoGrant, RepoUse } from "../shared/repo-authorization.js";
type Base = { project: string; actor: VaultActor; requestId: string };
export type RepoAuthRequest = Base &
  (
    | {
        operation: "github.convert_manifest";
        args: { repoId: string; manifestCode: string };
        expectedVersion: 0;
      }
    | {
        operation: "github.verify_installation";
        args: {
          repoId: string;
          appId: string;
          installationId: string;
          repository: string;
          expectedRepositoryId?: string;
          userAuthorizationCode: string;
          codeVerifier: string;
          redirectUri: string;
        };
        expectedVersion: number;
      }
    | {
        operation: "github.repository_use";
        args: RepoUse & { repoId: string; repositoryId: string };
        repositoryGrant: Omit<RepoGrant, "mergeBases"> & {
          mergeBases?: string[];
          repoId: string;
          repositoryId: string;
        };
      }
  );
export interface RepoAuthorizationBridge {
  readonly synthetic?: boolean;
  request(request: RepoAuthRequest): Promise<unknown>;
}
