import { FluentProvider, webLightTheme } from '@fluentui/react-components';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { editConnection, readConnections } from '@/api/equipmentCables';
import type { Connections } from '../../../shared/equipmentCables';
import { EndLink, Endpoint, Related, useConnections } from './Endpoints';

vi.mock('@/api/equipmentCables', () => ({ readConnections: vi.fn(), editConnection: vi.fn() }));
const panel = {
  id: 'p1',
  number: 1,
  category: 'panels' as const,
  tag: 'P',
  orderNo: '01',
  basis: 'Tag',
};
const instrument = {
  id: 'i1',
  number: 2,
  category: 'instruments' as const,
  tag: 'T',
  orderNo: '02',
  basis: 'Tag',
};
const connection: Connections = {
  id: 'c1',
  From: { text: 'P', kind: 'Direct', candidates: [panel], token: 'a', basis: '1' },
  To: {
    text: 'T',
    kind: 'Shared tag',
    candidates: [instrument, { ...instrument, id: 'i2', number: 3, orderNo: '03' }],
    token: 'b',
    basis: '2',
  },
  related: [{ ...panel, reason: 'via JB' }],
};
function Harness({ edit }: { edit: boolean }) {
  const links = useConnections(
    ['c1', 'c2'].map((id) => ({ id, projectId: 'project', fromLocation: 'P', toLocation: 'T' })),
  );
  const c = links.map?.get('c1');
  if (!c) return null;
  return (
    <FluentProvider theme={webLightTheme}>
      <EndLink project="project" text="P" match={c.From} />
      <Endpoint project="project" connection={c} end="To" edit={edit} refresh={links.refresh} />
      <Related project="project" connection={c} />
    </FluentProvider>
  );
}
it('loads both ends in a batch and confirms only the selected destination', async () => {
  vi.mocked(readConnections).mockResolvedValue([connection]);
  const view = render(<Harness edit={false} />);
  expect(await screen.findByRole('link', { name: 'P' })).toHaveAttribute(
    'href',
    '/projects/project/equipment/p1',
  );
  expect(screen.getAllByRole('link', { name: /Open equipment/ })).toHaveLength(2);
  expect(screen.getByText(/via JB/)).toBeInTheDocument();
  expect(screen.queryByRole('button')).not.toBeInTheDocument();
  expect(readConnections).toHaveBeenCalledWith('project', ['c1', 'c2'], expect.any(AbortSignal));
  view.rerender(<Harness edit />);
  expect(readConnections).toHaveBeenCalledTimes(1);
  vi.mocked(readConnections).mockResolvedValue([
    { ...connection, To: { ...connection.To, kind: 'Confirmed', confirmed: instrument } },
  ]);
  fireEvent.click(screen.getByRole('button', { name: 'Confirm To · #2' }));
  await waitFor(() => expect(screen.getByText('Confirmed')).toBeInTheDocument());
  expect(editConnection).toHaveBeenCalledWith('project', {
    kind: 'confirm',
    cableId: 'c1',
    itemId: 'i1',
    end: 'To',
    remove: false,
    token: 'b',
  });
  expect(screen.getByRole('link', { name: /Open equipment/ })).toHaveAttribute(
    'href',
    '/projects/project/equipment/i1',
  );
});
