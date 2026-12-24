import {authorizeRequest,sealRequest,openResponse,validateResult,VaultBridgeError,MAX_LIFETIME_MS} from "./protocol.mjs";
export {VaultBridgeError} from "./protocol.mjs";

/** Narrow SQS/DynamoDB adapter. DNT constructs request/actor/grant from
 * authenticated current membership; this layer never accepts raw HTTP bodies. */
export class VaultBridgeTransport {
  constructor({queueUrl,tableName,publicKeyPem,sqs,ddb,commands,timeoutMs=20_000,pollMs=250,now=Date.now,sleep=ms=>new Promise(r=>setTimeout(r,ms))}) {
    if(!queueUrl||!tableName||!publicKeyPem||!sqs||!ddb||!commands?.SendMessageCommand||!commands?.GetItemCommand||
        !Number.isSafeInteger(timeoutMs)||timeoutMs<1||timeoutMs>MAX_LIFETIME_MS||
        !Number.isSafeInteger(pollMs)||pollMs<1||pollMs>1000) throw new VaultBridgeError("unavailable");
    Object.assign(this,{queueUrl,tableName,publicKeyPem,sqs,ddb,commands,timeoutMs,pollMs,now,sleep});
  }
  async request(req) {
    authorizeRequest(req);
    const sealed=sealRequest(req,this.publicKeyPem,{now:this.now(),lifetimeMs:this.timeoutMs});
    let sent=false;
    try {
      // UUID and encrypted request are stable for all transport deliveries. No
      // application-level retry or new UUID on ambiguous send/timeout.
      try {
        // Set sent conservatively before attempting the send (ambiguous failure).
        sent=true;
        await this.sqs.send(new this.commands.SendMessageCommand({QueueUrl:this.queueUrl,MessageBody:sealed.body}),{abortSignal:AbortSignal.timeout(Math.max(1,sealed.expiresAt-this.now()))});
      } catch { throw new VaultBridgeError("indeterminate"); }
      while(this.now()<sealed.expiresAt) {
        let item;
        try {
          const r=await this.ddb.send(new this.commands.GetItemCommand({
            TableName:this.tableName,Key:{requestId:{S:req.requestId}},ConsistentRead:true,
          }),{abortSignal:AbortSignal.timeout(Math.max(1,sealed.expiresAt-this.now()))});
          item=r.Item;
        } catch { throw new VaultBridgeError("indeterminate"); }
        if(item?.requestId?.S===req.requestId && item.state?.S==="complete"){
          if(this.now()>=sealed.expiresAt||Number(item.expiresAt?.N)*1000<=this.now()||!Number.isFinite(Number(item.expiresAt?.N))||typeof item.body?.S!=="string") throw new VaultBridgeError("indeterminate");
          let result;
          try {result=openResponse(req.requestId,sealed.responseKey,item.body.S);}
          catch {throw new VaultBridgeError("indeterminate");}
          if(result.ok===false) throw new VaultBridgeError(result.code);
          try {return validateResult(req,result.value);}
          catch {throw new VaultBridgeError("indeterminate");}
        }
        await this.sleep(Math.min(this.pollMs,Math.max(1,sealed.expiresAt-this.now())));
      }
      // An operation might have taken effect immediately before timeout.
      throw new VaultBridgeError(sent?"indeterminate":"timeout");
    } finally { sealed.responseKey.fill(0); }
  }
}
