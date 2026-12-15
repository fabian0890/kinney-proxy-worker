import { env, fetchMock } from 'cloudflare:test';
import { beforeAll, afterAll, afterEach, describe, it, expect } from 'vitest';
import worker, { type Env } from '../src/index';

// Synthetic credentials and hosts: these tests never contact real backends.
const bindings: Env = {
  ...env,
  KPH_BASE_URL: 'https://staging.example.com',
  KPH_AZURE_BASE_URL: 'https://azure.example.com',
  SYNERIO_BASE_URL: 'https://synerio.example.com',
  MULESOFT_BASE_URL: 'https://mulesoft.example.com/api',
  KPH_AGENT: 'test-agent',
  KPH_PROXY_KEY: 'test-signature',
  SYNERIO_BEARER: 'test-bearer',
  MULESOFT_KEY: 'test-mulesoft-key',
  ALLOWED_ORIGINS: 'http://localhost:8100',
};

beforeAll(() => {
  fetchMock.activate();
  fetchMock.disableNetConnect();
});
afterEach(() => fetchMock.assertNoPendingInterceptors());
afterAll(() => fetchMock.deactivate());

describe('KPH environment routing', () => {
  it.each([
    ['', 'https://staging.example.com'],
    ['/sharing', 'https://azure.example.com'],
  ])('routes %s login to the expected backend', async (prefix, upstream) => {
    const body = JSON.stringify({ username: 'test-user', password: 'test-password' });
    fetchMock.get(upstream).intercept({
      path: '/kph/accounts/api_login/?source=app',
      method: 'POST',
      body,
      headers: {
        'content-type': 'application/json',
        'kph-agent': 'test-agent',
        'x-kinney-proxy-signature': 'test-signature',
      },
    }).reply(200, { result: 'ok' });

    const response = await worker.fetch(new Request(
      `https://worker.example.com${prefix}/proxy/kph/kph/accounts/api_login/?source=app`,
      { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: 'http://localhost:8100' }, body },
    ), bindings);

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ result: 'ok' });
    expect(response.headers.get('Access-Control-Allow-Origin')).toBe('http://localhost:8100');
  });

  it('does not fall back to staging when Azure is unconfigured', async () => {
    const response = await worker.fetch(new Request(
      'https://worker.example.com/sharing/proxy/kph/kph/accounts/api_login/',
    ), { ...bindings, KPH_AZURE_BASE_URL: undefined });
    expect(response.status).toBe(503);
  });
});

describe('shared integrations', () => {
  it.each(['', '/sharing'])('preserves Synerio routing for %s', async (prefix) => {
    fetchMock.get('https://synerio.example.com').intercept({
      path: '/patients?chainPatientId=123',
      headers: { authorization: 'Bearer test-bearer' },
    }).reply(200, []);
    const response = await worker.fetch(new Request(
      `https://worker.example.com${prefix}/proxy/synerio/patients?chainPatientId=123`,
    ), bindings);
    expect(response.status).toBe(200);
  });

  it.each(['', '/sharing'])('preserves MuleSoft base paths for %s', async (prefix) => {
    fetchMock.get('https://mulesoft.example.com').intercept({
      path: '/api/get-mobile-assets',
      headers: { 'x-api-key': 'test-mulesoft-key' },
    }).reply(200, {});
    const response = await worker.fetch(new Request(
      `https://worker.example.com${prefix}/proxy/mulesoft/get-mobile-assets`,
    ), bindings);
    expect(response.status).toBe(200);
  });

  it.each(['', '/sharing'])('recognizes the special Salesforce route for %s', async (prefix) => {
    const response = await worker.fetch(new Request(
      `https://worker.example.com${prefix}/proxy/salesforce/get-help`,
      { method: 'POST', body: '{}' },
    ), bindings);
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: 'Missing required field: Type' });
  });
});

describe('route boundaries and preflight', () => {
  it.each(['/sharing-other/proxy/kph/test', '/sharing/proxy/unknown/test'])('rejects %s', async (path) => {
    const response = await worker.fetch(new Request(`https://worker.example.com${path}`), bindings);
    expect(response.status).toBe(404);
  });

  it.each(['', '/sharing'])('allows CORS preflight for %s', async (prefix) => {
    const response = await worker.fetch(new Request(
      `https://worker.example.com${prefix}/proxy/kph/kph/accounts/api_login/`,
      { method: 'OPTIONS', headers: { Origin: 'http://localhost:8100' } },
    ), bindings);
    expect(response.status).toBe(204);
    expect(response.headers.get('Access-Control-Allow-Origin')).toBe('http://localhost:8100');
  });
});
