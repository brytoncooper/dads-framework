import React from "react";
import type { ReactElement } from "react";
import { z } from "zod";

import { EmailLayout, type EmailLayoutComponent, type EmailLayoutProps } from "./components/email-layout.js";
import type { EmailBranding } from "./email-branding.js";
import type { EmailTemplateDefinition } from "./email-template.js";
import { createReactEmailDocumentRenderer, type EmailDocumentRenderer } from "./email-document-renderer.js";
import { resolveEmailRenderOptions, type EmailTemplateRenderOptions } from "./email-render-options.js";
import { EmailThemeProvider } from "./email-theme-context.js";
import { layerEmailTheme } from "./email-theme-overrides.js";
import { emailTheme, type EmailTheme } from "./email-theme.js";

/**
 * One template plus one set of props becomes one message: the subject, the
 * inbox preview line, and the two bodies — rendered from the SAME element, so
 * the plain-text twin cannot drift from the HTML the way a hand-written one
 * does. The text part is what a spam filter reads and what a plain-text
 * client shows, so it is not a courtesy copy.
 *
 * Pure: no I/O, no `process.env`, no clock. Everything that varies is a prop.
 */

/** One message, both bodies. */
export type RenderedEmail = {
  readonly subject: string;
  /** The inbox preview line, when the template declares one. */
  readonly preview?: string;
  readonly html: string;
  readonly text: string;
};

/**
 * Builds a template renderer using a provider that produces both body formats.
 * Branding given to one render replaces the composed branding, and its theme
 * tokens win over the composed ones.
 */
export function createEmailTemplateRenderer(
  renderer: EmailDocumentRenderer,
  setup?: EmailBranding | EmailTemplateRenderOptions,
): EmailTemplateRenderer {
  const composed = resolveEmailRenderOptions(setup);
  return async (template, props, branding) => {
    const parsed = parseProps(template, props);
    const subject = template.subject(parsed);
    const preview = template.preview?.(parsed);
    const frame = {
      subject,
      ...(preview === undefined ? {} : { preview }),
      branding: branding ?? composed.branding,
    };
    const theme = layerEmailTheme(emailTheme, composed.branding?.theme, composed.theme, branding?.theme);
    const document = buildDocument(template, parsed, { frame, theme, layout: composed.layout });
    const { html, text } = await renderer.render(document);
    return {
      subject,
      ...(preview === undefined ? {} : { preview }),
      html,
      text,
    };
  };
}

export type EmailTemplateRenderer = <TProps extends z.ZodObject>(
  template: EmailTemplateDefinition<TProps>,
  props: z.input<TProps>,
  branding?: EmailBranding,
) => Promise<RenderedEmail>;

export const renderEmailTemplate: EmailTemplateRenderer = createEmailTemplateRenderer(
  createReactEmailDocumentRenderer(),
);

/**
 * Props are parsed, never trusted — but a failure here is a PROGRAMMING
 * error, not a user's: the caller is a mutation that built the props itself,
 * or an outbox row a previous version of this code wrote. So it throws with
 * the template's name attached rather than returning a `Result` nobody at the
 * call site could act on.
 */
function parseProps<TProps extends z.ZodObject>(
  template: EmailTemplateDefinition<TProps>,
  props: z.input<TProps>,
): z.output<TProps> {
  const parsed = template.props.safeParse(props);
  if (!parsed.success) {
    throw new Error(
      `Email template "${template.name}" was rendered with props it does not accept: ${z.prettifyError(parsed.error)}`,
    );
  }
  return parsed.data;
}

/** What surrounds a body in one render. */
type Surroundings = {
  readonly frame: Pick<EmailLayoutProps, "subject" | "preview" | "branding">;
  readonly theme: EmailTheme;
  readonly layout: EmailLayoutComponent | undefined;
};

/**
 * The template's own layout wins, then the composed one, then `EmailLayout`.
 * Under `"none"` the body is the whole document and only the theme is added.
 */
function buildDocument<TProps extends z.ZodObject>(
  template: EmailTemplateDefinition<TProps>,
  props: z.output<TProps>,
  { frame, theme, layout }: Surroundings,
): ReactElement {
  const body = template.body(props);
  if (template.layout === "none") return <EmailThemeProvider theme={theme}>{body}</EmailThemeProvider>;
  const own = template.layout === "default" ? undefined : template.layout;
  const Layout = own ?? layout ?? EmailLayout;
  return (
    <EmailThemeProvider theme={theme}>
      <Layout {...frame}>{body}</Layout>
    </EmailThemeProvider>
  );
}
