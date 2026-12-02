// Geocoding (OpenStreetMap Nominatim) and driving routes (OSRM).
// By default these use the free public servers, which are for light use only.
// In production, run both on your own computer with Uzbekistan's map data
// (deploy/PHONE-SETUP.md, "Maps") and set NOMINATIM_URL and OSRM_URL.
import { config } from "./config.js";

const USER_AGENT = "ai-taxi-operator/0.1";
const NOMINATIM = config.maps.nominatimUrl.replace(/\/$/, "");
const OSRM = config.maps.osrmUrl.replace(/\/$/, "");
const PUBLIC_NOMINATIM = NOMINATIM.includes("nominatim.openstreetmap.org");

// The public Nominatim server allows at most 1 request per second. Your own has no limit.
let queue = Promise.resolve();
let lastCall = 0;
function throttled(fn) {
  if (!PUBLIC_NOMINATIM) return fn();
  const run = queue.then(async () => {
    const wait = lastCall + 1100 - Date.now();
    if (wait > 0) await new Promise((r) => setTimeout(r, wait));
    try {
      return await fn();
    } finally {
      lastCall = Date.now();
    }
  });
  queue = run.catch(() => {});
  return run;
}

const cache = new Map();

async function nominatim(path, params) {
  const url = new URL(`${NOMINATIM}${path}`);
  url.search = new URLSearchParams({
    format: "jsonv2",
    addressdetails: "1",
    ...(config.nominatimEmail && { email: config.nominatimEmail }),
    ...params,
  });
  const key = url.toString();
  if (cache.has(key)) return cache.get(key);

  const data = await throttled(async () => {
    const res = await fetch(url, { headers: { "User-Agent": USER_AGENT } });
    if (!res.ok) throw new Error(`Geocoding service error ${res.status}`);
    return res.json();
  });
  cache.set(key, data);
  return data;
}

function shortLabel(r) {
  const a = r.address || {};
  const street = [a.road, a.house_number].filter(Boolean).join(" ");
  const city = a.city || a.town || a.village || a.county || a.state;
  const parts = [r.name, street, a.suburb || a.neighbourhood, city].filter(Boolean);
  const unique = [...new Set(parts)].slice(0, 3);
  return unique.length ? unique.join(", ") : r.display_name;
}

function toPlace(r) {
  return { label: shortLabel(r), fullAddress: r.display_name, lat: Number(r.lat), lon: Number(r.lon) };
}

export function distanceKm(a, b) {
  const rad = (d) => (d * Math.PI) / 180;
  const dLat = rad(b.lat - a.lat);
  const dLon = rad(b.lon - a.lon);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLon / 2) ** 2;
  return 2 * 6371 * Math.asin(Math.sqrt(h));
}

/** Returns up to 3 candidate places, best match first. */
export async function geocode(query) {
  const params = { limit: "3", ...(config.countryCodes && { countrycodes: config.countryCodes }) };
  const area = config.serviceArea;
  // Try within the service area first so "Central Station" finds the local one.
  if (area && !query.toLowerCase().includes(area.toLowerCase())) {
    const local = await nominatim("/search", { ...params, q: `${query}, ${area}` });
    if (local.length) return local.map(toPlace);
  }
  const results = await nominatim("/search", { ...params, q: query });
  return results.map(toPlace);
}

export async function reverseGeocode(lat, lon) {
  const r = await nominatim("/reverse", { lat: String(lat), lon: String(lon) });
  if (!r || r.error) return { label: `${lat.toFixed(5)}, ${lon.toFixed(5)}`, fullAddress: "", lat, lon };
  return { ...toPlace(r), lat, lon };
}

/** Driving route between two places. Falls back to a straight-line estimate if OSRM is down. */
export async function route(from, to) {
  const key = `route:${from.lat},${from.lon};${to.lat},${to.lon}`;
  if (cache.has(key)) return cache.get(key);

  let result;
  try {
    const url = `${OSRM}/route/v1/driving/${from.lon},${from.lat};${to.lon},${to.lat}?overview=full&geometries=geojson`;
    const res = await fetch(url, { headers: { "User-Agent": USER_AGENT } });
    const data = await res.json();
    if (data.code !== "Ok" || !data.routes?.length) throw new Error(data.message || data.code);
    const r = data.routes[0];
    result = {
      distanceKm: r.distance / 1000,
      durationMin: r.duration / 60,
      geometry: r.geometry.coordinates.map(([lon, lat]) => [lat, lon]),
      approximate: false,
    };
  } catch {
    const km = distanceKm(from, to) * 1.3; // typical road-vs-straight-line detour
    result = {
      distanceKm: km,
      durationMin: (km / 30) * 60, // ~30 km/h average city speed
      geometry: [
        [from.lat, from.lon],
        [to.lat, to.lon],
      ],
      approximate: true,
    };
  }
  cache.set(key, result);
  return result;
}
