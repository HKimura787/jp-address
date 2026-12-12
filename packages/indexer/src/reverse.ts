import { join } from "node:path";
import Database from "better-sqlite3";
import { ContractError, type AddressRecord, type MatchLevel, type ReverseRequest, type ReverseResponse } from "@jp-address/contracts";
import { asComponents, formatAddress } from "@jp-address/core";
import type { GenerationRef } from "./index.js";

const EARTH_RADIUS_M = 6_371_008.8;
const RAD = Math.PI / 180;

function pointLevel(record: AddressRecord): MatchLevel {
  if (record.house_number) return "residence";
  if (record.parcel_number) return "parcel";
  if (record.block) return "block";
  if (record.koaza) return "koaza";
  if (record.chome) return "chome";
  if (record.oaza_cho) return "oaza_cho";
  if (record.city || record.ward || record.county) return "municipality";
  return "prefecture";
}

function validate(request: ReverseRequest): Required<ReverseRequest> {
  if (!request || typeof request !== "object") throw new ContractError("request body must be an object");
  const { latitude, longitude, radius_m = 1000, limit = 5 } = request;
  if (!Number.isFinite(latitude) || Math.abs(latitude) > 90) throw new ContractError("latitude must be between -90 and 90");
  if (!Number.isFinite(longitude) || Math.abs(longitude) > 180) throw new ContractError("longitude must be between -180 and 180");
  if (!Number.isFinite(radius_m) || radius_m <= 0 || radius_m > 50000) throw new ContractError("radius_m must be positive and at most 50000");
  if (!Number.isInteger(limit) || limit < 1 || limit > 100) throw new ContractError("limit must be an integer between 1 and 100");
  return { latitude, longitude, radius_m, limit };
}

/** Search a previously verified generation for registered points, not polygon membership. */
export function reverseGeocode(ref: GenerationRef, request: ReverseRequest): ReverseResponse {
  const { latitude, longitude, radius_m, limit } = validate(request);
  const response: ReverseResponse = { latitude, longitude, radius_m, generation_id: ref.id, results: [] };
  const arc = radius_m / EARTH_RADIUS_M;
  const latSpan = arc / RAD;
  const cosLat = Math.cos(latitude * RAD);
  const lonSpan = Math.abs(latitude) + latSpan >= 90 ? 180 : Math.asin(Math.sin(arc) / cosLat) / RAD;
  const db = new Database(join(ref.path, "index.sqlite"), { readonly: true, fileMustExist: true });
  try {
    // Both indexed and legacy generations use this range query. Read only
    // coordinates and rowids until we know which points will be returned.
    const points = db.prepare(`
      SELECT rowid, latitude, longitude FROM addresses
      WHERE latitude BETWEEN ? AND ? AND longitude IS NOT NULL
      AND (longitude BETWEEN ? AND ? OR abs(longitude - ?) >= ?)
    `).iterate(latitude - latSpan, latitude + latSpan, longitude - lonSpan, longitude + lonSpan, longitude, 360 - lonSpan);
    const nearest: { rowid: number; distance: number }[] = [];
    for (const point of points as Iterable<{ rowid: number; latitude: number; longitude: number }>) {
      const delta = Math.abs(point.longitude - longitude);
      const a = Math.sin((point.latitude - latitude) * RAD / 2) ** 2 +
        cosLat * Math.cos(point.latitude * RAD) * Math.sin(Math.min(delta, 360 - delta) * RAD / 2) ** 2;
      const distance = 2 * EARTH_RADIUS_M * Math.asin(Math.sqrt(Math.min(1, a)));
      if (distance > radius_m) continue;
      // Resolve floating point noise at sub-micrometre scale before comparing ties.
      const rounded = Math.round(distance * 1e6) / 1e6;
      if (nearest.length >= limit && rounded > nearest[limit - 1].distance) continue;
      let at = Math.min(nearest.length, limit);
      while (at > 0 && nearest[at - 1].distance > rounded) at--;
      if (at === limit) nearest.push({ rowid: point.rowid, distance: rounded });
      else nearest.splice(at, 0, { rowid: point.rowid, distance: rounded });
      if (nearest.length > limit && nearest[limit].distance > nearest[limit - 1].distance) nearest.length = limit;
    }
    const lookup = db.prepare("SELECT * FROM addresses WHERE rowid = ?");
    for (const { rowid, distance } of nearest) {
      const record = lookup.get(rowid) as AddressRecord;
      response.results.push({
        id: record.id, components:asComponents(record), address: formatAddress(record), point_level: pointLevel(record),
        latitude: record.latitude!, longitude: record.longitude!, distance_m: distance
      });
    }
    response.results.sort((a, b) => a.distance_m - b.distance_m || a.id.localeCompare(b.id, "en"));
    return response;
  } finally { db.close(); }
}
