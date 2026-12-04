import { describe, expect, it } from "vitest";
import { normaliseEditorText, parseVisualTemplate, removePart, serializeVisualTemplate, insertVisualField, type TemplatePart } from "./visual-template";

const allowed = ["userName", "event", "expiresIn", "requestType", "itemList"];

/** Parse, then serialize: must give back exactly the stored text, or the parser must refuse it. */
const roundTrip = (source: string) => {
  const parts = parseVisualTemplate(source, allowed);
  return parts ? serializeVisualTemplate(parts) : null;
};

describe("visual notification templates — basics", () => {
  it("round trips fields and conditional content without changing the stored syntax", () => {
    const source = "Hello {{userName}},\n\n{{event}}.{{#expiresIn}} Expires in {{expiresIn}}.{{/expiresIn}}";
    expect(roundTrip(source)).toBe(source);
  });

  it("keeps multiple variables and repeated variables in order", () => {
    const source = "{{userName}} {{event}} {{userName}} {{event}}";
    const parts = parseVisualTemplate(source, allowed)!;
    expect(parts.filter((part) => part.kind === "field").map((part) => (part as { name: string }).name)).toEqual([
      "userName",
      "event",
      "userName",
      "event",
    ]);
    expect(roundTrip(source)).toBe(source);
  });

  it("inserts a variable at a position without changing the original parts", () => {
    const parts = parseVisualTemplate("Hello ", allowed)!;
    const inserted = insertVisualField(parts, 1, "userName");
    expect(serializeVisualTemplate(inserted)).toBe("Hello {{userName}}");
    expect(serializeVisualTemplate(parts)).toBe("Hello ");
  });

  it("inserts at a part boundary (the index is a part index, not a character offset)", () => {
    const parts = parseVisualTemplate("Hi {{userName}}, see you", allowed)!;
    expect(serializeVisualTemplate(insertVisualField(parts, 0, "event"))).toBe("{{event}}Hi {{userName}}, see you");
    expect(serializeVisualTemplate(insertVisualField(parts, 2, "event"))).toBe("Hi {{userName}}{{event}}, see you");
  });

  it("deletes a variable and keeps the surrounding text", () => {
    const parts = parseVisualTemplate("Hi {{userName}}, see you", allowed)!;
    const remaining: TemplatePart[] = parts.filter((part) => part.kind !== "field");
    expect(serializeVisualTemplate(remaining)).toBe("Hi , see you");
  });

  it("treats an empty message as a valid, empty template", () => {
    expect(parseVisualTemplate("", allowed)).toEqual([]);
    expect(roundTrip("")).toBe("");
  });

  it("keeps multiline messages, including blank lines and a trailing newline", () => {
    const source = "Dear {{userName}},\n\nFirst line.\n\nSecond line\n";
    expect(roundTrip(source)).toBe(source);
  });

  it("keeps special characters and punctuation as text", () => {
    const source = "Café — 100% & $& \\ (done) [ok] 'quoted' \"double\" {single} #tag";
    expect(roundTrip(source)).toBe(source);
  });
});

describe("visual notification templates — text from the editor's DOM and clipboard", () => {
  it("turns the non-breaking space a contenteditable inserts for a double space into a normal space", () => {
    expect(normaliseEditorText("Hi  there")).toBe("Hi  there");
    expect(roundTrip(normaliseEditorText("{{userName}} {{event}}"))).toBe("{{userName}} {{event}}");
  });

  it("stores Windows line endings as plain newlines", () => {
    expect(normaliseEditorText("One\r\nTwo\rThree\n")).toBe("One\nTwo\nThree\n");
  });

  it("leaves ordinary text, including special characters, unchanged", () => {
    const source = "Café — 100% & $& {{userName}} <b>";
    expect(normaliseEditorText(source)).toBe(source);
  });
});

describe("visual notification templates — conditional sections", () => {
  it("parses a conditional section with text and a field inside", () => {
    const parts = parseVisualTemplate("{{#expiresIn}}Expires {{expiresIn}}{{/expiresIn}}", allowed)!;
    expect(parts).toHaveLength(1);
    expect(parts[0]).toMatchObject({ kind: "conditional", name: "expiresIn" });
  });

  it("accepts an empty conditional section", () => {
    expect(roundTrip("A{{#expiresIn}}{{/expiresIn}}B")).toBe("A{{#expiresIn}}{{/expiresIn}}B");
  });

  it("refuses a section that opens inside another section", () => {
    expect(parseVisualTemplate("{{#event}}{{#expiresIn}}x{{/expiresIn}}{{/event}}", allowed)).toBeNull();
  });

  it("refuses a section that is never closed or closed with another name", () => {
    expect(parseVisualTemplate("{{#expiresIn}}x", allowed)).toBeNull();
    expect(parseVisualTemplate("{{#expiresIn}}x{{/event}}", allowed)).toBeNull();
  });

  it("refuses a close tag with no open tag", () => {
    expect(parseVisualTemplate("x{{/expiresIn}}", allowed)).toBeNull();
  });

  it("refuses a section whose variable is not whitelisted", () => {
    expect(parseVisualTemplate("{{#salary}}x{{/salary}}", allowed)).toBeNull();
  });
});

describe("visual notification templates — unsupported or unsafe syntax stays in advanced editing", () => {
  it("refuses legacy partials, comments, raw blocks, dotted names and unknown variables", () => {
    expect(parseVisualTemplate("{{>legacy}}", allowed)).toBeNull();
    expect(parseVisualTemplate("{{! comment }}", allowed)).toBeNull();
    expect(parseVisualTemplate("{{user.name}}", allowed)).toBeNull();
    expect(parseVisualTemplate("{{unknown}}", allowed)).toBeNull();
  });

  it("refuses a tag with inner spaces, because it would be rewritten on save", () => {
    expect(parseVisualTemplate("Hi {{ userName }}", allowed)).toBeNull();
  });

  it("refuses an unclosed or stray brace pair rather than guessing", () => {
    expect(parseVisualTemplate("{{userName", allowed)).toBeNull();
    expect(parseVisualTemplate("Hi }} there", allowed)).toBeNull();
    expect(parseVisualTemplate("{{}}", allowed)).toBeNull();
  });

  it("keeps HTML-looking text verbatim (the server refuses markup on save)", () => {
    const source = "<script>alert(1)</script> {{userName}}";
    expect(roundTrip(source)).toBe(source);
  });
});

describe("visual notification templates — existing saved templates", () => {
  it("parses the default texts used by the registry without loss", () => {
    const defaults = [
      "Action needed: {{requestType}} request from {{requesterName}}",
      "{{requesterName}} submitted a {{requestType}} request that is waiting for your decision.\n\nOpen it in the portal to review the details.",
      "Your daily summary: {{itemCount}} notices",
      "Here is what happened up to {{digestDate}}:\n\n{{itemList}}\n\nYou receive this summary instead of separate emails.",
    ];
    for (const source of defaults) {
      const withAllowed = [...allowed, "itemCount", "digestDate", "requesterName"];
      const parts = parseVisualTemplate(source, withAllowed);
      expect(parts, source).not.toBeNull();
      expect(serializeVisualTemplate(parts!)).toBe(source);
    }
  });

  it("keeps a single stray closing brace as text, matching what the renderer outputs", () => {
    const stored = "Your balance is {{expiresIn}} } left";
    expect(roundTrip(stored)).toBe(stored);
  });

  it("keeps triple braces as a literal brace around a field, matching the renderer", () => {
    expect(roundTrip("{{{userName}}}")).toBe("{{{userName}}}");
  });
});

describe("visual notification templates — removing one detail", () => {
  it("removes exactly the chosen variable and keeps the text on both sides", () => {
    const parts = parseVisualTemplate("Hello {{userName}}, your {{event}} is set.", allowed)!;
    const index = parts.findIndex((part) => part.kind === "field" && part.name === "event");
    expect(serializeVisualTemplate(removePart(parts, index))).toBe("Hello {{userName}}, your  is set.");
  });

  it("removes only the chosen one of two repeated variables", () => {
    const parts = parseVisualTemplate("{{event}} and {{event}}", allowed)!;
    expect(serializeVisualTemplate(removePart(parts, 2))).toBe("{{event}} and ");
  });

  it("removes a variable from inside an optional section without touching the section", () => {
    const parts = parseVisualTemplate("Hi.{{#expiresIn}}Ends {{expiresIn}}.{{/expiresIn}}", allowed)!;
    const section = parts[1] as Extract<TemplatePart, { kind: "conditional" }>;
    const inner = removePart(section.parts, 1);
    expect(serializeVisualTemplate([parts[0]!, { ...section, parts: inner }])).toBe("Hi.{{#expiresIn}}Ends .{{/expiresIn}}");
  });
});
