import {webContentSecurityPolicy} from "../src/shared/web-security.js";
import {
  Aspects,
  CfnOutput,
  CfnParameter,
  Duration,
  RemovalPolicy,
  Stack,
  type StackProps,
} from "aws-cdk-lib";
import { Construct } from "constructs";
import * as iam from "aws-cdk-lib/aws-iam";
import * as s3 from "aws-cdk-lib/aws-s3";
import * as dynamodb from "aws-cdk-lib/aws-dynamodb";
import * as lambda from "aws-cdk-lib/aws-lambda";
import * as sqs from "aws-cdk-lib/aws-sqs";
import * as sns from "aws-cdk-lib/aws-sns";
import * as events from "aws-cdk-lib/aws-lambda-event-sources";
import * as eventbridge from "aws-cdk-lib/aws-events";
import * as eventTargets from "aws-cdk-lib/aws-events-targets";
import * as logs from "aws-cdk-lib/aws-logs";
import * as apigw from "aws-cdk-lib/aws-apigatewayv2";
import {
  HttpJwtAuthorizer,
  HttpIamAuthorizer,
} from "aws-cdk-lib/aws-apigatewayv2-authorizers";
import { HttpLambdaIntegration } from "aws-cdk-lib/aws-apigatewayv2-integrations";
import * as cloudfront from "aws-cdk-lib/aws-cloudfront";
import * as origins from "aws-cdk-lib/aws-cloudfront-origins";
import * as deployment from "aws-cdk-lib/aws-s3-deployment";
import * as route53 from "aws-cdk-lib/aws-route53";
import * as targets from "aws-cdk-lib/aws-route53-targets";
import * as acm from "aws-cdk-lib/aws-certificatemanager";
import * as cloudwatch from "aws-cdk-lib/aws-cloudwatch";
import {
  avatarPreviewPrefix,
  avatarOpenAISecret,
  slackBotSecretPrefix,
  slackManagerSecret,
} from "../src/bots/integrations.js";
import { botRegistry } from "../src/bots/model.js";
import { botEnrollmentPolicies } from "./bots.js";
import { BotMailInfrastructure } from "./bot-mail.js";
import type { Config } from "./config.js";

export class DataStack extends Stack {
  readonly table: dynamodb.Table;
  readonly content: s3.Bucket;
  readonly files: s3.Bucket;
  readonly oauth: dynamodb.Table;
  constructor(scope: Construct, id: string, props: StackProps, config: Config) {
    super(scope, id, { ...props, terminationProtection: true });
    this.table = new dynamodb.Table(this, "Records", {
      stream: dynamodb.StreamViewType.NEW_IMAGE,
      partitionKey: { name: "pk", type: dynamodb.AttributeType.STRING },
      sortKey: { name: "sk", type: dynamodb.AttributeType.STRING },
      billingMode: dynamodb.BillingMode.PAY_PER_REQUEST,
      pointInTimeRecoverySpecification: { pointInTimeRecoveryEnabled: true },
      deletionProtection: true,
      removalPolicy: RemovalPolicy.RETAIN,
    });
    this.content = new s3.Bucket(this, "Content", {
      blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL,
      encryption: s3.BucketEncryption.S3_MANAGED,
      enforceSSL: true,
      versioned: true,
      removalPolicy: RemovalPolicy.RETAIN,
      lifecycleRules: [
        {
          prefix: avatarPreviewPrefix,
          expiration: Duration.days(1),
          noncurrentVersionExpiration: Duration.days(1),
        },
        { prefix: avatarPreviewPrefix, expiredObjectDeleteMarker: true },
      ],
    });
    this.files = new s3.Bucket(this, "ProjectFiles", {
      blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL,
      encryption: s3.BucketEncryption.S3_MANAGED,
      enforceSSL: true,
      removalPolicy: RemovalPolicy.RETAIN,
      cors: [{ allowedOrigins: [`https://${config.domain}`], allowedMethods: [s3.HttpMethods.PUT,s3.HttpMethods.GET], allowedHeaders: ["content-type","x-amz-checksum-sha256","if-none-match"], maxAge: 300 }],
      lifecycleRules: [{ prefix: "staging/", expiration: Duration.days(2), abortIncompleteMultipartUploadAfter: Duration.days(1) }],
    });
    this.oauth = new dynamodb.Table(this, "OAuthRecords", {
      partitionKey: { name: "pk", type: dynamodb.AttributeType.STRING },
      sortKey: { name: "sk", type: dynamodb.AttributeType.STRING },
      billingMode: dynamodb.BillingMode.PAY_PER_REQUEST,
      timeToLiveAttribute: "expiresAt",
      pointInTimeRecoverySpecification: { pointInTimeRecoveryEnabled: true },
      deletionProtection: true,
      removalPolicy: RemovalPolicy.RETAIN,
    });
    new CfnOutput(this, "OAuthTableName", { value: this.oauth.tableName });
    new CfnOutput(this, "TableName", { value: this.table.tableName });
    new CfnOutput(this, "ContentBucket", { value: this.content.bucketName });
  }
}
export class CertificateStack extends Stack {
  constructor(scope: Construct, id: string, config: Config, props: StackProps) {
    super(scope, id, props);
    const zone = route53.HostedZone.fromHostedZoneAttributes(this, "Zone", {
      hostedZoneId: config.hostedZoneId,
      zoneName: config.zoneName,
    });
    const certificate = new acm.Certificate(this, "Certificate", {
      domainName: config.domain,
      validation: acm.CertificateValidation.fromDns(zone),
    });
    new CfnOutput(this, "CertificateArn", {
      value: certificate.certificateArn,
    });
  }
}
export class AppStack extends Stack {
  constructor(
    scope: Construct,
    id: string,
    config: Config,
    data: DataStack,
    props: StackProps,
  ) {
    super(scope, id, { ...props, terminationProtection: true });
    const poolId = new CfnParameter(this, "CognitoPoolId", {
      type: "String",
      allowedPattern: `${config.region}_[A-Za-z0-9]+`,
    });
    const clientId = new CfnParameter(this, "CognitoClientId", {
      type: "String",
      allowedPattern: "[a-z0-9]+",
    });
    const certArn = new CfnParameter(this, "CertificateArn", {
      type: "String",
      allowedPattern: `arn:aws:acm:us-east-1:${config.account}:certificate/.*`,
    });
    const issuer = `https://cognito-idp.${config.region}.amazonaws.com/${poolId.valueAsString}`;
    const functionLogs = new logs.LogGroup(this, "ApiLogs", {
      retention: logs.RetentionDays.ONE_MONTH,
      removalPolicy: RemovalPolicy.RETAIN,
    });
    const fn = new lambda.Function(this, "ApiFunction", {
      runtime: lambda.Runtime.NODEJS_24_X,
      architecture: lambda.Architecture.ARM_64,
      handler: "index.handler",
      code: lambda.Code.fromAsset("dist/api"),
      timeout: Duration.seconds(28),
      memorySize: 256,
      logGroup: functionLogs,
      environment: {
        PUBLIC_ORIGIN: `https://${config.domain}`,
        TABLE_NAME: data.table.tableName,
        CONTENT_BUCKET: data.content.bucketName,
        FILES_BUCKET: data.files.bucketName,
        FILE_MAX_BYTES: String(config.fileMaxBytes ?? 512 * 1024 ** 2),
        FILE_PROJECT_QUOTA_BYTES: String(config.fileProjectQuotaBytes ?? 20 * 1024 ** 3),
        COGNITO_ISSUER: issuer,
        COGNITO_CLIENT_ID: clientId.valueAsString,
        COGNITO_POOL_ID: poolId.valueAsString,
        AGENT_ROLES: JSON.stringify(config.agentRoles),
        BOT_ACCOUNT: config.account,
        BOT_ENROLLMENT_ENABLED: String(!!config.botTrustAnchorArn),
        ...(config.vaultBridge
          ? {
              VAULT_BRIDGE_QUEUE_URL: config.vaultBridge.queueUrl,
              VAULT_BRIDGE_RESPONSE_TABLE: config.vaultBridge.tableName,
              VAULT_BRIDGE_PUBLIC_KEY_PEM: config.vaultBridge.publicKeyPem,
              GITHUB_REPO_AUTH_ENABLED: String(config.vaultBridge.githubRepositoryAuthorization === true),
            }
          : {}),
      },
    });
    fn.addToRolePolicy(
      new iam.PolicyStatement({
        actions: [
          "cognito-idp:AdminGetUser",
          "cognito-idp:AdminListGroupsForUser",
          "cognito-idp:ListUsers",
          "cognito-idp:GetGroup",
          "cognito-idp:ListUsersInGroup",
        ],
        resources: [
          `arn:aws:cognito-idp:${config.region}:${config.account}:userpool/${poolId.valueAsString}`,
        ],
      }),
    );
    // These are pre-provisioned, exact-name private resources. Preserve the
    // existing ApiFunction service role; the worker pins its IAM principal ID.
    if (config.vaultBridge) {
      fn.addToRolePolicy(
        new iam.PolicyStatement({
          actions: ["sqs:SendMessage"],
          resources: [
            "arn:aws:sqs:" +
              config.region +
              ":" +
              config.account +
              ":dnt-app-vault-requests",
          ],
        }),
      );
      fn.addToRolePolicy(
        new iam.PolicyStatement({
          actions: ["dynamodb:GetItem"],
          resources: [
            "arn:aws:dynamodb:" +
              config.region +
              ":" +
              config.account +
              ":table/" +
              config.vaultBridge.tableName,
          ],
        }),
      );
    }
    data.table.grantReadWriteData(fn);
    data.content.grantRead(fn);
    data.content.grantPut(fn);
    data.files.grantRead(fn, "staging/*");
    data.files.grantPut(fn, "staging/*");
    data.files.grantRead(fn, "objects/*");
    data.files.grantPut(fn, "objects/*");
    fn.addToRolePolicy(new iam.PolicyStatement({actions:["s3:DeleteObject"],resources:[data.files.arnForObjects("objects/*")]}));
    if (config.botMail) new BotMailInfrastructure(this, config, data.table, fn);
    // No polling, VPC, gateway or always-on server: publish committed audit inserts.
    // Subscriptions are operator-owned and deliberately not created implicitly.
    const changesTopic = new sns.Topic(this, "ChangesTopic", {
      topicName: "dnt-app-changes",
      enforceSSL: true,
    });
    const changeFailures = new sqs.Queue(this, "ChangeFailures", {
      encryption: sqs.QueueEncryption.SQS_MANAGED,
      retentionPeriod: Duration.days(14),
      enforceSSL: true,
    });
    const changeWorker = new lambda.Function(this, "ChangeWorker", {
      runtime: lambda.Runtime.NODEJS_24_X,
      architecture: lambda.Architecture.ARM_64,
      handler: "index.handler",
      code: lambda.Code.fromAsset("dist/changes"),
      timeout: Duration.seconds(30),
      memorySize: 128,
      reservedConcurrentExecutions: 1,
      logGroup: new logs.LogGroup(this, "ChangeLogs", {
        retention: logs.RetentionDays.ONE_MONTH,
        removalPolicy: RemovalPolicy.RETAIN,
      }),
      environment: { CHANGES_TOPIC_ARN: changesTopic.topicArn },
    });
    changesTopic.grantPublish(changeWorker);
    changeWorker.addEventSource(
      new events.DynamoEventSource(data.table, {
        startingPosition: lambda.StartingPosition.LATEST,
        batchSize: 25,
        parallelizationFactor: 1,
        retryAttempts: 6,
        maxRecordAge: Duration.hours(6),
        reportBatchItemFailures: true,
        bisectBatchOnError: true,
        onFailure: new events.SqsDlq(changeFailures),
        filters: [
          lambda.FilterCriteria.filter({
            eventName: ["INSERT"],
            dynamodb: {
              NewImage: {
                pk: { S: [{ prefix: "PROJECT#" }] },
                sk: { S: [{ prefix: "AUDIT#" }] },
              },
            },
          }),
        ],
      }),
    );
    new cloudwatch.Alarm(this, "ChangeDeliveryFailures", {
      metric: changeFailures.metricApproximateNumberOfMessagesVisible(),
      threshold: 1,
      evaluationPeriods: 1,
      alarmDescription:
        "DNT change events exhausted retries; inspect and replay failed stream records using durable audit IDs.",
    });
    new CfnOutput(this, "ChangesTopicArn", { value: changesTopic.topicArn });
    new CfnOutput(this, "ChangeFailuresQueue", {
      value: changeFailures.queueUrl,
    });
    const groupFailures = new sqs.Queue(this, "GroupFailures", {
      encryption: sqs.QueueEncryption.SQS_MANAGED,
      retentionPeriod: Duration.days(14),
      enforceSSL: true,
    });
    const groupWorker = new lambda.Function(this, "GroupWorker", {
      runtime: lambda.Runtime.NODEJS_24_X,
      architecture: lambda.Architecture.ARM_64,
      handler: "index.handler",
      code: lambda.Code.fromAsset("dist/groups"),
      timeout: Duration.minutes(5),
      memorySize: 256,
      reservedConcurrentExecutions: 1,
      logGroup: new logs.LogGroup(this, "GroupLogs", {
        retention: logs.RetentionDays.ONE_MONTH,
        removalPolicy: RemovalPolicy.RETAIN,
      }),
      environment: {
        TABLE_NAME: data.table.tableName,
        COGNITO_POOL_ID: poolId.valueAsString,
        PUBLIC_ORIGIN: `https://${config.domain}`,
      },
    });
    data.table.grantReadWriteData(groupWorker);
    groupWorker.addToRolePolicy(
      new iam.PolicyStatement({
        actions: [
          "cognito-idp:AdminGetUser",
          "cognito-idp:ListUsers",
          "cognito-idp:GetGroup",
          "cognito-idp:ListUsersInGroup",
          "cognito-idp:CreateGroup",
          "cognito-idp:DeleteGroup",
          "cognito-idp:AdminAddUserToGroup",
          "cognito-idp:AdminRemoveUserFromGroup",
        ],
        resources: [
          `arn:aws:cognito-idp:${config.region}:${config.account}:userpool/${poolId.valueAsString}`,
        ],
      }),
    );
    groupWorker.addEventSource(
      new events.DynamoEventSource(data.table, {
        startingPosition: lambda.StartingPosition.TRIM_HORIZON,
        batchSize: 1,
        parallelizationFactor: 1,
        retryAttempts: 6,
        maxRecordAge: Duration.hours(6),
        onFailure: new events.SqsDlq(groupFailures),
        filters: [
          lambda.FilterCriteria.filter({
            eventName: ["INSERT", "MODIFY"],
            dynamodb: {
              NewImage: {
                pk: { S: [{ prefix: "PROJECT#" }] },
                sk: { S: ["GROUP_SYNC"] },
                value: { M: { status: { S: ["pending"] } } },
              },
            },
          }),
          lambda.FilterCriteria.filter({
            dynamodb: {
              NewImage: {
                pk: { S: [botRegistry] },
                sk: { S: [{ prefix: "BOT_SYNC#" }] },
              },
            },
          }),
        ],
      }),
    );
    new cloudwatch.Alarm(this, "GroupSyncFailures", {
      metric: groupFailures.metricApproximateNumberOfMessagesVisible(),
      threshold: 1,
      evaluationPeriods: 1,
      alarmDescription:
        "Project group synchronization exhausted retries. Reconcile the project from Members or MCP.",
    });
    new CfnOutput(this, "GroupWorkerName", { value: groupWorker.functionName });
    new CfnOutput(this, "GroupFailuresQueue", {
      value: groupFailures.queueUrl,
    });
    const botIntegrations = new lambda.Function(this, "BotIntegrations", {
      runtime: lambda.Runtime.NODEJS_24_X,
      architecture: lambda.Architecture.ARM_64,
      handler: "index.handler",
      code: lambda.Code.fromAsset("dist/bot-integrations"),
      timeout: Duration.minutes(5),
      memorySize: 512,
      reservedConcurrentExecutions: 1,
      retryAttempts: 0,
      maxEventAge: Duration.minutes(1),
      logGroup: new logs.LogGroup(this, "BotIntegrationLogs", {
        retention: logs.RetentionDays.ONE_MONTH,
        removalPolicy: RemovalPolicy.RETAIN,
      }),
      environment: {
        TABLE_NAME: data.table.tableName,
        CONTENT_BUCKET: data.content.bucketName,
        COGNITO_POOL_ID: poolId.valueAsString,
        ...(config.botMail ? { MAIL_DOMAIN: config.domain } : {}),
      },
    });
    data.table.grantReadWriteData(botIntegrations);
    botIntegrations.addToRolePolicy(
      new iam.PolicyStatement({
        actions: ["cognito-idp:AdminGetUser", "cognito-idp:ListUsers"],
        resources: [
          `arn:aws:cognito-idp:${config.region}:${config.account}:userpool/${poolId.valueAsString}`,
        ],
      }),
    );
    data.content.grantRead(botIntegrations, "bot-avatars/*");
    data.content.grantPut(botIntegrations, "bot-avatars/*");
    const secretArn = (name: string) =>
      `arn:aws:secretsmanager:${config.region}:${config.account}:secret:${name}`;
    botIntegrations.addToRolePolicy(
      new iam.PolicyStatement({
        actions: ["secretsmanager:GetSecretValue"],
        resources: [
          secretArn(avatarOpenAISecret + "-??????"),
          secretArn(slackManagerSecret + "-??????"),
          secretArn(slackBotSecretPrefix + "*"),
        ],
      }),
    );
    botIntegrations.addToRolePolicy(
      new iam.PolicyStatement({
        actions: [
          "secretsmanager:CreateSecret",
          "secretsmanager:PutSecretValue",
          "secretsmanager:DeleteSecret",
        ],
        resources: [secretArn(slackBotSecretPrefix + "*")],
      }),
    );
    const integrationSchedule = new eventbridge.Rule(
      this,
      "BotIntegrationSchedule",
      {
        ruleName: "dnt-app-bot-integrations",
        schedule: eventbridge.Schedule.rate(Duration.minutes(1)),
      },
    );
    integrationSchedule.addTarget(
      new eventTargets.LambdaFunction(botIntegrations, {
        retryAttempts: 0,
        maxEventAge: Duration.minutes(1),
      }),
    );
    new CfnOutput(this, "BotIntegrationWorkerName", {
      value: botIntegrations.functionName,
    });
    const api = new apigw.HttpApi(this, "HttpApi", {
      apiName: "dnt",
      createDefaultStage: true,
    });
    const botAccess = new iam.ManagedPolicy(this, "BotAccessPolicy", {
      managedPolicyName: "dnt-bot-access",
      statements: [
        new iam.PolicyStatement({
          actions: ["execute-api:Invoke"],
          resources: [
            `arn:aws:execute-api:${config.region}:${config.account}:${api.apiId}/*/*/agent/v1/*`,
          ],
        }),
      ],
    });
    groupWorker.addEnvironment(
      "BOT_TRUST_ANCHOR",
      config.botTrustAnchorArn ?? "",
    );
    groupWorker.addEnvironment("BOT_ACCESS_POLICY", botAccess.managedPolicyArn);
    for (const policy of botEnrollmentPolicies(
      config,
      botAccess.managedPolicyArn,
    ))
      groupWorker.addToRolePolicy(policy);
    const integration = new HttpLambdaIntegration("Service", fn);
    api.addRoutes({
      path: "/api/v1/{proxy+}",
      methods: [apigw.HttpMethod.ANY],
      integration,
      authorizer: new HttpJwtAuthorizer("Cognito", issuer, {
        jwtAudience: [clientId.valueAsString],
      }),
      // API sign-in tokens carry Cognito's user scope, not OAuth login scopes.
      authorizationScopes: ["aws.cognito.signin.user.admin"],
    });
    api.addRoutes({
      path: "/agent/v1/{proxy+}",
      methods: [apigw.HttpMethod.ANY],
      integration,
      authorizer: new HttpIamAuthorizer(),
    });
    api.addRoutes({
      path: "/api/v1/public/documents/{reference}",
      methods: [apigw.HttpMethod.GET],
      integration,
    });
    const mcpLogs = new logs.LogGroup(this, "McpLogs", {
      retention: logs.RetentionDays.ONE_MONTH,
      removalPolicy: RemovalPolicy.RETAIN,
    });
    const mcp = new lambda.Function(this, "McpFunction", {
      runtime: lambda.Runtime.NODEJS_24_X,
      architecture: lambda.Architecture.ARM_64,
      handler: "index.handler",
      code: lambda.Code.fromAsset("dist/mcp"),
      timeout: Duration.seconds(28),
      memorySize: 256,
      logGroup: mcpLogs,
      environment: {
        TABLE_NAME: data.table.tableName,
        CONTENT_BUCKET: data.content.bucketName,
        FILES_BUCKET: data.files.bucketName,
        FILE_MAX_BYTES: String(config.fileMaxBytes ?? 512 * 1024 ** 2),
        FILE_PROJECT_QUOTA_BYTES: String(config.fileProjectQuotaBytes ?? 20 * 1024 ** 3),
        OAUTH_TABLE: data.oauth.tableName,
        PUBLIC_ORIGIN: `https://${config.domain}`,
        COGNITO_ISSUER: issuer,
        COGNITO_POOL_ID: poolId.valueAsString,
        MCP_COGNITO_CLIENT_ID: config.mcpCognitoClientId,
        AUTH_DOMAIN: config.authDomain,
        MCP_CLIENT_METADATA_URLS: JSON.stringify(config.mcpClientMetadataUrls),
      },
    });
    data.table.grantReadWriteData(mcp);
    data.content.grantRead(mcp);
    data.content.grantPut(mcp);
    data.files.grantRead(mcp, "staging/*");
    data.files.grantPut(mcp, "staging/*");
    data.files.grantRead(mcp, "objects/*");
    data.files.grantPut(mcp, "objects/*");
    mcp.addToRolePolicy(new iam.PolicyStatement({actions:["s3:DeleteObject"],resources:[data.files.arnForObjects("objects/*")]}));
    data.oauth.grantReadWriteData(mcp);
    mcp.addToRolePolicy(
      new iam.PolicyStatement({
        actions: [
          "cognito-idp:AdminGetUser",
          "cognito-idp:AdminListGroupsForUser",
          "cognito-idp:ListUsers",
          "cognito-idp:GetGroup",
          "cognito-idp:ListUsersInGroup",
        ],
        resources: [
          `arn:aws:cognito-idp:${config.region}:${config.account}:userpool/${poolId.valueAsString}`,
        ],
      }),
    );
    const fileGc = new lambda.Function(this,"FileGarbageCollector",{
      runtime:lambda.Runtime.NODEJS_24_X,
      architecture:lambda.Architecture.ARM_64,
      handler:"index.handler",
      code:lambda.Code.fromAsset("dist/file-gc"),
      timeout:Duration.seconds(60),
      memorySize:256,
      reservedConcurrentExecutions:1,
      logGroup:new logs.LogGroup(this,"FileGarbageCollectorLogs",{retention:logs.RetentionDays.ONE_MONTH,removalPolicy:RemovalPolicy.RETAIN}),
      environment:{TABLE_NAME:data.table.tableName,FILES_BUCKET:data.files.bucketName},
    });
    fileGc.addToRolePolicy(new iam.PolicyStatement({
      actions:["dynamodb:GetItem","dynamodb:Query","dynamodb:PutItem","dynamodb:DeleteItem","dynamodb:ConditionCheckItem"],
      resources:[data.table.tableArn],
      conditions:{"ForAllValues:StringLike":{"dynamodb:LeadingKeys":["FILEGC","PROJECT#*"]}},
    }));
    fileGc.addToRolePolicy(new iam.PolicyStatement({actions:["s3:DeleteObject"],resources:[data.files.arnForObjects("objects/*")]}));
    // Reuse the exact deployment-authorized minute rule. The dedicated worker
    // gates its own work to 15-minute intervals; the existing target is unchanged.
    integrationSchedule.addTarget(new eventTargets.LambdaFunction(fileGc,{retryAttempts:0,maxEventAge:Duration.minutes(1)}));
    fn.addEnvironment("OAUTH_TABLE",data.oauth.tableName);
    fn.addToRolePolicy(new iam.PolicyStatement({
      actions:["dynamodb:GetItem"],resources:[data.oauth.tableArn],
      conditions:{"ForAllValues:StringLike":{"dynamodb:LeadingKeys":["OAUTH#ACCESS#*","OAUTH#GRANT#*"]}}
    }));
    const mcpIntegration = new HttpLambdaIntegration("McpService", mcp);
    const mcpRoutes = [
      "/mcp",
      "/oauth/{proxy+}",
      "/.well-known/{proxy+}",
    ].flatMap((path) =>
      api.addRoutes({
        path,
        methods: [apigw.HttpMethod.ANY],
        integration: path === "/mcp" ? integration : mcpIntegration,
      }),
    );
    const accessLogs = new logs.LogGroup(this, "AccessLogs", {
      retention: logs.RetentionDays.ONE_MONTH,
      removalPolicy: RemovalPolicy.RETAIN,
    });
    const stage = api.defaultStage!.node.defaultChild as apigw.CfnStage;
    stage.accessLogSettings = {
      destinationArn: accessLogs.logGroupArn,
      format: JSON.stringify({
        requestId: "$context.requestId",
        routeKey: "$context.routeKey",
        status: "$context.status",
        integrationError: "$context.integrationErrorMessage",
        errorResponseType: "$context.error.responseType",
        integrationStatus: "$context.integration.integrationStatus",
        backendStatus: "$context.integration.status",
      }),
    };
    stage.defaultRouteSettings = {
      throttlingBurstLimit: 50,
      throttlingRateLimit: 25,
    };
    // API Gateway must have the routes before the stage can configure them.
    stage.node.addDependency(...mcpRoutes);
    // This map is raw CloudFormation JSON, unlike defaultRouteSettings above.
    stage.routeSettings = {
      "ANY /oauth/{proxy+}": {
        ThrottlingBurstLimit: 10,
        ThrottlingRateLimit: 5,
      },
    };
    new cloudwatch.Alarm(this, "ApiErrors", {
      metric: api.metricServerError({ period: Duration.minutes(5) }),
      threshold: 5,
      evaluationPeriods: 1,
      treatMissingData: cloudwatch.TreatMissingData.NOT_BREACHING,
      alarmDescription:
        "dnt API server errors; configure notification actions for operations",
    });
    const web = new s3.Bucket(this, "Web", {
      blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL,
      enforceSSL: true,
      encryption: s3.BucketEncryption.S3_MANAGED,
      removalPolicy: RemovalPolicy.RETAIN,
    });
    const routing = new cloudfront.Function(this, "SpaRouting", {
      code: cloudfront.FunctionCode.fromInline(
        "function handler(event) { var r = event.request; if (r.uri === '/auth/callback' || /^\\/t\\/[^/]+$/.test(r.uri) || /^\\/d\\/[^/]+$/.test(r.uri) || /^\\/f\\/[^/]+\\/[^/]+\\/[^/]+$/.test(r.uri)) r.uri = '/index.html'; return r; }",
      ),
    });
    const security = new cloudfront.ResponseHeadersPolicy(
      this,
      "SecurityHeaders",
      {
        securityHeadersBehavior: {
          contentTypeOptions: { override: true },
          frameOptions: {
            frameOption: cloudfront.HeadersFrameOption.DENY,
            override: true,
          },
          referrerPolicy: {
            referrerPolicy: cloudfront.HeadersReferrerPolicy.NO_REFERRER,
            // The OAuth consent page supplies strict-origin for native form POSTs.
            override: false,
          },
          strictTransportSecurity: {
            accessControlMaxAge: Duration.days(365),
            includeSubdomains: true,
            override: true,
          },
          contentSecurityPolicy: {
            contentSecurityPolicy: webContentSecurityPolicy(config.authDomain, `https://${data.files.bucketName}.s3.${config.region}.amazonaws.com`),
            // Consent permits its validated OAuth callback as a form redirect.
            override: false,
          },
        },
      },
    );
    const distribution = new cloudfront.Distribution(this, "Distribution", {
      defaultRootObject: "index.html",
      domainNames: [config.domain],
      certificate: acm.Certificate.fromCertificateArn(
        this,
        "Certificate",
        certArn.valueAsString,
      ),
      minimumProtocolVersion: cloudfront.SecurityPolicyProtocol.TLS_V1_2_2021,
      priceClass: cloudfront.PriceClass.PRICE_CLASS_100,
      defaultBehavior: {
        origin: origins.S3BucketOrigin.withOriginAccessControl(web),
        viewerProtocolPolicy: cloudfront.ViewerProtocolPolicy.REDIRECT_TO_HTTPS,
        cachePolicy: cloudfront.CachePolicy.CACHING_OPTIMIZED,
        responseHeadersPolicy: security,
        functionAssociations: [
          {
            function: routing,
            eventType: cloudfront.FunctionEventType.VIEWER_REQUEST,
          },
        ],
      },
      additionalBehaviors: {
        "/api/*": {
          origin: new origins.HttpOrigin(
            `${api.apiId}.execute-api.${config.region}.amazonaws.com`,
          ),
          viewerProtocolPolicy: cloudfront.ViewerProtocolPolicy.HTTPS_ONLY,
          allowedMethods: cloudfront.AllowedMethods.ALLOW_ALL,
          cachePolicy: cloudfront.CachePolicy.CACHING_DISABLED,
          originRequestPolicy:
            cloudfront.OriginRequestPolicy.ALL_VIEWER_EXCEPT_HOST_HEADER,
          responseHeadersPolicy: security,
        },
        "/config.json": {
          origin: origins.S3BucketOrigin.withOriginAccessControl(web),
          viewerProtocolPolicy: cloudfront.ViewerProtocolPolicy.HTTPS_ONLY,
          cachePolicy: cloudfront.CachePolicy.CACHING_DISABLED,
          responseHeadersPolicy: security,
        },
        ...Object.fromEntries(
          ["/mcp", "/oauth/*", "/.well-known/*"].map((path) => [
            path,
            {
              origin: new origins.HttpOrigin(
                `${api.apiId}.execute-api.${config.region}.amazonaws.com`,
              ),
              viewerProtocolPolicy: cloudfront.ViewerProtocolPolicy.HTTPS_ONLY,
              allowedMethods: cloudfront.AllowedMethods.ALLOW_ALL,
              cachePolicy: cloudfront.CachePolicy.CACHING_DISABLED,
              originRequestPolicy:
                cloudfront.OriginRequestPolicy.ALL_VIEWER_EXCEPT_HOST_HEADER,
              responseHeadersPolicy: security,
            },
          ]),
        ),
      },
    });
    const deploymentLogs = new logs.LogGroup(this, "DeploymentLogs", {
      retention: logs.RetentionDays.ONE_MONTH,
      removalPolicy: RemovalPolicy.RETAIN,
    });
    new deployment.BucketDeployment(this, "WebDeployment", {
      logGroup: deploymentLogs,
      destinationBucket: web,
      sources: [
        deployment.Source.asset("dist/web"),
        deployment.Source.jsonData("config.json", {
          clientId: clientId.valueAsString,
          authDomain: config.authDomain,
        }),
      ],
      distribution,
      distributionPaths: ["/*"],
      prune: false,
      memoryLimit: 256,
      cacheControl: [deployment.CacheControl.noCache()],
    });
    // LayerVersion's generated physical name omits the stack prefix. Keep CDK's
    // deployment helper within the same namespace as the execution policy.
    Aspects.of(this).add({
      visit: (resource) => {
        if (resource instanceof lambda.CfnLayerVersion)
          resource.layerName = `${this.stackName}-${this.getLogicalId(resource)}`;
      },
    });
    const zone = route53.HostedZone.fromHostedZoneAttributes(this, "Zone", {
      hostedZoneId: config.hostedZoneId,
      zoneName: config.zoneName,
    });
    for (const type of ["A", "AAAA"] as const) {
      const Props = {
        zone,
        recordName: config.domain,
        target: route53.RecordTarget.fromAlias(
          new targets.CloudFrontTarget(distribution),
        ),
      };
      if (type === "A") new route53.ARecord(this, "AliasA", Props);
      else new route53.AaaaRecord(this, "AliasAAAA", Props);
    }
    new CfnOutput(this, "Url", { value: `https://${config.domain}` });
    new CfnOutput(this, "McpUrl", { value: `https://${config.domain}/mcp` });
    new CfnOutput(this, "AgentApi", { value: `${api.apiEndpoint}/agent/v1` });
    new CfnOutput(this, "AgentInvokeArn", {
      value: `arn:aws:execute-api:${config.region}:${config.account}:${api.apiId}/*/*/agent/v1/*`,
    });
  }
}
