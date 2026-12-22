import { Button, Section } from "@react-email/components";
import React from "react";
import type { CSSProperties, ReactElement } from "react";

import { useEmailTheme } from "../email-theme-context.js";
import type { EmailTheme } from "../email-theme.js";

/** The primary call to action, styled inline for email clients. */

/** Centered under the words, the same place in every message. */
function sectionStyle({ space }: EmailTheme): CSSProperties {
  return {
    margin: `${space.lg} 0 0 0`,
    textAlign: "center",
  };
}

function buttonStyle({ color, font, lineHeight, radius, space }: EmailTheme): CSSProperties {
  return {
    display: "inline-block",
    minWidth: "180px",
    padding: `13px ${space.lg}`,
    backgroundColor: color.primary,
    color: color.primaryForeground,
    fontFamily: font.sans,
    fontSize: "15px",
    lineHeight: lineHeight.label,
    fontWeight: 600,
    textAlign: "center",
    textDecoration: "none",
    borderRadius: radius.lg,
  };
}

export type EmailButtonProps = {
  readonly href: string;
  /** The action, in Title Case — "Accept Invitation", not "click here". */
  readonly children: string;
};

export function EmailButton({ href, children }: EmailButtonProps): ReactElement {
  const theme = useEmailTheme();
  return (
    <Section style={sectionStyle(theme)}>
      <Button href={href} style={buttonStyle(theme)}>
        {children}
      </Button>
    </Section>
  );
}
