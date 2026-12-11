import { Router } from 'express';
import multer from 'multer';
import { randomUUID } from 'node:crypto';
import { publicSupabase, supabase } from '../config/supabase.js';
import { authenticate, requireRole } from '../middleware/auth.js';

const router = Router();
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 10 * 1024 * 1024 },
  fileFilter: (_req, file, done) => {
    if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.mimetype)) {
      const error = new Error('Upload a JPG, PNG, or WebP image.');
      error.status = 400;
      return done(error);
    }
    done(null, true);
  }
});
const complaintBucket = process.env.SUPABASE_STORAGE_BUCKET_COMPLAINTS || 'complaint-photos';
const completionBucket = process.env.SUPABASE_STORAGE_BUCKET_COMPLETIONS || 'completion-photos';

function fail(res, error, status = 400) {
  return res.status(status).json({ error: error?.message || 'Request failed.' });
}
async function notify(userId, complaintId, type, message) {
  const { error } = await supabase.from('notifications').insert({ user_id: userId, complaint_id: complaintId, type, message });
  if (error) throw error;
}
async function signedUrl(bucket, path) {
  const { data, error } = await supabase.storage.from(bucket).createSignedUrl(path, 60 * 60);
  if (error) throw error;
  return data.signedUrl;
}
async function enrichComplaint(row) {
  const [complaintPhoto, assignmentResult, completionResult, reviewsResult] = await Promise.all([
    signedUrl(complaintBucket, row.photo_path),
    supabase.from('assignments').select('id,worker_id,status,assigned_at').eq('complaint_id', row.id).order('assigned_at', { ascending: false }),
    supabase.from('completion_photos').select('*').eq('complaint_id', row.id).order('created_at', { ascending: false }),
    supabase.from('reviews').select('*').eq('complaint_id', row.id).order('created_at', { ascending: false })
  ]);
  if (assignmentResult.error) throw assignmentResult.error;
  if (completionResult.error) throw completionResult.error;
  if (reviewsResult.error) throw reviewsResult.error;
  const workerIds = [...new Set(assignmentResult.data.map((item) => item.worker_id))];
  const { data: workers, error: workersError } = workerIds.length
    ? await supabase.from('profiles').select('id,full_name,email').in('id', workerIds)
    : { data: [], error: null };
  if (workersError) throw workersError;
  const workerById = new Map(workers.map((worker) => [worker.id, worker]));
  const assignments = assignmentResult.data.map((item) => ({ ...item, profiles: workerById.get(item.worker_id) || null }));
  const completions = await Promise.all(completionResult.data.map(async (photo) => ({
    ...photo, photo_url: await signedUrl(completionBucket, photo.photo_path)
  })));
  return { ...row, photo_url: complaintPhoto, assignments, completion_photos: completions, reviews: reviewsResult.data };
}
async function getComplaint(id) {
  const { data, error } = await supabase.from('complaints').select('*').eq('id', id).single();
  if (error) throw error;
  return data;
}
async function canAccessComplaint(user, complaint) {
  if (user.role === 'admin' || complaint.user_id === user.id) return true;
  if (user.role !== 'worker') return false;
  const { data, error } = await supabase.from('assignments').select('id').eq('complaint_id', complaint.id).eq('worker_id', user.id)
    .in('status', ['assigned', 'in_progress', 'awaiting_review', 'completed', 'rejected']).limit(1);
  if (error) throw error;
  return data.length > 0;
}

router.post('/auth/register', async (req, res, next) => {
  try {
    const { email, password, fullName, role = 'user' } = req.body || {};
    if (!email || typeof password !== 'string' || password.length < 8 || !fullName?.trim() || !['user', 'worker'].includes(role)) {
      return res.status(400).json({ error: 'Provide a name, valid email, password (at least 8 characters), and user or worker role.' });
    }
    const { data, error } = await publicSupabase.auth.signUp({
      email, password, options: { data: { full_name: fullName.trim(), role } }
    });
    if (error) return fail(res, error);
    if (!data.user) return res.status(400).json({ error: 'Account could not be created.' });
    res.status(201).json({ message: 'Account created. Sign in to continue; confirm your email if your Supabase project requires it.' });
  } catch (error) { next(error); }
});

router.post('/auth/login', async (req, res, next) => {
  try {
    const { email, password } = req.body || {};
    if (!email || !password) return res.status(400).json({ error: 'Email and password are required.' });
    const { data, error } = await publicSupabase.auth.signInWithPassword({ email, password });
    if (error) return fail(res, error, 401);
    const { data: profile, error: profileError } = await supabase.from('profiles').select('id,email,full_name,role').eq('id', data.user.id).single();
    if (profileError) return fail(res, profileError, 403);
    res.json({ accessToken: data.session.access_token, user: profile });
  } catch (error) { next(error); }
});

router.use(authenticate);
router.get('/me', (req, res) => res.json({ user: req.user }));

router.get('/notifications', async (req, res, next) => {
  try {
    const { data, error } = await supabase.from('notifications').select('*').eq('user_id', req.user.id).order('created_at', { ascending: false }).limit(50);
    if (error) throw error;
    res.json(data);
  } catch (error) { next(error); }
});
router.patch('/notifications/:id/read', async (req, res, next) => {
  try {
    const { data, error } = await supabase.from('notifications').update({ read_at: new Date().toISOString() }).eq('id', req.params.id).eq('user_id', req.user.id).select().single();
    if (error) throw error;
    res.json(data);
  } catch (error) { next(error); }
});

router.get('/complaints', async (req, res, next) => {
  try {
    let query = supabase.from('complaints').select('*').order('created_at', { ascending: false });
    if (req.user.role === 'user') query = query.eq('user_id', req.user.id);
    if (req.user.role === 'worker') {
      const { data: assignments, error } = await supabase.from('assignments').select('complaint_id').eq('worker_id', req.user.id)
        .in('status', ['assigned', 'in_progress', 'awaiting_review', 'completed', 'rejected']);
      if (error) throw error;
      const ids = assignments.map((item) => item.complaint_id);
      if (!ids.length) return res.json([]);
      query = query.in('id', ids);
    }
    const { data, error } = await query;
    if (error) throw error;
    res.json(await Promise.all(data.map(enrichComplaint)));
  } catch (error) { next(error); }
});
router.get('/complaints/:id', async (req, res, next) => {
  try {
    const complaint = await getComplaint(req.params.id);
    if (!await canAccessComplaint(req.user, complaint)) return res.status(403).json({ error: 'You cannot view this complaint.' });
    res.json(await enrichComplaint(complaint));
  } catch (error) { next(error); }
});
router.post('/complaints', requireRole('user'), upload.single('photo'), async (req, res, next) => {
  try {
    const { description, latitude, longitude } = req.body;
    const lat = Number(latitude), lng = Number(longitude);
    if (!req.file || !description?.trim() || !Number.isFinite(lat) || lat < -90 || lat > 90 || !Number.isFinite(lng) || lng < -180 || lng > 180) {
      return res.status(400).json({ error: 'Description, photo, and valid GPS coordinates are required.' });
    }
    const id = randomUUID();
    const path = `${req.user.id}/${id}-${randomUUID()}`;
    const { error: storageError } = await supabase.storage.from(complaintBucket).upload(path, req.file.buffer, { contentType: req.file.mimetype, upsert: false });
    if (storageError) throw storageError;
    const { data, error } = await supabase.from('complaints').insert({
      id, user_id: req.user.id, description: description.trim(), photo_path: path, latitude: lat, longitude: lng
    }).select().single();
    if (error) {
      await supabase.storage.from(complaintBucket).remove([path]);
      throw error;
    }
    const { data: admins, error: adminError } = await supabase.from('profiles').select('id').eq('role', 'admin');
    if (adminError) throw adminError;
    await Promise.all(admins.map((admin) => notify(admin.id, id, 'new_complaint', `New garbage complaint from ${req.user.full_name}.`)));
    res.status(201).json(await enrichComplaint(data));
  } catch (error) { next(error); }
});

router.get('/admin/summary', requireRole('admin'), async (_req, res, next) => {
  try {
    const [users, workers, complaints] = await Promise.all([
      supabase.from('profiles').select('id', { count: 'exact', head: true }).eq('role', 'user'),
      supabase.from('workers').select('id', { count: 'exact', head: true }),
      supabase.from('complaints').select('status')
    ]);
    for (const result of [users, workers, complaints]) if (result.error) throw result.error;
    const rows = complaints.data;
    res.json({
      users: users.count || 0, workers: workers.count || 0, total: rows.length,
      pending: rows.filter((item) => ['pending', 'assigned', 'in_progress'].includes(item.status)).length,
      completed: rows.filter((item) => item.status === 'completed').length,
      rejected: rows.filter((item) => item.status === 'rejected').length
    });
  } catch (error) { next(error); }
});
router.get('/admin/workers', requireRole('admin'), async (_req, res, next) => {
  try {
    const { data, error } = await supabase.from('workers').select('id,phone,availability,profiles:profiles(full_name,email)').order('created_at');
    if (error) throw error;
    res.json(data);
  } catch (error) { next(error); }
});
router.post('/complaints/:id/assign', requireRole('admin'), async (req, res, next) => {
  try {
    const { workerId } = req.body || {};
    if (!workerId) return res.status(400).json({ error: 'Select a worker.' });
    const complaint = await getComplaint(req.params.id);
    if (['completed'].includes(complaint.status)) return res.status(409).json({ error: 'Completed complaints cannot be reassigned.' });
    const { data: worker, error: workerError } = await supabase.from('workers').select('id,profiles:profiles(full_name)').eq('id', workerId).single();
    if (workerError) throw workerError;
    const { error: oldError } = await supabase.from('assignments').update({ status: 'reassigned', updated_at: new Date().toISOString() })
      .eq('complaint_id', complaint.id).in('status', ['assigned', 'in_progress', 'awaiting_review']);
    if (oldError) throw oldError;
    const { error } = await supabase.from('assignments').insert({ complaint_id: complaint.id, worker_id: workerId, assigned_by: req.user.id });
    if (error) throw error;
    const { error: statusError } = await supabase.from('complaints').update({ status: 'assigned' }).eq('id', complaint.id);
    if (statusError) throw statusError;
    await Promise.all([
      notify(workerId, complaint.id, 'task_assigned', `A complaint has been assigned to you: ${complaint.description.slice(0, 100)}`),
      notify(complaint.user_id, complaint.id, 'worker_assigned', `A worker has been assigned to complaint ${complaint.id.slice(0, 8)}.`)
    ]);
    res.json({ message: 'Worker assigned.' });
  } catch (error) { next(error); }
});

router.post('/complaints/:id/start', requireRole('worker'), async (req, res, next) => {
  try {
    const complaint = await getComplaint(req.params.id);
    const { data: assignment, error } = await supabase.from('assignments').select('id')
      .eq('complaint_id', complaint.id).eq('worker_id', req.user.id).eq('status', 'assigned').order('assigned_at', { ascending: false }).limit(1).maybeSingle();
    if (error) throw error;
    if (!assignment || complaint.status !== 'assigned') return res.status(409).json({ error: 'This task is not currently available to start.' });
    const { error: assignmentError } = await supabase.from('assignments').update({ status: 'in_progress', updated_at: new Date().toISOString() }).eq('id', assignment.id);
    if (assignmentError) throw assignmentError;
    const { error: complaintError } = await supabase.from('complaints').update({ status: 'in_progress' }).eq('id', complaint.id);
    if (complaintError) throw complaintError;
    res.json({ message: 'Task marked in progress.' });
  } catch (error) { next(error); }
});

router.post('/complaints/:id/complete', requireRole('worker'), upload.single('photo'), async (req, res, next) => {
  try {
    const complaint = await getComplaint(req.params.id);
    const { data: assignment, error: assignmentError } = await supabase.from('assignments').select('id')
      .eq('complaint_id', complaint.id).eq('worker_id', req.user.id).in('status', ['assigned', 'in_progress']).order('assigned_at', { ascending: false }).limit(1).maybeSingle();
    if (assignmentError) throw assignmentError;
    if (!assignment) return res.status(403).json({ error: 'This task is not currently assigned to you.' });
    const lat = Number(req.body.latitude), lng = Number(req.body.longitude);
    if (!req.file || !Number.isFinite(lat) || lat < -90 || lat > 90 || !Number.isFinite(lng) || lng < -180 || lng > 180) {
      return res.status(400).json({ error: 'Completion photo and valid GPS coordinates are required.' });
    }
    const path = `${req.user.id}/${complaint.id}-${randomUUID()}`;
    const { error: storageError } = await supabase.storage.from(completionBucket).upload(path, req.file.buffer, { contentType: req.file.mimetype, upsert: false });
    if (storageError) throw storageError;
    const { error } = await supabase.from('completion_photos').insert({ complaint_id: complaint.id, worker_id: req.user.id, photo_path: path, latitude: lat, longitude: lng });
    if (error) {
      await supabase.storage.from(completionBucket).remove([path]);
      throw error;
    }
    const { error: statusError } = await supabase.from('complaints').update({ status: 'awaiting_review' }).eq('id', complaint.id);
    if (statusError) throw statusError;
    const { error: assignmentStatusError } = await supabase.from('assignments').update({ status: 'awaiting_review', updated_at: new Date().toISOString() }).eq('id', assignment.id);
    if (assignmentStatusError) throw assignmentStatusError;
    await notify(complaint.user_id, complaint.id, 'completion_submitted', 'A worker submitted completion proof. Please review the before and after photos.');
    res.status(201).json({ message: 'Completion proof submitted for user review.' });
  } catch (error) { next(error); }
});
router.patch('/complaints/:id/status', requireRole('admin'), async (req, res, next) => {
  try {
    const complaint = await getComplaint(req.params.id);
    if (req.body?.status !== 'pending' || complaint.status !== 'rejected') {
      return res.status(409).json({ error: 'Administrators can reopen rejected complaints; task progress and completion statuses are controlled by the worker and resident review.' });
    }
    const { error: assignmentError } = await supabase.from('assignments').update({ status: 'reassigned', updated_at: new Date().toISOString() })
      .eq('complaint_id', complaint.id).eq('status', 'rejected');
    if (assignmentError) throw assignmentError;
    const { error } = await supabase.from('complaints').update({ status: 'pending' }).eq('id', complaint.id);
    if (error) throw error;
    await notify(complaint.user_id, complaint.id, 'complaint_reopened', 'An administrator reopened your complaint for follow-up.');
    res.json({ message: 'Complaint reopened and returned to the pending queue.' });
  } catch (error) { next(error); }
});
router.post('/complaints/:id/review', requireRole('user'), async (req, res, next) => {
  try {
    const complaint = await getComplaint(req.params.id);
    if (complaint.user_id !== req.user.id) return res.status(403).json({ error: 'You can only review your own complaints.' });
    if (complaint.status !== 'awaiting_review') return res.status(409).json({ error: 'This complaint is not waiting for review.' });
    const { decision, reason } = req.body || {};
    if (!['accepted', 'rejected'].includes(decision) || (decision === 'rejected' && (!reason?.trim() || reason.trim().length < 3))) {
      return res.status(400).json({ error: 'Choose accept, or provide a reason of at least 3 characters to reject.' });
    }
    const { error } = await supabase.from('reviews').insert({ complaint_id: complaint.id, user_id: req.user.id, decision, reason: decision === 'rejected' ? reason.trim() : null });
    if (error) throw error;
    const status = decision === 'accepted' ? 'completed' : 'rejected';
    const { error: updateError } = await supabase.from('complaints').update({ status }).eq('id', complaint.id);
    if (updateError) throw updateError;
    const { data: assignment, error: assignmentError } = await supabase.from('assignments').select('worker_id')
      .eq('complaint_id', complaint.id).eq('status', 'awaiting_review').order('assigned_at', { ascending: false }).limit(1).maybeSingle();
    if (assignmentError) throw assignmentError;
    if (assignment) {
      const { error: assignmentUpdateError } = await supabase.from('assignments').update({ status, updated_at: new Date().toISOString() })
        .eq('complaint_id', complaint.id).eq('worker_id', assignment.worker_id).eq('status', 'awaiting_review');
      if (assignmentUpdateError) throw assignmentUpdateError;
      await notify(assignment.worker_id, complaint.id, `work_${decision}`, decision === 'accepted' ? 'The user accepted your completed work.' : `The user rejected your work: ${reason.trim()}`);
    }
    if (decision === 'rejected') {
      const { data: admins, error: adminError } = await supabase.from('profiles').select('id').eq('role', 'admin');
      if (adminError) throw adminError;
      await Promise.all(admins.map((admin) => notify(admin.id, complaint.id, 'work_rejected', `User feedback: ${reason.trim()}`)));
    }
    res.json({ message: decision === 'accepted' ? 'Work accepted. Thank you for your feedback.' : 'Work rejected and the administrator has been notified.' });
  } catch (error) { next(error); }
});

export { upload };
export default router;
