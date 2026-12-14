import { z } from "zod";

export const repoId = z.uuid();
export const repoPrefix = "REPO#";
export const repoKey = (id: string) => repoPrefix + id;
export const repoOwners = "REPOSITORY_OWNERS";

export function repositoryName(value: string) {
  return value
    .replace(/^https:\/\/github\.com\//i, "")
    .replace(/\/$/, "")
    .replace(/\.git$/i, "");
}

const githubName = z
  .string()
  .trim()
  .max(190)
  .refine((value) => {
    const name = repositoryName(value);
    return (
      /^[a-z0-9][a-z0-9-]{0,38}\/[a-z0-9_.-]{1,100}$/i.test(name) &&
      ![".", ".."].includes(name.split("/")[1])
    );
  }, "Enter a GitHub repository URL or owner/name");

const branch = z
  .string()
  .trim()
  .min(1)
  .max(255)
  .refine(
    (value) =>
      !/[\s~^:?*\[\\\x00-\x1f\x7f]/.test(value) &&
      !value.startsWith("-") &&
      !value.endsWith(".") &&
      !value.includes("..") &&
      !value.includes("@{") &&
      value !== "@" &&
      value
        .split("/")
        .every(
          (segment) =>
            segment && !segment.startsWith(".") && !segment.endsWith(".lock"),
        ),
    "Enter a valid Git branch name",
  );

export const repoInput = z.strictObject({
  repository: githubName,
  defaultBranch: branch.optional(),
  githubRepositoryId: z.number().int().positive().nullable().optional(),
});

export const repoPatch = repoInput.partial();

export interface ProjectRepo {
  id: string;
  repository: string;
  url: string;
  defaultBranch: string;
  githubRepositoryId?: number;
  version: number;
  createdAt: string;
  updatedAt: string;
}

export interface RepoOwner {
  project: string;
  id: string;
}

export function repoOwnerKeys(repo: ProjectRepo) {
  return [
    `NAME#${repo.repository.toLowerCase()}`,
    ...(repo.githubRepositoryId ? [`GITHUB#${repo.githubRepositoryId}`] : []),
  ];
}
