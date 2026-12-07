-- Spec 49 follow-up: HR may delete a DRAFT rotation pattern (the "RotationPattern_guard" trigger still refuses deleting a
-- published one). 20261208100000_shift_master_roster granted DELETE on the pattern's steps but not on the pattern itself.
GRANT DELETE ON "RotationPattern" TO hrms_app;
