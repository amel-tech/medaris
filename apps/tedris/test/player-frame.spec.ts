// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";
import { PlayerFrame } from "../features/courses/components/player-frame";
import { frameSrcAfter } from "../features/courses/frame-src";

/**
 * MDRS-248, "video ileri sarınca geri atıyor": a page rendered again signs
 * the Bunny link anew, and a frame whose `src` changes loads again, so the
 * player started over. The frame keeps its address for the same video.
 */

const BUNNY = "https://player.mediadelivery.net/embed/424242/0b0b0b0b";
const signed = (token: string, expires: number) =>
  `${BUNNY}?token=${token}&expires=${expires}`;

describe("frameSrcAfter", () => {
  it("keeps the loaded link when only the signature changed", () => {
    expect(frameSrcAfter(signed("a", 1), signed("b", 2))).toBe(signed("a", 1));
  });

  it("takes the new link for another video", () => {
    const other = "https://player.mediadelivery.net/embed/424242/1c1c1c1c?t=1";
    expect(frameSrcAfter(signed("a", 1), other)).toBe(other);
  });

  it("takes the new link for another host", () => {
    const youtube = "https://www.youtube-nocookie.com/embed/0b0b0b0b";
    expect(frameSrcAfter(signed("a", 1), youtube)).toBe(youtube);
  });

  it("takes the new link when either one is not an address", () => {
    expect(frameSrcAfter("not a url", signed("b", 2))).toBe(signed("b", 2));
    expect(frameSrcAfter(signed("a", 1), "/relative")).toBe("/relative");
  });
});

// happy-dom would fetch every frame's address; the spec never leaves the machine.
const happyDOM = (
  globalThis as {
    happyDOM?: { settings: { disableIframePageLoading: boolean } };
  }
).happyDOM;
if (happyDOM) happyDOM.settings.disableIframePageLoading = true;

describe("PlayerFrame", () => {
  const host = () => document.body.appendChild(document.createElement("div"));
  let unmount: (() => void) | null = null;
  afterEach(() => {
    act(() => unmount?.());
    unmount = null;
    document.body.innerHTML = "";
  });

  const mount = async (src: string) => {
    const root = createRoot(host());
    unmount = () => root.unmount();
    const draw = (next: string) =>
      act(async () => {
        root.render(createElement(PlayerFrame, { src: next, title: "Kayıt" }));
      });
    await draw(src);
    return draw;
  };

  it("does not reload when the page renders again with a new signature", async () => {
    const draw = await mount(signed("a", 1));
    const frame = document.querySelector("iframe");
    await draw(signed("b", 2));
    expect(document.querySelector("iframe")).toBe(frame);
    expect(frame?.getAttribute("src")).toBe(signed("a", 1));
  });

  it("loads another video when the link names one", async () => {
    const draw = await mount(signed("a", 1));
    const other = "https://player.mediadelivery.net/embed/424242/1c1c1c1c";
    await draw(other);
    expect(document.querySelector("iframe")?.getAttribute("src")).toBe(other);
  });
});
