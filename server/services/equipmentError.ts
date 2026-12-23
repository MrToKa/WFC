import type { EquipmentItem } from '../../shared/equipment.js';
export class EquipmentError extends Error {
  constructor(
    public status: number,
    message: string,
    public peers?: EquipmentItem[],
  ) {
    super(message);
  }
}
