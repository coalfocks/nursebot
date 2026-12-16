import { Link } from 'react-router-dom';
import { useAuthStore } from '../stores/authStore';
import Navbar from '../components/Navbar';
import { LearnerRooms } from './LearnerRooms';
import { useLearnerRooms } from '../hooks/useLearnerRooms';

export default function StudentDashboard() {
  const { user } = useAuthStore();
  const rooms = useLearnerRooms(user?.id, false);
  return (
    <div className="min-h-screen bg-gray-100">
      <Navbar />
      <div className="mx-auto w-full max-w-5xl p-6">
        <div className="mb-6 flex flex-wrap items-end justify-between gap-3">
          <div>
            <h2 className="text-lg font-semibold text-gray-900">Rooms</h2>
            <p className="mt-1 text-sm text-gray-500">Practice in assigned simulation rooms and review learner tutorials.</p>
          </div>
          <div className="flex flex-wrap items-center gap-3">
            <Link to="/cases?view=completed" className="text-sm font-semibold text-blue-700 hover:underline">Completed cases</Link>
            <Link to="/walkthrough-videos" className="rounded-md border border-blue-200 bg-white px-4 py-2 text-sm font-medium text-blue-700 shadow-sm hover:bg-blue-50">
              Student walkthroughs
            </Link>
          </div>
        </div>
        <LearnerRooms {...rooms} />
      </div>
    </div>
  );
}
