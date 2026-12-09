ALTER TABLE "Branch"
  ADD COLUMN "latitude" DOUBLE PRECISION,
  ADD COLUMN "longitude" DOUBLE PRECISION,
  ADD COLUMN "geofenceRadiusMeters" DOUBLE PRECISION,
  ADD COLUMN "maxAccuracyMeters" DOUBLE PRECISION NOT NULL DEFAULT 100;

ALTER TABLE "Branch" ADD CONSTRAINT "Branch_geofence_valid" CHECK (
  ("latitude" IS NULL AND "longitude" IS NULL) OR
  ("latitude" IS NOT NULL AND "longitude" IS NOT NULL AND
   "latitude" BETWEEN -90 AND 90 AND
   "longitude" BETWEEN -180 AND 180)
);
ALTER TABLE "Branch" ADD CONSTRAINT "Branch_geofence_limits_valid" CHECK (
  ("geofenceRadiusMeters" IS NULL OR ("geofenceRadiusMeters" > 0 AND "geofenceRadiusMeters" <= 100000)) AND
  ("latitude" IS NULL OR "geofenceRadiusMeters" IS NOT NULL) AND
  "maxAccuracyMeters" > 0 AND "maxAccuracyMeters" <= 100000
);
