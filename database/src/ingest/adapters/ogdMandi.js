import { cleanOgdEndpointReference, DEFAULT_OGD_RESOURCE_ID } from '../ogdClient.js';
import { normalizeLabel, parseOgdDate } from '../util.js';
import { cells, checkPrices, numKey, rejection, requireHeader } from './common.js';

/**
 * Official data.gov.in OGD daily mandi price adapter (`source_type = 'government_api'`).
 *
 * Designed strictly for regular daily mandi price updates without modifying historical archive
 * records (`is_historical_snapshot = false`, isolated under `source_id` of
 * `ogd_mandi_daily_prices_api`).
 *
 * Safeguards:
 * - Resolves states and districts strictly via exact normalised matches or reviewed alias decisions.
 * - Resolves commodities strictly against registered commodities (and optional exact allowlist)
 *   without auto-creating unreviewed commodities.
 * - Resolves markets strictly against existing exact `(state, district, market)` identities by
 *   default (`allowNewMarkets: false`), quarantining unknown/ambiguous entities cleanly.
 * - Enforces positive, ordered INR/quintal prices (`unsupported_unit` quarantined if stated unit is
 *   incompatible).
 */

export const OGD_SNAPSHOT_COLUMNS = /** @type {const} */ ([
  'state',
  'district',
  'market',
  'commodity',
  'variety',
  'grade',
  'arrival_date',
  'min_price',
  'max_price',
  'modal_price',
  'price_unit',
  'source_updated_at',
  '__malformed_record',
]);

const OBSERVATION_MIN_DATE = '2000-01-01';
const OBSERVATION_MAX_DATE = '2035-12-31';

const QUINTAL_UNIT_LABELS = new Set([
  'rs./quintal',
  'rs/quintal',
  'inr/quintal',
  'inr per quintal',
  'quintal',
]);

/**
 * @param {Record<string, unknown>} record
 * @param {string[]} candidates
 * @returns {string}
 */
function pickOgdText(record, candidates) {
  /** @type {Record<string, unknown>} */
  const lowered = {};
  for (const [k, v] of Object.entries(record)) {
    lowered[k.trim().toLowerCase()] = v;
  }
  for (const name of candidates) {
    const val = lowered[name.toLowerCase()];
    if (val !== undefined && val !== null) return String(val).trim();
  }
  return '';
}

/**
 * Extracts normalized snapshot cells from a raw JSON record returned by `api.data.gov.in`.
 *
 * @param {Record<string, unknown>} record
 * @param {string | null} [sourceUpdatedAt]
 * @returns {string[]}
 */
export function ogdRecordToSnapshotRow(record, sourceUpdatedAt = null) {
  if (typeof record['__malformed_record'] === 'string') {
    return [
      '',
      '',
      '',
      '',
      '',
      '',
      '',
      '',
      '',
      '',
      '',
      sourceUpdatedAt ?? '',
      record['__malformed_record'],
    ];
  }
  return [
    pickOgdText(record, ['state', 'state_name']),
    pickOgdText(record, ['district', 'district_name']),
    pickOgdText(record, ['market', 'market_name']),
    pickOgdText(record, ['commodity', 'commodity_name']),
    pickOgdText(record, ['variety']),
    pickOgdText(record, ['grade']),
    pickOgdText(record, ['arrival_date', 'price_date', 'date']),
    pickOgdText(record, ['min_price', 'min']),
    pickOgdText(record, ['max_price', 'max']),
    pickOgdText(record, ['modal_price', 'modal']),
    pickOgdText(record, ['price_unit', 'unit']),
    sourceUpdatedAt ?? pickOgdText(record, ['updated_date', 'created_date']),
    '',
  ];
}

/**
 * @param {{
 *   resourceId?: string,
 *   supportedCommodities?: Iterable<string> | null,
 *   allowNewMarkets?: boolean,
 *   maxObservedDate?: string,
 *   fileMetadata?: {
 *     datasetVersion?: string | null,
 *     reportedPeriodStart?: string | null,
 *     reportedPeriodEnd?: string | null,
 *   },
 * }} [options]
 */
export function createOgdMandiAdapter(options = {}) {
  const resourceId = options.resourceId ?? DEFAULT_OGD_RESOURCE_ID;
  const endpointReference = cleanOgdEndpointReference(resourceId);
  const supportedCommodities = options.supportedCommodities
    ? new Set([...options.supportedCommodities].map((c) => normalizeLabel(c)).filter(Boolean))
    : null;
  const allowNewMarkets = options.allowNewMarkets === true;
  const maxObservedDate =
    options.maxObservedDate ?? new Date(Date.now() + 86_400_000).toISOString().slice(0, 10);

  /** @type {Record<string, { count: number, samples: Map<string, number> }>} */
  const rejectBuckets = {
    unsupported_commodity: { count: 0, samples: new Map() },
    unmapped_commodity: { count: 0, samples: new Map() },
    ambiguous_commodity: { count: 0, samples: new Map() },
    unmapped_state: { count: 0, samples: new Map() },
    ambiguous_state: { count: 0, samples: new Map() },
    unmapped_market: { count: 0, samples: new Map() },
    ambiguous_market: { count: 0, samples: new Map() },
    invalid_date: { count: 0, samples: new Map() },
    unsupported_unit: { count: 0, samples: new Map() },
    other: { count: 0, samples: new Map() },
  };
  /** @type {Map<string, { commodity: string, state: string, district: string, market: string, observedDate: string }>} */
  const matchedExamples = new Map();
  let matchedCount = 0;

  /**
   * @param {keyof typeof rejectBuckets} bucket
   * @param {string} sampleLabel
   * @param {import('../framework.js').AdapterItem} item
   */
  const recordReject = (bucket, sampleLabel, item) => {
    const b = rejectBuckets[bucket];
    b.count += 1;
    const label = sampleLabel.trim() || '(empty)';
    if (b.samples.has(label) || b.samples.size < 25) {
      b.samples.set(label, (b.samples.get(label) ?? 0) + 1);
    }
    return [item];
  };

  /** @param {string} commodity @param {string} state @param {string} district @param {string} market @param {string} observedDate */
  const recordMatch = (commodity, state, district, market, observedDate) => {
    matchedCount += 1;
    const key = `${normalizeLabel(commodity)}|${normalizeLabel(state)}|${normalizeLabel(district)}|${normalizeLabel(market)}`;
    if (!matchedExamples.has(key) && matchedExamples.size < 10) {
      matchedExamples.set(key, { commodity, state, district, market, observedDate });
    }
  };

  return {
    dataset: 'OGD',
    factType: 'mandi_price',
    isHistoricalSnapshot: false,
    ...(options.fileMetadata ? { fileMetadata: options.fileMetadata } : {}),
    getDiagnostics() {
      /** @type {Record<string, { count: number, samples: Array<{ label: string, count: number }> }>} */
      const rejections = {};
      for (const [k, b] of Object.entries(rejectBuckets)) {
        rejections[k] = {
          count: b.count,
          samples: [...b.samples.entries()]
            .sort((a, z) => z[1] - a[1] || a[0].localeCompare(z[0]))
            .slice(0, 10)
            .map(([label, count]) => ({ label, count })),
        };
      }
      return {
        matchedCount,
        matchedSamples: [...matchedExamples.values()],
        rejections,
      };
    },
    source: {
      code: 'ogd_mandi_daily_prices_api',
      name: 'data.gov.in Current Daily Price of Various Commodities from Various Markets (Mandi)',
      sourceType: 'government_api',
      publisher:
        'Ministry of Agriculture and Farmers Welfare / Open Government Data Platform India',
      description: `Official daily mandi prices synchronized from OGD resource ${resourceId} under Government Open Data Licence - India. Kept distinct from historical archive files via source_id and is_historical_snapshot = false.`,
      endpointReference,
    },
    assumptions: [
      {
        code: 'ogd_mandi_prices_assumed_inr_per_quintal',
        statement:
          'When data.gov.in AGMARKNET daily mandi records omit an explicit unit field, prices are treated as INR per quintal (unit_basis = assumed_from_documentation) matching official AGMARKNET/OGD documentation.',
        evidenceReference:
          'docs/geography/AUTHORITATIVE_SOURCES.md (OGD resource 9ef84268-d588-465a-a308-a864a43d0070)',
      },
      {
        code: 'ogd_markets_unverified_until_reviewed',
        statement:
          'Markets matched or recorded from OGD labels remain unverified until reviewed against an authoritative market registry.',
        evidenceReference: 'docs/geography/AUTHORITATIVE_SOURCES.md section B',
      },
    ],
    validateHeader(/** @type {string[]} */ header) {
      requireHeader(
        header,
        [
          'state',
          'district',
          'market',
          'commodity',
          'variety',
          'grade',
          'arrival_date',
          'min_price',
          'max_price',
          'modal_price',
        ],
        'OGD',
      );
    },
    /**
     * @param {{ values: string[], columnCountMismatch: boolean }} rec
     * @param {string[]} header
     * @param {import('../resolver.js').Resolver} resolver
     */
    process(rec, header, resolver) {
      if (rec.columnCountMismatch) {
        return recordReject(
          'other',
          'structural_error:column_count',
          rejection(
            'structural_error',
            `expected ${header.length} columns, found ${rec.values.length}`,
            header,
            rec,
          ),
        );
      }
      const get = cells(header, rec);
      const malformed = get('__malformed_record');
      if (malformed) {
        return recordReject(
          'other',
          'structural_error:non_object',
          rejection('structural_error', 'non-object record in OGD payload', header, rec),
        );
      }

      const stateLabel = get('state');
      const districtLabel = get('district');
      const marketLabel = get('market');
      const commodityLabel = get('commodity');
      const varietyLabel = get('variety');
      const grade = get('grade');

      if (!stateLabel || !marketLabel || !commodityLabel) {
        return recordReject(
          'other',
          'missing_required_value',
          rejection(
            'missing_required_value',
            'state, market, and commodity are required',
            header,
            rec,
          ),
        );
      }

      const date = parseOgdDate(get('arrival_date'));
      if (!date) {
        return recordReject(
          'invalid_date',
          get('arrival_date') || '(empty)',
          rejection(
            'invalid_date',
            'arrival_date is not a real DD/MM/YYYY or YYYY-MM-DD calendar date',
            header,
            rec,
          ),
        );
      }
      if (date < OBSERVATION_MIN_DATE || date > OBSERVATION_MAX_DATE || date > maxObservedDate) {
        return recordReject(
          'invalid_date',
          date,
          rejection(
            'invalid_date',
            `arrival_date ${date} falls outside the accepted observation window (${OBSERVATION_MIN_DATE}..${maxObservedDate})`,
            header,
            rec,
          ),
        );
      }

      const unitLabel = get('price_unit');
      let unitBasis = 'assumed_from_documentation';
      /** @type {string | null} */
      let sourcePriceUnitLabel = null;
      if (unitLabel) {
        if (!QUINTAL_UNIT_LABELS.has(normalizeLabel(unitLabel))) {
          return recordReject(
            'unsupported_unit',
            unitLabel,
            rejection(
              'unsupported_unit',
              `unsupported mandi price unit "${unitLabel}" (expected INR/quintal)`,
              header,
              rec,
            ),
          );
        }
        unitBasis = 'source_stated';
        sourcePriceUnitLabel = unitLabel;
      }

      const prices = checkPrices({
        min: get('min_price'),
        max: get('max_price'),
        modal: get('modal_price'),
      });
      if ('reject' in prices) {
        return recordReject(
          'other',
          prices.reject.reason,
          rejection(prices.reject.reason, prices.reject.detail, header, rec),
        );
      }

      if (supportedCommodities && !supportedCommodities.has(normalizeLabel(commodityLabel))) {
        return recordReject(
          'unsupported_commodity',
          commodityLabel,
          rejection('unmapped_entity', `unsupported_commodity=${commodityLabel}`, header, rec),
        );
      }

      const sp = resolver.savepoint();
      const commodityRes = resolver.existingCommodity(commodityLabel);
      if (commodityRes.status !== 'resolved' || !commodityRes.commodityId) {
        resolver.rollbackTo(sp);
        return recordReject(
          commodityRes.status === 'ambiguous' ? 'ambiguous_commodity' : 'unmapped_commodity',
          commodityLabel,
          rejection(
            commodityRes.status === 'ambiguous' ? 'ambiguous_entity' : 'unmapped_entity',
            `commodity=${commodityLabel}`,
            header,
            rec,
          ),
        );
      }

      const stateRes = resolver.state(stateLabel);
      if (stateRes.status !== 'resolved' || !stateRes.stateId) {
        resolver.rollbackTo(sp);
        resolver.noteUnresolved('state', stateLabel);
        return recordReject(
          stateRes.status === 'ambiguous' ? 'ambiguous_state' : 'unmapped_state',
          stateLabel,
          rejection(
            stateRes.status === 'ambiguous' ? 'ambiguous_entity' : 'unmapped_entity',
            `state=${stateLabel}`,
            header,
            rec,
          ),
        );
      }

      const resolvedState = { stateId: stateRes.stateId };
      const districtRes = resolver.district(stateRes, stateLabel, districtLabel);
      if (districtRes.status !== 'resolved') resolver.noteUnresolved('district', districtLabel);

      let marketId;
      if (allowNewMarkets) {
        const existing = resolver.existingMarket(resolvedState, districtRes, {
          state: stateLabel,
          district: districtLabel,
          market: marketLabel,
        });
        if (existing.status === 'ambiguous' || existing.status === 'rejected') {
          resolver.rollbackTo(sp);
          return recordReject(
            existing.status === 'ambiguous' ? 'ambiguous_market' : 'unmapped_market',
            `${stateLabel} | ${districtLabel} | ${marketLabel}`,
            rejection(
              existing.status === 'ambiguous' ? 'ambiguous_entity' : 'unmapped_entity',
              `market=${stateLabel}|${districtLabel}|${marketLabel}`,
              header,
              rec,
            ),
          );
        }
        marketId =
          existing.marketId ??
          resolver.market(resolvedState, districtRes, {
            state: stateLabel,
            district: districtLabel,
            market: marketLabel,
          });
      } else {
        const marketRes = resolver.existingMarket(resolvedState, districtRes, {
          state: stateLabel,
          district: districtLabel,
          market: marketLabel,
        });
        if (marketRes.status !== 'resolved' || !marketRes.marketId) {
          resolver.rollbackTo(sp);
          return recordReject(
            marketRes.status === 'ambiguous' ? 'ambiguous_market' : 'unmapped_market',
            `${stateLabel} | ${districtLabel} | ${marketLabel}`,
            rejection(
              marketRes.status === 'ambiguous' ? 'ambiguous_entity' : 'unmapped_entity',
              `market=${stateLabel}|${districtLabel}|${marketLabel}`,
              header,
              rec,
            ),
          );
        }
        marketId = marketRes.marketId;
      }

      const varietyId = resolver.variety(commodityRes.commodityId, commodityLabel, varietyLabel);
      const v = prices.values;
      recordMatch(commodityLabel, stateLabel, districtLabel, marketLabel, date);

      return [
        {
          fact: {
            isHistoricalSnapshot: false,
            row: {
              market_id: marketId,
              commodity_id: commodityRes.commodityId,
              variety_id: varietyId,
              variety_label: varietyLabel || null,
              grade: grade || null,
              observed_date: date,
              min_price: v.min?.value ?? null,
              max_price: v.max?.value ?? null,
              modal_price: v.modal?.value ?? null,
              price_currency: 'INR',
              price_unit: 'quintal',
              source_price_unit_label: sourcePriceUnitLabel,
              unit_basis: unitBasis,
              arrival_quantity: null,
              arrival_unit: null,
              source_arrival_unit_label: null,
              source_state_label: stateLabel,
              source_district_label: districtLabel || null,
              source_market_label: marketLabel,
              source_commodity_label: commodityLabel,
            },
            keyFields: [
              normalizeLabel(stateLabel),
              normalizeLabel(districtLabel),
              normalizeLabel(marketLabel),
              normalizeLabel(commodityLabel),
              normalizeLabel(varietyLabel),
              normalizeLabel(grade),
              date,
            ],
            fingerprintFields: [
              stateLabel,
              districtLabel,
              marketLabel,
              commodityLabel,
              varietyLabel,
              grade,
              date,
              numKey(v.min),
              numKey(v.max),
              numKey(v.modal),
              'quintal',
              unitBasis,
            ],
            qualityFlags: prices.flags,
          },
        },
      ];
    },
  };
}
