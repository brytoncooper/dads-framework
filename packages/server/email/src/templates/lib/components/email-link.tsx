import { Link } from "@react-email/components";
import React from "react";
import type { CSSProperties, ReactElement } from "react";

import { useEmailTheme } from "../email-theme-context.js";
import type { EmailTheme } from "../email-theme.js";

/** An inline link for secondary actions and references. */

function linkStyle({ color }: EmailTheme): CSSProperties {
  return {
    color: color.link,
    textDecoration: "underline",
    wordBreak: "break-all",
  };
}

export type EmailLinkProps = {
  readonly href: string;
  readonly children: string;
};

export function EmailLink({ href, children }: EmailLinkProps): ReactElement {
  const theme = useEmailTheme();
  return (
    <Link href={href} style={linkStyle(theme)}>
      {children}
    </Link>
  );
}
