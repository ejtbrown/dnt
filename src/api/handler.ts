import {authenticateAccess} from "../mcp/oauth.js";
import {createHttpHandler} from "../mcp/http.js";
import {createGatewayHandler} from "../mcp/telemetry.js";
import { configuredFiles } from "./file-storage.js";
import {
  botKey,
  botRegistry,
  botRoleArn,
  managedBotSession,
  runnerRoleArn,
  type Bot,
} from "../bots/model.js";
import { CognitoDirectory } from "../groups/cognito.js";
import { DynamoStore, S3Blobs } from "./aws-store.js";
import { Service, HttpError } from "./service.js";
import { AccountNames } from "./names.js";
import { authenticate } from "./auth.js";
import { isPublicDocumentRequest } from "../shared/links.js";
import { BotInboxes } from "../bots/mail.js";
import { mailTextReader } from "../bots/mail-s3.js";
import { configuredVaultBridge } from "./vault-transport.js";
const names = new AccountNames(process.env.COGNITO_POOL_ID!);
const db = new DynamoStore(process.env.TABLE_NAME!);
const vaultBridge = configuredVaultBridge();
const service = new Service(
  db,
  new S3Blobs(process.env.CONTENT_BUCKET!),
  new CognitoDirectory(process.env.COGNITO_POOL_ID!),
  process.env.PUBLIC_ORIGIN!,
  process.env.BOT_ACCOUNT!,
  process.env.BOT_ENROLLMENT_ENABLED === "true",
  process.env.MAIL_DOMAIN && process.env.MAIL_TABLE && process.env.MAIL_BUCKET
    ? {
        domain: process.env.MAIL_DOMAIN,
        inboxes: new BotInboxes(
          new DynamoStore(process.env.MAIL_TABLE),
          mailTextReader(process.env.MAIL_BUCKET),
        ),
      }
    : undefined,
  vaultBridge,
  process.env.GITHUB_REPO_AUTH_ENABLED === "true" ? vaultBridge : undefined,
  configuredFiles(),
  process.env.FILE_MAX_BYTES ? Number(process.env.FILE_MAX_BYTES) : undefined,
  process.env.FILE_PROJECT_QUOTA_BYTES ? Number(process.env.FILE_PROJECT_QUOTA_BYTES) : undefined,
);
// Only the existing API role may produce encrypted Vault requests.
const origin=process.env.PUBLIC_ORIGIN!;
const mcpHandler=createGatewayHandler(origin, createHttpHandler(service,{
  origin,
  authenticate: token => authenticateAccess(new DynamoStore(process.env.OAUTH_TABLE!),origin,token),
  handle: async()=>new Response(null,{status:404}),
}));
export async function handler(event: any) {
  if(event.rawPath==="/mcp")return mcpHandler(event);
  const headers = {
    "content-type": "application/json",
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
  };
  try {
    const session =
      event.rawPath?.startsWith("/agent/v1/") &&
      managedBotSession(event.requestContext.authorizer?.iam?.userArn);
    const bot =
      session && (await db.get<Bot>(botRegistry, botKey(session.id)))?.value;
    const managedRole =
      bot &&
      session &&
      bot.status === "ready" &&
      bot.roleArn === botRoleArn(session.account, session.id)
        ? bot.roleArn
        : undefined;
    const principal = isPublicDocumentRequest(
      event.requestContext.http.method,
      event.rawPath,
    )
      ? ""
      : authenticate(event, {
          issuer: process.env.COGNITO_ISSUER!,
          clientId: process.env.COGNITO_CLIENT_ID!,
          agentRoles: session
            ? managedRole
              ? [managedRole]
              : []
            : [
                ...JSON.parse(process.env.AGENT_ROLES ?? "[]"),
                ...(process.env.BOT_ENROLLMENT_ENABLED === "true"
                  ? [runnerRoleArn(process.env.BOT_ACCOUNT!)]
                  : []),
              ],
        });
    const raw = event.isBase64Encoded
      ? Buffer.from(event.body ?? "", "base64").toString("utf8")
      : (event.body ?? "");
    if (Buffer.byteLength(raw) > 150_000)
      throw new HttpError(413, "Request is too large");
    let body;
    try {
      body = raw ? JSON.parse(raw) : undefined;
    } catch {
      throw new HttpError(400, "Invalid JSON");
    }
    const response = await service.handle({
      method: event.requestContext.http.method,
      path: event.rawPath,
      headers: event.headers ?? {},
      query: event.queryStringParameters ?? {},
      principal,
      origin: event.rawPath.startsWith("/agent/") ? "agent" : "web",
      sessionId: principal.startsWith("cognito:") ? (event.requestContext.authorizer?.jwt?.claims?.origin_jti ?? event.requestContext.authorizer?.jwt?.claims?.jti) : undefined,
      userName:
        principal.startsWith("cognito:") &&
        ["POST", "PUT", "PATCH", "DELETE"].includes(
          event.requestContext.http.method,
        )
          ? await names.resolve(
              principal,
              event.requestContext.authorizer?.jwt?.claims?.username,
            )
          : undefined,
      body,
    });
    return {
      statusCode: response.status,
      headers: { ...headers, ...response.headers },
      body: response.status === 204 ? "" : JSON.stringify(response.body),
    };
  } catch (error) {
    if (!(error instanceof HttpError))
      console.error(
        JSON.stringify({
          error: error instanceof Error ? error.name : "UnknownError",
        }),
      );
    return {
      statusCode: error instanceof HttpError ? error.status : 500,
      headers,
      body: JSON.stringify({
        error: error instanceof HttpError ? error.message : "Internal error",
      }),
    };
  }
}
