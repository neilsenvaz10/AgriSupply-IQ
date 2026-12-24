import { fireEvent, screen, waitFor } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { mockFetch } from '../test/historicalFixtures';
import { renderApp } from '../test/renderApp';

const id = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const POTATO_ID = id(50);
const STATE_ID = id(11);
const M1 = id(201);
const META = { data_status: 'historical_snapshot', is_live: false, notice: 'Historical only.' };

function baseHandlers(overrides = {}) {
  return {
    '/api/v1/commodities': () => ({
      body: {
        data: [
          {
            id: POTATO_ID,
            name: 'Potato',
            commodity_group: 'Vegetables',
            coverage: {
              mandi_daily: { observations: 500, first_date: '2023-06-06', last_date: '2026-12-23' },
              state_daily: { observations: 0, first_date: null, last_date: null },
              national_monthly: { observations: 0, first_date: null, last_date: null },
            },
          },
        ],
        pagination: { limit: 100, has_more: false, next_cursor: null },
        meta: META,
      },
    }),
    '/api/v1/states': () => ({
      body: {
        data: [{ id: STATE_ID, name: 'TELANGANA', kind: 'state' }],
        pagination: { limit: 100, has_more: false, next_cursor: null },
        meta: META,
      },
    }),
    '/api/v1/markets': () => ({
      body: {
        data: [
          {
            id: M1,
            name: 'Bowenpally',
            verification_status: 'unverified',
            district_status: 'resolved',
            state: { id: STATE_ID, name: 'TELANGANA' },
            district: null,
          },
        ],
        pagination: { limit: 100, has_more: false, next_cursor: null },
        meta: META,
      },
    }),
    ...overrides,
  };
}

describe('AssistantPage (Step 3 Stage 1 deterministic grounded copilot)', () => {
  it('sends grounded questions without Authorization or /api/v1/me, renders observed vs AI cards, and supports Clear chat', async () => {
    const seenMe = [];
    const seenAuth = [];
    const base = mockFetch(baseHandlers());
    const fetchImpl = async (input, init) => {
      const url = new URL(String(input), 'http://localhost');
      if (url.pathname === '/api/v1/me') seenMe.push(url.pathname);
      if (init?.headers?.Authorization) seenAuth.push(init.headers.Authorization);
      if (url.pathname === '/api/v1/copilot/ask') {
        const payload = JSON.parse(String(init?.body ?? '{}'));
        expect(payload.question).toMatch(/observed price vs AI estimate/i);
        return new Response(
          JSON.stringify({
            data: {
              mode: 'deterministic_grounded',
              external_llm_used: false,
              is_live: false,
              not_guaranteed: true,
              intent: 'observed_vs_ai',
              answer: 'Observed prices are past medians; AI estimates are not guaranteed.',
              bullets: ['Cutoff date and 80% uncertainty band are always shown.'],
              facts: [
                {
                  kind: 'observed',
                  label: 'Bowenpally',
                  sublabel: 'TELANGANA',
                  value: '₹2,000/qtl',
                  meta: '23 Dec 2026',
                },
                {
                  kind: 'ai_forecast',
                  label: 'Bowenpally · +7d',
                  sublabel: 'AI estimate — not guaranteed',
                  value: '₹2,100/qtl',
                  meta: '80% band: ₹1,950 – ₹2,250',
                },
              ],
              data_sources: [{ endpoint: '/api/v1/forecasts/mandi', label: 'Forecast' }],
              disclosures: ['AI forecasts are experimental — never guaranteed returns.'],
              suggested_links: [{ label: 'Open Price Forecasting', to: '/forecast' }],
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return base(input, init);
    };

    renderApp('/assistant', { fetchImpl });

    // Starter chip fills input without auto-sending.
    const chip = await screen.findByRole('button', {
      name: /Difference between observed price vs AI estimate/i,
    });
    fireEvent.click(chip);
    const input = screen.getByRole('textbox', { name: /ask the ai copilot/i });
    expect(input).toHaveValue('Difference between observed price vs AI estimate');

    // Voice control stays honestly disabled.
    expect(screen.getByRole('button', { name: /voice input \(not available\)/i })).toBeDisabled();

    // Send question.
    fireEvent.click(screen.getByRole('button', { name: 'Send question' }));
    expect(
      await screen.findByText(/Observed prices are past medians; AI estimates are not guaranteed/i),
    ).toBeVisible();
    expect(screen.getByText('Observed')).toBeVisible();
    expect(screen.getByText('AI estimate')).toBeVisible();
    expect(screen.getByText('₹2,100/qtl')).toBeVisible();
    expect(seenMe).toEqual([]);
    expect(seenAuth).toEqual([]);

    // Clear chat empties conversation.
    fireEvent.click(screen.getByRole('button', { name: 'Clear chat' }));
    await waitFor(() =>
      expect(screen.queryByText(/Observed prices are past medians/i)).not.toBeInTheDocument(),
    );
  });

  it('shows error alert with working Retry when copilot request fails', async () => {
    let calls = 0;
    const base = mockFetch(baseHandlers());
    const fetchImpl = async (input, init) => {
      const url = new URL(String(input), 'http://localhost');
      if (url.pathname === '/api/v1/copilot/ask') {
        calls += 1;
        if (calls === 1) {
          return new Response(
            JSON.stringify({ error: { code: 'RATE_LIMITED', message: 'Slow down' } }),
            { status: 429, headers: { 'Content-Type': 'application/json' } },
          );
        }
        return new Response(
          JSON.stringify({
            data: {
              mode: 'deterministic_grounded',
              external_llm_used: false,
              is_live: false,
              not_guaranteed: true,
              intent: 'unsupported',
              answer: 'I cannot guarantee profits.',
              bullets: [],
              facts: [],
              data_sources: [],
              disclosures: ['No external paid LLM is used.'],
              suggested_links: [],
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return base(input, init);
    };

    renderApp('/assistant', { fetchImpl });
    const input = await screen.findByRole('textbox', { name: /ask the ai copilot/i });
    fireEvent.change(input, { target: { value: 'Should I sell now or wait?' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send question' }));

    expect(await screen.findByRole('alert')).toHaveTextContent(/Too many questions/i);
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(await screen.findByText('I cannot guarantee profits.')).toBeVisible();
    expect(calls).toBe(2);
  });
});
