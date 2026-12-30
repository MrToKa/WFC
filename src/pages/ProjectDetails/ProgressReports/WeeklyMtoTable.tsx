import {
  weeklyLabels,
  weeklyText,
  equipmentRule,
  equipmentBalance,
  type WeeklyGrid,
} from '../../../../shared/weeklyEquipment';
import { makeStyles, mergeClasses, tokens } from '@fluentui/react-components';
import { mtoHeaders, mtoValues, mtoRule } from '../../../../shared/weeklyMto';
import { useReportStyles } from './reportStyles';

const useStyles = makeStyles({
  matrix: {
    '& th, & td': { padding: '7px 9px' },
    '& tr > :first-child': { minWidth: '150px', maxWidth: '310px', overflowWrap: 'anywhere' },
    '& tr[data-level="type"] td:nth-child(6)': { backgroundColor: '#dbf1d5', color: '#184b36' },
    '& tr[data-level="type"] td:nth-child(n+7):nth-child(-n+13)': {
      backgroundColor: '#fff9cf',
      color: '#483d10',
    },
    '& tr[data-level="type"] td:nth-child(14)': {
      backgroundColor: '#d2eff9',
      color: '#074763',
      fontWeight: tokens.fontWeightBold,
    },
    '& tr[data-level="type"] td:nth-child(16)': { fontWeight: tokens.fontWeightBold },
    '& tr[data-level="subtotal"] > *': {
      backgroundColor: tokens.colorNeutralBackground3,
      fontWeight: tokens.fontWeightSemibold,
    },
    '& tr[data-level="total"] > *': {
      backgroundColor: '#143858',
      color: '#ffffff',
      fontWeight: tokens.fontWeightBold,
    },
    '& thead th': { whiteSpace: 'pre-line', minWidth: '46px' },
    '& td:last-child': { whiteSpace: 'normal', textAlign: 'left' },
  },
});
export function WeeklyMtoTable({ report }: { report: WeeklyGrid }) {
  const s = useReportStyles();
  const styles = useStyles();
  const equipment = 'equipment' in report;
  return (
    <section
      className={s.card}
      aria-label={equipment ? 'Weekly equipment progress' : 'Weekly MTO progress'}
    >
      <div className={s.caption}>
        <h3 className={s.titleSmall}>{report.week}</h3>
        <span className={s.note}>{equipment ? equipmentRule : mtoRule}</span>
      </div>
      {!report.rows.length ? (
        <div className={s.caption}>
          No {equipment ? 'equipment' : 'cables'} match these filters.
        </div>
      ) : (
        <div className={s.scroll}>
          <table
            className={mergeClasses(s.table, styles.matrix)}
            aria-label={equipment ? 'Weekly equipment by category' : 'Weekly MTO by cable type'}
          >
            <thead>
              <tr>
                {[
                  ...weeklyLabels(report),
                  'Plan',
                  'Previous',
                  ...mtoHeaders(report).slice(2),
                  'Notes',
                ].map((h, i) => (
                  <th key={h} scope="col" title={i === 5 ? report.previous : undefined}>
                    {i === 5
                      ? report.previous.replace(' · ', '\n')
                      : i >= 6 && i < 13
                        ? h.replace(' ', '\n')
                        : h}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {report.rows.map((r, index) => (
                <tr key={index} data-level={r.level}>
                  {weeklyText(r).map((text, i) =>
                    i === 0 ? (
                      <th key={i} scope="row">
                        {text}
                      </th>
                    ) : (
                      <td key={i}>{text}</td>
                    ),
                  )}
                  {mtoValues(r).map((value, i) => (
                    <td key={i}>{value == null ? '—' : value.toLocaleString()}</td>
                  ))}
                  <td>{r.note}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <div className={s.caption}>
        <span className={s.note}>
          {equipment ? (
            equipmentBalance
          ) : (
            <>
              Previous + Week + Scope Δ = To date. Metres include known lengths only. A dash
              indicates missing data or a future day.
            </>
          )}
        </span>
      </div>
    </section>
  );
}
