import { publicSupabase, supabase } from '../config/supabase.js';

export async function authenticate(req, res, next) {
  try {
    const token = req.get('authorization')?.replace(/^Bearer\s+/i, '');
    if (!token) return res.status(401).json({ error: 'Authentication required.' });
    const { data, error } = await publicSupabase.auth.getUser(token);
    if (error || !data.user) return res.status(401).json({ error: 'Invalid or expired session.' });
    const { data: profile, error: profileError } = await supabase
      .from('profiles').select('id,email,full_name,role').eq('id', data.user.id).single();
    if (profileError) return next(profileError);
    req.user = profile;
    next();
  } catch (error) {
    next(error);
  }
}

export function requireRole(...roles) {
  return (req, res, next) => {
    if (!req.user || !roles.includes(req.user.role)) return res.status(403).json({ error: 'You do not have permission to perform this action.' });
    next();
  };
}
