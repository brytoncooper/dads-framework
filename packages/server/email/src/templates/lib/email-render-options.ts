/** What an application states once, where it builds a renderer or a registry. */
import type { EmailLayoutComponent } from "./components/email-layout.js";
import type { EmailBranding } from "./email-branding.js";
import type { EmailThemeOverrides } from "./email-theme-overrides.js";

export type EmailTemplateRenderOptions = {
  readonly branding?: EmailBranding | undefined;
  /** Wins over `branding.theme` token by token. */
  readonly theme?: EmailThemeOverrides | undefined;
  /** Frames every template that does not name a layout of its own. */
  readonly layout?: EmailLayoutComponent | undefined;
};

/** Accepts the options, or bare branding as earlier releases did. */
export function resolveEmailRenderOptions(
  setup?: EmailBranding | EmailTemplateRenderOptions,
): EmailTemplateRenderOptions {
  if (setup === undefined) return {};
  return isBareBranding(setup) ? { branding: setup } : setup;
}

/** Bare branding carries logo slots without the render-options wrapper keys. */
function isBareBranding(setup: EmailBranding | EmailTemplateRenderOptions): setup is EmailBranding {
  if ("branding" in setup || "layout" in setup) return false;
  return "headerLogo" in setup || "footerLogo" in setup;
}
