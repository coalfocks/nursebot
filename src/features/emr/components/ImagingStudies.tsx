import { StudySnapshot } from './StudySnapshot';
import { displayedImagingReport, openingSnapshot } from '../lib/studySnapshot';
import { contrastSubtitle } from '../lib/imagingContrast';
import { useEffect, useState } from 'react';
import { Card, CardContent, CardHeader, CardTitle } from './ui/Card';
import { Button } from './ui/Button';
import { Badge } from './ui/Badge';
import { Input } from './ui/Input';
import { Textarea } from './ui/Textarea';
import { Loader2, Plus, Trash, Upload, X } from 'lucide-react';
import type { ImagingImage, ImagingStudy, Patient } from '../lib/types';
import { emrApi } from '../lib/api';
import { supabase } from '../../../lib/supabase';
import { useAuthStore } from '../../../stores/authStore';
import { canEditCaseContent, hasAdminAccess } from '../../../lib/roles';
import { CaseReadOnlyNotice } from '../../../components/admin/CaseReadOnlyNotice';
import { useRequestIdentity } from '../../../hooks/useRequestIdentity';
import { imagingDisplayTime } from '../lib/imagingDisplayTime';
import { EditHistory, PriorReports } from './OpeningChartHistory';
import { openingHistory, type History } from '../lib/openingHistory';

type PendingUpload = {
  id: string;
  file: File;
  annotation: string;
};

type RoomMeta = {
  context?: string | null;
  nurse_context?: string | null;
  emr_context?: Record<string, unknown> | string | null;
  expected_diagnosis?: string | null;
  expected_treatment?: string[] | null;
  case_goals?: string | null;
  difficulty_level?: string | null;
  objective?: string | null;
  progress_note?: string | null;
  completion_hint?: string | null;
};

const generatedImagingNotes = (emrContext: RoomMeta['emr_context']): string[] => {
  if (!emrContext || typeof emrContext !== 'object') return [];
  const packageOrders = (emrContext.package as { orders?: { imaging?: unknown } } | undefined)?.orders;
  return Array.isArray(packageOrders?.imaging)
    ? packageOrders.imaging.filter((item): item is string => typeof item === 'string')
    : [];
};

interface ImagingStudiesProps {
  patient: Patient;
  assignmentId?: string;
  forceBaseline?: boolean;
  refreshToken?: number;
  studentView?: boolean;
}

const studyTypes = ['CT', 'MRI', 'Ultrasound', 'Echocardiogram', 'X-ray'];

export function ImagingStudies({ patient, assignmentId, forceBaseline, refreshToken }: ImagingStudiesProps) {
  const { profile } = useAuthStore();
  // Imaging on the case chart (no learner attempt) is teaching content: Super Admin only, incl. for the owning
  // school. Inside an attempt the previous educator behaviour is unchanged.
  const caseChart = !assignmentId;
  const canEdit = caseChart ? canEditCaseContent(profile) : hasAdminAccess(profile);
  const caseReadOnlyForRole = caseChart && hasAdminAccess(profile) && !canEditCaseContent(profile);
  const [studies, setStudies] = useState<ImagingStudy[]>([]);
  const [saved, setSaved] = useState<{key:string; history:History|null}>();
  const scope = JSON.stringify([profile?.id,profile?.role,patient.id,patient.roomId,assignmentId]);
  const history = saved?.key===scope ? saved.history : undefined;
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [showCreate, setShowCreate] = useState(false);
  const [modalImage, setModalImage] = useState<ImagingImage | null>(null);
  const [uploadingStudyId, setUploadingStudyId] = useState<string | null>(null);
  const [pendingUploads, setPendingUploads] = useState<Record<string, PendingUpload[]>>({});
  const [roomMeta, setRoomMeta] = useState<RoomMeta | null>(null);
  const [createForm, setCreateForm] = useState({
    orderName: '',
    studyType: 'CT',
    contrast: 'with',
    priority: 'Routine' as ImagingStudy['priority'],
  });
  const requestIdentity = useRequestIdentity(`${patient.id}:${patient.roomId ?? 'none'}:${assignmentId ?? 'none'}`);

  useEffect(() => {
    const request = requestIdentity.capture();
    const load = async () => {
      setLoading(true);
      setStudies([]);
      setSaved(undefined);
      const data = await emrApi.listImagingStudies(patient.id, assignmentId, patient.roomId ?? null);
      if (!requestIdentity.isCurrent(request)) return;
      const historyRequest = patient.roomId && patient.roomId!==41
        ? openingHistory(patient.roomId,patient.id,assignmentId,undefined,
          assignmentId ? data.filter(s=>!s.assignmentId).map(s=>s.id) : undefined).catch(()=>null)
        : Promise.resolve({revision:0});
      if (!requestIdentity.isCurrent(request)) return;
      const value = await historyRequest;
      if (!requestIdentity.isCurrent(request)) return;
      setSaved({key:scope, history:value});
      setStudies(data);
      setLoading(false);
    };
    void load();
  }, [patient.id, patient.roomId, assignmentId, refreshToken, requestIdentity, scope]);

  useEffect(() => {
    const request = requestIdentity.capture();
    setRoomMeta(null);
    const room = patient.roomId;
    if (!room) return;
    void (async () => {
      const { data, error } = await emrApi.getRoomContext(room, assignmentId);
      if (!requestIdentity.isCurrent(request) || error || !data) return;
      let emrContext: RoomMeta['emr_context'] = data.emr_context ?? null;
      if (typeof emrContext === 'string') {
        try {
          emrContext = JSON.parse(emrContext);
        } catch {
          // Keep legacy text context as-is.
        }
      }
      setRoomMeta({ ...data, emr_context: emrContext });
    })();
  }, [patient.id, patient.roomId, assignmentId, requestIdentity]);

  const studyTime = (study:ImagingStudy) => imagingDisplayTime(
    Boolean(assignmentId && study.assignmentId === assignmentId),
    study.status?.toLowerCase()==='completed' && Boolean(study.report?.trim()),
    history?.timing?.[study.id],
  );

  const handleCreateStudy = async () => {
    setError('');
    const orderName = createForm.orderName.trim();
    const needsContrast = ['CT', 'MRI'].includes(createForm.studyType);
    const contrastLabel = needsContrast
      ? createForm.contrast === 'with'
        ? 'With Contrast'
        : 'Without Contrast'
      : '';
    const defaultOrderName = needsContrast
      ? `${createForm.studyType} (${contrastLabel})`
      : createForm.studyType;

    const newStudy: ImagingStudy = {
      id: crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}`,
      patientId: patient.id,
      assignmentId: forceBaseline ? null : assignmentId ?? null,
      roomId: forceBaseline ? null : patient.roomId ?? null,
      overrideScope: forceBaseline
        ? 'baseline'
        : assignmentId
        ? 'assignment'
        : patient.roomId
        ? 'room'
        : 'baseline',
      orderName: orderName || defaultOrderName,
      studyType: createForm.studyType,
      contrast: needsContrast ? (createForm.contrast as ImagingStudy['contrast']) : null,
      priority: createForm.priority ?? 'Routine',
      status: 'Pending',
      orderedBy: profile?.full_name ?? 'Admin',
      orderTime: new Date().toISOString(),
      images: [],
    };

    const inserted = await emrApi.addImagingStudy(newStudy);
    if (!inserted) {
      setError('Failed to create imaging study.');
      return;
    }
    setStudies((prev) => [inserted, ...prev]);
    setShowCreate(false);
    setCreateForm({
      orderName: '',
      studyType: 'CT',
      contrast: 'with',
      priority: 'Routine',
    });

    try {
      const [previousLabs, clinicalNotes, vitals, orders] = await Promise.all([
        emrApi.listLabResults(patient.id, assignmentId, patient.roomId ?? null),
        emrApi.listClinicalNotes(patient.id, assignmentId, patient.roomId ?? null),
        emrApi.listVitals(patient.id, assignmentId, patient.roomId ?? null),
        emrApi.listOrders(patient.id, assignmentId, patient.roomId ?? null),
      ]);
      const response = await supabase.functions.invoke('imaging-results', {
        body: {
          orderName: inserted.orderName || inserted.studyType,
          priority: inserted.priority,
          modality: inserted.studyType,
          contrast: inserted.contrast,
          imageNotes: generatedImagingNotes(roomMeta?.emr_context),
          context: {
            patient: {
              firstName: patient.firstName,
              lastName: patient.lastName,
              dateOfBirth: patient.dateOfBirth,
              gender: patient.gender,
              mrn: patient.mrn,
              allergies: patient.allergies,
              codeStatus: patient.codeStatus,
              attendingPhysician: patient.attendingPhysician,
              service: patient.service,
            },
            room: { id: patient.roomId ?? null, number: patient.room ?? null },
            assignmentId: assignmentId ?? null,
            emrContext: roomMeta?.emr_context ?? null,
            nurseContext: roomMeta?.nurse_context ?? roomMeta?.context ?? null,
            expectedDiagnosis: roomMeta?.expected_diagnosis ?? null,
            expectedTreatment: roomMeta?.expected_treatment ?? null,
            caseGoals: roomMeta?.case_goals ?? null,
            difficultyLevel: roomMeta?.difficulty_level ?? null,
            objective: roomMeta?.objective ?? null,
            progressNote: roomMeta?.progress_note ?? null,
            completionHint: roomMeta?.completion_hint ?? null,
            clinicalNotes: clinicalNotes.slice(0, 6).map((note) => ({
              type: note.type,
              title: note.title,
              content: note.content,
            })),
            vitals: vitals.slice(0, 6),
            previousLabs: previousLabs.slice(0, 10).map((lab) => ({
              testName: lab.testName,
              value: lab.value,
              unit: lab.unit,
              referenceRange: lab.referenceRange,
              status: lab.status,
              collectionTime: lab.collectionTime,
            })),
            orders: orders.slice(0, 6).map((order) => ({
              orderName: order.orderName,
              category: order.category,
              priority: order.priority,
              status: order.status,
              instructions: order.instructions,
            })),
          },
        },
      });
      if (response.error) throw response.error;
      const report = (response.data as { report?: string } | null)?.report;
      if (!report) throw new Error('Imaging report missing from response');
      const updated = await emrApi.updateImagingStudy(inserted.id, {
        report,
        reportGeneratedAt: new Date().toISOString(),
        status: 'Completed',
      });
      if (updated) setStudies((prev) => prev.map((item) => (item.id === updated.id ? updated : item)));
    } catch (err) {
      console.error('Failed to generate imaging report', err);
      await emrApi.updateImagingStudy(inserted.id, { status: 'Failed' });
      setStudies((prev) =>
        prev.map((item) => (item.id === inserted.id ? { ...item, status: 'Failed' } : item)),
      );
      setError('Imaging study created, but the radiology report could not be generated.');
    }
  };

  const handleDeleteStudy = async (study: ImagingStudy) => {
    if (!window.confirm(`Delete ${study.orderName || study.studyType}?`)) return;
    const deleted = await emrApi.deleteImagingStudy(study.id);
    if (!deleted) {
      setError('Failed to delete imaging study.');
      return;
    }
    setStudies((prev) => prev.filter((item) => item.id !== study.id));
  };

  const handleSelectFiles = (studyId: string, files: FileList | null) => {
    if (!files || files.length === 0) return;
    const items: PendingUpload[] = Array.from(files).map((file) => ({
      id: crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${file.name}`,
      file,
      annotation: '',
    }));
    setPendingUploads((prev) => ({ ...prev, [studyId]: items }));
  };

  const handleAnnotationChange = (studyId: string, uploadId: string, value: string) => {
    setPendingUploads((prev) => ({
      ...prev,
      [studyId]: (prev[studyId] ?? []).map((item) =>
        item.id === uploadId ? { ...item, annotation: value } : item,
      ),
    }));
  };

  const handleUploadImages = async (study: ImagingStudy) => {
    const pending = pendingUploads[study.id] ?? [];
    if (pending.length === 0) return;
    setUploadingStudyId(study.id);
    setError('');

    try {
      const uploadedImages = await Promise.all(
        pending.map(async (item) => {
          const fileExt = item.file.name.split('.').pop() || 'png';
          const fileName = `${Date.now()}-${Math.random().toString(36).slice(2)}.${fileExt}`;
          const filePath = `${study.id}/${fileName}`;

          const { error: uploadError } = await supabase.storage
            .from('imaging_studies')
            .upload(filePath, item.file, {
              cacheControl: '3600',
              upsert: false,
            });

          if (uploadError) {
            throw uploadError;
          }

          const { data } = supabase.storage
            .from('imaging_studies')
            .getPublicUrl(filePath);

          return {
            id: item.id,
            url: data.publicUrl,
            annotation: item.annotation.trim(),
          };
        }),
      );

      const updatedImages = [...(study.images ?? []), ...uploadedImages];
      const updated = await emrApi.updateImagingStudy(study.id, { images: updatedImages });
      if (updated) {
        setStudies((prev) => prev.map((item) => (item.id === study.id ? updated : item)));
      }
      setPendingUploads((prev) => {
        const next = { ...prev };
        delete next[study.id];
        return next;
      });
    } catch (err) {
      console.error('Failed to upload imaging images', err);
      setError('Failed to upload imaging images. Please try again.');
    } finally {
      setUploadingStudyId(null);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <h2 className="text-2xl font-bold">Imaging Studies</h2>
        {canEdit && (
          <Button size="sm" variant="outline" onClick={() => setShowCreate((prev) => !prev)}>
            <Plus className="h-4 w-4 mr-2" />
            Add imaging study
          </Button>
        )}
      </div>

      {history===null && <p role="alert">Imaging history could not be verified. Reopen the chart.</p>}
      {caseChart && canEdit && !loading && history && patient.roomId && patient.roomId!==41 &&
        <EditHistory key={scope} room={patient.roomId} patient={patient.id} studies={studies} history={history}
          onSaved={value=>setSaved({key:scope,history:value})}/>}
      {history?.reports && <PriorReports room={patient.roomId} rows={history.reports}/>}
      {caseReadOnlyForRole && <CaseReadOnlyNotice />}

      {error && <p className="text-sm text-red-600">{error}</p>}

      {showCreate && canEdit && (
        <Card>
          <CardHeader>
            <CardTitle>Create imaging study</CardTitle>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div>
                <label className="block text-sm font-medium text-muted-foreground">Study type</label>
                <select
                  className="mt-1 w-full rounded-md border border-border px-3 py-2 text-sm"
                  value={createForm.studyType}
                  onChange={(e) => setCreateForm((prev) => ({ ...prev, studyType: e.target.value }))}
                >
                  {studyTypes.map((type) => (
                    <option key={type} value={type}>
                      {type}
                    </option>
                  ))}
                </select>
              </div>
              {['CT', 'MRI'].includes(createForm.studyType) && (
                <div>
                  <label className="block text-sm font-medium text-muted-foreground">Contrast</label>
                  <select
                    className="mt-1 w-full rounded-md border border-border px-3 py-2 text-sm"
                    value={createForm.contrast}
                    onChange={(e) => setCreateForm((prev) => ({ ...prev, contrast: e.target.value }))}
                  >
                    <option value="with">With contrast</option>
                    <option value="without">Without contrast</option>
                  </select>
                </div>
              )}
              <div>
                <label className="block text-sm font-medium text-muted-foreground">Priority</label>
                <select
                  className="mt-1 w-full rounded-md border border-border px-3 py-2 text-sm"
                  value={createForm.priority ?? 'Routine'}
                  onChange={(e) =>
                    setCreateForm((prev) => ({
                      ...prev,
                      priority: e.target.value as ImagingStudy['priority'],
                    }))
                  }
                >
                  <option value="Routine">Routine</option>
                  <option value="STAT">STAT</option>
                </select>
              </div>
              <div>
                <label className="block text-sm font-medium text-muted-foreground">Order name (optional)</label>
                <Input
                  value={createForm.orderName}
                  onChange={(e) => setCreateForm((prev) => ({ ...prev, orderName: e.target.value }))}
                  placeholder="e.g., CT (With Contrast)"
                />
              </div>
            </div>
            <div className="flex gap-2">
              <Button size="sm" onClick={() => void handleCreateStudy()}>
                Create study
              </Button>
              <Button size="sm" variant="outline" onClick={() => setShowCreate(false)}>
                Cancel
              </Button>
            </div>
          </CardContent>
        </Card>
      )}

      {loading ? (
        <div className="flex items-center justify-center py-10">
          <Loader2 className="h-6 w-6 animate-spin text-blue-600" />
        </div>
      ) : studies.length === 0 ? (
        history && !history.reports?.length ? <p className="text-sm text-muted-foreground">No imaging studies yet.</p> : null
      ) : (
        <div className="space-y-6">
          {studies.map((study) => {
            const frame = openingSnapshot(patient.roomId,study,history?.timing?.[study.id]);
            const contrastLabel = contrastSubtitle(study.orderName || study.studyType, study.contrast);
            return (
              <Card key={study.id}>
                <CardHeader>
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div>
                      <CardTitle>{study.orderName || study.studyType}</CardTitle>
                      <p className="text-sm text-muted-foreground">
                        {study.studyType}
                        {contrastLabel ? ` • ${contrastLabel}` : ''}
                      </p>
                    </div>
                    <div className="flex items-center gap-2">
                      {study.priority && <Badge variant="outline">{study.priority}</Badge>}
                      <Badge>{studyTime(study)}</Badge>
                      {study.assignmentId && study.status && <Badge>{study.status}</Badge>}
                      {canEdit && (
                        <Button
                          size="sm"
                          variant="outline"
                          onClick={() => void handleDeleteStudy(study)}
                          aria-label={`Delete ${study.orderName || study.studyType}`}
                        >
                          <Trash className="h-4 w-4" />
                        </Button>
                      )}
                    </div>
                  </div>
                </CardHeader>
                <CardContent className="space-y-4">
                  <div>
                    <h4 className="text-sm font-semibold text-muted-foreground">Radiology Read</h4>
                    {study.report ? (
                      <pre className="whitespace-pre-wrap text-sm bg-muted p-4 rounded-lg">{displayedImagingReport(patient.roomId,study,history?.timing?.[study.id])}</pre>
                    ) : (
                      <p className="text-sm text-muted-foreground">Report pending.</p>
                    )}

                  </div>

                  <div>
                    <h4 className="text-sm font-semibold text-muted-foreground">Images</h4>
                    {frame ? <StudySnapshot key={frame.url} frame={frame}/> : study.images && study.images.length > 0 ? (
                      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                        {study.images.map((image) => (
                          <div key={image.id} className="space-y-2">
                            <button
                              type="button"
                              onClick={() => setModalImage(image)}
                              className="w-full border border-border rounded-lg overflow-hidden hover:opacity-90"
                            >
                              <img
                                src={image.url}
                                alt={image.annotation || 'Imaging study'}
                                className="w-full object-contain bg-black/5"
                              />
                            </button>
                            {image.annotation && (
                              <p className="text-sm text-muted-foreground">{image.annotation}</p>
                            )}
                          </div>
                        ))}
                      </div>
                    ) : (
                      <p className="text-sm text-muted-foreground">No images uploaded.</p>
                    )}
                  </div>

                  {canEdit && (
                    <div className="border-t border-border pt-4 space-y-3">
                      <div>
                        <label className="block text-sm font-medium text-muted-foreground">Upload images</label>
                        <input
                          type="file"
                          accept="image/*"
                          multiple
                          onChange={(e) => handleSelectFiles(study.id, e.target.files)}
                          className="mt-1 block w-full text-sm text-muted-foreground"
                        />
                      </div>

                      {(pendingUploads[study.id] ?? []).length > 0 && (
                        <div className="space-y-3">
                          {(pendingUploads[study.id] ?? []).map((item) => (
                            <div key={item.id} className="space-y-2 rounded-md border border-border p-3">
                              <div className="text-xs text-muted-foreground">{item.file.name}</div>
                              <Textarea
                                value={item.annotation}
                                onChange={(e) => handleAnnotationChange(study.id, item.id, e.target.value)}
                                placeholder="Annotation shown beneath the image"
                                rows={2}
                              />
                            </div>
                          ))}
                        </div>
                      )}

                      <div className="flex items-center gap-2">
                        <Button
                          size="sm"
                          onClick={() => void handleUploadImages(study)}
                          disabled={(pendingUploads[study.id] ?? []).length === 0 || uploadingStudyId === study.id}
                        >
                          {uploadingStudyId === study.id ? (
                            <Loader2 className="h-4 w-4 mr-2 animate-spin" />
                          ) : (
                            <Upload className="h-4 w-4 mr-2" />
                          )}
                          Upload images
                        </Button>
                        {pendingUploads[study.id] && (
                          <Button
                            size="sm"
                            variant="outline"
                            onClick={() =>
                              setPendingUploads((prev) => {
                                const next = { ...prev };
                                delete next[study.id];
                                return next;
                              })
                            }
                          >
                            <X className="h-4 w-4 mr-2" />
                            Clear
                          </Button>
                        )}
                      </div>
                    </div>
                  )}
                </CardContent>
              </Card>
            );
          })}
        </div>
      )}

      {modalImage && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4">
          <div className="bg-white rounded-lg shadow-xl max-w-3xl w-full">
            <div className="flex items-center justify-between p-4 border-b border-border">
              <h3 className="text-sm font-medium">Imaging Preview</h3>
              <button
                type="button"
                onClick={() => setModalImage(null)}
                className="text-sm text-muted-foreground hover:text-foreground"
              >
                Close
              </button>
            </div>
            <div className="p-4 space-y-3">
              <img src={modalImage.url} alt="Imaging preview" className="w-full object-contain rounded-lg" />
              {modalImage.annotation && (
                <p className="text-sm text-muted-foreground">{modalImage.annotation}</p>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
