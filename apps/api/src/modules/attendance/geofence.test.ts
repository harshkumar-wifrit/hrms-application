// Spec 52 (ATT-004) geofence classification: inside when `distance − accuracy ≤ radius`; accuracy above the branch's
// maximum is `location_imprecise` (no inside/outside call); no usable reading is `location_unavailable`. A punch is never
// rejected by any of these.
import { describe, expect, it } from "vitest";
import { evaluateGeofence, type GeofenceConfig } from "./geofence.js";

const BRANCH: GeofenceConfig = { latitude: 12.9716, longitude: 77.5946, geofenceRadiusMeters: 200, maxAccuracyMeters: 100 };
const EARTH_RADIUS_M = 6371000;

/** A point `meters` due north of the branch (the same sphere the classifier measures on). */
const northOf = (meters: number): number => BRANCH.latitude + (meters / EARTH_RADIUS_M) * (180 / Math.PI);

describe("spec 52 geofence classification", () => {
  it("inside the fence gives no flag", () => {
    const result = evaluateGeofence(BRANCH, { latitude: BRANCH.latitude, longitude: BRANCH.longitude, accuracyMeters: 10 });
    expect(result).toMatchObject({ result: "inside", flag: null, distanceBand: null });
    expect(result.distanceMeters).toBeLessThan(1);
  });

  it("30 m away with 50 m accuracy is inside (spec 52 example)", () => {
    expect(evaluateGeofence(BRANCH, { latitude: northOf(30), longitude: BRANCH.longitude, accuracyMeters: 50 }))
      .toMatchObject({ result: "inside", flag: null });
  });

  it("the accuracy circle counts: 250 m with 60 m accuracy is inside, with 49 m accuracy outside", () => {
    expect(evaluateGeofence(BRANCH, { latitude: northOf(250), longitude: BRANCH.longitude, accuracyMeters: 60 }).result).toBe("inside");
    expect(evaluateGeofence(BRANCH, { latitude: northOf(250), longitude: BRANCH.longitude, accuracyMeters: 49 }).result).toBe("outside");
  });

  it("outside the fence is flagged out_of_fence with a distance band, never rejected", () => {
    const outside = evaluateGeofence(BRANCH, { latitude: northOf(3000), longitude: BRANCH.longitude, accuracyMeters: 10 });
    expect(outside).toMatchObject({ result: "outside", flag: "out_of_fence", distanceBand: "1–5 km" });
    expect(outside.distanceMeters).toBeCloseTo(3000, 0);
  });

  it.each([
    [400, "under 1 km"],
    [3000, "1–5 km"],
    [7000, "5–10 km"],
    [12000, "over 10 km"],
  ])("a point %i m away is in the %s band", (meters, band) => {
    expect(evaluateGeofence(BRANCH, { latitude: northOf(meters), longitude: BRANCH.longitude, accuracyMeters: 10 }).distanceBand).toBe(band);
  });

  it("accuracy exactly at the branch maximum is accepted; one metre worse is imprecise", () => {
    expect(evaluateGeofence(BRANCH, { latitude: BRANCH.latitude, longitude: BRANCH.longitude, accuracyMeters: 100 }).result).toBe("inside");
    expect(evaluateGeofence(BRANCH, { latitude: BRANCH.latitude, longitude: BRANCH.longitude, accuracyMeters: 101 }))
      .toMatchObject({ result: "imprecise", flag: "location_imprecise", distanceBand: null });
  });

  it("accuracy of 400 m is imprecise, even when the reading is close to the branch (spec 52 example)", () => {
    expect(evaluateGeofence(BRANCH, { latitude: northOf(5), longitude: BRANCH.longitude, accuracyMeters: 400 }))
      .toMatchObject({ result: "imprecise", flag: "location_imprecise" });
  });

  it("no reading, a malformed reading or a negative accuracy is unavailable, with no distance", () => {
    const unavailable = { result: "unavailable", distanceMeters: null, flag: "location_unavailable", distanceBand: null };
    expect(evaluateGeofence(BRANCH, null)).toEqual(unavailable);
    expect(evaluateGeofence(BRANCH, { latitude: Number.NaN, longitude: BRANCH.longitude, accuracyMeters: 10 })).toEqual(unavailable);
    expect(evaluateGeofence(BRANCH, { latitude: 91, longitude: BRANCH.longitude, accuracyMeters: 10 })).toEqual(unavailable);
    expect(evaluateGeofence(BRANCH, { latitude: BRANCH.latitude, longitude: BRANCH.longitude, accuracyMeters: -1 })).toEqual(unavailable);
  });

  it("refuses a branch whose fence is not configured, rather than guessing one", () => {
    const reading = { latitude: BRANCH.latitude, longitude: BRANCH.longitude, accuracyMeters: 10 };
    expect(() => evaluateGeofence({ ...BRANCH, geofenceRadiusMeters: 0 }, reading)).toThrow("Invalid branch geofence configuration");
    expect(() => evaluateGeofence({ ...BRANCH, maxAccuracyMeters: 0 }, reading)).toThrow("Invalid branch geofence configuration");
    expect(() => evaluateGeofence({ ...BRANCH, latitude: 100 }, reading)).toThrow("Invalid branch geofence configuration");
  });
});
