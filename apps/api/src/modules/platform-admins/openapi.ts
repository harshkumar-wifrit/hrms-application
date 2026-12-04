import { z } from "zod";
import { mfaResetSchema } from "@hrms/shared";
import { describeRoute } from "../../openapi/registry.js";
import { isoTimestamp, itemsOf, okBody, row } from "../../openapi/common.js";

describeRoute({
  method: "get",
  path: "/api/platform-admins",
  operationId: "platformAdmins.list",
  summary: "List the platform's own admins",
  description: "Their email, status, last sign-in and whether a second factor is on. No tenant data.",
  tag: "platform-admins",
  guard: { kind: "platform" },
  responses: {
    200: {
      description: "Platform admins.",
      schema: itemsOf(
        row({ id: z.string(), email: z.string(), name: z.string().nullable(), status: z.string(), lastSignIn: isoTimestamp.nullable(), mfaEnrolled: z.boolean() }),
      ),
    },
  },
});

describeRoute({
  method: "post",
  path: "/api/platform-admins/:id/mfa/reset",
  operationId: "platformAdmins.resetMfa",
  summary: "Reset a platform admin's two-factor authentication",
  description:
    "Removes their factor and recovery codes and signs them out everywhere. A reason is required and is kept on the audit row (`mfa.reset`, no tenant). " +
    "You cannot reset your own (409), nor someone who has none (409). A tenant user's id is a 404.",
  tag: "platform-admins",
  guard: { kind: "platform" },
  request: { params: { id: "The platform admin's id" }, body: mfaResetSchema },
  responses: { 200: { description: "Reset.", schema: okBody } },
  errors: [409],
});
