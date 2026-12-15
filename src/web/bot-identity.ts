import { managedBotPrincipal } from "../bots/model.js";

export function botIdentity(
  principal: string,
  name?: string,
  peers?: readonly { principal: string; name?: string }[],
) {
  const id = managedBotPrincipal(principal);
  if (!id || !name || name === principal || name === principal.slice(4)) return;
  const detail = peers?.some(
    (peer) => peer.principal !== principal && peer.name === name,
  )
    ? `Bot ID ${id}`
    : undefined;
  return { name, detail, label: detail ? `${name}, ${detail}` : name };
}
