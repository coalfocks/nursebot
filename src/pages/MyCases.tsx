import { useState } from 'react';
import { Download, Loader2 } from 'lucide-react';
import { useAuthStore } from '../stores/authStore';
import { supabase } from '../lib/supabase';
import Navbar from '../components/Navbar';
import { LearnerRooms } from './LearnerRooms';
import { useLearnerRooms } from '../hooks/useLearnerRooms';

export default function MyCases() {
  const { user } = useAuthStore();
  return <CaseList key={user?.id} owner={user?.id} />;
}

function CaseList({ owner }: { owner?: string }) {
  const rooms = useLearnerRooms(owner, true);
  const [completed, setCompleted] = useState(false);
  const [isExportingFeedback, setIsExportingFeedback] = useState(false);
  const canExport = completed && rooms.rows?.some(row => row.status === 'completed');

  const handleAggregateFeedbackExport = async () => {
    setIsExportingFeedback(true);

    try {
      const { data, error } = await supabase.functions.invoke('student-feedback-export');

      if (error) throw error;

      const html =
        typeof data === 'string'
          ? data
          : data && typeof data === 'object' && 'html' in data && typeof data.html === 'string'
            ? data.html
            : null;

      if (!html) {
        throw new Error('Export returned an invalid response.');
      }

      const blob = new Blob([html], { type: 'text/html' });
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = 'aggregate-feedback.html';
      anchor.click();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Failed to export aggregate feedback.';
      console.error('Error exporting aggregate feedback:', error);
      alert(message);
    } finally {
      setIsExportingFeedback(false);
    }
  };
  return <div className="min-h-screen bg-gray-100">
    <Navbar />
    <main className="mx-auto w-full max-w-5xl p-6">
      <div className="mb-5 flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl font-bold text-gray-900">My Patients</h1>
        {canExport && <button type="button" disabled={isExportingFeedback} onClick={handleAggregateFeedbackExport}
          className="flex items-center gap-2 rounded-md border border-gray-300 bg-white px-3 py-2 text-sm font-medium text-gray-700 hover:bg-gray-50 disabled:opacity-50">
          {isExportingFeedback ? <Loader2 className="h-4 w-4 animate-spin" /> : <Download className="h-4 w-4" />}
          {isExportingFeedback ? 'Downloading…' : 'Download Feedback'}
        </button>}
      </div>
      <div role="group" aria-label="Case status" className="mb-5 flex flex-wrap gap-2">
        {[false, true].map(done => {
          const count = rooms.rows?.filter(row => (row.status === 'completed') === done).length;
          return <button type="button" key={String(done)} aria-pressed={completed === done} onClick={() => setCompleted(done)}
            className={`rounded-md px-4 py-2 text-sm font-medium ${completed === done ? 'bg-blue-700 text-white' : 'border bg-white text-slate-700 hover:bg-slate-50'}`}>
            {done ? 'Completed' : 'Active'}{count != null && ' (' + count + ')'}
          </button>;
        })}
      </div>
      <LearnerRooms {...rooms} completed={completed} />
    </main>
  </div>;
}
