import { HttpError } from '../utils/httpError.js';
import { mapDatabaseError } from '../market/db.js';
import { invalid } from '../market/params.js';

/**
 * Persistence of the farmer profile (Milestone 13.1).
 *
 * Every statement is scoped by the firebase uid that `requireAuth` took from a VERIFIED token. The uid is a
 * function argument here, never a request field, so there is no code path that reads or writes another
 * farmer's row. The profile holds references to the existing registries only (state, district, mandi,
 * commodities); no phone number, name or token is stored.
 *
 * @typedef {import('pg').PoolClient} Client
 *
 * @typedef {object} ProfileInput
 * @property {string | null} stateId
 * @property {string | null} districtId
 * @property {string | null} marketId
 * @property {string[]} commodityIds Distinct ids.
 */

export const MAX_COMMODITIES = 20;

/**
 * @param {Client} c
 * @param {string} uid
 */
export async function readProfile(c, uid) {
  const { rows } = await c.query(
    `SELECT p.id, p.updated_at,
            s.id AS state_id, s.name AS state_name,
            d.id AS district_id, d.name AS district_name,
            m.id AS market_id, m.name AS market_name
       FROM farmer_profile p
       LEFT JOIN states s ON s.id = p.preferred_state_id
       LEFT JOIN districts d ON d.id = p.preferred_district_id
       LEFT JOIN markets m ON m.id = p.preferred_market_id
      WHERE p.firebase_uid = $1`,
    [uid],
  );
  const row = rows[0];
  if (!row) return emptyProfile();
  const crops = await c.query(
    `SELECT c.id, c.name
       FROM farmer_profile_commodity fc JOIN commodities c ON c.id = fc.commodity_id
      WHERE fc.profile_id = $1 ORDER BY c.name, c.id::text`,
    [row.id],
  );
  return {
    state: row.state_id ? { id: row.state_id, name: row.state_name } : null,
    district: row.district_id ? { id: row.district_id, name: row.district_name } : null,
    market: row.market_id ? { id: row.market_id, name: row.market_name } : null,
    commodities: crops.rows.map((r) => ({ id: r.id, name: r.name })),
    updated_at: row.updated_at.toISOString(),
  };
}

/** What a farmer who has not saved anything yet sees. */
export function emptyProfile() {
  return { state: null, district: null, market: null, commodities: [], updated_at: null };
}

/**
 * Checks that every chosen id exists and that the location is consistent. Messages name the field, never a value.
 *
 * @param {Client} c
 * @param {ProfileInput} input
 */
async function assertRegistryReferences(c, input) {
  if (input.districtId && !input.stateId) throw invalid('"district_id" needs "state_id".');
  if (input.marketId && !input.stateId) throw invalid('"market_id" needs "state_id".');
  if (input.stateId) {
    const r = await c.query('SELECT 1 FROM states WHERE id = $1', [input.stateId]);
    if (r.rowCount === 0) throw invalid('"state_id" is not a known state.');
  }
  if (input.districtId) {
    const r = await c.query('SELECT state_id FROM districts WHERE id = $1', [input.districtId]);
    if (r.rowCount === 0) throw invalid('"district_id" is not a known district.');
    if (r.rows[0].state_id !== input.stateId) {
      throw invalid('"district_id" does not belong to "state_id".');
    }
  }
  if (input.marketId) {
    const r = await c.query('SELECT state_id, district_id FROM markets WHERE id = $1', [
      input.marketId,
    ]);
    if (r.rowCount === 0) throw invalid('"market_id" is not a known mandi.');
    const m = r.rows[0];
    if (m.state_id !== input.stateId) throw invalid('"market_id" does not belong to "state_id".');
    if (input.districtId && m.district_id && m.district_id !== input.districtId) {
      throw invalid('"market_id" does not belong to "district_id".');
    }
  }
  if (input.commodityIds.length > 0) {
    const r = await c.query(
      'SELECT count(*)::int AS n FROM commodities WHERE id = ANY($1::uuid[])',
      [input.commodityIds],
    );
    if (r.rows[0].n !== input.commodityIds.length) {
      throw invalid('"commodity_ids" contains an unknown commodity.');
    }
  }
}

/**
 * Creates or replaces the profile of `uid` in ONE transaction and returns the saved profile.
 *
 * @param {import('../database/pool.js').PoolLike | undefined} pool
 * @param {string} uid Verified Firebase uid.
 * @param {ProfileInput} input
 */
export async function saveProfile(pool, uid, input) {
  if (!pool) throw new HttpError(503, 'DEPENDENCY_UNREACHABLE', 'The database is not configured.');
  /** @type {Client | undefined} */
  let client;
  try {
    client = await pool.connect();
    await client.query('BEGIN');
    try {
      await assertRegistryReferences(client, input);
      const saved = await client.query(
        `INSERT INTO farmer_profile (firebase_uid, preferred_state_id, preferred_district_id, preferred_market_id)
         VALUES ($1, $2, $3, $4)
         ON CONFLICT (firebase_uid) DO UPDATE
            SET preferred_state_id = EXCLUDED.preferred_state_id,
                preferred_district_id = EXCLUDED.preferred_district_id,
                preferred_market_id = EXCLUDED.preferred_market_id,
                updated_at = now()
         RETURNING id`,
        [uid, input.stateId, input.districtId, input.marketId],
      );
      const profileId = saved.rows[0].id;
      await client.query('DELETE FROM farmer_profile_commodity WHERE profile_id = $1', [profileId]);
      if (input.commodityIds.length > 0) {
        await client.query(
          `INSERT INTO farmer_profile_commodity (profile_id, commodity_id)
           SELECT $1, unnest($2::uuid[])`,
          [profileId, input.commodityIds],
        );
      }
      const profile = await readProfile(client, uid);
      await client.query('COMMIT');
      return profile;
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw error;
    }
  } catch (error) {
    // A parallel first save by the same farmer, or a registry row removed between check and write.
    const code = /** @type {{ code?: string }} */ (error ?? {}).code;
    if (code === '23503') throw invalid('A selected place or commodity no longer exists.');
    if (code === '23514') throw invalid('The selected location is not consistent.');
    throw mapDatabaseError(error);
  } finally {
    client?.release();
  }
}
