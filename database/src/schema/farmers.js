import { sql } from 'drizzle-orm';
import { check, index, pgTable, primaryKey, text, timestamp, uuid } from 'drizzle-orm/pg-core';
import { commodities, districts, markets, states } from './registry.js';

/**
 * Farmer profiles (Milestone 13.1, migration 0009).
 *
 * One row per signed-in farmer, keyed by the Firebase user id (`firebase_uid`) that the API takes from a
 * VERIFIED ID token. The client never supplies it. Deliberately minimal personal data:
 *   - no phone number, name, OTP, password or token is stored (Firebase holds the phone number);
 *   - only references to the existing registries: preferred state, district and mandi, and crops.
 *
 * Consistency (a district belongs to the chosen state, a mandi to that state and, when it has one, that
 * district) is validated by the API and backstopped by the trigger `farmer_profile_location_guard`.
 *
 * Privileges (set in the migration): the application role gets SELECT, INSERT, UPDATE on `farmer_profile` and
 * SELECT, INSERT, DELETE on `farmer_profile_commodity`; nothing else, no TRUNCATE. Every other table stays read-only.
 */

export const FIREBASE_UID_MAX_LENGTH = 128;

/** The farmer's saved location and account row. */
export const farmerProfile = pgTable(
  'farmer_profile',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    firebaseUid: text('firebase_uid').notNull().unique('farmer_profile_firebase_uid_uq'),
    preferredStateId: uuid('preferred_state_id').references(() => states.id),
    preferredDistrictId: uuid('preferred_district_id').references(() => districts.id),
    preferredMarketId: uuid('preferred_market_id').references(() => markets.id),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    check(
      'farmer_profile_uid_ck',
      sql`btrim(${t.firebaseUid}) <> '' AND char_length(${t.firebaseUid}) <= ${sql.raw(String(FIREBASE_UID_MAX_LENGTH))}`,
    ),
    check(
      'farmer_profile_location_ck',
      sql`(${t.preferredDistrictId} IS NULL AND ${t.preferredMarketId} IS NULL) OR ${t.preferredStateId} IS NOT NULL`,
    ),
    index('farmer_profile_state_ix').on(t.preferredStateId),
  ],
);

/** The commodities a farmer follows. */
export const farmerProfileCommodity = pgTable(
  'farmer_profile_commodity',
  {
    profileId: uuid('profile_id')
      .notNull()
      .references(() => farmerProfile.id, { onDelete: 'cascade' }),
    commodityId: uuid('commodity_id')
      .notNull()
      .references(() => commodities.id),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ name: 'farmer_profile_commodity_pk', columns: [t.profileId, t.commodityId] }),
    index('farmer_profile_commodity_ix').on(t.commodityId),
  ],
);
