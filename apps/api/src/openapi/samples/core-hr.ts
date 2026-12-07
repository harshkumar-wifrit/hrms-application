// Core HR: the organisation (departments, designations, legal entities, branches, cost centres), the employee directory
// and record, employment history, and bulk import/export. Every record is Acme's; Aarav Sharma (EMP-0014) is the
// employee the record samples show.
//
// The record (`GET /api/core-hr/employees/:id` and every section save) is shaped per caller by
// employee-record-service.ts: a section the caller's roles do not reach is ABSENT from the JSON, and masked values use
// the API's own rules — bank number and IFSC keep their last four characters, statutory ids their last four, a masked
// personal profile reads `••••••` with gender and marital status withheld, and masked dependents keep initials and the
// relationship only. The variants below are those real shapes, not invented ones.
import type { ResponseSample } from "../response-samples.js";
import { csvLine } from "../../modules/core-hr/import-csv.js";
import { apiError } from "./errors.js";
import {
  BRANCHES,
  centreRefOf,
  COST_CENTRES,
  cuid,
  DEPARTMENTS,
  DESIGNATIONS,
  employeeCodeRef,
  employeeRef,
  employeeRow,
  LEGAL_ENTITIES,
  PEOPLE,
  refOf,
  workEmail,
} from "./world.js";

const MASK = "••••••";

const DUPLICATE_PHONE = apiError("DUPLICATE_SUSPECTED", "This looks like EMP-0016, I***** Bose. Open that record, or confirm this is a different person and give a reason.", {
  details: { matches: [{ code: "EMP-0016", maskedName: "I***** Bose", matchedOn: ["phone"] }] },
});

// ─── Organisation ─────────────────────────────────────────────────────────────────────────────────

const legalEntity = (key: keyof typeof LEGAL_ENTITIES, employeeCount: number, status: "active" | "inactive" = "active") => {
  const entity = LEGAL_ENTITIES[key];
  return { id: entity.id, name: entity.name, legalName: entity.legalName, fiscalYearStartMonth: entity.fiscalYearStartMonth, status, employeeCount };
};

const branch = (key: keyof typeof BRANCHES, employeeCount: number, status: "active" | "inactive" = "active") => {
  const b = BRANCHES[key];
  return { id: b.id, name: b.name, code: b.code, address: b.address, status, legalEntity: refOf(b.legalEntity), employeeCount };
};

const costCentre = (key: keyof typeof COST_CENTRES, employeeCount: number, status: "active" | "inactive" = "active") => ({
  ...centreRefOf(COST_CENTRES[key]),
  status,
  employeeCount,
});

const orgItem = (unit: { id: string; name: string; employeeCount: number }) => ({ id: unit.id, name: unit.name, employeeCount: unit.employeeCount });

const inUse = (noun: string, count: number) =>
  apiError("CONFLICT", `This ${noun} has ${count} active employee${count === 1 ? "" : "s"}. Move them elsewhere or mark them exited before deactivating it.`);

// Feature 47: a department also shows its head (null when none is assigned); a designation never does.
const withHead = (resource: "departments" | "designations", item: Record<string, unknown>) => (resource === "departments" ? { ...item, head: null } : item);
const namedListSamples = (resource: "departments" | "designations", noun: string, items: { id: string; name: string; employeeCount: number }[], created: { id: string; name: string }) => ({
  [`${resource}.list`]: { 200: { example: { items: items.map((item) => withHead(resource, orgItem(item))) } } },
  [`${resource}.create`]: { 201: { example: { item: withHead(resource, { ...created, employeeCount: 0 }) } } },
  [`${resource}.rename`]: { 200: { example: { item: withHead(resource, orgItem(items[0]!)) } } },
  [`${resource}.delete`]: {
    409: {
      examples: {
        inUse: { summary: `The ${noun} still has employees`, value: apiError("CONFLICT", `This ${noun} is used by ${items[0]!.employeeCount} employees and can't be deleted.`) },
      },
    },
  },
});

const orgUnitSamples = <T>(resource: string, noun: string, list: T[], created: T, edited: T, deactivated: T, reactivated: T, blockedCount: number) => ({
  [`${resource}.list`]: { 200: { example: { items: list } } },
  [`${resource}.create`]: { 201: { example: { item: created } } },
  [`${resource}.update`]: { 200: { example: { item: edited } } },
  [`${resource}.deactivate`]: {
    200: { example: { item: deactivated } },
    409: { examples: { inUse: { summary: `Active employees are still on this ${noun}`, value: inUse(noun, blockedCount) } } },
  },
  [`${resource}.reactivate`]: { 200: { example: { item: reactivated } } },
});

// ─── The employee record ──────────────────────────────────────────────────────────────────────────

const PERSONAL = {
  dateOfBirth: "1997-08-21",
  gender: "male",
  personalEmail: "aarav.sharma.home@mail.example",
  maritalStatus: "married",
  nationality: "Indian",
  fatherName: "Ramesh Sharma",
  currentAddress: { line1: "Flat 302, Lakeside Residency", line2: "Varthur Road", city: "Bengaluru", state: "Karnataka", postalCode: "560087", country: "India" },
  permanentAddress: { line1: "14 Civil Lines", line2: null, city: "Jaipur", state: "Rajasthan", postalCode: "302006", country: "India" },
};

const MASKED_PERSONAL = {
  dateOfBirth: MASK,
  gender: null,
  personalEmail: MASK,
  maritalStatus: null,
  nationality: MASK,
  fatherName: MASK,
  currentAddress: { line1: MASK, line2: MASK, city: MASK, state: MASK, postalCode: MASK, country: MASK },
  permanentAddress: { line1: MASK, line2: null, city: MASK, state: MASK, postalCode: MASK, country: MASK },
};

const EDUCATION = [
  { id: cuid("edu:aarav:btech"), level: "graduate", institution: "Rajasthan Technical University", field: "Computer Science and Engineering", yearFrom: 2015, yearTo: 2019, grade: "8.4 CGPA" },
];

const EMERGENCY_CONTACTS = [{ id: cuid("contact:aarav:meera"), name: "Meera Sharma", relationship: "Spouse", phone: "+91 98290 55102" }];

const DEPENDENTS = [
  { id: cuid("dependent:aarav:meera"), name: "Meera Sharma", relationship: "Spouse", phone: "+91 98290 55102", dateOfBirth: "1998-02-11", isMedicalRelevant: true },
  { id: cuid("dependent:aarav:kamla"), name: "Kamla Sharma", relationship: "Mother", phone: null, dateOfBirth: "1968-11-03", isMedicalRelevant: true },
];
const MASKED_DEPENDENTS = [
  { id: DEPENDENTS[0]!.id, name: "M**** Sharma", relationship: "Spouse", phone: null, dateOfBirth: null, isMedicalRelevant: null },
  { id: DEPENDENTS[1]!.id, name: "K**** Sharma", relationship: "Mother", phone: null, dateOfBirth: null, isMedicalRelevant: null },
];

// Ordered as the service orders them: primary first, then newest effective date. The `pending` account is the one
// Aarav's open self-service request created; it becomes primary only when the request is approved.
const BANK_ACCOUNTS = [
  { id: cuid("bank:aarav:primary"), accountNumber: "50100234566789", ifsc: "EXMP0004102", accountLast4: "6789", bankName: "Example Bank", holderName: "Aarav Sharma", isPrimary: true, status: "active", effectiveFrom: "2026-05-04", bankBranch: "MI Road", bankBranchAddress: "12 MI Road, Jaipur", accountType: "savings" },
  { id: cuid("bank:aarav:pending"), accountNumber: "002301554321", ifsc: "DEMO0000215", accountLast4: "4321", bankName: "Demo Savings Bank", holderName: "Aarav Sharma", isPrimary: false, status: "pending", effectiveFrom: "2027-01-01", bankBranch: null, bankBranchAddress: null, accountType: null },
];
const MASKED_BANK_ACCOUNTS = [
  { ...BANK_ACCOUNTS[0]!, accountNumber: "••••••••••6789", ifsc: "•••••••4102" },
  { ...BANK_ACCOUNTS[1]!, accountNumber: "••••••••4321", ifsc: "•••••••0215" },
];

const STATUTORY_IDS = [
  { id: cuid("statutory:aarav:pan"), type: "pan", idNumber: "AKZPS4821M", last4: "821M", expiresOn: null },
  { id: cuid("statutory:aarav:uan"), type: "uan", idNumber: "100912345678", last4: "5678", expiresOn: null },
];
const MASKED_STATUTORY_IDS = [
  { ...STATUTORY_IDS[0]!, idNumber: "••••••821M" },
  { ...STATUTORY_IDS[1]!, idNumber: "••••••••5678" },
];

const NO_EDIT = { core: false, notice: false, personal: false, education: false, emergencyContacts: false, dependents: false, bank: false, statutory: false };
const HR_EDIT = { core: true, notice: true, personal: true, education: true, emergencyContacts: true, dependents: true, bank: false, statutory: true };

/** Aarav's record as HR Admin sees it: no `field:bank` grant, so the bank section is absent. */
const hrView = (overrides: Record<string, unknown> = {}) => ({
  item: {
    ...employeeRow("aarav"),
    personal: PERSONAL,
    education: EDUCATION,
    emergencyContacts: EMERGENCY_CONTACTS,
    dependents: DEPENDENTS,
    statutoryIds: STATUTORY_IDS,
    fieldVisibility: { statutory_id: "full", medical: "full" },
    canEdit: HR_EDIT,
    isSelf: false,
    ...overrides,
  },
});

/** Aarav's record as Payroll Admin sees it: bank in full and editable; no personal profile, statutory or medical. */
const payrollView = (bankAccounts: unknown[] = BANK_ACCOUNTS) => ({
  item: {
    ...employeeRow("aarav"),
    bankAccounts,
    fieldVisibility: { bank: "full" },
    canEdit: { ...NO_EDIT, bank: true },
    isSelf: false,
  },
});

const RECORD_VARIANTS = {
  hrAdmin: {
    summary: "HR Admin: personal profile, statutory ids and dependents in full; bank section absent (HR Admin holds no `field:bank` grant)",
    value: hrView(),
  },
  payrollAdmin: {
    summary: "Payroll Admin: bank accounts in full (`field:bank`), the pending one included; no personal profile, statutory ids or dependents",
    value: payrollView(),
  },
  manager: {
    summary: "Manager (Aarav's reporting manager): directory fields only — every protected and personal section is absent",
    value: { item: { ...employeeRow("aarav"), fieldVisibility: {}, canEdit: NO_EDIT, isSelf: false } },
  },
  auditor: {
    summary: "Auditor: personal profile masked (education and contacts absent); bank, statutory ids and dependents masked",
    value: {
      item: {
        ...employeeRow("aarav"),
        personal: MASKED_PERSONAL,
        dependents: MASKED_DEPENDENTS,
        bankAccounts: MASKED_BANK_ACCOUNTS,
        statutoryIds: MASKED_STATUTORY_IDS,
        fieldVisibility: { bank: "masked", statutory_id: "masked", medical: "masked" },
        canEdit: NO_EDIT,
        isSelf: false,
      },
    },
  },
  employeeSelf: {
    summary: "Employee viewing their own record: personal profile and dependents in full; bank and identity numbers masked to the last four",
    value: {
      item: {
        ...employeeRow("aarav"),
        personal: PERSONAL,
        education: EDUCATION,
        emergencyContacts: EMERGENCY_CONTACTS,
        dependents: DEPENDENTS,
        bankAccounts: MASKED_BANK_ACCOUNTS,
        statutoryIds: MASKED_STATUTORY_IDS,
        fieldVisibility: { bank: "masked", statutory_id: "masked", medical: "full" },
        canEdit: NO_EDIT,
        isSelf: true,
      },
    },
  },
};

// ─── Employment history ───────────────────────────────────────────────────────────────────────────

const historyEvents = (withReasons: boolean) => [
  {
    id: cuid("event:aarav:promotion"),
    type: "promotion",
    effectiveDate: "2027-01-01",
    changes: [{ label: "Designation", from: "Software Engineer", to: "Senior Software Engineer" }],
    reason: withReasons ? "Annual review cycle 2026: promoted on performance rating 4/5" : null,
    recordedBy: "Priya Mehta",
    recordedAt: "2026-11-27T09:12:40.000Z",
    applied: false,
  },
  {
    id: cuid("event:aarav:manager"),
    type: "manager_change",
    effectiveDate: "2026-08-01",
    changes: [{ label: "Reporting manager", from: "Anita Rao", to: "Rohan Iyer" }],
    reason: withReasons ? "Moved to the Platform team under Rohan Iyer" : null,
    recordedBy: "Priya Mehta",
    recordedAt: "2026-07-29T06:40:02.000Z",
    applied: true,
  },
  {
    id: cuid("event:aarav:join"),
    type: "join",
    effectiveDate: "2026-05-04",
    changes: [
      { label: "Legal entity", from: null, to: "Acme Technologies India" },
      { label: "Branch", from: null, to: "Bengaluru HQ" },
      { label: "Department", from: null, to: "Engineering" },
      { label: "Designation", from: null, to: "Software Engineer" },
      { label: "Reporting manager", from: null, to: "Anita Rao" },
    ],
    reason: null,
    recordedBy: "Priya Mehta",
    recordedAt: "2026-05-04T04:31:15.000Z",
    applied: true,
  },
];

const DOTTED_LINE = { id: cuid("line:aarav:ishita"), kind: "dotted", manager: employeeRef("ishita"), effectiveFrom: "2026-09-01", effectiveTo: null };

// ─── Imports and exports ──────────────────────────────────────────────────────────────────────────

const BATCH_ID = cuid("import:december-joiners");
const FILE_NAME = "december-joiners.csv";
const EMPLOYEE_HEADERS = ["code", "name", "email", "phone", "joinedAt", "department", "designation", "legalEntity", "branch", "costCentre", "managerCode", "status"];
const NULL_COUNTS = { code: 25, name: 0, email: 0, phone: 3, joinedAt: 0, department: 0, designation: 0, legalEntity: 0, branch: 0, costCentre: 2, managerCode: 4, status: 25, pan: 25 };
const ISSUES = [
  { rowNumber: 7, column: "email", message: "This email is duplicated in the file or already exists." },
  { rowNumber: 19, column: "designation", message: "Designation was not found in this company." },
];
const CREATED = [
  { id: cuid("employee:ananya"), code: "EMP-0143", name: "Ananya Krishnan" },
  { id: cuid("employee:farhan"), code: "EMP-0144", name: "Farhan Qureshi" },
];
const csv = (rows: (string | number | null)[][]): string => `${rows.map((row) => csvLine(row)).join("\r\n")}\r\n`;

const batchStatus = (status: string, extra: Record<string, unknown>) => ({
  item: {
    id: BATCH_ID,
    fileName: FILE_NAME,
    kind: "employees",
    mode: "all_or_nothing",
    totalRows: 25,
    validRows: 0,
    invalidRows: 0,
    importedRows: 0,
    skippedRows: 0,
    nullCounts: NULL_COUNTS,
    failureMessage: null,
    createdAt: "2026-12-02T04:20:11.000Z",
    validatedAt: null,
    committedAt: null,
    status,
    ...extra,
  },
});

export const CORE_HR_SAMPLES: Record<string, Record<string, ResponseSample>> = {
  // ─── Departments and designations ───────────────────────────────────────────────────────────────

  ...namedListSamples("departments", "department", [DEPARTMENTS.engineering, DEPARTMENTS.finance, DEPARTMENTS.humanResources, DEPARTMENTS.sales], { id: cuid("dept:customer-success"), name: "Customer Success" }),
  ...namedListSamples(
    "designations",
    "designation",
    [DESIGNATIONS.softwareEngineer, DESIGNATIONS.chiefPeopleOfficer, DESIGNATIONS.engineeringManager, DESIGNATIONS.financeExecutive, DESIGNATIONS.hrManager, DESIGNATIONS.internalAuditor, DESIGNATIONS.payrollSpecialist, DESIGNATIONS.salesExecutive, DESIGNATIONS.seniorSoftwareEngineer],
    { id: cuid("des:data-analyst"), name: "Data Analyst" },
  ),

  // ─── Legal entities, branches, cost centres ─────────────────────────────────────────────────────

  ...orgUnitSamples(
    "legalEntities",
    "legal entity",
    [legalEntity("india", 136), legalEntity("singapore", 6)],
    { ...legalEntity("singapore", 0) },
    { ...legalEntity("india", 136), legalName: "Acme Technologies India Pvt. Ltd." },
    legalEntity("singapore", 0, "inactive"),
    legalEntity("singapore", 0),
    6,
  ),
  ...orgUnitSamples(
    "branches",
    "branch",
    [branch("bengaluru", 118), branch("pune", 18), branch("singapore", 6)],
    branch("pune", 0),
    { ...branch("pune", 18), address: "Tower C, 12 Baner Road, Pune, Maharashtra 411045" },
    branch("singapore", 0, "inactive"),
    branch("singapore", 0),
    18,
  ),
  ...orgUnitSamples(
    "costCentres",
    "cost centre",
    [costCentre("operations", 23), costCentre("engineering", 71), costCentre("corporate", 48)],
    costCentre("operations", 0),
    { ...costCentre("corporate", 48), name: "Corporate and Shared Services" },
    costCentre("operations", 0, "inactive"),
    costCentre("operations", 0),
    23,
  ),

  // ─── Employees ──────────────────────────────────────────────────────────────────────────────────

  "employees.options": {
    200: {
      example: {
        departments: [DEPARTMENTS.engineering, DEPARTMENTS.finance, DEPARTMENTS.humanResources, DEPARTMENTS.sales].map(refOf),
        designations: [DESIGNATIONS.softwareEngineer, DESIGNATIONS.engineeringManager, DESIGNATIONS.financeExecutive, DESIGNATIONS.hrManager, DESIGNATIONS.seniorSoftwareEngineer].map(refOf),
        legalEntities: [
          { ...refOf(LEGAL_ENTITIES.india), active: true },
          { ...refOf(LEGAL_ENTITIES.singapore), active: true },
        ],
        branches: [
          { ...refOf(BRANCHES.bengaluru), legalEntityId: LEGAL_ENTITIES.india.id, active: true },
          { ...refOf(BRANCHES.pune), legalEntityId: LEGAL_ENTITIES.india.id, active: true },
          { ...refOf(BRANCHES.singapore), legalEntityId: LEGAL_ENTITIES.singapore.id, active: true },
        ],
        costCentres: [
          { ...centreRefOf(COST_CENTRES.operations), active: true },
          { ...centreRefOf(COST_CENTRES.engineering), active: true },
          { ...centreRefOf(COST_CENTRES.corporate), active: true },
        ],
      },
    },
  },

  "employees.searchManagers": {
    200: { example: { items: [employeeCodeRef("rohan"), employeeCodeRef("priya")] } },
  },

  "employees.list": {
    200: {
      examples: {
        hrAdmin: {
          summary: "HR Admin (`employee:read` at `all`): the whole company, 142 active employees",
          value: { items: [employeeRow("anita"), employeeRow("priya"), employeeRow("rohan"), employeeRow("aarav")], total: 142, page: 1, pageSize: 25 },
        },
        manager: {
          summary: "Manager (`team`): only the people in their reporting chain",
          value: { items: [employeeRow("aarav"), employeeRow("ishita")], total: 2, page: 1, pageSize: 25 },
        },
        exited: {
          summary: "`status=exited`: people who have left keep their last department, designation and manager",
          value: { items: [employeeRow("neha", { status: "exited" })], total: 1, page: 1, pageSize: 25 },
        },
      },
    },
  },

  "employees.export": {
    200: {
      example: csv([
        ["code", "name", "email", "phone", "joinedAt", "status", "department", "designation", "legalEntity", "branch", "costCentre", "manager"],
        ...(["anita", "priya", "rohan", "aarav"] as const).map((key) => {
          const p = PEOPLE[key];
          return [p.code, p.name, p.email, p.phone, p.joinedAt, "active", p.department.name, p.designation.name, p.branch.legalEntity.name, p.branch.name, p.costCentre.code, p.managerKey ? PEOPLE[p.managerKey as keyof typeof PEOPLE].name : null];
        }),
      ]),
    },
  },

  "employees.get": { 200: { examples: RECORD_VARIANTS } },

  "employees.codePreview": {
    200: {
      examples: {
        fromPolicy: { summary: "An `employee_id_format` version is in force and typed codes are not allowed", value: { manualAllowed: false, nextCode: "EMP-0145", fromPolicy: true } },
        noPolicy: { summary: "No format published yet: built-in defaults, and a typed code is accepted", value: { manualAllowed: true, nextCode: "EMP-0145", fromPolicy: false } },
      },
    },
  },

  "employees.create": {
    201: {
      example: {
        item: {
          id: cuid("employee:ananya"),
          code: "EMP-0143",
          name: "Ananya Krishnan",
          email: workEmail("Ananya", "Krishnan"),
          phone: "+91 98450 10143",
          joinedAt: "2026-12-07",
          status: "active",
          department: refOf(DEPARTMENTS.engineering),
          designation: refOf(DESIGNATIONS.softwareEngineer),
          legalEntity: refOf(LEGAL_ENTITIES.india),
          branch: refOf(BRANCHES.bengaluru),
          costCentre: centreRefOf(COST_CENTRES.engineering),
          manager: employeeRef("rohan"),
        },
      },
    },
    409: {
      examples: {
        duplicateSuspected: {
          summary: "The phone or work email is already used by another employee; resend with `acknowledgeDuplicate: true` and a `duplicateReason`",
          value: DUPLICATE_PHONE,
        },
      },
    },
  },

  "employees.onboard": {
    201: {
      example: {
        item: {
          id: cuid("employee:ananya"),
          code: "EMP-0143",
          name: "Ananya Krishnan",
          email: workEmail("Ananya", "Krishnan"),
          phone: "+91 98450 10143",
          joinedAt: "2026-12-07",
          status: "active",
          department: refOf(DEPARTMENTS.engineering),
          designation: refOf(DESIGNATIONS.softwareEngineer),
          legalEntity: refOf(LEGAL_ENTITIES.india),
          branch: refOf(BRANCHES.bengaluru),
          costCentre: centreRefOf(COST_CENTRES.engineering),
          manager: employeeRef("rohan"),
        },
      },
    },
    409: {
      examples: {
        duplicateSuspected: {
          summary: "The phone or work email is already used by another employee; nothing is created. Resend with `acknowledgeDuplicate: true` and a `duplicateReason`",
          value: DUPLICATE_PHONE,
        },
      },
    },
  },

  "employees.update": {
    200: { example: { item: { ...employeeRow("aarav"), phone: "+91 98450 22014" } } },
    409: { examples: { duplicateSuspected: { summary: "The changed phone or work email is another employee's", value: DUPLICATE_PHONE } } },
  },

  "employees.asOf": {
    200: { examples: { beforeManagerChange: { summary: "`date=2026-07-15`: before the manager change of 1 August, Aarav reported to Anita Rao", value: { item: { ...employeeRow("aarav"), manager: employeeRef("anita") } } } } },
  },

  "employees.audit": {
    200: {
      example: {
        items: [
          {
            id: cuid("audit:aarav:create"),
            createdAt: "2026-05-04T04:31:15.000Z",
            action: "employee.create",
            actor: "Priya Mehta",
            changes: [
              { label: "Employee code", from: null, to: "EMP-0014" },
              { label: "Name", from: null, to: "Aarav Sharma" },
              { label: "Department", from: null, to: "Engineering" },
              { label: "Designation", from: null, to: "Software Engineer" },
            ],
          },
          {
            id: cuid("audit:aarav:event"),
            createdAt: "2026-07-29T06:40:02.000Z",
            action: "employee.event",
            actor: "Priya Mehta",
            changes: [{ label: "Reporting manager", from: "Anita Rao", to: "Rohan Iyer" }],
          },
          {
            id: cuid("audit:aarav:phone"),
            createdAt: "2026-11-12T10:03:27.000Z",
            action: "employee.phone_self_update",
            actor: "Aarav Sharma",
            changes: [{ label: "Mobile", from: "+91 98450 10014", to: "+91 98450 22014" }],
          },
        ],
        total: 3,
      },
    },
  },

  // Section saves answer with the whole record as the caller now sees it. HR Admin can save every section here except
  // bank; the bank routes need `field:bank:write`, held by Payroll Admin.
  "employees.updatePersonal": {
    200: { example: hrView({ personal: { ...PERSONAL, currentAddress: { ...PERSONAL.currentAddress, line1: "Flat 1104, Lakeside Residency" } } }) },
    409: {
      examples: {
        duplicateSuspected: {
          summary: "The personal email is another employee's",
          value: apiError("DUPLICATE_SUSPECTED", "This looks like EMP-0016, I***** Bose. Open that record, or confirm this is a different person and give a reason.", {
            details: { matches: [{ code: "EMP-0016", maskedName: "I***** Bose", matchedOn: ["personalEmail"] }] },
          }),
        },
      },
    },
  },
  "employees.replaceEducation": { 200: { example: hrView() } },
  "employees.replaceEmergencyContacts": { 200: { example: hrView() } },
  "employees.replaceDependents": { 200: { example: hrView() } },
  "employees.saveStatutoryId": {
    200: {
      example: hrView({
        statutoryIds: [...STATUTORY_IDS, { id: cuid("statutory:aarav:passport"), type: "passport", idNumber: "Z4821937", last4: "1937", expiresOn: "2034-06-30" }],
      }),
    },
  },
  "employees.addBankAccount": {
    201: {
      examples: {
        payrollAdmin: {
          summary: "Payroll Admin added a new primary account; the previous primary is kept as `replaced`",
          value: payrollView([
            { ...BANK_ACCOUNTS[1]!, id: cuid("bank:aarav:new"), isPrimary: true, status: "active", effectiveFrom: "2026-12-01" },
            { ...BANK_ACCOUNTS[0]!, isPrimary: false, status: "replaced" },
          ]),
        },
      },
    },
  },
  "employees.updateBankAccount": {
    200: { example: payrollView([{ ...BANK_ACCOUNTS[0]!, holderName: "Aarav K. Sharma" }, BANK_ACCOUNTS[1]!]) },
  },

  // ─── Employment history ─────────────────────────────────────────────────────────────────────────

  "employees.history": {
    200: {
      examples: {
        hrAdmin: { summary: "HR Admin (`employee:write` reaches the employee): HR's reasons are shown", value: { events: historyEvents(true), dottedLines: [DOTTED_LINE] } },
        employeeOrManager: { summary: "The employee themselves, or their manager: the same events with every `reason` null", value: { events: historyEvents(false), dottedLines: [DOTTED_LINE] } },
      },
    },
  },
  "employees.recordEvent": {
    201: {
      examples: {
        applied: {
          summary: "A transfer dated today: applied at once",
          value: {
            item: {
              id: cuid("event:aarav:transfer"),
              type: "transfer",
              effectiveDate: "2026-12-02",
              changes: [{ label: "Branch", from: "Bengaluru HQ", to: "Pune Office" }],
              reason: "Relocating to Pune at the employee's request",
              recordedBy: "Priya Mehta",
              recordedAt: "2026-12-02T05:10:44.000Z",
              applied: true,
            },
            movedFrom: null,
          },
        },
        movedToNextOpenDay: {
          summary: "Dated inside a locked payroll period with `applyFromNextOpenPeriod: true`: moved to the first open day",
          value: {
            item: {
              id: cuid("event:aarav:designation"),
              type: "designation_change",
              effectiveDate: "2026-12-01",
              changes: [{ label: "Designation", from: "Software Engineer", to: "Senior Software Engineer" }],
              reason: "Correction: the promotion letter was effective from November",
              recordedBy: "Priya Mehta",
              recordedAt: "2026-12-02T05:12:09.000Z",
              applied: true,
            },
            movedFrom: { requestedDate: "2026-11-15", lockedPeriod: { kind: "payroll", periodStart: "2026-11-01", periodEnd: "2026-11-30" } },
          },
        },
      },
    },
  },
  "employees.addDottedLine": { 201: { example: { item: DOTTED_LINE } } },
  "employees.endDottedLine": { 200: { example: { item: { ...DOTTED_LINE, effectiveTo: "2026-12-31" } } } },

  // ─── Bulk import (spec 41) ──────────────────────────────────────────────────────────────────────

  "employees.importUpload": {
    201: {
      examples: {
        validating: { summary: "Staged and encrypted; the validation job is queued. No employee changed yet", value: { batchId: BATCH_ID, status: "validating", totalRows: 25, warnings: [] } },
        converted: { summary: "A Windows-1252 file was converted to UTF-8", value: { batchId: BATCH_ID, status: "validating", totalRows: 25, warnings: ["This file was converted from Windows-1252 to UTF-8."] } },
      },
    },
  },
  "employees.importTemplate": {
    200: {
      example: csv([
        ["# Required fields: name, joinedAt, legalEntity."],
        ["# Dates use YYYY-MM-DD. status values: active, exited (blank defaults to active)."],
        ["# Optional protected field: pan; requires field:statutory_id:write permission."],
        ["# Departments: Engineering | Finance | Human Resources | Sales"],
        ["# Designations: Chief People Officer | Engineering Manager | Finance Executive | HR Manager | Internal Auditor | Payroll Specialist | Sales Executive | Senior Software Engineer | Software Engineer"],
        ["# Legal entities: Acme Technologies India | Acme Technologies Singapore"],
        ["# Branches: Bengaluru HQ | Pune Office | Singapore Office"],
        ["# Cost centres (code or name): CC-100 (Operations) | CC-200 (Engineering) | CC-300 (Corporate Functions)"],
        [...EMPLOYEE_HEADERS, "pan"],
      ]),
    },
  },
  "employees.importStatus": {
    200: {
      examples: {
        validating: { summary: "The validation job is queued or running", value: batchStatus("validating", {}) },
        validated: { summary: "Validated: 23 rows pass, 2 do not", value: batchStatus("validated", { validRows: 23, invalidRows: 2, validatedAt: "2026-12-02T04:20:39.000Z" }) },
        committed: {
          summary: "Committed in partial mode: 23 created, 2 skipped",
          value: batchStatus("committed", { mode: "partial", validRows: 23, invalidRows: 2, importedRows: 23, skippedRows: 2, validatedAt: "2026-12-02T04:20:39.000Z", committedAt: "2026-12-02T04:26:02.000Z" }),
        },
        failed: {
          summary: "The commit failed and was rolled back; nothing was imported (the message carries no row values)",
          value: batchStatus("failed", { validRows: 25, failureMessage: "Row 12 no longer passes employee validation.", validatedAt: "2026-12-02T04:20:39.000Z" }),
        },
      },
    },
  },
  "employees.importPreview": {
    200: { example: { batchId: BATCH_ID, status: "validated", totalRows: 25, validRows: 23, invalidRows: 2, warnings: [], issues: ISSUES } },
    202: { example: { batchId: BATCH_ID, status: "validating" } },
    409: { examples: { wrongState: { summary: "The batch is committed, failed or cancelled", value: apiError("CONFLICT", "This import batch cannot be previewed in its current state") } } },
  },
  "employees.importCommit": {
    202: { example: { batchId: BATCH_ID, kind: "employees", status: "committing", mode: "partial", totalRows: 25 } },
    409: {
      examples: {
        invalidRows: { summary: "All-or-nothing with invalid rows", value: apiError("CONFLICT", "All rows must pass validation before an all-or-nothing import can commit.") },
        notReady: { summary: "The batch is not validated", value: apiError("CONFLICT", "This import batch is not ready to commit") },
      },
    },
  },
  "employees.importResults": {
    200: {
      example: {
        batchId: BATCH_ID,
        kind: "employees",
        status: "committed",
        mode: "partial",
        totalRows: 25,
        importedRows: 23,
        skippedRows: 2,
        nullCounts: NULL_COUNTS,
        created: CREATED,
        affectedEmployees: [],
        skipped: ISSUES.map((issue) => ({ rowNumber: issue.rowNumber, errors: [issue] })),
      },
    },
  },
  "employees.importErrorsCsv": {
    200: {
      example: csv([
        [...EMPLOYEE_HEADERS, "rowNumber", "errorColumn", "error"],
        ["", "Rahul Verma", "aarav.sharma@acme-technologies.example", "+91 98450 10150", "2026-12-07", "Engineering", "Software Engineer", "Acme Technologies India", "Bengaluru HQ", "CC-200", "EMP-0009", "", 7, "email", ISSUES[0]!.message],
        ["", "Divya Menon", "divya.menon@acme-technologies.example", "", "2026-12-14", "Sales", "Account Manager", "Acme Technologies India", "Pune Office", "CC-100", "", "", 19, "designation", ISSUES[1]!.message],
      ]),
    },
  },
  "employees.importReconciliationCsv": {
    200: {
      example: csv([
        ["recordType", "rowNumber", "employeeCode", "employeeName", "detail"],
        ["summary", "", "", "", "status=committed; mode=partial; rows=25; imported=23; skipped=2"],
        ...Object.entries(NULL_COUNTS).map(([column, count]) => ["null_count", "", "", column, String(count)]),
        ["created", 2, "EMP-0143", "Ananya Krishnan", "committed"],
        ["created", 3, "EMP-0144", "Farhan Qureshi", "committed"],
        ["skipped", 7, "", "", `email: ${ISSUES[0]!.message}`],
        ["skipped", 19, "", "", `designation: ${ISSUES[1]!.message}`],
      ]),
    },
  },
  "employees.importCancel": {
    200: { example: { batchId: BATCH_ID, status: "cancelled" } },
    409: { examples: { committed: { summary: "A committed (or committing) batch cannot be cancelled", value: apiError("CONFLICT", "Only an uncommitted import batch can be cancelled.") } } },
  },
};
