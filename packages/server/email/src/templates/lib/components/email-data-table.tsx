import { Column, Row, Section } from "@react-email/components";
import React from "react";
import type { CSSProperties, ReactElement } from "react";
import { useEmailTheme } from "../email-theme-context.js";
import type { EmailTheme } from "../email-theme.js";

/** Renders the facts a reader needs to act on a message. */

/** A soft grey box under the words, left-aligned inside the centered card. */
function sectionStyle({ color, radius, space }: EmailTheme): CSSProperties {
  return {
    margin: `${space.md} 0 0 0`,
    padding: `${space.xs} 0`,
    borderRadius: radius.lg,
    backgroundColor: color.muted,
    textAlign: "left",
  };
}

function labelStyle({ color, font, fontSize, lineHeight, space }: EmailTheme): CSSProperties {
  return {
    width: "45%",
    padding: `${space.sm} ${space.md}`,
    color: color.mutedForeground,
    fontFamily: font.sans,
    fontSize: fontSize.label,
    lineHeight: lineHeight.label,
    verticalAlign: "top",
  };
}

function valueStyle({ color, font, fontSize, lineHeight, space }: EmailTheme): CSSProperties {
  return {
    padding: `${space.sm} ${space.md}`,
    color: color.foreground,
    textAlign: "right",
    fontFamily: font.mono,
    fontSize: fontSize.label,
    lineHeight: lineHeight.label,
    verticalAlign: "top",
  };
}

/** One stated fact: what it is, and what it is. */
export type EmailDataFact = {
  readonly label: string;
  readonly value: string;
};

export type EmailDataTableProps = {
  readonly rows: readonly EmailDataFact[];
};

export function EmailDataTable({ rows }: EmailDataTableProps): ReactElement {
  const theme = useEmailTheme();
  return (
    <Section style={sectionStyle(theme)}>
      {rows.map((row) => (
        <Row key={row.label}>
          <Column style={labelStyle(theme)}>{row.label}</Column>
          <Column style={valueStyle(theme)}>{row.value}</Column>
        </Row>
      ))}
    </Section>
  );
}
