-- One location per punch, expressed with the tenant so the composite punch relation can reference it.
CREATE UNIQUE INDEX "PunchLocation_tenantId_punchId_key" ON "PunchLocation"("tenantId", "punchId");
