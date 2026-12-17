const descriptions: Record<string, string> = {
  SHARED_NAME_MULTIPLE_CABLE_LOOPS: 'Shared identifier across different cable loops',
  NO_OWN_TAG_OR_PROVEN_PARENT: 'Missing tag or verified equipment link',
  DOCUMENT_RELATION_NEEDS_REVIEW: 'The document link needs review',
  DOCUMENT_PARENT_NOT_IN_MODEL: 'Equipment from the document was not found in the model.',
  MODEL_TAG_QUESTION_MARK: 'Ambiguous model identifier',
  OBSOLETE_BINDING: 'Outdated assignment',
  MODEL_SCOPE_CHANGED: 'Model revision changed',
  PREPARATION_SCOPE_CHANGED: 'Routing preparation changed',
  MODEL_SCOPE_UNAVAILABLE: 'No model is ready for routing.',
  BINDING_MISSING: 'Missing assignment',
  assigned: 'Confirmed',
  superseded: 'Replaced',
  unverified: 'Unconfirmed',
  'changed-scope': 'Revision changed',
  'model-family-tag': 'Model identifier match',
  'pid-equipment': 'Equipment link from P&ID',
  'own-tag': 'Exact tag',
  'own-tag-notation': 'Tag variant',
  'user-cabinet': 'Confirmed project rule for panel',
};

export const label = (value: string) => Object.hasOwn(descriptions, value) ? descriptions[value] : value;

export const scopeLabels = {
  current: 'Verified against current project data',
  changed: 'Source data has changed',
  historical: 'Historical report',
};
