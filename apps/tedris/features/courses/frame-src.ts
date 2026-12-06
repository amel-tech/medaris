/**
 * The address a player frame keeps from one render to the next (MDRS-248,
 * "video ileri sarınca geri atıyor").
 *
 * A Bunny recording's player link is signed when the page is rendered, with a
 * token and an expiry that change on every render. React writes a changed
 * `src` onto the frame, and a frame whose `src` changes loads again: the
 * player starts over, and the place the talebe moved it to is lost. Any
 * re-render of the page did this, and one came about once a minute, when the
 * session cookie was renewed under a Server Action.
 *
 * So a frame keeps the address it was loaded with while the new one names the
 * same player (same origin, same path: the same video), whatever its query
 * says. The signature only has to be good when the player loads, and it was.
 * Another video, or another host, is a new address and loads.
 */
export const frameSrcAfter = (kept: string, next: string): string => {
  if (kept === next) return kept;
  try {
    const was = new URL(kept);
    const now = new URL(next);
    return was.origin === now.origin && was.pathname === now.pathname
      ? kept
      : next;
  } catch {
    return next;
  }
};
