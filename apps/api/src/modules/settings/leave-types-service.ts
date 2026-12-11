import { z } from "zod";
import { Prisma } from "../../generated/prisma/client.js";
import { writeAudit } from "../../lib/audit.js";
import { AppError } from "../../lib/errors.js";
import { tenantPrisma, tenantTransaction } from "../../lib/tenant-scope.js";

export const leaveTypeInput = z.strictObject({
  code: z.string().trim().min(1).max(32).regex(/^[A-Za-z0-9_-]+$/, "Use letters, numbers, hyphens or underscores"),
  name: z.string().trim().min(1).max(100),
  category: z.enum(["casual", "sick", "earned", "maternity", "paternity", "bereavement", "marriage", "unpaid", "floating_holiday", "other"]),
  paid: z.boolean(),
  unit: z.enum(["day", "hour"]),
});
// Category, payment and unit affect interpretation of historical policy and balances.
export const leaveTypeEdit = leaveTypeInput.pick({ name: true });
export const leaveTypeQuery = z.object({ search: z.string().trim().max(100).optional(), status: z.enum(["active", "inactive"]).optional(), category: leaveTypeInput.shape.category.optional() });
type Context = { tenantId: string; actorUserId: string };

const notFound = () => new AppError(404, "NOT_FOUND", "Leave type not found");
const duplicate = () => new AppError(409, "CONFLICT", "This leave type code already exists in your company", "code");
// The tenant is the caller's own; it is never part of a leave type response.
const publicType = <T extends { tenantId: string }>({ tenantId: _tenantId, ...rest }: T): Omit<T, "tenantId"> => rest;

export const list = async (query: z.infer<typeof leaveTypeQuery>) => (await tenantPrisma.leaveType.findMany({
  where: { ...(query.status ? { status: query.status } : {}), ...(query.category ? { category: query.category } : {}), ...(query.search ? { OR: [{ code: { contains: query.search, mode: "insensitive" } }, { name: { contains: query.search, mode: "insensitive" } }] } : {}) },
  orderBy: [{ status: "asc" }, { name: "asc" }],
})).map(publicType);

export const create = async (input: z.infer<typeof leaveTypeInput>, ctx: Context) => {
  try {
    return await tenantTransaction(async (tx) => {
      const item = await tx.leaveType.create({ data: { ...input, code: input.code.toUpperCase(), tenantId: ctx.tenantId } });
      await writeAudit(tx, { tenantId: ctx.tenantId, actorUserId: ctx.actorUserId, action: "leave_type.create", recordType: "LeaveType", recordId: item.id });
      return publicType(item);
    });
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") throw duplicate();
    throw error;
  }
};

export const update = (id: string, input: z.infer<typeof leaveTypeEdit>, ctx: Context) => tenantTransaction(async (tx) => {
  const before = await tx.leaveType.findUnique({ where: { id } });
  if (!before) throw notFound();
  const item = await tx.leaveType.update({ where: { id }, data: input });
  await writeAudit(tx, { tenantId: ctx.tenantId, actorUserId: ctx.actorUserId, action: "leave_type.update", recordType: "LeaveType", recordId: id,
    diff: Object.fromEntries(Object.entries(input).map(([key, value]) => [key, { from: before[key as keyof typeof before] as string | boolean, to: value as string | boolean }])) });
  return publicType(item);
});

export const setStatus = (id: string, status: "active" | "inactive", ctx: Context) => tenantTransaction(async (tx) => {
  const before = await tx.leaveType.findUnique({ where: { id } });
  if (!before) throw notFound();
  const item = await tx.leaveType.update({ where: { id }, data: { status } });
  await writeAudit(tx, { tenantId: ctx.tenantId, actorUserId: ctx.actorUserId, action: status === "active" ? "leave_type.active" : "leave_type.inactive", recordType: "LeaveType", recordId: id, diff: { status: { from: before.status, to: status } } });
  return publicType(item);
});
