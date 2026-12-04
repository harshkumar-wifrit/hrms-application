export type TemplatePart = { kind: "text"; value: string } | { kind: "field"; name: string } | { kind: "conditional"; name: string; parts: TemplatePart[] };

const tag = /\{\{\s*([#/]?)\s*([A-Za-z][A-Za-z0-9_]*)\s*\}\}/g;

/** Parses only the language the renderer supports. Anything ambiguous stays in advanced mode. */
export function parseVisualTemplate(source: string, allowed: readonly string[]): TemplatePart[] | null {
  const parse = (input: string, inside = false): TemplatePart[] | null => {
    const parts: TemplatePart[] = [];
    let position = 0;
    tag.lastIndex = 0;
    const matches = [...input.matchAll(tag)];
    for (let index = 0; index < matches.length; index++) {
      const match = matches[index]!;
      const offset = match.index!;
      const before = input.slice(position, offset);
      if (before.includes("{{") || before.includes("}}")) return null;
      if (before) parts.push({ kind: "text", value: before });
      const kind = match[1];
      const name = match[2]!;
      if (!allowed.includes(name) || kind === "/") return null;
      if (kind === "#") {
        if (inside) return null;
        const close = matches[index + 1] && matches.slice(index + 1).findIndex((candidate) => candidate[1] === "/" && candidate[2] === name);
        if (close === undefined || close < 0) return null;
        const closeIndex = index + 1 + close;
        const end = matches[closeIndex]!;
        const inner = parse(input.slice(offset + match[0].length, end.index!), true);
        if (!inner) return null;
        parts.push({ kind: "conditional", name, parts: inner });
        position = end.index! + end[0].length;
        index = closeIndex;
      } else {
        parts.push({ kind: "field", name });
        position = offset + match[0].length;
      }
    }
    const tail = input.slice(position);
    if (tail.includes("{{") || tail.includes("}}")) return null;
    if (tail) parts.push({ kind: "text", value: tail });
    return parts;
  };
  const parts = parse(source);
  return parts && serializeVisualTemplate(parts) === source ? parts : null;
}

export function serializeVisualTemplate(parts: readonly TemplatePart[]): string {
  return parts.map((part) => part.kind === "text" ? part.value : part.kind === "field" ? `{{${part.name}}}` : `{{#${part.name}}}${serializeVisualTemplate(part.parts)}{{/${part.name}}}`).join("");
}

/**
 * What the editor's DOM text becomes in the stored text. A contenteditable inserts U+00A0 for a typed double space and
 * the clipboard may carry CRLF on Windows; neither is meant to reach the saved template, so both are normalised here.
 */
export function normaliseEditorText(text: string): string {
  return text.replace(/ /g, " ").replace(/\r\n?/g, "\n");
}

export function insertVisualField(parts: readonly TemplatePart[], index: number, name: string): TemplatePart[] {
  return [...parts.slice(0, index), { kind: "field", name }, ...parts.slice(index)];
}

/** Drops one part (a variable chip, text or section) by its index; every other part is kept as it was. */
export function removePart(parts: readonly TemplatePart[], index: number): TemplatePart[] {
  return parts.filter((_, position) => position !== index);
}
