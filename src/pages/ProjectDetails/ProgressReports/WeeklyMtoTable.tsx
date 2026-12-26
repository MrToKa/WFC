import { makeStyles, mergeClasses, tokens } from '@fluentui/react-components';
import { mtoHeaders, mtoValues, mtoRule, type WeeklyMto } from '../../../../shared/weeklyMto';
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
export function WeeklyMtoTable({ report }: { report: WeeklyMto }) {
  const s = useReportStyles();
  const styles = useStyles();
  return (
    <section className={s.card} aria-label="Weekly MTO progress">
      <div className={s.caption}>
        <h3 className={s.titleSmall}>{report.week}</h3>
        <span className={s.note}>{mtoRule}</span>
      </div>
      {!report.rows.length ? (
        <div className={s.caption}>No cables match these filters.</div>
      ) : (
        <div className={s.scroll}>
          <table
            className={mergeClasses(s.table, styles.matrix)}
            aria-label="Weekly MTO by cable type"
          >
            <thead>
              <tr>
                {[
                  'Cable type',
                  'MTO',
                  'Delivery',
                  'Activity',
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
                  <th scope="row">{r.type}</th>
                  <td>{r.mto}</td>
                  <td>{r.delivery}</td>
                  <td>{r.activity === 'Pulling' ? 'Pulling · m' : 'Connection · pcs'}</td>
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
          Previous + Week + Scope Δ = To date. Metres include known lengths only. A dash indicates
          missing data or a future day.
        </span>
      </div>
    </section>
  );
}
