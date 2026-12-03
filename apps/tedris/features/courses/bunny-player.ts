"use client";

import { useEffect, useRef, useState } from "react";
import { BUNNY_PLAYER_ORIGIN } from "./recordings-model";
import type { PlayerControl } from "./youtube-player";

/**
 * Hearing where a Bunny recording's player is and moving it: for the counter
 * (MDRS-248, the "sayaç") and for the talebe's notes, whose time is taken from
 * the player and moves it back there (MDRS-150 on YouTube, now on Bunny too).
 * Bunny's player speaks the Player.js protocol over `postMessage`
 * (https://bunny.net/docs/stream/playback-api): the page asks it for
 * `timeupdate`, `seeked`, `pause` and `ended` and for its current time, and it
 * answers with JSON strings. Nothing is loaded from Bunny for this: the
 * protocol is a few message shapes, written here. Measured on 3 Dec 2026
 * against a real Bunny player: `ready` lists these methods and events, a
 * `getCurrentTime` comes back as an event of that name with the seconds, and
 * `setCurrentTime` moves the player and answers `seeked`.
 *
 * A message counts only when it comes from the frame's own window and from
 * Bunny's player origin. The subscription is sent when the player says it is
 * ready, and also on attaching and on the frame's `load`, because a player
 * that announced itself before this ran is not asked again; a second
 * subscription only means a second copy of each event, which the counter's
 * throttle takes. A player that answers anything is ready, so one that said
 * `ready` before the page listened is found by asking it for its time.
 */

const CONTEXT = "player.js";
const VERSION = "0.0.11";
const EVENTS = ["timeupdate", "seeked", "pause", "ended"] as const;
/** The listener id the answer to `getCurrentTime` comes back with. */
const POSITION = "position";

/** What the player reported. */
export type BunnyEvent =
  | { type: "time"; seconds: number; duration: number | null }
  | { type: "pause" }
  | { type: "ended" };

const parsed = (data: unknown): Record<string, unknown> | null => {
  if (typeof data === "string") {
    try {
      const value: unknown = JSON.parse(data);
      return value && typeof value === "object"
        ? (value as Record<string, unknown>)
        : null;
    } catch {
      return null;
    }
  }
  return data && typeof data === "object"
    ? (data as Record<string, unknown>)
    : null;
};

/**
 * The event a Player.js message carries, or null for anything else: another
 * context, an event not listened to, a time that is not a number.
 */
export const bunnyEventOf = (data: unknown): BunnyEvent | "ready" | null => {
  const message = parsed(data);
  if (!message || message.context !== CONTEXT) return null;
  switch (message.event) {
    case "ready":
      return "ready";
    case "pause":
      return { type: "pause" };
    case "ended":
      return { type: "ended" };
    case "timeupdate": {
      const value = parsed(message.value);
      const seconds = Number(value?.seconds);
      const duration = Number(value?.duration);
      if (!Number.isFinite(seconds)) return null;
      return {
        type: "time",
        seconds,
        duration: Number.isFinite(duration) && duration > 0 ? duration : null,
      };
    }
    default:
      return null;
  }
};

/**
 * Every Player.js message the page reads: the events above, the answer to
 * `getCurrentTime` and the end of a seek, which the counter does not hear.
 */
type BunnyMessage =
  | BunnyEvent
  | "ready"
  | "seeked"
  | { type: "position"; seconds: number };

const bunnyMessageOf = (data: unknown): BunnyMessage | null => {
  const message = parsed(data);
  if (message?.context === CONTEXT) {
    if (message.event === "seeked") return "seeked";
    if (message.event === "getCurrentTime") {
      const seconds = Number(message.value);
      return Number.isFinite(seconds) ? { type: "position", seconds } : null;
    }
  }
  return bunnyEventOf(message);
};

const post = (frame: HTMLIFrameElement, message: object) =>
  frame.contentWindow?.postMessage(
    JSON.stringify({ context: CONTEXT, version: VERSION, ...message }),
    BUNNY_PLAYER_ORIGIN
  );

/**
 * One listener per frame, however many pieces of the page ask for it: on the
 * watch page the counter and the notes panel read the same player, and both
 * see the last time it reported.
 */
interface Attached {
  ready: boolean;
  /** The player's last reported time in seconds; null until it said one. */
  seconds: number | null;
  duration: number | null;
  users: number;
  onReady: Set<() => void>;
  onEvent: Set<(event: BunnyEvent) => void>;
  detach: () => void;
}

const attached = new Map<HTMLIFrameElement, Attached>();

const attach = (frame: HTMLIFrameElement): Attached => {
  const known = attached.get(frame);
  if (known) {
    known.users += 1;
    return known;
  }
  const subscribe = () => {
    for (const event of EVENTS) {
      post(frame, {
        method: "addEventListener",
        value: event,
        listener: event,
      });
    }
  };
  const askPosition = () =>
    post(frame, { method: "getCurrentTime", listener: POSITION });

  const heard = (message: MessageEvent) => {
    if (
      !frame.contentWindow ||
      message.source !== frame.contentWindow ||
      message.origin !== BUNNY_PLAYER_ORIGIN
    ) {
      return;
    }
    const event = bunnyMessageOf(message.data);
    if (!event) return;
    if (event === "ready") {
      subscribe();
      askPosition();
    } else if (event === "seeked") {
      askPosition();
    } else if (event.type === "position" || event.type === "time") {
      entry.seconds = event.seconds;
      if (event.type === "time" && event.duration !== null) {
        entry.duration = event.duration;
      }
    }
    if (!entry.ready) {
      entry.ready = true;
      for (const listener of [...entry.onReady]) listener();
    }
    if (typeof event === "object" && event.type !== "position") {
      for (const listener of [...entry.onEvent]) listener(event);
    }
  };

  const entry: Attached = {
    ready: false,
    seconds: null,
    duration: null,
    users: 1,
    onReady: new Set(),
    onEvent: new Set(),
    detach: () => {
      window.removeEventListener("message", heard);
      frame.removeEventListener("load", subscribe);
      frame.removeEventListener("load", askPosition);
      attached.delete(frame);
    },
  };
  attached.set(frame, entry);
  window.addEventListener("message", heard);
  frame.addEventListener("load", subscribe);
  frame.addEventListener("load", askPosition);
  subscribe();
  askPosition();
  return entry;
};

const release = (frame: HTMLIFrameElement, entry: Attached) => {
  entry.users -= 1;
  if (entry.users === 0 && attached.get(frame) === entry) entry.detach();
};

const controlOf = (
  frame: HTMLIFrameElement,
  entry: Attached
): PlayerControl => ({
  position: () =>
    entry.seconds === null ? null : Math.max(0, Math.floor(entry.seconds)),
  duration: () =>
    entry.duration !== null && entry.duration >= 1
      ? Math.floor(entry.duration)
      : null,
  seekTo: (seconds) => {
    // Taken at once, so "Şimdiki an" right after a note's time reads it;
    // the player's `seeked` then sends the time it really went to.
    entry.seconds = seconds;
    post(frame, { method: "setCurrentTime", value: seconds });
  },
  play: () => post(frame, { method: "play" }),
});

/**
 * The control of the Bunny player in the frame with id `frameId`, or null
 * until the player answered, and when there is no frame. Its `position()` is
 * the last time the player reported, null until it reported one. `onEvent`
 * hears every time, pause and end it reports; the latest function given is
 * called.
 */
export function useBunnyPlayer(
  frameId: string | null,
  onEvent?: (event: BunnyEvent) => void
): PlayerControl | null {
  const [control, setControl] = useState<PlayerControl | null>(null);
  const listener = useRef(onEvent);
  useEffect(() => {
    listener.current = onEvent;
  });

  useEffect(() => {
    setControl(null);
    if (!frameId) return;
    const frame = document.getElementById(frameId);
    if (!(frame instanceof HTMLIFrameElement)) return;
    const entry = attach(frame);
    const ready = () => setControl(controlOf(frame, entry));
    const heard = (event: BunnyEvent) => listener.current?.(event);
    entry.onReady.add(ready);
    entry.onEvent.add(heard);
    if (entry.ready) ready();
    return () => {
      entry.onReady.delete(ready);
      entry.onEvent.delete(heard);
      release(frame, entry);
    };
  }, [frameId]);

  return control;
}
