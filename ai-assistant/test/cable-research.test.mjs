import assert from 'node:assert/strict';
import test from 'node:test';
import { createOpenAIAdapter } from '../lib/openai.mjs';
import { answerPageRequest } from '../lib/page-request.mjs';

test('cable lookup returns only requested rows backed by provider source metadata', async () => {
  const source = 'https://example.test/technical/A.pdf';
  const row = { name: 'Cable A', manufacturer: 'Maker', diameterMm: 10, weightKgPerM: 0.12,
    purpose: null, partNo: null, source };
  const materials = [row, { ...row, name: 'Cable B', source: source + '/invented' }, { ...row, name: 'Other' }];
  const adapter = createOpenAIAdapter({ apiKey: 'test-secret', model: 'test-model', fetchImpl: async (_, request) => {
    const body = JSON.parse(request.body);
    assert.deepEqual(body.tools, [{ type: 'web_search' }]);
    assert.equal(body.tool_choice, 'required');
    assert.deepEqual(body.include, ['web_search_call.action.sources']);
    return Response.json({ id: 'resp_test', model: 'test-model', status: 'completed',
      usage: { input_tokens: 4, output_tokens: 4, total_tokens: 8 }, output: [
        { type: 'message', role: 'assistant', phase: 'commentary', content: [{ type: 'output_text', text: 'Looking up cables.' }] },
        { type: 'web_search_call', status: 'completed', action: { type: 'search', sources: [{ url: source }] } },
        { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: JSON.stringify({ answer: 'Done', materials }) }] },
      ] });
  } });
  const result = await answerPageRequest(adapter, {
    page: '/materials', catalog: 'cable-types', prompt: JSON.stringify(['Cable A', 'Cable B']),
  });
  assert.deepEqual(result.materials, [row]);
});
