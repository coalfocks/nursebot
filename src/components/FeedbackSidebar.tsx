import { useState } from 'react';
import {
  Award,
  MessageSquare,
  Brain,
  Target,
  Lightbulb,
  Loader2,
  ChevronDown,
  ChevronUp,
  Printer,
} from 'lucide-react';
import type { Database, Json } from '../lib/database.types';
import { DENIED_RETRY_MESSAGE, DENIED_RETRY_TITLE, UNGRADED_TITLE, ungradedExplanation } from '../lib/feedbackDisplay';

type Assignment = Database['public']['Tables']['student_room_assignments']['Row'] & {
  room?: Database['public']['Tables']['rooms']['Row'];
};

interface FeedbackSidebarProps {
  assignment: Assignment;
  onRetryFeedback?: () => void;
  retryingFeedback?: boolean;
  /** The server refused this learner's last retry (403) and the saved row is still the one it refused. */
  retryDenied?: boolean;
}

type BreakdownItem = {
  score: number | null;
  feedback: string | null;
};

type EfficiencyBreakdownItem = BreakdownItem & {
  cau_count?: number | null;
  case_difficulty?: string | null;
};

type CommunicationBreakdown = {
  information_sharing?: BreakdownItem;
  responsive_communication?: BreakdownItem;
  efficiency_deduction?: EfficiencyBreakdownItem;
};

type MdmBreakdown = {
  labs_orders_quality?: BreakdownItem;
  note_thought_process?: BreakdownItem;
  safety_deduction?: BreakdownItem;
};

const isRecord = (value: Json | null): value is Record<string, Json> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const toBreakdownItem = (value: Json | undefined): BreakdownItem | undefined => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return undefined;
  }

  const scoreValue = value.score;
  const feedbackValue = value.feedback;

  return {
    score: typeof scoreValue === 'number' ? scoreValue : null,
    feedback: typeof feedbackValue === 'string' ? feedbackValue : null,
  };
};

const toEfficiencyItem = (value: Json | undefined): EfficiencyBreakdownItem | undefined => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return undefined;
  }

  const base = toBreakdownItem(value);
  const cauValue = value.cau_count;
  const difficultyValue = value.case_difficulty;

  return {
    score: base?.score ?? null,
    feedback: base?.feedback ?? null,
    cau_count: typeof cauValue === 'number' ? cauValue : null,
    case_difficulty: typeof difficultyValue === 'string' ? difficultyValue : null,
  };
};

const parseCommunicationBreakdown = (value: Json | null): CommunicationBreakdown | null => {
  if (!isRecord(value)) {
    return null;
  }

  return {
    information_sharing: toBreakdownItem(value.information_sharing),
    responsive_communication: toBreakdownItem(value.responsive_communication),
    efficiency_deduction: toEfficiencyItem(value.efficiency_deduction),
  };
};

const parseMdmBreakdown = (value: Json | null): MdmBreakdown | null => {
  if (!isRecord(value)) {
    return null;
  }

  return {
    labs_orders_quality: toBreakdownItem(value.labs_orders_quality),
    note_thought_process: toBreakdownItem(value.note_thought_process),
    safety_deduction: toBreakdownItem(value.safety_deduction),
  };
};

const formatBedsideRequirement = (value: string | null | undefined) => {
  switch (value) {
    case 'yes':
      return 'Yes';
    case 'no':
      return 'No';
    case 'situational':
      return 'Situational';
    default:
      return null;
  }
};

const scoreDisplay = (score: number | null | undefined) => (score == null ? '--' : String(score));

function BreakdownRow({
  title,
  range,
  item,
  extra,
}: {
  title: string;
  range: string;
  item?: BreakdownItem;
  extra?: { label: string; value: string | number }[];
}) {
  if (!item) return null;

  return (
    <div className="rounded-md border border-gray-200 p-3">
      <div className="flex items-center justify-between gap-2">
        <p className="text-xs font-medium text-gray-700">{title}</p>
        <span className="text-xs font-semibold text-gray-900">
          {scoreDisplay(item.score)} <span className="text-gray-400">{range}</span>
        </span>
      </div>
      {item.feedback && <p className="mt-2 text-xs leading-relaxed text-gray-600">{item.feedback}</p>}
      {extra && extra.length > 0 && (
        <div className="mt-2 flex flex-wrap gap-2">
          {extra.map((entry) => (
            <span
              key={entry.label}
              className="inline-flex items-center rounded-full bg-gray-100 px-2 py-1 text-[11px] text-gray-600"
            >
              {entry.label}: {entry.value}
            </span>
          ))}
        </div>
      )}
    </div>
  );
}

export function FeedbackSidebar({ assignment, onRetryFeedback, retryingFeedback, retryDenied }: FeedbackSidebarProps) {
  const [expandedSection, setExpandedSection] = useState<'communication' | 'mdm' | null>(null);

  // Only show after explicit completion
  if (assignment.status !== 'completed') {
    return null;
  }

  // Show loading state
  if (assignment.feedback_status === 'pending' || assignment.feedback_status === 'processing') {
    return (
      <div className="bg-white shadow rounded-lg p-6">
        <div className="flex items-center justify-center space-x-2">
          <Loader2 className="w-5 h-5 animate-spin text-blue-600" />
          <p className="text-sm text-gray-600">
            {assignment.feedback_status === 'pending'
              ? 'Generating feedback...'
              : 'Processing feedback...'}
          </p>
        </div>
        {onRetryFeedback && (
          <button type="button" onClick={onRetryFeedback} disabled={retryingFeedback} className="mt-4 w-full rounded-md border border-blue-300 px-3 py-2 text-sm font-medium text-blue-700 hover:bg-blue-50 disabled:opacity-50 print:hidden">
            {retryingFeedback ? 'Retrying feedback…' : 'Retry feedback generation'}
          </button>
        )}
      </div>
    );
  }

  // Check if we have actual feedback data (even if status is failed)
  // Prioritize actual data over status - if feedback exists, show it
  const hasFeedbackData = assignment.communication_score != null || assignment.mdm_score != null;

  // A finished run can be deliberately unscored (no first page, or no learner actions
  // after it). Say so instead of showing nothing or a generation error.
  const unscoredExplanation = ungradedExplanation(assignment as { technical_incomplete?: boolean | null; feedback_debrief?: unknown });
  if (!hasFeedbackData && assignment.feedback_status === 'completed' && unscoredExplanation) {
    return (
      <div className="bg-white shadow rounded-lg p-6 space-y-3" data-feedback-state="ungraded">
        <h2 className="text-lg font-semibold text-gray-900">{UNGRADED_TITLE}</h2>
        <p className="text-sm text-gray-600">{unscoredExplanation}</p>
        <button
          type="button"
          onClick={() => { window.location.href = `/assignment/${assignment.id}/feedback`; }}
          className="w-full rounded-md border border-blue-300 px-3 py-2 text-sm font-medium text-blue-700 hover:bg-blue-50 print:hidden"
        >
          View full review
        </button>
      </div>
    );
  }

  // If we have feedback data, show it (even if status says failed)
  if (!hasFeedbackData) {
    // No feedback data yet - show error if failed
    if (assignment.feedback_status === 'failed') {
      return (
        <div className="bg-white shadow rounded-lg p-6" data-feedback-state={retryDenied ? 'retry-denied' : 'failed'}>
          <div className="text-center">
            {retryDenied ? (
              <div role="alert" className="space-y-1 text-left">
                <p className="text-sm font-semibold text-red-700">{DENIED_RETRY_TITLE}</p>
                <p className="text-sm text-gray-700">{DENIED_RETRY_MESSAGE}</p>
              </div>
            ) : (
              <p className="text-sm text-red-600">Something went wrong generating feedback</p>
            )}
            {onRetryFeedback && (
              <button type="button" onClick={onRetryFeedback} disabled={retryingFeedback} className="mt-4 w-full rounded-md border border-blue-300 px-3 py-2 text-sm font-medium text-blue-700 hover:bg-blue-50 disabled:opacity-50 print:hidden">
                {retryingFeedback ? 'Retrying feedback…' : 'Retry feedback generation'}
              </button>
            )}
          </div>
        </div>
      );
    }
    // A completed review without component scores (e.g. a legacy grade-only row) still gets the single review entry
    // point below; the case page no longer has a second banner button that used to cover this.
    if (assignment.feedback_status !== 'completed') return null;
  }

  // The detailed v2 debrief is a dedicated page. Do not render the retired
  // overall-grade/efficiency-deduction contract in the completed-case sidebar.
  return (
    <div className="bg-white shadow rounded-lg p-6 space-y-3" data-feedback-state="graded">
      <div className="flex items-center gap-2">
        <Award className="h-5 w-5 text-blue-600" />
        <h2 className="text-lg font-semibold text-gray-900">Feedback ready</h2>
      </div>
      <p className="text-sm text-gray-600">Review your evidence-linked formative debrief and separate safety result.</p>
      <button
        type="button"
        onClick={() => { window.location.href = `/assignment/${assignment.id}/feedback`; }}
        className="w-full rounded-md bg-blue-700 px-3 py-2 text-sm font-medium text-white hover:bg-blue-800 print:hidden"
      >
        Review your feedback
      </button>
    </div>
  );

  const commScore = assignment.communication_score;
  const mdmScore = assignment.mdm_score;
  const communicationBreakdown = parseCommunicationBreakdown(assignment.communication_breakdown);
  const mdmBreakdown = parseMdmBreakdown(assignment.mdm_breakdown);

  const getScoreColor = (score: number) => {
    if (score >= 4.5) return 'text-green-600 bg-green-50 border-green-200';
    if (score >= 3.5) return 'text-blue-600 bg-blue-50 border-blue-200';
    if (score >= 2.5) return 'text-yellow-600 bg-yellow-50 border-yellow-200';
    return 'text-red-600 bg-red-50 border-red-200';
  };

  return (
    <div className="bg-white shadow rounded-lg p-6 space-y-5">
      <div className="flex items-center justify-between gap-2 border-b pb-3">
        <div className="flex items-center gap-2">
          <Award className="h-5 w-5 text-amber-500" />
          <h2 className="text-lg font-semibold text-gray-900">Review your feedback</h2>
        </div>
        <button
          type="button"
          onClick={() => window.print()}
          className="inline-flex items-center gap-1 rounded-md border border-gray-200 px-2 py-1 text-xs font-medium text-gray-600 hover:bg-gray-50 print:hidden"
        >
          <Printer className="h-3.5 w-3.5" />
          Print
        </button>
      </div>

      <p className="text-xs text-gray-500">
        Formative feedback from this simulation—not an ACGME Milestone, EPA entrustment decision, or validated competence determination.
      </p>

      {/* Score Circles */}
      <div className="grid grid-cols-2 gap-3">
        {/* Communication Score */}
        <div className="text-center">
          {commScore != null ? (
            <div
              className={`w-14 h-14 mx-auto rounded-full border-2 flex items-center justify-center font-bold text-lg ${getScoreColor(commScore)}`}
            >
              {commScore.toFixed(1)}
            </div>
          ) : (
            <div className="w-14 h-14 mx-auto rounded-full border-2 border-gray-200 bg-gray-50 flex items-center justify-center font-bold text-lg text-gray-400">
              --
            </div>
          )}
          <div className="flex items-center justify-center gap-1 mt-2">
            <MessageSquare className="w-3 h-3 text-gray-400" />
            <p className="text-xs font-medium text-gray-600">Comm</p>
          </div>
        </div>

        {/* MDM Score */}
        <div className="text-center">
          {mdmScore != null ? (
            <div
              className={`w-14 h-14 mx-auto rounded-full border-2 flex items-center justify-center font-bold text-lg ${getScoreColor(mdmScore)}`}
            >
              {mdmScore.toFixed(1)}
            </div>
          ) : (
            <div className="w-14 h-14 mx-auto rounded-full border-2 border-gray-200 bg-gray-50 flex items-center justify-center font-bold text-lg text-gray-400">
              --
            </div>
          )}
          <div className="flex items-center justify-center gap-1 mt-2">
            <Brain className="w-3 h-3 text-gray-400" />
            <p className="text-xs font-medium text-gray-600">MDM</p>
          </div>
        </div>
      </div>

      {/* Detailed Breakdown */}
      {communicationBreakdown && (
        <div className="border-t pt-4">
          <button
            type="button"
            onClick={() =>
              setExpandedSection(expandedSection === 'communication' ? null : 'communication')
            }
            className="w-full flex items-center justify-between"
          >
            <div className="flex items-center gap-2">
              <MessageSquare className="w-4 h-4 text-blue-500" />
              <h3 className="text-sm font-medium text-gray-700">Communication Breakdown</h3>
            </div>
            {expandedSection === 'communication' ? (
              <ChevronUp className="w-4 h-4 text-gray-400" />
            ) : (
              <ChevronDown className="w-4 h-4 text-gray-400" />
            )}
          </button>
          {expandedSection === 'communication' && (
            <div className="mt-3 space-y-2">
              <BreakdownRow
                title="Information Sharing"
                range="(0-2)"
                item={communicationBreakdown.information_sharing}
              />
              <BreakdownRow
                title="Responsive Communication"
                range="(0-3)"
                item={communicationBreakdown.responsive_communication}
              />
              <BreakdownRow
                title="Efficiency Deduction"
                range="(-2 to 0)"
                item={communicationBreakdown.efficiency_deduction}
                extra={[
                  communicationBreakdown.efficiency_deduction?.cau_count != null
                    ? {
                        label: 'CAU count',
                        value: communicationBreakdown.efficiency_deduction.cau_count,
                      }
                    : null,
                  communicationBreakdown.efficiency_deduction?.case_difficulty
                    ? {
                        label: 'Difficulty',
                        value: communicationBreakdown.efficiency_deduction.case_difficulty,
                      }
                    : null,
                ].filter((entry): entry is { label: string; value: string | number } => entry != null)}
              />
            </div>
          )}
        </div>
      )}

      {mdmBreakdown && (
        <div className="border-t pt-4">
          <button
            type="button"
            onClick={() => setExpandedSection(expandedSection === 'mdm' ? null : 'mdm')}
            className="w-full flex items-center justify-between"
          >
            <div className="flex items-center gap-2">
              <Brain className="w-4 h-4 text-indigo-500" />
              <h3 className="text-sm font-medium text-gray-700">MDM Breakdown</h3>
            </div>
            {expandedSection === 'mdm' ? (
              <ChevronUp className="w-4 h-4 text-gray-400" />
            ) : (
              <ChevronDown className="w-4 h-4 text-gray-400" />
            )}
          </button>
          {expandedSection === 'mdm' && (
            <div className="mt-3 space-y-2">
              <BreakdownRow
                title="Labs/Orders Quality"
                range="(0-3)"
                item={mdmBreakdown.labs_orders_quality}
              />
              <BreakdownRow
                title="Note Thought Process"
                range="(0-2)"
                item={mdmBreakdown.note_thought_process}
              />
              <BreakdownRow
                title="Safety Deduction"
                range="(-2 to 0)"
                item={mdmBreakdown.safety_deduction}
              />
            </div>
          )}
        </div>
      )}

      {/* Case Goals */}
      {assignment.room?.case_goals && (
        <div className="border-t pt-4">
          <div className="flex items-center gap-2 mb-2">
            <Target className="w-4 h-4 text-blue-500" />
            <h3 className="text-sm font-medium text-gray-700">Case Goals</h3>
          </div>
          <p className="text-sm text-gray-600 leading-relaxed">
            {assignment.room.case_goals}
          </p>
        </div>
      )}

      {formatBedsideRequirement(assignment.room?.bedside_requirement) && (
        <div className="border-t pt-4">
          <div className="flex items-center gap-2 mb-2">
            <Target className="w-4 h-4 text-emerald-500" />
            <h3 className="text-sm font-medium text-gray-700">Bedside Verdict</h3>
          </div>
          <p className="text-sm text-gray-600 leading-relaxed">
            Going bedside was{' '}
            <span className="font-semibold">
              {formatBedsideRequirement(assignment.room?.bedside_requirement)}
            </span>
            {assignment.room?.bedside_hint ? `: ${assignment.room.bedside_hint}` : '.'}
          </p>
        </div>
      )}

      {/* Learning Objectives / Summary */}
      {assignment.learning_objectives && (
        <div className="border-t pt-4">
          <div className="flex items-center gap-2 mb-2">
            <Lightbulb className="w-4 h-4 text-amber-500" />
            <h3 className="text-sm font-medium text-gray-700">How You Did</h3>
          </div>
          <p className="text-sm text-gray-600 leading-relaxed">
            {assignment.learning_objectives}
          </p>
        </div>
      )}

      {/* Feedback timestamp */}
      {assignment.feedback_generated_at && (
        <div className="text-xs text-gray-400 text-right pt-2 border-t">
          Generated {new Date(assignment.feedback_generated_at).toLocaleDateString()}
        </div>
      )}
    </div>
  );
}
