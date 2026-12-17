import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { getCatalog } from '@/api/reportVariables';
import { request } from '@/api/http';
import type { TemplateFile } from '@/api/types';
import type { TemplateCheck } from '../../shared/checkReportTemplate';

export function TemplateCheckResult({ file, token }: { file: TemplateFile; token: string }) {
  const [result, setResult] = useState<TemplateCheck & { version: number }>();
  const [error, setError] = useState('');
  const { id, uploadedAt } = file;
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    async function inspect() {
      try {
        const { version } = await getCatalog(token);
        if (signal.aborted) return;
        const check = await request<TemplateCheck>('/api/variables/template-check', {
          method: 'POST',
          token,
          signal,
          body: { templateId: id, uploadedAt, catalogVersion: version },
        });
        if (!signal.aborted) setResult({ ...check, version });
      } catch (e) {
        if (!signal.aborted)
          setError(e instanceof Error ? e.message : 'Could not check the template.');
      }
    }
    void inspect();
    return () => controller.abort();
  }, [token, id, uploadedAt]);
  if (error) return <p role="alert">{error}</p>;
  if (!result) return <p role="status">Reading template…</p>;
  return (
    <>
      <p role="status">
        {result.occurrences.length} matches · {result.errors.length} issues · Catalog v
        {result.version}
      </p>
      {result.errors.map((message, index) => (
        <p role="alert" key={index}>
          {message}
        </p>
      ))}
      {result.occurrences.map((hit, index) => (
        <p key={index}>
          <Link to={'/reports-variables?variable=' + encodeURIComponent(hit.id)}>
            <code>{hit.token}</code>
          </Link>
          <br />
          {hit.location}
        </p>
      ))}
      <Link to="/reports-variables">Reports Variables</Link>
    </>
  );
}
