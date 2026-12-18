import { describe, expect, it } from 'vitest';
import {
  equipmentCategories,
  equipmentKey,
  parseEquipmentInput,
  resolveEquipmentCollision,
  type EquipmentItem,
} from './equipment.js';

const supplierId = '00000000-0000-4000-8000-000000000001';
const input = { category: 'instruments' as const, supplierId, tag: '=U1+PT-001', orderNo: '00266' };
const peer: EquipmentItem = {
  ...input,
  id: 'existing',
  projectId: 'site',
  supplierName: 'ACS',
  number: 12,
  version: 3,
  archived: false,
  tag: '=u1+pt-001',
};
const review = [
  { id: null, version: null, element: 'TT', confirmed: true },
  { id: peer.id, version: 3, element: 'TE', confirmed: true },
];

describe('Equipment identity', () => {
  it.each(equipmentCategories)(
    'preserves order number text and drops server fields for %s',
    (category) => {
      expect(
        parseEquipmentInput({
          ...input,
          category,
          number: 90,
          version: 15,
          remarks: '  ',
          id: 'client',
        }),
      ).toEqual({ ...input, category });
    },
  );
  it.each([
    { orderNo: ' ' },
    { tag: '' },
    { supplierId: '' },
    { supplierId: '1' },
    { category: 'racks' },
    { orderNo: 266 },
    { power: '4 kW' },
    { tag: 'x\0' },
  ])('rejects invalid input %j', (change) => {
    expect(() => parseEquipmentInput({ ...input, ...change })).toThrow();
  });
  it('uses the From/To comparison key without collapsing separators or leading zeroes', () => {
    expect(equipmentKey('  e\u0301-001 +a=1 ')).toBe('É-001 +A=1');
    expect(equipmentKey('PT001')).not.toBe(equipmentKey('PT01'));
  });
  it('accepts a distinct manually confirmed code for every row in any order', () => {
    expect(resolveEquipmentCollision(input, [peer], review.slice().reverse())).toEqual(
      review.slice().reverse(),
    );
    expect(resolveEquipmentCollision(input, [], undefined)).toEqual([]);
  });
  it.each([
    { confirmed: false },
    { confirmed: 'true' },
    { element: ' ' },
    { element: ' tt ' },
    { version: 2 },
    { id: 'other' },
    { id: null, version: null },
  ])('rejects invalid peer confirmation %j', (change) => {
    expect(
      resolveEquipmentCollision(input, [peer], [review[0], { ...review[1], ...change }]),
    ).toBeNull();
  });
  it('requires the complete set again if another element was added or removed', () => {
    expect(resolveEquipmentCollision(input, [peer], review.slice(0, 1))).toBeNull();
    expect(resolveEquipmentCollision(input, [peer, { ...peer, id: 'new' }], review)).toBeNull();
    expect(resolveEquipmentCollision(input, [], review)).toBeNull();
  });
});
