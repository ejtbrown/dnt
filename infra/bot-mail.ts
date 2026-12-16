import {
  ArnFormat,
  CfnOutput,
  Duration,
  RemovalPolicy,
  Stack,
} from "aws-cdk-lib";
import * as cloudwatch from "aws-cdk-lib/aws-cloudwatch";
import * as dynamodb from "aws-cdk-lib/aws-dynamodb";
import * as iam from "aws-cdk-lib/aws-iam";
import * as lambda from "aws-cdk-lib/aws-lambda";
import * as logs from "aws-cdk-lib/aws-logs";
import * as route53 from "aws-cdk-lib/aws-route53";
import * as s3 from "aws-cdk-lib/aws-s3";
import * as ses from "aws-cdk-lib/aws-ses";
import * as sqs from "aws-cdk-lib/aws-sqs";
import { Construct } from "constructs";
import { mailObjectPrefix } from "../src/bots/mail.js";
import type { Config } from "./config.js";

export const botMailRuleSet = "dnt-bot-mail";
export const botMailRule = "dnt-bot-inbox";

export function verifyBotMailDomain(scope: Construct, config: Config) {
  const identity = new ses.CfnEmailIdentity(scope, "BotMailDomain", {
    emailIdentity: config.domain,
  });
  const tokens = [
    [identity.attrDkimDnsTokenName1, identity.attrDkimDnsTokenValue1],
    [identity.attrDkimDnsTokenName2, identity.attrDkimDnsTokenValue2],
    [identity.attrDkimDnsTokenName3, identity.attrDkimDnsTokenValue3],
  ];
  tokens.forEach(
    ([name, record], index) =>
      new route53.CfnRecordSet(scope, `BotMailDomainVerification${index + 1}`, {
        hostedZoneId: config.hostedZoneId,
        name,
        type: "CNAME",
        ttl: "300",
        resourceRecords: [record],
      }),
  );
}

export class BotMailInfrastructure extends Construct {
  constructor(
    scope: Construct,
    config: Config,
    registry: dynamodb.ITable,
    api: lambda.Function,
  ) {
    super(scope, "BotMail");
    const stack = Stack.of(this);
    const raw = new s3.Bucket(this, "Messages", {
      blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL,
      encryption: s3.BucketEncryption.S3_MANAGED,
      enforceSSL: true,
      removalPolicy: RemovalPolicy.RETAIN,
      lifecycleRules: [
        { prefix: mailObjectPrefix, expiration: Duration.days(30) },
      ],
    });
    const mail = new dynamodb.Table(this, "Mailboxes", {
      tableName: `dnt-data-bot-mail-${config.account}-${config.region}`,
      partitionKey: { name: "pk", type: dynamodb.AttributeType.STRING },
      sortKey: { name: "sk", type: dynamodb.AttributeType.STRING },
      billingMode: dynamodb.BillingMode.PAY_PER_REQUEST,
      timeToLiveAttribute: "expiresAt",
      deletionProtection: true,
      removalPolicy: RemovalPolicy.RETAIN,
    });
    const env = {
      MAIL_DOMAIN: config.domain,
      MAIL_TABLE: mail.tableName,
      MAIL_BUCKET: raw.bucketName,
    };
    for (const [key, value] of Object.entries(env))
      api.addEnvironment(key, value);
    mail.grantReadWriteData(api);
    raw.grantRead(api, `${mailObjectPrefix}*`);

    const failures = new sqs.Queue(this, "FailedReceipts", {
      encryption: sqs.QueueEncryption.SQS_MANAGED,
      enforceSSL: true,
      retentionPeriod: Duration.days(4),
    });
    const ingest = new lambda.Function(this, "Index", {
      runtime: lambda.Runtime.NODEJS_24_X,
      architecture: lambda.Architecture.ARM_64,
      handler: "index.handler",
      code: lambda.Code.fromAsset("dist/bot-mail"),
      environment: { ...env, TABLE_NAME: registry.tableName },
      timeout: Duration.seconds(45),
      memorySize: 128,
      deadLetterQueue: failures,
      logGroup: new logs.LogGroup(this, "Logs", {
        retention: logs.RetentionDays.ONE_MONTH,
        removalPolicy: RemovalPolicy.RETAIN,
      }),
    });
    registry.grantReadData(ingest);
    mail.grantReadWriteData(ingest);
    raw.grantDelete(ingest, `${mailObjectPrefix}*`);
    new cloudwatch.Alarm(this, "DeliveryFailures", {
      metric: failures.metricApproximateNumberOfMessagesVisible(),
      threshold: 1,
      evaluationPeriods: 1,
      alarmDescription: "A DNT inbound receipt exhausted delivery retries.",
    });

    const ruleSet = new ses.CfnReceiptRuleSet(this, "RuleSet", {
      ruleSetName: botMailRuleSet,
    });
    const ruleArn = stack.formatArn({
      service: "ses",
      resource: "receipt-rule-set",
      resourceName: `${botMailRuleSet}:receipt-rule/${botMailRule}`,
      arnFormat: ArnFormat.SLASH_RESOURCE_NAME,
    });
    const put = raw.addToResourcePolicy(
      new iam.PolicyStatement({
        actions: ["s3:PutObject"],
        resources: [raw.arnForObjects(`${mailObjectPrefix}*`)],
        principals: [new iam.ServicePrincipal("ses.amazonaws.com")],
        conditions: {
          StringEquals: {
            "aws:SourceAccount": config.account,
            "aws:SourceArn": ruleArn,
          },
        },
      }),
    );
    const invoke = new lambda.CfnPermission(this, "SesInvoke", {
      action: "lambda:InvokeFunction",
      functionName: ingest.functionName,
      principal: "ses.amazonaws.com",
      sourceAccount: config.account,
      sourceArn: ruleArn,
    });
    const rule = new ses.CfnReceiptRule(this, "ReceiptRule", {
      ruleSetName: botMailRuleSet,
      rule: {
        name: botMailRule,
        enabled: true,
        scanEnabled: true,
        recipients: [config.domain],
        actions: [
          {
            s3Action: {
              bucketName: raw.bucketName,
              objectKeyPrefix: mailObjectPrefix,
            },
          },
          {
            lambdaAction: {
              functionArn: ingest.functionArn,
              invocationType: "Event",
            },
          },
        ],
      },
    });
    rule.addResourceDependency(ruleSet);
    rule.addResourceDependency(invoke);
    if (put.policyDependable) rule.node.addDependency(put.policyDependable);
    new route53.CfnRecordSet(this, "InboundMx", {
      hostedZoneId: config.hostedZoneId,
      name: config.domain,
      type: "MX",
      ttl: "300",
      resourceRecords: [`10 inbound-smtp.${config.region}.amazonaws.com.`],
    }).addResourceDependency(rule);
    new CfnOutput(stack, "BotMailReceiptRuleSet", { value: botMailRuleSet });
  }
}
