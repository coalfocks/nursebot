import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import AdminSidebar from './AdminSidebar';

const h = vi.hoisted(() => ({ role: 'super_admin' }));
vi.mock('../../stores/authStore', () => ({ useAuthStore: () => ({ profile: { id: 'u', role: h.role } }) }));
afterEach(cleanup);

describe('AdminSidebar Feedback Prompts item', () => {
  it('is shown to a Super Admin and links to the prompts page', () => {
    h.role = 'super_admin';
    render(<MemoryRouter><AdminSidebar /></MemoryRouter>);
    expect(screen.getByRole('link', { name: /Feedback Prompts/ })).toHaveAttribute('href', '/superadmin/feedback-prompts');
  });
  it('is not shown to a school admin', () => {
    h.role = 'school_admin';
    render(<MemoryRouter><AdminSidebar /></MemoryRouter>);
    expect(screen.queryByRole('link', { name: /Feedback Prompts/ })).toBeNull();
    expect(screen.getByRole('link', { name: /Analytics/ })).toBeInTheDocument();
  });
});
