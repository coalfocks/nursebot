import { hasCalendarDate, writtenTime } from '../lib/studentDisplayTime';
import { admissionNarrative, courseNoteDob } from '../lib/courseNoteDob';
import { ChartHistoryEditor } from './ChartHistoryEditor';
import { duplicateAssessment, samePair, authoredNursing, chartHeading, chartCategory, orderChartRows, parseHistory, validHistory, type ChartEntry } from '../lib/chartHistory';
import { useEffect, useState, useMemo } from 'react';
import { Card, CardContent, CardHeader, CardTitle } from './ui/Card';
import { Button } from './ui/Button';
import { NoteReader, type ReaderItem } from './NoteReader';
import { Tabs, TabsContent, TabsList, TabsTrigger } from './ui/Tabs';
import { Plus, Trash2, PenTool } from 'lucide-react';
import { AINotesGenerator } from './AINoteGenerator';
import { OpeningHistoryAndPhysicalEditor } from './OpeningHistoryAndPhysicalEditor';
import type { Patient, ClinicalNote, OpeningHistoryAndPhysicalDraft } from '../lib/types';
import { emrApi } from '../lib/api';
import { useAuthStore } from '../../../stores/authStore';
import { simulationNoteAuthor, redactStaffIdentity } from '../lib/staffIdentityRedaction';
import { isSuperAdmin } from '../../../lib/roles';
import { generateFeedback } from '../../../lib/feedbackService';
import { isFeedbackEligibleStatus } from '../../../lib/feedbackEligibility';
import { supabase } from '../../../lib/supabase';
import { useRequestIdentity } from '../../../hooks/useRequestIdentity';

interface ClinicalNotesProps {
  patient: Patient;
  assignmentId?: string;
  attemptStartedAt?: string;
  forceBaseline?: boolean;
  isObgynRoom?: boolean;
  roomDeliveryNote?: string;
}

export function ClinicalNotes(props: ClinicalNotesProps) {
  // A delayed specialty lookup changes the sections, not the encounter or the unsaved draft.
  const { patient, assignmentId, forceBaseline } = props;
  const scope = JSON.stringify([patient.id, patient.roomId, assignmentId, !!forceBaseline]);
  return <VisitNotes key={scope} {...props} />;
}

function VisitNotes({ patient, assignmentId, attemptStartedAt, forceBaseline, isObgynRoom = false, roomDeliveryNote }: ClinicalNotesProps) {
  const [size, setSize] = useState(14);
  const [notes, setNotes] = useState<ClinicalNote[]>([]);
  const [isLoadingNotes, setIsLoadingNotes] = useState(true);
  const { profile } = useAuthStore();
  const canEdit = isSuperAdmin(profile);
  const canWriteNotes = isSuperAdmin(profile);
  const [showQualtrics, setShowQualtrics] = useState(false);
  const [editingNoteId, setEditingNoteId] = useState<string | null>(null);
  const [nurseNoteDraft, setNurseNoteDraft] = useState('');
  const [openingNoteDraft, setOpeningNoteDraft] = useState<{
    title: string; content: string; expectedId?: string; history?: ChartEntry[]; nurseSource?: ClinicalNote['nurseSource']; duplicatePair?: ClinicalNote['duplicatePair'];
  } | null>(null);
  const [savingOpeningNote, setSavingOpeningNote] = useState(false);
  const [editingOpeningHp, setEditingOpeningHp] = useState(false);
  const [publishingOpeningHp, setPublishingOpeningHp] = useState(false);
  const [notesIncomplete, setNotesIncomplete] = useState(false);
  const [notesRetry, setNotesRetry] = useState(0);
  const [noteSaveError, setNoteSaveError] = useState<string | null>(null);
  const [noteDraft, setNoteDraft] = useState<{ title: string; type: ClinicalNote['type']; content: string }>({
    title: '',
    type: 'Progress',
    content: '',
  });
  const qualtricsUrl = 'https://blueq.co1.qualtrics.com/jfe/form/SV_7VZqjp5mYkwvJm6';
  const requestIdentity = useRequestIdentity(`${patient.id}:${patient.roomId ?? 'none'}:${assignmentId ?? 'none'}`);

  // Check if a note is editable by the current user
  const canEditNote = (note: ClinicalNote): boolean => {
    if (note.signed || note.openingNurseNote || note.openingHistoryAndPhysical) return false;
    return isSuperAdmin(profile);
  };

  useEffect(() => {
    const request = requestIdentity.capture();
    setNotes([]);
    setIsLoadingNotes(true);
    setEditingNoteId(null);
    setOpeningNoteDraft(null);
    setSavingOpeningNote(false);
    setEditingOpeningHp(false);
    setPublishingOpeningHp(false);
    setNoteSaveError(null);
    setNotesIncomplete(false);
    let active = true;
    void (async () => {
      let incomplete = false;
      try {
        const data = await emrApi.listChartNotes(patient.id, assignmentId, patient.roomId ?? null,
          !forceBaseline, () => { incomplete = true; });
        if (active && requestIdentity.isCurrent(request)) setNotes(data);
      } catch {
        incomplete = true;
      } finally {
        if (active && requestIdentity.isCurrent(request)) {
          setNotesIncomplete(incomplete);
          setIsLoadingNotes(false);
        }
      }
    })();
    return () => { active = false; };
  }, [patient.id, patient.roomId, assignmentId, forceBaseline, requestIdentity, notesRetry]);

  const [showGenerator, setShowGenerator] = useState(false);

  const handleNoteGenerated = async (newNote: ClinicalNote) => {
    if (!canWriteNotes) return;
    const adjustedNote: ClinicalNote = {
      ...newNote,
      assignmentId: forceBaseline ? null : assignmentId ?? newNote.assignmentId ?? null,
      roomId: forceBaseline ? null : patient.roomId ?? newNote.roomId ?? null,
      overrideScope: forceBaseline ? 'baseline' : newNote.overrideScope,
    };
    setNoteSaveError(null);
    const saved = await emrApi.addClinicalNote(adjustedNote);
    if (!saved) {
      setNoteSaveError('Could not save this note. Please try again.');
      return;
    }
    setNotes((prev) => [saved, ...prev]);
    setShowGenerator(false);
    if (saved.type === 'Progress' && saved.assignmentId) {
      setShowQualtrics(true);
    }
  };

  const handleAddNurseNote = async () => {
    const content = nurseNoteDraft.trim();
    if (!content) return;
    const resolvedAssignmentId = forceBaseline ? null : assignmentId ?? null;
    const resolvedRoomId = forceBaseline ? null : patient.roomId ?? null;
    const overrideScope = resolvedAssignmentId ? 'assignment' : resolvedRoomId ? 'room' : 'baseline';
    const author = profile?.full_name?.trim() || profile?.email?.trim() || 'Nurse';
    const newNote: ClinicalNote = {
      id: crypto.randomUUID ? crypto.randomUUID() : Date.now().toString(),
      patientId: patient.id,
      assignmentId: resolvedAssignmentId,
      roomId: resolvedRoomId,
      overrideScope,
      type: 'Nurse',
      title: 'Nurse Note',
      content,
      author,
      signed: false,
      recordVersion: 1,
    };
    setNoteSaveError(null);
    const saved = await emrApi.addClinicalNote(newNote);
    if (!saved) {
      setNoteSaveError('Could not save this note. Please try again.');
      return;
    }
    setNotes((prev) => [saved, ...prev]);
    setNurseNoteDraft('');
  };

  const opening = notes.find(n => n.openingNurseNote);
  const sources = notes.filter(n => n.type === 'Nurse' && !n.openingNurseNote && n.patientId === patient.id
    && !n.assignmentId && n.content?.trim() && n.recordVersion != null && n.recordVersion > 0
    && ((n.overrideScope === 'baseline' && n.roomId == null)
      || (n.overrideScope === 'room' && n.roomId === patient.roomId)));
  const matched = duplicateAssessment(notes, patient.id, patient.roomId);
  const correction = opening?.duplicatePair;
  const currentPair = correction && samePair(correction, matched);
  const needsReview = correction && !currentPair;
  const canCorrect = matched && (!opening || (correction &&
    correction.nurseId === matched.nurseId && correction.hpId === matched.hpId));
  const held = !assignmentId && opening?.nurseSource && !sources.some(n =>
    n.id === opening.nurseSource?.id && n.recordVersion === opening.nurseSource.version);
  const linked = openingNoteDraft?.nurseSource;
  const source = linked && sources.find(n => n.id === linked.id && n.recordVersion === linked.version);
  const primary = source?.content ?? openingNoteDraft?.content ?? '';
  const bodyKey = (value: string) => value.trim().replace(/\s+/g, ' ').toLowerCase();
  const persistedBodies = new Set(notes.filter(n => !n.openingNurseNote && !n.assignmentId
    && (n.roomId == null || n.roomId === patient.roomId)).map(n => bodyKey(n.content)));
  const draftBodies = openingNoteDraft ? [
    ...(linked ? [] : [openingNoteDraft.content]), ...(openingNoteDraft.history ?? []).map(n => n.content),
  ].map(bodyKey).filter(Boolean) : [];
  const duplicate = draftBodies.some(body => persistedBodies.has(body)) || new Set(draftBodies).size !== draftBodies.length;
  const validDraft = openingNoteDraft && !duplicate && validHistory(openingNoteDraft.history, primary, Boolean(linked))
    && (linked ? Boolean(source && (openingNoteDraft.history?.length || openingNoteDraft.expectedId))
      : Boolean(openingNoteDraft.title.trim() && openingNoteDraft.content.trim()));
  const handleSaveOpeningNote = async () => {
    if (!validDraft || !openingNoteDraft || !patient.roomId || !canEdit || !forceBaseline || assignmentId || savingOpeningNote) return;
    const request = requestIdentity.capture();
    setSavingOpeningNote(true);
    setNoteSaveError(null);
    try {
      const result = await emrApi.saveRoomOpeningNurseNote(patient.roomId, patient.id, openingNoteDraft);
      if (!requestIdentity.isCurrent(request)) return;
      if (result.status === 'saved') {
        let incomplete = false;
        const reopened = await emrApi.listChartNotes(patient.id, undefined, patient.roomId, false, () => { incomplete = true; });
        if (!requestIdentity.isCurrent(request)) return;
        const stored = reopened.find(note => note.openingNurseNote && note.id === result.note.id);
        const existing = linked && reopened.find(n => n.id === linked.id && n.recordVersion === linked.version
          && n.patientId === patient.id && n.type === 'Nurse' && !n.assignmentId);
        const pair = openingNoteDraft.duplicatePair;
        if (incomplete || !stored || !samePair(stored.duplicatePair, pair)
          || (pair && !samePair(pair, duplicateAssessment(reopened, patient.id, patient.roomId)))
          || stored.nurseSource?.id !== linked?.id || stored.nurseSource?.version !== linked?.version
          || (linked && (!existing || existing.content !== source?.content)) || stored.patientId !== patient.id || stored.title !== openingNoteDraft.title.trim()
          || stored.content !== openingNoteDraft.content.trim()
          || JSON.stringify(parseHistory(stored.openingHistory, Boolean(stored.nurseSource))) !== JSON.stringify(parseHistory(openingNoteDraft.history, Boolean(linked)))) {
          setNoteSaveError('Could not verify the saved opening nurse note. Keep a copy of your draft and reopen this room.');
          return;
        }
        setNotes(reopened);
        setOpeningNoteDraft(null);
      } else {
        setNoteSaveError(result.status === 'conflict'
          ? 'Someone changed this opening note. Reopen this room and review the saved text before trying again.'
          : 'Could not save the opening note. Check that the room is still linked to this patient.');
      }
    } catch {
      if (requestIdentity.isCurrent(request)) setNoteSaveError('Could not confirm the save. Reopen the room to check the note.');
    } finally {
      if (requestIdentity.isCurrent(request)) setSavingOpeningNote(false);
    }
  };

  const hasAdmission = notes.some(note => note.type === 'H&P' && !note.openingHistoryAndPhysical
    && !note.assignmentId && (note.roomId == null || note.roomId === patient.roomId));
  const canPublishOpeningHp = canEdit && forceBaseline && !assignmentId && Boolean(patient.roomId) && !hasAdmission;
  const openingHp = notes.find((note) => note.openingHistoryAndPhysical);
  const hpSources = notes.filter((note) => {
    if (note.signed || note.assignmentId || note.patientId !== patient.id || !note.id
      || !note.content?.trim() || !note.title?.trim() || !Number.isSafeInteger(note.recordVersion)
      || (note.recordVersion ?? 0) < 1) return false;
    const inRoom = note.overrideScope === 'room' && note.roomId === patient.roomId;
    const inChart = note.overrideScope === 'baseline' && note.roomId == null;
    if (note.openingHistoryAndPhysical) {
      return inRoom && note.type === 'H&P' && note.openingHistoryAndPhysical.sourceNoteId === note.id;
    }
    return note.type === 'Progress' && (inRoom || inChart);
  });

  const handlePublishOpeningHp = async (draft: OpeningHistoryAndPhysicalDraft, expectedRevision?: string) => {
    if (!patient.roomId || !canPublishOpeningHp || publishingOpeningHp) return;
    const request = requestIdentity.capture();
    setPublishingOpeningHp(true);
    setNoteSaveError(null);
    try {
      const result = await emrApi.publishOpeningHistoryAndPhysical(patient.roomId, patient.id, draft, expectedRevision);
      if (!requestIdentity.isCurrent(request)) return;
      if (result.status !== 'saved') {
        setNoteSaveError(result.status === 'conflict'
          ? 'The evaluation or opening H&P changed. Reopen this room and review the saved note.'
          : 'Could not publish the opening H&P.');
        return;
      }
      let incomplete = false;
      const savedNotes = await emrApi.listChartNotes(patient.id, undefined, patient.roomId, false, () => { incomplete = true; });
      if (!requestIdentity.isCurrent(request)) return;
      const revision = result.note.openingHistoryAndPhysical?.revision;
      const source = 'sourceNoteId' in draft ? hpSources.find(note => note.id === draft.sourceNoteId) : undefined;
      const matchesDraft = (note: ClinicalNote) => {
        if (note.type !== 'H&P' || note.patientId !== patient.id || note.id !== result.note.id
          || note.openingHistoryAndPhysical?.revision !== revision || note.assignmentId
          || (note.roomId != null && note.roomId !== patient.roomId)) return false;
        if ('sourceNoteId' in draft) {
          return source !== undefined && note.id === source.id && note.openingHistoryAndPhysical?.sourceNoteId === source.id
            && note.recordVersion === draft.sourceRecordVersion && note.author === source.author
            && note.signed === source.signed && note.title === source.title && note.content === source.content
            && (note.timestamp === source.timestamp || Boolean(note.timestamp && source.timestamp
              && Date.parse(note.timestamp) === Date.parse(source.timestamp)));
        }
        return !note.openingHistoryAndPhysical?.sourceNoteId && note.title === draft.title.trim()
          && note.content === draft.content.trim();
      };
      const savedHp = savedNotes.filter(note => note.type === 'H&P' && !note.assignmentId
        && (note.roomId == null || note.roomId === patient.roomId));
      if (!incomplete && revision && matchesDraft(result.note) && savedHp.length === 1 && matchesDraft(savedHp[0])) {
        setNotes(savedNotes);
        setEditingOpeningHp(false);
      } else {
        setNoteSaveError('Could not verify the published opening H&P. Reopen this room to check it.');
      }
    } catch {
      if (requestIdentity.isCurrent(request)) setNoteSaveError('Could not verify the published opening H&P. Reopen this room to check it.');
    } finally {
      if (requestIdentity.isCurrent(request)) setPublishingOpeningHp(false);
    }
  };

  const startEditing = (note: ClinicalNote) => {
    setEditingNoteId(note.id);
    setNoteDraft({
      title: note.title,
      type: note.type,
      content: note.content,
    });
  };

  const handleSaveEdit = async () => {
    if (!editingNoteId) return;
    const current = notes.find((note) => note.id === editingNoteId);
    const updated = await emrApi.updateClinicalNote(editingNoteId, {
      title: noteDraft.title.trim() || current?.title,
      type: noteDraft.type,
      content: noteDraft.content.trim() || current?.content,
    }, current?.recordVersion);
    if (updated && 'conflict' in updated) {
      setNotes((prev) => prev.map((note) => (note.id === editingNoteId ? updated.current : note)));
      setNoteSaveError('This note changed elsewhere. The newer server version is now shown.');
    } else if (updated) {
      setNotes((prev) => prev.map((note) => (note.id === editingNoteId ? { ...note, ...updated } : note)));
      if ((updated.type ?? noteDraft.type) === 'Progress' && current?.assignmentId) {
        setShowQualtrics(true);
      }
    }
    setEditingNoteId(null);
  };

  const handleDeleteNote = async (noteId: string) => {
    if (!canEdit) return;
    const note = notes.find((n) => n.id === noteId);
    if (!note || !canEditNote(note) || !noteId) return;
    if (!window.confirm('Delete this note? This cannot be undone.')) return;
    setNotes((prev) => prev.filter((note) => note.id && note.id !== noteId));
    await emrApi.deleteClinicalNote(noteId, note.patientId);
  };

  const handleSignNote = async (note: ClinicalNote) => {
    if (!note.assignmentId) return;

    // Update the note to signed
    const updated = await emrApi.updateClinicalNote(note.id, { signed: true }, note.recordVersion);
    if (updated && 'conflict' in updated) {
      setNotes((prev) => prev.map((n) => (n.id === note.id ? updated.current : n)));
      setNoteSaveError('This note changed elsewhere. The newer server version is now shown.');
    } else if (updated) {
      setNotes((prev) => prev.map((n) => (n.id === note.id ? updated : n)));

      // Trigger feedback generation for the assignment
      try {
        const { data: assignment, error: assignmentError } = await supabase
          .from('student_room_assignments')
          .select('status')
          .eq('id', note.assignmentId)
          .maybeSingle();
        if (assignmentError) throw assignmentError;
        if (isFeedbackEligibleStatus(assignment?.status)) {
          await generateFeedback(note.assignmentId);
        }
      } catch (error) {
        console.error('Error generating feedback:', error);
        // Note is still signed even if feedback generation fails
      }
    }
  };

  // Apply display changes only at the reader boundary. Editing, source matching,
  // and optimistic concurrency still use the original rows.
  const staffNames = useMemo(
    () => [...notes.map(item => item.author), patient.attendingPhysician],
    [notes, patient.attendingPhysician],
  );
  const displayText = (value: string, source?: ClinicalNote) =>
    redactStaffIdentity(source ? admissionNarrative(courseNoteDob(value, patient, source), source) : value, { staffNames, patientNames: [patient.firstName, patient.lastName] });
  const noteTime = (item: ReaderItem) => {
    if (item.type === 'Delivery' || item.historicalEntry) return 'Time unavailable';
    if (item.openingHistoryAndPhysical || item.openingNurseNote || !item.assignmentId)
      return writtenTime(item.timestamp, patient.admissionDate);
    return writtenTime(item.timestamp, item.assignmentId === assignmentId ? attemptStartedAt : undefined, 'Case start');
  };
  const present = (item: ReaderItem) => {
    let byline = '';
    if (item.type === 'Delivery') byline = 'Room history';
    else if (isPrior(item)) byline = 'Prior handoff';
    else if (item.historicalEntry) {
      const entry = item.historicalEntry;
      byline = [entry.discipline === 'Nursing' ? 'Nurse Althea' : entry.discipline,
        ...(entry.planned ? ['Plan only'] : []), hasCalendarDate(entry.phase) ? 'Chart history' : displayText(chartHeading(entry.phase))].filter(Boolean).join(' · ');
    } else byline = simulationNoteAuthor(item) ?? '';
    const title = item.type !== 'Delivery' && authoredNursing(item)
      ? chartHeading(item.title) || 'Nurse Note' : item.title;
    return { byline, written: noteTime(item), title: hasCalendarDate(title) ? item.type + ' note' : displayText(title) };
  };

  const isDeliveryNote = (note: ClinicalNote) =>
    /delivery/i.test(note.type) || /delivery/i.test(note.title);

  const filtered = isObgynRoom ? notes : notes.filter((note) =>
    note.openingNurseNote || note.openingHistoryAndPhysical || !isDeliveryNote(note));
  // Hide the redundant copy only while both original records match. Keep
  // assigned corrections frozen even if a source is revised after assignment.
  const visibleNotes = orderChartRows(filtered.filter(note =>
    !(note.nurseSource && held) &&
    !(currentPair && note.id === correction?.nurseId) &&
    !(!assignmentId && needsReview && note === opening)));

  // A room may already have the same delivery report in clinical notes.
  // Keep the original record and never synthesize a signature or a new chart row.
  const delivery = isObgynRoom ? roomDeliveryNote?.trim() : undefined;
  const normalized = (value: string) => value.replace(/\s+/g, ' ').trim();
  const showDelivery = Boolean(delivery && !visibleNotes.some(note =>
    normalized(note.content ?? '') === normalized(delivery)));

  const isPrior = (note: ClinicalNote) => Boolean(assignmentId && note.signed &&
    note.assignmentId === assignmentId && note.id?.startsWith(`assignment-chain:${assignmentId}:`));
  const handoffs = visibleNotes.filter(isPrior);
  const all: ReaderItem[] = [...visibleNotes];
  if (showDelivery && delivery) {
    all.push({
      id: `room-delivery:${patient.id}:${patient.roomId}`,
      type: 'Delivery', title: 'Delivery note', content: delivery, author: 'Room history',
    });
  }
  const notesByType = visibleNotes.filter(note => !isPrior(note)).reduce(
    (acc, note) => {
      const category = chartCategory(note);
      if (!acc[category]) acc[category] = [];
      acc[category].push(note);
      return acc;
    },
    {} as Record<string, ClinicalNote[]>,
  );

  const renderActions = (note: ClinicalNote) => {
    if (!canEditNote(note)) return null;
    const isEditing = editingNoteId === note.id;
    return isEditing ? (
      <div className="flex gap-2">
        <Button size="sm" variant="outline" onClick={() => setEditingNoteId(null)}>
          Cancel
        </Button>
        <Button size="sm" onClick={() => void handleSaveEdit()}>
          Save
        </Button>
      </div>
    ) : (
      <div className="flex gap-2">
        {!note.signed && note.assignmentId && (
          <Button size="sm" onClick={() => void handleSignNote(note)} className="flex items-center gap-1">
            <PenTool className="h-3 w-3" />
            Sign
          </Button>
        )}
        <Button size="sm" variant="outline" onClick={() => startEditing(note)}>
          Edit
        </Button>
        {canEdit && (
          <Button size="sm" variant="ghost" aria-label="Delete note" onClick={() => void handleDeleteNote(note.id)}>
            <Trash2 className="h-4 w-4 text-red-600" />
          </Button>
        )}
      </div>
    );
  };

  const renderEditor = (note: ClinicalNote) => editingNoteId === note.id ? (
    <div className="space-y-3">
      <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
        <div>
          <label className="text-xs text-muted-foreground" htmlFor={"clinical-Title-" + note.id}>Title</label>
          <input id={"clinical-Title-" + note.id}
            className="mt-1 w-full rounded-md border border-border px-3 py-2 text-base"
            value={noteDraft.title}
            onChange={(e) => setNoteDraft((prev) => ({ ...prev, title: e.target.value }))}
          />
        </div>
        <div>
          <label className="text-xs text-muted-foreground" htmlFor={"clinical-Type-" + note.id}>Type</label>
          <select id={"clinical-Type-" + note.id}
            className="mt-1 w-full rounded-md border border-border px-3 py-2 text-base"
            value={noteDraft.type}
            onChange={(e) =>
              setNoteDraft((prev) => ({ ...prev, type: e.target.value as ClinicalNote['type'] }))
            }
          >
            {['H&P', 'Progress', 'Consult', 'Discharge', 'Nurse'].map((type) => (
              <option key={type} value={type}>
                {type}
              </option>
            ))}
          </select>
        </div>
      </div>
      <div>
        <label className="text-xs text-muted-foreground" htmlFor={"clinical-Content-" + note.id}>Content</label>
        <textarea id={"clinical-Content-" + note.id}
          className="mt-1 w-full rounded-md border border-border px-3 py-2 text-base"
          rows={16}
          value={noteDraft.content}
          onChange={(e) => setNoteDraft((prev) => ({ ...prev, content: e.target.value }))}
        />
      </div>
    </div>
  ) : null;

  const labels: Record<string, string> = {
    'H&P': 'history and physical notes', Progress: 'progress notes', Nurse: 'nursing notes',
    Consult: 'consult notes', Discharge: 'discharge notes',
    ...(notesByType['Care team']?.length ? { 'Care team': 'care team entries' } : {}),
  };
  const groups = [
    { type: 'all', label: 'All Notes', items: all },
    ...(handoffs.length ? [{ type: 'handoffs', label: 'Prior handoffs', items: handoffs }] : []),
    ...Object.keys(labels).map(type => ({ type, label: type, items: notesByType[type] ?? [] })),
  ];

  return (
    <div className="min-w-0 space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-xl font-semibold text-teal-900">Clinical Notes</h2>
        <div className="flex flex-wrap items-center gap-2">
          {canPublishOpeningHp && (
            <Button variant="outline" disabled={isLoadingNotes || notesIncomplete || showGenerator || editingOpeningHp || Boolean(openingNoteDraft)}
              onClick={() => setEditingOpeningHp(true)}>
              Opening H&amp;P
            </Button>
          )}
          {canEdit && forceBaseline && !assignmentId && patient.roomId && !canCorrect && (!opening || opening.nurseSource)
            && (sources.length > 0 || opening?.nurseSource) && (
            <Button variant="outline"
              disabled={isLoadingNotes || notesIncomplete || showGenerator || !!openingNoteDraft || editingOpeningHp || !!editingNoteId}
              onClick={() => {
                const only = sources.length === 1 ? sources[0] : undefined;
                const nurseSource = opening?.nurseSource ?? {id:only?.id ?? '',version:only?.recordVersion ?? 0};
                setOpeningNoteDraft({title:'',content:'',nurseSource,expectedId:opening?.id,history:opening?.openingHistory ?? []});
              }}>
              {opening ? 'Edit chart entries' : 'Add chart entries'}
            </Button>
          )}
          {canEdit && forceBaseline && !assignmentId && patient.roomId && !opening?.nurseSource && (!correction || canCorrect) && (
            <Button
              variant="outline"
              disabled={isLoadingNotes || notesIncomplete || showGenerator || Boolean(openingNoteDraft) || editingOpeningHp}
              onClick={() => {
                const note = notes.find((entry) => entry.openingNurseNote);
                setOpeningNoteDraft({ title: note?.title ?? '', content: note?.content ?? '', expectedId: note?.id,
                  ...(canCorrect && { duplicatePair: matched }),
                  ...(note?.openingHistory && { history: note.openingHistory }) });
              }}
            >
              {canCorrect ? (correction ? 'Review corrected nurse note' : 'Correct duplicate nurse note') : 'Opening nurse note'}
            </Button>
          )}
          {canEdit && (
            <Button variant="outline" onClick={() => setShowQualtrics(true)}>
              Test Qualtrics
            </Button>
          )}
          {canWriteNotes && (
            <Button disabled={Boolean(openingNoteDraft) || editingOpeningHp} onClick={() => setShowGenerator(!showGenerator)} className="flex items-center gap-2">
              <Plus className="h-4 w-4" />
              Generate AI Note
            </Button>
          )}
        </div>
      </div>

      {editingOpeningHp && canPublishOpeningHp && (
        <OpeningHistoryAndPhysicalEditor
          key={patient.id + ':' + patient.roomId}
          roomLabel={patient.room ?? String(patient.roomId)}
          existing={openingHp}
          admissionDate={patient.admissionDate}
          sourceNotes={hpSources}
          saving={publishingOpeningHp}
          onCancel={() => setEditingOpeningHp(false)}
          onPublish={(draft, revision) => { void handlePublishOpeningHp(draft, revision); }}
        />
      )}

      {!assignmentId && needsReview && canEdit && !notesIncomplete && (
        <p role="status" className="rounded-md border p-3">
          The original nursing note or H&amp;P changed. New assignments will skip this correction until the sources match and you save again.
        </p>
      )}
      {held && canEdit && !notesIncomplete && (
        <p role="status" className="rounded-md border p-3">
          Chart entries are on hold because the nursing assessment changed or is unavailable. Review the source before saving again.
        </p>
      )}
      {openingNoteDraft && (
        <Card>
          <CardHeader>
            <CardTitle>{linked ? 'Chart entries' : 'Opening nurse note'} for room {patient.room ?? patient.roomId}</CardTitle>
            <p className="text-sm text-muted-foreground">{linked ? 'Keep the existing nursing note. Only new attempts in this room will show the added entries.'
              : 'New attempts in this room will start with this note.'}</p>
          </CardHeader>
          <CardContent>
            <form className="space-y-3" onSubmit={(event) => { event.preventDefault(); void handleSaveOpeningNote(); }}>
              {openingNoteDraft.duplicatePair && (
                <aside className="rounded-md border bg-muted p-3 text-sm">
                  <p>The nursing note repeats the H&amp;P. New attempts will show the corrected nursing note and the original H&amp;P.
                    Existing attempts and both source records stay unchanged.</p>
                  <details className="mt-2">
                    <summary>Compare original records</summary>
                    {notes.filter(n => n.id === matched?.nurseId || n.id === matched?.hpId).map(n =>
                      <section key={n.id} className="mt-3">
                        <h4 className="font-medium">{n.type} · {n.title}</h4>
                        <p className="whitespace-pre-wrap break-words">{n.content}</p>
                      </section>)}
                  </details>
                </aside>
              )}
              {linked ? (
                <div className="space-y-2">
                  <label className="block text-sm">Existing nursing note
                    <select className="mt-1 block w-full rounded border p-2" value={source?.id ?? ''}
                      disabled={savingOpeningNote}
                      onChange={e => {
                        const choice = sources.find(n => n.id === e.target.value);
                        setOpeningNoteDraft({...openingNoteDraft,nurseSource:{id:choice?.id ?? '',version:choice?.recordVersion ?? 0}});
                      }}>
                      <option value="">Select the assessment</option>
                      {sources.filter(n => !opening?.nurseSource || n.id === opening.nurseSource.id).map(n =>
                        <option key={n.id} value={n.id}>{present(n).title} · {noteTime(n)} · v{n.recordVersion ?? 1} · {n.id.slice(-6)}</option>)}
                    </select>
                  </label>
                  {source ? <div className="text-sm"><span>Written · {noteTime(source)}</span>
                    <p className="max-h-48 overflow-y-auto whitespace-pre-wrap break-words">{source.content}</p></div>
                    : <p role="status">Review and select the original assessment. If it is unavailable, reopen this room.</p>}
                </div>
              ) : <>
              <label className="block text-sm">
                Opening note title
                <input
                  className="mt-1 w-full rounded-md border border-border px-3 py-2"
                  maxLength={160}
                  value={openingNoteDraft.title}
                  disabled={savingOpeningNote}
                  onChange={(event) => setOpeningNoteDraft({ ...openingNoteDraft, title: event.target.value })}
                />
              </label>
              <label className="block text-sm">
                Opening note content
                <textarea
                  className="mt-1 w-full rounded-md border border-border px-3 py-2 text-base resize-y"
                  rows={14}
                  maxLength={16000}
                  value={openingNoteDraft.content}
                  disabled={savingOpeningNote}
                  onChange={(event) => setOpeningNoteDraft({ ...openingNoteDraft, content: event.target.value })}
                />
              </label>
              </>}
              <ChartHistoryEditor linked={Boolean(linked)} entries={openingNoteDraft.history ?? []} disabled={savingOpeningNote}
                change={history => setOpeningNoteDraft({ ...openingNoteDraft, history })} />
              {duplicate && <p role="status">This text already appears in this chart or draft. Keep just one copy.</p>}
              {!duplicate && !validHistory(openingNoteDraft.history, primary, Boolean(linked)) &&
                <p role="status">Complete each entry and remove duplicate note text before saving.</p>}
              <div className="flex justify-end gap-2">
                <Button type="button" variant="outline" disabled={savingOpeningNote} onClick={() => setOpeningNoteDraft(null)}>
                  Cancel
                </Button>
                <Button type="submit" disabled={savingOpeningNote || !validDraft}>
                  {savingOpeningNote ? 'Saving…' : linked ? 'Save chart entries' : 'Save opening note'}
                </Button>
              </div>
            </form>
          </CardContent>
        </Card>
      )}

      {canEdit && !openingNoteDraft && !editingOpeningHp && (
        <details className="rounded-lg border bg-card px-4 py-3">
          <summary className="cursor-pointer font-medium">
            New nurse note{nurseNoteDraft.trim() && ' (draft)'}
          </summary>
          <div className="mt-3 space-y-3">
            <textarea
              className="w-full resize-y rounded-md border border-border px-3 py-2 text-base"
              rows={10}
              aria-label="New nurse note"
              placeholder="Write a nurse note..."
              value={nurseNoteDraft}
              onChange={(e) => setNurseNoteDraft(e.target.value)}
            />
            <div className="flex justify-end">
              <Button onClick={handleAddNurseNote} disabled={!nurseNoteDraft.trim()}>
                Add Nurse Note
              </Button>
            </div>
          </div>
        </details>
      )}

      {showGenerator && <AINotesGenerator patient={patient} onNoteGenerated={handleNoteGenerated} />}

      {notesIncomplete && (
        <div role="alert" className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-amber-300 bg-amber-50 p-3 text-sm text-amber-950">
          <span>Some notes could not load. The list may be incomplete.</span>
          <Button variant="outline" disabled={!!editingNoteId} onClick={() => setNotesRetry(n => n + 1)}>Retry notes</Button>
        </div>
      )}
      {noteSaveError && (
        <p role="alert" className="rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700">
          {noteSaveError}
        </p>
      )}

      <Tabs key={String(Boolean(handoffs.length))} defaultValue="all" className="w-full min-w-0">
        <TabsList aria-label="Filter notes" className="h-auto w-full flex-wrap justify-start gap-1 rounded border border-teal-100 bg-teal-50">
          {groups.map(({ type, label, items }) => (
            <TabsTrigger key={type} value={type} disabled={!!editingNoteId}
              className="h-auto min-h-8 flex-none px-3 data-[state=active]:bg-teal-800 data-[state=active]:text-white">
              {label} ({isLoadingNotes || notesIncomplete ? '…' : items.length})
            </TabsTrigger>
          ))}
        </TabsList>
        {groups.map(({ type, items }) => (
          <TabsContent key={type} value={type} className="mt-1 min-w-0">
            {isLoadingNotes ? (
              <p role="status">Loading notes…</p>
            ) : notesIncomplete && !items.length ? null : items.length === 0 ? (
              <p role="status" className="rounded-lg border bg-muted p-8 text-center">
                {type === 'all' ? 'No notes yet.' : `No ${labels[type]} for this visit.`}
              </p>
            ) : (
              <NoteReader notes={items} present={present} displayText={displayText} showSource={canWriteNotes} size={size} onSize={setSize}
                editingId={editingNoteId} renderActions={renderActions} renderEditor={renderEditor} />
            )}
          </TabsContent>
        ))}
      </Tabs>

      {showQualtrics && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
          onClick={() => setShowQualtrics(false)}
        >
          <div
            className="relative w-full max-w-4xl rounded-lg bg-background shadow-xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between border-b border-border px-4 py-3">
              <h3 className="text-base font-semibold">Case Reflection</h3>
              <Button variant="ghost" onClick={() => setShowQualtrics(false)}>
                Close
              </Button>
            </div>
            <div className="h-[75vh] w-full">
              <iframe
                title="Case Reflection Survey"
                src={qualtricsUrl}
                className="h-full w-full rounded-b-lg"
                allow="fullscreen"
              />
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
