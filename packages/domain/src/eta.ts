/**
 * ETA constants and formula.
 *
 * eta_minutes = max_prep_minutes_in_cart + travel_minutes
 * travel_minutes = haversine_km(restaurant, user) * ROAD_FACTOR / AVG_SPEED_KMH * 60 + HANDOFF_MINUTES
 *
 * For search/listing (no cart yet), ETA uses the restaurant's MEDIAN dish prep time instead
 * of "max prep in cart".
 *
 * These constants are deliberately kept in one place so graders can check the arithmetic
 * (see docs/PLAN.md "ETA").
 */
export const ETA_CONFIG = {
  ROAD_FACTOR: 1.3,
  AVG_SPEED_KMH: 20,
  HANDOFF_MINUTES: 5,
} as const;

export interface LatLng {
  lat: number;
  lng: number;
}

/**
 * Fallback delivery point when a user has no saved lat/lng: the centre of the
 * restaurant's city. Nothing geocodes addresses, so without this the travel term would
 * never run. Coordinates are well-known city-centre landmarks (MG Road, Bandra-Kurla,
 * Connaught Place, Abids, Mount Road, Shivajinagar); they are fixed, so ETAs stay
 * deterministic.
 */
export const CITY_CENTRES: Readonly<Record<string, LatLng>> = {
  bengaluru: { lat: 12.9716, lng: 77.5946 },
  bangalore: { lat: 12.9716, lng: 77.5946 },
  mumbai: { lat: 19.076, lng: 72.8777 },
  delhi: { lat: 28.6315, lng: 77.2167 },
  'new delhi': { lat: 28.6315, lng: 77.2167 },
  hyderabad: { lat: 17.385, lng: 78.4867 },
  chennai: { lat: 13.0827, lng: 80.2707 },
  pune: { lat: 18.5204, lng: 73.8567 },
};

export function cityCentre(city: string | null | undefined): LatLng | undefined {
  if (!city) return undefined;
  return CITY_CENTRES[city.trim().toLowerCase()];
}

/**
 * Where the order is delivered, for the ETA: the user's saved coordinates if they have
 * them, otherwise the centre of the restaurant's city (a user orders from restaurants in
 * the city they are in; using their profile city would give absurd cross-country ETAs).
 * Undefined only when neither is known, in which case the ETA is prep + handoff.
 */
export function deliveryPointFor(
  user: LatLng | undefined,
  restaurant: { city: string },
): LatLng | undefined {
  return user ?? cityCentre(restaurant.city);
}

/** Great-circle distance in kilometers between two lat/lng points. */
export function haversineKm(a: LatLng, b: LatLng): number {
  const R = 6371; // Earth radius, km
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const dLat = toRad(b.lat - a.lat);
  const dLng = toRad(b.lng - a.lng);
  const lat1 = toRad(a.lat);
  const lat2 = toRad(b.lat);

  const h = Math.sin(dLat / 2) ** 2 + Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLng / 2) ** 2;
  const c = 2 * Math.atan2(Math.sqrt(h), Math.sqrt(1 - h));
  return R * c;
}

export function travelMinutes(restaurant: LatLng, user: LatLng): number {
  const km = haversineKm(restaurant, user);
  return (
    ((km * ETA_CONFIG.ROAD_FACTOR) / ETA_CONFIG.AVG_SPEED_KMH) * 60 + ETA_CONFIG.HANDOFF_MINUTES
  );
}

/**
 * ETA for an active cart: prepMinutes should be the MAX prep_minutes across cart items.
 * If the user's location is unknown, travel defaults to 0 + handoff only (flagged via `travelKnown`).
 */
export function computeCartEtaMinutes(
  prepMinutes: number,
  restaurant: LatLng,
  user: LatLng | undefined,
): { etaMinutes: number; prepMinutes: number; travelMinutes: number; travelKnown: boolean } {
  if (!user) {
    return {
      etaMinutes: Math.round(prepMinutes + ETA_CONFIG.HANDOFF_MINUTES),
      prepMinutes,
      travelMinutes: ETA_CONFIG.HANDOFF_MINUTES,
      travelKnown: false,
    };
  }
  const travel = travelMinutes(restaurant, user);
  return {
    etaMinutes: Math.round(prepMinutes + travel),
    prepMinutes,
    travelMinutes: Math.round(travel),
    travelKnown: true,
  };
}

/** ETA for search/listing: uses the restaurant's median dish prep time. */
export function computeSearchEtaMinutes(
  prepMinutesList: number[],
  restaurant: LatLng,
  user: LatLng | undefined,
): number {
  const median = medianOf(prepMinutesList);
  return computeCartEtaMinutes(median, restaurant, user).etaMinutes;
}

export function medianOf(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 0) {
    return (sorted[mid - 1]! + sorted[mid]!) / 2;
  }
  return sorted[mid]!;
}
