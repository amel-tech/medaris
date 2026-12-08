import { Icon } from "@medaris/ui/mds/icon";
import type { ReactNode } from "react";
import { bunnyPlayerUrlOf } from "../recordings-model";
import { PlayerFrame } from "./player-frame";

/**
 * Bunny's player (MDRS-114) is framed the way its own embed code frames it,
 * which is how it was measured playing on a real library: autoplay and full
 * screen allowed, no sandbox. Its address is the signed link tedrisat
 * returned, accepted by `bunnyPlayerUrlOf`. Every other player keeps the
 * sandbox it had.
 */
const BUNNY_FRAME = {
  allow: "autoplay; encrypted-media; picture-in-picture; fullscreen",
  allowFullScreen: true,
};
// `autoplay` lets "Kaldığın yerden devam et" (MDRS-248) start the video from
// the page's button: without it the player refuses a start it was not clicked
// for. It plays nothing on its own; the frames carry no `autoplay=1`.
const SANDBOXED_FRAME = {
  allow: "autoplay; encrypted-media; picture-in-picture; fullscreen",
  sandbox: "allow-scripts allow-same-origin allow-presentation allow-popups",
};

/**
 * A provider's player in a 16:9 box: Bunny's framed as its embed code frames
 * it, every other one sandboxed, each sent this site's origin as its
 * referrer. The player card below draws it, and so does a recordings tab row
 * that plays a Bunny recording in place. The frame is `PlayerFrame`, which
 * keeps its address across renders (MDRS-248).
 */
export const MediaFrame = ({
  id,
  embedUrl,
  title,
}: {
  id?: string;
  embedUrl: string;
  title: string;
}) => (
  <PlayerFrame
    id={id}
    className="block inline-full border-0 aspect-video"
    src={embedUrl}
    title={title}
    loading="lazy"
    referrerPolicy="strict-origin-when-cross-origin"
    {...(bunnyPlayerUrlOf(embedUrl) ? BUNNY_FRAME : SANDBOXED_FRAME)}
  />
);

/**
 * The player card of the session page and of the recordings tab (designs
 * tedris/16, 17, 24): a 16:9 frame over a title and one line of facts. With an
 * embed address the frame is the provider's player; without one it is the
 * placeholder, or a link out for a recording that only opens at its host.
 * Server-safe: no state of its own, so it renders in both trees; the frame is
 * `MediaFrame`.
 */
export const MediaPlayer = ({
  id,
  title,
  embedUrl,
  placeholder,
  openHref,
  openLabel,
  children,
  heading = 2,
  frameId,
  frameTitle,
}: {
  id: string;
  title: string;
  embedUrl: string | null;
  /** The text of the empty frame: "Ders kaydı burada oynar", or when it opens (MDRS-288). */
  placeholder: ReactNode;
  /** For a recording that cannot be framed: where it opens. */
  openHref?: string | null;
  openLabel?: string;
  /** The line under the title. */
  children?: ReactNode;
  heading?: 2 | 3;
  /** The frame's `id`, for a client piece that attaches the player API to it (MDRS-150). */
  frameId?: string;
  /** The frame's accessible name, when it is not the title. */
  frameTitle?: string;
}) => {
  const Heading = `h${heading}` as "h2";
  return (
    <section className="mds-card" aria-labelledby={id}>
      <div className="mds-card__media">
        {embedUrl ? (
          <MediaFrame
            id={frameId}
            embedUrl={embedUrl}
            title={frameTitle ?? title}
          />
        ) : (
          <div className="mds-join__status flex aspect-video flex-col items-center justify-center gap-3 text-center">
            <Icon name="playCircle" size="lg" />
            <span>{placeholder}</span>
            {openHref ? (
              <a
                className="mds-btn mds-btn--outline mds-btn--small"
                href={openHref}
                target="_blank"
                rel="noopener noreferrer"
              >
                {openLabel}
                <Icon name="externalLink" size="sm" />
              </a>
            ) : null}
          </div>
        )}
      </div>
      <div className="mds-card__header">
        <Heading className="mds-card__title" id={id} dir="auto">
          {title}
        </Heading>
      </div>
      {children ? <p className="mds-card__body">{children}</p> : null}
    </section>
  );
};
