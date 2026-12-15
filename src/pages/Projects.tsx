import { useEffect, useState } from 'react';
import {
  Badge,
  Body1,
  Button,
  Caption1,
  Input,
  Spinner,
  Subtitle2,
  Title3,
  makeStyles,
  tokens,
} from '@fluentui/react-components';
import {
  ArrowClockwise20Regular,
  Search20Regular,
  Star20Filled,
  Star20Regular,
} from '@fluentui/react-icons';
import { Link } from 'react-router-dom';
import { ApiError, type Project, type User, fetchProjects } from '@/api/client';
import { useAuth } from '@/context/AuthContext';
import { canEditProject } from '@/utils/permissions';
import { projectHistoryKey, readProjectIds, saveProjectIds } from './projectHistory';

const useStyles = makeStyles({
  root: {
    display: 'flex',
    flexDirection: 'column',
    gap: tokens.spacingVerticalL,
    minWidth: 0,
    paddingBottom: '2rem',
  },
  controls: {
    display: 'flex',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: tokens.spacingHorizontalS,
  },
  filters: { display: 'flex', flexWrap: 'wrap', gap: tokens.spacingHorizontalXS },
  filterInput: {
    marginLeft: 'auto',
    flexGrow: 1,
    minWidth: 0,
    maxWidth: '26rem',
    '@media (max-width: 760px)': { maxWidth: '100%', flexBasis: '100%' },
  },
  tableWrapper: {
    width: '100%',
    overflowX: 'auto',
    border: `1px solid ${tokens.colorNeutralStroke2}`,
    borderRadius: tokens.borderRadiusMedium,
    boxSizing: 'border-box',
  },
  table: {
    width: '100%',
    borderCollapse: 'collapse',
    fontSize: tokens.fontSizeBase300,
    '& th, & td': {
      textAlign: 'left',
      padding: '0.5rem 0.75rem',
      verticalAlign: 'middle',
    },
    '& th': { backgroundColor: tokens.colorNeutralBackground2, whiteSpace: 'nowrap' },
    '& tbody tr': { borderTop: `1px solid ${tokens.colorNeutralStroke2}` },
    '& tbody tr:hover, & tbody tr:focus-within': {
      backgroundColor: tokens.colorNeutralBackground1Hover,
    },
    '& td:first-child': { width: '2rem', padding: tokens.spacingHorizontalXS },
    '& time': { whiteSpace: 'nowrap' },
  },
  sortButton: {
    background: 'none',
    border: 'none',
    padding: 0,
    cursor: 'pointer',
    color: tokens.colorNeutralForeground1,
    font: 'inherit',
  },
  projectLink: {
    color: tokens.colorBrandForegroundLink,
    fontWeight: tokens.fontWeightSemibold,
    textUnderlineOffset: '3px',
  },
  projectInfo: {
    display: 'flex',
    flexDirection: 'column',
    minWidth: '10rem',
    overflowWrap: 'anywhere',
  },
  favorite: { color: tokens.colorBrandForeground1 },
  emptyState: {
    display: 'grid',
    gap: tokens.spacingVerticalS,
    justifyItems: 'start',
    padding: '1rem',
    borderRadius: tokens.borderRadiusMedium,
    border: `1px solid ${tokens.colorNeutralStroke1}`,
    backgroundColor: tokens.colorNeutralBackground2,
  },
  errorText: { color: tokens.colorStatusDangerForeground1 },
});

const fields = [
  ['projectNumber', 'Project #', 'project number'],
  ['name', 'Name', 'name'],
  ['customer', 'Customer', 'customer'],
  ['manager', 'Project manager', 'project manager'],
  ['createdAt', 'Created', 'created date'],
] as const;
type SortField = (typeof fields)[number][0] | 'recent';
type View = 'All' | 'Recent' | 'Favorites';
const modelLabel = { ready: 'Ready', unavailable: 'Unavailable', 'not-selected': 'Not selected' };
const pageSize = 50;
const createdDate = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' });
const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });

export function Projects() {
  const { user, token } = useAuth();
  return user && token ? (
    <ProjectDirectory key={JSON.stringify([user.id, user.role, user.isAdmin])} user={user} />
  ) : null;
}

function ProjectDirectory({ user }: { user: User }) {
  const styles = useStyles();
  const recentKey = projectHistoryKey(user.id, 'recent');
  const favoritesKey = projectHistoryKey(user.id, 'favorites');
  const [recent, setRecent] = useState(() => readProjectIds(recentKey));
  const [favorites, setFavorites] = useState(() => readProjectIds(favoritesKey));
  const [storageError, setStorageError] = useState(false);
  const [projects, setProjects] = useState<Project[]>([]);
  const [refresh, setRefresh] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [view, setView] = useState<View>('All');
  const [limit, setLimit] = useState(pageSize);
  const [sortField, setSortField] = useState<SortField>('createdAt');
  const [ascending, setAscending] = useState(false);

  useEffect(() => {
    const sync = (event: StorageEvent) => {
      if (!event.key || event.key === recentKey) setRecent(readProjectIds(recentKey));
      if (!event.key || event.key === favoritesKey) setFavorites(readProjectIds(favoritesKey));
    };
    window.addEventListener('storage', sync);
    return () => window.removeEventListener('storage', sync);
  }, [recentKey, favoritesKey]);

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    setLoading(true);
    setError(null);
    fetchProjects(signal)
      .then((response) => {
        if (!signal.aborted) setProjects(response.projects);
      })
      .catch((err) => {
        if (signal.aborted) return;
        setProjects([]);
        setError(err instanceof ApiError ? err.message : 'Failed to load projects.');
      })
      .finally(() => {
        if (!signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [refresh]);

  const favoriteIds = new Set(favorites);
  const recentOrder = new Map(recent.map((id, index) => [id, index]));
  const term = search.trim().toLowerCase();
  const filtered = projects
    .filter((project) => {
      if (view === 'Favorites' && !favoriteIds.has(project.id)) return false;
      if (view === 'Recent' && !recentOrder.has(project.id)) return false;
      return (
        !term ||
        [project.projectNumber, project.name, project.customer, project.manager].some((value) =>
          value?.toLowerCase().includes(term),
        )
      );
    })
    .sort((a, b) => {
      if (sortField === 'recent')
        return (recentOrder.get(a.id) ?? Infinity) - (recentOrder.get(b.id) ?? Infinity);
      const order =
        sortField === 'createdAt'
          ? Date.parse(a.createdAt) - Date.parse(b.createdAt)
          : collator.compare(a[sortField] ?? '', b[sortField] ?? '');
      return (ascending ? order : -order) || collator.compare(a.projectNumber, b.projectNumber);
    });

  function selectView(next: View) {
    setView(next);
    setSortField(next === 'Recent' ? 'recent' : 'createdAt');
    setAscending(false);
    setLimit(pageSize);
  }

  function toggleFavorite(id: string) {
    const ids = favoriteIds.has(id) ? favorites.filter((item) => item !== id) : [...favorites, id];
    setFavorites(ids);
    setStorageError(!saveProjectIds(favoritesKey, ids));
  }

  if (loading && !refresh) return <Spinner label="Loading projects..." />;

  return (
    <section className={styles.root} aria-labelledby="projects-heading">
      <div className={styles.controls}>
        <Title3 as="h1" id="projects-heading" style={{ margin: 0 }}>
          Projects
        </Title3>
        <Caption1 role="status">
          {!error && !loading && `${filtered.length} of ${projects.length}`}
        </Caption1>
        <Input
          className={styles.filterInput}
          contentBefore={<Search20Regular />}
          type="search"
          placeholder="Search number, name, customer or manager"
          aria-label="Filter projects"
          value={search}
          onChange={(_, data) => {
            setSearch(data.value);
            setLimit(pageSize);
          }}
        />
        <Button
          icon={<ArrowClockwise20Regular />}
          onClick={() => setRefresh((value) => value + 1)}
          disabled={loading}
        >
          {loading ? 'Refreshing…' : 'Refresh'}
        </Button>
      </div>
      <div className={styles.filters} role="group" aria-label="Project views">
        {(['All', 'Recent', 'Favorites'] as const).map((item) => (
          <Button
            key={item}
            appearance={item === view ? 'primary' : 'subtle'}
            aria-pressed={item === view}
            onClick={() => selectView(item)}
          >
            {item}
          </Button>
        ))}
      </div>
      {storageError && <Body1 role="alert">Favorites could not be saved in this browser.</Body1>}
      {error ? (
        <Body1 role="alert" className={styles.errorText}>
          {error}
        </Body1>
      ) : filtered.length === 0 ? (
        <div className={styles.emptyState}>
          <Subtitle2>No projects found</Subtitle2>
          {projects.length === 0 ? (
            <Body1>
              {user.isAdmin
                ? 'Projects will appear here when they are created.'
                : 'Contact an administrator to receive access to projects.'}
            </Body1>
          ) : (
            <>
              <Body1>
                {term
                  ? 'Try another number, name, customer or manager.'
                  : view === 'Recent'
                    ? 'Open a project to see it here.'
                    : 'Use the star beside a project to add a favorite.'}
              </Body1>
              <Button
                onClick={() => {
                  setSearch('');
                  selectView('All');
                }}
              >
                Show all projects
              </Button>
            </>
          )}
        </div>
      ) : (
        <div className={styles.tableWrapper}>
          <table className={styles.table} aria-label="Projects">
            <thead>
              <tr>
                <th scope="col" aria-label="Favorite">
                  <Star20Regular aria-hidden />
                </th>
                {fields.map(([field, title, label]) => (
                  <th
                    scope="col"
                    key={field}
                    aria-sort={
                      sortField === field ? (ascending ? 'ascending' : 'descending') : undefined
                    }
                  >
                    <button
                      type="button"
                      className={styles.sortButton}
                      aria-label={`Sort by ${label} ${sortField === field && ascending ? 'descending' : 'ascending'}`}
                      onClick={() => {
                        setAscending(sortField === field ? !ascending : true);
                        setSortField(field);
                        setLimit(pageSize);
                      }}
                    >
                      {title}
                      {sortField === field ? (ascending ? ' ↑' : ' ↓') : ''}
                    </button>
                  </th>
                ))}
                <th scope="col">Access</th>
                <th scope="col">3D model</th>
              </tr>
            </thead>
            <tbody>
              {filtered.slice(0, limit).map((project) => {
                const starred = favoriteIds.has(project.id);
                return (
                  <tr key={project.id}>
                    <td>
                      <Button
                        appearance="subtle"
                        size="small"
                        aria-pressed={starred}
                        title={starred ? 'Remove from favorites' : 'Add to favorites'}
                        aria-label={`Favorite ${project.projectNumber}`}
                        icon={
                          starred ? <Star20Filled className={styles.favorite} /> : <Star20Regular />
                        }
                        onClick={() => toggleFavorite(project.id)}
                      />
                    </td>
                    <td>
                      <Link
                        className={styles.projectLink}
                        to={`/projects/${project.id}`}
                        aria-label={`Open ${project.projectNumber} · ${project.name}`}
                      >
                        {project.projectNumber}
                      </Link>
                    </td>
                    <td>
                      <div className={styles.projectInfo}>
                        <Subtitle2>{project.name}</Subtitle2>
                        {project.description && <Caption1>{project.description}</Caption1>}
                      </div>
                    </td>
                    <td>{project.customer}</td>
                    <td>{project.manager ?? 'N/A'}</td>
                    <td>
                      <time dateTime={project.createdAt}>
                        {createdDate.format(new Date(project.createdAt))}
                      </time>
                    </td>
                    <td>{canEditProject(user, project) ? 'Can edit' : 'Read only'}</td>
                    <td>
                      <Badge
                        appearance="tint"
                        color={
                          project.modelStatus === 'ready'
                            ? 'success'
                            : project.modelStatus === 'unavailable'
                              ? 'warning'
                              : 'informative'
                        }
                      >
                        {project.modelStatus ? modelLabel[project.modelStatus] : 'Unknown'}
                      </Badge>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      {!error && limit < filtered.length && (
        <Button onClick={() => setLimit((value) => value + pageSize)}>Show more projects</Button>
      )}
    </section>
  );
}
