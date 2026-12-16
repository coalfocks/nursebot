import { ReactNode, useCallback, useState } from 'react';
import { Navigate, useNavigate } from 'react-router-dom';
import AdminSidebar from './AdminSidebar';
import AdminHeader from './AdminHeader';
import { useAuthStore } from '../../stores/authStore';
import { hasAdminAccess } from '../../lib/roles';

interface AdminLayoutProps {
  children: ReactNode;
  pageTitle?: string;
  chartWorkspace?: boolean;
}

export default function AdminLayout({ children, pageTitle, chartWorkspace = false }: AdminLayoutProps) {
  const [menuOpen, setMenuOpen] = useState(false);
  const navigate = useNavigate();
  const { profile, user, signOut } = useAuthStore();

  const handleSignOut = useCallback(async () => {
    try {
      await signOut();
      navigate('/login');
    } catch (error) {
      console.error('Failed to sign out', error);
    }
  }, [signOut, navigate]);

  if (!profile || !hasAdminAccess(profile)) {
    return <Navigate to="/dashboard" replace />;
  }

  const roleLabel = profile?.role
    ? profile.role.replace(/_/g, ' ').replace(/\b\w/g, (char) => char.toUpperCase())
    : 'Administrator';

  const header = (
    <AdminHeader
      pageTitle={pageTitle}
      fullName={profile.full_name}
      email={user?.email}
      roleLabel={roleLabel}
      onSignOut={handleSignOut}
    />
  );

  if (chartWorkspace || !pageTitle) {
    return (
      <div className={chartWorkspace ? 'admin-chart-shell flex min-h-screen bg-slate-50' : 'flex min-h-screen bg-slate-50'}>
        <AdminSidebar />
        <div className="flex flex-1 flex-col">
          {header}
          <main className="flex-1 overflow-y-auto bg-slate-50">{children}</main>
        </div>
      </div>
    );
  }

  return (
    <div className="flex min-h-screen flex-col bg-slate-50 lg:grid lg:grid-cols-[auto_minmax(0,1fr)] lg:grid-rows-[auto_1fr] print:block">
      <div className="flex min-w-0 items-center bg-white lg:col-start-2">
        <button type="button" aria-expanded={menuOpen} aria-controls="report-menu"
          onClick={() => setMenuOpen(value => !value)}
          className="ml-2 rounded-lg border border-slate-200 px-2 py-2 text-sm font-semibold text-slate-700 lg:hidden print:hidden">
          {menuOpen ? 'Close' : 'Menu'}
        </button>
        {header}
      </div>
      <div id="report-menu" className={`lg:col-start-1 lg:row-start-1 lg:row-span-2 lg:block print:hidden
        max-lg:[&>aside]:h-auto max-lg:[&_ul]:grid max-lg:[&_ul]:grid-cols-2 max-lg:[&>aside]:w-full
        ${menuOpen ? 'block' : 'hidden'}`}>
        <AdminSidebar />
      </div>
      <main className="min-w-0 flex-1 lg:col-start-2">{children}</main>
    </div>
  );
}
