-- Spec 78 follow-up: align UserPermissionOverride's TRUNCATE handling with the spec 28 ledger pattern (AuditLog,
-- PunchLog). The runtime roles have no TRUNCATE right (revoked in 20261206100000), and row-level DELETE/UPDATE stay
-- refused for every role, owner included, by "UserPermissionOverride_guard_row". TRUNCATE is not a row operation: as on
-- AuditLog it is left to the schema owner, which the integration harness uses between runs (global-setup truncateAll).
-- A statement trigger refusing it would break that teardown without protecting anything the app roles could reach.
--
-- Rollback: re-create the trigger —
--   CREATE TRIGGER "UserPermissionOverride_guard_truncate" BEFORE TRUNCATE ON "UserPermissionOverride"
--     FOR EACH STATEMENT EXECUTE FUNCTION user_permission_override_guard();

DROP TRIGGER IF EXISTS "UserPermissionOverride_guard_truncate" ON "UserPermissionOverride";
