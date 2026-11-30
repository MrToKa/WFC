import test from 'node:test';
import assert from 'node:assert/strict';
import { answerPageRequest } from '../lib/page-request.mjs';

for (const [catalog, field] of [
  ['Cable installation materials', 'dimensionMm'], ['Instrument', 'partNo'],
  ['Instrument installation material', 'partNo'], ['Tray installation material', 'partNo'],
  ['Trays', 'orderNumber'], ['Supports', 'lengthMm'], ['Components', 'familyName'], ['Load curves', 'points'],
]) {
  test(catalog + ' uses its own fields, existing records and optional web research', async () => {
    const snapshot = { catalog, total: 40, records: [{ name: 'Existing fixture' }] };
    const source = 'https://example.test/technical-sheet';
    const adapter = { analyze: async request => {
      assert.equal(request.webSearch, 'auto');
      assert.equal(request.input.at(-1).content[0].text, 'Find these at Maker and add them.');
      assert.deepEqual(JSON.parse(request.input[1].content[0].text), { catalogSnapshot: snapshot });
      assert.ok(request.schema.properties.materials.items.properties[field]);
      return { sources: [source], analysis: {
        action: 'add', manufacturerFilter: 'Maker', requiresResearch: true, answer: 'Done', unresolved: [],
        materials: [{ name: 'A', manufacturer: 'Maker', evidence: 'web', source },
          { name: 'B', manufacturer: 'Other', evidence: 'web', source },
          { name: 'C', manufacturer: 'Maker', evidence: 'web', source: source + '/wrong' }],
      } };
    } };
    const result = await answerPageRequest(adapter, { prompt: 'Find these at Maker and add them.', page: '/materials', catalog, context: snapshot });
    assert.deepEqual(result.materials, [{ name: 'A', manufacturer: 'Maker', source }]);
    assert.deepEqual(result.verifiedSources, [source]);
    assert.equal(result.unresolved.length, 2);
  });
}

test('a question cannot create proposed materials', async () => {
  const adapter = { analyze: async () => ({ analysis: { action: 'answer', answer: 'There are 5.', materials: [{ type: 'A' }] } }) };
  const result = await answerPageRequest(adapter, { catalog: 'Instrument', page: '/materials', prompt: 'How many?' });
  assert.deepEqual(result, { answer: 'There are 5.', materials: [] });
});

test('a follow-up supplies prior exchanges and keeps the current message and catalog distinct', async () => {
  const history = [{ prompt: 'Add Maker supports.', result: 'Which part number?' }];
  const context = { catalog: 'Supports', total: 0, records: [] };
  const adapter = { analyze: async ({ input }) => {
    const texts = input.map(message => message.content[0].text);
    assert.ok(texts.includes(JSON.stringify({ previousExchanges: history })));
    assert.ok(texts.includes(JSON.stringify({ catalogSnapshot: context })));
    assert.equal(texts.at(-1), 'S-16');
    return { analysis: { action: 'answer', answer: 'S-16', materials: [] } };
  } };
  await answerPageRequest(adapter, { catalog: 'Supports', page: '/materials', prompt: 'S-16', history, context });
});
