import { botMailRule, botMailRuleSet } from "../infra/bot-mail.js";
import { loadConfig } from "../infra/config.js";
import { aws, verifyAccount } from "./aws.js";

const config = loadConfig();
if (!config.botMail)
  throw new Error("Bot mail is disabled in the deployment config");
verifyAccount(config.account);
const region = ["--region", config.region];
const verified = aws([
  "sesv2",
  "get-email-identity",
  ...region,
  "--email-identity",
  config.domain,
  "--query",
  "VerificationStatus",
]);
if (verified !== "SUCCESS")
  throw new Error(`SES domain verification is ${verified}`);
const deployed = aws([
  "ses",
  "describe-receipt-rule",
  ...region,
  "--rule-set-name",
  botMailRuleSet,
  "--rule-name",
  botMailRule,
  "--query",
  "Rule",
]);
if (
  !deployed.Enabled ||
  !deployed.ScanEnabled ||
  deployed.Recipients.length !== 1 ||
  deployed.Recipients[0] !== config.domain ||
  !deployed.Actions[0]?.S3Action ||
  !deployed.Actions[1]?.LambdaAction
)
  throw new Error(
    "The deployed SES receipt rule differs from the DNT bot mailbox rule",
  );
const active = (): string | null =>
  aws([
    "ses",
    "describe-active-receipt-rule-set",
    ...region,
    "--query",
    "Metadata.Name",
  ]);
const existing = active();
if (existing && existing !== botMailRuleSet)
  throw new Error(`SES already has an active rule set (${existing})`);
if (!existing)
  aws([
    "ses",
    "set-active-receipt-rule-set",
    ...region,
    "--rule-set-name",
    botMailRuleSet,
  ]);
if (active() !== botMailRuleSet)
  throw new Error("The bot mail rule set is inactive");
console.log(`SES inbound mail is active for ${config.domain}.`);
