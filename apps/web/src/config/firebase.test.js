import { describe, expect, it } from 'vitest';
import { readFirebaseConfig } from './firebase';

const FULL = {
  VITE_FIREBASE_API_KEY: 'api-key-value',
  VITE_FIREBASE_AUTH_DOMAIN: 'demo.firebaseapp.com',
  VITE_FIREBASE_PROJECT_ID: 'demo-project',
};

describe('readFirebaseConfig', () => {
  it('returns the web configuration when the three required values are set', () => {
    expect(readFirebaseConfig(FULL)).toEqual({
      config: {
        apiKey: 'api-key-value',
        authDomain: 'demo.firebaseapp.com',
        projectId: 'demo-project',
      },
      missing: [],
    });
  });

  it('includes the optional app id only when it is set', () => {
    expect(readFirebaseConfig({ ...FULL, VITE_FIREBASE_APP_ID: ' 1:2:web:3 ' }).config?.appId).toBe(
      '1:2:web:3',
    );
    expect(readFirebaseConfig({ ...FULL, VITE_FIREBASE_APP_ID: '  ' }).config).not.toHaveProperty(
      'appId',
    );
  });

  it('reports sign-in as unconfigured and names only the missing variables, never values', () => {
    const result = readFirebaseConfig({
      ...FULL,
      VITE_FIREBASE_AUTH_DOMAIN: '',
      VITE_FIREBASE_PROJECT_ID: ' ',
    });
    expect(result.config).toBeNull();
    expect(result.missing).toEqual(['VITE_FIREBASE_AUTH_DOMAIN', 'VITE_FIREBASE_PROJECT_ID']);
    expect(JSON.stringify(result)).not.toContain('api-key-value');
  });

  it('treats an empty environment as not configured', () => {
    expect(readFirebaseConfig({}).config).toBeNull();
    expect(readFirebaseConfig({}).missing).toHaveLength(3);
  });
});
