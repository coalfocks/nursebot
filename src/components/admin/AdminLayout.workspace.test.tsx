import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import AdminLayout from './AdminLayout';

const session = vi.hoisted(() => ({
  profile: { role: 'school_admin', full_name: 'Synthetic faculty' },
  user: { id: 'demo-faculty' }, signOut: vi.fn(),
}));
vi.mock('../../stores/authStore', () => ({ useAuthStore: () => session }));

describe('analytics and chart navigation', () => {
  it.each(['school_admin', 'super_admin'])('keeps both layouts accessible to %s', role => {
    session.profile.role = role;
    const tree = (options: { pageTitle?: string; chartWorkspace?: boolean }) => (
      <MemoryRouter>
        <AdminLayout {...options}><p>Selected screen</p></AdminLayout>
      </MemoryRouter>
    );
    const { container, rerender } = render(tree({ chartWorkspace: true }));
    expect(container.querySelector('.admin-chart-shell main')).toHaveTextContent('Selected screen');
    expect(screen.queryByRole('button', { name: 'Menu' })).toBeNull();
    rerender(tree({ pageTitle: 'Analytics & review' }));
    expect(container.querySelector('.admin-chart-shell')).toBeNull();
    expect(screen.getByRole('heading', { name: 'Analytics & review' })).toBeInTheDocument();
    const menu = screen.getByRole('button', { name: 'Menu' });
    expect(menu).toHaveAttribute('aria-expanded', 'false');
    fireEvent.click(menu);
    expect(menu).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByRole('link', { name: 'Analytics' })).toHaveAttribute('href', '/admin/analytics');
    expect(Boolean(screen.queryByRole('link', { name: 'Admin Users' }))).toBe(role === 'super_admin');
    fireEvent.click(menu);
    rerender(tree({}));
    expect(screen.getByRole('heading', { name: 'Admin Dashboard' })).toBeInTheDocument();
    expect(container.querySelector('#report-menu,.admin-chart-shell')).toBeNull();
  });
});
