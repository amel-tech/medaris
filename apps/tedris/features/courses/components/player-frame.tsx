"use client";

import { type ComponentProps, useState } from "react";
import { frameSrcAfter } from "../frame-src";

/**
 * A provider's player frame that does not load again when the page renders
 * again with a freshly signed link to the same video (MDRS-248): it keeps the
 * address it was loaded with, see `frameSrcAfter`. A link to another video
 * replaces it. The one stateful piece of `MediaPlayer`, which stays
 * server-safe.
 */
export function PlayerFrame({
  src,
  ...frame
}: Omit<ComponentProps<"iframe">, "src"> & { src: string }) {
  const [kept, setKept] = useState(src);
  const shown = frameSrcAfter(kept, src);
  if (shown !== kept) setKept(shown);
  return <iframe {...frame} src={shown} />;
}
