export type CableCatalogCommandResult = {
  added: string[];
  existing: string[];
  conflicts: string[];
  unresolved: string[];
  materials: {
    name: string;
    manufacturer: string;
    partNo?: string | null;
    diameterMm: number;
    weightKgPerM: number | null;
    source: string;
  }[];
};
