import { useState } from 'react';
import type { Patient } from '../lib/types';
import { codeStatusDisplay } from '../lib/codeStatus';
import { Card } from './ui/Card';
import { Badge } from './ui/Badge';
import { Input } from './ui/Input';
import { Search, User } from 'lucide-react';

interface PatientSidebarProps {
  selectedPatient: Patient | null;
  onPatientSelect: (patient: Patient) => void;
  patients: Patient[];
}

export function PatientSidebar({ selectedPatient, onPatientSelect, patients }: PatientSidebarProps) {
  const [expanded, setExpanded] = useState(!selectedPatient);
  const [searchTerm, setSearchTerm] = useState('');

  const filteredPatients = patients.filter(
    (patient) =>
      patient.firstName.toLowerCase().includes(searchTerm.toLowerCase()) ||
      patient.lastName.toLowerCase().includes(searchTerm.toLowerCase()) ||
      patient.mrn.includes(searchTerm) ||
      // The room label (and each stage label of a shared chart) is searchable, case-insensitively.
      (patient.room ?? '').toLowerCase().includes(searchTerm.toLowerCase()) ||
      (patient.roomChoices ?? []).some((choice) => choice.label.toLowerCase().includes(searchTerm.toLowerCase())),
  );

  return (
    <div className="patient-sidebar p-4 flex flex-col h-full" data-open={expanded}>
      <button type="button" className="patient-toggle" aria-expanded={expanded}
        onClick={() => setExpanded(open => !open)}>
        {expanded ? '‹ Close list' : 'Patients ›'}
      </button>
      <div className="mb-4">
        <h2 className="text-lg font-semibold text-foreground mb-3">Patient List</h2>
        <div className="relative">
          <Search className="absolute left-3 top-1/2 transform -translate-y-1/2 text-muted-foreground h-4 w-4" />
          <Input
            placeholder="Search patients..."
            value={searchTerm}
            onChange={(e) => setSearchTerm(e.target.value)}
            className="pl-10"
          />
        </div>
      </div>

      <div className="flex-1 overflow-y-auto space-y-2" data-testid="emr-patient-list">
        {filteredPatients.map((patient) => (
          <Card
            key={`${patient.id}:${patient.roomId ?? "none"}:${patient.assignmentId ?? "none"}`}
            data-testid="emr-patient-item"
            data-patient-id={patient.id}
            data-room-id={patient.roomId}
            data-assignment-id={patient.assignmentId}
            className={`p-3 cursor-pointer transition-colors hover:bg-accent ${
              selectedPatient?.id === patient.id && (!patient.assignmentId || (selectedPatient.roomId === patient.roomId && selectedPatient.assignmentId === patient.assignmentId)) ? 'bg-accent border-primary' : ''
            }`}
            role="button" tabIndex={0}
            onKeyDown={event => {
              if (event.key === 'Enter' || event.key === ' ') {
                event.preventDefault();
                onPatientSelect(patient);
                setExpanded(false);
              }
            }}
            onClick={() => { onPatientSelect(patient); setExpanded(false); }}
          >
            <div className="flex items-start justify-between mb-2">
              <div className="flex items-center gap-2">
                <User className="h-4 w-4 text-muted-foreground" />
                <div>
                  <p className="font-medium text-sm">
                    {patient.lastName}, {patient.firstName}
                  </p>
                  <p className="text-xs text-muted-foreground">MRN: {patient.mrn}</p>
                </div>
              </div>
              <Badge variant="outline" className="text-xs">
                {patient.roomStagesUnverified ? `Room ${patient.room} · stages unverified` : patient.room ? `Room ${patient.room}` : 'No room link'}
              </Badge>
            </div>

            <div className="mt-2 flex items-center justify-between">
              {(() => {
                const code = codeStatusDisplay(patient.codeStatus);
                return (
                  <Badge variant={!code.documented ? 'outline' : code.emphasis ? 'destructive' : 'default'} className="text-xs">
                    {code.documented ? code.label : `Code: ${code.label}`}
                  </Badge>
                );
              })()}
            </div>
          </Card>
        ))}
      </div>
    </div>
  );
}
