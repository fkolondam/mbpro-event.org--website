// Serializes all Sheet operations, including HTTP exports. No operation starts during
// a pending row migration. A failed/ambiguous migration fails closed until reconciled.
export async function withSheetMutex(env, fn, fallback, maintenance=false) {
  const db=env.REGISTRATION_DB;
  if(!env.GOOGLE_SHEETS_TARGETS)return fn();
  const owner=crypto.randomUUID();
  const claim=await db.prepare(`INSERT INTO registration_sheet_mutex(id,owner,expires_at)
   SELECT 1,?,unixepoch()+1800 WHERE (?=1 OR NOT EXISTS(
     SELECT 1 FROM registration_sheet_maintenance WHERE state IN ('requested','deleting','blocked')))
   ON CONFLICT(id) DO UPDATE SET owner=excluded.owner,expires_at=excluded.expires_at
   WHERE registration_sheet_mutex.expires_at<unixepoch() RETURNING owner`).bind(owner,maintenance?1:0).first();
  if(!claim)return typeof fallback==='function'?fallback():fallback;
  try {
    if(!maintenance&&await db.prepare("SELECT 1 FROM registration_sheet_maintenance WHERE state IN ('requested','deleting','blocked') LIMIT 1").first())
      return typeof fallback==='function'?fallback():fallback;
    return await fn();
  } finally { await db.prepare('DELETE FROM registration_sheet_mutex WHERE id=1 AND owner=?').bind(owner).run(); }
}
