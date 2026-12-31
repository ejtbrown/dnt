import { createHash, randomUUID } from "node:crypto";
import { z } from "zod";
import {
  fileLink,
  renameInput,
  uploadInput,
  type ProjectFile,
  type FileVersion,
  type FileDownload,
  type FileUpload,
} from "../shared/files.js";
import { rank, type Project, type Membership } from "../shared/model.js";
import { HttpError, type Request, type Response } from "./service.js";
import type { Check, Row, Store, Write } from "./store.js";

export interface FileStorage {
  upload(
    key: string,
    input: { size: number; sha256: string },
    expires: number,
  ): Promise<{ uploadUrl: string; headers: Record<string, string> }>;
  verifyAndCommit(
    staging: string,
    destination: string,
    input: { size: number; sha256: string },
  ): Promise<void>;
  download(key: string, filename: string, expires: number, media?:boolean): Promise<string>;
  discard(key: string): Promise<void>;
}
interface Pending extends FileVersion {
  project: string;
  tier: ProjectFile["tier"];
  path: string;
  fileRevision: number;
  principal: string;
  expires: number;
  version: number;
  idempotencyKey: string;
}
interface Usage {
  version: number;
  reserved: number;
  stored: number;
}
type StoredVersion = FileVersion & { version: number };
const fileKey = (id: string) => `FILE#${id}`;
const listKey = (file: ProjectFile) =>
  `FILELIST#${rank(file.tier)}#${file.fileId}`;
const versionKey = (id: string, vid: string) => `FILEVERSION#${id}#${vid}`;
const reserveKey = (tier: string, path: string) =>
  "FILERESERVE#" + tier + "#" + createHash("sha256").update(path).digest("hex");
const pendingKey = (fileId: string, vid: string) =>
  `FILEUPLOAD#${fileId}#${vid}`;
const pathKey = (tier: string, path: string) =>
  "FILEPATH#" + tier + "#" + createHash("sha256").update(path).digest("hex");
const tierPath = (tier: ProjectFile["tier"]) =>
  ({ User: "user", Maintainer: "maintainer", Administrator: "admin" })[tier];
export const objectKey = (
  project: string,
  tier: ProjectFile["tier"],
  fileId: string,
  versionId: string,
  staging = false,
) =>
  `${staging ? "staging/" : "objects/"}${project}/${tierPath(tier)}/${fileId}/${versionId}`;
const trashKey = (f: ProjectFile) => `FILETRASH#${rank(f.tier)}#${f.fileId}`;
const row = <T extends { version: number }>(
  pk: string,
  sk: string,
  value: T,
): Row<T> => ({ pk, sk, version: value.version, value });
const check = (r: Row<any>): Check => ({
  pk: r.pk,
  sk: r.sk,
  version: r.version,
});
const uuid = z.uuid();
const expiry = 900;

export class ProjectFiles {
  constructor(
    readonly db: Store,
    readonly storage: FileStorage | undefined,
    readonly origin: string,
    readonly maxSize = 512 * 1024 ** 2,
    readonly quota = 20 * 1024 ** 3,
  ) {}

  private permitted(member: Row<Membership>, tier: ProjectFile["tier"]) {
    if (rank(member.value.role) < rank(tier))
      throw new HttpError(404, "File not found");
  }
  private async usage(pk: string) {
    return (
      (await this.db.get<Usage>(pk, "FILESUSAGE")) ??
      row(pk, "FILESUSAGE", { version: 0, reserved: 0, stored: 0 })
    );
  }
  private usageWrite(
    old: Row<Usage>,
    deltaReserved: number,
    deltaStored: number,
  ): Write {
    const value = {
      ...old.value,
      version: old.version + 1,
      reserved: old.value.reserved + deltaReserved,
      stored: old.value.stored + deltaStored,
    };
    if (value.reserved < 0 || value.stored < 0)
      throw new Error("Invalid quota accounting");
    return { row: row(old.pk, old.sk, value), expected: old.version || null };
  }
  private async file(
    project: Row<Project>,
    member: Row<Membership>,
    fileId: string,
    includeDeleted = false,
  ) {
    if (!uuid.safeParse(fileId).success)
      throw new HttpError(404, "File not found");
    const file = await this.db.get<ProjectFile>(project.pk, fileKey(fileId));
    if (!file || (file.value.deletedAt && !includeDeleted))
      throw new HttpError(404, "File not found");
    this.permitted(member, file.value.tier);
    return file;
  }
  private async version(
    project: Row<Project>,
    fileId: string,
    versionId: string,
  ) {
    if (!uuid.safeParse(versionId).success)
      throw new HttpError(404, "Version not found");
    const v = await this.db.get<StoredVersion>(
      project.pk,
      versionKey(fileId, versionId),
    );
    if (!v) throw new HttpError(404, "Version not found");
    return v;
  }
  private present(v: FileVersion, project: string) {
    const {
      fileId,
      versionId,
      filename,
      contentType,
      size,
      sha256,
      createdAt,
    } = v;
    return {
      fileId,
      versionId,
      filename,
      contentType,
      size,
      sha256,
      createdAt,
      url: this.origin + fileLink(project, fileId, versionId),
    };
  }
  private async ensureChecks(checks: Check[]) {
    await this.db.commit([], checks);
  }
  private async reap(pk: string, checks: Check[]) {
    for (let batch = 0; batch < 3; batch++) {
      const expired = await this.db.range<Pending>(
        pk,
        "FILEEXPIRY#0000000000000",
        "FILEEXPIRY#" + String(Date.now() - 60000).padStart(13, "0") + "~",
        20,
      );
      const stale = expired.rows.filter(
        (r) => r.value.expires <= Date.now() - 60000,
      );
      if (!stale.length) return;
      const usage = await this.usage(pk);
      const writes: Write[] = [
        this.usageWrite(usage, -stale.reduce((n, r) => n + r.value.size, 0), 0),
      ];
      for (const s of stale) {
        writes.push({ row: s, expected: s.version, remove: true });
        const pending = await this.db.get<Pending>(
          pk,
          pendingKey(s.value.fileId, s.value.versionId),
        );
        if (pending)
          writes.push({
            row: pending,
            expected: pending.version,
            remove: true,
          });
        const reserve = await this.db.get<Pending>(
          pk,
          reserveKey(s.value.tier, s.value.path),
        );
        if (reserve?.value.versionId === s.value.versionId)
          writes.push({
            row: reserve,
            expected: reserve.version,
            remove: true,
          });
      }
      await this.db.commit(writes, checks);
      if (!expired.next) return;
    }
  }
  async mintDownload(
    project: Row<Project>,
    member: Row<Membership>,
    activeBot: Row<any> | undefined,
    fileId: string,
    versionId: string,
    expiresInSeconds: 300 | 900 = 300,
  ): Promise<FileDownload> {
    if (!this.storage) throw new HttpError(503, "File storage unavailable");
    const file = await this.file(project, member, fileId);
    const v = await this.version(project, fileId, versionId);
    if (expiresInSeconds !== 300 && expiresInSeconds !== 900)
      throw new HttpError(400, "Invalid transfer expiry");
    if(expiresInSeconds===900&&(!activeBot||v.value.contentType!=="video/mp4"||!v.value.filename.toLowerCase().endsWith(".mp4")))throw new HttpError(403,"Internal media mint requires an authorized bot and verified MP4 file");
    const downloadUrl = await this.storage.download(
      objectKey(project.value.slug, file.value.tier, fileId, versionId),
      v.value.filename,
      expiresInSeconds,
      expiresInSeconds===900,
    );
    await this.ensureChecks([
      check(project),
      check(member),
      ...(activeBot ? [check(activeBot)] : []),
      check(file),
      check(v),
    ]);
    return {
      ...this.present(v.value, project.value.slug),
      downloadUrl,
      expiresAt: new Date(Date.now() + expiresInSeconds * 1000).toISOString(),
    };
  }
  async garbageCollect() {
    if (!this.storage) return;
    const idempotency=await this.db.range<{project:string;key:string;version:number}>("FILEGC","FILEIDEMPEXP#0000000000000","FILEIDEMPEXP#"+String(Date.now()).padStart(13,"0")+"~",100);
    for(const marker of idempotency.rows){
      const record=await this.db.get("PROJECT#"+marker.value.project,marker.value.key);
      const writes:Write[]=[{row:marker,expected:marker.version,remove:true}];
      if(record)writes.push({row:record,expected:record.version,remove:true});
      await this.db.commit(writes);
    }
    const page = await this.db.range<Pending>(
      "FILEGC",
      "FILEEXPIRY#0000000000000",
      "FILEEXPIRY#" + String(Date.now() - 60000).padStart(13, "0") + "~",
      25,
    );
    for (const g of page.rows) {
      const p = g.value,
        pk = "PROJECT#" + p.project;
      // Reap transaction removes the pending and reserves before deletion. A completed upload
      // atomically removed its GC row, therefore a fresh read plus the version fence prevents
      // deleting a committed file. Expiry+60s exceeds API and MCP invocation limits.
      await this.reap(pk, []);
      if (await this.db.get(pk, pendingKey(p.fileId, p.versionId))) continue;
      if (await this.db.get(pk, versionKey(p.fileId, p.versionId))) continue;
      const fresh = await this.db.get<Pending>("FILEGC", g.sk);
      if (!fresh) continue;
      await this.storage.discard(
        objectKey(p.project, p.tier, p.fileId, p.versionId),
      );
      await this.db.commit([
        { row: fresh, expected: fresh.version, remove: true },
      ]);
    }
  }
  async handle(
    req: Request,
    project: Row<Project>,
    member: Row<Membership>,
    activeBot: Row<any> | undefined,
    path: string[],
  ): Promise<Response> {
    if (!this.storage) throw new HttpError(503, "File storage unavailable");
    const pk = project.pk,
      slug = project.value.slug,
      checks = [
        check(project),
        check(member),
        ...(activeBot ? [check(activeBot)] : []),
      ];
    const [id, a, vid, action] = path;
    const audit = (name: string, target: string, after?: unknown): Write => ({
      row: {
        pk,
        sk: `AUDIT#${new Date().toISOString()}#${randomUUID()}`,
        version: 1,
        value: {
          at: new Date().toISOString(),
          action: "file." + name,
          target,
          principal: req.principal,
          attribution: {
            principal: req.principal,
            userName: activeBot?.value.name ?? req.userName ?? req.principal,
            source: req.origin ?? "unknown",
            ...(req.agentName ? { agentName: req.agentName } : {}),
          },
          ...(after ? { after } : {}),
        },
      },
      expected: null,
    });
    if (
      (!id || (id === "trash" && path.length === 1)) &&
      req.method === "GET"
    ) {
      const raw = req.query?.limit ?? "100",
        cursor = req.query?.cursor;
      const prefix = id === "trash" ? "FILETRASH#" : "FILELIST#";
      const upper = prefix + rank(member.value.role) + "#~";
      if (
        !/^\d+$/.test(raw) ||
        +raw < 1 ||
        +raw > 100 ||
        (cursor !== undefined &&
          (!cursor.startsWith(prefix) ||
            !/^FILE(?:LIST|TRASH)#[012]#[0-9a-f-]{36}$/.test(cursor) ||
            cursor > upper))
      )
        throw new HttpError(400, "Invalid pagination");
      const page = await this.db.range<ProjectFile>(
        pk,
        prefix + "0#",
        upper,
        +raw,
        cursor,
      );
      const items = page.rows
        .map((r) => r.value)
        .filter(
          (f) =>
            (id === "trash" ? !!f.deletedAt : !f.deletedAt) &&
            f.latestVersionId &&
            rank(f.tier) <= rank(member.value.role),
        );
      await this.ensureChecks(checks);
      return {
        status: 200,
        body: {
          items,
          nextCursor: page.next,
          maxFileSize: this.maxSize,
          projectQuota: this.quota,
        },
      };
    }
    if (id === "uploads" && path.length === 1 && req.method === "POST") {
      const input = uploadInput.parse(req.body);
      this.permitted(member, input.tier);
      if (input.size > this.maxSize)
        throw new HttpError(413, "File exceeds the configured size limit");
      const token = req.headers["idempotency-key"];
      if (!token || !/^[\w.-]{8,128}$/.test(token))
        throw new HttpError(400, "Idempotency-Key required");
      const idemKey =
        "FILEIDEMP#" +
        createHash("sha256")
          .update(req.principal + "\n" + token)
          .digest("hex");
      const fingerprint = createHash("sha256")
        .update(JSON.stringify(input))
        .digest("hex");
      const replay = await this.db.get<{
        fingerprint: string;
        pending: Pending;
        version: number;
      }>(pk, idemKey);
      if (replay) {
        if (replay.value.fingerprint !== fingerprint)
          throw new HttpError(
            409,
            "Idempotency key already used for different input",
          );
        const p = replay.value.pending;
        const pending = await this.db.get<Pending>(
          pk,
          pendingKey(p.fileId, p.versionId),
        );
        if (!pending || p.expires <= Date.now())
          throw new HttpError(
            409,
            "Upload already completed or expired; list the file before retrying",
          );
        const transfer = await this.storage.upload(
          objectKey(slug, p.tier, p.fileId, p.versionId, true),
          p,
          Math.max(1, Math.floor((p.expires - Date.now()) / 1000)),
        );
        await this.ensureChecks([...checks, check(pending)]);
        return {
          status: 201,
          body: {
            fileId: p.fileId,
            versionId: p.versionId,
            ...transfer,
            expiresAt: new Date(p.expires).toISOString(),
          },
          privateResponse: true,
        };
      }
      await this.reap(pk, checks);
      let file: Row<ProjectFile> | undefined;
      if (input.fileId) {
        file = await this.file(project, member, input.fileId);
        if (file.value.tier !== input.tier || file.value.path !== input.path)
          throw new HttpError(409, "File path or tier changed");
      }
      const fileId = file?.value.fileId ?? randomUUID(),
        versionId = randomUUID();
      const filePathKey = pathKey(input.tier, input.path),
        pathLock = await this.db.get<any>(pk, filePathKey);
      if (pathLock && pathLock.value.fileId !== fileId)
        throw new HttpError(409, "A file already occupies that location");
      const usage = await this.usage(pk);
      const reserve = await this.db.get<Pending>(
        pk,
        reserveKey(input.tier, input.path),
      );
      if (reserve)
        throw new HttpError(
          409,
          "An upload is already reserved at that location; finish it or retry after expiry",
        );
      if (usage.value.stored + usage.value.reserved + input.size > this.quota)
        throw new HttpError(413, "Project file storage quota exceeded");
      const expires = Date.now() + expiry * 1000;
      const pending: Pending = {
        project: slug,
        tier: input.tier,
        path: input.path,
        fileId,
        versionId,
        filename: input.path.split("/").at(-1)!,
        contentType: input.contentType,
        size: input.size,
        sha256: input.sha256,
        createdAt: new Date().toISOString(),
        fileRevision: file?.version ?? 0,
        principal: req.principal,
        expires,
        version: 1,
        idempotencyKey: idemKey,
      };
      const expKey =
        "FILEEXPIRY#" + String(expires).padStart(13, "0") + "#" + versionId;
      const transfer = await this.storage.upload(
        objectKey(slug, input.tier, fileId, versionId, true),
        input,
        expiry,
      );
      const writes: Write[] = [
        this.usageWrite(usage, input.size, 0),
        {
          row: row(pk, pendingKey(fileId, versionId), pending),
          expected: null,
        },
        { row: row(pk, expKey, pending), expected: null },
        {
          row: row(pk, reserveKey(input.tier, input.path), pending),
          expected: null,
        },
        {
          row: row(pk, idemKey, { version: 1, fingerprint, pending }),
          expected: null,
        },
        { row: row("FILEGC", expKey, pending), expected: null },
        {row:row("FILEGC","FILEIDEMPEXP#"+String(Date.now()+7*86400000).padStart(13,"0")+"#"+versionId,{project:slug,key:idemKey,version:1}),expected:null},
        audit("upload_reserved", fileId, {
          fileId,
          versionId,
          tier: input.tier,
          path: input.path,
          size: input.size,
          sha256: input.sha256,
        }),
      ];
      await this.db.commit(writes, [...checks, ...(file ? [check(file)] : [])]);
      const result: FileUpload = {
        fileId,
        versionId,
        ...transfer,
        expiresAt: new Date(expires).toISOString(),
      };
      return { status: 201, body: result, privateResponse: true };
    }
    if (
      id &&
      a === "versions" &&
      vid &&
      action === "complete" &&
      path.length === 4 &&
      req.method === "POST"
    ) {
      if (!uuid.safeParse(id).success || !uuid.safeParse(vid).success)
        throw new HttpError(404, "Upload not found");
      const oldVersion = await this.db.get<StoredVersion>(
        pk,
        versionKey(id, vid),
      );
      if (oldVersion) {
        await this.file(project, member, id);
        await this.ensureChecks(checks);
        return { status: 200, body: this.present(oldVersion.value, slug) };
      }
      const upload = await this.db.get<Pending>(pk, pendingKey(id, vid));
      if (
        !upload ||
        upload.value.principal !== req.principal ||
        upload.value.expires <= Date.now()
      )
        throw new HttpError(404, "Upload not found or expired");
      const p = upload.value;
      this.permitted(member, p.tier);
      const existing = await this.db.get<ProjectFile>(pk, fileKey(id));
      if (
        (existing?.version ?? 0) !== p.fileRevision ||
        existing?.value.deletedAt
      )
        throw new HttpError(409, "File changed during upload");
      const lockKey = pathKey(p.tier, p.path),
        lock = await this.db.get<any>(pk, lockKey);
      if (lock && lock.value.fileId !== id)
        throw new HttpError(409, "A file already occupies that location");
      const reserve = await this.db.get<Pending>(
        pk,
        reserveKey(p.tier, p.path),
      );
      if (!reserve || reserve.value.versionId !== vid)
        throw new HttpError(409, "Upload reservation no longer valid");
      await this.storage.verifyAndCommit(
        objectKey(slug, p.tier, id, vid, true),
        objectKey(slug, p.tier, id, vid),
        p,
      );
      const usage = await this.usage(pk);
      const file: ProjectFile = {
        fileId: id,
        project: slug,
        tier: p.tier,
        path: p.path,
        version: (existing?.version ?? 0) + 1,
        latestVersionId: vid,
        size: p.size,
        sha256: p.sha256,
        contentType: p.contentType,
        updatedAt: new Date().toISOString(),
      };
      const version: StoredVersion = {
        fileId: id,
        versionId: vid,
        filename: p.filename,
        size: p.size,
        sha256: p.sha256,
        contentType: p.contentType,
        createdAt: p.createdAt,
        version: 1,
      };
      const exp = await this.db.get<Pending>(
        pk,
        "FILEEXPIRY#" + String(p.expires).padStart(13, "0") + "#" + vid,
      );
      if (!exp) throw new HttpError(409, "Upload reservation expired");
      const listing = await this.db.get<ProjectFile>(pk, listKey(file));
      const gc = await this.db.get<Pending>("FILEGC", exp.sk);
      if (!gc) throw new HttpError(409, "Upload reservation expired");
      await this.db.commit(
        [
          audit("upload_completed", id, {
            fileId: id,
            versionId: vid,
            tier: p.tier,
            path: p.path,
            size: p.size,
            sha256: p.sha256,
          }),
          { row: gc, expected: gc.version, remove: true },
          this.usageWrite(usage, -p.size, p.size),
          { row: upload, expected: upload.version, remove: true },
          { row: exp, expected: exp.version, remove: true },
          { row: reserve, expected: reserve.version, remove: true },
          {
            row: row(pk, listKey(file), file),
            expected: listing?.version ?? null,
          },
          {
            row: row(pk, fileKey(id), file),
            expected: existing?.version ?? null,
          },
          { row: row(pk, versionKey(id, vid), version), expected: null },
          ...(!lock
            ? [
                {
                  row: row(pk, lockKey, { fileId: id, version: 1 }),
                  expected: null,
                },
              ]
            : []),
        ],
        [...checks, ...(lock ? [check(lock)] : [])],
      );
      return { status: 201, body: this.present(version, slug) };
    }
    if (!id) throw new HttpError(405, "Method not allowed");
    const file = await this.file(
      project,
      member,
      id,
      a === "restore" || a === "purge",
    );
    if (path.length === 2 && a === "restore" && req.method === "POST") {
      if (!file.value.deletedAt || file.value.purging)
        throw new HttpError(409, "File cannot be restored");
      if (req.headers["if-match"] !== `"${file.version}"`)
        throw new HttpError(412, "File changed");
      const lock = pathKey(file.value.tier, file.value.path),
        trash = await this.db.get<ProjectFile>(pk, trashKey(file.value));
      if (
        !trash ||
        (await this.db.get(pk, lock)) ||
        (await this.db.get(pk, reserveKey(file.value.tier, file.value.path)))
      )
        throw new HttpError(409, "File path occupied");
      const value: ProjectFile = {
        ...file.value,
        version: file.version + 1,
        updatedAt: new Date().toISOString(),
      };
      delete value.deletedAt;
      await this.db.commit(
        [
          { row: trash, expected: trash.version, remove: true },
          { row: row(pk, file.sk, value), expected: file.version },
          { row: row(pk, listKey(value), value), expected: null },
          { row: row(pk, lock, { fileId: id, version: 1 }), expected: null },
          audit("restored", id, { tier: value.tier, path: value.path }),
        ],
        checks,
      );
      return {
        status: 200,
        body: value,
        headers: { etag: `"${value.version}"` },
      };
    }
    if (path.length === 2 && a === "purge" && req.method === "POST") {
      if (!file.value.deletedAt)
        throw new HttpError(409, "Delete the file before purging it");
      if (req.headers["if-match"] !== `"${file.version}"`)
        throw new HttpError(412, "File changed");
      const trash = await this.db.get<ProjectFile>(pk, trashKey(file.value));
      if (!trash) throw new HttpError(404, "File not found");
      if (!file.value.purging) {
        const value = {
          ...file.value,
          purging: true,
          version: file.version + 1,
        };
        await this.db.commit(
          [
            { row: row(pk, file.sk, value), expected: file.version },
            { row: row(pk, trash.sk, value), expected: trash.version },
            audit("purge_started", id, { tier: value.tier, path: value.path }),
          ],
          checks,
        );
        return { status: 202, body: { purged: false, version: value.version } };
      }
      // Fenced tombstone: only authorized caller can start purge, no restore or new versions may race.
      // Process one version per request, recording the quota decrement only after S3 confirms deletion.
      const page = await this.db.query<StoredVersion>(
        pk,
        "FILEVERSION#" + id + "#",
        1,
      );
      const current = page.rows[0];
      if (current) {
        await this.ensureChecks([...checks, check(file), check(current)]);
        await this.storage.discard(
          objectKey(slug, file.value.tier, id, current.value.versionId),
        );
        const usage = await this.usage(pk);
        await this.db.commit(
          [
            { row: current, expected: current.version, remove: true },
            this.usageWrite(usage, 0, -current.value.size),
          ],
          [...checks, check(file)],
        );
        return { status: 202, body: { purged: false, version: file.version } };
      }
      await this.db.commit(
        [
          { row: file, expected: file.version, remove: true },
          { row: trash, expected: trash.version, remove: true },
          audit("purged", id, { tier: file.value.tier, path: file.value.path }),
        ],
        checks,
      );
      return { status: 200, body: { purged: true } };
    }
    if (a === "versions" && vid && path.length <= 4) {
      const v = await this.version(project, id, vid);
      if (!action && req.method === "GET") {
        await this.ensureChecks([...checks, check(file), check(v)]);
        return { status: 200, body: this.present(v.value, slug) };
      }
      if (action === "download" && path.length === 4 && req.method === "POST") {
        return {
          status: 200,
          body: await this.mintDownload(project, member, activeBot, id, vid),
          privateResponse: true,
        };
      }
    }
    if (a === "versions" && path.length === 2 && req.method === "GET") {
      const prefix = "FILEVERSION#" + id + "#",
        cursor = req.query?.cursor;
      if (
        cursor &&
        (!cursor.startsWith(prefix) || cursor.length !== prefix.length + 36)
      )
        throw new HttpError(400, "Invalid cursor");
      const page = await this.db.query<StoredVersion>(pk, prefix, 100, cursor);
      await this.ensureChecks([...checks, check(file)]);
      return {
        status: 200,
        body: {
          items: page.rows.map((r) => this.present(r.value, slug)),
          nextCursor: page.next,
        },
      };
    }
    if (path.length === 1 && req.method === "GET") {
      await this.ensureChecks([...checks, check(file)]);
      return {
        status: 200,
        body: file.value,
        headers: { etag: `"${file.version}"` },
      };
    }
    if (path.length === 1 && ["PATCH", "DELETE"].includes(req.method)) {
      if (req.headers["if-match"] !== `"${file.version}"`)
        throw new HttpError(
          412,
          "Read the latest file and supply its If-Match version",
        );
      const oldKey = pathKey(file.value.tier, file.value.path),
        old = await this.db.get<any>(pk, oldKey);
      if (!old || old.value.fileId !== id)
        throw new HttpError(409, "File path changed");
      await this.reap(pk, checks);
      if (await this.db.get(pk, reserveKey(file.value.tier, file.value.path)))
        throw new HttpError(
          409,
          "Upload in progress; finish it or retry after expiry",
        );
      const listing = await this.db.get<ProjectFile>(pk, listKey(file.value));
      if (!listing || listing.version !== file.version)
        throw new HttpError(409, "File changed");
      const value = {
        ...file.value,
        version: file.version + 1,
        updatedAt: new Date().toISOString(),
      };
      const writes: Write[] = [];
      if (req.method === "DELETE") {
        value.deletedAt = value.updatedAt;
        writes.push(
          { row: old, expected: old.version, remove: true },
          { row: listing, expected: listing.version, remove: true },
          { row: row(pk, trashKey(value), value), expected: null },
        );
      } else {
        const { path: next } = renameInput.parse(req.body);
        const newKey = pathKey(value.tier, next);
        if (newKey !== oldKey) {
          if (
            (await this.db.get(pk, newKey)) ||
            (await this.db.get(pk, reserveKey(value.tier, next)))
          )
            throw new HttpError(
              409,
              "A file or reservation already occupies that location",
            );
          value.path = next;
          writes.push(
            { row: old, expected: old.version, remove: true },
            {
              row: row(pk, newKey, { fileId: id, version: 1 }),
              expected: null,
            },
          );
        }
        writes.push({
          row: row(pk, listKey(value), value),
          expected: listing.version,
        });
      }
      await this.db.commit(
        [
          ...writes,
          { row: row(pk, file.sk, value), expected: file.version },
          audit(req.method === "DELETE" ? "deleted" : "renamed", id, {
            tier: value.tier,
            path: value.path,
          }),
        ],
        checks,
      );
      return {
        status: 200,
        body: value,
        headers: { etag: `"${value.version}"` },
      };
    }
    throw new HttpError(405, "Method not allowed");
  }
}
