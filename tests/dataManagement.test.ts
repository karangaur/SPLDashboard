import assert from 'node:assert/strict';
import { spawn, ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';

function getFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      if (!addr || typeof addr === 'string') {
        srv.close(() => reject(new Error('Failed to allocate free port')));
        return;
      }
      const port = addr.port;
      srv.close((err) => (err ? reject(err) : resolve(port)));
    });
  });
}

async function waitForServerReady(
  baseUrl: string,
  child: ChildProcess,
  getLogs: () => string,
  timeoutMs = 25000
): Promise<void> {
  const start = Date.now();
  let exitedInfo: string | null = null;
  child.once('exit', (code, signal) => {
    exitedInfo = `code=${code}, signal=${signal}`;
  });
  while (Date.now() - start < timeoutMs) {
    if (exitedInfo !== null) {
      throw new Error(`SPL server exited early (${exitedInfo}). Logs:\n${getLogs()}`);
    }
    try {
      const res = await fetch(`${baseUrl}/api/seasons`);
      if (res.ok) return;
    } catch {
      // retry
    }
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error(`Timed out waiting for SPL server at ${baseUrl}. Logs:\n${getLogs()}`);
}

async function apiJson<T = any>(
  baseUrl: string,
  pathname: string,
  options?: {
    method?: string;
    token?: string;
    body?: any;
  }
): Promise<{ status: number; data: T }> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
  };
  if (options?.token) {
    headers.Authorization = `Bearer ${options.token}`;
  }
  const res = await fetch(`${baseUrl}${pathname}`, {
    method: options?.method || 'GET',
    headers,
    body: options?.body !== undefined ? JSON.stringify(options.body) : undefined,
  });
  const text = await res.text();
  let parsed: any = text;
  try {
    parsed = text ? JSON.parse(text) : {};
  } catch {
    // keep raw string
  }
  return { status: res.status, data: parsed };
}

function verifySqlMigrationSafety() {
  const sqlPath = path.resolve(process.cwd(), 'supabase/migrations/20261212_data_management_rpcs.sql');
  assert.equal(fs.existsSync(sqlPath), true, 'Data Management RPC migration SQL file must exist');
  const sql = fs.readFileSync(sqlPath, 'utf8');

  assert.match(sql, /CREATE OR REPLACE FUNCTION public\.spl_reset_season_data/i);
  assert.match(sql, /CREATE OR REPLACE FUNCTION public\.spl_delete_season_permanently/i);
  assert.match(sql, /CREATE OR REPLACE FUNCTION public\.spl_reset_all_tournament_data/i);
  assert.match(sql, /SECURITY DEFINER/i);
  assert.match(sql, /SET search_path = public, pg_temp/i);
  assert.match(sql, /REVOKE ALL ON FUNCTION public\.spl_reset_all_tournament_data.*FROM PUBLIC/i);
  assert.match(sql, /INSERT INTO public\.audit_logs/i);

  // Must NEVER drop tables or touch admin_users
  assert.doesNotMatch(sql, /\bDROP\s+TABLE\b/i, 'Migration must never drop database tables');
  assert.doesNotMatch(sql, /\bTRUNCATE\b/i, 'Migration must never truncate tables');
  assert.doesNotMatch(sql, /DELETE\s+FROM\s+public\.admin_users/i, 'Migration must never delete admin_users');
  console.log('[PASS] SQL RPC migration safety & security checks verified');
}

async function runDataManagementIntegrationTests() {
  const port = await getFreePort();
  const baseUrl = `http://127.0.0.1:${port}`;
  const tmpDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'spl-data-mgmt-'));

  let serverProc: ChildProcess | null = null;
  let serverLogs = '';

  try {
    serverProc = spawn(
      process.execPath,
      [path.resolve(process.cwd(), 'node_modules/tsx/dist/cli.mjs'), 'server.ts'],
      {
        cwd: process.cwd(),
        env: {
          ...process.env,
          PORT: String(port),
          SPL_DATA_DIR: tmpDataDir,
          SPL_DISABLE_SUPABASE: '1',
          SPL_API_ONLY: '1',
        },
        stdio: ['ignore', 'pipe', 'pipe'],
      }
    );

    serverProc.stdout?.on('data', (d) => {
      serverLogs += `[stdout] ${d.toString()}`;
    });
    serverProc.stderr?.on('data', (d) => {
      serverLogs += `[stderr] ${d.toString()}`;
    });

    await waitForServerReady(baseUrl, serverProc, () => serverLogs);
    console.log(`[Harness] Isolated Data Management server ready at ${baseUrl}`);

    // -------------------------------------------------------------------------
    // 1. Authentication & Role-Based Access Control Checks
    // -------------------------------------------------------------------------
    const unauthOverview = await apiJson(baseUrl, '/api/admin/data-management/overview');
    assert.equal(unauthOverview.status, 401, 'Unauthenticated overview must return 401');

    const unauthReset = await apiJson(baseUrl, '/api/admin/data-management/reset-session', {
      method: 'POST',
      body: { seasonSlug: 'season-4', confirmationText: 'RESET SESSION' },
    });
    assert.equal(unauthReset.status, 401, 'Unauthenticated reset-session must return 401');

    const unauthDelete = await apiJson(baseUrl, '/api/admin/data-management/delete-session', {
      method: 'POST',
      body: { seasonSlug: 'season-4', confirmationText: 'DELETE SESSION' },
    });
    assert.equal(unauthDelete.status, 401, 'Unauthenticated delete-session must return 401');

    const unauthComplete = await apiJson(baseUrl, '/api/admin/data-management/reset-all', {
      method: 'POST',
      body: { confirmationText: 'DELETE ALL SPL DATA', secondConfirmed: true },
    });
    assert.equal(unauthComplete.status, 401, 'Unauthenticated reset-all must return 401');

    // Login as super_admin
    const superLogin = await apiJson(baseUrl, '/api/auth/login', {
      method: 'POST',
      body: { identifier: 'admin', password: 'smash2026' },
    });
    assert.equal(superLogin.status, 200, `Super admin login failed: ${JSON.stringify(superLogin.data)}`);
    const superToken: string = superLogin.data.token;

    // Seed director & scorer accounts directly in isolated admin_auth.json (never touches live Supabase)
    const authFile = path.join(tmpDataDir, 'admin_auth.json');
    const authJson = JSON.parse(fs.readFileSync(authFile, 'utf8'));
    const expiresAt = Date.now() + 3600_000;
    authJson.accounts.push(
      {
        id: 'td_test_1',
        username: 'director1',
        email: 'director@spl.test',
        name: 'Test Director',
        role: 'tournament_director',
      },
      {
        id: 'sc_test_1',
        username: 'scorer1',
        email: 'scorer@spl.test',
        name: 'Test Scorer',
        role: 'scorer',
      }
    );
    authJson.activeTokens = {
      ...(authJson.activeTokens || {}),
      spl_sess_director_test: { userId: 'td_test_1', expiresAt },
      spl_sess_scorer_test: { userId: 'sc_test_1', expiresAt },
    };
    fs.writeFileSync(authFile, JSON.stringify(authJson, null, 2));

    // Scorer must be rejected (403) on overview & destructive endpoints
    const scorerOverview = await apiJson(baseUrl, '/api/admin/data-management/overview', {
      token: 'spl_sess_scorer_test',
    });
    assert.equal(scorerOverview.status, 403, 'Scorer must be forbidden from Data Management overview');

    const scorerReset = await apiJson(baseUrl, '/api/admin/data-management/reset-session', {
      method: 'POST',
      token: 'spl_sess_scorer_test',
      body: { seasonSlug: 'season-4', confirmationText: 'RESET SESSION' },
    });
    assert.equal(scorerReset.status, 403, 'Scorer must be forbidden from resetting sessions');

    // Tournament Director must be blocked (403) from Complete SPL Data Reset
    const directorComplete = await apiJson(baseUrl, '/api/admin/data-management/reset-all', {
      method: 'POST',
      token: 'spl_sess_director_test',
      body: { confirmationText: 'DELETE ALL SPL DATA', secondConfirmed: true },
    });
    assert.equal(
      directorComplete.status,
      403,
      'Non-super-admin must be forbidden from Complete SPL Data Reset'
    );

    // Typed confirmation validation checks
    const badResetPhrase = await apiJson(baseUrl, '/api/admin/data-management/reset-session', {
      method: 'POST',
      token: superToken,
      body: { seasonSlug: 'season-4', confirmationText: 'reset session' },
    });
    assert.equal(badResetPhrase.status, 400, 'Lowercase RESET SESSION phrase must fail with 400');

    const badDeletePhrase = await apiJson(baseUrl, '/api/admin/data-management/delete-session', {
      method: 'POST',
      token: superToken,
      body: { seasonSlug: 'season-4', confirmationText: 'DELETE' },
    });
    assert.equal(badDeletePhrase.status, 400, 'Wrong DELETE SESSION phrase must fail with 400');

    const missingSecondConfirm = await apiJson(baseUrl, '/api/admin/data-management/reset-all', {
      method: 'POST',
      token: superToken,
      body: { confirmationText: 'DELETE ALL SPL DATA', secondConfirmed: false },
    });
    assert.equal(
      missingSecondConfirm.status,
      400,
      'Complete reset without secondConfirmed: true must fail with 400'
    );
    console.log('[PASS] Auth, RBAC, and typed confirmation guards verified');

    // -------------------------------------------------------------------------
    // 2. Seed SPL 3.0 & SPL 4.0 with rich operational records
    // -------------------------------------------------------------------------
    const spl3Slug = 'season-4';
    const spl4Slug = 'spl-4-0';

    // Seed SPL 3.0 registration & operational state
    const s3Reg = await apiJson(baseUrl, `/api/registrations?season=${spl3Slug}`, {
      method: 'POST',
      body: {
        name: 'Karan Champion',
        mobile: '9800011101',
        gender: 'Male',
        category: 'Doubles',
        experience: 'Pro',
      },
    });
    assert.equal(s3Reg.status, 201);

    const s3State = await apiJson(baseUrl, `/api/tournament/state?season=${spl3Slug}`, {
      method: 'POST',
      token: superToken,
      body: {
        players: [
          { id: 's3p1', name: 'Karan', currentTeamId: 's3t1', gender: 'M', skillLevel: 'Pro', createdAt: Date.now() },
          { id: 's3p2', name: 'Saptrishi', currentTeamId: 's3t1', gender: 'M', skillLevel: 'Pro', createdAt: Date.now() },
        ],
        teams: [{ id: 's3t1', name: 'Team Karan', players: ['s3p1', 's3p2'], createdAt: Date.now() }],
        matches: [
          {
            id: 's3m1',
            teamA: 's3t1',
            teamB: 's3t2',
            scoreA: 21,
            scoreB: 15,
            status: 'completed',
            court: 1,
            round: 1,
            createdAt: Date.now(),
          },
        ],
      },
    });
    assert.equal(s3State.status, 200);

    // Create & activate SPL 4.0
    const createSpl4 = await apiJson(baseUrl, '/api/seasons', {
      method: 'POST',
      token: superToken,
      body: {
        seasonNumber: '4.0',
        editionName: 'Apex Edition',
        seasonSlug: spl4Slug,
        tournamentYear: 2026,
        status: 'active',
        activateNow: true,
      },
    });
    assert.equal(createSpl4.status, 201, `Create SPL 4.0 failed: ${JSON.stringify(createSpl4.data)}`);

    // Seed SPL 4.0 registration, players, teams, matches, standings, playoffs, live stream, hero & announcement
    const s4Reg = await apiJson(baseUrl, `/api/registrations?season=${spl4Slug}`, {
      method: 'POST',
      body: {
        name: 'Rohan Smasher',
        mobile: '9800022201',
        gender: 'Male',
        category: 'Doubles',
        experience: 'Advanced',
      },
    });
    assert.equal(s4Reg.status, 201);

    const s4State = await apiJson(baseUrl, `/api/tournament/state?season=${spl4Slug}`, {
      method: 'POST',
      token: superToken,
      body: {
        settings: {
          name: 'Smash Premier League',
          season: 'SPL 4.0 Apex Edition',
          announcement: 'Quarterfinals start at 6 PM!',
          courts: 2,
          entryFee: 500,
          slotLimit: 32,
          format: '21',
        },
        players: [
          { id: 's4p1', name: 'Rohan', currentTeamId: 's4t1', gender: 'M', skillLevel: 'Pro', createdAt: Date.now() },
          { id: 's4p2', name: 'Vikram', currentTeamId: 's4t1', gender: 'M', skillLevel: 'Pro', createdAt: Date.now() },
        ],
        teams: [{ id: 's4t1', name: 'Apex Falcons', players: ['s4p1', 's4p2'], createdAt: Date.now() }],
        matches: [
          {
            id: 's4m1',
            teamA: 's4t1',
            teamB: 's4t2',
            scoreA: 12,
            scoreB: 9,
            status: 'live',
            court: 1,
            round: 1,
            createdAt: Date.now(),
          },
        ],
        standings: [{ teamId: 's4t1', played: 1, won: 1, lost: 0, points: 2 }],
        playoffState: { generated: true, matches: [{ id: 'pm1', round: 'final' }] },
      },
    });
    assert.equal(s4State.status, 200);

    // Seed SPL 4.0 livestream
    const s4Live = await apiJson(baseUrl, `/api/livestream?season=${spl4Slug}`, {
      method: 'POST',
      token: superToken,
      body: {
        config: {
          enabled: true,
          videoUrl: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
          status: 'live',
          title: 'SPL 4.0 Court 1 Live',
          allowReplay: true,
        },
      },
    });
    assert.equal(s4Live.status, 200);

    // Verify Overview reflects both seasons cleanly
    const preOverview = await apiJson(baseUrl, '/api/admin/data-management/overview', {
      token: superToken,
    });
    assert.equal(preOverview.status, 200);
    assert.equal(preOverview.data.seasons.length, 2);
    const s4OverviewRow = preOverview.data.seasons.find((s: any) => s.seasonSlug === spl4Slug);
    assert.equal(s4OverviewRow.matchesCount, 1);
    assert.equal(s4OverviewRow.teamsCount, 1);
    assert.equal(s4OverviewRow.registrationsCount, 1);

    // -------------------------------------------------------------------------
    // 3. Operation 1: RESET CURRENT SESSION (SPL 4.0)
    // -------------------------------------------------------------------------
    const resetRes = await apiJson(baseUrl, '/api/admin/data-management/reset-session', {
      method: 'POST',
      token: superToken,
      body: {
        seasonSlug: spl4Slug,
        confirmationText: 'RESET SESSION',
      },
    });
    assert.equal(resetRes.status, 200, `Reset session failed: ${JSON.stringify(resetRes.data)}`);
    assert.equal(resetRes.data.success, true);
    assert.equal(resetRes.data.operation, 'reset_session');
    assert.equal(resetRes.data.deleted.matches, 1);
    assert.equal(resetRes.data.deleted.teams, 1);
    assert.equal(resetRes.data.unlinkedPlayers, 2);

    // Verify SPL 4.0 operational data is cleared, players & registrations preserved, livestream reset
    const s4AfterReset = await apiJson(baseUrl, `/api/tournament/state?season=${spl4Slug}`);
    assert.equal(s4AfterReset.status, 200);
    assert.equal(s4AfterReset.data.matches.length, 0, 'SPL 4.0 matches must be cleared');
    assert.equal(s4AfterReset.data.teams.length, 0, 'SPL 4.0 teams must be cleared');
    assert.equal(s4AfterReset.data.standings.length, 0, 'SPL 4.0 standings must be cleared');
    assert.equal(s4AfterReset.data.playoffState, null, 'SPL 4.0 playoffs must be cleared');
    assert.equal(s4AfterReset.data.settings.announcement, '', 'SPL 4.0 announcement must be cleared');
    assert.equal(s4AfterReset.data.players.length, 2, 'SPL 4.0 master player profiles must be preserved');
    assert.equal(
      s4AfterReset.data.players.every((p: any) => !p.currentTeamId),
      true,
      'Players must be unlinked from cleared teams'
    );

    const s4LiveAfterReset = await apiJson(baseUrl, `/api/livestream?season=${spl4Slug}`);
    assert.equal(s4LiveAfterReset.data.config.enabled, false, 'SPL 4.0 livestream must be reset');

    const s4RegsAfterReset = await apiJson(baseUrl, `/api/registrations?season=${spl4Slug}`, {
      token: superToken,
    });
    assert.equal(Array.isArray(s4RegsAfterReset.data) ? s4RegsAfterReset.data.length : -1, 1, 'SPL 4.0 registrations preserved on Reset');

    // Verify SPL 3.0 is 100% untouched!
    const s3AfterS4Reset = await apiJson(baseUrl, `/api/tournament/state?season=${spl3Slug}`);
    assert.equal(s3AfterS4Reset.data.matches.length, 1, 'SPL 3.0 matches must remain untouched');
    assert.equal(s3AfterS4Reset.data.teams.length, 1, 'SPL 3.0 teams must remain untouched');
    console.log('[PASS] Operation 1 (Reset Current Session) verified with zero cross-season impact');

    // -------------------------------------------------------------------------
    // 4. Operation 2: DELETE CURRENT SESSION (SPL 4.0)
    // -------------------------------------------------------------------------
    const deleteRes = await apiJson(baseUrl, '/api/admin/data-management/delete-session', {
      method: 'POST',
      token: superToken,
      body: {
        seasonSlug: spl4Slug,
        confirmationText: 'DELETE SESSION',
      },
    });
    assert.equal(deleteRes.status, 200, `Delete session failed: ${JSON.stringify(deleteRes.data)}`);
    assert.equal(deleteRes.data.success, true);
    assert.equal(deleteRes.data.operation, 'delete_session');
    assert.equal(deleteRes.data.nextActiveSeasonSlug, spl3Slug, 'Active season must auto-fallback to SPL 3.0');
    assert.equal(deleteRes.data.deleted.registrations, 1, 'SPL 4.0 registrations must be permanently deleted');

    const seasonsAfterDelete = await apiJson(baseUrl, '/api/seasons');
    assert.equal(seasonsAfterDelete.data.seasons.length, 1);
    assert.equal(seasonsAfterDelete.data.activeSeason.seasonSlug, spl3Slug);

    // SPL 3.0 must still have all its records
    const s3RegsAfterS4Delete = await apiJson(baseUrl, `/api/registrations?season=${spl3Slug}`, {
      token: superToken,
    });
    assert.equal(Array.isArray(s3RegsAfterS4Delete.data) ? s3RegsAfterS4Delete.data.length : -1, 1, 'SPL 3.0 registrations must remain intact');
    const s3StateAfterS4Delete = await apiJson(baseUrl, `/api/tournament/state?season=${spl3Slug}`);
    assert.equal(s3StateAfterS4Delete.data.matches.length, 1, 'SPL 3.0 matches must remain intact');
    console.log('[PASS] Operation 2 (Delete Current Session) verified with safe active-season fallback');

    // -------------------------------------------------------------------------
    // 5. Operation 3: COMPLETE SPL DATA RESET (ALL EDITIONS)
    // -------------------------------------------------------------------------
    const completeRes = await apiJson(baseUrl, '/api/admin/data-management/reset-all', {
      method: 'POST',
      token: superToken,
      body: {
        confirmationText: 'DELETE ALL SPL DATA',
        secondConfirmed: true,
      },
    });
    assert.equal(completeRes.status, 200, `Complete reset failed: ${JSON.stringify(completeRes.data)}`);
    assert.equal(completeRes.data.success, true);
    assert.equal(completeRes.data.operation, 'complete_reset');

    // Seasons must be cleanly empty (must NOT resurrect SPL 3.0!)
    const seasonsAfterComplete = await apiJson(baseUrl, '/api/seasons');
    assert.equal(seasonsAfterComplete.status, 200);
    assert.equal(seasonsAfterComplete.data.seasons.length, 0, 'Complete reset must leave 0 seasons');
    assert.equal(seasonsAfterComplete.data.activeSeason, null, 'activeSeason must be null when 0 seasons exist');

    // Overview must show 0 across all entities AND preserve all 3 audit log entries!
    const postCompleteOverview = await apiJson(baseUrl, '/api/admin/data-management/overview', {
      token: superToken,
    });
    assert.equal(postCompleteOverview.status, 200);
    assert.equal(postCompleteOverview.data.totals.seasonsCount, 0);
    assert.equal(postCompleteOverview.data.totals.matchesCount, 0);
    assert.equal(postCompleteOverview.data.totals.teamsCount, 0);
    assert.equal(postCompleteOverview.data.totals.registrationsCount, 0);
    assert.equal(postCompleteOverview.data.auditLogs.length, 3, 'All 3 operations must be recorded in audit log');
    assert.equal(postCompleteOverview.data.auditLogs[0].action, 'data_complete_reset');
    assert.equal(postCompleteOverview.data.auditLogs[1].action, 'data_delete_session');
    assert.equal(postCompleteOverview.data.auditLogs[2].action, 'data_reset_session');

    // Admin login MUST still work after Complete SPL Data Reset!
    const reLogin = await apiJson(baseUrl, '/api/auth/login', {
      method: 'POST',
      body: { identifier: 'admin', password: 'smash2026' },
    });
    assert.equal(reLogin.status, 200, 'Admin authentication must remain completely functional after Complete Reset');

    // Creating a brand new SPL 5.0 season right after Complete Reset must work cleanly!
    const createSpl5 = await apiJson(baseUrl, '/api/seasons', {
      method: 'POST',
      token: reLogin.data.token,
      body: {
        seasonNumber: '5.0',
        editionName: 'Fresh Start Edition',
        seasonSlug: 'spl-5-0',
        tournamentYear: 2027,
        status: 'upcoming',
        activateNow: true,
      },
    });
    assert.equal(createSpl5.status, 201, `Creating fresh season after Complete Reset failed: ${JSON.stringify(createSpl5.data)}`);
    const seasonsAfterFreshCreate = await apiJson(baseUrl, '/api/seasons');
    assert.equal(seasonsAfterFreshCreate.data.seasons.length, 1);
    assert.equal(seasonsAfterFreshCreate.data.activeSeason.seasonSlug, 'spl-5-0');
    console.log('[PASS] Operation 3 (Complete SPL Data Reset) + Admin Login + Fresh Season creation verified');
  } finally {
    if (serverProc && !serverProc.killed) {
      serverProc.kill('SIGTERM');
    }
    try {
      fs.rmSync(tmpDataDir, { recursive: true, force: true });
    } catch {}
  }
}

async function main() {
  verifySqlMigrationSafety();
  await runDataManagementIntegrationTests();
  console.log('\nALL DATA MANAGEMENT TESTS PASSED SUCCESSFULLY.');
}

main().catch((err) => {
  console.error('Data Management test suite failed:', err);
  process.exit(1);
});
