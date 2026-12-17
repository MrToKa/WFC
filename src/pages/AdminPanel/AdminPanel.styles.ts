import { makeStyles, shorthands, tokens } from '@fluentui/react-components';

export const useAdminPanelStyles = makeStyles({
  root: {
    display: 'flex',
    flexDirection: 'column',
    gap: tokens.spacingVerticalXL,
    width: '100%',
    maxWidth: '80rem',
    margin: '0 auto',
    ...shorthands.padding('0', '0', '2rem'),
  },
  header: {
    display: 'flex',
    flexDirection: 'column',
    gap: '0.5rem',
    textAlign: 'left',
  },
  section: {
    display: 'flex',
    flexDirection: 'column',
    gap: tokens.spacingVerticalM,
    minWidth: 0,
    backgroundColor: tokens.colorNeutralBackground1,
    padding: tokens.spacingHorizontalL,
    borderRadius: tokens.borderRadiusLarge,
    border: `1px solid ${tokens.colorNeutralStroke2}`,
  },
  controls: {
    display: 'flex',
    gap: '0.75rem',
    justifyContent: 'flex-start',
    flexWrap: 'wrap',
  },
  filterInput: {
    width: '18rem',
    maxWidth: '100%',
  },
  statusMessage: {
    padding: '0.5rem 0.75rem',
    borderRadius: tokens.borderRadiusMedium,
    border: `1px solid ${tokens.colorNeutralStroke1}`,
    alignSelf: 'center',
  },
  errorText: {
    color: tokens.colorStatusDangerForeground1,
  },
  successText: {
    color: tokens.colorStatusSuccessForeground1,
  },
  tableContainer: {
    width: '100%',
    overflow: 'auto',
    maxHeight: '60vh',
    scrollPadding: '40px 0 0 14rem',
  },
  table: {
    width: '100%',
    borderCollapse: 'separate',
    borderSpacing: 0,
    fontVariantNumeric: 'tabular-nums',
    minWidth: '48rem',
  },
  tableHeadCell: {
    position: 'sticky',
    top: 0,
    zIndex: 2,
    ':first-child': { left: 0, zIndex: 3 },
    textAlign: 'left',
    height: '40px',
    boxSizing: 'border-box',
    padding: '4px 12px',
    backgroundColor: tokens.colorNeutralBackground2,
    borderBottom: `1px solid ${tokens.colorNeutralStroke1}`,
  },
  sortButton: {
    display: 'inline-flex',
    alignItems: 'center',
    gap: '0.25rem',
    background: 'none',
    border: 'none',
    padding: 0,
    cursor: 'pointer',
    color: tokens.colorNeutralForeground1,
    font: 'inherit',
  },
  tableCell: {
    height: '40px',
    boxSizing: 'border-box',
    padding: '4px 12px',
    borderBottom: `1px solid ${tokens.colorNeutralStroke1}`,
    verticalAlign: 'middle',
    ':first-child': { position: 'sticky', left: 0, zIndex: 1, maxWidth: '14rem', overflowWrap: 'anywhere', backgroundColor: tokens.colorNeutralBackground1 },
  },
  actionCell: {
    display: 'flex',
    gap: '0.5rem',
    flexWrap: 'wrap',
    justifyContent: 'center',
  },
  pagination: {
    display: 'flex',
    gap: '0.5rem',
    justifyContent: 'center',
    alignItems: 'center',
    flexWrap: 'wrap',
  },
  form: {
    display: 'flex',
    flexDirection: 'column',
    gap: '0.75rem',
  },
  formActions: {
    display: 'flex',
    gap: '0.5rem',
    flexWrap: 'wrap',
    justifyContent: 'center',
  },
  textarea: {
    minHeight: '6rem',
  },
  emptyState: {
    textAlign: 'center',
  },
});

export type AdminPanelStyles = ReturnType<typeof useAdminPanelStyles>;
