import type { Request } from "./transport.mjs";
export function authorizeRequest(request: Request): Request;
export function validateRequest(request: Request): Request;
export function sealRequest(
  request: Request,
  publicKey: string | Buffer,
  options?: { now?: number; lifetimeMs?: number },
): { body: string; responseKey: Buffer; expiresAt: number };
export function openRequest(
  body: string,
  privateKey: string | Buffer,
  options?: { now?: number; sentTimestamp?: number },
): {
  request: Request;
  responseKey: Buffer;
  issuedAt: number;
  expiresAt: number;
};
export function sealResponse(id: string, key: Buffer, result: unknown): string;
