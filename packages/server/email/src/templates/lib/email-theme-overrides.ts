/**
 * An application's theme is the default with some tokens replaced, so a token
 * it says nothing about keeps the default — including one added later.
 */
import { emailTheme, type EmailTheme } from "./email-theme.js";

/** Any subset of the theme, token by token. */
export type EmailThemeOverrides = {
  readonly [TKey in keyof EmailTheme]?: EmailTheme[TKey] extends number
    ? number | undefined
    : { readonly [TToken in keyof EmailTheme[TKey]]?: EmailTheme[TKey][TToken] | undefined } | undefined;
};

/** The default theme with `overrides` applied, frozen group by group. */
export function mergeEmailTheme(overrides?: EmailThemeOverrides): EmailTheme {
  return layerEmailTheme(emailTheme, overrides);
}

/** Applies each set of overrides to `base` in order, so a later one wins. */
export function layerEmailTheme(base: EmailTheme, ...layers: readonly (EmailThemeOverrides | undefined)[]): EmailTheme {
  return layers.reduce<EmailTheme>(
    (theme, layer) => (layer === undefined ? theme : applyOverrides(theme, layer)),
    base,
  );
}

function applyOverrides(base: EmailTheme, overrides: EmailThemeOverrides): EmailTheme {
  return Object.freeze({
    color: overlay(base.color, overrides.color),
    font: overlay(base.font, overrides.font),
    fontSize: overlay(base.fontSize, overrides.fontSize),
    lineHeight: overlay(base.lineHeight, overrides.lineHeight),
    space: overlay(base.space, overrides.space),
    radius: overlay(base.radius, overrides.radius),
    cardWidth: typeof overrides.cardWidth === "number" ? overrides.cardWidth : base.cardWidth,
    contentWidth: typeof overrides.contentWidth === "number" ? overrides.contentWidth : base.contentWidth,
  });
}

/**
 * Copy only known own keys of `base` from `overrides`, ignoring `undefined`,
 * inherited keys, and attacker-supplied `__proto__`/`constructor`/extra keys.
 */
function overlay<TGroup extends Record<string, string>>(
  base: TGroup,
  overrides: { readonly [TKey in keyof TGroup]?: TGroup[TKey] | undefined } | undefined,
): Readonly<TGroup> {
  if (overrides === undefined) return base;
  const merged: TGroup = { ...base };
  for (const key of Object.keys(base)) {
    if (!Object.hasOwn(overrides, key)) continue;
    const value = overrides[key];
    if (typeof value === "string") {
      Object.defineProperty(merged, key, { value, enumerable: true, writable: true, configurable: true });
    }
  }
  return Object.freeze(merged);
}
