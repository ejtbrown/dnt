import {createHash,randomUUID} from "node:crypto";
import type {FileStorage} from "../src/api/project-files.js";
import {SyntheticGitHub} from "../src/api/synthetic-github.js";
import { botRegistry } from "../src/bots/model.js";
import { synchronizeBot } from "../src/bots/sync.js";
import { MemoryDirectory } from "../src/groups/memory.js";
import { synchronize } from "../src/groups/sync.js";
import { createServer } from "node:http";
import {
  mkdirSync,
  existsSync,
  readFileSync,
  writeFileSync,
  renameSync,
} from "node:fs";
import { dirname, resolve } from "node:path";
import { createServer as createViteServer } from "vite";
import { Service } from "../src/api/service.js";
import { SyntheticVault } from "../src/api/synthetic-vault.js";
import {
  MemoryStore,
  type Write,
  type Check,
  type Blobs,
} from "../src/api/store.js";

const port = Number(process.env.DNT_LOCAL_PORT ?? "5173");
if (!Number.isInteger(port) || port < 1024 || port > 65534)
  throw new Error("Invalid DNT_LOCAL_PORT");
const origin = `http://127.0.0.1:${port}`;
const stateDirectory = process.env.DNT_LOCAL_DIRECTORY ?? ".local";
const dataPath = resolve(stateDirectory, "data.json");
mkdirSync(stateDirectory, { recursive: true });
class LocalStore extends MemoryStore {
  constructor() {
    super();
    if (existsSync(dataPath))
      this.rows = new Map(JSON.parse(readFileSync(dataPath, "utf8")));
  }
  override async commit(writes: Write[], checks?: Check[]) {
    await super.commit(writes, checks);
    writeFileSync(`${dataPath}.tmp`, JSON.stringify([...this.rows]));
    renameSync(`${dataPath}.tmp`, dataPath);
  }
}
class LocalBlobs implements Blobs {
  path(key: string) {
    const root = resolve(stateDirectory, "content");
    const path = resolve(root, key);
    if (!path.startsWith(`${root}/`)) throw new Error("Invalid key");
    return path;
  }
  async put(key: string, content: string) {
    const path = this.path(key);
    mkdirSync(dirname(path), { recursive: true });
    try {
      writeFileSync(path, content, { flag: "wx" });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "EEXIST")
        (error as Error).name = "PreconditionFailed";
      throw error;
    }
  }
  async get(key: string) {
    return readFileSync(this.path(key), "utf8");
  }
}
const db = new LocalStore();
const principal = "cognito:local-developer";
const directory = new MemoryDirectory(false, [principal]);
const localFileTokens=new Map<string,{key:string;method:string;size?:number;sha256?:string}>();
const localFileBytes=new Map<string,Buffer>();
const localFiles:FileStorage={
  async discard(key){localFileBytes.delete(key);},
  async upload(key,input) {const id=randomUUID();localFileTokens.set(id,{key,method:"PUT",...input});return {uploadUrl:origin+"/synthetic-file/"+id,headers:{"content-type":"application/octet-stream"}};},
  async verifyAndCommit(staging,destination,input) {
    const bytes=localFileBytes.get(staging);
    if(!bytes||bytes.length!==input.size||createHash("sha256").update(bytes).digest("hex")!==input.sha256) throw new Error("Synthetic upload mismatch");
    localFileBytes.set(destination,bytes);
  },
  async download(key) {const id=randomUUID();localFileTokens.set(id,{key,method:"GET"});return origin+"/synthetic-file/"+id;},
};
const service = new Service(
  db,
  new LocalBlobs(),
  directory,
  origin,
  "000000000000",
  true,
  undefined,
  process.env.DNT_SYNTHETIC_VAULT === "true" ? new SyntheticVault() : undefined,
  process.env.DNT_SYNTHETIC_GITHUB === "true" ? new SyntheticGitHub() : undefined,
  localFiles,
);
const localBotRoles = {
  provision: async () => undefined,
  remove: async () => {},
};
// Local identity exists only in this loopback development server, never in Lambda.
const vite = await createViteServer({
  server: {
    middlewareMode: true,
    ...(process.env.DNT_LOCAL_PORT ? { hmr: { port: port + 1 } } : {}),
  },
  appType: "spa",
});
const server = createServer(async (request, response) => {
  const url = new URL(request.url!, origin);
  // Prevent another website from using the local developer's credentials.
  if (
    ![`127.0.0.1:${port}`, `localhost:${port}`].includes(
      request.headers.host ?? "",
    ) ||
    (request.headers.origin &&
      ![origin, `http://localhost:${port}`].includes(request.headers.origin))
  ) {
    response.writeHead(403);
    response.end("Forbidden origin");
    return;
  }
  if (url.pathname.startsWith("/synthetic-file/")) {
    const grant=localFileTokens.get(url.pathname.slice("/synthetic-file/".length));
    if(!grant||grant.method!==request.method){response.writeHead(404);response.end();return;}
    if(grant.method==="PUT"){
      const chunks:Buffer[]=[];let count=0;
      for await(const chunk of request){count+=chunk.length;if(count>grant.size!){response.writeHead(413);response.end();return;}chunks.push(chunk);}
      const bytes=Buffer.concat(chunks);
      if(bytes.length!==grant.size||createHash("sha256").update(bytes).digest("hex")!==grant.sha256||localFileBytes.has(grant.key)){response.writeHead(422);response.end();return;}
      localFileBytes.set(grant.key,bytes);response.writeHead(200);response.end();return;
    }
    const bytes=localFileBytes.get(grant.key);
    if(!bytes){response.writeHead(404);response.end();return;}
    response.writeHead(200,{"content-type":"application/octet-stream","content-disposition":"attachment"});response.end(bytes);return;
  }
  if (url.pathname === "/config.json") {
    response.setHeader("content-type", "application/json");
    response.end(JSON.stringify({ local: true }));
    return;
  }
  if (!url.pathname.startsWith("/api/")) {
    vite.middlewares(request, response);
    return;
  }
  try {
    let raw = "";
    for await (const chunk of request) {
      raw += chunk;
      if (Buffer.byteLength(raw) > 150_000) {
        response.writeHead(413);
        response.end();
        return;
      }
    }
    let body;
    try {
      body = raw ? JSON.parse(raw) : undefined;
    } catch {
      response.writeHead(400, { "content-type": "application/json" });
      response.end(JSON.stringify({ error: "Invalid JSON" }));
      return;
    }
    const result = await service.handle({
      method: request.method!,
      path: url.pathname,
      query: Object.fromEntries(url.searchParams),
      headers: request.headers as Record<string, string>,
      principal,
      userName: "Local Developer",
      origin: "web",
      sessionId: "synthetic-dev-session",
      body,
    });
    if (result.status < 300 && request.method !== "GET") {
      for (const row of db.rows.values()) {
        if (row.sk === "GROUP_SYNC" && row.value.status === "pending")
          await synchronize(db, directory, service.origin, row.value.project);
        if (row.pk === botRegistry && row.sk.startsWith("BOT_SYNC#"))
          await synchronizeBot(db, localBotRoles, row.value.id);
      }
    }
    response.writeHead(result.status, {
      "content-type": "application/json",
      "cache-control": "no-store",
      ...result.headers,
    });
    response.end(
      result.status === 204 ? undefined : JSON.stringify(result.body),
    );
  } catch {
    response.writeHead(500);
    response.end();
  }
});
server.listen(port, "127.0.0.1", () =>
  console.log(`dnt local development: ${origin}`),
);
