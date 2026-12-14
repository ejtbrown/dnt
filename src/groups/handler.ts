import { botId, botRegistry } from "../bots/model.js";
import { IamBotRoles } from "../bots/iam.js";
import { synchronizeBot } from "../bots/sync.js";
import { DynamoStore } from "../api/aws-store.js";
import { CognitoDirectory } from "./cognito.js";
import { synchronize } from "./sync.js";
import { slugSchema } from "../shared/model.js";
const db = new DynamoStore(process.env.TABLE_NAME!);
const directory = new CognitoDirectory(process.env.COGNITO_POOL_ID!);
const botRoles = new IamBotRoles(
  process.env.BOT_TRUST_ANCHOR ?? "",
  process.env.BOT_ACCESS_POLICY!,
);
export async function handler(event: any) {
  for (const record of event.Records ?? []) {
    const key = record.dynamodb?.Keys;
    if (key?.pk?.S === botRegistry && key.sk?.S?.startsWith("BOT_SYNC#")) {
      await synchronizeBot(
        db,
        botRoles,
        botId.parse(key.sk.S.slice("BOT_SYNC#".length)),
      );
      continue;
    }
    if (key?.sk?.S !== "GROUP_SYNC" || !key.pk?.S?.startsWith("PROJECT#"))
      continue;
    const slug = slugSchema.parse(key.pk.S.replace(/^PROJECT#/, ""));
    await synchronize(db, directory, process.env.PUBLIC_ORIGIN!, slug);
  }
}
