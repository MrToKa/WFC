import type { CableCatalogCommandResult } from './cableCatalogCommand.js';

export type CatalogReply = {
  answer: string;
  created?: number;
  report?: CableCatalogCommandResult;
  catalogReport?: {
    added: string[];
    existing: string[];
    unresolved: string[];
    sources: { label: string; url: string }[];
  };
};

export type CatalogTurn = { number: number; prompt: string; reply: CatalogReply };
export type CatalogChatSummary = { id: string; title: string; updatedAt: string };
export type CatalogChatContext = { prompt: string; result: string }[];
