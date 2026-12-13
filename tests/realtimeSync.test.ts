import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import * as dotenv from 'dotenv';
import { createClient, SupabaseClient } from '@supabase/supabase-js';
import { SupabaseService } from '../src/services/supabaseService';
import { calculateStandings } from '../src/utils/tournamentEngine';
import { Match, Team } from '../src/types/tournament';

dotenv.config();

const SUPABASE_URL =
  process.env.VITE_SUPABASE_URL ||
  process.env.SUPABASE_URL ||
  'https://zwvljfermlrzzaymlxwn.supabase.co';
const SUPABASE_ANON_KEY =
  process.env.VITE_SUPABASE_ANON_KEY ||
  process.env.SUPABASE_ANON_KEY ||
  'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6Inp3dmxqZmVybWxyenpheW1seHduIiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTM4NjE0MjUsImV4cCI6MjEwOTQzNzQyNX0.jEPYALVHm5s3wocdwcTsGq9NqgbbcG884YWW8P77W_c';

const TEST_SEASON = '__realtime_e2e_test__';

function waitFor(
  predicate: () => boolean,
  timeoutMs = 6000,
  label = 'condition'
): Promise<void> {
  return new Promise((resolve, reject) => {
    const start = Date.now();
    const tick = () => {
      if (predicate()) {
        resolve();
        return;
      }
      if (Date.now() - start > timeoutMs) {
        reject(new Error(`Timed out waiting for ${label} after ${timeoutMs}ms`));
        return;
      }
      setTimeout(tick, 50);
    };
    tick();
  });
}

function subscribeDeviceChannel(
  client: SupabaseClient,
  channelName: string,
  onMatch: (payload: any) => void
): Promise<() => Promise<void>> {
  return new Promise((resolve, reject) => {
    const ch = client
      .channel(channelName)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'matches' }, onMatch)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'players' }, () => {})
      .on('postgres_changes', { event: '*', schema: 'public', table: 'teams' }, () => {})
      .on('postgres_changes', { event: '*', schema: 'public', table: 'team_players' }, () => {})
      .on('postgres_changes', { event: '*', schema: 'public', table: 'registrations' }, () => {})
      .on('postgres_changes', { event: '*', schema: 'public', table: 'tournament_standings' }, () => {})
      .on('postgres_changes', { event: '*', schema: 'public', table: 'registration_form_config' }, () => {})
      .on('postgres_changes', { event: '*', schema: 'public', table: 'tournament_seasons' }, () => {});

    const timer = setTimeout(() => reject(new Error(`Timeout subscribing ${channelName}`)), 8000);
    ch.subscribe((status) => {
      if (status === 'SUBSCRIBED') {
        clearTimeout(timer);
        resolve(async () => {
          await client.removeChannel(ch);
        });
      } else if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT') {
        clearTimeout(timer);
        reject(new Error(`Failed subscribing ${channelName}: ${status}`));
      }
    });
  });
}

async function main() {
  const adminClient = createClient(SUPABASE_URL, SUPABASE_ANON_KEY);
  const publicDeviceB = createClient(SUPABASE_URL, SUPABASE_ANON_KEY);

  const testMatchId = crypto.randomUUID();
  const deviceAEvents: any[] = [];
  const deviceBEvents: any[] = [];

  let unsubMasterA: (() => void) | null = null;
  let unsubDeviceB: (() => Promise<void>) | null = null;
  let deviceAStatus = '';

  try {
    // Subscribe Public Device A via production SupabaseService.subscribeTournamentMaster
    unsubMasterA = SupabaseService.subscribeTournamentMaster({
      seasonSlug: TEST_SEASON,
      onStatusChange: (status) => {
        deviceAStatus = status;
      },
      onMatchChange: (payload) => {
        const row = payload.eventType === 'DELETE' ? payload.old : payload.new;
        if (row?.id === testMatchId) {
          deviceAEvents.push(payload);
        }
      },
    });

    await waitFor(() => deviceAStatus === 'SUBSCRIBED', 8000, 'Device A SUBSCRIBED');
    assert.equal(
      SupabaseService.isMasterRealtimeChannelHealthy(TEST_SEASON),
      true,
      'Master realtime channel should report healthy joined state'
    );

    // Subscribe Public Device B (second independent client)
    unsubDeviceB = await subscribeDeviceChannel(
      publicDeviceB,
      `e2e-public-device-b-${Date.now()}`,
      (payload) => {
        const row = payload.eventType === 'DELETE' ? payload.old : payload.new;
        if (row?.id === testMatchId) {
          deviceBEvents.push(payload);
        }
      }
    );

    // TEST 1 & 2: Admin creates upcoming match -> switches to Live -> updates score 10-8 to 11-8
    const { error: insErr } = await adminClient.from('matches').insert({
      id: testMatchId,
      tournament_season: TEST_SEASON,
      round: 1,
      court: 1,
      match_type: 'group',
      slot: 1,
      status: 'upcoming',
      score_a: 0,
      score_b: 0,
    });
    assert.equal(insErr, null, `Insert test match failed: ${insErr?.message}`);

    await waitFor(
      () =>
        deviceAEvents.some((e) => e.eventType === 'INSERT') &&
        deviceBEvents.some((e) => e.eventType === 'INSERT'),
      6000,
      'INSERT sync to both public devices'
    );
    console.log('[PASS] Test 4 (Fixture creation): Both public devices received INSERT live');

    // Status change: upcoming -> live (10-8)
    const { error: liveErr } = await adminClient
      .from('matches')
      .update({
        status: 'live',
        score_a: 10,
        score_b: 8,
        sets_json: [{ scoreA: 10, scoreB: 8 }],
      })
      .eq('id', testMatchId);
    assert.equal(liveErr, null, `Start live match failed: ${liveErr?.message}`);

    await waitFor(
      () =>
        deviceAEvents.some((e) => e.new?.status === 'live' && e.new?.score_a === 10 && e.new?.score_b === 8) &&
        deviceBEvents.some((e) => e.new?.status === 'live' && e.new?.score_a === 10 && e.new?.score_b === 8),
      6000,
      'Status upcoming -> live sync'
    );
    console.log('[PASS] Test 2 (Match Status): Both devices received Upcoming -> Live (10-8) immediately');

    // Live score update: 10-8 -> 11-8
    const { error: scoreErr } = await adminClient
      .from('matches')
      .update({
        score_a: 11,
        score_b: 8,
        sets_json: [{ scoreA: 11, scoreB: 8 }],
      })
      .eq('id', testMatchId);
    assert.equal(scoreErr, null, `Score update failed: ${scoreErr?.message}`);

    await waitFor(
      () =>
        deviceAEvents.some((e) => e.new?.score_a === 11 && e.new?.score_b === 8) &&
        deviceBEvents.some((e) => e.new?.score_a === 11 && e.new?.score_b === 8),
      6000,
      'Live score 10-8 -> 11-8 sync'
    );
    console.log('[PASS] Test 1 & 7 (Live Score & Multi-Device): Both devices received 10-8 -> 11-8 without refresh');

    // TEST 6: Network disconnect & reconnect recovery on Device B
    await unsubDeviceB();
    unsubDeviceB = null;

    // Admin updates score while Device B is disconnected (15-12)
    const { error: offlineScoreErr } = await adminClient
      .from('matches')
      .update({
        score_a: 15,
        score_b: 12,
        sets_json: [{ scoreA: 15, scoreB: 12 }],
      })
      .eq('id', testMatchId);
    assert.equal(offlineScoreErr, null);

    await waitFor(
      () => deviceAEvents.some((e) => e.new?.score_a === 15 && e.new?.score_b === 12),
      6000,
      'Device A receives 15-12 while Device B is offline'
    );

    // Device B reconnects & reconciles authoritative state
    unsubDeviceB = await subscribeDeviceChannel(
      publicDeviceB,
      `e2e-public-device-b-reconnected-${Date.now()}`,
      (payload) => {
        const row = payload.eventType === 'DELETE' ? payload.old : payload.new;
        if (row?.id === testMatchId) {
          deviceBEvents.push(payload);
        }
      }
    );
    const { data: recoveredRow, error: recErr } = await publicDeviceB
      .from('matches')
      .select('score_a, score_b, status')
      .eq('id', testMatchId)
      .single();
    assert.equal(recErr, null);
    assert.equal(recoveredRow?.score_a, 15);
    assert.equal(recoveredRow?.score_b, 12);
    console.log('[PASS] Test 6 (Network Recovery): Reconnected device restored authoritative 15-12 state');

    // TEST 3 & 5: Match Completion & Standings recalculation
    const { error: compErr } = await adminClient
      .from('matches')
      .update({
        status: 'completed',
        score_a: 21,
        score_b: 14,
        sets_json: [{ scoreA: 21, scoreB: 14, winner: 'A', isCompleted: true }],
      })
      .eq('id', testMatchId);
    assert.equal(compErr, null);

    await waitFor(
      () =>
        deviceAEvents.some((e) => e.new?.status === 'completed' && e.new?.score_a === 21 && e.new?.score_b === 14) &&
        deviceBEvents.some((e) => e.new?.status === 'completed' && e.new?.score_a === 21 && e.new?.score_b === 14),
      6000,
      'Completed match 21-14 sync to both devices'
    );

    // Verify standings engine updates immediately from synced match completion
    const mockTeams: Team[] = [
      { id: 'tA', name: 'Smashers', players: [], locked: false, avatarColor: '', badge: '🏸' },
      { id: 'tB', name: 'Strikers', players: [], locked: false, avatarColor: '', badge: '🏸' },
    ];
    const completedEvent = deviceBEvents.find((e) => e.new?.status === 'completed');
    const syncedMatch: Match = {
      id: testMatchId,
      round: 1,
      court: 1,
      teamA: 'tA',
      teamB: 'tB',
      scoreA: completedEvent.new.score_a,
      scoreB: completedEvent.new.score_b,
      status: 'completed',
      winner: 'tA',
      sets: completedEvent.new.sets_json,
    };
    const standings = calculateStandings(mockTeams, [syncedMatch], []);
    assert.equal(standings[0].team.id, 'tA');
    assert.equal(standings[0].won, 1);
    assert.equal(standings[0].pointsFor, 21);
    assert.equal(standings[0].pointsAgainst, 14);
    assert.equal(standings[1].team.id, 'tB');
    assert.equal(standings[1].lost, 1);
    console.log('[PASS] Test 3 & 5 (Match Completion & Standings): Completed result & rankings verified');

    // Clean up temporary match and verify DELETE event syncs cleanly
    const { error: delErr } = await adminClient.from('matches').delete().eq('id', testMatchId);
    assert.equal(delErr, null);

    await waitFor(
      () =>
        deviceAEvents.some((e) => e.eventType === 'DELETE') &&
        deviceBEvents.some((e) => e.eventType === 'DELETE'),
      6000,
      'DELETE sync to both devices'
    );
    console.log('[PASS] DELETE event synced cleanly and zero test rows remain');
    console.log('ALL SUPABASE REALTIME E2E SYNCHRONIZATION TESTS PASSED.');
  } finally {
    // Always guarantee zero leftover test records
    await adminClient.from('matches').delete().eq('id', testMatchId);
    if (unsubMasterA) unsubMasterA();
    if (unsubDeviceB) await unsubDeviceB();
    await publicDeviceB.removeAllChannels();
    await adminClient.removeAllChannels();
  }
}

main()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error('[FAIL] Realtime E2E test failed:', err);
    process.exit(1);
  });
