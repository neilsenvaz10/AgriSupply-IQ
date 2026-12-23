import { useMemo, useState } from 'react';
import { RequireAuth } from '../components/auth/RequireAuth';
import { RegistrySelect } from '../components/ui/controls';
import {
  EmptyState,
  InfoBanner,
  PageHeader,
  Card,
  SkeletonCard,
} from '../components/ui/primitives';
import { MaterialIcon } from '../components/ui/MaterialIcon';
import { SearchableSelect } from '../components/ui/SearchableSelect';
import { useDocumentTitle } from '../hooks/useDocumentTitle';
import {
  useCommodityCatalogue,
  useDistricts,
  useMarketDirectory,
  useStates,
} from '../services/agri';
import { MAX_FOLLOWED_COMMODITIES, formFromProfile, sameForm } from '../services/agri/profile';
import { useProfile } from '../services/agri/useProfile';
import { useAuth } from '../services/auth/context';

const PRIMARY =
  'inline-flex min-h-[48px] items-center justify-center rounded-xl bg-primary px-space-lg font-label-md text-label-md font-bold text-on-primary disabled:cursor-not-allowed disabled:opacity-50';
const SECONDARY =
  'inline-flex min-h-[44px] items-center justify-center gap-1 rounded-xl bg-surface-container-high px-4 font-label-md text-label-md font-bold text-on-surface disabled:cursor-not-allowed disabled:opacity-50';

/** A registry list that failed or is still loading is said so; it is never replaced by invented options. */
function registryNote(state, what) {
  if (state.status === 'loading') return `Loading ${what}…`;
  if (state.status === 'error') return `${what} could not be loaded. ${state.reason}`;
  return '';
}

/**
 * The profile form for a signed-in farmer: state, district, mandi and followed commodities, all chosen from the
 * existing registries (nothing is typed free-hand and nothing is invented).
 *
 * @param {{ initial: import('../services/agri/profile').Profile, save: (form: import('../services/agri/profile').ProfileForm) => Promise<boolean>, saving: boolean, saveError: string }} props
 */
function ProfileForm({ initial, save, saving, saveError }) {
  const [saved, setSaved] = useState(() => formFromProfile(initial));
  const [form, setForm] = useState(saved);
  const [justSaved, setJustSaved] = useState(false);
  const dirty = !sameForm(form, saved);

  const states = useStates();
  const districts = useDistricts(form.stateId);
  const markets = useMarketDirectory(
    { stateId: form.stateId, districtId: form.districtId },
    { enabled: Boolean(form.stateId) },
  );
  const commodities = useCommodityCatalogue();

  const stateOptions = (states.data?.items ?? []).map((s) => ({ value: s.id, label: s.name }));
  const districtOptions = (districts.data?.items ?? []).map((d) => ({
    value: d.id,
    label: d.name,
  }));
  const marketOptions = useMemo(() => {
    const options = markets.items.map((m) => ({
      value: m.id,
      label: m.name,
      description: m.district?.name ?? 'District not resolved',
    }));
    // The saved mandi stays visible even before the list that contains it has loaded.
    const known = new Set(options.map((o) => o.value));
    if (form.marketId && !known.has(form.marketId) && initial.market?.id === form.marketId) {
      options.unshift({ value: initial.market.id, label: initial.market.name, description: '' });
    }
    return options;
  }, [markets.items, form.marketId, initial.market]);
  const commodityNames = useMemo(() => {
    const names = new Map((commodities.data?.items ?? []).map((c) => [c.id, c.name]));
    for (const c of initial.commodities) if (!names.has(c.id)) names.set(c.id, c.name);
    return names;
  }, [commodities.data, initial.commodities]);
  const addable = (commodities.data?.items ?? [])
    .filter((c) => !form.commodityIds.includes(c.id))
    .map((c) => ({ value: c.id, label: c.name }));

  /** @param {Partial<import('../services/agri/profile').ProfileForm>} change */
  const edit = (change) => {
    setJustSaved(false);
    setForm((current) => ({ ...current, ...change }));
  };
  const atLimit = form.commodityIds.length >= MAX_FOLLOWED_COMMODITIES;
  const registryProblem =
    registryNote(states, 'States') || (form.stateId ? registryNote(districts, 'Districts') : '');

  async function onSave() {
    const ok = await save(form);
    if (ok) {
      setSaved(form);
      setJustSaved(true);
    }
  }

  return (
    <>
      <Card aria-labelledby="location-heading" className="flex flex-col gap-space-sm">
        <h2 id="location-heading" className="font-headline-sm text-headline-sm font-extrabold">
          Location
        </h2>
        <div className="grid grid-cols-1 gap-space-sm sm:grid-cols-2">
          <RegistrySelect
            label="State"
            placeholder="Select a state"
            unavailable={states.status !== 'ready'}
            options={stateOptions}
            value={form.stateId}
            onChange={(stateId) => edit({ stateId, districtId: '', marketId: '' })}
          />
          <RegistrySelect
            label="District"
            placeholder={form.stateId ? 'Select a district' : 'Choose a state first'}
            unavailable={!form.stateId || districts.status !== 'ready'}
            options={districtOptions}
            value={form.districtId}
            onChange={(districtId) => edit({ districtId, marketId: '' })}
          />
        </div>
        {registryProblem ? (
          <p role="status" className="font-label-xs text-label-xs text-on-surface-variant">
            {registryProblem}
          </p>
        ) : null}
        <SearchableSelect
          label="Preferred mandi"
          placeholder={form.stateId ? 'Search mandis' : 'Choose a state first'}
          options={marketOptions}
          value={form.marketId}
          onChange={(marketId) => edit({ marketId })}
          disabled={!form.stateId}
          disabledNote="Choose a state to see its mandis."
          emptyMessage={
            markets.status === 'loading'
              ? 'Loading mandis…'
              : 'No mandi matches in the list loaded so far.'
          }
          hint={
            markets.status === 'error'
              ? `Mandis could not be loaded. ${markets.reason}`
              : 'Mandi identities come from historical source labels and are unverified.'
          }
        />
        {form.stateId && markets.pagination?.has_more ? (
          <button
            type="button"
            onClick={markets.loadMore}
            disabled={markets.loadingMore}
            className={SECONDARY}
          >
            {markets.loadingMore ? 'Loading…' : 'Load more mandis'}
          </button>
        ) : null}
      </Card>

      <Card aria-labelledby="language-heading" className="flex flex-col gap-space-sm">
        <h2 id="language-heading" className="font-headline-sm text-headline-sm font-extrabold">
          Language
        </h2>
        <div role="group" aria-label="Language" className="flex flex-wrap gap-space-xs">
          <button
            type="button"
            aria-pressed="true"
            className="min-h-[44px] rounded-xl bg-primary-container px-4 font-label-md text-label-md font-bold text-on-primary"
          >
            English
          </button>
          <button
            type="button"
            disabled
            className="min-h-[44px] cursor-not-allowed rounded-xl bg-surface-container-high px-4 font-label-md text-label-md text-outline"
          >
            हिन्दी (not available yet)
          </button>
          <button
            type="button"
            disabled
            className="min-h-[44px] cursor-not-allowed rounded-xl bg-surface-container-high px-4 font-label-md text-label-md text-outline"
          >
            मराठी (not available yet)
          </button>
        </div>
      </Card>

      <Card aria-labelledby="crops-heading" className="flex flex-col gap-space-sm">
        <h2 id="crops-heading" className="font-headline-sm text-headline-sm font-extrabold">
          My commodities
        </h2>
        <SearchableSelect
          label="Add a commodity"
          placeholder={atLimit ? 'Limit reached' : 'Search commodities'}
          options={addable}
          value=""
          onChange={(id) => id && !atLimit && edit({ commodityIds: [...form.commodityIds, id] })}
          disabled={atLimit || commodities.status !== 'ready'}
          disabledNote={
            atLimit
              ? `You can follow up to ${MAX_FOLLOWED_COMMODITIES} commodities.`
              : registryNote(commodities, 'Commodities')
          }
          emptyMessage="No commodity matches."
        />
        {form.commodityIds.length === 0 ? (
          <p className="font-body-sm text-body-sm text-on-surface-variant">
            You are not following any commodity yet.
          </p>
        ) : (
          <ul className="flex flex-wrap gap-space-xs" aria-label="Commodities you follow">
            {form.commodityIds.map((id) => {
              const name = commodityNames.get(id) ?? 'Commodity';
              return (
                <li
                  key={id}
                  className="inline-flex min-h-[40px] items-center gap-1 rounded-full bg-surface-container-high pl-4 pr-1 font-label-md text-label-md"
                >
                  <span>{name}</span>
                  <button
                    type="button"
                    aria-label={`Remove ${name}`}
                    onClick={() =>
                      edit({ commodityIds: form.commodityIds.filter((c) => c !== id) })
                    }
                    className="flex h-9 w-9 items-center justify-center rounded-full"
                  >
                    <MaterialIcon name="close" className="text-[18px]" />
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </Card>

      <Card aria-labelledby="notify-heading" className="flex flex-col gap-space-sm">
        <h2 id="notify-heading" className="font-headline-sm text-headline-sm font-extrabold">
          Alerts
        </h2>
        <label className="flex min-h-[44px] items-center gap-space-sm font-body-md text-body-md text-on-surface-variant">
          <input type="checkbox" disabled className="h-5 w-5" />
          Price and weather alerts (not available yet)
        </label>
      </Card>

      <div className="flex flex-col gap-space-xs">
        <button
          type="button"
          onClick={() => void onSave()}
          disabled={!dirty || saving}
          className={PRIMARY}
        >
          {saving ? 'Saving…' : 'Save preferences'}
        </button>
        {saveError ? (
          <p role="alert" className="font-body-sm text-body-sm font-bold text-error">
            {saveError}
          </p>
        ) : null}
        {justSaved && !dirty ? (
          <p role="status" className="font-body-sm text-body-sm text-on-surface-variant">
            Your preferences are saved.
          </p>
        ) : null}
        {dirty && !saving ? (
          <p className="font-label-xs text-label-xs text-on-surface-variant">
            You have changes that are not saved yet.
          </p>
        ) : null}
      </div>
    </>
  );
}

/** The saved profile, loaded for the signed-in farmer. */
function SignedInProfile() {
  const auth = useAuth();
  const profile = useProfile();
  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-space-xs">
        <p className="font-body-sm text-body-sm text-on-surface-variant">
          Signed in as <strong>{auth.user?.maskedPhone || 'your mobile number'}</strong>
        </p>
        <button type="button" onClick={() => void auth.service?.signOut()} className={SECONDARY}>
          Sign out
        </button>
      </div>
      {profile.status === 'loading' ? (
        <div role="status" aria-busy="true" aria-label="Loading your profile">
          <SkeletonCard lines={4} />
        </div>
      ) : profile.status === 'error' ? (
        <EmptyState
          role="alert"
          icon="error"
          title="Could not load your profile"
          message={profile.reason}
        >
          <button type="button" onClick={profile.reload} className={PRIMARY}>
            Try again
          </button>
        </EmptyState>
      ) : (
        <ProfileForm
          initial={/** @type {import('../services/agri/profile').Profile} */ (profile.profile)}
          save={profile.save}
          saving={profile.saving}
          saveError={profile.saveError}
        />
      )}
    </>
  );
}

/**
 * Profile and preferences. The page and its heading are public; the personal content needs a signed-in farmer.
 * Language and alerts have no backend yet and say so.
 */
export function ProfilePage() {
  useDocumentTitle('Profile');
  return (
    <div className="mx-auto flex w-full max-w-3xl flex-col gap-space-md">
      <PageHeader
        icon="person"
        title="Profile and preferences"
        subtitle="Your location and crops, saved to your account."
      />
      <InfoBanner icon="lock">
        Only you can see your saved preferences. Prices, markets, commodities and forecasts stay
        open to everyone without signing in.
      </InfoBanner>
      <RequireAuth>
        <SignedInProfile />
      </RequireAuth>
    </div>
  );
}
