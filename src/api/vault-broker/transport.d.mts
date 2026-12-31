export type BridgeErrorCode = "conflict"|"denied"|"invalid_request"|"not_found"|"unavailable"|"timeout"|"indeterminate"|"operation_disabled"|"not_provisioned";
export class VaultBridgeError extends Error { readonly code: BridgeErrorCode; constructor(code: BridgeErrorCode); }
export type UseArgs =
 | {operation:"instagram.read_metrics";parameters:{mediaId:string}}
 | {operation:"instagram.publish";parameters:{imageUrl:string;caption:string}|{publicationId:string}}
 | {operation:"instagram.comment";parameters:{commentId:string;message:string}}
 | {operation:"instagram.publish_reel"|"facebook.publish_reel";parameters:{fileId:string;versionId:string;caption:string;source:{size:number;sha256:string;downloadUrl:string;expiresAt:string}}};
export type Grant = {read:boolean;write:boolean;use:boolean;modelReadable:boolean;allowedOperations:UseArgs["operation"][]};
export type Actor = {principal:string;kind:"user"|"bot";role:"Admin"|"Maintainer"|"User";project:string};
export type GithubUseArgs =
 | {repoId:string;repositoryId:string;operation:"github.read";parameters:{path:string;ref:string}}
 | {repoId:string;repositoryId:string;operation:"github.publish";parameters:{head:string;base:string;title:string;body:string}}
 | {repoId:string;repositoryId:string;operation:"github.merge";parameters:{number:number;expectedHeadSha:string}};
export type RepositoryGrant = {repoId:string;repositoryId:string;read:boolean;publish:boolean;merge:boolean;mergeBases?:string[]};
export type Request = {requestId:string;project:string;actor:Actor;grant?:Grant} & (
 | {operation:"social.account";secretId:string;args:import("../../shared/social-account.js").SocialAction}
 | {operation:"provision"}
 | {operation:"metadata"|"get"|"hard_delete_ready"|"hard_delete";secretId:string}
 | {operation:"put";secretId:string;fields:Record<string,string>;expectedVersion:number}
 | {operation:"soft_delete";secretId:string;expectedVersion:number}
 | {operation:"use";secretId:string;args:UseArgs}
 | {operation:"github.convert_manifest";expectedVersion:0;args:{repoId:string;manifestCode:string}}
 | {operation:"github.verify_installation";expectedVersion:number;args:{repoId:string;appId:string;installationId:string;repository:string;expectedRepositoryId?:string;userAuthorizationCode:string;codeVerifier:string;redirectUri:string}}
 | {operation:"github.repository_use";args:GithubUseArgs;repositoryGrant:RepositoryGrant}
);
export type Result =
 | import("../../shared/social-account.js").SocialState
 | {ok:true}
 | {appId:string;appSlug:string;clientId:string;version:number}
 | {appId:string;installationId:string;repositoryId:string;repository:string;permissions:{contents:"read"|"write";pullRequests:"read"|"write"};version:number;authorizedGithubUserId:string}
 | {sha:string;contentBase64:string}
 | {number:number;headSha:string}
 | {sha:string;merged:true}
 | {version:number;deleted:boolean}
 | {version:number;fields:Record<string,string>}
 | {result:{metrics:{likes:number;comments:number;reach:number}}|{mediaId:string}|{publicationId:string;status:"pending"}|{commentId:string}|{publicationId:string;status:"pending"|"failed"|"reconcile_required"}|{publicationId:string;status:"published";mediaId:string;permalink:string}};
export class VaultBridgeTransport {
 constructor(options:{queueUrl:string;tableName:string;publicKeyPem:string|Buffer;sqs:{send:(command:any,options?:any)=>Promise<any>};ddb:{send:(command:any,options?:any)=>Promise<any>};commands:{SendMessageCommand:new(input:any)=>any;GetItemCommand:new(input:any)=>any};timeoutMs?:number;pollMs?:number;now?:()=>number;sleep?:(ms:number)=>Promise<void>});
 request(req:Request):Promise<Result>;
}
