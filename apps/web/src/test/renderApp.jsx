import { render } from '@testing-library/react';
import { RouterProvider, createMemoryRouter } from 'react-router-dom';
import { vi } from 'vitest';
import { routes } from '../app/routes';
import { createApiClient } from '../services/api/client';
import { ApiClientContext } from '../services/api/context';
import { AuthProvider } from '../services/auth/AuthProvider';

/**
 * Renders the real route table at `path` with a mocked API client (no network).
 *
 * @param {string} path
 * @param {{ fetchImpl?: unknown, baseUrl?: string | null, auth?: import('../services/auth/firebaseAuth').AuthService | null }} [options]
 *   `auth`: a fake sign-in service; by default sign-in is not configured (as in a build without Firebase settings).
 */
export function renderApp(path, options = {}) {
  const fetchImpl =
    options.fetchImpl ?? vi.fn(() => Promise.reject(new TypeError('Failed to fetch')));
  const client = createApiClient({
    baseUrl: options.baseUrl === undefined ? 'http://api.test' : options.baseUrl,
    timeoutMs: 1000,
    fetchImpl: /** @type {typeof fetch} */ (fetchImpl),
  });
  const router = createMemoryRouter(routes, { initialEntries: [path] });
  const view = render(
    <ApiClientContext.Provider value={client}>
      <AuthProvider service={options.auth === undefined ? null : options.auth}>
        <RouterProvider router={router} />
      </AuthProvider>
    </ApiClientContext.Provider>,
  );
  return { ...view, router };
}
