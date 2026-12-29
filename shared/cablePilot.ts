// The pilot contract is intentionally independent of the full cable DTO.
export const pilotFields = [
  'cableId',
  'revision',
  'tag',
  'typeName',
  'fromLocation',
  'toLocation',
] as const;
export type PilotField = (typeof pilotFields)[number];
export type PilotRow = { cableId: number } & Partial<
  Record<Exclude<PilotField, 'cableId'>, string | null>
>;
export type PilotSession = {
  token?: string; // Only the isolated local-test mode returns a bearer token.
  projectId: string;
  fields: PilotField[];
  expiresAt: number;
};
export type PilotPage = { projectNumber: string; cables: PilotRow[]; total: number };
export const pilotPageSize = 25;
