// @vitest-environment happy-dom
import { act, createElement } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { BunnyEvent } from "~/features/courses/bunny-player";
import type { PlayerControl } from "~/features/courses/youtube-player";
import { cleanup, render, settle } from "./dom";

/**
 * The Bunny player hook (MDRS-248 for the counter, MDRS-264 for the notes):
 * one listener per frame however many pieces of the page read it, the
 * position the player reports and the seek, over Player.js. The player is a
 * fake `postMessage` peer: what the page sends is read off the frame's
 * window, and what the player says is a `message` event from that window and
 * Bunny's origin, as the real one sends it (measured 3 Dec 2026).
 */

const BUNNY = "https://player.mediadelivery.net";

// happy-dom would fetch every frame's address; the spec never leaves the machine.
const happyDOM = (
  globalThis as {
    happyDOM?: { settings: { disableIframePageLoading: boolean } };
  }
).happyDOM;
if (happyDOM) happyDOM.settings.disableIframePageLoading = true;

afterEach(async () => {
  await cleanup();
  vi.restoreAllMocks();
});

const frameOf = (id = "f1") => {
  const frame = document.getElementById(id);
  if (!(frame instanceof HTMLIFrameElement)) throw new Error("no frame");
  return frame;
};

/**
 * The player's window: happy-dom loads no frame, so each frame is given a
 * window of its own that records what the page sends it, parsed, with the
 * origin it was sent to.
 */
const playerWindowOf = (frame: HTMLIFrameElement) => {
  const sent: Array<{ message: Record<string, unknown>; origin: string }> = [];
  const win = {
    postMessage: (message: string, origin: string) => {
      sent.push({ message: JSON.parse(message), origin });
    },
  };
  Object.defineProperty(frame, "contentWindow", { value: win });
  return sent;
};

/** The player says something, as Player.js does: a JSON string. */
const say = async (
  event: string,
  value?: unknown,
  {
    from = frameOf().contentWindow,
    origin = BUNNY,
  }: { from?: unknown; origin?: string } = {}
) => {
  await act(async () => {
    window.dispatchEvent(
      new MessageEvent("message", {
        data: JSON.stringify({
          context: "player.js",
          version: "0.0.11",
          event,
          value,
        }),
        origin,
        source: from as Window,
      })
    );
  });
};

/**
 * A frame and two readers of its player, as the watch page has them: the
 * counter, which hears the events, and the notes, which read the position.
 * The frame is in the page before the readers attach, as React commits it.
 */
const mount = async (frameId: string | null = "f1") => {
  const { useBunnyPlayer } = await import("~/features/courses/bunny-player");
  const frame = document.createElement("iframe");
  frame.id = "f1";
  document.body.appendChild(frame);
  const sent = playerWindowOf(frame);
  const heard: BunnyEvent[] = [];
  const controls: { page: PlayerControl | null; notes: PlayerControl | null } =
    { page: null, notes: null };
  const Page = () => {
    controls.page = useBunnyPlayer(frameId, (event) => heard.push(event));
    return null;
  };
  const Notes = () => {
    controls.notes = useBunnyPlayer(frameId);
    return null;
  };
  await render(
    createElement("div", null, createElement(Page), createElement(Notes))
  );
  await settle();
  return { frame, sent, heard, controls };
};

const methods = (sent: Array<{ message: Record<string, unknown> }>) =>
  sent.map(({ message }) => [message.method, message.value ?? null]);

describe("useBunnyPlayer", () => {
  it("subscribes once for the frame, whoever asks, and asks the player for its time, at Bunny's origin only", async () => {
    const { sent } = await mount();
    expect(methods(sent)).toEqual([
      ["addEventListener", "timeupdate"],
      ["addEventListener", "seeked"],
      ["addEventListener", "pause"],
      ["addEventListener", "ended"],
      ["getCurrentTime", null],
    ]);
    expect(new Set(sent.map(({ origin }) => origin))).toEqual(new Set([BUNNY]));
    expect(sent.every(({ message }) => message.context === "player.js")).toBe(
      true
    );
  });

  it("gives no control until the player answers, then both readers its position", async () => {
    const { sent, controls } = await mount();
    expect(controls.page).toBeNull();
    expect(controls.notes).toBeNull();
    sent.length = 0;

    await say("ready", { events: [], methods: [] });
    // ready: subscribed again and asked for the time, which is not known yet
    expect(methods(sent)).toContainEqual(["getCurrentTime", null]);
    expect(controls.notes?.position()).toBeNull();

    await say("getCurrentTime", 0);
    expect(controls.notes?.position()).toBe(0);
    await say("timeupdate", { seconds: 754.6, duration: 3480.2 });
    expect(controls.notes?.position()).toBe(754);
    expect(controls.page?.position()).toBe(754);
    expect(controls.notes?.duration()).toBe(3480);
  });

  it("finds a player that said ready before the page listened, by its answer", async () => {
    const { controls } = await mount();
    await say("getCurrentTime", 61.9);
    expect(controls.notes?.position()).toBe(61);
  });

  it("seeks the player, takes the new time at once and asks again once it moved", async () => {
    const { sent, controls } = await mount();
    await say("ready", {});
    await say("timeupdate", { seconds: 300, duration: 600 });
    sent.length = 0;

    await act(async () => controls.notes?.seekTo(754));
    expect(methods(sent)).toEqual([["setCurrentTime", 754]]);
    expect(controls.page?.position()).toBe(754);

    sent.length = 0;
    await say("seeked");
    expect(methods(sent)).toEqual([["getCurrentTime", null]]);
    await say("getCurrentTime", 753.9);
    expect(controls.notes?.position()).toBe(753);

    sent.length = 0;
    await act(async () => controls.page?.play?.());
    expect(methods(sent)).toEqual([["play", null]]);
  });

  it("ignores a message from another origin or another window", async () => {
    const { controls } = await mount();
    const other = document.createElement("iframe");
    playerWindowOf(other);

    await say("ready", {}, { origin: "https://evil.example" });
    await say("ready", {}, { from: other.contentWindow });
    await say("ready", {}, { from: window });
    expect(controls.notes).toBeNull();

    await say("ready", {});
    await say(
      "timeupdate",
      { seconds: 10 },
      { origin: "https://evil.example" }
    );
    await say("getCurrentTime", 99, { from: other.contentWindow });
    expect(controls.notes?.position()).toBeNull();
  });

  it("passes on the time, the pause and the end, not the answers, to the reader that listens", async () => {
    const { heard } = await mount();
    await say("ready", {});
    await say("getCurrentTime", 5);
    await say("timeupdate", { seconds: 12.5, duration: 3480 });
    await say("seeked");
    await say("pause");
    await say("ended");
    expect(heard).toEqual([
      { type: "time", seconds: 12.5, duration: 3480 },
      { type: "pause" },
      { type: "ended" },
    ]);
  });

  it("stops listening once every reader is gone", async () => {
    const { heard, frame } = await mount();
    const removed = vi.spyOn(window, "removeEventListener");
    await cleanup();
    expect(removed).toHaveBeenCalledWith("message", expect.any(Function));
    await say("ended", undefined, { from: frame.contentWindow });
    expect(heard).toEqual([]);
  });

  it("asks nothing without a frame to read", async () => {
    const { sent, controls } = await mount(null);
    expect(sent).toEqual([]);
    expect(controls.page).toBeNull();
  });
});
