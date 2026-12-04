import { describe, expect, it } from "vitest";
import { checkTemplate, insertVariable, isTimeOfDay, priorityHint, priorityLabel, renderPreview, variableLabel } from "./notification-format";

const NT04 = ["requestType", "decision", "decidedBy", "reason"];
const SAMPLE = { requestType: "leave", decision: "approved", decidedBy: "Priya Mehta", reason: "Enjoy the break" };

describe("spec 45 template editor helpers", () => {
  it("previews with the server's renderer: sections, unknown names render as nothing, the email gets the portal link", () => {
    const preview = renderPreview(
      { subject: "Your {{requestType}}\nrequest was {{decision}}", body: "{{decidedBy}} {{decision}} it.{{#reason}} Reason: {{reason}}{{/reason}} {{salary}}" },
      "email",
      SAMPLE,
      NT04,
      "https://app.example.com",
    );
    expect(preview.subject).toBe("Your leave request was approved");
    expect(preview.body).toBe("Priya Mehta approved it. Reason: Enjoy the break\n\nOpen in the portal: https://app.example.com/notifications");
    expect(renderPreview({ subject: "T", body: "B" }, "in_app", SAMPLE, NT04, "https://x").body).toBe("B");
  });

  it("mirrors the server's refusals, naming the variable", () => {
    expect(checkTemplate({ subject: "Ok", body: "Fine {{decision}}" }, "NT-04", NT04)).toEqual({});
    expect(checkTemplate({ subject: "Hi {{employeeName}}", body: "x" }, "NT-04", NT04).subject).toMatch(/^\{\{employeeName\}\} is not available for NT-04/);
    expect(checkTemplate({ subject: "Ok", body: "{{netSalary}}" }, "NT-04", NT04).body).toMatch(/netSalary/);
    expect(checkTemplate({ subject: "Ok", body: "<b>x</b>" }, "NT-04", NT04).body).toMatch(/plain text/);
    expect(checkTemplate({ subject: "Ok", body: "{{#reason}} open" }, "NT-04", NT04).body).toMatch(/opened but not closed/);
    expect(checkTemplate({ subject: " ", body: "" }, "NT-04", NT04)).toEqual({ subject: "Enter a subject", body: "Enter the message" });
  });

  it("inserts a variable at the cursor, replacing a selection", () => {
    expect(insertVariable("Hello !", 6, 6, "decidedBy")).toEqual({ text: "Hello {{decidedBy}}!", cursor: 19 });
    expect(insertVariable("Hello WORLD", 6, 11, "x")).toEqual({ text: "Hello {{x}}", cursor: 11 });
    expect(insertVariable("abc", 99, 99, "x")).toEqual({ text: "abc{{x}}", cursor: 8 });
  });

  it("shows friendly details while preserving the exact supported placeholder", () => {
    expect(variableLabel("requesterName")).toBe("Employee name");
    expect(variableLabel("joiningDate")).toBe("Joining date");
    expect(variableLabel("futureEventName")).toBe("Future Event Name");
    expect(insertVariable("Hello ", 6, 6, "requesterName").text).toBe("Hello {{requesterName}}");
  });

  it("labels priorities without implying an admin can change them", () => {
    expect(priorityLabel("normal", true)).toBe("Normal · immediate");
    expect(priorityLabel("low", false)).toBe("Low");
    expect(priorityHint("urgent", true)).toMatch(/never held/);
    expect(priorityHint("low", false)).toMatch(/digest/);
  });

  it("recognises HH:MM", () => {
    expect(isTimeOfDay("08:30")).toBe(true);
    expect(isTimeOfDay("8:30")).toBe(false);
    expect(isTimeOfDay("24:00")).toBe(false);
  });
});
