-- Attendance tables from migrations 20261214110000-20261214140000 declared their composite tenant keys without
-- ON UPDATE CASCADE, the Prisma default. Recreate them so schema.prisma and the database agree exactly.
-- Identifiers never change, so no rows are affected; this only aligns the referential action.
-- DropForeignKey
ALTER TABLE "AttendanceDayRevision" DROP CONSTRAINT "AttendanceDayRevision_tenantId_dayId_fkey";
-- DropForeignKey
ALTER TABLE "AttendanceDayRevision" DROP CONSTRAINT "AttendanceDayRevision_tenantId_fkey";
-- DropForeignKey
ALTER TABLE "AttendanceErrorReport" DROP CONSTRAINT "AttendanceErrorReport_tenantId_attendanceDayId_fkey";
-- DropForeignKey
ALTER TABLE "AttendanceErrorReport" DROP CONSTRAINT "AttendanceErrorReport_tenantId_employeeId_fkey";
-- DropForeignKey
ALTER TABLE "AttendanceErrorReport" DROP CONSTRAINT "AttendanceErrorReport_tenantId_fkey";
-- DropForeignKey
ALTER TABLE "AttendanceLockDay" DROP CONSTRAINT "AttendanceLockDay_tenantId_attendanceDayId_fkey";
-- DropForeignKey
ALTER TABLE "AttendanceLockDay" DROP CONSTRAINT "AttendanceLockDay_tenantId_employeeId_fkey";
-- DropForeignKey
ALTER TABLE "AttendanceLockDay" DROP CONSTRAINT "AttendanceLockDay_tenantId_fkey";
-- DropForeignKey
ALTER TABLE "AttendanceLockDay" DROP CONSTRAINT "AttendanceLockDay_tenantId_periodLockId_fkey";
-- DropForeignKey
ALTER TABLE "AttendanceNoticeClaim" DROP CONSTRAINT "AttendanceNoticeClaim_tenantId_fkey";
-- DropForeignKey
ALTER TABLE "AttendanceRegularization" DROP CONSTRAINT "AttendanceRegularization_approvalRequestId_fkey";
-- DropForeignKey
ALTER TABLE "AttendanceRegularization" DROP CONSTRAINT "AttendanceRegularization_evidenceDocumentId_fkey";
-- DropForeignKey
ALTER TABLE "AttendanceRegularization" DROP CONSTRAINT "AttendanceRegularization_tenantId_employeeId_fkey";
-- DropForeignKey
ALTER TABLE "AttendanceRegularization" DROP CONSTRAINT "AttendanceRegularization_tenantId_fkey";
-- DropForeignKey
ALTER TABLE "LocationAcknowledgement" DROP CONSTRAINT "LocationAcknowledgement_tenantId_employeeId_fkey";
-- DropForeignKey
ALTER TABLE "LocationAcknowledgement" DROP CONSTRAINT "LocationAcknowledgement_tenantId_fkey";
-- DropForeignKey
ALTER TABLE "PostLockAdjustment" DROP CONSTRAINT "PostLockAdjustment_tenantId_attendanceDayId_fkey";
-- DropForeignKey
ALTER TABLE "PostLockAdjustment" DROP CONSTRAINT "PostLockAdjustment_tenantId_fkey";
-- DropForeignKey
ALTER TABLE "PostLockAdjustment" DROP CONSTRAINT "PostLockAdjustment_tenantId_periodLockId_fkey";
-- DropForeignKey
ALTER TABLE "PunchLocation" DROP CONSTRAINT "PunchLocation_tenantId_fkey";
-- DropForeignKey
ALTER TABLE "PunchLocation" DROP CONSTRAINT "PunchLocation_tenantId_punchId_fkey";
-- DropForeignKey
ALTER TABLE "PunchReview" DROP CONSTRAINT "PunchReview_reviewerUserId_fkey";
-- DropForeignKey
ALTER TABLE "PunchReview" DROP CONSTRAINT "PunchReview_tenantId_fkey";
-- DropForeignKey
ALTER TABLE "PunchReview" DROP CONSTRAINT "PunchReview_tenantId_punchId_fkey";
-- AlterTable
ALTER TABLE "PostLockAdjustment" ALTER COLUMN "updatedAt" DROP DEFAULT;
-- AddForeignKey
ALTER TABLE "PunchLocation" ADD CONSTRAINT "PunchLocation_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
-- AddForeignKey
ALTER TABLE "PunchLocation" ADD CONSTRAINT "PunchLocation_tenantId_punchId_fkey" FOREIGN KEY ("tenantId", "punchId") REFERENCES "PunchLog"("tenantId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
-- AddForeignKey
ALTER TABLE "PunchReview" ADD CONSTRAINT "PunchReview_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
-- AddForeignKey
ALTER TABLE "PunchReview" ADD CONSTRAINT "PunchReview_tenantId_punchId_fkey" FOREIGN KEY ("tenantId", "punchId") REFERENCES "PunchLog"("tenantId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
-- AddForeignKey
ALTER TABLE "PunchReview" ADD CONSTRAINT "PunchReview_reviewerUserId_fkey" FOREIGN KEY ("reviewerUserId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
-- AddForeignKey
ALTER TABLE "LocationAcknowledgement" ADD CONSTRAINT "LocationAcknowledgement_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
-- AddForeignKey
ALTER TABLE "LocationAcknowledgement" ADD CONSTRAINT "LocationAcknowledgement_tenantId_employeeId_fkey" FOREIGN KEY ("tenantId", "employeeId") REFERENCES "Employee"("tenantId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
-- AddForeignKey
ALTER TABLE "AttendanceDayRevision" ADD CONSTRAINT "AttendanceDayRevision_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
-- AddForeignKey
ALTER TABLE "AttendanceDayRevision" ADD CONSTRAINT "AttendanceDayRevision_tenantId_dayId_fkey" FOREIGN KEY ("tenantId", "dayId") REFERENCES "AttendanceDay"("tenantId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
-- AddForeignKey
ALTER TABLE "AttendanceRegularization" ADD CONSTRAINT "AttendanceRegularization_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
-- AddForeignKey
ALTER TABLE "AttendanceRegularization" ADD CONSTRAINT "AttendanceRegularization_tenantId_employeeId_fkey" FOREIGN KEY ("tenantId", "employeeId") REFERENCES "Employee"("tenantId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
-- AddForeignKey
ALTER TABLE "AttendanceRegularization" ADD CONSTRAINT "AttendanceRegularization_approvalRequestId_fkey" FOREIGN KEY ("approvalRequestId") REFERENCES "ApprovalRequest"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
-- AddForeignKey
ALTER TABLE "AttendanceRegularization" ADD CONSTRAINT "AttendanceRegularization_evidenceDocumentId_fkey" FOREIGN KEY ("evidenceDocumentId") REFERENCES "Document"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
-- AddForeignKey
ALTER TABLE "PostLockAdjustment" ADD CONSTRAINT "PostLockAdjustment_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
-- AddForeignKey
ALTER TABLE "PostLockAdjustment" ADD CONSTRAINT "PostLockAdjustment_tenantId_periodLockId_fkey" FOREIGN KEY ("tenantId", "periodLockId") REFERENCES "PeriodLock"("tenantId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
-- AddForeignKey
ALTER TABLE "PostLockAdjustment" ADD CONSTRAINT "PostLockAdjustment_tenantId_attendanceDayId_fkey" FOREIGN KEY ("tenantId", "attendanceDayId") REFERENCES "AttendanceDay"("tenantId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
-- AddForeignKey
ALTER TABLE "AttendanceLockDay" ADD CONSTRAINT "AttendanceLockDay_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
-- AddForeignKey
ALTER TABLE "AttendanceLockDay" ADD CONSTRAINT "AttendanceLockDay_tenantId_periodLockId_fkey" FOREIGN KEY ("tenantId", "periodLockId") REFERENCES "PeriodLock"("tenantId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
-- AddForeignKey
ALTER TABLE "AttendanceLockDay" ADD CONSTRAINT "AttendanceLockDay_tenantId_attendanceDayId_fkey" FOREIGN KEY ("tenantId", "attendanceDayId") REFERENCES "AttendanceDay"("tenantId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
-- AddForeignKey
ALTER TABLE "AttendanceLockDay" ADD CONSTRAINT "AttendanceLockDay_tenantId_employeeId_fkey" FOREIGN KEY ("tenantId", "employeeId") REFERENCES "Employee"("tenantId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
-- AddForeignKey
ALTER TABLE "AttendanceErrorReport" ADD CONSTRAINT "AttendanceErrorReport_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
-- AddForeignKey
ALTER TABLE "AttendanceErrorReport" ADD CONSTRAINT "AttendanceErrorReport_tenantId_employeeId_fkey" FOREIGN KEY ("tenantId", "employeeId") REFERENCES "Employee"("tenantId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
-- AddForeignKey
ALTER TABLE "AttendanceErrorReport" ADD CONSTRAINT "AttendanceErrorReport_tenantId_attendanceDayId_fkey" FOREIGN KEY ("tenantId", "attendanceDayId") REFERENCES "AttendanceDay"("tenantId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
-- AddForeignKey
ALTER TABLE "AttendanceNoticeClaim" ADD CONSTRAINT "AttendanceNoticeClaim_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
