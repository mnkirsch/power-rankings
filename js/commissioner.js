// ═══════════════════════════════════════════════
//  COMMISSIONER PAGE
// ═══════════════════════════════════════════════

async function renderCommissionerPage() {
  if (!isCommissioner) return;

  const wrap = document.getElementById('comm-content');
  wrap.innerHTML = '<div class="spinner" style="margin:40px auto"></div>';

  try {
    const leagueBlocks = [];
    for (const id of CONFIG.leagueIds) {
      try {
        const [info, proposals, settings] = await Promise.all([
          getLeague(id),
          getSB().from('proposals')
            .select('*, proposal_votes(*), proposal_replies(count)')
            .eq('league_id', id)
            .order('created_at', { ascending: false })
            .then(r => {
              return (r.data || []).map(p => ({
                ...p,
                _yesCount: (p.proposal_votes || []).filter(v => v.vote === 'yes').length,
                _noCount:  (p.proposal_votes || []).filter(v => v.vote === 'no').length,
              }));
            }),
          getLeagueSettings(id),
        ]);
        leagueBlocks.push({ id, info, proposals, settings });
      } catch {}
    }

    wrap.innerHTML = '';
    wrap.appendChild(await buildTeamLinksBlock());
    leagueBlocks.forEach(({ id: leagueId, info, proposals, settings }) => {
      const activeWeek = settings?.active_week ?? 0;
      const block = document.createElement('div');
      block.className = 'comm-league-block';
      block.innerHTML = `
        <div class="comm-league-name">${esc(info.name)}</div>

        <!-- Import History -->
        <div class="comm-controls" style="margin-bottom:16px">
          <div class="comm-controls-title">Historical Data Import</div>
          <p style="font-size:12px;color:var(--text2);margin-bottom:12px;line-height:1.6">
            Fetches all matchup data back to 2018 from Sleeper and stores it for the History page.
            Takes 2–5 minutes. Only needs to run once — or again at season end to add the latest season.
          </p>
          <button class="btn-put-vote" id="import-btn-${leagueId}"
            onclick="runHistoricalImport('${leagueId}', '${leagueId}')">
            Import History
          </button>
          <div id="import-log-${leagueId}" class="import-log" style="display:none"></div>
        </div>
        <div class="comm-controls">
          <div class="comm-controls-title">Season Controls</div>
          <div class="comm-controls-row">
            <div class="comm-controls-info">
              <div class="comm-controls-label">Active Week</div>
              <div class="comm-controls-value">${weekLabel(activeWeek)}</div>
            </div>
            <div class="comm-controls-actions">
              <input type="number" class="deadline-input" id="week-input-${leagueId}"
                min="0" max="18" value="${activeWeek}" style="width:70px;text-align:center"/>
              <button class="btn-put-vote" onclick="setActiveWeek('${leagueId}')">Set Week</button>
            </div>
          </div>
          <div class="comm-controls-row" style="margin-top:8px">
            <div class="comm-controls-info">
              <div class="comm-controls-label">Reset Votes</div>
              <div class="comm-controls-meta">Clears all power ranking votes for the active week</div>
            </div>
            <button class="btn-reset-votes" onclick="resetWeekVotes('${leagueId}', ${activeWeek})">
              Reset ${weekLabel(activeWeek)}
            </button>
          </div>
        </div>

        <!-- Proposals -->
        <div class="section-label" style="margin-top:20px">Proposals</div>
        ${proposals.length
          ? proposals.map(p => buildCommProposalRow(p)).join('')
          : `<div class="comm-empty">No proposals yet.</div>`}`;
      wrap.appendChild(block);
    });

  } catch(e) {
    wrap.innerHTML = `<div class="empty-state">Error: ${e.message}</div>`;
  }
}

// ── TEAM LINKS ────────────────────────────────────────────────────────────────
// Each sign-in asks once to speak for a Sleeper account. Approving it is what
// lets that person vote and post as that team.

async function buildTeamLinksBlock() {
  const block = document.createElement('div');
  block.className = 'comm-league-block';
  const { data: links, error } = await getSB().from('member_links')
    .select('*').order('requested_at', { ascending: true });
  if (error) {
    block.innerHTML = `<div class="comm-empty">Couldn't load team links: ${esc(error.message)}</div>`;
    return block;
  }
  const pending  = (links || []).filter(l => l.status === 'pending');
  const approved = (links || []).filter(l => l.status === 'approved');
  const takenIds = new Set(approved.map(l => l.sleeper_user_id));

  const row = (l, actions) => `
    <div class="comm-proposal-row">
      <div class="comm-proposal-info">
        <div class="comm-proposal-title">@${esc(l.sleeper_username || l.sleeper_user_id)}
          ${l.display_name ? `<span class="comm-link-dn">${esc(l.display_name)}</span>` : ''}</div>
        <div class="comm-proposal-meta">Asked ${timeAgo(l.requested_at)}
          ${l.status === 'pending' && takenIds.has(l.sleeper_user_id)
            ? ' · <span style="color:var(--red)">already linked to another sign-in</span>' : ''}</div>
      </div>
      <div class="comm-proposal-actions">${actions}</div>
    </div>`;

  block.innerHTML = `
    <div class="comm-league-name">Team Links</div>
    <p style="font-size:12px;color:var(--text2);margin-bottom:12px;line-height:1.6">
      Approve a request only if you know it's really that person, for example they told you in the group chat.
    </p>
    <div class="section-label">Waiting for you (${pending.length})</div>
    ${pending.length ? pending.map(l => row(l, `
        <div style="display:flex;gap:6px">
          <button class="btn-pass" onclick="decideTeamLink('${l.auth_user_id}','approved')">✓ Approve</button>
          <button class="btn-fail" onclick="decideTeamLink('${l.auth_user_id}','rejected')">✗ Reject</button>
        </div>`)).join('') : '<div class="comm-empty">No requests right now.</div>'}
    <details class="comm-links-approved">
      <summary class="section-label" style="cursor:pointer">Linked (${approved.length})</summary>
      ${approved.map(l => row(l, `<button class="btn-reset-votes" onclick="unlinkTeam('${l.auth_user_id}')">Unlink</button>`)).join('')}
    </details>`;
  return block;
}

async function decideTeamLink(authUserId, status) {
  const { error } = await getSB().from('member_links')
    .update({ status, decided_at: new Date().toISOString() })
    .eq('auth_user_id', authUserId);
  if (error) {
    showToast(error.code === '23505'
      ? 'That team is already linked to someone. Unlink it first.'
      : 'Failed: ' + error.message, true);
    return;
  }
  showToast(status === 'approved' ? 'Team linked.' : 'Request rejected.');
  await renderCommissionerPage();
}

async function unlinkTeam(authUserId) {
  if (!confirm('Unlink this sign-in from its team? They can ask again.')) return;
  const { error } = await getSB().from('member_links').delete().eq('auth_user_id', authUserId);
  if (error) { showToast('Failed: ' + error.message, true); return; }
  showToast('Unlinked.');
  await renderCommissionerPage();
}

// ── WEEK CONTROLS ─────────────────────────────────────────────────────────────

async function setActiveWeek(leagueId) {
  const input = document.getElementById(`week-input-${leagueId}`);
  const week = parseInt(input.value);
  if (isNaN(week) || week < 0 || week > 18) {
    showToast('Enter a week between 0 and 18.', true); return;
  }
  try {
    await saveLeagueSettings(leagueId, week);
    // Update currentWeek if this is the active league
    if (leagueId === currentLeague.id) currentWeek = week;
    showToast(`Active week set to ${weekLabel(week)}!`);
    await renderCommissionerPage();
  } catch(e) {
    showToast('Failed: ' + e.message, true);
  }
}

async function resetWeekVotes(leagueId, week) {
  const label = weekLabel(week);
  if (!confirm(`Reset all power ranking votes for ${label} in this league? This cannot be undone.`)) return;
  try {
    // A delete that the database policies block returns no error and removes
    // nothing, so count afterwards and report it instead of looking done.
    const { error } = await getSB().from('votes')
      .delete()
      .eq('league_id', leagueId)
      .eq('week', week);
    if (error) throw error;
    const { count } = await getSB().from('votes')
      .select('id', { count: 'exact', head: true })
      .eq('league_id', leagueId).eq('week', week);
    if (count) throw new Error(`the database blocked the delete (${count} votes still there)`);
    // Also clear the ranking history snapshot for that week
    await getSB().from('ranking_history')
      .delete()
      .eq('league_id', leagueId)
      .eq('week', week);
    showToast(`${label} votes reset.`);
    await renderCommissionerPage();
  } catch(e) {
    showToast('Failed: ' + e.message, true);
  }
}

// ── PROPOSALS ─────────────────────────────────────────────────────────────────

function buildCommProposalRow(p) {
  const replyCount = p.proposal_replies?.[0]?.count ?? 0;
  const voteCount  = p.proposal_votes?.[0]?.count  ?? 0;

  let actions = '';
  if (p.status === 'open') {
    actions = `
      <div style="display:flex;flex-direction:column;gap:6px;align-items:flex-end">
        <input type="datetime-local" class="deadline-input" id="deadline-${p.id}" title="Vote deadline"/>
        <button class="btn-put-vote" onclick="putToVote('${p.id}')">Put to Vote</button>
      </div>`;
  } else if (p.status === 'voting') {
    // Fetch vote tally inline from already-loaded data
    const yesCount = p._yesCount ?? '?';
    const noCount  = p._noCount  ?? '?';
    actions = `
      <div style="display:flex;flex-direction:column;gap:6px;align-items:flex-end">
        <div style="font-size:11px;color:var(--text2);text-align:right">
          <span style="color:var(--green)">✓ ${yesCount} yes</span> · 
          <span style="color:var(--red)">✗ ${noCount} no</span>
        </div>
        <div style="display:flex;gap:6px">
          <button class="btn-pass" onclick="closeVote('${p.id}','passed')">✓ Pass</button>
          <button class="btn-fail" onclick="closeVote('${p.id}','failed')">✗ Fail</button>
        </div>
      </div>`;
  } else if (p.status === 'passed') {
    actions = `<span style="font-size:11px;color:var(--green);font-weight:600">✓ Passed</span>`;
  } else if (p.status === 'failed') {
    actions = `<span style="font-size:11px;color:var(--red);font-weight:600">✗ Failed</span>`;
  } else {
    actions = `<span style="font-size:11px;color:var(--text3)">Closed</span>`;
  }

  return `
    <div class="comm-proposal-row">
      <div class="comm-proposal-info">
        <div class="comm-proposal-title">${esc(p.title)}</div>
        <div class="comm-proposal-meta">
          ${p.is_anonymous ? 'Anonymous' : esc(p.author_display_name)} ·
          ${timeAgo(p.created_at)} ·
          ${replyCount} repl${replyCount === 1 ? 'y' : 'ies'} ·
          ${voteCount} vote${voteCount === 1 ? '' : 's'} ·
          <span class="proposal-status status-${esc(p.status)}">${esc(p.status)}</span>
        </div>
      </div>
      <div class="comm-proposal-actions">${actions}</div>
    </div>`;
}

async function putToVote(proposalId) {
  const deadlineInput = document.getElementById(`deadline-${proposalId}`);
  const deadline = deadlineInput?.value;
  if (!deadline) { showToast('Set a deadline first.', true); return; }
  try {
    const { error } = await getSB().from('proposals')
      .update({ status: 'voting', vote_deadline: new Date(deadline).toISOString() })
      .eq('id', proposalId);
    if (error) throw error;
    showToast('Proposal put to vote!');
    await renderCommissionerPage();
  } catch(e) {
    showToast('Failed: ' + e.message, true);
  }
}

async function closeVote(proposalId, result) {
  const label = result === 'passed' ? 'Passed ✓' : 'Failed ✗';
  if (!confirm(`Mark this proposal as ${label}? This cannot be undone.`)) return;
  try {
    const { error } = await getSB().from('proposals')
      .update({ status: result })
      .eq('id', proposalId);
    if (error) throw error;
    showToast(`Proposal ${label}`);
    await renderCommissionerPage();
  } catch(e) {
    showToast('Failed: ' + e.message, true);
  }
}
