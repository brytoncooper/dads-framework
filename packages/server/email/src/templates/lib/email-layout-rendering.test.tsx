/**
 * The three documents a template can render into: the built-in frame, an
 * application's own frame, and none at all.
 */
import { Body, Head, Html, Text } from "@react-email/components";
import { describe, expect, it } from "vitest";
import { z } from "zod";

import { EmailButton } from "./components/email-button.js";
import type { EmailLayoutComponent, EmailLayoutProps } from "./components/email-layout.js";
import type { EmailBranding } from "./email-branding.js";
import { createReactEmailDocumentRenderer } from "./email-document-renderer.js";
import { createEmailTemplateRegistry } from "./email-template-registry.js";
import { defineEmailTemplate, type EmailTemplateLayout } from "./email-template.js";
import { useEmailTheme } from "./email-theme-context.js";
import { createEmailTemplateRenderer, renderEmailTemplate } from "./render-email-template.js";

const branding: EmailBranding = {
  headerLogo: { src: "https://app.example/header.png", alt: "Application", width: 1, height: 1 },
};

function noticeTemplate(layout?: EmailTemplateLayout) {
  return defineEmailTemplate({
    name: "email-templates.layout-test",
    description: "A template that exists only to be framed by a layout.",
    props: z.object({ name: z.string().min(1).meta({ description: "Who the message greets" }) }),
    subject: ({ name }) => `Notice for ${name}`,
    preview: () => "Preview line",
    ...(layout === undefined ? {} : { layout }),
    body: ({ name }) => <Text>{name}</Text>,
    samples: { default: { name: "Dana" } },
  });
}

/** A frame that writes down what it was handed, in attributes a test can read. */
function recordingLayout(marker: string): EmailLayoutComponent {
  return function RecordingLayout({ subject, preview, branding: given, children }: EmailLayoutProps) {
    const { color } = useEmailTheme();
    return (
      <Html>
        <Head />
        <Body
          data-marker={marker}
          data-subject={subject}
          data-preview={preview}
          data-logo={given?.headerLogo?.alt}
          style={{ backgroundColor: color.brand }}
        >
          {children}
        </Body>
      </Html>
    );
  };
}

function documentRoots(html: string): number {
  return html.match(/<html/g)?.length ?? 0;
}

describe("a composed layout", () => {
  const renderComposed = createEmailTemplateRenderer(createReactEmailDocumentRenderer(), {
    branding,
    layout: recordingLayout("composed"),
    theme: { color: { brand: "#abcdef" } },
  });

  it.each([undefined, "default" as const])("frames a template whose layout is %s", async (layout) => {
    const { html, text } = await renderComposed(noticeTemplate(layout), { name: "Dana" });

    expect(html).toContain('data-marker="composed"');
    expect(html).toContain('data-subject="Notice for Dana"');
    expect(html).toContain('data-preview="Preview line"');
    expect(html).toContain('data-logo="Application"');
    expect(html).toContain("background-color:#abcdef");
    expect(documentRoots(html)).toBe(1);
    expect(text).toContain("Dana");
  });

  it("is handed the branding given to one render", async () => {
    const { html } = await renderComposed(
      noticeTemplate(),
      { name: "Dana" },
      { headerLogo: { src: "https://app.example/other.png", alt: "Tenant", width: 1, height: 1 } },
    );

    expect(html).toContain('data-logo="Tenant"');
  });

  it("gives way to a template's own layout", async () => {
    const { html } = await renderComposed(noticeTemplate(recordingLayout("own")), { name: "Dana" });

    expect(html).toContain('data-marker="own"');
    expect(html).not.toContain('data-marker="composed"');
    expect(documentRoots(html)).toBe(1);
  });

  it("still refuses props the template does not accept", async () => {
    await expect(renderComposed(noticeTemplate(), { name: "" })).rejects.toThrow(/email-templates\.layout-test/);
  });

  it("frames a registry's sample render", async () => {
    const registry = createEmailTemplateRegistry([noticeTemplate()], {
      branding,
      layout: recordingLayout("registry"),
    });

    const rendered = await registry.find("email-templates.layout-test")?.renderSample("default");

    expect(rendered?.html).toContain('data-marker="registry"');
    expect(rendered?.html).toContain('data-logo="Application"');
  });

  it("is not needed for a registry built with bare branding", async () => {
    const registry = createEmailTemplateRegistry([noticeTemplate()], branding);

    const rendered = await registry.find("email-templates.layout-test")?.renderSample("default");

    expect(rendered?.html).toContain('src="https://app.example/header.png"');
  });
});

describe('layout: "none"', () => {
  function StandaloneDocument({ name }: { readonly name: string }) {
    const { color } = useEmailTheme();
    return (
      <Html lang="fr">
        <Head />
        <Body style={{ backgroundColor: color.brand }}>
          <Text>{name}</Text>
          <EmailButton href="https://app.example/">Open</EmailButton>
        </Body>
      </Html>
    );
  }

  const standalone = defineEmailTemplate({
    name: "email-templates.standalone-test",
    description: "A template that writes its whole document itself.",
    layout: "none",
    props: z.object({ name: z.string().meta({ description: "Who the message greets" }) }),
    subject: ({ name }) => `Notice for ${name}`,
    body: ({ name }) => <StandaloneDocument name={name} />,
    samples: { default: { name: "Dana" } },
  });

  it("renders the body as the only document, under the theme", async () => {
    const render = createEmailTemplateRenderer(createReactEmailDocumentRenderer(), {
      layout: recordingLayout("composed"),
      theme: { color: { brand: "#abcdef", primary: "#112233" } },
    });

    const { html, text } = await render(standalone, { name: "Dana" });

    expect(documentRoots(html)).toBe(1);
    expect(html.trimStart()).toMatch(/^<!DOCTYPE|^<html\b/i);
    expect(html).not.toContain("<none");
    expect(html).toContain('lang="fr"');
    expect(html).not.toContain("data-marker");
    expect(html).toContain("background-color:#abcdef");
    expect(html).toContain("background-color:#112233");
    expect(text).toContain("Dana");
  });

  it("does not synthesize a branding object when composed with only a theme or layout", async () => {
    let receivedBranding: EmailBranding | undefined = branding;
    function CapturingLayout({ branding: given, children }: EmailLayoutProps) {
      receivedBranding = given;
      return (
        <Html>
          <Head />
          <Body>{children}</Body>
        </Html>
      );
    }

    const render = createEmailTemplateRenderer(createReactEmailDocumentRenderer(), {
      theme: { color: { brand: "#abcdef" } },
    });
    await render(noticeTemplate(CapturingLayout), { name: "Dana" });

    expect(receivedBranding).toBeUndefined();
  });

  it("is not wrapped in the built-in layout either", async () => {
    const { html } = await renderEmailTemplate(standalone, { name: "Dana" });

    expect(documentRoots(html)).toBe(1);
    expect(html).not.toContain("<title>");
  });

  it("registers and renders its sample like any other template", async () => {
    const registry = createEmailTemplateRegistry([standalone]);

    const rendered = await registry.find(standalone.name)?.renderSample("default");

    expect(rendered?.subject).toBe("Notice for Dana");
    expect(documentRoots(rendered?.html ?? "")).toBe(1);
  });
});
