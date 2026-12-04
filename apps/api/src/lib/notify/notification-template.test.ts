import { describe, expect, it } from "vitest";
import { disallowedVariables, renderTemplate, toSingleLine, unbalancedSections, variablesUsedBy } from "./notification-template.js";

const allowed = ["name", "reason", "kind"] as const;

describe("variablesUsedBy / disallowedVariables (NTF-001)", () => {
  it("lists each variable once, in order of first use, including those inside sections", () => {
    expect(variablesUsedBy("Hi {{name}}, {{kind}} {{ name }}{{#reason}} because {{reason}}{{/reason}}")).toEqual(["name", "kind", "reason"]);
  });

  it("flags only the variables that are not whitelisted", () => {
    expect(disallowedVariables("{{name}} earns {{salary}} and {{#bonus}}{{amount}}{{/bonus}}", allowed)).toEqual(["salary", "bonus", "amount"]);
    expect(disallowedVariables("{{name}} {{kind}}", allowed)).toEqual([]);
  });

  it("reads a tag with spaces inside the braces, and ignores text that is not a tag", () => {
    expect(variablesUsedBy("{{ name }} and {name} and {{1bad}} and {{ }}")).toEqual(["name"]);
  });
});

describe("renderTemplate", () => {
  it("fills whitelisted variables", () => {
    expect(renderTemplate("{{name}} asked for {{kind}}.", { name: "Asha", kind: "leave" }, allowed)).toBe("Asha asked for leave.");
  });

  it("renders an empty or missing value as nothing", () => {
    expect(renderTemplate("[{{name}}][{{reason}}][{{kind}}]", { name: "", reason: null }, allowed)).toBe("[][][]");
  });

  it("renders numbers and true, but not false", () => {
    expect(renderTemplate("{{name}}|{{kind}}|{{reason}}", { name: 50, kind: true, reason: false }, allowed)).toBe("50|true|");
  });

  it("never renders a variable the type does not whitelist, whatever the data holds", () => {
    expect(renderTemplate("{{name}} {{salary}}", { name: "Asha", salary: 90000 }, allowed)).toBe("Asha ");
  });

  it("shows a section only when its variable is non-empty", () => {
    const template = "Declined.{{#reason}} Reason: {{reason}}{{/reason}}";
    expect(renderTemplate(template, { reason: "Overlaps the audit" }, allowed)).toBe("Declined. Reason: Overlaps the audit");
    expect(renderTemplate(template, { reason: "" }, allowed)).toBe("Declined.");
    expect(renderTemplate(template, { reason: "   " }, allowed)).toBe("Declined.");
    expect(renderTemplate(template, {}, allowed)).toBe("Declined.");
  });

  it("does not render a section whose variable is not whitelisted", () => {
    expect(renderTemplate("A{{#salary}}B{{/salary}}C", { salary: 1 }, allowed)).toBe("AC");
  });

  it("does not interpret a value that itself looks like a tag", () => {
    expect(renderTemplate("{{name}}", { name: "{{reason}} {{#kind}}x{{/kind}}" }, allowed)).toBe("{{reason}} {{#kind}}x{{/kind}}");
  });

  it("drops a stray section tag instead of printing it", () => {
    expect(renderTemplate("a {{#name}} b {{/reason}} c", { name: "x" }, allowed)).toBe("a  b  c");
  });
});

describe("unbalancedSections", () => {
  it("is empty for matched sections", () => {
    expect(unbalancedSections("{{#a}}x{{/a}} {{#b}}y{{/b}}")).toEqual([]);
  });

  it("names a section that is opened and not closed, or closed and not opened", () => {
    expect(unbalancedSections("{{#a}}x")).toEqual(["a"]);
    expect(unbalancedSections("x{{/b}}")).toEqual(["b"]);
  });
});

describe("toSingleLine", () => {
  it("turns a line break into a space so a value cannot start another mail header", () => {
    expect(toSingleLine("Hello\r\nBcc: someone@example.com")).toBe("Hello Bcc: someone@example.com");
    expect(toSingleLine("  a \n\n b  ")).toBe("a b");
  });
});
