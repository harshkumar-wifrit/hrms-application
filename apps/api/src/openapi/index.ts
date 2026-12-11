// Importing this file registers every route description. A module adds its own `openapi.ts` here.
import "./system.js";
import "../modules/auth/openapi.js";
import "../modules/tenants/openapi.js";
import "../modules/platform-admins/openapi.js";
import "../modules/devices/openapi.js";
import "../modules/jobs/openapi.js";
import "../modules/core-hr/openapi.js";
import "../modules/documents/openapi.js";
import "../modules/settings/openapi.js";
import "../modules/notifications/openapi.js";
import "../modules/approvals/openapi.js";
import "../modules/self-service/openapi.js";
import "../modules/onboarding/openapi.js";
import "../modules/resignations/openapi.js";
import "../modules/holidays/openapi.js";
import "../modules/shifts/openapi.js";
import "../modules/attendance/openapi.js";
import "../modules/leave/openapi.js";

export { buildOpenApiDocument } from "./build.js";
