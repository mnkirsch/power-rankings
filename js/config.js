// ═══════════════════════════════════════════════
//  CONFIG — update these before deploying
// ═══════════════════════════════════════════════

const CONFIG = {
  supabaseUrl:  'https://edrmasdqceghodetpfhn.supabase.co',
  supabaseKey:  'sb_publishable_mcogOpqB4L74wKDTEVFcQg_ewO3NY88',

  // Who is commissioner lives in the database (app_admins), not here, so it
  // can't be read off this public file. See README → Sign-in setup.

  leagueIds: [
    '1348027616598188032',
    '1347776591261880320',
  ],
};

const SLEEPER_BASE = 'https://api.sleeper.app/v1';
const SLEEPER_CDN  = 'https://sleepercdn.com/avatars/thumbs/';
