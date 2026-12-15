import '@testing-library/jest-dom/vitest';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';
import AdminSidebar from './AdminSidebar';

// Item 16: in-app navigation to Case Builder is offered to Super Admin only. Synthetic roles.
const auth = vi.hoisted(() => ({ profile: null as Record<string, unknown> | null }));
vi.mock('../../stores/authStore', () => ({ useAuthStore: () => auth }));

const renderAs = (profile: Record<string, unknown>) => {
  auth.profile = profile;
  return render(<MemoryRouter><AdminSidebar collapsed={false} /></MemoryRouter>);
};

describe('admin sidebar Case Builder link', () => {
  it.each([
    ['OWNING school admin', { role: 'school_admin', school_id: 'syn-school-a' }],
    ['other school admin', { role: 'school_admin', school_id: 'syn-school-b' }],
  ])('is hidden for an %s while viewing/assignment links stay', (_label, profile) => {
    renderAs(profile);
    expect(screen.queryByRole('link', { name: /Case Builder/ })).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: /Case Assignments/ })).toHaveAttribute('href', '/admin/assignments');
    expect(screen.getByRole('link', { name: /Rooms/ })).toHaveAttribute('href', '/admin/rooms');
  });

  it('is shown to Super Admin', () => {
    renderAs({ role: 'super_admin', school_id: null });
    expect(screen.getByRole('link', { name: /Case Builder/ })).toHaveAttribute('href', '/admin/case-builder');
  });
});
