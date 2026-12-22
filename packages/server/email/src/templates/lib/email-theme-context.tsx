/** How the theme reaches a component: through React context, never a module global. */
import React, { createContext, useContext } from "react";
import type { ReactElement, ReactNode } from "react";

import { layerEmailTheme, type EmailThemeOverrides } from "./email-theme-overrides.js";
import { emailTheme, type EmailTheme } from "./email-theme.js";

const EmailThemeContext = createContext<EmailTheme>(emailTheme);

export type EmailThemeProviderProps = {
  /** Applied over the surrounding theme, which is the default at the root. */
  readonly theme?: EmailThemeOverrides | undefined;
  readonly children: ReactNode;
};

export function EmailThemeProvider({ theme, children }: EmailThemeProviderProps): ReactElement {
  const surrounding = useContext(EmailThemeContext);
  return (
    <EmailThemeContext.Provider value={layerEmailTheme(surrounding, theme)}>{children}</EmailThemeContext.Provider>
  );
}

/** The theme in force where the calling component renders. */
export function useEmailTheme(): EmailTheme {
  return useContext(EmailThemeContext);
}
