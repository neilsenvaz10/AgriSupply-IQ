import { describe, expect, it } from 'vitest';
import { describeSignInError, GENERIC_SIGN_IN_ERROR } from './messages';
import { maskPhone, normalizeIndianMobile, normalizeOtp } from './phone';

describe('normalizeIndianMobile', () => {
  it.each([
    ['9876543210', '+919876543210'],
    ['98765 43210', '+919876543210'],
    ['98765-43210', '+919876543210'],
    ['09876543210', '+919876543210'],
    ['919876543210', '+919876543210'],
    ['+91 98765 43210', '+919876543210'],
    ['+91-9876543210', '+919876543210'],
    ['6000000000', '+916000000000'],
  ])('accepts %s', (input, expected) => {
    expect(normalizeIndianMobile(input)).toBe(expected);
  });

  it.each([
    '',
    '   ',
    '12345',
    '5876543210', // an Indian mobile number never starts with 5 or lower
    '98765432101', // too long
    '987654321', // too short
    '+449876543210', // not +91
    '+1 9876543210',
    '98765abc10',
    '+91 +91 9876543210',
    '++919876543210',
  ])('rejects "%s"', (input) => {
    expect(normalizeIndianMobile(input)).toBeNull();
  });

  it('does not throw on non-string input', () => {
    expect(normalizeIndianMobile(/** @type {any} */ (undefined))).toBeNull();
    expect(normalizeIndianMobile(/** @type {any} */ (null))).toBeNull();
  });
});

describe('maskPhone', () => {
  it('shows only the last three digits', () => {
    expect(maskPhone('+919876543210')).toBe('+91 ••••• ••210');
    expect(maskPhone('+919876543210')).not.toContain('98765');
  });
  it('returns nothing for anything that is not a +91 number', () => {
    expect(maskPhone('')).toBe('');
    expect(maskPhone(null)).toBe('');
    expect(maskPhone('+14155550123')).toBe('');
  });
});

describe('normalizeOtp', () => {
  it('accepts six digits, with optional spaces or a hyphen', () => {
    expect(normalizeOtp('123456')).toBe('123456');
    expect(normalizeOtp('123 456')).toBe('123456');
    expect(normalizeOtp('123-456')).toBe('123456');
  });
  it.each(['', '12345', '1234567', 'abcdef', '12 34 5a'])('rejects "%s"', (input) => {
    expect(normalizeOtp(input)).toBeNull();
  });
});

describe('describeSignInError', () => {
  it('maps known Firebase codes to plain messages', () => {
    expect(describeSignInError({ code: 'auth/invalid-verification-code' })).toMatch(/not correct/i);
    expect(describeSignInError({ code: 'auth/too-many-requests' })).toMatch(/too many/i);
    expect(describeSignInError({ code: 'auth/code-expired' })).toMatch(/expired/i);
  });
  it('never repeats the SDK message, which may contain the phone number', () => {
    const message = describeSignInError({
      code: 'auth/weird',
      message: 'Firebase: Error for +919876543210 (auth/weird)',
    });
    expect(message).toBe(GENERIC_SIGN_IN_ERROR);
    expect(message).not.toContain('9876543210');
  });
  it('handles anything', () => {
    expect(describeSignInError(null)).toBe(GENERIC_SIGN_IN_ERROR);
    expect(describeSignInError('x')).toBe(GENERIC_SIGN_IN_ERROR);
  });
});
