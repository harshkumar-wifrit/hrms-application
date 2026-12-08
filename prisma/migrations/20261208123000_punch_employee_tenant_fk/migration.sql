-- A self-service punch may reference only an employee of the same tenant.
ALTER TABLE "PunchLog" DROP CONSTRAINT "PunchLog_employeeId_fkey";
ALTER TABLE "PunchLog" ADD CONSTRAINT "PunchLog_tenantId_employeeId_fkey"
  FOREIGN KEY ("tenantId", "employeeId") REFERENCES "Employee"("tenantId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
