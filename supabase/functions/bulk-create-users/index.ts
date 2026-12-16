import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.45.4';
import { createBulkUserHandler } from './handler.ts';

const supabaseUrl = Deno.env.get('SUPABASE_URL');
const serviceRoleKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
if (!supabaseUrl || !serviceRoleKey) {
  throw new Error('Missing SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY environment variables');
}

const supabaseAdmin = createClient(supabaseUrl, serviceRoleKey);

Deno.serve(createBulkUserHandler({
  async resolveActor(token) {
    const { data: { user }, error } = await supabaseAdmin.auth.getUser(token);
    if (error || !user) return null;
    const { data, error: profileError } = await supabaseAdmin
      .from('profiles').select('role, school_id').eq('id', user.id).maybeSingle();
    return profileError ? null : data;
  },

  async loadSchools(schoolId) {
    let query = supabaseAdmin.from('schools').select('id, name, display_name, slug, enabled_programs');
    if (schoolId) query = query.eq('id', schoolId);
    const { data, error } = await query;
    if (error) throw error;
    return data ?? [];
  },

  async create(student, school, learnerProgram) {
    const { name, email, password, specialty } = student;
    const emailPattern = email.replace(/[\\%_*]/g, '\\$&');
    const { data: existingUser, error: checkError } = await supabaseAdmin
      .from('profiles')
      .select('id, school_id')
      .ilike('email', emailPattern)
      .maybeSingle();
    if (checkError) return { success: false, error: 'Could not check whether this email is already registered.' };
    if (existingUser) {
      return { success: true, skipped: true, ...(existingUser.school_id === school.id ? { userId: existingUser.id } : {}) };
    }

    const { data: authData, error: authError } = await supabaseAdmin.auth.admin.createUser({
      email, password, email_confirm: true,
    });
    if (authError || !authData.user) {
      return { success: false, error: authError?.message ?? 'Failed to create user.' };
    }
    const profile = {
      id: authData.user.id,
      email,
      full_name: name,
      study_year: 1,
      specialization_interest: specialty,
      phone_number: null,
      sms_consent: false,
      role: 'student',
      school_id: school.id,
      learner_program: learnerProgram,
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    };
    // A response can be lost after commit. Only roll back a newly created auth
    // record after an explicit request rejection and an independent absence check.
    let rejected = false;
    try {
      const result = await supabaseAdmin.from('profiles').insert(profile);
      if (!result.error) return {success:true, userId:profile.id};
      rejected = result.status >= 400 && result.status < 500 && result.status !== 408;
    } catch {
      // Reconcile the exact new ID below before deciding how to report the row.
    }
    const uncertain = { success:false, error:'Could not confirm the student profile. Check this account before retrying.' };
    try {
      const {data: saved, error} = await supabaseAdmin.from('profiles')
        .select('id, email, full_name, role, school_id, learner_program, specialization_interest')
        .eq('id', profile.id).maybeSingle();
      if (error) return uncertain;
      if (saved) {
        const matched = saved.id === profile.id && saved.role === 'student' && saved.school_id === school.id
          && saved.email?.toLowerCase() === email.toLowerCase() && saved.full_name === name
          && saved.learner_program === learnerProgram && saved.specialization_interest === specialty;
        return matched ? {success:true, userId:profile.id} : uncertain;
      }
      if (!rejected) return uncertain;
      const { error: rollbackError } = await supabaseAdmin.auth.admin.deleteUser(profile.id);
      return rollbackError ? uncertain : {success:false,error:'Could not save the student profile.'};
    } catch {
      return uncertain;
    }
  },
}));
