import React from "react";
import type { CSSProperties, ReactElement } from "react";
import { useEmailTheme } from "../email-theme-context.js";
import type { EmailTheme } from "../email-theme.js";

/** A status label with text and a semantic tone. */

/** The status ramp, by what the status means rather than by its colour. */
const TONE_COLOR_NAMES = {
  neutral: "mutedForeground",
  success: "success",
  warning: "warning",
  danger: "destructive",
  info: "info",
} as const satisfies Record<string, keyof EmailTheme["color"]>;

export type EmailBadgeTone = keyof typeof TONE_COLOR_NAMES;

function baseStyle({ font, radius, space }: EmailTheme): CSSProperties {
  return {
    display: "inline-block",
    margin: `0 0 14px 0`,
    padding: `${space.xs} 10px`,
    borderRadius: radius.pill,
    fontFamily: font.sans,
    fontSize: "12px",
    lineHeight: "16px",
    fontWeight: 600,
  };
}

/**
 * The outline is spelled out rather than left to `currentColor`: Outlook
 * renders through Word, which resolves neither `currentColor` nor an omitted
 * border colour.
 */
function toneStyle(tone: EmailBadgeTone, { color }: EmailTheme): CSSProperties {
  const toneColor = color[TONE_COLOR_NAMES[tone]];
  return { color: toneColor, border: `1px solid ${toneColor}` };
}

export type EmailBadgeProps = {
  readonly tone: EmailBadgeTone;
  /** The status in words — "Ready for pickup", not a colour. */
  readonly children: string;
};

export function EmailBadge({ tone, children }: EmailBadgeProps): ReactElement {
  const theme = useEmailTheme();
  return <span style={{ ...baseStyle(theme), ...toneStyle(tone, theme) }}>{children}</span>;
}
