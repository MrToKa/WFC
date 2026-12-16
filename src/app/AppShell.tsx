import { GlobalSearch } from './GlobalSearchDialog';
import { applicationName } from './identity';
import { AssistantPanel } from '@/pages/AssistantPanel';
import { Suspense } from 'react';
import {
  Button,
  Persona,
  Spinner,
  Text,
  makeStyles,
  mergeClasses,
  shorthands,
  tokens,
} from '@fluentui/react-components';
import { Link, NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom';
import { SignOut20Regular } from '@fluentui/react-icons';
import { ThemeToggle } from '@/components/ThemeToggle';
import { OperationsButton, OperationsProvider } from '@/components/ProjectOperations';
import { canReadCatalogs } from '@/utils/permissions';
import { useAuth } from '@/context/AuthContext';

type NavLinkConfig = {
  to: string;
  label: string;
  end?: boolean;
};

const AUTH_LINKS: NavLinkConfig[] = [
  { to: '/', label: 'Projects', end: true },
] as const;

const ADMIN_LINKS: NavLinkConfig[] = [
  { to: '/materials', label: 'Materials' },
  { to: '/templates', label: 'Templates' },
  { to: '/reports-variables', label: 'Reports Variables' },
  { to: '/preparer', label: 'Model preparer' },
  { to: '/admin', label: 'Admin' },
] as const;

const GUEST_LINKS: NavLinkConfig[] = [
  { to: '/login', label: 'Log in' },
  { to: '/register', label: 'Register' },
];

const useStyles = makeStyles({
  root: {
    minHeight: '100vh',
    minWidth: 0,
    display: 'grid',
    gridTemplateColumns: 'minmax(0, 1fr)',
    gridTemplateRows: 'auto 1fr',
    backgroundColor: tokens.colorNeutralBackground1,
    color: tokens.colorNeutralForeground1,
  },
  header: {
    gridColumn: '1 / -1',
    position: 'sticky',
    top: 0,
    zIndex: 10,
    backgroundColor: tokens.colorNeutralBackground2,
    borderBottom: `1px solid ${tokens.colorNeutralStroke1}`,
  },
  headerContent: {
    display: 'flex',
    minWidth: 0,
    flexWrap: 'wrap',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: '0.5rem',
    ...shorthands.padding('0.5rem', '1rem'),
    '@media (max-width: 768px)': {
      ...shorthands.padding('0.75rem', '1rem'),
    },
  },
  brandLink: {
    display: 'flex',
    alignItems: 'center',
    gap: '10px',
    minWidth: 0,
    textDecoration: 'none',
    color: tokens.colorNeutralForeground1,
    ':focus-visible': {
      outlineStyle: 'solid',
      outlineWidth: '2px',
      outlineColor: tokens.colorStrokeFocus2,
    },
  },
  brandText: {
    fontWeight: tokens.fontWeightSemibold,
    fontSize: '13px',
    lineHeight: '16px',
    maxWidth: '168px',
    '@media (max-width: 720px)': { display: 'none' },
    margin: 0,
  },
  headerNav: {
    display: 'flex',
    alignItems: 'center',
    gap: '0.25rem',
    flexWrap: 'wrap',
    minWidth: 0,
    '@media (max-width: 768px)': {
      order: 3,
      flexBasis: '100%',
      gap: '0.25rem',
    },
  },
  headerActions: {
    display: 'flex',
    alignItems: 'center',
    gap: '0.75rem',
    flexWrap: 'wrap',
  },
  personaLink: {
    textDecoration: 'none',
    display: 'inline-flex',
    borderRadius: tokens.borderRadiusCircular,
    ':focus-visible': {
      outlineStyle: 'solid',
      outlineWidth: '2px',
      outlineColor: tokens.colorStrokeFocus2,
    },
  },
  personaCompact: {
    ':global(.fui-Persona__primaryText)': {
      display: 'none',
    },
    ':global(.fui-Persona__secondaryText)': {
      display: 'none',
    },
    ':global(.fui-Persona__tertiaryText)': {
      display: 'none',
    },
    ':global(.fui-Persona__quaternaryText)': {
      display: 'none',
    },
  },
  navLink: {
    textDecoration: 'none',
    color: tokens.colorNeutralForeground2,
    fontWeight: tokens.fontWeightSemibold,
    ...shorthands.padding('0.25rem', '0.5rem'),
    borderRadius: tokens.borderRadiusMedium,
    transitionProperty: 'background, color',
    transitionDuration: tokens.durationFaster,
    ':hover': {
      color: tokens.colorNeutralForeground1,
      backgroundColor: tokens.colorNeutralBackground3,
    },
    ':focus-visible': {
      outlineStyle: 'solid',
      outlineWidth: '2px',
      outlineColor: tokens.colorStrokeFocus2,
    },
  },
  navLinkActive: {
    color: tokens.colorBrandForegroundLink,
    backgroundColor: tokens.colorBrandBackground2,
    ':hover': {
      color: tokens.colorBrandForeground1,
    },
  },
  main: {
    minWidth: 0,
    overflow: 'auto',
    ...shorthands.padding('1rem'),
    '@media (max-width: 768px)': {
      ...shorthands.padding('1rem'),
    },
  },
});

export const AppShell = () => (
  <OperationsProvider>
    <ShellContent />
  </OperationsProvider>
);

const ShellContent = () => {
  const styles = useStyles();
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const { user, signOut } = useAuth();
  const navLinks = user
    ? [...AUTH_LINKS, ...ADMIN_LINKS.filter((link) => ['/admin', '/preparer'].includes(link.to) ? user.isAdmin === true : canReadCatalogs(user))]
    : GUEST_LINKS;

  const displayName = (() => {
    if (!user) {
      return '';
    }
    const name = [user.firstName, user.lastName].filter(Boolean).join(' ').trim();
    return name || user.email;
  })();

  const navLinkClassName = ({ isActive }: { isActive: boolean }) =>
    mergeClasses(styles.navLink, isActive && styles.navLinkActive);

  const handleSignOut = (): void => {
    signOut();
    navigate('/login');
  };

  return (
    <div className={styles.root}>
      <header className={styles.header}>
        <div className={styles.headerContent}>
          <Link to="/" className={styles.brandLink} aria-label={applicationName} title={applicationName}>
            <img src="/2jcp.png" alt="" width="112" height="32"
              style={{ background: 'white', padding: 4, borderRadius: 4 }}
              onError={event => { event.currentTarget.hidden = true; }} />
            <Text as="h1" className={styles.brandText}>
              {applicationName}
            </Text>
          </Link>
          <nav aria-label="Primary" className={styles.headerNav}>
            {navLinks.map(({ to, label, end }) => (
              <NavLink key={to} to={to} end={end} className={navLinkClassName}>
                {label}
              </NavLink>
            ))}
          </nav>
          <div className={styles.headerActions}>
            <GlobalSearch />
            <OperationsButton />
            <ThemeToggle />
            {user ? (
              <>
                <Link
                  to="/account"
                  className={styles.personaLink}
                  aria-label="View account"
                  title={displayName}
                >
                  <Persona
                    className={styles.personaCompact}
                    avatar={{ name: displayName, color: 'colorful' }}
                    size="large"
                    textPosition="after"
                  />
                </Link>
                <Button
                  appearance="subtle"
                  onClick={handleSignOut}
                  icon={<SignOut20Regular />}
                  aria-label="Sign out"
                  title="Sign out"
                />
              </>
            ) : null}
          </div>
        </div>
      </header>
      <main id="app-root" className={styles.main} role="main" tabIndex={-1}>
        <Suspense fallback={<Spinner label="Loading page..." />}>
          <Outlet />
          {user && !/^\/(projects|materials)\/[^/]+/.test(pathname) &&
            !/^\/materials\/?$/.test(pathname) &&
            <AssistantPanel key={pathname} page={pathname} />}
        </Suspense>
      </main>
    </div>
  );
};
