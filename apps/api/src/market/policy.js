/**
 * Fixed statements the historical market API makes about its data. They mirror the decisions
 * recorded in database/reports/milestone-2.2/alias-review.md and database/docs/INGESTION.md; they
 * are constants (not database values) because the database does not store a "provisional" flag.
 */

export const GRANULARITY = Object.freeze({
  MANDI: 'mandi_daily',
  STATE: 'state_daily',
  NATIONAL: 'national_monthly',
  WPI: 'wpi_monthly_index',
});

export const DATA_STATUS = Object.freeze({
  data_status: 'historical_snapshot',
  is_live: false,
  notice:
    'Historical records loaded from static files. They are not live or current market data, and nothing here is a forecast.',
});

export const DEFAULT_FRESHNESS_STALE_DAYS = 7;

/**
 * Computes whole UTC calendar days from `fromIso` (`YYYY-MM-DD`) to `toDate`.
 *
 * @param {string | null | undefined} fromIso
 * @param {Date} [toDate]
 * @returns {number | null}
 */
export function daysSinceIsoDate(fromIso, toDate = new Date()) {
  if (!fromIso || !/^\d{4}-\d{2}-\d{2}$/.test(fromIso)) return null;
  const fromMs = Date.parse(`${fromIso}T00:00:00Z`);
  const todayIso = toDate.toISOString().slice(0, 10);
  const toMs = Date.parse(`${todayIso}T00:00:00Z`);
  if (!Number.isFinite(fromMs) || !Number.isFinite(toMs)) return null;
  return Math.round((toMs - fromMs) / 86_400_000);
}

/**
 * Truthfully distinguishes verified government API batches (`is_historical_snapshot = false`)
 * from historical archive files (`is_historical_snapshot = true`) and stale caches. Never marks
 * stale, unverified, or delayed daily reports as live real-time prices.
 *
 * @param {{
 *   hasApiUpdates: boolean,
 *   latestHistoricalDate: string | null,
 *   latestApiDate: string | null,
 *   lastApiImportAt: string | null,
 *   now?: Date,
 *   staleAfterDays?: number,
 * }} input
 */
export function classifyMandiFreshness(input) {
  const staleAfterDays = input.staleAfterDays ?? DEFAULT_FRESHNESS_STALE_DAYS;
  const now = input.now ?? new Date();
  const hasVerifiedApiUpdates = Boolean(input.hasApiUpdates && input.latestApiDate);
  const apiAgeDays = hasVerifiedApiUpdates ? daysSinceIsoDate(input.latestApiDate, now) : null;
  const isFresh =
    hasVerifiedApiUpdates && apiAgeDays !== null && apiAgeDays >= 0 && apiAgeDays <= staleAfterDays;

  if (!hasVerifiedApiUpdates) {
    return {
      tier: 'historical_archive_only',
      is_live: false,
      has_verified_api_updates: false,
      has_fresh_updates: false,
      stale_after_days: staleAfterDays,
      historical_last_date: input.latestHistoricalDate ?? null,
      api_last_date: null,
      api_age_days: null,
      last_api_import_at: null,
      notice:
        'Historical archive only: no verified government API daily batches are loaded yet. Data is not live.',
    };
  }

  if (isFresh) {
    return {
      tier: 'fresh_api_updates',
      is_live: false,
      has_verified_api_updates: true,
      has_fresh_updates: true,
      stale_after_days: staleAfterDays,
      historical_last_date: input.latestHistoricalDate ?? null,
      api_last_date: input.latestApiDate ?? null,
      api_age_days: apiAgeDays,
      last_api_import_at: input.lastApiImportAt ?? null,
      notice:
        'Includes recent scheduled daily updates from official data.gov.in batches alongside the historical archive. Delayed daily reports over unverified markets; not live exchange feeds.',
    };
  }

  return {
    tier: 'stale_api_updates',
    is_live: false,
    has_verified_api_updates: true,
    has_fresh_updates: false,
    stale_after_days: staleAfterDays,
    historical_last_date: input.latestHistoricalDate ?? null,
    api_last_date: input.latestApiDate ?? null,
    api_age_days: apiAgeDays,
    last_api_import_at: input.lastApiImportAt ?? null,
    notice:
      'Government API batches exist but are older than the freshness threshold or dated out of range. Stale records are never marked live.',
  };
}

/** Lower-cased, trimmed state labels whose mapping is provisional pending authoritative confirmation. */
export const PROVISIONAL_STATE_LABELS = new Map([
  [
    'keralam',
    'Mapped to Kerala by a reviewed decision. The official rename (Kerala (Alteration of Name) Act 2026) is known only from press reports; the gazette was not retrieved and the 2022 reference lists KERALA. Confirm before treating as verified.',
  ],
]);

export const GEOGRAPHY_REFERENCE = Object.freeze({
  reference_set: 'lgd-github-mirror-2022-12',
  status: 'provisional-historical',
  note: 'A third-party mirror of the Local Government Directory as of December 2022. It is not a verified current registry.',
});

export const MARKET_VERIFICATION_NOTE =
  'Market identities are created from source labels. No authoritative market list exists, so every market is "unverified".';

export const UNIT_NOTES = Object.freeze({
  mandi_daily:
    'Prices are assumed to be INR per quintal (unit_basis "assumed_from_documentation"); the source file states no unit.',
  national_monthly:
    'Prices are assumed to be INR per quintal (unit_basis "assumed_from_documentation"); the source file states no unit. The source "change" value is unconfirmed and not for modelling.',
  state_daily:
    'Units are stated by the source per row and are mixed (quintal, bundle and unit for prices; tonne, bundle and nos for arrivals). Count units are never converted to mass.',
  wpi_monthly_index: 'Index values with no currency or unit. They are not prices.',
});

/**
 * @param {string | null | undefined} label source state label as written in the file
 * @returns {{ status: 'resolved' | 'provisional', note: string | null }}
 */
export function stateMappingStatus(label) {
  const note = PROVISIONAL_STATE_LABELS.get(
    String(label ?? '')
      .trim()
      .toLowerCase(),
  );
  return note ? { status: 'provisional', note } : { status: 'resolved', note: null };
}

/** @param {string | number | null | undefined} v */
export const num = (v) => (v === null || v === undefined ? null : Number(v));

/** Dates come from `pg` as strings when the type parser is set, otherwise as Date objects. */
export const day = (/** @type {string | Date | null} */ v) =>
  v === null || v === undefined
    ? null
    : typeof v === 'string'
      ? v.slice(0, 10)
      : `${v.getFullYear()}-${String(v.getMonth() + 1).padStart(2, '0')}-${String(v.getDate()).padStart(2, '0')}`;
