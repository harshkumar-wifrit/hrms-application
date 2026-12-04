// The one synthetic company every hand-written response sample is drawn from (spec 43). A response that names a
// department, a manager or a role uses the record defined here, so an id in one sample means the same thing in every
// other: Aarav Sharma is EMP-0014 in Engineering under Rohan Iyer everywhere, and his profile-change request is the
// request in the approvals inbox.
//
// Everything is fictional. Domains end in `.example`, IFSC codes start with `EXMP` (no bank uses it), PAN-shaped
// values are invented, and no value is or resembles a credential. Ids are cuid-shaped like the database's, generated
// from a fixed seed so they never change between builds.

/** A deterministic, cuid-shaped id (`c` + 24 base-36 characters) for a seed such as `"employee:aarav"`. */
export const cuid = (seed: string): string => {
  let a = 0x811c9dc5;
  let b = 0x01000193;
  let out = "";
  while (out.length < 24) {
    for (let index = 0; index < seed.length; index += 1) {
      a = Math.imul(a ^ seed.charCodeAt(index), 0x01000193) >>> 0;
      b = Math.imul(b ^ (seed.charCodeAt(index) + out.length), 0x5bd1e995) >>> 0;
    }
    out += (a.toString(36) + b.toString(36)).replace(/[^0-9a-z]/g, "");
    a = (a + 0x9e3779b9) >>> 0;
  }
  return `c${out.slice(0, 24)}`;
};

/** A deterministic v4-shaped UUID, for the records the API keys with `randomUUID()` (notifications, email deliveries). */
export const uuid = (seed: string): string => {
  let hex = "";
  let h = 0x811c9dc5;
  for (let round = 0; hex.length < 32; round += 1) {
    for (let index = 0; index < seed.length; index += 1) h = Math.imul(h ^ (seed.charCodeAt(index) + round), 0x01000193) >>> 0;
    hex += h.toString(16).padStart(8, "0");
  }
  const variant = "89ab"[parseInt(hex[16]!, 16) % 4];
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-${variant}${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
};

// ─── Time ─────────────────────────────────────────────────────────────────────────────────────────
// "Now" in the samples is the morning of 2 December 2026 in Bengaluru (IST, UTC+5:30). Times are UTC, as the API sends them.

export const TODAY = "2026-12-02";

// ─── The tenants ──────────────────────────────────────────────────────────────────────────────────

export const TENANT = {
  id: cuid("tenant:acme"),
  name: "Acme Technologies",
  slug: "acme-technologies",
  timezone: "Asia/Kolkata",
  createdAt: "2026-04-01T06:30:00.000Z",
} as const;

export const OTHER_TENANTS = {
  northwind: { id: cuid("tenant:northwind"), name: "Northwind Logistics", slug: "northwind-logistics" },
  bluepeak: { id: cuid("tenant:bluepeak"), name: "Bluepeak Foods", slug: "bluepeak-foods" },
} as const;

/** What `/me` and the sidebar list: the modules Acme subscribes to and may use today. */
export const ENABLED_MODULES = ["core_hr", "ess"] as const;

const DOMAIN = "acme-technologies.example";
export const workEmail = (first: string, last: string): string => `${first}.${last}@${DOMAIN}`.toLowerCase();

// ─── Organisation ─────────────────────────────────────────────────────────────────────────────────

export const LEGAL_ENTITIES = {
  india: { id: cuid("le:india"), name: "Acme Technologies India", legalName: "Acme Technologies India Private Limited", fiscalYearStartMonth: 4 },
  singapore: { id: cuid("le:singapore"), name: "Acme Technologies Singapore", legalName: "Acme Technologies Singapore Pte. Ltd.", fiscalYearStartMonth: 1 },
} as const;

export const BRANCHES = {
  bengaluru: { id: cuid("branch:blr"), name: "Bengaluru HQ", code: "BLR-HQ", address: "4th Floor, 80 Residency Road, Bengaluru, Karnataka 560025", legalEntity: LEGAL_ENTITIES.india },
  pune: { id: cuid("branch:pune"), name: "Pune Office", code: "PNQ-01", address: "Tower B, 12 Baner Road, Pune, Maharashtra 411045", legalEntity: LEGAL_ENTITIES.india },
  singapore: { id: cuid("branch:sg"), name: "Singapore Office", code: "SG-01", address: "10 Anson Road, #09-01, Singapore 079903", legalEntity: LEGAL_ENTITIES.singapore },
} as const;

export const DEPARTMENTS = {
  engineering: { id: cuid("dept:engineering"), name: "Engineering", employeeCount: 58 },
  finance: { id: cuid("dept:finance"), name: "Finance", employeeCount: 9 },
  humanResources: { id: cuid("dept:hr"), name: "Human Resources", employeeCount: 6 },
  sales: { id: cuid("dept:sales"), name: "Sales", employeeCount: 21 },
} as const;

export const DESIGNATIONS = {
  softwareEngineer: { id: cuid("des:swe"), name: "Software Engineer", employeeCount: 31 },
  seniorSoftwareEngineer: { id: cuid("des:sswe"), name: "Senior Software Engineer", employeeCount: 12 },
  engineeringManager: { id: cuid("des:em"), name: "Engineering Manager", employeeCount: 5 },
  financeExecutive: { id: cuid("des:finexec"), name: "Finance Executive", employeeCount: 4 },
  hrManager: { id: cuid("des:hrm"), name: "HR Manager", employeeCount: 2 },
  payrollSpecialist: { id: cuid("des:payroll"), name: "Payroll Specialist", employeeCount: 2 },
  chiefPeopleOfficer: { id: cuid("des:cpo"), name: "Chief People Officer", employeeCount: 1 },
  internalAuditor: { id: cuid("des:auditor"), name: "Internal Auditor", employeeCount: 1 },
  salesExecutive: { id: cuid("des:sales"), name: "Sales Executive", employeeCount: 14 },
} as const;

export const COST_CENTRES = {
  operations: { id: cuid("cc:ops"), code: "CC-100", name: "Operations" },
  engineering: { id: cuid("cc:eng"), code: "CC-200", name: "Engineering" },
  corporate: { id: cuid("cc:corp"), code: "CC-300", name: "Corporate Functions" },
} as const;

const ref = (unit: { id: string; name: string }) => ({ id: unit.id, name: unit.name });
const centreRef = (centre: { id: string; code: string; name: string }) => ({ id: centre.id, code: centre.code, name: centre.name });

// ─── People ───────────────────────────────────────────────────────────────────────────────────────
// Each person is an employee record and, where they sign in, a user. `primaryRole` is `User.role` (a label only);
// `roleCodes` are the role templates they hold (the label's own template first), which is what grants access.

type Person = {
  key: string;
  first: string;
  last: string;
  code: string;
  joinedAt: string;
  phone: string;
  department: { id: string; name: string };
  designation: { id: string; name: string };
  branch: (typeof BRANCHES)[keyof typeof BRANCHES];
  costCentre: { id: string; code: string; name: string };
  managerKey: string | null;
  primaryRole: "tenant_admin" | "hr" | "manager" | "employee";
  roleCodes: readonly string[];
};

const person = (value: Person) => ({
  ...value,
  name: `${value.first} ${value.last}`,
  email: workEmail(value.first, value.last),
  employeeId: cuid(`employee:${value.key}`),
  userId: cuid(`user:${value.key}`),
});

export const PEOPLE = {
  anita: person({ key: "anita", first: "Anita", last: "Rao", code: "EMP-0001", joinedAt: "2026-04-01", phone: "+91 98450 10001", department: DEPARTMENTS.humanResources, designation: DESIGNATIONS.chiefPeopleOfficer, branch: BRANCHES.bengaluru, costCentre: COST_CENTRES.corporate, managerKey: null, primaryRole: "tenant_admin", roleCodes: ["super_admin"] }),
  priya: person({ key: "priya", first: "Priya", last: "Mehta", code: "EMP-0002", joinedAt: "2026-04-06", phone: "+91 98450 10002", department: DEPARTMENTS.humanResources, designation: DESIGNATIONS.hrManager, branch: BRANCHES.bengaluru, costCentre: COST_CENTRES.corporate, managerKey: "anita", primaryRole: "hr", roleCodes: ["hr_admin"] }),
  rohan: person({ key: "rohan", first: "Rohan", last: "Iyer", code: "EMP-0009", joinedAt: "2026-04-20", phone: "+91 98450 10009", department: DEPARTMENTS.engineering, designation: DESIGNATIONS.engineeringManager, branch: BRANCHES.bengaluru, costCentre: COST_CENTRES.engineering, managerKey: null, primaryRole: "manager", roleCodes: ["manager"] }),
  aarav: person({ key: "aarav", first: "Aarav", last: "Sharma", code: "EMP-0014", joinedAt: "2026-05-04", phone: "+91 98450 10014", department: DEPARTMENTS.engineering, designation: DESIGNATIONS.softwareEngineer, branch: BRANCHES.bengaluru, costCentre: COST_CENTRES.engineering, managerKey: "rohan", primaryRole: "employee", roleCodes: ["employee"] }),
  ishita: person({ key: "ishita", first: "Ishita", last: "Bose", code: "EMP-0016", joinedAt: "2026-06-01", phone: "+91 98450 10016", department: DEPARTMENTS.engineering, designation: DESIGNATIONS.softwareEngineer, branch: BRANCHES.pune, costCentre: COST_CENTRES.engineering, managerKey: "rohan", primaryRole: "employee", roleCodes: ["employee"] }),
  vikram: person({ key: "vikram", first: "Vikram", last: "Desai", code: "EMP-0017", joinedAt: "2026-06-15", phone: "+91 98450 10017", department: DEPARTMENTS.finance, designation: DESIGNATIONS.financeExecutive, branch: BRANCHES.bengaluru, costCentre: COST_CENTRES.corporate, managerKey: "anita", primaryRole: "employee", roleCodes: ["employee", "finance_executive"] }),
  sneha: person({ key: "sneha", first: "Sneha", last: "Pillai", code: "EMP-0019", joinedAt: "2026-07-01", phone: "+91 98450 10019", department: DEPARTMENTS.finance, designation: DESIGNATIONS.payrollSpecialist, branch: BRANCHES.bengaluru, costCentre: COST_CENTRES.corporate, managerKey: "anita", primaryRole: "employee", roleCodes: ["employee", "payroll_admin"] }),
  kavya: person({ key: "kavya", first: "Kavya", last: "Nair", code: "EMP-0021", joinedAt: "2026-07-13", phone: "+91 98450 10021", department: DEPARTMENTS.finance, designation: DESIGNATIONS.internalAuditor, branch: BRANCHES.bengaluru, costCentre: COST_CENTRES.corporate, managerKey: "anita", primaryRole: "employee", roleCodes: ["employee", "auditor"] }),
  neha: person({ key: "neha", first: "Neha", last: "Kapoor", code: "EMP-0015", joinedAt: "2026-05-11", phone: "+91 98450 10015", department: DEPARTMENTS.sales, designation: DESIGNATIONS.salesExecutive, branch: BRANCHES.pune, costCentre: COST_CENTRES.operations, managerKey: null, primaryRole: "employee", roleCodes: ["employee"] }),
} as const;

export type PersonKey = keyof typeof PEOPLE;

/** The platform's own operators. They belong to no tenant. */
export const PLATFORM_ADMINS = {
  meera: { id: cuid("platform:meera"), name: "Meera Krishnan", email: "meera.krishnan@hrms-platform.example" },
  arjun: { id: cuid("platform:arjun"), name: "Arjun Menon", email: "arjun.menon@hrms-platform.example" },
} as const;

/** `{ id, name }` of a person's employee record. */
export const employeeRef = (key: PersonKey) => ({ id: PEOPLE[key].employeeId, name: PEOPLE[key].name });
/** `{ id, code, name }` of a person's employee record. */
export const employeeCodeRef = (key: PersonKey) => ({ id: PEOPLE[key].employeeId, code: PEOPLE[key].code, name: PEOPLE[key].name });
/** `{ userId, employeeId, name }`: a person as the approval engine names them. */
export const approvalPerson = (key: PersonKey) => ({ userId: PEOPLE[key].userId, employeeId: PEOPLE[key].employeeId, name: PEOPLE[key].name });

/** A directory row (`GET /api/core-hr/employees`), exactly the fields the service returns. */
export const employeeRow = (key: PersonKey, overrides: { status?: "active" | "exited" } = {}) => {
  const p = PEOPLE[key];
  return {
    id: p.employeeId,
    code: p.code,
    name: p.name,
    email: p.email,
    phone: p.phone,
    joinedAt: p.joinedAt,
    status: overrides.status ?? "active",
    department: ref(p.department),
    designation: ref(p.designation),
    legalEntity: ref(p.branch.legalEntity),
    branch: ref(p.branch),
    costCentre: centreRef(p.costCentre),
    manager: p.managerKey ? employeeRef(p.managerKey as PersonKey) : null,
  };
};

export const refOf = ref;
export const centreRefOf = centreRef;

// ─── Roles ────────────────────────────────────────────────────────────────────────────────────────

/** The tenant's copy of a role template: its id in Acme. */
export const roleId = (code: string): string => cuid(`role:${code}`);
/** A role assignment (`UserRole`) id: what a revoke or an access-review decision acts on. */
export const userRoleId = (personKey: string, code: string): string => cuid(`user-role:${personKey}:${code}`);

/** The custom role cloned from Finance Executive in the role samples. */
export const CUSTOM_ROLE = { id: roleId("custom_finance_approver"), code: "custom_finance_approver", name: "Finance Approver", basedOn: "finance_executive" } as const;

// ─── Approvals ────────────────────────────────────────────────────────────────────────────────────
// Aarav's request to change his salary account: a `profile_change` request whose one step waits on Priya (HR Admin).

export const PROFILE_CHANGE = {
  changeId: cuid("profile-change:aarav-bank"),
  requestId: cuid("approval-request:aarav-bank"),
  stepId: cuid("approval-step:aarav-bank:0"),
  submittedAt: "2026-11-30T05:20:00.000Z",
  dueAt: "2026-12-02T05:20:00.000Z",
} as const;

/** Aarav's earlier address change, approved by Priya in October. */
export const ADDRESS_CHANGE = {
  changeId: cuid("profile-change:aarav-address"),
  requestId: cuid("approval-request:aarav-address"),
  stepId: cuid("approval-step:aarav-address:0"),
  submittedAt: "2026-10-03T08:05:00.000Z",
  decidedAt: "2026-10-04T10:01:00.000Z",
} as const;
