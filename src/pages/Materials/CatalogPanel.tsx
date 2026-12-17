import { useState, type ReactNode } from 'react';
import {
  Button,
  DrawerBody,
  DrawerHeader,
  DrawerHeaderTitle,
  OverlayDrawer,
} from '@fluentui/react-components';
import './Catalog.css';

export function CatalogPanel({
  title,
  action = 'Quick view',
  children,
}: {
  title: string;
  action?: string;
  children: ReactNode | ((close: () => void) => ReactNode);
}) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button size="small" onClick={() => setOpen(true)} aria-haspopup="dialog">
        {action}
      </Button>
      {open && (
        <OverlayDrawer
          position="end"
          open
          onOpenChange={(_, data) => setOpen(data.open)}
          aria-label={title}
          style={{ width: 'min(100vw, 400px)', overflowWrap: 'anywhere' }}
        >
          <DrawerHeader>
            <DrawerHeaderTitle action={<Button onClick={() => setOpen(false)}>Close</Button>}>
              {title}
            </DrawerHeaderTitle>
          </DrawerHeader>
          <DrawerBody>
            {typeof children === 'function' ? children(() => setOpen(false)) : children}
          </DrawerBody>
        </OverlayDrawer>
      )}
    </>
  );
}

export function MaterialPreview({
  title,
  fields,
  details,
  detailsLabel = 'Open details',
}: {
  title: string;
  fields: Record<string, ReactNode>;
  details: () => void;
  detailsLabel?: string;
}) {
  return (
    <CatalogPanel title={title}>
      {(close) => (
        <>
          <dl className="catalog-spec">
            {Object.entries(fields).map(([label, value]) => (
              <div key={label}>
                <dt>{label}</dt>
                <dd>{value ?? '—'}</dd>
              </div>
            ))}
          </dl>
          <Button
            appearance="primary"
            onClick={() => {
              close();
              details();
            }}
          >
            {detailsLabel}
          </Button>
        </>
      )}
    </CatalogPanel>
  );
}

export function CatalogDensity({
  value,
  onChange,
}: {
  value: number;
  onChange: (value: number) => void;
}) {
  return (
    <label className="catalog-density">
      Row density
      <select value={value} onChange={(e) => onChange(Number(e.target.value))}>
        <option value={32}>Compact</option>
        <option value={40}>Standard</option>
        <option value={48}>Comfortable</option>
      </select>
    </label>
  );
}
