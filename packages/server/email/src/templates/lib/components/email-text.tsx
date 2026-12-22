import { Text } from "@react-email/components";
import React from "react";
import type { CSSProperties, ReactElement, ReactNode } from "react";

import { useEmailTheme } from "../email-theme-context.js";
import type { EmailTheme } from "../email-theme.js";

/**
 * Body copy and fine print. They exist because react-email's `Text` ships its
 * own 14px size and 16px margins, and a default is exactly the kind of style
 * that ends up in every email nobody chose.
 */

function textStyle({ color, font }: EmailTheme): CSSProperties {
  return {
    margin: "0 0 12px 0",
    color: color.foreground,
    fontFamily: font.sans,
    fontSize: "15px",
    lineHeight: "24px",
  };
}

function finePrintStyle({ color, font }: EmailTheme): CSSProperties {
  return {
    margin: "16px 0 0 0",
    color: color.mutedForeground,
    fontFamily: font.sans,
    fontSize: "13px",
    lineHeight: "20px",
  };
}

export type EmailTextProps = {
  readonly children: ReactNode;
};

/** One short paragraph of the message. Most emails need one; never more than two. */
export function EmailText({ children }: EmailTextProps): ReactElement {
  return <Text style={textStyle(useEmailTheme())}>{children}</Text>;
}

/**
 * Small grey line under the button: when a link expires, the raw URL for a
 * client that strips the button (and for the plain-text twin, which keeps
 * only the anchor's text), or "Didn't ask for this? Ignore this email."
 */
export function EmailFinePrint({ children }: EmailTextProps): ReactElement {
  return <Text style={finePrintStyle(useEmailTheme())}>{children}</Text>;
}
