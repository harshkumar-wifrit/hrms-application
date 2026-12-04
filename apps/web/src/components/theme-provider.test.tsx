import { afterEach, describe, expect, it, vi } from "vitest";
import { renderToString } from "react-dom/server";

// The theme script must run from the server HTML (no flash of the wrong theme), and the
// copy React creates on the client must be a data block, or React warns "Encountered a
// script tag while rendering React component" whenever it re-renders the root on the client.
async function renderThemeScript(): Promise<string> {
  vi.resetModules();
  const { ThemeProvider } = await import("./theme-provider");
  const html = renderToString(<ThemeProvider>content</ThemeProvider>);
  const script = html.match(/<script\b[^>]*>/)?.[0];
  expect(script).toBeDefined();
  return script as string;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("ThemeProvider theme script", () => {
  it("is an executable script in the server HTML", async () => {
    const script = await renderThemeScript();
    expect(script).not.toMatch(/\btype=/);
  });

  it("is a data block when rendered on the client", async () => {
    vi.stubGlobal("window", {});
    const script = await renderThemeScript();
    expect(script).toContain('type="application/json"');
  });
});
