import {
  createCipheriv, createDecipheriv, createPrivateKey, createPublicKey,
  constants, privateDecrypt, publicEncrypt, randomBytes,
} from "node:crypto";

import {GITHUB_OPERATIONS,validateGithubRequest,authorizeGithubRequest,validateGithubResult} from "./github-schema.mjs";

import {validateSocialArgs,validateSocialResult} from "./social-schema.mjs";

export const VERSION = 1;
export const MAX_LIFETIME_MS = 25_000;
const MAX_ENVELOPE_BYTES = 100_000;
const SKEW_MS = 2_000;
const PROJECT = /^[A-Z][A-Z0-9]{1,9}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const REQUEST_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const BOT_PRINCIPAL = /^(?:oauth-[a-f0-9]{64}|iam:arn:aws:iam::\d{12}:role\/[^\s#]+)$/;
const HUMAN_PRINCIPAL = /^cognito:[^\s#]+$/;
const NAME = /^[A-Za-z][A-Za-z0-9_.-]{0,63}$/;
const ID = /^\d{1,32}$/;
export const OPERATIONS = Object.freeze(["social.account","provision","metadata","put","get","soft_delete","hard_delete_ready","hard_delete","use",...GITHUB_OPERATIONS]);
export const TOOL_OPERATIONS = Object.freeze(["instagram.read_metrics","instagram.publish","instagram.comment","instagram.publish_reel","facebook.publish_reel"]);
export const ERROR_CODES = Object.freeze(["conflict","denied","invalid_request","not_found","unavailable","timeout","indeterminate","operation_disabled","not_provisioned"]);

export class VaultBridgeError extends Error {
  constructor(code) {
    if (!ERROR_CODES.includes(code)) code = "unavailable";
    super(code);
    this.name = "VaultBridgeError";
    this.code = code;
  }
  toJSON() { return {code: this.code}; }
}
export function fail(code = "invalid_request") { throw new VaultBridgeError(code); }
export function normalizedError(error) {
  return error instanceof VaultBridgeError ? error.code : "unavailable";
}
export function exact(value, required, optional = []) {
  if (!value || typeof value !== "object" || Array.isArray(value)
      || ![Object.prototype, null].includes(Object.getPrototypeOf(value))) fail();
  for (const key of required) if (!Object.hasOwn(value,key)) fail();
  for (const key of Object.keys(value)) if (!required.includes(key) && !optional.includes(key)) fail();
  return value;
}
function string(value, max, re) {
  if (typeof value !== "string" || value.length > max || !value.length || (re && !re.test(value))) fail();
}
function int(value,min,max=Number.MAX_SAFE_INTEGER) {
  if (!Number.isSafeInteger(value) || value < min || value > max) fail();
}
function bool(value) { if (typeof value !== "boolean") fail(); }
export function projectSlug(value) { string(value,10,PROJECT); return value; }
export function secretId(value) { string(value,36,UUID); return value; }
export function requestId(value) { string(value,36,REQUEST_ID); return value; }
export function validateFields(value) {
  exact(value,[],Object.keys(value ?? {}));
  const keys=Object.keys(value);
  if (!keys.length || keys.length>32) fail();
  let bytes=0;
  for (const key of keys) {
    if (!NAME.test(key) || ["__proto__","prototype","constructor"].includes(key)) fail();
    if (typeof value[key] !== "string") fail();
    bytes+=Buffer.byteLength(key)+Buffer.byteLength(value[key]);
    if (Buffer.byteLength(value[key])>8_192 || bytes>16_384) fail();
  }
  return value;
}
function validateActor(actor, project) {
  exact(actor, ["principal","kind","role","project"]);
  if (actor.project!==project || !["Admin","Maintainer","User"].includes(actor.role)) fail();
  if (actor.kind==="user") string(actor.principal,300,HUMAN_PRINCIPAL);
  else if (actor.kind==="bot") string(actor.principal,300,BOT_PRINCIPAL);
  else fail();
}
function validateGrant(grant) {
  exact(grant,["read","write","use","modelReadable","allowedOperations"]);
  for (const key of ["read","write","use","modelReadable"]) bool(grant[key]);
  if (!Array.isArray(grant.allowedOperations) || grant.allowedOperations.length > TOOL_OPERATIONS.length ||
      new Set(grant.allowedOperations).size !== grant.allowedOperations.length ||
      grant.allowedOperations.some(x => !TOOL_OPERATIONS.includes(x))) fail();
  if (grant.modelReadable&&!grant.read || grant.allowedOperations.length&&!grant.use) fail();
}
function text(value,max) {
  string(value,max);
  if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u.test(value)) fail();
}
export function validateUseArgs(args) {
  exact(args,["operation","parameters"]);
  if (!TOOL_OPERATIONS.includes(args.operation)) fail();
  const p=args.parameters;
  if (args.operation==="instagram.read_metrics") {
    exact(p,["mediaId"]); string(p.mediaId,32,ID);
  } else if (args.operation==="instagram.publish") {
    if(Object.hasOwn(p??{},"publicationId")){exact(p,["publicationId"]);requestId(p.publicationId);return args;}
    exact(p,["imageUrl","caption"]);
    string(p.imageUrl,2048); text(p.caption,2200);
    let url;
    try { url=new URL(p.imageUrl); } catch { fail(); }
    // Synthetic adapter never fetches a URL. Production adapter must also
    // enforce exact allowlisted media origin/path, no redirects.
    if(url.protocol!=="https:" || url.username || url.password || url.hash) fail();
  } else if (["instagram.publish_reel","facebook.publish_reel"].includes(args.operation)) {
    exact(p,["fileId","versionId","caption","source"]);
    secretId(p.fileId);secretId(p.versionId);text(p.caption,2200);
    exact(p.source,["size","sha256","downloadUrl","expiresAt"]);
    int(p.source.size,24,512*1024*1024);
    string(p.source.sha256,64,/^[0-9a-f]{64}$/);
    string(p.source.downloadUrl,8192);string(p.source.expiresAt,35);
    let u;try{u=new URL(p.source.downloadUrl);}catch{fail();}
    if(u.protocol!=="https:"||u.username||u.password||u.port||u.hash||!(/^[a-z0-9][a-z0-9.-]*\.s3(?:[.-][a-z0-9-]+)?\.amazonaws\.com$/).test(u.hostname))fail();
  } else {
    exact(p,["commentId","message"]); string(p.commentId,32,ID); text(p.message,2200);
  }
  return args;
}
export function validateRequest(req) {
  exact(req,["requestId","operation","project","actor"],["secretId","fields","expectedVersion","grant","args","repositoryGrant"]);
  requestId(req.requestId); projectSlug(req.project);
  if(!OPERATIONS.includes(req.operation)) fail();
  validateActor(req.actor,req.project);
  if(GITHUB_OPERATIONS.includes(req.operation)) return validateGithubRequest(req);
  if(Object.hasOwn(req,"repositoryGrant"))fail();
  if(req.actor.kind==="bot") validateGrant(req.grant);
  else if(Object.hasOwn(req,"grant")) fail();
  const operation=req.operation;
  if(operation==="provision") {
    if(["secretId","fields","expectedVersion","args"].some(k=>Object.hasOwn(req,k))) fail();
  } else {
    secretId(req.secretId);
    if(operation==="social.account"){
      exact(req,["requestId","operation","project","actor","secretId","args"]);
      if(req.actor.kind!=="user" || req.actor.role!=="Admin")fail("denied");
      validateSocialArgs(req.args,exact,fail);
    } else if(operation==="put") {
      validateFields(req.fields); int(req.expectedVersion,0);
      if(Object.hasOwn(req,"args")) fail();
    } else if(operation==="soft_delete") {
      int(req.expectedVersion,1);
      if(Object.hasOwn(req,"fields")||Object.hasOwn(req,"args")) fail();
    } else if(operation==="use") {
      validateUseArgs(req.args);
      if(Object.hasOwn(req,"expectedVersion")||Object.hasOwn(req,"fields")) fail();
    } else {
      if(["fields","expectedVersion","args"].some(k=>Object.hasOwn(req,k))) fail();
    }
  }
  return req;
}
export function authorizeRequest(req) {
  validateRequest(req);
  if(GITHUB_OPERATIONS.includes(req.operation))return authorizeGithubRequest(req);
  if(req.actor.kind==="user") {
    if(req.actor.role!=="Admin" || req.operation==="use") fail("denied");
    return req;
  }
  const g=req.grant;
  // A bot's DNT role is never implicitly a secret admin capability.
  if(["provision","soft_delete","hard_delete_ready","hard_delete"].includes(req.operation)) fail("denied");
  if(req.operation==="metadata" && (g.read||g.write||g.use)) return req;
  if(req.operation==="put"&&g.write) return req;
  if(req.operation==="get"&&g.read&&g.modelReadable) return req;
  if(req.operation==="use"&&g.use&&g.allowedOperations.includes(req.args.operation)) return req;
  fail("denied");
}
export function validateResult(req,value) {
  if(req.operation==="social.account")return validateSocialResult(value,exact,fail);
  if(GITHUB_OPERATIONS.includes(req.operation))return validateGithubResult(req,value);
  if(["provision","hard_delete_ready","hard_delete"].includes(req.operation)) {
    exact(value,["ok"]); if(value.ok!==true) fail("unavailable");
  } else if(req.operation==="metadata"||req.operation==="put"||req.operation==="soft_delete"){
    exact(value,["version","deleted"]); int(value.version,req.operation==="metadata"?0:1); bool(value.deleted);
    if(req.operation==="put"&&value.deleted || req.operation==="soft_delete"&&!value.deleted || value.version===0&&value.deleted) fail("unavailable");
  } else if(req.operation==="get"){
    exact(value,["version","fields"]); int(value.version,1); validateFields(value.fields);
  } else if(req.operation==="use") {
    exact(value,["result"]);
    const inner=value.result;
    if(req.args.operation==="instagram.read_metrics") {
      exact(inner,["metrics"]); exact(inner.metrics,["likes","comments","reach"]);
      for(const key of ["likes","comments","reach"]) int(inner.metrics[key],0);
    } else if(req.args.operation==="instagram.publish"){
      if(Object.hasOwn(inner??{},"publicationId")){exact(inner,["publicationId","status"]);requestId(inner.publicationId);if(inner.status!=="pending"||inner.publicationId!==(req.args.parameters.publicationId??req.requestId))fail();}
      else{exact(inner,["mediaId"]); string(inner.mediaId,32,ID);}
    } else if (["instagram.publish_reel","facebook.publish_reel"].includes(req.args.operation)) {
      requestId(inner?.publicationId);
      if(["pending","failed","reconcile_required"].includes(inner.status))exact(inner,["publicationId","status"]);
      else if(inner.status==="published"){
        exact(inner,["publicationId","status","mediaId","permalink"]);string(inner.mediaId,32,ID);
        string(inner.permalink,500);
        let u;try{u=new URL(inner.permalink);}catch{fail();}
        const insta=req.args.operation==="instagram.publish_reel";
        if(u.protocol!=="https:"||u.username||u.password||u.port||u.search||u.hash||
          (insta?(!["www.instagram.com","instagram.com"].includes(u.hostname)||!/^\/(?:reel|p)\/[A-Za-z0-9_-]+\/?$/.test(u.pathname)):
          (!["www.facebook.com","facebook.com"].includes(u.hostname)||!new RegExp("^/(?:reel/|[A-Za-z0-9._-]+/videos/)"+inner.mediaId+"/?$").test(u.pathname))))fail();
      } else fail();
    } else {
      exact(inner,["commentId"]); string(inner.commentId,32,ID);
    }
  } else fail("unavailable");
  return value;
}
function b64(value) { return value.toString("base64url"); }
function from64(value,min,max=min) {
  if(typeof value!=="string" || value.length>Math.ceil(max*4/3)+2 || !/^[A-Za-z0-9_-]+$/.test(value)) fail();
  const result=Buffer.from(value,"base64url");
  if(result.length<min||result.length>max||b64(result)!==value) fail();
  return result;
}
function keyObject(value, type) {
  let key;
  try { key = type==="private" ? createPrivateKey(value) : createPublicKey(value); }
  catch { fail("unavailable"); }
  if(key.asymmetricKeyType!=="rsa"||key.asymmetricKeyDetails.modulusLength<2048||key.asymmetricKeyDetails.modulusLength>4096) fail("unavailable");
  return key;
}
function aad(id,direction) { return Buffer.from(`dnt-vault/${VERSION}/${id}/${direction}`); }
function encrypt(key,id,direction,data) {
  if(!Buffer.isBuffer(key)||key.length!==32) fail("unavailable");
  const nonce=randomBytes(12);
  const cipher=createCipheriv("aes-256-gcm",key,nonce);
  cipher.setAAD(aad(id,direction));
  const plain=Buffer.from(JSON.stringify(data));
  try {
    const ciphertext=Buffer.concat([cipher.update(plain),cipher.final()]);
    return {version:VERSION,requestId:id,nonce:b64(nonce),ciphertext:b64(ciphertext),tag:b64(cipher.getAuthTag())};
  } finally { plain.fill(0); }
}
function decrypt(key,envelope,direction) {
  try {
    const decipher=createDecipheriv("aes-256-gcm",key,from64(envelope.nonce,12));
    decipher.setAAD(aad(envelope.requestId,direction));
    decipher.setAuthTag(from64(envelope.tag,16));
    const plaintext=Buffer.concat([decipher.update(from64(envelope.ciphertext,2,MAX_ENVELOPE_BYTES)),decipher.final()]);
    try {return JSON.parse(plaintext.toString("utf8"));} finally {plaintext.fill(0);}
  } catch { fail(); }
}
function parseEnvelope(raw,request) {
  let e;
  try { if(typeof raw!=="string"||Buffer.byteLength(raw)>MAX_ENVELOPE_BYTES*2) fail(); e=JSON.parse(raw); }
  catch { fail(); }
  exact(e,["version","requestId","nonce","ciphertext","tag",...(request?["wrappedKey"]:[])]);
  if(e.version!==VERSION) fail();
  requestId(e.requestId);
  return e;
}
export function sealRequest(req,publicPem,{now=Date.now(),lifetimeMs=MAX_LIFETIME_MS}={}) {
  authorizeRequest(req);
  int(now,0); int(lifetimeMs,1,MAX_LIFETIME_MS);
  const key=randomBytes(32),responseKey=randomBytes(32);
  try {
    const wrapped=publicEncrypt({key:keyObject(publicPem,"public"),padding:constants.RSA_PKCS1_OAEP_PADDING,oaepHash:"sha256"},key);
    const expiresAt=now+lifetimeMs;
    const envelope=encrypt(key,req.requestId,"request",{request:req,responseKey:b64(responseKey),issuedAt:now,expiresAt});
    return {body:JSON.stringify({...envelope,wrappedKey:b64(wrapped)}),responseKey,expiresAt};
  } catch(error) {responseKey.fill(0); throw error instanceof VaultBridgeError?error:new VaultBridgeError("unavailable");}
  finally {key.fill(0);}
}
export function openRequest(body,privatePem,{now=Date.now(),sentTimestamp}={}) {
  const e=parseEnvelope(body,true);
  let key;
  let p;
  try {
    const priv=keyObject(privatePem,"private");
    key=privateDecrypt({key:priv,padding:constants.RSA_PKCS1_OAEP_PADDING,oaepHash:"sha256"},from64(e.wrappedKey,priv.asymmetricKeyDetails.modulusLength/8));
    if(key.length!==32) fail();
    p=decrypt(key,e,"request");
  } catch { fail(); }
  finally {key?.fill(0);}
  exact(p,["request","responseKey","issuedAt","expiresAt"]);
  int(p.issuedAt,0); int(p.expiresAt,p.issuedAt+1);
  if(p.expiresAt-p.issuedAt>MAX_LIFETIME_MS || p.issuedAt>now+SKEW_MS || p.expiresAt<=now) fail("timeout");
  if(sentTimestamp!==undefined && (!Number.isSafeInteger(sentTimestamp) || sentTimestamp<p.issuedAt-SKEW_MS || sentTimestamp>now+SKEW_MS || sentTimestamp>=p.expiresAt)) fail("timeout");
  validateRequest(p.request);
  if(p.request.requestId!==e.requestId) fail();
  const responseKey=from64(p.responseKey,32);
  return {request:p.request,responseKey,expiresAt:p.expiresAt,issuedAt:p.issuedAt};
}
export function sealResponse(id,key,result){requestId(id);return JSON.stringify(encrypt(key,id,"response",result));}
export function openResponse(id,key,body) {
  requestId(id); const e=parseEnvelope(body,false);
  if(e.requestId!==id) fail();
  const value=decrypt(key,e,"response");
  if(value?.ok===true) exact(value,["ok","value"]);
  else if(value?.ok===false){exact(value,["ok","code"]);if(!ERROR_CODES.includes(value.code))fail();}
  else fail();
  return value;
}
