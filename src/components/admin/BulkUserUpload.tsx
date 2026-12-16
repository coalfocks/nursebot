import { useLayoutEffect, useRef, useState } from 'react';
import { Upload, X, Check, AlertCircle, Loader2, Download, Search } from 'lucide-react';
import { supabase } from '../../lib/supabase';
import { schoolChoice } from '../../lib/schoolChoice';
import { useSchools } from '../../hooks/useSchools';
import { LEARNER_PROGRAMS, normalizeLearnerProgram, type LearnerProgram } from '../../lib/programTracks';
import { useAuthStore } from '../../stores/authStore';
import { isSuperAdmin, hasAdminAccess } from '../../lib/roles';
import { parseStudentCsv, prepareStudentImport, STUDENT_IMPORT_HEADERS, type StudentImportRow } from '../../lib/studentBulkImport';

interface BulkUserUploadProps {
  onSuccess?: (count: number) => void;
}

interface UploadResult {
  success: boolean;
  email: string;
  error?: string;
  userId?: string;
  skipped?: boolean;
}

interface BulkCreateResponse {
  message: string;
  schoolId: string;
  learnerProgram: string;
  results: UploadResult[];
  summary: {
    total: number;
    success: number;
    skipped: number;
    failed: number;
  };
}

// Supabase returns no progress during an Edge request. Keep requests short enough
// to retry one uncertain portion instead of submitting a whole roster again.
const IMPORT_BATCH_SIZE = 25;

type ImportProgress = {
  file: File;
  schoolId: string;
  learnerProgram: LearnerProgram;
  total: number;
  confirmed: BulkCreateResponse;
};

function mergeImportResults(previous: BulkCreateResponse | null, next: BulkCreateResponse): BulkCreateResponse {
  if (!previous) return next;
  const summary = {
    total: previous.summary.total + next.summary.total,
    success: previous.summary.success + next.summary.success,
    skipped: previous.summary.skipped + next.summary.skipped,
    failed: previous.summary.failed + next.summary.failed,
  };
  return {
    schoolId: next.schoolId, learnerProgram: next.learnerProgram,
    message: `Created ${summary.success} ${summary.success === 1 ? 'user' : 'users'}. ${summary.skipped} skipped. ${summary.failed} failed.`,
    results: [...previous.results, ...next.results],
    summary,
  };
}

function matchesReceipt(receipt: BulkCreateResponse, batch: StudentImportRow[], school: string, program: string) {
  if (receipt.schoolId !== school || receipt.learnerProgram !== program || !Array.isArray(receipt.results)
    || receipt.results.length !== batch.length || receipt.summary?.total !== batch.length) return false;
  let success = 0, skipped = 0, failed = 0;
  for (const [index, row] of receipt.results.entries()) {
    if (typeof row?.email !== 'string' || row.email.toLowerCase() !== batch[index].email.toLowerCase()
      || typeof row.success !== 'boolean' || (row.skipped !== undefined && typeof row.skipped !== 'boolean')
      || (row.skipped && !row.success)) return false;
    if (!row.success) failed++;
    else if (row.skipped) skipped++;
    else success++;
  }
  return success === receipt.summary.success && skipped === receipt.summary.skipped && failed === receipt.summary.failed;
}

export default function BulkUserUpload(props: BulkUserUploadProps) {
  const { user, profile, activeSchoolId } = useAuthStore();
  const scopedSchoolId = isSuperAdmin(profile) ? activeSchoolId : profile?.school_id ?? null;
  if (!user?.id || user.id !== profile?.id || !hasAdminAccess(profile) || (!isSuperAdmin(profile) && !scopedSchoolId)) return null;
  const scope = JSON.stringify([profile?.id, profile?.role, scopedSchoolId]);
  return <ScopedUpload key={scope} scopedSchoolId={scopedSchoolId} {...props} />;
}

function ScopedUpload({ onSuccess, scopedSchoolId }: BulkUserUploadProps & { scopedSchoolId: string | null }) {
  // Let a pending request finish, but never dispatch another batch after navigation.
  const active = useRef(true);
  useLayoutEffect(() => {
    active.current = true;
    return () => { active.current = false; };
  }, []);
  const [isOpen, setIsOpen] = useState(false);
  const [file, setFile] = useState<File | null>(null);
  const [processing, setProcessing] = useState(false);
  const [progress, setProgress] = useState<ImportProgress | null>(null);
  const [results, setResults] = useState<BulkCreateResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [downloading, setDownloading] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const importInFlight = useRef(false);
  const validation = useRef<Promise<StudentImportRow[]> | null>(null);
  const [preview, setPreview] = useState<{count:number; groups:Map<string, number>} | null>(null);
  // School selection state
  const [chosenSchoolId, setChosenSchoolId] = useState<string | null>(null);
  const [schoolSearch, setSchoolSearch] = useState('');
  const [preferredProgram, setLearnerProgram] = useState<LearnerProgram>('medical');

  // Fetch available schools
  const { schools, loading: schoolsLoading, error: schoolError } = useSchools();

  const clearRoster = () => {
    validation.current = null;
    setPreview(null);
    setFile(null);
    setProgress(null);
    setResults(null);
    setError(null);
    if (fileInputRef.current) fileInputRef.current.value = '';
  };

  const closeDialog = () => {
    clearRoster();
    setIsOpen(false);
  };

  const selectedSchool = schoolError || schoolsLoading ? undefined : schools.find(school => school.id === (scopedSchoolId ?? chosenSchoolId));
  const enabledPrograms = selectedSchool?.enabled_programs?.length ? selectedSchool.enabled_programs : ['medical'];
  const learnerProgram = enabledPrograms.includes(preferredProgram) ? preferredProgram : normalizeLearnerProgram(enabledPrograms[0]);
  const uploadProgress = progress?.file === file && progress.schoolId === selectedSchool?.id &&
    progress.learnerProgram === learnerProgram ? progress : null;

  const handleFileChange = (event: React.ChangeEvent<HTMLInputElement>) => {
    const selected = event.target.files?.[0] ?? null;
    validation.current = null;
    setPreview(null);
    setProgress(null);
    setResults(null);
    if (selected && !/\.(csv|xlsx)$/i.test(selected.name)) {
      setFile(null);
      setError('Choose an Excel workbook (.xlsx) or CSV file.');
      event.target.value = '';
      return;
    }
    setFile(selected);
    setError(null);
    if (!selected || !selectedSchool) return;
    // Parse once, locally. One selection cannot replace a newer preview or change the rows on Resume.
    const next = (async () => {
      const rows = selected.name.toLowerCase().endsWith('.xlsx')
        ? await (await import('../../lib/studentBulkWorkbook')).readStudentWorkbook(selected, {
            id: selectedSchool.id, program: learnerProgram,
          })
        : parseStudentCsv(await selected.text());
      return prepareStudentImport(rows, selectedSchool, learnerProgram, schools);
    })();
    validation.current = next;
    void next.then(users => {
      if (!active.current || next !== validation.current) return;
      const groups = new Map<string,number>();
      for (const {specialty} of users) groups.set(specialty, (groups.get(specialty) ?? 0) + 1);
      setPreview({count:users.length, groups});
    }, cause => {
      if (active.current && next === validation.current) setError(cause instanceof Error ? cause.message : 'Check the student file.');
    });
  };

  const handleUpload = async () => {
    const checked = validation.current;
    if (!file || !preview || !checked || importInFlight.current) return;
    if (!selectedSchool) {
      setError('Please select a school before uploading users');
      return;
    }

    importInFlight.current = true;
    setProcessing(true);
    setError(null);
    setResults(null);

    let confirmed = uploadProgress?.confirmed ?? null;
    let total = 0;
    let newStudents = 0;
    let skippedStudents = 0;
    try {
      const users = await checked;
      if (!active.current || checked !== validation.current) return;
      total = users.length;
      for (let start = confirmed?.summary.total ?? 0; start < total; start += IMPORT_BATCH_SIZE) {
        if (!active.current) return;
        const batch = users.slice(start, start + IMPORT_BATCH_SIZE);
        const { data, error } = await supabase.functions.invoke<BulkCreateResponse>('bulk-create-users', {
          body: { users: batch, schoolId: selectedSchool.id, learnerProgram },
        });
        if (!active.current) return;
        if (error) {
          const detail = error.context instanceof Response
            ? await error.context.json().catch(() => null) as { error?: string } | null
            : null;
          throw new Error(detail?.error || error.message || 'Failed to create users.');
        }
        if (!data || !matchesReceipt(data, batch, selectedSchool.id, learnerProgram)) {
          throw new Error('The server did not confirm the selected school, program and each student. Check the roster before retrying.');
        }
        confirmed = mergeImportResults(confirmed, data);
        newStudents += data.summary.success;
        skippedStudents += data.summary.skipped;
        setProgress({ file, schoolId: selectedSchool.id, learnerProgram, total, confirmed });
      }
      setResults(confirmed);
      setProgress(null);

      validation.current = null;
      setPreview(null);
      // Reset file input
      setFile(null);
      if (fileInputRef.current) {
        fileInputRef.current.value = '';
      }
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : 'Failed to process the student file.';
      if (confirmed && total > confirmed.summary.total) {
        setResults(confirmed);
        setError(`${confirmed.summary.total} of ${total} rows confirmed. ${message}`);
      } else {
        setError(message);
      }
    } finally {
      importInFlight.current = false;
      setProcessing(false);
      // A retried batch can be all skips if its first response was lost after commit.
      // Refresh the scoped roster without counting existing accounts as new.
      if (active.current && (newStudents > 0 || skippedStudents > 0)) onSuccess?.(newStudents);
    }
  };

  const downloadTemplate = async (format: 'xlsx' | 'csv') => {
    if (!selectedSchool) return;
    setError(null);
    setDownloading(true);
    try {
      // CSV has no hidden sheet for the campus ID. Use the campus code even in a single-school view.
      const school = format === 'csv' ? selectedSchool.slug : schoolChoice(selectedSchool, schools).template;
      const blob = format === 'xlsx'
        ? await (await import('../../lib/studentBulkWorkbook')).buildStudentWorkbook(school, learnerProgram, selectedSchool.id)
        : new Blob([
            STUDENT_IMPORT_HEADERS.join(','),
            '\r\n"',
            school.replace(/"/g, '""'),
            `",,,,,${learnerProgram}\r\n`,
          ], { type: 'text/csv' });
      if (!active.current) return;
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = `students-template.${format}`;
      link.click();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch {
      setError('Could not create the template. Please retry.');
    } finally {
      setDownloading(false);
    }
  };

  // Filter schools based on search
  const filteredSchools = schools.filter(school =>
    [schoolChoice(school, schools).label, school.name, school.slug].some(
      value => value?.toLowerCase().includes(schoolSearch.trim().toLowerCase()),
    )
  );

  if (!isOpen) {
    return (
      <button
        type="button"
        onClick={() => setIsOpen(true)}
        className="rounded-md bg-blue-600 px-3 py-2 text-sm font-medium text-white shadow-sm hover:bg-blue-700"
      >
        Bulk Upload Users
      </button>
    );
  }

  return (
    <div className="fixed inset-0 z-50 overflow-y-auto bg-slate-900/40">
      <div className="flex min-h-screen items-center justify-center p-4">
        <div role="dialog" aria-modal="true" aria-labelledby="bulk-upload-heading" className="relative w-full max-w-2xl rounded-lg bg-white shadow-xl">
          {/* Header */}
          <div className="flex items-center justify-between border-b border-gray-200 px-6 py-4">
            <div>
              <h2 id="bulk-upload-heading" className="text-lg font-semibold text-gray-900">Bulk Upload Users</h2>
              <p className="text-sm text-gray-500">Upload an Excel workbook or CSV to create multiple students.</p>
            </div>
            <button
              type="button"
              aria-label="Close upload"
              onClick={closeDialog}
              className="rounded-md p-2 text-gray-400 hover:bg-gray-100 hover:text-gray-500"
              disabled={processing || downloading}
            >
              <X className="h-5 w-5" />
            </button>
          </div>

          {/* Content */}
          <div className="px-6 py-4 space-y-4">
            {/* School Selection */}
            <div>
              <label className="block text-sm font-medium text-gray-700">School <span className="text-red-500">*</span></label>
              {schoolError && <p role="alert" className="text-sm text-red-700">School list unavailable. Refresh the page before importing.</p>}
              {!scopedSchoolId && <div className="mt-1 relative">
                {schoolsLoading ? (
                  <Loader2 className="absolute left-3 top-1/2 h-4 w-4 text-gray-400 animate-spin" />
                ) : (
                  <Search className="absolute left-3 top-1/2 h-4 w-4 text-gray-400 pointer-events-none" />
                )}
                <input
                  type="text"
                  aria-label="Search schools"
                  placeholder="Search schools..."
                  value={schoolSearch}
                  onChange={(e) => setSchoolSearch(e.target.value)}
                  disabled={processing || schoolsLoading || Boolean(scopedSchoolId)}
                  className="block w-full rounded-md border border-gray-300 pl-10 px-3 py-2 text-sm focus:border-blue-500 focus:outline-none focus:ring-1 focus:ring-blue-500 disabled:bg-gray-100"
                />
              </div>}
              {scopedSchoolId && !selectedSchool && (
                <p className="mt-1 text-xs text-gray-500">
                  {schoolsLoading ? 'Loading school…' : 'School unavailable. Refresh before importing.'}
                </p>
              )}
              {!scopedSchoolId && filteredSchools.length > 0 && (
                <div className="mt-2 max-h-48 overflow-y-auto border border-gray-200 rounded-md">
                  {filteredSchools.map(school => (
                    <button
                      key={school.id}
                      type="button"
                      disabled={processing || downloading}
                      onClick={() => {
                        if (school.id !== selectedSchool?.id) clearRoster();
                        setChosenSchoolId(school.id);
                        setSchoolSearch('');
                      }}
                      className={`w-full text-left px-4 py-2 text-sm hover:bg-gray-50 ${
                        selectedSchool?.id === school.id ? 'bg-blue-50 text-blue-900' : 'text-gray-900'
                      }`}
                    >
                      <div className="font-medium">{schoolChoice(school, schools).label}</div>
                      {school.timezone && (
                        <div className="text-xs text-gray-500">{school.timezone}</div>
                      )}
                    </button>
                  ))}
                </div>
              )}
              {selectedSchool && (
                <div className="mt-2 flex items-center gap-2 text-sm text-green-700">
                  <Check className="h-4 w-4" />
                  <span>Selected: {schoolChoice(selectedSchool, schools).label}</span>
                  {!scopedSchoolId && (
                    <button
                      type="button"
                      disabled={processing || downloading}
                      onClick={() => { clearRoster(); setChosenSchoolId(null); }}
                      className="ml-2 text-xs text-red-600 hover:text-red-800"
                    >
                      Clear
                    </button>
                  )}
                </div>
              )}
            </div>

            {/* Template Download */}
            <div>
              <label htmlFor="bulkLearnerProgram" className="block text-sm font-medium text-gray-700">Learner program</label>
              <select
                id="bulkLearnerProgram"
                value={learnerProgram}
                disabled={processing || downloading}
                onChange={(e) => { clearRoster(); setLearnerProgram(e.target.value as LearnerProgram); }}
                className="mt-1 block w-full rounded-md border-gray-300 shadow-sm focus:border-blue-500 focus:ring-blue-500 sm:text-sm"
              >
                {LEARNER_PROGRAMS.filter((program) => enabledPrograms.includes(program.value)).map((program) => (
                  <option key={program.value} value={program.value}>{program.label}</option>
                ))}
              </select>
              <p className="mt-1 text-xs text-gray-500">This program applies to every student in the file.</p>
            </div>

            <div className="rounded-md bg-blue-50 p-4">
              <div className="flex items-start gap-3">
                <div className="flex-shrink-0">
                  <Download className="h-5 w-5 text-blue-600" />
                </div>
                <div className="flex-1">
                  <h3 className="text-sm font-medium text-blue-900">Student template</h3>
                  <p className="mt-1 text-xs text-blue-700">
                    Excel fills in the school and program and offers a specialty dropdown for 1,000 rows.
                    CSV uses the school code. Enter each student’s name, email, temporary password and specialty.
                    Check the counts before creating accounts.
                  </p>
                  <div className="mt-2 flex flex-wrap gap-2">
                    <button
                      type="button"
                      disabled={!selectedSchool || downloading || processing}
                      onClick={() => void downloadTemplate('xlsx')}
                      className="rounded-md bg-blue-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-blue-700 disabled:opacity-50"
                    >
                      Download Excel template
                    </button>
                    <button
                      type="button"
                      disabled={!selectedSchool || downloading || processing}
                      onClick={() => void downloadTemplate('csv')}
                      className="rounded-md border border-blue-400 px-3 py-1.5 text-xs font-medium text-blue-800 hover:bg-blue-100 disabled:opacity-50"
                    >
                      Download CSV template
                    </button>
                  </div>
                </div>
              </div>
            </div>

            {/* File Upload */}
            <div>
              <label htmlFor="bulk-student-file" className="block text-sm font-medium text-gray-700">Select student file</label>
              <div className="mt-1">
                <input
                  id="bulk-student-file"
                  ref={fileInputRef}
                  type="file"
                  accept=".csv,.xlsx"
                  disabled={!selectedSchool || processing || downloading}
                  onChange={handleFileChange}
                  className="block w-full rounded-md border border-gray-300 px-3 py-2 text-sm focus:border-blue-500 focus:outline-none focus:ring-1 focus:ring-blue-500"
                />
              </div>
              {file && (
                <div className="mt-2 flex items-center gap-2 text-sm text-gray-600">
                  {preview && <Check aria-hidden="true" className="h-4 w-4 shrink-0 text-green-500" />}
                  <span className="min-w-0 break-all">{file.name}</span>
                </div>
              )}
            </div>

            {file && !preview && !error && (
              <p role="status" className="text-sm text-gray-600">Checking student file…</p>
            )}

            {preview && !progress && !processing && !error && (
              <div aria-live="polite" className="rounded-md border border-emerald-200 bg-emerald-50 p-3 text-sm text-emerald-950">
                <strong>{preview.count} {preview.count === 1 ? 'student' : 'students'} ready</strong>
                <div className="mt-1 flex flex-wrap gap-2">
                  {[...preview.groups.entries()].map(([label,count]) =>
                    <span className="rounded bg-white px-2 py-1 text-xs" key={label}>{label} · {count}</span>)}
                </div>
              </div>
            )}
            {/* Error Message */}
            {error && (
              <div role="alert" className="rounded-md border border-red-200 bg-red-50 p-4">
                <div className="flex items-start gap-2">
                  <AlertCircle className="h-5 w-5 text-red-600 flex-shrink-0" />
                  <div className="text-sm text-red-700">{error}</div>
                </div>
              </div>
            )}

            {/* Results */}
            {results && (
              <div
                className={`rounded-md border p-4 ${
                  results.summary.failed === 0
                    ? 'border-green-200 bg-green-50'
                    : 'border-amber-200 bg-amber-50'
                }`}
              >
                <div className="flex items-start gap-2">
                  {results.summary.failed === 0 ? (
                    <Check className="h-5 w-5 text-green-600 flex-shrink-0" />
                  ) : (
                    <AlertCircle className="h-5 w-5 text-amber-600 flex-shrink-0" />
                  )}
                  <div className="flex-1">
                    <p
                      className={`text-sm font-medium ${
                        results.summary.failed === 0 ? 'text-green-900' : 'text-amber-900'
                      }`}
                    >
                      {results.message}
                    </p>

                    {/* Summary Report */}
                    <div className="mt-3 rounded-md border border-gray-200 bg-white p-3">
                      <p className="text-xs font-semibold text-gray-900 mb-2">Summary Report:</p>
                      <div className="grid grid-cols-2 gap-2 text-xs">
                        <div className="flex items-center gap-2">
                          <div className="h-2 w-2 rounded-full bg-green-500" />
                          <span className="text-gray-700">Created: <strong>{results.summary.success}</strong></span>
                        </div>
                        <div className="flex items-center gap-2">
                          <div className="h-2 w-2 rounded-full bg-blue-500" />
                          <span className="text-gray-700">Skipped: <strong>{results.summary.skipped}</strong></span>
                        </div>
                        <div className="flex items-center gap-2">
                          <div className="h-2 w-2 rounded-full bg-red-500" />
                          <span className="text-gray-700">Failed: <strong>{results.summary.failed}</strong></span>
                        </div>
                        <div className="flex items-center gap-2">
                          <div className="h-2 w-2 rounded-full bg-gray-400" />
                          <span className="text-gray-700">Total: <strong>{results.summary.total}</strong></span>
                        </div>
                      </div>
                    </div>

                    {/* Skipped entries */}
                    {results.summary.skipped > 0 && (
                      <div className="mt-3 max-h-40 overflow-y-auto">
                        <p className="text-xs font-medium text-blue-900">Skipped (already exist):</p>
                        <ul className="mt-1 text-xs text-blue-700 space-y-1">
                          {results.results
                            .filter((r) => r.skipped)
                            .map((r, i) => (
                              <li key={i}>{r.email}</li>
                            ))}
                        </ul>
                      </div>
                    )}

                    {/* Failed entries */}
                    {results.summary.failed > 0 && (
                      <div className="mt-3 max-h-40 overflow-y-auto">
                        <p className="text-xs font-medium text-amber-900">Failed uploads:</p>
                        <ul className="mt-1 text-xs text-amber-700 space-y-1">
                          {results.results
                            .filter((r) => !r.success && !r.skipped)
                            .map((r, i) => (
                              <li key={i}>
                                {r.email}: {r.error}
                              </li>
                            ))}
                        </ul>
                      </div>
                    )}
                  </div>
                </div>
              </div>
            )}
          </div>

          {/* Footer */}
          <div className="flex justify-end gap-3 border-t border-gray-200 px-6 py-4">
            <button
              type="button"
              onClick={closeDialog}
              disabled={processing || downloading}
              className="rounded-md border border-gray-300 px-4 py-2 text-sm font-medium text-gray-700 hover:bg-gray-50 disabled:opacity-50"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={handleUpload}
              disabled={!file || !preview || !selectedSchool || processing || downloading}
              className="flex items-center gap-2 rounded-md bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700 disabled:opacity-50 disabled:cursor-not-allowed"
            >
              {processing ? (
                <>
                  <Loader2 className="h-4 w-4 animate-spin" />
                  <span role="status">{uploadProgress ? `${uploadProgress.confirmed.summary.total} of ${uploadProgress.total} rows confirmed` : 'Processing…'}</span>
                </>
              ) : (
                <>
                  <Upload className="h-4 w-4" />
                  {uploadProgress ? 'Resume upload' : 'Upload and Create Users'}
                </>
              )}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
