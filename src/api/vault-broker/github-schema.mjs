// Strict broker-only GitHub request/result schema; no arbitrary URL or token.
import {exact,fail,secretId} from "./protocol.mjs";
export const GITHUB_OPERATIONS=Object.freeze(["github.convert_manifest","github.verify_installation","github.repository_use"]);
export const GITHUB_OAUTH_REDIRECT="https://dnt.ejtbrown.com/?dnt_github=oauth";
export const GH_USE=Object.freeze(["github.read","github.publish","github.merge"]);
export function ghId(x){if(typeof x!=="string"||!(/^[1-9][0-9]{0,15}$/).test(x)||!Number.isSafeInteger(Number(x)))fail();return x;}
export function ghRepository(x){if(typeof x!=="string"||!(/^[A-Za-z0-9][A-Za-z0-9-]{0,38}\/[A-Za-z0-9._-]{1,100}$/).test(x)||x.endsWith("/.")||x.endsWith("/.."))fail();return x;}
export function ghSha(x){if(typeof x!=="string"||!(/^[a-f0-9]{40}$/).test(x))fail();return x;}
function text(x,n){if(typeof x!=="string"||x.length>n||!x.length||/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u.test(x))fail();return x;}
function ref(x){if(typeof x!=="string"||x.length>200||!(/^[A-Za-z0-9][A-Za-z0-9._/-]*$/).test(x)||x.includes("..")||x.includes("//")||x.endsWith("/")||x.endsWith(".")||x.split("/").some(p=>p.startsWith(".")||p.endsWith(".lock")))fail();}
function path(x){text(x,512);if(x.includes("\\")||x.split("/").some(p=>!p||p==="."||p===".."||p.toLowerCase()===".git"))fail();}
function integer(x,min){if(!Number.isSafeInteger(x)||x<min)fail();}
function bool(x){if(typeof x!=="boolean")fail();}
export function validateGithubRequest(req){
 const a=req.args; if(Object.hasOwn(req,"grant")||Object.hasOwn(req,"secretId")||Object.hasOwn(req,"fields"))fail();
 if(req.operation==="github.convert_manifest"){
  exact(a,["repoId","manifestCode"]);secretId(a.repoId);
  if(typeof a.manifestCode!=="string"||!(/^[A-Za-z0-9_-]{8,256}$/).test(a.manifestCode)||req.expectedVersion!==0||Object.hasOwn(req,"repositoryGrant"))fail();
 } else if(req.operation==="github.verify_installation"){
  exact(a,["repoId","appId","installationId","repository","userAuthorizationCode","codeVerifier","redirectUri"],["expectedRepositoryId"]);secretId(a.repoId);ghId(a.appId);ghId(a.installationId);ghRepository(a.repository);if(a.expectedRepositoryId!==undefined)ghId(a.expectedRepositoryId);integer(req.expectedVersion,1);
  if(Object.hasOwn(req,"repositoryGrant")||typeof a.userAuthorizationCode!=="string"||!(/^[A-Za-z0-9_-]{8,256}$/).test(a.userAuthorizationCode)||typeof a.codeVerifier!=="string"||!(/^[A-Za-z0-9._~-]{43,128}$/).test(a.codeVerifier)||a.redirectUri!==GITHUB_OAUTH_REDIRECT)fail();
 } else {
  exact(a,["repoId","repositoryId","operation","parameters"]);secretId(a.repoId);ghId(a.repositoryId);
  if(Object.hasOwn(req,"expectedVersion")||!GH_USE.includes(a.operation))fail();
  const g=req.repositoryGrant;exact(g,["repoId","repositoryId","read","publish","merge"],["mergeBases"]);
  secretId(g.repoId);ghId(g.repositoryId);for(const k of ["read","publish","merge"])bool(g[k]);
  if(Object.hasOwn(g,"mergeBases")){if(!Array.isArray(g.mergeBases)||g.mergeBases.length>20||new Set(g.mergeBases).size!==g.mergeBases.length)fail();for(const base of g.mergeBases)ref(base);}
  if(g.repoId!==a.repoId||g.repositoryId!==a.repositoryId)fail("denied");
  const p=a.parameters;
  if(a.operation==="github.read"){exact(p,["path","ref"]);path(p.path);ref(p.ref);}
  else if(a.operation==="github.publish"){exact(p,["head","base","title","body"]);ref(p.head);ref(p.base);if(p.head===p.base)fail();text(p.title,256);if(p.body!=="")text(p.body,16000);}
  else{exact(p,["number","expectedHeadSha"]);integer(p.number,1);ghSha(p.expectedHeadSha);}
 }
 return req;
}
export function authorizeGithubRequest(req){
 validateGithubRequest(req);
 if(req.operation!=="github.repository_use"){if(req.actor.kind!=="user"||req.actor.role!=="Admin")fail("denied");}
 else if(req.actor.kind!=="bot"||!req.repositoryGrant[req.args.operation.slice(7)]||req.args.operation==="github.merge"&&!req.repositoryGrant.mergeBases?.length)fail("denied");
 return req;
}
export function validateGithubResult(req,v){
 if(req.operation==="github.convert_manifest"){exact(v,["appId","appSlug","clientId","version"]);if(typeof v.clientId!=="string"||!(/^[A-Za-z0-9_.-]{1,128}$/).test(v.clientId))fail();ghId(v.appId);if(typeof v.appSlug!=="string"||!(/^[a-z0-9-]{1,100}$/).test(v.appSlug))fail();integer(v.version,1);}
 else if(req.operation==="github.verify_installation"){exact(v,["appId","installationId","repositoryId","repository","permissions","version","authorizedGithubUserId"]);ghId(v.authorizedGithubUserId);ghId(v.appId);ghId(v.installationId);ghId(v.repositoryId);ghRepository(v.repository);exact(v.permissions,["contents","pullRequests"]);for(const k of ["contents","pullRequests"])if(!["read","write"].includes(v.permissions[k]))fail();integer(v.version,1);}
 else if(req.args.operation==="github.read"){exact(v,["sha","contentBase64"]);ghSha(v.sha);if(typeof v.contentBase64!=="string"||v.contentBase64.length>65536||Buffer.from(v.contentBase64,"base64").toString("base64")!==v.contentBase64)fail();}
 else if(req.args.operation==="github.publish"){exact(v,["number","headSha"]);integer(v.number,1);ghSha(v.headSha);}
 else{exact(v,["sha","merged"]);ghSha(v.sha);if(v.merged!==true)fail();}
 return v;
}
