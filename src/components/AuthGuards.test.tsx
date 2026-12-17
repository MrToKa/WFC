import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { RequireAdmin, RequireAuth, RequireCatalogAccess } from './AuthGuards';
import { Login } from '@/pages/Login';
import { Register } from '@/pages/Register';

const auth = vi.hoisted(() => ({
  user: null as null | { role: string; isAdmin: boolean },
  signIn: vi.fn(),
  signUp: vi.fn(),
  sessionEnded: false,
}));
vi.mock('@/context/AuthContext', () => ({ useAuth: () => auth }));

function Destination() {
  const { state } = useLocation();
  return <p>{state?.denied ? 'Access denied' : state?.from}</p>;
}

describe('System access', () => {
  beforeEach(() => {
    auth.user = null;
    auth.sessionEnded = false;
    vi.clearAllMocks();
  });

  it.each([RequireAuth, RequireCatalogAccess, RequireAdmin])('preserves the full address on sign-in', Guard => {
    render(<MemoryRouter initialEntries={['/item?tab=trays#row']}>
      <Routes>
        <Route path="/item" element={<Guard><p>Restricted page</p></Guard>} />
        <Route path="/login" element={<Destination />} />
      </Routes>
    </MemoryRouter>);
    expect(screen.getByText('/item?tab=trays#row')).toBeInTheDocument();
    expect(screen.queryByText('Restricted page')).toBeNull();
  });

  it.each([RequireAdmin, RequireCatalogAccess])('explains unavailable tools without rendering their contents', Guard => {
    auth.user = { role: 'basic', isAdmin: false };
    render(<MemoryRouter initialEntries={['/item']}>
      <Routes>
        <Route path="/item" element={<Guard><p>Restricted page</p></Guard>} />
        <Route path="/account" element={<Destination />} />
      </Routes>
    </MemoryRouter>);
    expect(screen.getByText('Access denied')).toBeInTheDocument();
    expect(screen.queryByText('Restricted page')).toBeNull();
  });

  it('distinguishes an ended session from a new visit', () => {
    auth.sessionEnded = true;
    render(<MemoryRouter><Login /></MemoryRouter>);
    expect(screen.getByRole('alert')).toHaveTextContent('Your session has ended');
  });

  it.each([Login, Register])('focuses the first invalid field without a request', Page => {
    render(<MemoryRouter><Page /></MemoryRouter>);
    const input = screen.getByRole('textbox', { name: 'Email' });
    fireEvent.submit(input.closest('form')!);
    expect(input).toHaveFocus();
    expect(auth.signIn).not.toHaveBeenCalled();
    expect(auth.signUp).not.toHaveBeenCalled();
  });
});
