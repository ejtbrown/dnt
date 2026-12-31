/** Only the verified GitHub App manifest registration is an external native
 * form action. Keep scripts, connection origins and every other directive
 * unchanged. OAuth consent responses supply their own narrower policy. */
export const webFormAction = "form-action 'self' https://github.com";
export function webContentSecurityPolicy(authDomain: string, filesOrigin?: string) {
  return `default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self' ${new URL(authDomain).origin}${filesOrigin ? " "+filesOrigin : ""}; object-src 'none'; base-uri 'self'; frame-ancestors 'none'; ${webFormAction}`;
}
