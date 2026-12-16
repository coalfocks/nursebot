# EMR patient management

Admins open Charts and Add Patient from the EMR. The legacy Patients URL still routes into the workspace. Creation defaults to Full Code for new simulated patients. Existing charts retain their recorded values. Weight reads use the same patient, room and attempt as Vitals.

Migration `20261216001000_simulation_patient_deletion.sql` adds an eligibility check and an atomic soft deletion for Super Admins. A confirmation is bound to the patient, school and current links. Changed links require a new review. Protected histories cannot be deleted. A trigger prevents linking a room to an archived patient. Deploy the migration before enabling the new delete action. This migration does not populate blank values or change school access.
