// Onboarding (spec 46): templates, joinings, module tasks and the joiner's own joining form. One fictional joiner,
// Diya Menon (EMP-0042), joins Engineering under Rohan Iyer on 10 Dec 2026; the company-wide template gives IT a
// laptop task three days before and Rohan a welcome meeting on the day. No protected value appears anywhere: bank and
// identity numbers show only their last four digits, as the API returns them.
import type { ResponseSample } from "../response-samples.js";
import { cuid, DEPARTMENTS, DESIGNATIONS, LEGAL_ENTITIES, PEOPLE, roleId, TODAY } from "./world.js";

const DIYA = { employeeId: cuid("employee:diya"), name: "Diya Menon", code: "EMP-0042" };
const JOINING_DATE = "2026-12-10";
const TEMPLATE_ID = cuid("onboarding-template:company");
const ITEMS = [
  {
    key: "laptop",
    title: "Prepare laptop and accounts",
    description: "Laptop imaged, email and VPN accounts created.",
    owner: { type: "role" as const, roleId: roleId("it_asset_manager") },
    dueOffsetDays: -3,
    reminderLeadDays: 2,
  },
  { key: "welcome", title: "Welcome meeting", description: null, owner: { type: "manager" as const }, dueOffsetDays: 0, reminderLeadDays: 1 },
];

const version = (number: number, status: "draft" | "published" | "superseded") => ({
  id: cuid(`onboarding-version:${number}`),
  version: number,
  status,
  items: ITEMS,
  changeReason: status === "draft" ? null : "Initial onboarding checklist",
  createdBy: PEOPLE.priya.name,
  createdAt: "2026-11-20T09:30:00.000Z",
  publishedBy: status === "draft" ? null : PEOPLE.priya.name,
  publishedAt: status === "draft" ? null : "2026-11-20T10:00:00.000Z",
});

const summary = { id: TEMPLATE_ID, name: "Company onboarding", matchType: "all", matchId: null, matchLabel: "Whole company", publishedVersion: 1, itemCount: 2, hasDraft: false, archived: false };
const detail = (versions = [version(1, "published")], overrides: Record<string, unknown> = {}) => ({ ...summary, ...overrides, versions });

const preview = {
  template: { id: TEMPLATE_ID, name: "Company onboarding", version: 1, matchLabel: "Whole company" },
  tasks: [
    { key: "laptop", title: "Prepare laptop and accounts", ownerLabel: "Everyone holding IT/Asset Manager", dueDate: "2026-12-07", reminderOn: "2026-12-05" },
    { key: "welcome", title: "Welcome meeting", ownerLabel: "The joiner's manager", dueDate: "2026-12-10", reminderOn: "2026-12-09" },
  ],
};

const joiner = (status: "pending" | "confirmed" | "cancelled", overrides: Record<string, unknown> = {}) => ({
  employeeId: DIYA.employeeId,
  name: DIYA.name,
  code: DIYA.code,
  department: DEPARTMENTS.engineering.name,
  designation: DESIGNATIONS.softwareEngineer.name,
  joiningDate: JOINING_DATE,
  status,
  formVerified: 3,
  formTotal: 10,
  formSubmitted: 2,
  tasksDone: 0,
  tasksTotal: status === "pending" ? 0 : 2,
  tasksOverdue: 0,
  ...overrides,
});

const item = (key: string, label: string, status: "not_started" | "submitted" | "verified" | "returned", extra: Record<string, unknown> = {}) => ({
  key,
  label,
  kind: key.startsWith("document:") ? "document" : "section",
  status,
  submittedAt: status === "not_started" ? null : "2026-12-01T08:15:00.000Z",
  verifiedAt: status === "verified" ? "2026-12-01T11:00:00.000Z" : null,
  returnedAt: status === "returned" ? "2026-12-01T11:05:00.000Z" : null,
  returnReason: status === "returned" ? "Add your graduation year" : null,
  hasData: status !== "not_started",
  ...extra,
});

const ITEM_VIEWS = [
  item("personal", "Personal details", "verified"),
  item("contact", "Contact", "verified"),
  item("addresses", "Addresses", "verified"),
  item("education", "Education", "returned"),
  item("emergency_contacts", "Emergency contacts", "submitted"),
  item("dependents", "Dependents", "not_started", { hasData: true }),
  item("bank", "Bank account", "submitted"),
  item("statutory", "Identity numbers", "not_started"),
  item(`document:${cuid("doctype:id_proof")}`, "Identity proof", "not_started"),
  item(`document:${cuid("doctype:address_proof")}`, "Address proof", "not_started"),
];

const task = (key: "laptop" | "welcome", overrides: Record<string, unknown> = {}) => ({
  id: cuid(`task:${key}`),
  title: key === "laptop" ? "Prepare laptop and accounts" : "Welcome meeting",
  description: key === "laptop" ? "Laptop imaged, email and VPN accounts created." : null,
  subject: { employeeId: DIYA.employeeId, name: DIYA.name, code: DIYA.code },
  owner: key === "laptop" ? { type: "role_pool", label: "IT/Asset Manager", fallback: false } : { type: "user", label: PEOPLE.rohan.name, fallback: false },
  dueDate: key === "laptop" ? "2026-12-07" : JOINING_DATE,
  status: "open",
  overdue: false,
  completedAt: null,
  completedBy: null,
  note: null,
  cancelReason: null,
  sourceType: "onboarding",
  link: null,
  canComplete: true,
  ...overrides,
});

const joinerDetail = (status: "pending" | "confirmed" | "cancelled", overrides: Record<string, unknown> = {}) => ({
  joiner: { ...joiner(status), cancelReason: status === "cancelled" ? "Accepted another offer" : null, probationEndDate: null, probationEndDateManual: false },
  formClosesOn: "2027-01-09",
  items: ITEM_VIEWS.map((view) => ({ ...view, canVerify: view.status === "submitted" })),
  bundle:
    status === "pending"
      ? null
      : {
          id: cuid("bundle:diya"),
          title: `Onboarding · ${DIYA.name}`,
          templateName: "Company onboarding",
          templateVersion: 1,
          tasks: [task("laptop", { canComplete: false, ...(status === "cancelled" ? { status: "cancelled", cancelReason: "Did not join: Accepted another offer" } : {}) }), task("welcome", { canComplete: false, ...(status === "cancelled" ? { status: "cancelled", cancelReason: "Did not join: Accepted another offer" } : {}) })],
        },
  preview: status === "pending" ? preview : null,
  actions: ["2 joining-form items are waiting for verification."],
  canConfirm: status === "pending",
  canCancel: status !== "cancelled",
  canReschedule: status !== "cancelled",
  ...overrides,
});

const myJoining = {
  employee: { id: DIYA.employeeId, name: DIYA.name, code: DIYA.code },
  joiningDate: JOINING_DATE,
  status: "pending",
  formClosesOn: "2027-01-09",
  formOpen: true,
  items: ITEM_VIEWS,
  values: {
    personal: { dateOfBirth: "1999-08-14", gender: "female", maritalStatus: "single", nationality: "Indian", fatherName: "Suresh Menon" },
    contact: { phone: "+91 98450 10042", personalEmail: "diya.menon@personal.example" },
    addresses: {
      currentAddress: { line1: "Flat 12, Palm Grove", line2: null, city: "Bengaluru", state: "Karnataka", postalCode: "560034", country: "India" },
      permanentAddress: null,
    },
    education: [{ level: "graduate", institution: "Example Institute of Technology", field: "Computer Science", yearFrom: 2017, yearTo: null, grade: null }],
    emergencyContacts: [{ name: "Suresh Menon", relationship: "Father", phone: "+91 98450 20042" }],
    dependents: [],
    dependentsRecordedByHr: false,
    bank: { bankName: "Demo Savings Bank", holderName: DIYA.name, accountLast4: "4821", status: "pending", effectiveFrom: JOINING_DATE },
    statutory: [],
  },
  documentTypes: [
    { id: cuid("doctype:address_proof"), name: "Address proof", requiresExpiry: false },
    { id: cuid("doctype:id_proof"), name: "Identity proof", requiresExpiry: false },
  ],
};

const document = {
  id: cuid("document:diya-id"),
  employeeId: DIYA.employeeId,
  type: { id: cuid("doctype:id_proof"), code: "id_proof", name: "Identity proof", sensitiveGroup: null },
  filename: "identity-proof.pdf",
  contentType: "application/pdf",
  sizeBytes: 182_311,
  status: "awaiting_upload",
};

const options = {
  entities: [{ id: LEGAL_ENTITIES.india.id, name: LEGAL_ENTITIES.india.name }],
  departments: [{ id: DEPARTMENTS.engineering.id, name: DEPARTMENTS.engineering.name }],
  designations: [{ id: DESIGNATIONS.softwareEngineer.id, name: DESIGNATIONS.softwareEngineer.name }],
  roles: [{ id: roleId("it_asset_manager"), name: "IT/Asset Manager" }],
  users: [{ id: PEOPLE.rohan.userId, name: PEOPLE.rohan.name }],
};

export const ONBOARDING_SAMPLES: Record<string, Record<string, ResponseSample>> = {
  "onboarding.listTemplates": { "200": { example: { items: [summary], options, joiningFormDays: 30 } } },
  "onboarding.createTemplate": { "201": { example: { item: detail([version(1, "draft")], { publishedVersion: null, itemCount: 0, hasDraft: true }) } } },
  "onboarding.previewTemplate": { "200": { example: preview } },
  "onboarding.getTemplate": { "200": { example: { item: detail([version(2, "draft"), version(1, "published")], { hasDraft: true }) } } },
  "onboarding.saveDraft": { "200": { example: { item: detail([version(2, "draft"), version(1, "published")], { hasDraft: true }) } } },
  "onboarding.discardDraft": { "200": { example: { item: detail() } } },
  "onboarding.publishDraft": { "200": { example: { item: detail([version(2, "published"), version(1, "superseded")], { publishedVersion: 2 }) } } },
  "onboarding.archiveTemplate": { "200": { example: { item: detail([version(1, "published")], { archived: true }) } } },
  "onboarding.updateSettings": { "200": { example: { joiningFormDays: 30 } } },
  "onboarding.listJoiners": { "200": { example: { items: [joiner("pending")], today: TODAY } } },
  "onboarding.getJoiner": { "200": { example: joinerDetail("pending") } },
  "onboarding.confirmJoining": { "200": { example: joinerDetail("confirmed") } },
  "onboarding.cancelJoining": { "200": { example: joinerDetail("cancelled") } },
  "onboarding.rescheduleJoining": { "200": { example: joinerDetail("pending") } },
  "onboarding.verifyItem": { "200": { example: joinerDetail("pending") } },
  "onboarding.returnItem": { "200": { example: joinerDetail("pending") } },
  "onboarding.setProbationEndDate": {
    "200": { example: joinerDetail("confirmed", { joiner: { ...joiner("confirmed"), cancelReason: null, probationEndDate: "2027-06-09", probationEndDateManual: true } }) },
  },
  "tasks.listMine": { "200": { example: { items: [task("laptop"), task("welcome", { canComplete: false })], today: TODAY } } },
  "tasks.complete": {
    "200": { example: { item: task("laptop", { status: "done", completedAt: "2026-12-06T12:00:00.000Z", completedBy: "Arjun Patel", note: "Laptop handed to the desk", canComplete: false }) } },
  },
  "essJoining.get": { "200": { example: myJoining } },
  "essJoining.saveSection": { "200": { example: myJoining } },
  "essJoining.submitItem": { "200": { example: myJoining } },
  "essJoining.requestUpload": {
    "201": {
      example: {
        item: document,
        upload: { method: "PUT", url: "https://storage.acme-technologies.example/upload/identity-proof", headers: { "Content-Type": "application/pdf" }, expiresAt: "2026-12-02T09:02:00.000Z" },
      },
    },
  },
  "essJoining.confirmUpload": { "200": { example: { item: { ...document, status: "pending_scan" } } } },
};
