// routes/weather.ts
// The authenticated weather surface for the My Day briefing and the
// weather-aware Day Planner.
//
//   GET  /api/v1/weather            — the household's location config plus the
//                                     current/today forecast (30-minute cache,
//                                     graceful fallback when unconfigured or
//                                     unreachable).
//   GET  /api/v1/weather/locations  — a place-name search (Open-Meteo geocoding
//                                     proxy) so a household can pick its town.
//   PUT  /api/v1/weather/location   — set the household weather location + unit.
//
// The location is a single household setting, like the timezone: one home, one
// forecast. It carries no per-user privacy boundary of its own (it is not
// attached to any task or container), so any authenticated member may read and
// set it, and the change is recorded in the family activity stream.
import { Hono } from 'hono';
import { zValidator } from '@hono/zod-validator';
import { z } from 'zod';
import type { AuthEnv } from '../auth';
import type { SqliteFacade } from '../db-core';
import { NAMESPACE_HOUSEHOLD_ID } from '../db-core';
import { isoNow } from '../workspace-core';
import { recordActivity } from '../activity';
import {
  clearWeatherCache,
  fetchForecast,
  geocodeLocation,
  getCachedWeather,
  logWeatherFailure,
  setCachedWeather,
  type TemperatureUnit,
  type WeatherLocation,
} from '../weather';

const TEMPERATURE_UNIT = z.enum(['fahrenheit', 'celsius']);

interface HouseholdWeather {
  location: WeatherLocation | null;
  temperatureUnit: TemperatureUnit;
}

function asUnit(value: unknown): TemperatureUnit {
  return value === 'celsius' ? 'celsius' : 'fahrenheit';
}

async function readHouseholdWeather(db: SqliteFacade): Promise<HouseholdWeather> {
  const res = await db.execute({
    sql: `SELECT weather_location_name, weather_latitude, weather_longitude, temperature_unit
          FROM households WHERE id = ? LIMIT 1`,
    args: [NAMESPACE_HOUSEHOLD_ID],
  });
  const row = res.rows[0] as Record<string, unknown> | undefined;
  const name = row?.weather_location_name == null ? null : String(row.weather_location_name);
  const latitude = row?.weather_latitude == null ? null : Number(row.weather_latitude);
  const longitude = row?.weather_longitude == null ? null : Number(row.weather_longitude);
  const location =
    name && Number.isFinite(latitude) && Number.isFinite(longitude)
      ? { name, latitude: latitude as number, longitude: longitude as number }
      : null;
  return { location, temperatureUnit: asUnit(row?.temperature_unit) };
}

const weatherRoutes = new Hono<AuthEnv>();

// ── Current weather ─────────────────────────────────────────────────────────
weatherRoutes.get('/', async (c) => {
  const db = c.get('db');
  const familyId = c.get('familyId');
  const { location, temperatureUnit } = await readHouseholdWeather(db);

  if (!location) {
    return c.json({
      configured: false,
      location: null,
      temperatureUnit,
      current: null,
      fetchedAt: null,
      error: null,
    });
  }

  const cached = getCachedWeather(familyId);
  if (cached && cached.temperatureUnit === temperatureUnit) {
    return c.json({
      configured: true,
      location: cached.location,
      temperatureUnit,
      current: cached.current,
      fetchedAt: cached.fetchedAt,
      error: null,
    });
  }

  try {
    const current = await fetchForecast(location, temperatureUnit);
    const fetchedAt = isoNow();
    setCachedWeather(familyId, { location, temperatureUnit, current, fetchedAt });
    return c.json({ configured: true, location, temperatureUnit, current, fetchedAt, error: null });
  } catch (error) {
    // Graceful fallback: keep the configured location, just omit the reading.
    logWeatherFailure('current', error);
    return c.json({
      configured: true,
      location,
      temperatureUnit,
      current: null,
      fetchedAt: null,
      error: 'Weather is unavailable right now.',
    });
  }
});

// ── Place-name search ───────────────────────────────────────────────────────
weatherRoutes.get('/locations', async (c) => {
  const q = (c.req.query('q') ?? '').trim();
  if (q.length < 2) return c.json({ locations: [] });
  if (q.length > 120) return c.json({ error: 'Search query is too long' }, 400);
  try {
    const locations = await geocodeLocation(q);
    return c.json({ locations });
  } catch (error) {
    logWeatherFailure('geocode', error);
    return c.json({ error: 'Location search is unavailable right now.' }, 502);
  }
});

// ── Set the household location + unit ───────────────────────────────────────
weatherRoutes.put(
  '/location',
  zValidator(
    'json',
    z.object({
      name: z.string().trim().min(1).max(120),
      latitude: z.number().min(-90).max(90),
      longitude: z.number().min(-180).max(180),
      temperatureUnit: TEMPERATURE_UNIT.optional(),
    }),
  ),
  async (c) => {
    const db = c.get('db');
    const userId = c.get('userId');
    const familyId = c.get('familyId');
    const body = c.req.valid('json');
    const existing = await readHouseholdWeather(db);
    const temperatureUnit = body.temperatureUnit ?? existing.temperatureUnit;

    await db.execute({
      sql: `UPDATE households
              SET weather_location_name = ?, weather_latitude = ?, weather_longitude = ?,
                  temperature_unit = ?, updated_at = ?
            WHERE id = ?`,
      args: [
        body.name,
        body.latitude,
        body.longitude,
        temperatureUnit,
        isoNow(),
        NAMESPACE_HOUSEHOLD_ID,
      ],
    });
    clearWeatherCache(familyId);

    await recordActivity(db, {
      actorUserId: userId,
      action: 'household.weather_location_changed',
      entityType: 'household',
      entityId: NAMESPACE_HOUSEHOLD_ID,
      summary: `set the household weather location to ${body.name}`,
      visibility: 'family',
      ownerUserId: userId,
      metadata: { name: body.name, temperatureUnit },
    });

    return c.json({
      location: { name: body.name, latitude: body.latitude, longitude: body.longitude },
      temperatureUnit,
    });
  },
);

export { weatherRoutes };
