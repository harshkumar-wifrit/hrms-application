/** Pure server-side classification. Caller must enforce both capture switches and notice acknowledgement. */
export type GeofenceReading = { latitude: number; longitude: number; accuracyMeters: number };
export type GeofenceConfig = { latitude: number; longitude: number; geofenceRadiusMeters: number; maxAccuracyMeters: number };
export type GeofenceResult = { result: "inside" | "outside" | "imprecise" | "unavailable"; distanceMeters: number | null; flag: "out_of_fence" | "location_imprecise" | "location_unavailable" | null; distanceBand: string | null };

const radians = (degrees: number) => degrees * Math.PI / 180;
const validCoordinate = (latitude: number, longitude: number) => Number.isFinite(latitude) && Math.abs(latitude) <= 90 && Number.isFinite(longitude) && Math.abs(longitude) <= 180;

export function evaluateGeofence(config: GeofenceConfig, reading: GeofenceReading | null): GeofenceResult {
  if (!validCoordinate(config.latitude, config.longitude) || !Number.isFinite(config.geofenceRadiusMeters) || config.geofenceRadiusMeters <= 0 || !Number.isFinite(config.maxAccuracyMeters) || config.maxAccuracyMeters <= 0) {
    throw new Error("Invalid branch geofence configuration");
  }
  if (!reading || !validCoordinate(reading.latitude, reading.longitude) || !Number.isFinite(reading.accuracyMeters) || reading.accuracyMeters < 0) {
    return { result: "unavailable", distanceMeters: null, flag: "location_unavailable", distanceBand: null };
  }
  const latitudeDelta = radians(reading.latitude - config.latitude);
  const longitudeDelta = radians(reading.longitude - config.longitude);
  const arc = Math.sin(latitudeDelta / 2) ** 2 + Math.cos(radians(config.latitude)) * Math.cos(radians(reading.latitude)) * Math.sin(longitudeDelta / 2) ** 2;
  const distanceMeters = 6371000 * 2 * Math.atan2(Math.sqrt(arc), Math.sqrt(Math.max(0, 1 - arc)));
  if (reading.accuracyMeters > config.maxAccuracyMeters) return { result: "imprecise", distanceMeters, flag: "location_imprecise", distanceBand: null };
  if (distanceMeters - reading.accuracyMeters <= config.geofenceRadiusMeters) return { result: "inside", distanceMeters, flag: null, distanceBand: null };
  const distanceBand = distanceMeters < 1000 ? "under 1 km" : distanceMeters < 5000 ? "1–5 km" : distanceMeters < 10000 ? "5–10 km" : "over 10 km";
  return { result: "outside", distanceMeters, flag: "out_of_fence", distanceBand };
}
