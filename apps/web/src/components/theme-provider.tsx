"use client";

import { ThemeProvider as NextThemesProvider } from "next-themes";
import type { ComponentProps } from "react";

// next-themes renders an inline <script> that sets the theme class before first paint.
// It only runs from the server HTML: a copy React creates on the client (when hydration
// falls back to a client render) never executes, and React warns "Encountered a script
// tag while rendering React component" for it. Marking the client copy as a data block
// says exactly that; next-themes applies the theme from its own effect in that case. The
// script already carries suppressHydrationWarning, so the differing type does not
// mismatch, and next-themes uses the same server/client split for its nonce.
const themeScriptProps = {
  type: typeof window === "undefined" ? undefined : "application/json",
};

export function ThemeProvider({
  children,
  ...props
}: ComponentProps<typeof NextThemesProvider>) {
  return (
    <NextThemesProvider
      attribute="class"
      defaultTheme="system"
      enableSystem
      disableTransitionOnChange
      scriptProps={themeScriptProps}
      {...props}
    >
      {children}
    </NextThemesProvider>
  );
}
