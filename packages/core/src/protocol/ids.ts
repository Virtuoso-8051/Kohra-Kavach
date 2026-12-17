/**
 * Primitive identifiers and value types shared by every Kohra Kavach message.
 * Units are SI throughout: metres, seconds, m/s, m/s². Times are Unix epoch milliseconds.
 */
import { z } from 'zod';

export const PROTOCOL_VERSION = 1 as const;

/** Root of every MQTT topic. Versioned so a v2 can run side by side. */
export const TOPIC_ROOT = 'kk/v1' as const;

/** Lowercase slug, safe inside MQTT topic segments and DynamoDB keys. */
const slug = (maxLength: number) =>
  z
    .string()
    .max(maxLength)
    .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, 'lowercase letters, digits and single hyphens only');

/** Corridor (a road we cover), e.g. "yamuna-exp", "test-road". */
export const CorridorId = slug(32);
export type CorridorId = z.infer<typeof CorridorId>;

/** One travel direction of a corridor, e.g. "nb", "sb", "fwd", "rev". */
export const CarriagewayId = slug(16);
export type CarriagewayId = z.infer<typeof CarriagewayId>;

/** Rotating anonymous session id of a vehicle/phone. Never a name or phone number. */
export const SessionId = z.string().regex(/^[A-Za-z0-9_-]{8,64}$/, 'anonymous session id');
export type SessionId = z.infer<typeof SessionId>;

/** Index of a fixed-length stretch of carriageway (see BAND_LENGTH_M in topics.ts). */
export const BandIndex = z.number().int().min(0).max(9999);

/** Unix epoch milliseconds, sanity-bounded to 2020..2100. */
export const EpochMs = z.number().int().min(1_577_836_800_000).max(4_102_444_800_000);

export const Probability = z.number().min(0).max(1);
export const Latitude = z.number().min(-90).max(90);
export const Longitude = z.number().min(-180).max(180);

/** Distance along a carriageway from its start, in metres. Increases in the direction of travel. */
export const ChainageM = z.number().min(0).max(2_000_000);

/** Speeds are m/s; 80 m/s = 288 km/h is a generous physical ceiling. */
export const SpeedMps = z.number().min(0).max(80);

/** Who produced a message. */
export const Source = z.enum(['phone', 'ghost', 'telematics', 'ops']);
export type Source = z.infer<typeof Source>;

export const VehicleClass = z.enum(['CAR', 'TRUCK', 'BUS', 'TWO_WHEELER']);
export type VehicleClass = z.infer<typeof VehicleClass>;
