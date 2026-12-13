import 'server-only';

const FLIGHT_API_URL = "https://api.adsb.lol/v2";



import {
    LocationAircraftResponse,
    LocationAircraftData,
    RouteResponseItem,
    RouteResponse,
    routeSetRequest
} from "@/types/flights";
import { normalizeRouteCallsign } from "@/utils/utils";

const ROUTE_CACHE_TTL_MS = 5 * 60 * 60 * 1000;
const ROUTESET_MIN_INTERVAL_MS = 30_000;

const routeCache = new Map<string, { expiresAt: number; route: RouteResponseItem }>();
let lastRouteSetRequestAt = 0;

export async function getFlightDataByLocation(lat: number, lon: number): Promise<LocationAircraftData[]> {
    const url = `${FLIGHT_API_URL}/point/${lat}/${lon}/250`;
    console.log(`[SERVER] Fetching flight data for location: lat=${lat}, lon=${lon} from ${url}`);

    try {
        const response = await fetch(url, {
            cache: 'no-store',
            headers: {
                "User-Agent": "Flipboard Plane Tracker (personal) (https://github.com/bradley3322)"
            }
        });

        if (!response.ok) {
            const errorBody = await response.text();
            console.error(`[SERVER] Failed to fetch flight data: ${response.status} ${response.statusText}. Response: ${errorBody}`);
            throw new Error(`Failed to fetch flight data: ${response.statusText}`);
        }

        const locationFlightsResponse: LocationAircraftResponse = await response.json();
        const flights: LocationAircraftData[] = locationFlightsResponse.ac;
        return flights;

    } catch (error) {
        console.error("[SERVER] Error fetching or processing flights data by location:", error);
        return [];
    }
}

async function fetchRouteSet(planes: routeSetRequest): Promise<RouteResponse> {
    const url = `http://adsb.im/api/0/routeset`;
    console.log(`[SERVER] Fetching route data for planes: ${JSON.stringify(planes)} from ${url}`);

    const response = await fetch(url, {
        method: "POST",
        headers: {
            "Content-Type": "application/json",
            "Accept": "application/json",
            "User-Agent": "Flipboard Plane Tracker (personal) (https://github.com/bradley3322)"
        },
        body: JSON.stringify(planes),
        cache: 'no-store',
    });

    if (!response.ok) {
        const errorBody = await response.text();
        throw new Error(
            `Failed to fetch route data: ${response.status} ${response.statusText}. Response: ${errorBody}`
        );
    }

    console.log(`[SERVER] Route set response status: ${response.status} from ${url}`);
    return response.json();
}

export async function getFlightDataByRouteSet(planes: routeSetRequest): Promise<RouteResponse> {
    const uniquePlanes = new Map<string, routeSetRequest["planes"][number]>();
    for (const plane of planes.planes) {
        const callsign = normalizeRouteCallsign(plane?.callsign);
        if (callsign && !uniquePlanes.has(callsign)) {
            uniquePlanes.set(callsign, { ...plane, callsign });
        }
    }

    const routes: RouteResponse = [];
    const uncachedPlanes: routeSetRequest["planes"] = [];
    for (const plane of uniquePlanes.values()) {
        const cached = routeCache.get(plane.callsign);
        if (cached && cached.expiresAt > Date.now()) {
            routes.push(cached.route);
            continue;
        }
        if (cached) routeCache.delete(plane.callsign);
        uncachedPlanes.push(plane);
    }

    if (uncachedPlanes.length === 0) return routes;
    if (Date.now() - lastRouteSetRequestAt < ROUTESET_MIN_INTERVAL_MS) {
        console.warn("[SERVER] Skipping routeset request during the 30-second cooldown.");
        return routes;
    }

    lastRouteSetRequestAt = Date.now();
    try {
        const upstreamRoutes = await fetchRouteSet({ planes: uncachedPlanes });
        if (!Array.isArray(upstreamRoutes)) {
            throw new Error("Invalid routeset response: expected an array.");
        }

        for (const route of upstreamRoutes) {
            const callsign = normalizeRouteCallsign(route?.callsign);
            if (!callsign) {
                console.warn("[SERVER] Ignoring route response item without a valid callsign.");
                continue;
            }

            const normalizedRoute = { ...route, callsign };
            routeCache.set(callsign, {
                expiresAt: Date.now() + ROUTE_CACHE_TTL_MS,
                route: normalizedRoute,
            });
            routes.push(normalizedRoute);
        }
        return routes;
    } finally {
        lastRouteSetRequestAt = Date.now();
    }
}

