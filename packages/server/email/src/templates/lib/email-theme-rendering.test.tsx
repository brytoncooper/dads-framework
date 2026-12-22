/**
 * An overridden token has to reach the rendered markup of every built-in
 * component, wherever the application stated it — and only the tokens it named.
 */
import { render } from "@react-email/render";
import { describe, expect, it } from "vitest";
import { z } from "zod";

import { componentShowcaseEmailTemplate } from "./component-showcase.email-template.js";
import { EmailBadge } from "./components/email-badge.js";
import { EmailButton } from "./components/email-button.js";
import { EmailCode } from "./components/email-code.js";
import { EmailDataTable } from "./components/email-data-table.js";
import { EmailHeading } from "./components/email-heading.js";
import { EmailLink } from "./components/email-link.js";
import { EmailFinePrint, EmailText } from "./components/email-text.js";
import { createReactEmailDocumentRenderer } from "./email-document-renderer.js";
import { createEmailTemplateRegistry } from "./email-template-registry.js";
import { defineEmailTemplate } from "./email-template.js";
import { EmailThemeProvider } from "./email-theme-context.js";
import type { EmailThemeOverrides } from "./email-theme-overrides.js";
import { emailTheme } from "./email-theme.js";
import { createEmailTemplateRenderer, renderEmailTemplate } from "./render-email-template.js";

const LINK = "https://app.example/orders/1";

const THEME: EmailThemeOverrides = {
  color: {
    primary: "#112233",
    link: "#223344",
    success: "#334455",
    muted: "#445566",
    foreground: "#556677",
    mutedForeground: "#667788",
    card: "#778899",
  },
  font: { sans: "Georgia, serif", mono: "Courier, monospace" },
  cardWidth: 520,
};

const template = defineEmailTemplate({
  name: "email-templates.theme-test",
  description: "A template holding every component whose style follows the theme.",
  props: z.object({}),
  subject: () => "Theme",
  body: () => (
    <>
      <EmailHeading>Heading</EmailHeading>
      <EmailText>Copy</EmailText>
      <EmailBadge tone="success">Ready</EmailBadge>
      <EmailDataTable rows={[{ label: "Order", value: "1" }]} />
      <EmailCode code="4F7QK2" />
      <EmailButton href={LINK}>View</EmailButton>
      <EmailLink href={LINK}>Order</EmailLink>
      <EmailFinePrint>Fine print</EmailFinePrint>
    </>
  ),
  samples: { default: {} },
});

function expectThemed(html: string): void {
  expect(html).toContain("background-color:#112233");
  expect(html).toContain("color:#223344");
  expect(html).toContain("border:1px solid #334455");
  expect(html).toContain("background-color:#445566");
  expect(html).toContain("color:#556677");
  expect(html).toContain("color:#667788");
  expect(html).toContain("background-color:#778899");
  expect(html).toContain("max-width:520px");
  expect(html).toContain("Georgia, serif");
  expect(html).toContain("Courier, monospace");
  for (const replaced of [emailTheme.color.primary, emailTheme.color.link, emailTheme.color.success]) {
    expect(html).not.toContain(replaced);
  }
  expect(html).not.toContain("IBM Plex");
}

describe("theme overrides", () => {
  it("leave the default palette in place when none are given", async () => {
    const { html } = await renderEmailTemplate(template, {});

    expect(html).toContain(`background-color:${emailTheme.color.primary}`);
    expect(html).toContain(`color:${emailTheme.color.link}`);
    expect(html).toContain(`max-width:${emailTheme.cardWidth}px`);
  });

  it("reach every component when stated on the branding of one render", async () => {
    const { html } = await renderEmailTemplate(template, {}, { theme: THEME });

    expectThemed(html);
  });

  it.each([
    ["renderer options", { theme: THEME }, false],
    ["composed branding", { branding: { theme: THEME } }, false],
    ["bare branding", { theme: THEME, footerLogo: { src: LINK, alt: "Publisher", width: 1, height: 1 } }, true],
  ])("apply from %s", async (_name, setup, expectsFooterLogo) => {
    const render = createEmailTemplateRenderer(createReactEmailDocumentRenderer(), setup);
    const { html } = await render(template, {});

    expectThemed(html);
    if (expectsFooterLogo) {
      expect(html).toContain('alt="Publisher"');
    }
  });

  it("preserves bare branding with only a footerLogo", async () => {
    const render = createEmailTemplateRenderer(createReactEmailDocumentRenderer(), {
      footerLogo: { src: LINK, alt: "FooterMark", width: 1, height: 1 },
    });

    const { html } = await render(template, {});

    expect(html).toContain('alt="FooterMark"');
  });

  it("let the more specific statement win, token by token", async () => {
    const render = createEmailTemplateRenderer(createReactEmailDocumentRenderer(), {
      branding: { theme: { color: { primary: "#010101", link: "#020202", card: "#030303" } } },
      theme: { color: { primary: "#040404", link: "#050505" } },
    });

    const { html } = await render(template, {}, { theme: { color: { primary: "#060606" } } });

    expect(html).toContain("background-color:#060606");
    expect(html).toContain("color:#050505");
    expect(html).toContain("background-color:#030303");
  });

  it("reach a registry's sample render", async () => {
    const registry = createEmailTemplateRegistry([componentShowcaseEmailTemplate], { theme: THEME });

    const rendered = await registry.find(componentShowcaseEmailTemplate.name)?.renderSample("default");

    expect(rendered?.html).toContain("background-color:#112233");
  });

  it("layer onto the surrounding theme when a provider is nested", async () => {
    const html = await render(
      <EmailThemeProvider theme={{ color: { primary: "#112233", link: "#223344" } }}>
        <EmailThemeProvider theme={{ color: { link: "#998877" } }}>
          <EmailButton href={LINK}>View</EmailButton>
          <EmailLink href={LINK}>Order</EmailLink>
        </EmailThemeProvider>
      </EmailThemeProvider>,
    );

    expect(html).toContain("background-color:#112233");
    expect(html).toContain("color:#998877");
  });
});
