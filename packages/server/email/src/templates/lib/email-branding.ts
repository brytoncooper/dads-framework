import type { EmailThemeOverrides } from "./email-theme-overrides.js";

/** Dimensions in display pixels. Use an image served over HTTPS. */
export type EmailLogo = {
  readonly src: string;
  readonly alt: string;
  readonly width: number;
  readonly height: number;
};

/** The application's optional header and footer marks, and its theme tokens. */
export type EmailBranding = {
  readonly headerLogo?: EmailLogo;
  readonly footerLogo?: EmailLogo;
  /** Applied by the template renderer and registry, not by a component rendered on its own. */
  readonly theme?: EmailThemeOverrides;
};
