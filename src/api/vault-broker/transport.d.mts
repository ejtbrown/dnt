export type BridgeErrorCode = "conflict"|"denied"|"invalid_request"|"not_found"|"unavailable"|"timeout"|"indeterminate"|"operation_disabled"|"not_provisioned";
export class VaultBridgeError extends Error { readonly code: BridgeErrorCode; constructor(code: BridgeErrorCode); }
export type UseArgs =
 | {operation:"instagram.read_metrics";parameters:{mediaId:string}}
 | {operation:"instagram.publish";parameters:{imageUrl:string;caption:string}}
 | {operation:"instagram.comment";parameters:{commentId:string;message:string}};
export type Grant = {read:boolean;write:boolean;use:boolean;modelReadable:boolean;allowedOperations:UseArgs["operation"][]};
export type Actor = {principal:string;kind:"user"|"bot";role:"Admin"|"Maintainer"|"User";project:string};
export type Request = {requestId:string;project:string;actor:Actor;grant?:Grant} & (
 | {operation:"provision"}
 | {operation:"metadata"|"get";secretId:string}
 | {operation:"put";secretId:string;fields:Record<string,string>;expectedVersion:number}
 | {operation:"soft_delete";secretId:string;expectedVersion:number}
 | {operation:"use";secretId:string;args:UseArgs}
);
export type Result =
 | {ok:true}
 | {version:number;deleted:boolean}
 | {version:number;fields:Record<string,string>}
 | {result:{metrics:{likes:number;comments:number;reach:number}}|{mediaId:string}|{commentId:string}};
export class VaultBridgeTransport {
 constructor(options:{queueUrl:string;tableName:string;publicKeyPem:string|Buffer;sqs:{send:(command:any,options?:any)=>Promise<any>};ddb:{send:(command:any,options?:any)=>Promise<any>};commands:{SendMessageCommand:new(input:any)=>any;GetItemCommand:new(input:any)=>any};timeoutMs?:number;pollMs?:number;now?:()=>number;sleep?:(ms:number)=>Promise<void>});
 request(req:Request):Promise<Result>;
}
