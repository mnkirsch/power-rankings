// ═══════════════════════════════════════════════
//  AUTH — login / logout / session / routing
// ═══════════════════════════════════════════════

let currentUser    = null;
let currentLeague  = null;
let leagueData     = null;
let currentWeek    = 1;
let isCommissioner = false;

// ── INIT ─────────────────────────────────────────────────────────────────────
// Sign-in is Supabase Auth (Google or an emailed link). The session is kept in
// this browser, so people sign in once per device. Each sign-in is then linked
// to one Sleeper account, approved once by the commissioner; the database only
// accepts writes made as that linked account.

let authUser = null;

window.addEventListener('DOMContentLoaded', async () => {
  if (CONFIG.supabaseUrl === 'YOUR_SUPABASE_URL') {
    revealApp();
    showLoginScreen();
    showErr('login-err', 'Setup Required', 'Add your Supabase credentials to js/config.js — see README.md.');
    return;
  }
  let session = null;
  try {
    const sb = getSB();
    ({ data: { session } } = await sb.auth.getSession());
    sb.auth.onAuthStateChange((event) => {
      if (event === 'SIGNED_OUT') resetToLogin();
    });
  } catch (e) { console.error('Supabase init failed', e); }

  revealApp();
  if (session) await afterSignIn(session.user);
  else showLoginScreen();
});

function revealApp() {
  document.getElementById('loading').style.display = 'none';
  document.getElementById('app').style.display = 'block';
}

// Where Google or the email link sends people back to: this page, minus any
// leftover sign-in fragments.
function returnUrl() {
  return window.location.origin + window.location.pathname;
}

// ── STEP 1: SIGN IN ───────────────────────────────────────────────────────────

async function signInWithGoogle() {
  clearErr('login-err');
  const { error } = await getSB().auth.signInWithOAuth({
    provider: 'google',
    options: { redirectTo: returnUrl() },
  });
  if (error) showErr('login-err', 'Google sign-in failed', esc(error.message));
}

async function sendEmailLink() {
  clearErr('login-err'); hide('login-ok');
  const email = document.getElementById('login-email').value.trim();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    showErr('login-err', 'Check the email', 'Enter the address you want the link sent to.');
    return;
  }
  const btn = document.getElementById('email-btn');
  btn.disabled = true; btn.textContent = 'Sending…';
  const { error } = await getSB().auth.signInWithOtp({
    email,
    options: { emailRedirectTo: returnUrl() },
  });
  btn.disabled = false; btn.textContent = 'Send link';
  if (error) {
    // Supabase's built-in mailer only sends to the project team until a
    // custom SMTP sender is set up (see README → Sign-in setup).
    const msg = error.code === 'email_address_not_authorized'
      ? 'Email links aren\'t switched on for this address yet. Use Continue with Google, or ask the commissioner.'
      : error.code === 'over_email_send_rate_limit'
        ? 'Too many links sent in the last hour. Try Google, or wait a bit.'
        : esc(error.message);
    showErr('login-err', 'Couldn\'t send the link', msg);
    return;
  }
  const ok = document.getElementById('login-ok');
  ok.textContent = `Link sent to ${email}. Open it on this device to sign in.`;
  ok.style.display = 'block';
}

// ── STEP 2: WHICH SLEEPER ACCOUNT IS THIS? ───────────────────────────────────

async function afterSignIn(user) {
  authUser = user;
  // Clean the sign-in tokens out of the address bar.
  if (window.location.hash.includes('access_token') || window.location.search.includes('code=')) {
    history.replaceState(null, '', returnUrl());
  }
  try {
    const sb = getSB();
    const [{ data: link, error: linkErr }, { data: comm }] = await Promise.all([
      sb.from('member_links').select('*').eq('auth_user_id', user.id).maybeSingle(),
      sb.rpc('is_commissioner'),
    ]);
    if (linkErr) throw linkErr;
    isCommissioner = comm === true;

    // The commissioner approves their own link; nobody else can.
    if (link?.status === 'pending' && isCommissioner) {
      const { error } = await sb.from('member_links')
        .update({ status: 'approved', decided_at: new Date().toISOString() })
        .eq('auth_user_id', user.id);
      if (error) throw error;
      link.status = 'approved';
    }

    if (link?.status === 'approved') {
      await enterAsSleeperUser(link.sleeper_user_id);
    } else {
      showClaimScreen(link);
    }
  } catch (e) {
    showClaimScreen(null);
    showErr('claim-err', 'Error', esc(e.message));
  }
}

function showClaimScreen(link) {
  showLoginScreen();
  hide('signin-card');
  show('claim-card');
  document.getElementById('claim-email').textContent = authUser?.email || 'your account';
  clearErr('claim-err');
  if (link?.status === 'pending') {
    hide('claim-form'); show('claim-pending');
    document.getElementById('claim-pending-text').textContent =
      `You asked to link @${link.sleeper_username || link.sleeper_user_id}. ` +
      `Once the commissioner approves it, you're in for good on this device.`;
  } else {
    show('claim-form'); hide('claim-pending');
    if (link?.status === 'rejected') {
      showErr('claim-err', 'Not approved', 'The commissioner didn\'t approve that team. Check your Sleeper @handle and try again.');
    }
  }
}

async function refreshSignIn() {
  const { data: { session } } = await getSB().auth.getSession();
  if (session) await afterSignIn(session.user); else resetToLogin();
}

async function requestTeamLink() {
  const uname = document.getElementById('login-uname').value.trim();
  if (!uname) { showErr('claim-err', 'Required', 'Enter your Sleeper @handle.'); return; }
  const btn = document.getElementById('claim-btn');
  btn.disabled = true; btn.textContent = 'Checking…';
  clearErr('claim-err');
  try {
    const user = await getUser(uname);
    const leagues = await leaguesFor(user);
    if (!leagues.length) throw new Error('not_in_league');

    const sb = getSB();
    // Clear an earlier rejected request before asking again.
    await sb.from('member_links').delete().eq('auth_user_id', authUser.id).neq('status', 'approved');
    const { error } = await sb.from('member_links').insert({
      sleeper_user_id:  user.user_id,
      sleeper_username: user.username,
      display_name:     user.display_name || user.username,
    });
    if (error) throw error;
    await refreshSignIn();
  } catch (e) {
    if (e.message === 'not_found' || e.message.includes('404')) {
      showErr('claim-err', 'Username Not Found',
        `No Sleeper account for "@${esc(uname)}". Check the spelling — it's the @handle in your Sleeper profile.`);
    } else if (e.message === 'not_in_league') {
      showErr('claim-err', 'Not In League', `That account isn't in either of the two leagues this app covers.`);
    } else {
      showErr('claim-err', 'Error', esc(e.message));
    }
  }
  btn.disabled = false; btn.textContent = 'Link my team';
}

async function withdrawTeamLink() {
  await getSB().from('member_links').delete().eq('auth_user_id', authUser.id).neq('status', 'approved');
  showClaimScreen(null);
}

// ── STEP 3: LOAD THE LEAGUE ───────────────────────────────────────────────────

async function leaguesFor(user) {
  const memberOf = [];
  for (const id of CONFIG.leagueIds) {
    try {
      const users = await getLeagueUsers(id);
      if (users?.find(u => u.user_id === user.user_id)) {
        const info = await getLeague(id);
        memberOf.push({ id, name: info.name, info, users });
      }
    } catch {}
  }
  return memberOf;
}

async function enterAsSleeperUser(sleeperUserId) {
  showLoginScreen();
  hide('signin-card'); hide('claim-card');
  try {
    currentUser = await getUser(sleeperUserId);
    const nflState = await getNFLState();
    currentWeek = nflState.week || 1;
    const memberOf = await leaguesFor(currentUser);
    if (!memberOf.length) throw new Error('not_in_league');
    if (memberOf.length === 1) await loadLeague(memberOf[0]);
    else renderLeaguePicker(memberOf);
  } catch (e) {
    show('claim-card'); hide('claim-form'); hide('claim-pending');
    document.getElementById('claim-email').textContent = authUser?.email || 'your account';
    showErr('claim-err', 'Couldn\'t load your league',
      e.message === 'not_in_league'
        ? 'Your linked Sleeper account isn\'t in either league anymore. Ask the commissioner to unlink it.'
        : esc(e.message));
  }
}

function renderLeaguePicker(leagues) {
  const opts = document.getElementById('league-opts');
  opts.innerHTML = '';
  leagues.forEach(l => {
    const d = document.createElement('div');
    d.className = 'league-opt';
    d.innerHTML = `${avatarDiv(l.info.avatar, 'lo-av', 38)}
      <div>
        <div class="lo-name">${esc(l.name)}</div>
        <div class="lo-meta">${l.info.total_rosters} teams · ${(l.info.sport||'NFL').toUpperCase()} ${l.info.season}</div>
      </div>`;
    d.onclick = () => loadLeague(l);
    opts.appendChild(d);
  });
  document.getElementById('league-picker').style.display = 'block';
}

async function loadLeague(league) {
  try {
    const [rosters, users] = await Promise.all([
      getLeagueRosters(league.id),
      league.users || getLeagueUsers(league.id),
    ]);
    const um = buildUsersMap(users);
    const sr = sortedRosters(rosters);
    currentLeague = league;
    leagueData = { rosters, users, um, sr };

    // Load active week from Supabase (overrides Sleeper's API)
    try {
      const settings = await getLeagueSettings(league.id);
      if (settings?.active_week !== undefined) {
        currentWeek = settings.active_week;
      } else {
        // No settings row yet — the commissioner's visit creates one (week 0)
        if (isCommissioner) await saveLeagueSettings(league.id, 0);
        currentWeek = 0;
      }
    } catch { currentWeek = 0; }

    enterApp();
  } catch(e) {
    show('claim-card'); hide('claim-form'); hide('claim-pending');
    showErr('claim-err', 'Load Error', esc(e.message));
  }
}

function enterApp() {
  document.getElementById('league-chip').textContent = currentLeague.name;
  const uav = document.getElementById('user-chip-av');
  if (currentUser.avatar) {
    uav.innerHTML = `<img src="${SLEEPER_CDN}${currentUser.avatar}" onerror="this.parentElement.innerHTML='👤'" style="width:100%;height:100%;object-fit:cover"/>`;
  }
  document.getElementById('user-chip-name').textContent = currentUser.display_name || currentUser.username;

  // Show commissioner nav item
  const commBtn = document.getElementById('comm-nav-btn');
  if (commBtn) commBtn.style.display = isCommissioner ? 'inline-block' : 'none';

  showMainScreen();
  switchPage('home', document.querySelector('.tnav-item'));
}

// ── LOGOUT ────────────────────────────────────────────────────────────────────

async function logout() {
  try { await getSB().auth.signOut(); } catch {}
  resetToLogin();
}

function resetToLogin() {
  currentUser = null; currentLeague = null; leagueData = null; isCommissioner = false; authUser = null;
  if (typeof playersCache !== 'undefined') { playersCache = null; matchupsCache = null; }
  if (typeof historyChart !== 'undefined' && historyChart) { historyChart.destroy(); historyChart = null; }
  if (typeof currentProposalId !== 'undefined') currentProposalId = null;
  document.getElementById('login-uname').value = '';
  document.getElementById('league-picker').style.display = 'none';
  clearErr('login-err'); clearErr('claim-err'); hide('login-ok');
  show('signin-card'); hide('claim-card');
  showLoginScreen();
}

// ── SCREEN / PAGE ROUTING ─────────────────────────────────────────────────────

function showLoginScreen() {
  document.querySelectorAll('.screen').forEach(s => s.classList.remove('active'));
  document.getElementById('screen-login').classList.add('active');
}

function showMainScreen() {
  document.querySelectorAll('.screen').forEach(s => s.classList.remove('active'));
  document.getElementById('screen-main').classList.add('active');
}

function switchPage(name, btn) {
  // Update nav
  document.querySelectorAll('.tnav-item').forEach(n => n.classList.remove('active'));
  if (btn) btn.classList.add('active');

  // Swap page
  document.querySelectorAll('.page').forEach(p => {
    p.classList.remove('active');
    p.style.display = 'none';
  });
  const pg = document.getElementById(`page-${name}`);
  if (pg) { pg.style.display = 'block'; pg.classList.add('active'); }

  // Load data
  if      (name === 'home')          renderHomePage();
  else if (name === 'vote')          renderVotePage();
  else if (name === 'rankings')      renderRankingsPage();
  else if (name === 'summary')       renderSummaryPage();
  else if (name === 'teams')         renderTeamsPage();
  else if (name === 'proposals')     renderProposalsPage();
  else if (name === 'leaguehistory') renderLeagueHistoryPage();
  else if (name === 'commissioner')  renderCommissionerPage();

  // Scroll to top
  window.scrollTo(0, 0);
}

// ── SHARED UI ─────────────────────────────────────────────────────────────────

function showErr(elId, title, msg) {
  const el = document.getElementById(elId);
  if (!el) return;
  el.innerHTML = `<strong>${title}</strong> ${msg}`;
  el.style.display = 'block';
}
function clearErr(elId) {
  const el = document.getElementById(elId);
  if (el) { el.style.display = 'none'; el.innerHTML = ''; }
}
function showToast(msg, isErr = false) {
  const t = document.getElementById('toast');
  t.textContent = msg;
  t.className = 'toast' + (isErr ? ' err' : '');
  t.classList.add('show');
  setTimeout(() => t.classList.remove('show'), 3000);
}
function show(id) { const el = document.getElementById(id); if (el) el.style.display = ''; }
function hide(id) { const el = document.getElementById(id); if (el) el.style.display = 'none'; }

function timeAgo(dateStr) {
  const diff = Date.now() - new Date(dateStr).getTime();
  const m = Math.floor(diff / 60000);
  if (m < 1)   return 'just now';
  if (m < 60)  return `${m}m ago`;
  const h = Math.floor(m / 60);
  if (h < 24)  return `${h}h ago`;
  const d = Math.floor(h / 24);
  return `${d}d ago`;
}
