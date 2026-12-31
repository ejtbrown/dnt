import "./openapi.js";
import { build as bundle } from "esbuild";
import { build } from "vite";
await build();
await bundle({
  entryPoints: ["src/api/handler.ts"],
  bundle: true,
  platform: "node",
  target: "node24",
  format: "cjs",
  outfile: "dist/api/index.js",
  sourcemap: true,
});

await bundle({
  entryPoints: ["src/mcp/handler.ts"],
  bundle: true,
  platform: "node",
  target: "node24",
  format: "cjs",
  outfile: "dist/mcp/index.js",
  sourcemap: true,
});

await bundle({
  entryPoints: ["src/groups/handler.ts"],
  bundle: true,
  platform: "node",
  target: "node24",
  format: "cjs",
  outfile: "dist/groups/index.js",
  sourcemap: true,
});

await bundle({
  entryPoints: ["src/changes/handler.ts"],
  bundle: true,
  platform: "node",
  target: "node24",
  format: "cjs",
  outfile: "dist/changes/index.js",
  sourcemap: true,
});

await bundle({
  entryPoints: ["src/bots/integration-handler.ts"],
  bundle: true,
  platform: "node",
  target: "node24",
  format: "cjs",
  outfile: "dist/bot-integrations/index.js",
  sourcemap: true,
});

await bundle({
  entryPoints: ["src/bots/mail-handler.ts"],
  bundle: true,
  platform: "node",
  target: "node24",
  format: "cjs",
  outfile: "dist/bot-mail/index.js",
  sourcemap: true,
});
await bundle({entryPoints:["src/api/file-gc.ts"],bundle:true,platform:"node",target:"node24",format:"cjs",outfile:"dist/file-gc/index.js",sourcemap:true});
