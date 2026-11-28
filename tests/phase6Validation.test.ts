import assert from 'node:assert/strict';
import { spawn, ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';

import {
  calculateStandings,
  generateRoundRobinFixtures,
  getRegistrationPaymentBreakdown,
  calculateRegistrationStats,
} from '../src/utils/tournamentEngine';
import {
  executeLotteryDraw,
  validateLotteryDrawResult,
} from '../src/utils/lotteryShuffleEngine';
import {
  normalizeScheduleSequence,
  updateMatchInDraft,
  addMatchToDraft,
  moveMatchAcrossOrWithinCourt,
  validateScheduleDraft,
} from '../src/utils/scheduleEditorEngine';
import {
  evaluateSetStatus,
  evaluateMatchOverall,
} from '../src/utils/badmintonEngine';
import {
  generateFlexibleKnockoutBracket,
  progressKnockoutBracket,
} from '../src/utils/playoffEngine';
import {
  DEFAULT_HERO_CONFIG,
  SEASON_DESIGN_PRESETS,
  applySeasonDesignPreset,
  isDefaultSpl3OriginalBranding,
} from '../src/utils/heroDefaults';
import { Match, Player, Registration, Team, TournamentSeason } from '../src/types/tournament';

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
    } catch {}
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
    headers?: Record<string, string>;
    body?: any;
  }
): Promise<{ status: number; data: T }> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...(options?.headers || {}),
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
  } catch {}
  return { status: res.status, data: parsed };
}

class SseCollector {
  private controller = new AbortController();
  public events: Array<{ event: string; data: any }> = [];

  async connect(url: string): Promise<void> {
    const res = await fetch(url, { signal: this.controller.signal });
    if (!res.ok || !res.body) throw new Error(`SSE connect failed (${res.status})`);
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';

    (async () => {
      try {
        while (true) {
          const { value, done } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          const frames = buffer.split('\n\n');
          buffer = frames.pop() || '';
          for (const frame of frames) {
            const lines = frame.split('\n');
            let eventName = 'message';
            let dataStr = '';
            for (const line of lines) {
              if (line.startsWith('event:')) eventName = line.slice(6).trim();
              else if (line.startsWith('data:')) dataStr += line.slice(5).trim();
            }
            if (dataStr) {
              try {
                this.events.push({ event: eventName, data: JSON.parse(dataStr) });
              } catch {}
            }
          }
        }
      } catch {}
    })();

    await this.waitForEvent('connected', 4000);
  }

  async waitForEvent(
    eventName: string,
    timeoutMs = 5000,
    predicate?: (data: any) => boolean
  ): Promise<{ event: string; data: any }> {
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
      const hit = this.events.find((e) => e.event === eventName && (!predicate || predicate(e.data)));
      if (hit) return hit;
      await new Promise((r) => setTimeout(r, 40));
    }
    throw new Error(`Timed out waiting for SSE event "${eventName}"`);
  }

  close() {
    this.controller.abort();
  }
}

function runDomainEngineTests() {
  // Build 8 players across 4 doubles teams
  const players: Player[] = Array.from({ length: 8 }, (_, idx) => ({
    id: `p_${idx + 1}`,
    name: `Player ${idx + 1}`,
    gender: idx % 2 === 0 ? 'M' : 'F',
    skillLevel: idx < 4 ? 'Pro' : 'Advanced',
    seasonSlug: 'spl-4-0',
  }));

  // 1. Team Shuffle: Random + Locked Pairs
  const randomInput = {
    players,
    mode: 'random' as const,
    predefinedTeams: [{ id: 'pre_pair_1', name: 'Locked Pair 1', players: ['p_1', 'p_2'] as [string, string] }],
    existingTeams: [],
    playersPerTeam: 2,
    numTeamsRequested: 4,
  };
  const randomRes = executeLotteryDraw(randomInput);
  assert.equal(randomRes.teams.length, 4);
  const valRandom = validateLotteryDrawResult(randomInput, randomRes.teams);
  assert.equal(valRandom.valid, true, `Random draw validation error: ${valRandom.error}`);
  const lockedTeam = randomRes.teams.find((t) => t.players.includes('p_1'));
  assert.ok(lockedTeam && lockedTeam.players.includes('p_2'), 'Locked pair must stay together in Random Shuffle');

  // 2. Team Shuffle: Predefined
  const predefinedTeams = [
    { id: 'pre_1', name: 'Pre One', players: ['p_1', 'p_2'] as [string, string] },
    { id: 'pre_2', name: 'Pre Two', players: ['p_3', 'p_4'] as [string, string] },
  ];
  const preRes = executeLotteryDraw({
    players: players.slice(0, 4),
    mode: 'predefined',
    predefinedTeams,
    existingTeams: [],
    playersPerTeam: 2,
    numTeamsRequested: 2,
  });
  assert.equal(preRes.teams.length, 2);

  // 3. Team Shuffle: Mixed
  const mixedRes = executeLotteryDraw({
    players,
    mode: 'mixed',
    predefinedTeams: [predefinedTeams[0]],
    existingTeams: [],
    playersPerTeam: 2,
    numTeamsRequested: 4,
  });
  assert.equal(mixedRes.teams.length, 4);
  const preOneHit = mixedRes.teams.find((t) => t.players.includes('p_1') && t.players.includes('p_2'));
  assert.ok(preOneHit, 'Mixed mode must retain predefined pair');

  // 4. Match Schedule Generation + Multi-Court + Manual Fixture Editing
  const teams = randomRes.teams;
  const generated = generateRoundRobinFixtures(teams, 2, ['Court A', 'Court B']);
  assert.equal(generated.length, 6, '4-team single round robin should produce 6 fixtures');
  assert.ok(generated.some((m) => m.court === 1 && m.courtName === 'Court A'));
  assert.ok(generated.some((m) => m.court === 2 && m.courtName === 'Court B'));

  let draft = normalizeScheduleSequence(generated, ['Court A', 'Court B']);
  const updRes = updateMatchInDraft(draft, draft[0].id, { startTime: '18:30', court: 2 }, ['Court A', 'Court B']);
  assert.equal(updRes.success, true);
  draft = updRes.matches;
  const addRes = addMatchToDraft(draft, { teamA: teams[0].id, teamB: teams[1].id, court: 1, round: 9 }, ['Court A', 'Court B']);
  assert.equal(addRes.success, true);
  draft = addRes.matches;
  draft = moveMatchAcrossOrWithinCourt(draft, draft[draft.length - 1].id, 2, 0, ['Court A', 'Court B']);
  const draftCheck = validateScheduleDraft({
    draftMatches: draft,
    baselineMatches: generated,
    teams,
    courtsCount: 2,
  });
  assert.equal(draftCheck.valid, true, `Schedule draft validation failed: ${draftCheck.errors.map((e) => e.message).join(', ')}`);

  // 4B. Verify public Championship Playoffs section renders strictly once (in HeroHomePage #playoffs-bracket, not duplicated in FixturesShowcaseSection)
  const fixturesShowcaseSrc = fs.readFileSync(
    path.resolve(process.cwd(), 'src/components/home/FixturesShowcaseSection.tsx'),
    'utf-8'
  );
  const heroHomeSrc = fs.readFileSync(
    path.resolve(process.cwd(), 'src/components/home/HeroHomePage.tsx'),
    'utf-8'
  );
  assert.equal(
    fixturesShowcaseSrc.includes('road-to-crown-bracket'),
    false,
    'Upper duplicate Championship Playoffs container (#road-to-crown-bracket) must be removed from FixturesShowcaseSection'
  );
  assert.equal(
    fixturesShowcaseSrc.includes('<IPLPlayoffBracket'),
    false,
    'FixturesShowcaseSection must not render a duplicate IPLPlayoffBracket instance'
  );
  const heroBracketOccurrences = (heroHomeSrc.match(/<IPLPlayoffBracket\b/g) || []).length;
  assert.equal(
    heroBracketOccurrences,
    1,
    'HeroHomePage must retain exactly 1 Championship Playoffs section (#playoffs-bracket) in its existing position'
  );

  // 5. Umpire / Badminton Scoring Rules
  const setDeuce = evaluateSetStatus(21, 20, { pointTarget: 21, deuceEnabled: true, maxPointCap: 30, setsToWin: 2, changeEndsAtInterval: true });
  assert.equal(setDeuce.isFinished, false, '21-20 with deuce must continue');
  const setWin = evaluateSetStatus(22, 20, { pointTarget: 21, deuceEnabled: true, maxPointCap: 30, setsToWin: 2, changeEndsAtInterval: true });
  assert.equal(setWin.isFinished, true);
  assert.equal(setWin.winner, 'A');
  const matchBestOf3 = evaluateMatchOverall(
    [
      { scoreA: 21, scoreB: 15, winner: 'A', isCompleted: true },
    ],
    21,
    18,
    { pointTarget: 21, deuceEnabled: true, maxPointCap: 30, setsToWin: 2, changeEndsAtInterval: true }
  );
  assert.equal(matchBestOf3.isMatchCompleted, true);
  assert.equal(matchBestOf3.matchWinner, 'A');

  // 6. Standings Calculation
  const scoredMatches: Match[] = generated.map((m, idx) => ({
    ...m,
    scoreA: idx % 2 === 0 ? 21 : 14,
    scoreB: idx % 2 === 0 ? 14 : 21,
    winner: idx % 2 === 0 ? m.teamA : m.teamB,
    status: 'completed',
  }));
  const standings = calculateStandings(teams, scoredMatches, []);
  assert.equal(standings.length, 4);
  assert.equal(
    standings.reduce((acc, s) => acc + s.won, 0),
    6
  );

  // 7. Knockout Control Center: IPL Top 4 -> Q1, ELIM, Q2, Grand Final Progression
  const bracketMatches = generateFlexibleKnockoutBracket({
    format: 'ipl_top4',
    qualifiedTeamIds: standings.map((s) => s.team.id),
    courtsCount: 2,
    courtNames: ['Court A', 'Court B'],
  });
  assert.equal(bracketMatches.length, 4);
  const q1 = bracketMatches.find((m) => m.playoffRound === 'Q1')!;
  const elim = bracketMatches.find((m) => m.playoffRound === 'ELIM')!;

  const afterQ1Elim = bracketMatches.map((m) => {
    if (m.id === q1.id) return { ...m, scoreA: 21, scoreB: 15, winner: m.teamA, loserId: m.teamB, status: 'completed' as const };
    if (m.id === elim.id) return { ...m, scoreA: 21, scoreB: 17, winner: m.teamA, loserId: m.teamB, status: 'completed' as const };
    return m;
  });
  const prog1 = progressKnockoutBracket(afterQ1Elim, 'ipl_top4');
  const q2After = prog1.matches.find((m) => m.playoffRound === 'Q2')!;
  assert.equal(q2After.teamA, q1.teamB, 'Q1 loser must advance to Q2');
  assert.equal(q2After.teamB, elim.teamA, 'Eliminator winner must advance to Q2');

  const afterQ2 = prog1.matches.map((m) =>
    m.id === q2After.id ? { ...m, scoreA: 21, scoreB: 19, winner: m.teamA, loserId: m.teamB, status: 'completed' as const } : m
  );
  const prog2 = progressKnockoutBracket(afterQ2, 'ipl_top4');
  const gfAfter = prog2.matches.find((m) => m.playoffRound === 'F')!;
  assert.equal(gfAfter.teamA, q1.teamA);
  assert.equal(gfAfter.teamB, q2After.teamA);

  const afterGf = prog2.matches.map((m) =>
    m.id === gfAfter.id ? { ...m, scoreA: 21, scoreB: 16, winner: m.teamA, loserId: m.teamB, status: 'completed' as const } : m
  );
  const prog3 = progressKnockoutBracket(afterGf, 'ipl_top4');
  assert.equal(prog3.isCompleted, true);
  assert.equal(prog3.championTeamId, q1.teamA);
  assert.equal(prog3.runnerUpTeamId, q2After.teamA);

  // 8. Revenue & Pending Dues Calculation
  const sampleRegs: Registration[] = [
    { id: 'r1', regId: 'SPL-2026-001', name: 'A', mobile: '9800000001', gender: 'M', fee: 500, status: 'approved', paymentStatus: 'paid', createdAt: 1 },
    { id: 'r2', regId: 'SPL-2026-002', name: 'B', mobile: '9800000002', gender: 'M', fee: 500, status: 'approved', paymentStatus: 'pending_verification', paidAmount: 200, createdAt: 2 },
    { id: 'r3', regId: 'SPL-2026-003', name: 'C', mobile: '9800000003', gender: 'F', fee: 500, status: 'pending', paymentStatus: 'unpaid', createdAt: 3 },
  ];
  const revStats = calculateRegistrationStats(sampleRegs);
  assert.equal(revStats.collected, 700, 'Collected revenue must equal ₹500 paid + ₹200 partial');
  assert.equal(revStats.pendingAmount, 800, 'Pending dues must equal ₹300 partial balance + ₹500 unpaid');
  assert.equal(getRegistrationPaymentBreakdown(sampleRegs[1]).outstandingDue, 300);

  // 9. Season Design Studio Presets & SPL 3.0 Branding Lock
  assert.equal(SEASON_DESIGN_PRESETS.length, 5);
  assert.equal(isDefaultSpl3OriginalBranding(DEFAULT_HERO_CONFIG.seasonBranding), true);
  const royal = applySeasonDesignPreset(DEFAULT_HERO_CONFIG, 'royal-purple');
  assert.equal(royal.seasonBranding?.presetId, 'royal-purple');
  assert.equal(isDefaultSpl3OriginalBranding(royal.seasonBranding), false);

  console.log('✓ Unit verification: Shuffle (3 modes + locked pairs), Fixtures/Multi-Court/Manual Edit, Single Public Playoffs Section, Umpire Rules, Standings, Playoffs/Grand Final, Revenue/Dues, Design Studio passed');
}

async function runFullSystemValidation() {
  runDomainEngineTests();

  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'spl-phase6-test-'));
  const port = await getFreePort();
  const baseUrl = `http://127.0.0.1:${port}`;
  let serverProc: ChildProcess | null = null;
  const sse4 = new SseCollector();
  const sse3 = new SseCollector();

  try {
    const tsxBin = path.resolve(
      process.cwd(),
      'node_modules/.bin',
      process.platform === 'win32' ? 'tsx.cmd' : 'tsx'
    );
    serverProc = spawn(tsxBin, ['server.ts'], {
      cwd: process.cwd(),
      env: {
        ...process.env,
        PORT: String(port),
        SPL_DATA_DIR: tempDir,
        SPL_DISABLE_SUPABASE: '1',
        SPL_API_ONLY: '1',
        NODE_ENV: 'development',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    let serverLogs = '';
    serverProc.stdout?.on('data', (d) => (serverLogs += `[stdout] ${d.toString()}`));
    serverProc.stderr?.on('data', (d) => (serverLogs += `[stderr] ${d.toString()}`));

    await waitForServerReady(baseUrl, serverProc, () => serverLogs);

    // -------------------------------------------------------------------------
    // SECURITY NEGATIVE CHECKS (AUTH + FORGERY + UNTRUSTED SLUGS)
    // -------------------------------------------------------------------------
    const unauthSeasonCreate = await apiJson(baseUrl, '/api/seasons', {
      method: 'POST',
      body: { seasonNumber: '9.0', editionName: 'Hacked', seasonSlug: 'hacked' },
    });
    assert.equal(unauthSeasonCreate.status, 401, 'Unauthenticated season creation must return 401');

    const forgedBypass = await apiJson(baseUrl, '/api/seasons/active', {
      method: 'POST',
      token: 'spl_sb_1234567890abcdef',
      headers: { 'X-SPL-Admin-Id': 'admin-spl-master-01' },
      body: { seasonIdOrSlug: 'season-4' },
    });
    assert.equal(forgedBypass.status, 401, 'Forged X-SPL-Admin-Id + spl_sb_ token must be rejected with 401');

    // Valid Admin Login + Signed HMAC Token Verify
    const badLogin = await apiJson(baseUrl, '/api/auth/login', {
      method: 'POST',
      body: { identifier: 'admin', password: 'wrong-password' },
    });
    assert.equal(badLogin.status, 401);

    const loginRes = await apiJson(baseUrl, '/api/auth/login', {
      method: 'POST',
      body: { identifier: 'admin', password: 'smash2026' },
    });
    assert.equal(loginRes.status, 200);
    const adminToken: string = loginRes.data.token;
    assert.ok(adminToken.startsWith('spl_sess_hmac_'), 'Server must issue HMAC-signed spl_sess_hmac_ session token');

    const verifyRes = await apiJson(baseUrl, '/api/auth/verify', {
      method: 'POST',
      token: adminToken,
    });
    assert.equal(verifyRes.status, 200);
    assert.equal(verifyRes.data.valid, true);

    // Reject untrusted/non-existent season slug writes
    const unknownSeasonWrite = await apiJson(baseUrl, '/api/tournament/state?season=untrusted-ghost-season', {
      method: 'POST',
      token: adminToken,
      body: { teams: [] },
    });
    assert.equal(unknownSeasonWrite.status, 404, 'Untrusted non-existent seasonSlug mutation must return 404');

    // -------------------------------------------------------------------------
    // SEED SPL 3.0 HISTORICAL RECORD & CREATE + ACTIVATE SPL 4.0
    // -------------------------------------------------------------------------
    const spl3RegRes = await apiJson(baseUrl, '/api/registrations?season=season-4', {
      method: 'POST',
      body: {
        name: 'Karan Gaur',
        mobile: '9876543210',
        gender: 'Male',
        category: 'Doubles',
        experience: 'Pro',
        txnId: 'UTR-SENSITIVE-3001',
      },
    });
    assert.equal(spl3RegRes.status, 201);
    const spl3RegId = spl3RegRes.data.registration.id;

    // Seed SPL 3.0 match & team
    const spl3StateRes = await apiJson(baseUrl, '/api/tournament/state?season=season-4', {
      method: 'POST',
      token: adminToken,
      body: {
        teams: [{ id: 's3_t1', name: 'Team Karan', badge: '🏆', players: [] }],
        matches: [
          { id: 's3_m1', round: 1, court: 1, teamA: 's3_t1', teamB: 's3_t1', scoreA: 21, scoreB: 18, status: 'completed', winner: 's3_t1' },
        ],
      },
    });
    assert.equal(spl3StateRes.status, 200);

    // Create SPL 4.0 and connect season-scoped SSE streams
    const createSpl4 = await apiJson<{ season: TournamentSeason }>(baseUrl, '/api/seasons', {
      method: 'POST',
      token: adminToken,
      body: {
        seasonNumber: '4.0',
        editionName: 'To Be Announced',
        seasonSlug: 'spl-4-0',
        tournamentYear: 2026,
        status: 'upcoming',
        activateNow: false,
      },
    });
    assert.equal(createSpl4.status, 201);

    await sse3.connect(`${baseUrl}/api/tournament/stream?season=season-4`);
    await sse4.connect(`${baseUrl}/api/tournament/stream?season=spl-4-0`);

    // Activate SPL 4.0 -> verify season_changed broadcast to clients
    const activateRes = await apiJson(baseUrl, '/api/seasons/active', {
      method: 'POST',
      token: adminToken,
      body: { seasonIdOrSlug: 'spl-4-0' },
    });
    assert.equal(activateRes.status, 200);
    await sse4.waitForEvent('season_changed');
    await sse3.waitForEvent('season_changed');

    // Cross-season tamper protection: try mutating SPL 3.0 registration using ?season=spl-4-0
    const crossSeasonPatch = await apiJson(baseUrl, `/api/registrations/${spl3RegId}?season=spl-4-0`, {
      method: 'PATCH',
      token: adminToken,
      body: { status: 'rejected' },
    });
    assert.equal(crossSeasonPatch.status, 403, 'Cross-season PATCH registration must be denied with 403');

    const crossSeasonDelete = await apiJson(baseUrl, `/api/registrations/${spl3RegId}?season=spl-4-0`, {
      method: 'DELETE',
      token: adminToken,
    });
    assert.equal(crossSeasonDelete.status, 403, 'Cross-season DELETE registration must be denied with 403');

    // Verify PII masking on public routes & SSE registration_created
    const regSpl4Res = await apiJson(baseUrl, '/api/registrations?season=spl-4-0', {
      method: 'POST',
      body: {
        name: 'SPL4 Newcomer',
        mobile: '9811223344',
        whatsapp: '9811223344',
        gender: 'Male',
        category: 'Doubles',
        txnId: 'SECRET-UTR-998877',
      },
    });
    assert.equal(regSpl4Res.status, 201);

    const sseRegEvt = await sse4.waitForEvent('registration_created', 4000, (d) => d?.registration?.name === 'SPL4 Newcomer');
    assert.equal(sseRegEvt.data.registration.mobile, '98******44', 'Public SSE must mask athlete mobile number');
    assert.equal(sseRegEvt.data.registration.txnId, undefined, 'Public SSE must strip payment txnId');
    assert.equal(sseRegEvt.data.registration.whatsapp, undefined, 'Public SSE must strip whatsapp number');

    // Verify season-scoped SSE isolation: sse3 must NOT receive spl-4-0 registration
    await new Promise((r) => setTimeout(r, 150));
    const leakedToS3 = sse3.events.some((e) => e.event === 'registration_created' && e.data?.registration?.name === 'SPL4 Newcomer');
    assert.equal(leakedToS3, false, 'SPL 4.0 registration event must NOT leak to SPL 3.0 SSE stream');

    const publicRegs = await apiJson<any[]>(baseUrl, '/api/registrations?season=spl-4-0');
    assert.equal(publicRegs.status, 200);
    assert.equal(publicRegs.data[0].mobile, '98******44');
    assert.equal(publicRegs.data[0].txnId, undefined);

    const adminRegs = await apiJson<any[]>(baseUrl, '/api/registrations?season=spl-4-0', { token: adminToken });
    assert.equal(adminRegs.status, 200);
    assert.equal(adminRegs.data[0].mobile, '9811223344', 'Admin view must retain unmasked mobile');

    // Verify Payment Verification endpoint + Team/Captain/Match Live Score SSE
    const payVerify = await apiJson(baseUrl, `/api/registrations/${regSpl4Res.data.registration.id}/verify-payment?season=spl-4-0`, {
      method: 'POST',
      token: adminToken,
      body: { paymentStatus: 'paid', paidAmount: 500, note: 'Verified UPI' },
    });
    assert.equal(payVerify.status, 200);
    assert.equal(payVerify.data.registration.paymentStatus, 'paid');

    const stateSpl4 = await apiJson(baseUrl, '/api/tournament/state?season=spl-4-0', {
      method: 'POST',
      token: adminToken,
      body: {
        players: [
          { id: 'p4_1', name: 'Athlete One', gender: 'M', skillLevel: 'Pro' },
          { id: 'p4_2', name: 'Athlete Two', gender: 'M', skillLevel: 'Pro' },
        ],
        teams: [
          { id: 't4_1', name: 'Falcons', badge: '🦅', players: ['p4_1', 'p4_2'] },
        ],
      },
    });
    assert.equal(stateSpl4.status, 200);

    const teamPatch = await apiJson(baseUrl, '/api/tournament/teams/t4_1?season=spl-4-0', {
      method: 'PATCH',
      token: adminToken,
      body: { name: 'Falcons Elite', badge: '🔥' },
    });
    assert.equal(teamPatch.status, 200);
    assert.equal(teamPatch.data.team.name, 'Falcons Elite');

    const capAssign = await apiJson(baseUrl, '/api/tournament/captains?season=spl-4-0', {
      method: 'POST',
      token: adminToken,
      body: { assignments: [{ teamId: 't4_1', captainId: 'p4_1' }] },
    });
    assert.equal(capAssign.status, 200);
    assert.equal(capAssign.data.teams[0].captainId, 'p4_1');

    const schedReplace = await apiJson(baseUrl, '/api/tournament/schedule/replace?season=spl-4-0', {
      method: 'POST',
      token: adminToken,
      body: {
        courts: 2,
        courtNames: ['Court 1', 'Court 2'],
        matches: [{ id: 'm4_1', round: 1, court: 1, teamA: 't4_1', teamB: 't4_1', status: 'upcoming' }],
      },
    });
    assert.equal(schedReplace.status, 200);

    const liveScoreRes = await apiJson(baseUrl, '/api/tournament/matches/m4_1?season=spl-4-0', {
      method: 'PATCH',
      token: adminToken,
      body: { scoreA: 15, scoreB: 12, status: 'live' },
    });
    assert.equal(liveScoreRes.status, 200);
    await sse4.waitForEvent('match_score', 4000, (d) => d?.matchId === 'm4_1' && d?.match?.scoreA === 15);

    // Hero Draft isolation & Publish SSE
    const draftRes = await apiJson(baseUrl, '/api/hero/draft?season=spl-4-0', {
      method: 'POST',
      token: adminToken,
      body: { config: { ...DEFAULT_HERO_CONFIG, text: { ...DEFAULT_HERO_CONFIG.text, kickerText: 'PRIVATE DRAFT' } } },
    });
    assert.equal(draftRes.status, 200);
    const pubBefore = await apiJson(baseUrl, '/api/hero/published?season=spl-4-0');
    assert.notEqual(pubBefore.data.heroConfig.text.kickerText, 'PRIVATE DRAFT', 'Hero draft must not leak to public');

    const pubRes = await apiJson(baseUrl, '/api/hero/publish?season=spl-4-0', {
      method: 'POST',
      token: adminToken,
      body: { config: { ...DEFAULT_HERO_CONFIG, text: { ...DEFAULT_HERO_CONFIG.text, kickerText: 'LIVE PUBLISHED 4.0' } } },
    });
    assert.equal(pubRes.status, 200);
    await sse4.waitForEvent('hero_published', 4000, (d) => d?.heroConfig?.text?.kickerText === 'LIVE PUBLISHED 4.0');

    // Archive SPL 3.0 & Verify Read-Only Enforcement + Snapshot
    const archRes = await apiJson(baseUrl, '/api/seasons/season-4/status', {
      method: 'PATCH',
      token: adminToken,
      body: { status: 'archived' },
    });
    assert.equal(archRes.status, 200);

    const archWriteAttempt = await apiJson(baseUrl, '/api/tournament/matches/s3_m1?season=season-4', {
      method: 'PATCH',
      token: adminToken,
      body: { scoreA: 0, scoreB: 21 },
    });
    assert.equal(archWriteAttempt.status, 403, 'Archived SPL 3.0 must reject match mutations with 403');

    const snapRes = await apiJson(baseUrl, '/api/seasons/season-4/snapshot', { token: adminToken });
    assert.equal(snapRes.status, 200);
    assert.equal(snapRes.data.matches[0].scoreA, 21, 'SPL 3.0 match score must remain untouched');
    assert.equal(snapRes.data.season.historicalSummary.champions, 'Karan & Saptrishi');

    console.log('✓ Phase 6 integration, security, cross-season isolation, PII masking & SSE sync tests PASSED');
  } finally {
    sse3.close();
    sse4.close();
    if (serverProc && !serverProc.killed) serverProc.kill('SIGTERM');
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
}

runFullSystemValidation().catch((err) => {
  console.error('✗ Phase 6 validation failed:', err);
  process.exit(1);
});
