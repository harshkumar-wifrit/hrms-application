// The template language for notifications (spec 30, NTF-001) — Mustache-style, and deliberately tiny.
//
//   {{name}}                     the variable's value, or nothing if it is empty
//   {{#name}}…{{/name}}          the text between, only when the variable is non-empty (no nesting)
//
// Nothing else renders: no helpers, no partials, no expressions. A template may only name the variables its
// notification type whitelists (`notification-types.ts`), and a whitelist can never contain a salary-type
// variable — that is how "no salary figures in email" is enforced by construction rather than by review.
// Pure functions, no imports, no database: the type registry, the service, the tests and (spec 45) the web editor's live
// preview all use them — one renderer, so a preview can never differ from what is sent.

export type TemplateValue = string | number | boolean | null | undefined;
export type TemplateData = Readonly<Record<string, TemplateValue>>;

const TOKEN = /\{\{\s*([#/]?)\s*([A-Za-z][A-Za-z0-9_]*)\s*\}\}/g;
const SECTION = /\{\{\s*#\s*([A-Za-z][A-Za-z0-9_]*)\s*\}\}([\s\S]*?)\{\{\s*\/\s*\1\s*\}\}/g;

/** The names a template mentions, in order of first use. Anything that looks like a tag but is not valid is not counted. */
export const variablesUsedBy = (text: string): string[] => {
  const seen = new Set<string>();
  for (const match of text.matchAll(TOKEN)) seen.add(match[2]!);
  return [...seen];
};

/** The variables `text` uses that `allowed` does not list — empty means the template is safe to store and render. */
export const disallowedVariables = (text: string, allowed: readonly string[]): string[] =>
  variablesUsedBy(text).filter((name) => !allowed.includes(name));

/** `{{#x}}` without `{{/x}}` (or the reverse) would render as literal text; refuse it when a template is saved. */
export const unbalancedSections = (text: string): string[] => {
  const opens = new Map<string, number>();
  const closes = new Map<string, number>();
  for (const match of text.matchAll(TOKEN)) {
    const [, kind, name] = match;
    if (kind === "#") opens.set(name!, (opens.get(name!) ?? 0) + 1);
    if (kind === "/") closes.set(name!, (closes.get(name!) ?? 0) + 1);
  }
  const names = new Set([...opens.keys(), ...closes.keys()]);
  return [...names].filter((name) => (opens.get(name) ?? 0) !== (closes.get(name) ?? 0));
};

const asText = (value: TemplateValue): string => (value === null || value === undefined || value === false ? "" : String(value));

/**
 * Renders `template` with `data`. A variable that is not in `allowed` renders as nothing, whatever `data` holds:
 * a stored override that predates a change to the whitelist cannot leak a value the type no longer permits.
 */
export const renderTemplate = (template: string, data: TemplateData, allowed: readonly string[]): string => {
  const value = (name: string): string => (allowed.includes(name) ? asText(data[name]) : "");

  const withSections = template.replace(SECTION, (_whole, name: string, inner: string) => (value(name).trim() === "" ? "" : inner));
  return withSections.replace(TOKEN, (_whole, kind: string, name: string) => (kind === "" ? value(name) : ""));
};

/** A subject is one line: a newline in a value must not be able to start another mail header. */
export const toSingleLine = (text: string): string => text.replace(/[\r\n\u2028\u2029]+/g, " ").replace(/\s{2,}/g, " ").trim();

// Notices and emails are plain text (spec 45): an email is sent as `text/plain` and the inbox renders text, so markup
// could never run — but it would show up as literal tags, and refusing it on save keeps a template from even looking
// like it carries a script or a disguised link.
const MARKUP = /<\s*\/?\s*[A-Za-z!][^>]*>|javascript\s*:|data\s*:\s*text\/html/i;

/** True when `text` contains an HTML/XML tag or a script URL. */
export const containsMarkup = (text: string): boolean => MARKUP.test(text);
