import { useEffect, useId, useRef, useState } from 'react';
import {
  OTP_LENGTH,
  maskPhone,
  normalizeIndianMobile,
  normalizeOtp,
} from '../../services/auth/phone';
import { describeSignInError } from '../../services/auth/messages';
import { Card } from '../ui/primitives';

/** Seconds before another SMS can be requested. */
export const RESEND_COOLDOWN_SECONDS = 30;

const INPUT =
  'min-h-[48px] w-full rounded-xl bg-surface-container-lowest px-3 font-label-md text-label-md text-on-surface shadow-sm';
const PRIMARY =
  'inline-flex min-h-[48px] items-center justify-center rounded-xl bg-primary px-space-lg font-label-md text-label-md font-bold text-on-primary disabled:cursor-not-allowed disabled:opacity-50';
const SECONDARY =
  'inline-flex min-h-[48px] items-center justify-center rounded-xl bg-surface-container-high px-space-lg font-label-md text-label-md font-bold text-on-surface disabled:cursor-not-allowed disabled:opacity-50';

/** Counts down once a second from `start`; `restart()` begins again. */
function useCountdown() {
  const [left, setLeft] = useState(0);
  useEffect(() => {
    if (left <= 0) return undefined;
    const timer = setTimeout(() => setLeft((n) => n - 1), 1000);
    return () => clearTimeout(timer);
  }, [left]);
  return { left, restart: () => setLeft(RESEND_COOLDOWN_SECONDS) };
}

/**
 * Phone OTP sign-in for farmers: mobile number (+91), then the six-digit SMS code. Public pages never show it;
 * only personal features do. The number and the code are held in this component's state only while the farmer is
 * signing in; they are never stored, logged or sent anywhere except to Firebase through the auth service.
 *
 * @param {{ service: import('../../services/auth/firebaseAuth').AuthService }} props
 */
export function SignInPanel({ service }) {
  const phoneId = useId();
  const codeId = useId();
  const errorId = useId();
  const challenge = useRef(/** @type {HTMLDivElement | null} */ (null));
  const [step, setStep] = useState(/** @type {'phone' | 'code'} */ ('phone'));
  const [phoneText, setPhoneText] = useState('');
  const [e164, setE164] = useState('');
  const [codeText, setCodeText] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const { left: cooldown, restart: restartCooldown } = useCountdown();

  /** @param {string} number */
  async function requestCode(number) {
    if (busy || !challenge.current) return;
    setBusy(true);
    setError('');
    try {
      await service.sendCode(number, challenge.current);
      setE164(number);
      setCodeText('');
      setStep('code');
      restartCooldown();
    } catch (failure) {
      setError(describeSignInError(failure));
    } finally {
      setBusy(false);
    }
  }

  /** @param {import('react').FormEvent} event */
  function submitPhone(event) {
    event.preventDefault();
    const number = normalizeIndianMobile(phoneText);
    if (!number) {
      setError('Enter a 10-digit Indian mobile number that starts with 6, 7, 8 or 9.');
      return;
    }
    void requestCode(number);
  }

  /** @param {import('react').FormEvent} event */
  async function submitCode(event) {
    event.preventDefault();
    if (busy) return;
    const code = normalizeOtp(codeText);
    if (!code) {
      setError(`Enter the ${OTP_LENGTH}-digit code from the SMS.`);
      return;
    }
    setBusy(true);
    setError('');
    try {
      await service.confirmCode(code);
      // The auth state changes and this panel is replaced; nothing more to do here.
    } catch (failure) {
      setError(describeSignInError(failure));
      setBusy(false);
    }
  }

  function changeNumber() {
    service.resetChallenge();
    setStep('phone');
    setCodeText('');
    setError('');
  }

  return (
    <Card aria-labelledby="signin-heading" className="flex flex-col gap-space-sm">
      <h2 id="signin-heading" className="font-headline-sm text-headline-sm font-extrabold">
        Sign in with your mobile number
      </h2>
      <p className="font-body-sm text-body-sm text-on-surface-variant">
        Prices, markets and forecasts need no sign-in. Sign in only to save your place and crops. We
        send a one-time code by SMS; we never store it.
      </p>
      {step === 'phone' ? (
        <form onSubmit={submitPhone} className="flex flex-col gap-space-sm" noValidate>
          <div className="flex flex-col gap-1">
            <label
              htmlFor={phoneId}
              className="font-label-xs text-label-xs font-bold uppercase tracking-wider text-on-surface-variant"
            >
              Mobile number
            </label>
            <div className="flex items-center gap-2">
              <span className="font-label-md text-label-md font-bold" aria-hidden="true">
                +91
              </span>
              <input
                id={phoneId}
                type="tel"
                inputMode="numeric"
                autoComplete="tel-national"
                placeholder="10-digit mobile number"
                value={phoneText}
                onChange={(event) => setPhoneText(event.target.value)}
                aria-describedby={error ? errorId : undefined}
                aria-invalid={error ? 'true' : undefined}
                className={INPUT}
              />
            </div>
          </div>
          <button type="submit" disabled={busy} className={PRIMARY}>
            {busy ? 'Sending code…' : 'Send code'}
          </button>
        </form>
      ) : (
        <form onSubmit={submitCode} className="flex flex-col gap-space-sm" noValidate>
          <p role="status" className="font-body-sm text-body-sm text-on-surface-variant">
            We sent a {OTP_LENGTH}-digit code to {maskPhone(e164)}.
          </p>
          <div className="flex flex-col gap-1">
            <label
              htmlFor={codeId}
              className="font-label-xs text-label-xs font-bold uppercase tracking-wider text-on-surface-variant"
            >
              Code from SMS
            </label>
            <input
              id={codeId}
              type="text"
              inputMode="numeric"
              autoComplete="one-time-code"
              maxLength={OTP_LENGTH + 2}
              placeholder={`${OTP_LENGTH}-digit code`}
              value={codeText}
              onChange={(event) => setCodeText(event.target.value)}
              aria-describedby={error ? errorId : undefined}
              aria-invalid={error ? 'true' : undefined}
              className={INPUT}
            />
          </div>
          <button type="submit" disabled={busy} className={PRIMARY}>
            {busy ? 'Checking…' : 'Verify and sign in'}
          </button>
          <div className="flex flex-wrap gap-space-xs">
            <button
              type="button"
              disabled={busy || cooldown > 0}
              onClick={() => void requestCode(e164)}
              className={SECONDARY}
            >
              {cooldown > 0 ? `Resend code in ${cooldown}s` : 'Resend code'}
            </button>
            <button type="button" disabled={busy} onClick={changeNumber} className={SECONDARY}>
              Change number
            </button>
          </div>
        </form>
      )}
      {error ? (
        <p id={errorId} role="alert" className="font-body-sm text-body-sm font-bold text-error">
          {error}
        </p>
      ) : null}
      {/* Firebase renders its invisible reCAPTCHA here. */}
      <div ref={challenge} />
    </Card>
  );
}
