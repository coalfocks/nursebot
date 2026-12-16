# EMR patient management

Admins open Charts and Add Patient from the EMR. The legacy Patients URL still routes into the workspace. Creation defaults to Full Code for new simulated patients. Existing charts retain their recorded values. Weight reads use the same patient, room and attempt as Vitals.

Migration `20261216001000_simulation_patient_deletion.sql` adds an eligibility check and an atomic soft deletion for Super Admins. A confirmation is bound to the patient, school and current links. Changed links require a new review. Protected histories cannot be deleted. A trigger prevents linking a room to an archived patient. Deploy the migration before enabling the new delete action. This migration does not populate blank values or change school access.

### Clinical tags and completed reviews

Apply `20261216004000_room_clinical_tags.sql` before enabling the editor. Super Admins save a room’s tags separately from its prompt. School Admins can filter visible rooms. The learner review loads current tags only for the owner of a completed assignment with a saved score or a usable debrief. Tags are live metadata. Changing them leaves saved feedback and scores intact. A missing tag service must leave saved reviews printable and must never expand a filtered report.

Run `psql -X -v ON_ERROR_STOP=1 -d <empty_disposable_database> -f supabase/tests/room-clinical-tags.integration.sql` on a fresh local test cluster only. The fixture creates synthetic roles and tables.
