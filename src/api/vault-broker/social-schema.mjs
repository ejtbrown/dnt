// Shared by the web API and the independently deployed Vault worker.
export const socialModes = ["instagram", "instagram-facebook", "facebook"];
const digits = /^[1-9][0-9]{0,31}$/;
const revision = (n) => Number.isSafeInteger(n) && n >= 0;
export function validateSocialArgs(a, exact, fail) {
  exact(
    a,
    ["action", "mode"],
    ["revision", "accountId", "pageId", "tokenField"],
  );
  if (!socialModes.includes(a.mode)) fail();
  if (a.action === "status") return exact(a, ["action", "mode"]);
  if (a.action === "disconnect") {
    exact(a, ["action", "mode", "revision"]);
    if (!revision(a.revision)) fail();
    return;
  }
  if (!["verify", "connect"].includes(a.action)) fail();
  const connect = a.action === "connect";
  exact(
    a,
    [
      "action",
      "mode",
      "tokenField",
      ...(connect ? ["revision", "accountId"] : []),
    ],
    ["pageId"],
  );
  if (
    typeof a.tokenField !== "string" ||
    !/^[A-Za-z][A-Za-z0-9_.-]{0,63}$/.test(a.tokenField) ||
    ["constructor", "prototype"].includes(a.tokenField)
  )
    fail();
  if (
    a.pageId !== undefined &&
    (a.mode !== "instagram-facebook" ||
      typeof a.pageId !== "string" ||
      !digits.test(a.pageId))
  )
    fail();
  if (
    connect &&
    (!revision(a.revision) ||
      typeof a.accountId !== "string" ||
      !digits.test(a.accountId))
  )
    fail();
}
export function validateSocialResult(v, exact, fail) {
  exact(v, ["revision", "connected"], ["accountId", "name", "mode"]);
  if (!revision(v.revision) || typeof v.connected !== "boolean") fail();
  if (v.connected || v.accountId !== undefined) {
    if (
      !socialModes.includes(v.mode) ||
      typeof v.accountId !== "string" ||
      !digits.test(v.accountId) ||
      typeof v.name !== "string" ||
      !v.name.length ||
      v.name.length > 200 ||
      /[\x00-\x1f]/.test(v.name)
    )
      fail();
  } else if ("mode" in v || "name" in v) fail();
  return v;
}
