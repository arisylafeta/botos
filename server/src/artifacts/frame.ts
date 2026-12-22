/**
 * Dedicated signed HTTP frame route helpers & frozen `window.supabots` bridge injector.
 *
 * Widgets execute inside `<iframe sandbox="allow-scripts allow-modals">` from an opaque origin
 * served via `GET /api/artifacts/:id/frame/:version?sig=<hmac>&exp=<unix>&ch=<nonce>`.
 * Because opaque-origin iframes cannot rely on SameSite cookies, access is authenticated by a
 * short-lived HMAC-SHA256 signature (`exp <= 10 min`) bound to
 * `(artifactId, version, organizationId, actorId, ch, exp)` and re-checked against live DB ACLs.
 */
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";

export const MAX_FRAME_TTL_SECONDS = 10 * 60; // 10 minutes
export const DEFAULT_FRAME_TTL_SECONDS = 5 * 60; // 5 minutes
export const FRAME_NONCE_PATTERN = /^[A-Za-z0-9_-]{8,128}$/;

export const ARTIFACT_FRAME_CSP =
  "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob: https:; font-src data:; connect-src 'none'; frame-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'; sandbox allow-scripts allow-modals; frame-ancestors 'self'";

export const ARTIFACT_FRAME_HEADERS: Readonly<Record<string, string>> = {
  "Content-Type": "text/html; charset=utf-8",
  "Content-Security-Policy": ARTIFACT_FRAME_CSP,
  "X-Frame-Options": "SAMEORIGIN",
  "Referrer-Policy": "no-referrer",
  "X-Content-Type-Options": "nosniff",
  "Cache-Control": "no-store",
};

export type FrameSignatureInput = {
  artifactId: string;
  version: number;
  organizationId: string;
  actorId: string;
  channelNonce: string;
  exp: number;
};

export function generateFrameNonce(): string {
  return randomBytes(24).toString("base64url");
}

function frameSigningPayload(input: FrameSignatureInput): string {
  return [
    "artifact-frame-v1",
    input.artifactId,
    String(input.version),
    input.organizationId,
    input.actorId,
    input.channelNonce,
    String(input.exp),
  ].join("\0");
}

export function signArtifactFrame(
  input: FrameSignatureInput,
  secret: string,
): string {
  if (!secret) {
    throw new Error("Artifact frame signing secret is required.");
  }
  return createHmac("sha256", secret)
    .update(frameSigningPayload(input))
    .digest("hex");
}

export function verifyArtifactFrameSignature(
  input: FrameSignatureInput & { sig: string | undefined },
  secret: string,
  nowSeconds = Math.floor(Date.now() / 1000),
): { valid: true } | { valid: false; reason: string } {
  if (!secret) {
    return { valid: false, reason: "missing_secret" };
  }
  if (!input.sig || !/^[0-9a-f]{64}$/i.test(input.sig)) {
    return { valid: false, reason: "invalid_signature_format" };
  }
  if (!Number.isInteger(input.version) || input.version < 1) {
    return { valid: false, reason: "invalid_version" };
  }
  if (!FRAME_NONCE_PATTERN.test(input.channelNonce)) {
    return { valid: false, reason: "invalid_nonce" };
  }
  if (!Number.isInteger(input.exp)) {
    return { valid: false, reason: "invalid_expiry" };
  }
  if (input.exp <= nowSeconds) {
    return { valid: false, reason: "expired" };
  }
  if (input.exp > nowSeconds + MAX_FRAME_TTL_SECONDS + 5) {
    return { valid: false, reason: "expiry_too_far" };
  }
  if (!input.artifactId || !input.organizationId || !input.actorId) {
    return { valid: false, reason: "missing_binding" };
  }

  const given = Buffer.from(input.sig, "hex");
  const expected = Buffer.from(signArtifactFrame(input, secret), "hex");
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) {
    return { valid: false, reason: "signature_mismatch" };
  }
  return { valid: true };
}

export function mintSignedArtifactFrameUrl(input: {
  artifactId: string;
  version: number;
  organizationId: string;
  actorId: string;
  secret: string;
  channelNonce?: string;
  ttlSeconds?: number;
  nowSeconds?: number;
}): {
  url: string;
  nonce: string;
  expiresAt: string;
  exp: number;
  sig: string;
} {
  const nowSeconds = input.nowSeconds ?? Math.floor(Date.now() / 1000);
  const rawTtl = input.ttlSeconds ?? DEFAULT_FRAME_TTL_SECONDS;
  const ttlSeconds = Math.max(
    1,
    Math.min(MAX_FRAME_TTL_SECONDS, Math.floor(rawTtl)),
  );
  const exp = nowSeconds + ttlSeconds;
  const nonce = input.channelNonce ?? generateFrameNonce();
  if (!FRAME_NONCE_PATTERN.test(nonce)) {
    throw new Error("Invalid channel nonce.");
  }

  const sig = signArtifactFrame(
    {
      artifactId: input.artifactId,
      version: input.version,
      organizationId: input.organizationId,
      actorId: input.actorId,
      channelNonce: nonce,
      exp,
    },
    input.secret,
  );

  const params = new URLSearchParams({
    sig,
    exp: String(exp),
    ch: nonce,
    uid: input.actorId,
    org: input.organizationId,
  });

  const url = `/api/artifacts/${encodeURIComponent(input.artifactId)}/frame/${input.version}?${params.toString()}`;
  return {
    url,
    nonce,
    expiresAt: new Date(exp * 1000).toISOString(),
    exp,
    sig,
  };
}

function safeInlineJson(value: unknown): string {
  return JSON.stringify(value)
    .replace(/</g, "\\u003c")
    .replace(/>/g, "\\u003e")
    .replace(/&/g, "\\u0026")
    .replace(/\u2028/g, "\\u2028")
    .replace(/\u2029/g, "\\u2029");
}

/**
 * Builds the frozen `window.supabots` bridge `<script>` injected before any widget code executes.
 */
export function buildSupabotsBridgeScript(options: {
  artifactId: string;
  version: number;
  channelNonce: string;
}): string {
  const configJson = safeInlineJson({
    artifactId: options.artifactId,
    version: options.version,
    channel: options.channelNonce,
  });

  return `<script data-supabots-bridge="1">(function(){
"use strict";
var CFG=${configJson};
var CHANNEL=CFG.channel;
var pending=Object.create(null);
var stateListeners=new Set();
var dbListeners=new Map();
var currentState=Object.create(null);
var currentRevision=0;
var seq=0;
function nextId(prefix){seq+=1;return prefix+"-"+Date.now().toString(36)+"-"+seq.toString(36);}
function post(msg){try{window.parent.postMessage(Object.assign({channel:CHANNEL},msg),"*");}catch(_){}}
function rpc(type,payload){
  return new Promise(function(resolve,reject){
    var requestId=nextId("req");
    pending[requestId]={resolve:resolve,reject:reject};
    post(Object.assign({type:type,requestId:requestId},payload||{}));
  });
}
function reportError(err){
  post({type:"supabots.error",error:{
    message:String(err&&err.message?err.message:err||"Unknown error").slice(0,2000),
    line:typeof (err&&err.line)==="number"?err.line:null,
    col:typeof (err&&err.col)==="number"?err.col:null,
    source:err&&err.source?String(err.source).slice(0,256):null
  }});
}
window.addEventListener("error",function(ev){
  reportError({message:ev.message||"Script error",line:ev.lineno,col:ev.colno,source:ev.filename||"window.onerror"});
});
window.addEventListener("unhandledrejection",function(ev){
  var reason=ev.reason;
  reportError({message:reason&&reason.message?reason.message:String(reason||"Unhandled promise rejection"),source:"unhandledrejection"});
});
document.addEventListener("securitypolicyviolation",function(ev){
  reportError({message:"CSP violation: "+(ev.violatedDirective||ev.effectiveDirective||"policy")+(ev.blockedURI?" ("+ev.blockedURI+")":""),line:ev.lineNumber,col:ev.columnNumber,source:"csp"});
});
window.addEventListener("message",function(ev){
  if(ev.source!==window.parent)return;
  var data=ev.data;
  if(!data||typeof data!=="object"||data.channel!==CHANNEL)return;
  if(data.type==="supabots.rpc.result"&&typeof data.requestId==="string"){
    var entry=pending[data.requestId];
    if(!entry)return;
    delete pending[data.requestId];
    if(data.ok){entry.resolve(data.result);}else{var e=new Error(String(data.error||"Request failed"));if(data.code)e.code=data.code;if("current" in data)e.current=data.current;entry.reject(e);}
    return;
  }
  if(data.type==="supabots.state.update"){
    if(data.state&&typeof data.state==="object")currentState=data.state;
    if(typeof data.revision==="number")currentRevision=data.revision;
    stateListeners.forEach(function(fn){try{fn(currentState,currentRevision);}catch(err){reportError(err);}});
    return;
  }
  if(data.type==="supabots.db.event"&&typeof data.collection==="string"){
    var set=dbListeners.get(data.collection);
    if(set)set.forEach(function(fn){try{fn(data.event);}catch(err){reportError(err);}});
    var all=dbListeners.get("*");
    if(all)all.forEach(function(fn){try{fn(data.event);}catch(err){reportError(err);}});
  }
});
var stateApi=Object.freeze({
  get:function(){return rpc("supabots.state.get",{});},
  snapshot:function(){return {state:currentState,revision:currentRevision};},
  patch:function(patch,batchId){return rpc("supabots.state.patch",{patch:patch,batchId:batchId||nextId("batch")});},
  subscribe:function(fn){if(typeof fn!=="function")throw new TypeError("Listener must be a function");stateListeners.add(fn);return function(){stateListeners.delete(fn);};}
});
var dbApi=Object.freeze({
  defineCollection:function(name,label,schema){return rpc("supabots.db.defineCollection",{name:name,label:label,schema:schema||{}});},
  list:function(collection,options){return rpc("supabots.db.list",{collection:collection,options:options||{}});},
  insert:function(collection,data){return rpc("supabots.db.insert",{collection:collection,data:data});},
  update:function(collection,recordId,data,baseRevision,options){return rpc("supabots.db.update",{collection:collection,recordId:recordId,data:data,baseRevision:baseRevision,merge:Boolean(options&&options.merge)});},
  delete:function(collection,recordId){return rpc("supabots.db.delete",{collection:collection,recordId:recordId});},
  subscribe:function(collection,fn){
    if(typeof fn!=="function")throw new TypeError("Listener must be a function");
    var key=String(collection||"*");
    var set=dbListeners.get(key);
    if(!set){set=new Set();dbListeners.set(key,set);}
    set.add(fn);
    return function(){var cur=dbListeners.get(key);if(cur){cur.delete(fn);if(cur.size===0)dbListeners.delete(key);}};
  }
});
var api=Object.freeze({
  meta:Object.freeze({artifactId:CFG.artifactId,version:CFG.version}),
  state:stateApi,
  db:dbApi,
  send:function(payload,batchId){return rpc("supabots.send",{payload:payload,batchId:batchId||nextId("send")});}
});
Object.defineProperty(window,"supabots",{value:api,writable:false,configurable:false,enumerable:true});
post({type:"supabots.ready",artifactId:CFG.artifactId,version:CFG.version});
})();</script>`;
}

const LEADING_DOCTYPE_RE = /^\uFEFF?\s*(<!doctype\s[^>]*>)/i;
const HEAD_OPEN_RE = /<head(?:\s[^>]*)?>/i;
const HTML_OPEN_RE = /<html(?:\s[^>]*)?>/i;
const SCRIPT_TAG_RE = /<script\b/i;

/**
 * Injects the frozen `window.supabots` bridge script as the very first child of `<head>`
 * (after `<!doctype html>` if present), guaranteeing no untrusted `<script>` in the document
 * can ever execute before `window.supabots` is frozen.
 */
export function injectSupabotsBridge(
  sourceHtml: string,
  options: { artifactId: string; version: number; channelNonce: string },
): string {
  const bridgeTag = buildSupabotsBridgeScript(options);
  const doctypeMatch = LEADING_DOCTYPE_RE.exec(sourceHtml);
  const prefix = doctypeMatch ? `${doctypeMatch[1]}\n` : "<!doctype html>\n";
  const rest = doctypeMatch
    ? sourceHtml.slice(doctypeMatch[0].length)
    : sourceHtml;

  const headMatch = HEAD_OPEN_RE.exec(rest);
  const scriptMatch = SCRIPT_TAG_RE.exec(rest);
  const firstScriptIdx = scriptMatch
    ? scriptMatch.index
    : Number.POSITIVE_INFINITY;

  // Safe to inject right inside <head> ONLY when <head> precedes any <script> tag.
  if (headMatch && headMatch.index < firstScriptIdx) {
    const insertAt = headMatch.index + headMatch[0].length;
    return `${prefix}${rest.slice(0, insertAt)}${bridgeTag}${rest.slice(insertAt)}`;
  }

  const htmlMatch = HTML_OPEN_RE.exec(rest);
  if (htmlMatch && htmlMatch.index < firstScriptIdx) {
    const insertAt = htmlMatch.index + htmlMatch[0].length;
    return `${prefix}${rest.slice(0, insertAt)}<head>${bridgeTag}</head>${rest.slice(insertAt)}`;
  }

  // Fragment or adversarial markup with <script> before <head>: wrap/prepend bridge first.
  return `${prefix}<head>${bridgeTag}</head>${rest}`;
}
