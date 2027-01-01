import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { createServer } from 'vite';

const server = await createServer({ configFile: false, server: { middlewareMode: true, hmr: false } });
after(() => server.close());

const { getCallConfigFallback } = await server.ssrLoadModule('/src/lib/cms/fallback.ts');

test('getCallConfigFallback keeps call disabled and does not fabricate active dates', () => {
  const fallback = getCallConfigFallback();
  assert.equal(fallback.enabled, false);
  assert.equal(fallback.opensAt, null);
  assert.equal(fallback.closesAt, null);
  assert.equal(fallback.extensionAt, null);
  assert.equal(fallback.registrationUrl, null);
  assert.ok(fallback.scheduleStages.every((stage) => stage.startDate === '' && stage.endDate === ''));
});
