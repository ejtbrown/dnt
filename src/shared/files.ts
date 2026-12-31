import { z } from "zod";
import { roles, type Role } from "./model.js";

export const filePath = z
  .string()
  .min(1)
  .max(768)
  .refine(
    (path) =>
      path === path.normalize("NFC") &&
      path
        .split("/")
        .every(
          (part) =>
            part.length > 0 &&
            part.length <= 255 &&
            part !== "." &&
            part !== ".." &&
            part === part.trim() &&
            !/[\\\u0000-\u001f\u007f]/.test(part),
        ),
    "Use relative NFC paths with nonempty segments, no traversal or control characters",
  );
export const uploadInput = z
  .object({
    tier: z.enum(roles),
    path: filePath,
    size: z
      .number()
      .int()
      .positive()
      .max(5 * 1024 ** 3),
    sha256: z.string().regex(/^[0-9a-f]{64}$/),
    contentType: z
      .string()
      .max(128)
      .regex(/^[a-zA-Z0-9!#$&^_.+-]+\/[a-zA-Z0-9!#$&^_.+-]+$/),
    fileId: z.uuid().optional(),
  })
  .strict();
export const renameInput = z.object({ path: filePath }).strict();
export type UploadInput = z.infer<typeof uploadInput>;
export interface ProjectFile {
  fileId: string;
  project: string;
  tier: Role;
  path: string;
  version: number;
  latestVersionId?: string;
  size?: number;
  contentType?: string;
  sha256?: string;
  deletedAt?: string;
  purging?: boolean;
  updatedAt: string;
}
export interface FileVersion {
  fileId: string;
  versionId: string;
  filename: string;
  contentType: string;
  size: number;
  sha256: string;
  createdAt: string;
}
export interface FileDownload extends FileVersion {
  downloadUrl: string;
  expiresAt: string;
}
export interface FileUpload {
  fileId: string;
  versionId: string;
  uploadUrl: string;
  headers: Record<string, string>;
  expiresAt: string;
}
export const fileLink = (project: string, fileId: string, versionId: string) =>
  `/f/${project}/${fileId}/${versionId}`;
