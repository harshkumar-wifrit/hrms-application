import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

// The committed local-development contract. The browser (apps/web) calls the API at NEXT_PUBLIC_API_URL, and the API
// only answers that origin's credentialed requests when WEB_ORIGIN is the web app's exact origin. If the documented
// API port and the API's own port ever disagree, login silently calls whatever else is listening on the old port
// (a stale server from another checkout answered 500 for exactly this reason). Pin them here.
const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../..");
const example = readFileSync(path.join(repoRoot, ".env.example"), "utf8");

const valueOf = (name: string): string | undefined => {
  const line = example.split(/\r?\n/).find((l) => l.startsWith(`${name}=`));
  return line?.slice(name.length + 1).trim();
};

describe("local development origin contract (.env.example)", () => {
  it("the web app's documented API URL points at the port the API listens on", () => {
    const apiPort = valueOf("API_PORT");
    const webApiUrl = example.match(/NEXT_PUBLIC_API_URL=(http:\/\/localhost:\d+)/)?.[1];

    expect(apiPort).toMatch(/^\d+$/);
    expect(webApiUrl).toBe(`http://localhost:${apiPort}`);
  });

  it("WEB_ORIGIN is the exact web origin: no path, no trailing slash, so CORS matches the browser's Origin header", () => {
    const webOrigin = valueOf("WEB_ORIGIN");

    expect(webOrigin).toBe("http://localhost:3000");
    expect(webOrigin).not.toMatch(/\/$/);
  });
});
