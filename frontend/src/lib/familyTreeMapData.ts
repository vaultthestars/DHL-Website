/** City pins + migration arcs for the family-tree map view. */

import {
  displayNameFromFields,
  type CityStay,
  type FamilyTreeData,
} from "./familyTreeStore";
import { generationHue, hueToRgb } from "./familyTreePhysics3d";

export type LatLng = { lat: number; lng: number };

export type MapCityPin = {
  key: string;
  city: string;
  lat: number;
  lng: number;
  people: Array<{ id: string; name: string }>;
};

export type MapMigrationArc = {
  id: string;
  personId: string;
  personName: string;
  fromCity: string;
  toCity: string;
  from: LatLng;
  to: LatLng;
  color: string;
  /** Sorted stay index within that person's timeline. */
  step: number;
};

const GEO_CACHE_KEY = "dhl-family-tree-geocode-v1";

type GeoCache = Record<string, LatLng | null>;

function loadGeoCache(): GeoCache {
  try {
    const raw = localStorage.getItem(GEO_CACHE_KEY);
    if (!raw) {
      return {};
    }
    const parsed = JSON.parse(raw) as GeoCache;
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

function saveGeoCache(cache: GeoCache) {
  try {
    localStorage.setItem(GEO_CACHE_KEY, JSON.stringify(cache));
  } catch {
    // ignore quota
  }
}

function normalizeCityQuery(city: string): string {
  return city.trim().replace(/\s+/g, " ");
}

function cacheKey(city: string): string {
  return normalizeCityQuery(city).toLowerCase();
}

/** Open-Meteo geocoding (OSM/GeoNames-derived, CORS-friendly, no key). */
export async function geocodeCity(city: string): Promise<LatLng | null> {
  const q = normalizeCityQuery(city);
  if (q.length < 2) {
    return null;
  }
  const key = cacheKey(q);
  const cache = loadGeoCache();
  if (Object.prototype.hasOwnProperty.call(cache, key)) {
    return cache[key];
  }
  try {
    const url = new URL("https://geocoding-api.open-meteo.com/v1/search");
    url.searchParams.set("name", q);
    url.searchParams.set("count", "1");
    url.searchParams.set("language", "en");
    const res = await fetch(url.toString());
    if (!res.ok) {
      cache[key] = null;
      saveGeoCache(cache);
      return null;
    }
    const json = (await res.json()) as {
      results?: Array<{ latitude: number; longitude: number; name?: string }>;
    };
    const hit = json.results?.[0];
    const coords =
      hit && Number.isFinite(hit.latitude) && Number.isFinite(hit.longitude)
        ? { lat: hit.latitude, lng: hit.longitude }
        : null;
    cache[key] = coords;
    saveGeoCache(cache);
    return coords;
  } catch {
    return null;
  }
}

export async function geocodeCities(
  cities: string[],
  onProgress?: (done: number, total: number) => void
): Promise<Map<string, LatLng>> {
  const unique = Array.from(
    new Set(cities.map(normalizeCityQuery).filter((c) => c.length >= 2))
  );
  const out = new Map<string, LatLng>();
  let done = 0;
  for (const city of unique) {
    const coords = await geocodeCity(city);
    if (coords) {
      out.set(cacheKey(city), coords);
    }
    done += 1;
    onProgress?.(done, unique.length);
    // Be polite to the free geocoder when resolving many new cities.
    if (done < unique.length) {
      await new Promise((r) => setTimeout(r, 80));
    }
  }
  return out;
}

function citiesFieldId(data: FamilyTreeData): string | null {
  const field = data.schema.find((f) => f.type === "citylist");
  return field?.id || null;
}

function sortStays(stays: CityStay[]): CityStay[] {
  return stays
    .filter((s) => normalizeCityQuery(s.city).length >= 2)
    .slice()
    .sort((a, b) => {
      const as = a.start || a.end || "";
      const bs = b.start || b.end || "";
      if (as && bs && as !== bs) {
        return as.localeCompare(bs);
      }
      if (as && !bs) {
        return -1;
      }
      if (!as && bs) {
        return 1;
      }
      return 0;
    });
}

function personColor(data: FamilyTreeData, personId: string): string {
  let minG = Infinity;
  let maxG = -Infinity;
  data.nodes.forEach((n) => {
    const g = n.generation ?? 0;
    minG = Math.min(minG, g);
    maxG = Math.max(maxG, g);
  });
  const person = data.nodes.find((n) => n.id === personId);
  const hue = generationHue(person?.generation ?? 0, minG, maxG);
  const rgb = hueToRgb(hue);
  const toHex = (x: number) =>
    Math.round(x * 255)
      .toString(16)
      .padStart(2, "0");
  return `#${toHex(rgb.r)}${toHex(rgb.g)}${toHex(rgb.b)}`;
}

export type MapBuildResult = {
  pins: MapCityPin[];
  arcs: MapMigrationArc[];
  unresolved: string[];
};

/** Build pins + per-person migration arcs from geocoded city stays. */
export function buildFamilyMapData(
  data: FamilyTreeData,
  coordsByCity: Map<string, LatLng>
): MapBuildResult {
  const fieldId = citiesFieldId(data);
  if (!fieldId) {
    return { pins: [], arcs: [], unresolved: [] };
  }

  const pinPeople = new Map<
    string,
    { city: string; lat: number; lng: number; people: Map<string, string> }
  >();
  const arcs: MapMigrationArc[] = [];
  const unresolved = new Set<string>();

  for (const person of data.nodes) {
    const raw = person.fields[fieldId];
    const stays = Array.isArray(raw) ? sortStays(raw as CityStay[]) : [];
    if (!stays.length) {
      continue;
    }
    const name = displayNameFromFields(person, data.schema);
    const color = personColor(data, person.id);
    const resolved: Array<{ city: string; lat: number; lng: number }> = [];

    for (const stay of stays) {
      const city = normalizeCityQuery(stay.city);
      const coords = coordsByCity.get(cacheKey(city));
      if (!coords) {
        unresolved.add(city);
        continue;
      }
      resolved.push({ city, ...coords });
      const key = cacheKey(city);
      let pin = pinPeople.get(key);
      if (!pin) {
        pin = {
          city,
          lat: coords.lat,
          lng: coords.lng,
          people: new Map(),
        };
        pinPeople.set(key, pin);
      }
      pin.people.set(person.id, name);
    }

    for (let i = 0; i < resolved.length - 1; i += 1) {
      const from = resolved[i];
      const to = resolved[i + 1];
      if (cacheKey(from.city) === cacheKey(to.city)) {
        continue;
      }
      arcs.push({
        id: `${person.id}:${i}:${from.city}->${to.city}`,
        personId: person.id,
        personName: name,
        fromCity: from.city,
        toCity: to.city,
        from: { lat: from.lat, lng: from.lng },
        to: { lat: to.lat, lng: to.lng },
        color,
        step: i,
      });
    }
  }

  const pins: MapCityPin[] = Array.from(pinPeople.entries()).map(
    ([key, pin]) => ({
      key,
      city: pin.city,
      lat: pin.lat,
      lng: pin.lng,
      people: Array.from(pin.people.entries()).map(([id, name]) => ({
        id,
        name,
      })),
    })
  );

  return {
    pins,
    arcs,
    unresolved: Array.from(unresolved).sort(),
  };
}

export function collectCityNames(data: FamilyTreeData): string[] {
  const fieldId = citiesFieldId(data);
  if (!fieldId) {
    return [];
  }
  const names: string[] = [];
  for (const person of data.nodes) {
    const raw = person.fields[fieldId];
    if (!Array.isArray(raw)) {
      continue;
    }
    for (const stay of raw as CityStay[]) {
      const city = normalizeCityQuery(stay.city);
      if (city.length >= 2) {
        names.push(city);
      }
    }
  }
  return names;
}

/** Approximate great-circle arc with a slight altitude bulge for map polylines. */
export function curvedArcLatLngs(
  from: LatLng,
  to: LatLng,
  segments = 28
): LatLng[] {
  const points: LatLng[] = [];
  const midLat = (from.lat + to.lat) / 2;
  const midLng = (from.lng + to.lng) / 2;
  // Offset the midpoint perpendicular to the chord for a gentle curve.
  const dLat = to.lat - from.lat;
  const dLng = to.lng - from.lng;
  const len = Math.sqrt(dLat * dLat + dLng * dLng) || 1;
  const bulge = Math.min(8, len * 0.18);
  const ctrl = {
    lat: midLat + (-dLng / len) * bulge,
    lng: midLng + (dLat / len) * bulge,
  };
  for (let i = 0; i <= segments; i += 1) {
    const t = i / segments;
    const u = 1 - t;
    points.push({
      lat: u * u * from.lat + 2 * u * t * ctrl.lat + t * t * to.lat,
      lng: u * u * from.lng + 2 * u * t * ctrl.lng + t * t * to.lng,
    });
  }
  return points;
}
