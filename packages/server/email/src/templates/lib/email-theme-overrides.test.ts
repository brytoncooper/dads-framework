/** Merging replaces only the tokens named, and never touches the default. */
import { describe, expect, it } from "vitest";

import { layerEmailTheme, mergeEmailTheme } from "./email-theme-overrides.js";
import { emailTheme } from "./email-theme.js";

describe("mergeEmailTheme", () => {
  it("is the default theme when nothing is overridden", () => {
    expect(mergeEmailTheme()).toBe(emailTheme);
    expect(mergeEmailTheme({})).toEqual(emailTheme);
  });

  it("replaces the named tokens and keeps their neighbours", () => {
    const theme = mergeEmailTheme({
      color: { primary: "#112233" },
      font: { sans: "Georgia, serif" },
      fontSize: { heading: "30px" },
      lineHeight: { label: "22px" },
      space: { lg: "20px" },
      radius: { lg: "2px" },
      cardWidth: 520,
      contentWidth: 640,
    });

    expect(theme.color).toEqual({ ...emailTheme.color, primary: "#112233" });
    expect(theme.font).toEqual({ ...emailTheme.font, sans: "Georgia, serif" });
    expect(theme.fontSize).toEqual({ ...emailTheme.fontSize, heading: "30px" });
    expect(theme.lineHeight).toEqual({ ...emailTheme.lineHeight, label: "22px" });
    expect(theme.space).toEqual({ ...emailTheme.space, lg: "20px" });
    expect(theme.radius).toEqual({ ...emailTheme.radius, lg: "2px" });
    expect(theme.cardWidth).toBe(520);
    expect(theme.contentWidth).toBe(640);
    expect(emailTheme.color.primary).toBe("#304fa2");
  });

  it("freezes the result group by group", () => {
    const theme = mergeEmailTheme({ color: { primary: "#112233" } });

    expect(Object.isFrozen(theme)).toBe(true);
    for (const group of Object.values(theme)) {
      if (typeof group === "object") expect(Object.isFrozen(group)).toBe(true);
    }
  });

  it("lets a later layer win token by token", () => {
    const theme = layerEmailTheme(emailTheme, { color: { primary: "#111111", link: "#222222" } }, undefined, {
      color: { primary: "#333333" },
    });

    expect(theme.color.primary).toBe("#333333");
    expect(theme.color.link).toBe("#222222");
  });

  it("keeps base tokens when an override explicitly passes undefined", () => {
    const theme = mergeEmailTheme({
      color: { primary: undefined, link: "#224466" },
      cardWidth: undefined,
    });

    expect(theme.color.primary).toBe(emailTheme.color.primary);
    expect(theme.color.link).toBe("#224466");
    expect(theme.cardWidth).toBe(emailTheme.cardWidth);
  });

  it("ignores __proto__, constructor, and unknown keys from untrusted JSON overrides", () => {
    const untrusted: unknown = JSON.parse(
      '{"color":{"__proto__":{"polluted":"YES","primary":"#badbad"},"constructor":{"polluted2":"YES"},"unknownKey":"#000000","link":"#224466"}}',
    );
    const merged: unknown = Reflect.apply(mergeEmailTheme, undefined, [untrusted]);
    const color = typeof merged === "object" && merged !== null && "color" in merged ? merged.color : undefined;

    expect(color).toBeDefined();
    expect(typeof color === "object" && color !== null).toBe(true);
    if (typeof color !== "object" || color === null) return;
    expect(Object.getPrototypeOf(color)).toBe(Object.prototype);
    expect(Object.hasOwn(color, "constructor")).toBe(false);
    expect(Object.hasOwn(color, "unknownKey")).toBe(false);
    expect("polluted" in color).toBe(false);
    expect(color).toEqual({ ...emailTheme.color, link: "#224466" });
  });
});
