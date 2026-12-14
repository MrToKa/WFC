import { useState, useEffect, useMemo } from 'react';
import { Button, Field } from '@fluentui/react-components';
import { Link } from 'react-router-dom';
import { fetchProjects } from '@/api/projects';
import { fetchTrays } from '@/api/trays';
import { fetchProjectFiles, downloadProjectFile } from '@/api/projectFiles';
import { fetchTemplateFiles } from '@/api/templateFiles';
import { request } from '@/api/http';
import type { Project, Tray, ProjectFile, TemplateFile } from '@/api/types';
import { checkReportTemplate, type TemplateCheck } from '../../shared/checkReportTemplate';
import type { Definition } from '../../shared/reportVariables';

export function ReportPreview({
  fields,
  selected,
  token,
  version,
  checking = false,
}: {
  fields: Definition[];
  selected?: Definition;
  token: string;
  version: number;
  checking?: boolean;
}) {
  const [projects, setProjects] = useState<Project[]>([]);
  const [project, setProject] = useState('');
  const [tray, setTray] = useState('');
  const [trays, setTrays] = useState<Tray[]>([]);
  const [files, setFiles] = useState<ProjectFile[]>([]);
  const [templates, setTemplates] = useState<TemplateFile[]>([]);
  const [check, setCheck] = useState<TemplateCheck>();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [fileId, setFileId] = useState('');
  useEffect(() => {
    let active = true;
    fetchProjects()
      .then((res) => {
        if (active) setProjects(res.projects);
      })
      .catch(() => {
        if (active) setError('Could not load projects.');
      });
    if (checking)
      fetchTemplateFiles(token)
        .then((res) => {
          if (active) setTemplates(res.files);
        })
        .catch(() => {
          if (active) setError('Could not load templates.');
        });
    return () => {
      active = false;
    };
  }, [token, checking]);
  useEffect(() => {
    let active = true;
    if (project)
      Promise.all([fetchTrays(project, { token }), fetchProjectFiles(project, token)])
        .then(([a, b]) => {
          if (active) {
            setTrays(a.trays);
            setFiles(b.files);
          }
        })
        .catch(() => {
          if (active) setError('Could not load this project. Check your access.');
        });
    return () => {
      active = false;
    };
  }, [project, token]);

  const chosen = trays.find((row) => row.id === tray);
  const context = projects.find((row) => row.id === project);
  const usage = useMemo(
    () => check?.occurrences.filter((hit) => !selected || selected.id === hit.id),
    [selected, check],
  );
  const fileOptions = project ? files : templates;
  const file = fileOptions.find((row) => row.id === fileId);
  async function inspect(local?: File) {
    setBusy(true);
    setError('');
    setCheck(undefined);
    try {
      if (!local && !project && file) {
        setCheck(
          await request<TemplateCheck>('/api/variables/template-check', {
            method: 'POST',
            token,
            body: { templateId: file.id, uploadedAt: file.uploadedAt, catalogVersion: version },
          }),
        );
      } else {
        const blob = local ?? (await downloadProjectFile(token, project, fileId)).blob;
        setCheck(await checkReportTemplate(new Uint8Array(await blob.arrayBuffer()), fields));
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Template unavailable.');
    } finally {
      setBusy(false);
    }
  }
  return (
    <aside className="rvPanel">
      <h2>{checking ? 'Template check' : selected?.name}</h2>
      {selected && (
        <>
          <code>{selected.id}</code>
          <p>
            {selected.token} · {selected.kind} {selected.unit}
          </p>
          <p>
            {selected.source === 'Document'
              ? 'Required at export.'
              : selected.source === 'Constant'
                ? selected.value
                : 'Unavailable data is shown as *****. Required images must be provided.'}
          </p>
          <p>Standard templates · {selected.usage || 'None'}</p>
        </>
      )}
      <Field label="Project">
        <select
          disabled={busy}
          value={project}
          onChange={(event) => {
            setProject(event.target.value);
            setTray('');
            setFiles([]);
            setTrays([]);
            setFileId('');
            setCheck(undefined);
            setError('');
          }}
        >
          <option value="">{checking ? 'Global templates' : 'Select project'}</option>
          {projects.map((row) => (
            <option key={row.id} value={row.id}>
              {row.projectNumber} · {row.name}
            </option>
          ))}
        </select>
      </Field>
      {project && (
        <Field label="Tray">
          <select
            disabled={busy}
            value={tray}
            onChange={(event) => {
              setTray(event.target.value);
              setCheck(undefined);
              const purpose = trays.find((t) => t.id === event.target.value)?.purpose;
              setFileId(purpose ? (context?.trayPurposeTemplates?.[purpose]?.fileId ?? '') : '');
            }}
          >
            <option value="">Select tray</option>
            {trays.map((row) => (
              <option key={row.id} value={row.id}>
                {row.name}
              </option>
            ))}
          </select>
        </Field>
      )}
      {chosen && (
        <>
          <p>
            {chosen.name} · {chosen.purpose} · {chosen.widthMm ?? '—'} mm
          </p>
          <Link
            to={
              '/projects/' +
              project +
              '/trays/' +
              tray +
              '?previewVariable=' +
              encodeURIComponent(selected?.id ?? 'all')
            }
          >
            Preview report values
          </Link>
        </>
      )}
      {(checking || project) && (
        <>
          <Field label="Template">
            <select
              value={fileId}
              disabled={busy}
              onChange={(e) => {
                setCheck(undefined);
                setFileId(e.target.value);
              }}
            >
              <option value="">Select DOCX</option>
              {fileOptions
                .filter((row) => /\.docx$/i.test(row.fileName))
                .map((row) => (
                  <option key={row.id} value={row.id}>
                    {row.fileName}
                  </option>
                ))}
            </select>
          </Field>
          <Button disabled={!file || busy} onClick={() => void inspect()}>
            {checking ? 'Check template' : 'Find usages'}
          </Button>
        </>
      )}
      <Field label="Or inspect a local DOCX">
        <input
          disabled={busy}
          type="file"
          accept=".docx"
          onChange={(e) => {
            const pick = e.target.files?.[0];
            if (pick) void inspect(pick);
            e.target.value = '';
          }}
        />
      </Field>
      {busy && <p role="status">Reading template…</p>}
      {error && <p role="alert">{error}</p>}
      {check && (
        <>
          <p role="status">
            {usage?.length} matches · {check.errors.length} issues · v{version}
          </p>
          {check.errors.map((message, i) => (
            <p key={i} role="alert">
              {message}
            </p>
          ))}
          {usage?.map((row, i) => (
            <p key={i}>
              <code>{row.token}</code> · {row.location}
            </p>
          ))}
        </>
      )}
    </aside>
  );
}
