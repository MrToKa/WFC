import { useState, useEffect } from 'react';
import { Link } from 'react-router-dom';
import { getCatalog } from '@/api/reportVariables';
import { fetchProjectFiles } from '@/api/projectFiles';
import { definitions, type Catalog } from '../../../shared/reportVariables';
import type { ProjectFile } from '@/api/types';
import { buildTrayPlaceholderValues, type TrayPlaceholderContext } from './trayReportUtils';

export function TrayValuesPreview({
  id,
  context,
  token,
}: {
  id: string;
  token: string;
  context: Omit<
    TrayPlaceholderContext,
    'projectFiles' | 'loadCurveImageFileName' | 'bundlesImageFileName'
  >;
}) {
  const [data, setData] = useState<{ catalog: Catalog; files: ProjectFile[] }>();
  const [error, setError] = useState(false);
  const projectId = context.project.id;
  useEffect(() => {
    let active = true;
    Promise.all([getCatalog(token), fetchProjectFiles(projectId, token)])
      .then(([catalog, { files }]) => {
        if (active) setData({ catalog, files });
      })
      .catch(() => {
        if (active) setError(true);
      });
    return () => {
      active = false;
    };
  }, [token, projectId]);
  if (error)
    return (
      <p role="alert">
        Cannot preview this report. Refresh the tray and check project permissions.
      </p>
    );
  if (!data) return <p>Loading report values…</p>;
  const { values, images, tables } = buildTrayPlaceholderValues({
    ...context,
    projectFiles: data.files,
    loadCurveImageFileName: 'Load curve',
    bundlesImageFileName: 'Cable layout',
  });
  const fields = definitions(data.catalog.changes).filter(
    (field) => field.id === id || id === 'all',
  );
  return (
    <section className="rv">
      <div className="rvBar">
        <h2>Report preview · v{data.catalog.version}</h2>
        <Link to="/reports-variables">Reports Variables</Link>
      </div>
      <div className="rvGrid">
        <table>
          <thead>
            <tr>
              <th>Word placeholder</th>
              <th>Source</th>
              <th>Formatted value</th>
            </tr>
          </thead>
          <tbody>
            {fields.map((field) => {
              const text = field.value ?? values[field.id];
              const table = tables[field.id];
              return (
                <tr key={field.id}>
                  <td>{field.token}</td>
                  <td>{field.id}</td>
                  <td>
                    {field.value ?? (field.source === 'Document'
                      ? 'Required at export'
                      : images[field.id]
                        ? 'Image · ' + images[field.id]
                        : table
                          ? table.rows.length + ' rows'
                          : field.id === 'table:cable-report:main'
                            ? 'Select MTO scope at export'
                            : text === '*****' || text === undefined
                              ? '***** · Missing input'
                              : text)}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </section>
  );
}
