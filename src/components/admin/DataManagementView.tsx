import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Database,
  History,
  Layers,
  Loader2,
  Lock,
  RefreshCw,
  RotateCcw,
  ShieldAlert,
  Trash2,
  X,
  XCircle,
  ArrowRight,
  ChevronLeft,
} from 'lucide-react';
import { useTournament } from '../../context/TournamentContext';
import { SupabaseService } from '../../services/supabaseService';
import { AuthService } from '../../services/authService';
import { NavTab } from '../common/Header';
import {
  DataManagementActionResult,
  DataManagementOverview,
  DataManagementSeasonCounts,
} from '../../types/tournament';

interface DataManagementViewProps {
  onSelectTab?: (tab: NavTab) => void;
}

type ActiveModalType = null | 'reset_session' | 'delete_session' | 'complete_reset';

function formatAuditActionLabel(action: string): { label: string; className: string } {
  switch (action) {
    case 'data_reset_session':
      return {
        label: 'Session Reset',
        className: 'bg-amber-500/15 text-amber-300 border border-amber-500/30',
      };
    case 'data_delete_session':
      return {
        label: 'Session Deleted',
        className: 'bg-orange-500/15 text-orange-300 border border-orange-500/30',
      };
    case 'data_complete_reset':
      return {
        label: 'Complete Reset',
        className: 'bg-rose-500/15 text-rose-300 border border-rose-500/35',
      };
    default:
      return {
        label: action,
        className: 'bg-slate-800 text-slate-300 border border-white/10',
      };
  }
}

function summarizeDeletedCounts(deleted?: Record<string, number>): string {
  if (!deleted || typeof deleted !== 'object') return 'No rows affected';
  const labels: Record<string, string> = {
    seasons: 'seasons',
    matches: 'matches',
    matchScores: 'scores',
    teams: 'teams',
    teamPlayers: 'roster links',
    registrations: 'registrations',
    standings: 'standings',
    playoffMatches: 'playoff matches',
    playoffBrackets: 'brackets',
    tokens: 'tokens',
    players: 'players',
    formConfigs: 'form configs',
  };
  const parts = Object.entries(deleted)
    .filter(([, count]) => typeof count === 'number' && count > 0)
    .map(([key, count]) => `${count} ${labels[key] || key}`);
  return parts.length > 0 ? parts.join(', ') : 'Cleaned operational state (0 rows)';
}

function formatTimestamp(iso?: string): string {
  if (!iso) return '—';
  try {
    return new Date(iso).toLocaleString(undefined, {
      year: 'numeric',
      month: 'short',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
    });
  } catch {
    return iso;
  }
}

export const DataManagementView: React.FC<DataManagementViewProps> = ({ onSelectTab }) => {
  const { activeSeason, syncAfterDataManagementAction } = useTournament();
  const currentUser = AuthService.getCurrentUser();
  const isSuperAdmin = AuthService.isSuperAdmin();
  const canManageTournament = AuthService.canManageTournament();

  const [overview, setOverview] = useState<DataManagementOverview | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [selectedSeasonSlug, setSelectedSeasonSlug] = useState<string>(activeSeason.seasonSlug || '');

  // Action feedback
  const [banner, setBanner] = useState<{
    type: 'success' | 'error';
    title: string;
    message: string;
    details?: string;
  } | null>(null);

  // Modal & confirmation states
  const [activeModal, setActiveModal] = useState<ActiveModalType>(null);
  const [confirmationInput, setConfirmationInput] = useState<string>('');
  const [completeResetStep, setCompleteResetStep] = useState<1 | 2>(1);
  const [acknowledgedIrreversible, setAcknowledgedIrreversible] = useState<boolean>(false);
  const [isExecuting, setIsExecuting] = useState<boolean>(false);

  const loadOverview = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    const res = await SupabaseService.fetchDataManagementOverview();
    if (!res.success || !res.overview) {
      setLoadError(res.error || 'Unable to load Data Management overview.');
      setLoading(false);
      return;
    }
    setOverview(res.overview);
    setSelectedSeasonSlug((prev) => {
      const list = res.overview?.seasons || [];
      if (prev && list.some((s) => s.seasonSlug === prev)) return prev;
      if (res.overview?.activeSeasonSlug && list.some((s) => s.seasonSlug === res.overview?.activeSeasonSlug)) {
        return res.overview.activeSeasonSlug;
      }
      return list[0]?.seasonSlug || '';
    });
    setLoading(false);
  }, []);

  useEffect(() => {
    void loadOverview();
  }, [loadOverview]);

  const selectedSeason: DataManagementSeasonCounts | null = useMemo(() => {
    if (!overview || overview.seasons.length === 0) return null;
    return (
      overview.seasons.find((s) => s.seasonSlug === selectedSeasonSlug) ||
      overview.seasons.find((s) => s.isActive) ||
      overview.seasons[0] ||
      null
    );
  }, [overview, selectedSeasonSlug]);

  const openModal = (modalType: ActiveModalType) => {
    if (isExecuting) return;
    setActiveModal(modalType);
    setConfirmationInput('');
    setCompleteResetStep(1);
    setAcknowledgedIrreversible(false);
  };

  const closeModal = () => {
    if (isExecuting) return;
    setActiveModal(null);
    setConfirmationInput('');
    setCompleteResetStep(1);
    setAcknowledgedIrreversible(false);
  };

  const handleActionResult = async (
    result: DataManagementActionResult,
    successTitle: string,
    targetSlug?: string | null
  ) => {
    if (!result.success) {
      setBanner({
        type: 'error',
        title: 'Operation Could Not Be Completed',
        message: result.error || 'An unexpected error occurred while executing the database operation.',
      });
      return;
    }

    setActiveModal(null);
    setConfirmationInput('');
    setCompleteResetStep(1);
    setAcknowledgedIrreversible(false);

    await syncAfterDataManagementAction(result.operation, targetSlug || result.seasonSlug || null);
    await loadOverview();

    setBanner({
      type: 'success',
      title: successTitle,
      message: result.message || 'Operation completed successfully and all active views have been refreshed.',
      details: summarizeDeletedCounts(result.deleted),
    });
  };

  const handleResetSession = async () => {
    if (isExecuting || !selectedSeason || confirmationInput.trim() !== 'RESET SESSION') return;
    setIsExecuting(true);
    setBanner(null);
    try {
      const result = await SupabaseService.resetCurrentSeasonData(
        selectedSeason.seasonSlug,
        confirmationInput.trim()
      );
      await handleActionResult(
        result,
        `SPL ${selectedSeason.seasonNumber} Session Reset Complete`,
        selectedSeason.seasonSlug
      );
    } finally {
      setIsExecuting(false);
    }
  };

  const handleDeleteSession = async () => {
    if (isExecuting || !selectedSeason || confirmationInput.trim() !== 'DELETE SESSION') return;
    setIsExecuting(true);
    setBanner(null);
    try {
      const result = await SupabaseService.deleteSeasonPermanently(
        selectedSeason.seasonSlug,
        confirmationInput.trim()
      );
      await handleActionResult(
        result,
        `SPL ${selectedSeason.seasonNumber} Permanently Deleted`,
        selectedSeason.seasonSlug
      );
    } finally {
      setIsExecuting(false);
    }
  };

  const handleCompleteReset = async () => {
    if (
      isExecuting ||
      !isSuperAdmin ||
      completeResetStep !== 2 ||
      confirmationInput.trim() !== 'DELETE ALL SPL DATA' ||
      !acknowledgedIrreversible
    ) {
      return;
    }
    setIsExecuting(true);
    setBanner(null);
    try {
      const result = await SupabaseService.resetAllSplData(confirmationInput.trim(), true);
      await handleActionResult(result, 'Complete SPL Data Reset Executed', null);
    } finally {
      setIsExecuting(false);
    }
  };

  if (!canManageTournament) {
    return (
      <div className="mx-auto max-w-4xl px-4 py-12">
        <div className="rounded-2xl border border-rose-500/25 bg-slate-900/75 p-8 text-center">
          <div className="mx-auto mb-4 flex h-12 w-12 items-center justify-center rounded-xl bg-rose-500/15 border border-rose-500/30">
            <Lock className="h-6 w-6 text-rose-400" />
          </div>
          <h2 className="text-xl font-bold text-white">Administrator Access Required</h2>
          <p className="mt-2 text-sm text-slate-400">
            Data Management controls are restricted to authorized SPL Tournament Directors and Super Administrators.
          </p>
        </div>
      </div>
    );
  }

  return (
    <div className="mx-auto max-w-7xl px-3 sm:px-6 lg:px-8 py-6 sm:py-8 space-y-6">
      {/* Page Header */}
      <div className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between border-b border-white/10 pb-5">
        <div className="space-y-1.5">
          <div className="flex items-center gap-2 text-xs font-mono font-semibold uppercase tracking-wider text-amber-400">
            <Database className="h-3.5 w-3.5" />
            <span>SPL Administrative Controls</span>
          </div>
          <h1 className="text-2xl sm:text-3xl font-black tracking-tight text-white">
            Data Management
          </h1>
          <p className="text-sm text-slate-400 max-w-2xl">
            Safely reset an active tournament session, remove an individual SPL edition, or perform a full
            database cleanup while keeping administrator accounts and database tables intact.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          {onSelectTab && (
            <button
              type="button"
              onClick={() => onSelectTab('seasons')}
              className="inline-flex items-center gap-2 rounded-xl border border-white/10 bg-slate-900/80 px-4 py-2.5 min-h-[44px] text-xs font-semibold text-slate-200 hover:bg-slate-800 hover:text-white transition-colors cursor-pointer"
            >
              <Layers className="h-4 w-4 text-amber-400" />
              <span>Season Management</span>
            </button>
          )}
          <button
            type="button"
            onClick={() => void loadOverview()}
            disabled={loading || isExecuting}
            className="inline-flex items-center gap-2 rounded-xl border border-white/10 bg-slate-900/80 px-4 py-2.5 min-h-[44px] text-xs font-semibold text-slate-200 hover:bg-slate-800 hover:text-white disabled:opacity-50 transition-colors cursor-pointer"
          >
            <RefreshCw className={`h-4 w-4 text-slate-300 ${loading ? 'animate-spin' : ''}`} />
            <span>Refresh Counts</span>
          </button>
        </div>
      </div>

      {/* Feedback Banner */}
      {banner && (
        <div
          role="status"
          className={`flex items-start justify-between gap-3 rounded-2xl border p-4 ${
            banner.type === 'success'
              ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-100'
              : 'border-rose-500/35 bg-rose-500/10 text-rose-100'
          }`}
        >
          <div className="flex items-start gap-3">
            {banner.type === 'success' ? (
              <CheckCircle2 className="mt-0.5 h-5 w-5 shrink-0 text-emerald-400" />
            ) : (
              <XCircle className="mt-0.5 h-5 w-5 shrink-0 text-rose-400" />
            )}
            <div className="space-y-1">
              <p className="text-sm font-bold">{banner.title}</p>
              <p className="text-xs sm:text-sm opacity-90">{banner.message}</p>
              {banner.details && (
                <p className="text-xs font-mono text-emerald-300/90">
                  Summary: {banner.details}
                </p>
              )}
            </div>
          </div>
          <button
            type="button"
            onClick={() => setBanner(null)}
            aria-label="Dismiss notification"
            className="rounded-lg p-1.5 hover:bg-white/10 transition-colors cursor-pointer"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      )}

      {loadError && (
        <div className="rounded-2xl border border-rose-500/30 bg-rose-500/10 p-4 text-sm text-rose-200 flex items-center justify-between gap-4">
          <span>{loadError}</span>
          <button
            type="button"
            onClick={() => void loadOverview()}
            className="rounded-lg bg-rose-500/20 px-3 py-1.5 text-xs font-semibold hover:bg-rose-500/30 cursor-pointer"
          >
            Retry
          </button>
        </div>
      )}

      {/* Target SPL Session Selector & Live Record Summary */}
      <section className="rounded-2xl border border-white/10 bg-slate-900/70 p-4 sm:p-5 space-y-4">
        <div className="flex flex-col gap-3 md:flex-row md:items-center md:justify-between">
          <div>
            <h2 className="text-sm font-bold text-white">Target SPL Session</h2>
            <p className="text-xs text-slate-400">
              Choose which SPL edition applies to Reset Current Session and Delete Current Session actions.
            </p>
          </div>

          <div className="w-full md:w-80">
            <label htmlFor="dm-season-select" className="sr-only">
              Select Target SPL Session
            </label>
            <select
              id="dm-season-select"
              value={selectedSeason?.seasonSlug || ''}
              onChange={(e) => setSelectedSeasonSlug(e.target.value)}
              disabled={loading || !overview || overview.seasons.length === 0 || isExecuting}
              className="w-full rounded-xl border border-white/15 bg-slate-950/90 px-3.5 py-2.5 min-h-[44px] text-sm font-medium text-white focus:border-amber-400 focus:outline-none disabled:opacity-50"
            >
              {!overview || overview.seasons.length === 0 ? (
                <option value="">No SPL editions currently exist</option>
              ) : (
                overview.seasons.map((s) => (
                  <option key={s.seasonSlug} value={s.seasonSlug}>
                    SPL {s.seasonNumber} — {s.editionName} ({s.tournamentYear})
                    {s.isActive ? ' [Active]' : ''}
                  </option>
                ))
              )}
            </select>
          </div>
        </div>

        {loading && !overview ? (
          <div className="grid grid-cols-2 sm:grid-cols-5 gap-3">
            {[1, 2, 3, 4, 5].map((i) => (
              <div key={i} className="h-16 rounded-xl bg-slate-800/60 animate-pulse" />
            ))}
          </div>
        ) : selectedSeason ? (
          <div className="grid grid-cols-2 sm:grid-cols-5 gap-3">
            <div className="rounded-xl border border-white/10 bg-slate-950/60 p-3">
              <p className="text-[11px] font-medium uppercase tracking-wider text-slate-400">Matches</p>
              <div className="mt-1 flex items-baseline gap-2">
                <span className="text-xl font-bold tabular-nums text-white">{selectedSeason.matchesCount}</span>
                {selectedSeason.liveMatchesCount > 0 && (
                  <span className="text-[11px] font-semibold text-rose-400">
                    {selectedSeason.liveMatchesCount} live
                  </span>
                )}
              </div>
            </div>
            <div className="rounded-xl border border-white/10 bg-slate-950/60 p-3">
              <p className="text-[11px] font-medium uppercase tracking-wider text-slate-400">Teams</p>
              <p className="mt-1 text-xl font-bold tabular-nums text-white">{selectedSeason.teamsCount}</p>
            </div>
            <div className="rounded-xl border border-white/10 bg-slate-950/60 p-3">
              <p className="text-[11px] font-medium uppercase tracking-wider text-slate-400">Registrations</p>
              <p className="mt-1 text-xl font-bold tabular-nums text-white">{selectedSeason.registrationsCount}</p>
            </div>
            <div className="rounded-xl border border-white/10 bg-slate-950/60 p-3">
              <p className="text-[11px] font-medium uppercase tracking-wider text-slate-400">Playoff Matches</p>
              <p className="mt-1 text-xl font-bold tabular-nums text-white">{selectedSeason.playoffMatchesCount}</p>
            </div>
            <div className="col-span-2 sm:col-span-1 rounded-xl border border-white/10 bg-slate-950/60 p-3">
              <p className="text-[11px] font-medium uppercase tracking-wider text-slate-400">Session Status</p>
              <p className="mt-1 text-sm font-bold capitalize text-amber-300">
                {selectedSeason.status}
                {selectedSeason.isActive ? ' · Live Site' : ''}
              </p>
            </div>
          </div>
        ) : (
          <div className="rounded-xl border border-dashed border-white/15 bg-slate-950/40 p-5 text-center space-y-2">
            <p className="text-sm font-semibold text-slate-200">No SPL tournament sessions found.</p>
            <p className="text-xs text-slate-400">
              All editions have been cleared. Open Season Management to create a brand-new SPL edition.
            </p>
            {onSelectTab && (
              <button
                type="button"
                onClick={() => onSelectTab('seasons')}
                className="mt-2 inline-flex items-center gap-1.5 rounded-xl bg-amber-400 px-4 py-2 text-xs font-bold text-slate-950 hover:bg-amber-300 cursor-pointer"
              >
                <span>Create New Season</span>
                <ArrowRight className="h-3.5 w-3.5" />
              </button>
            )}
          </div>
        )}
      </section>

      {/* Three Visually Distinct Action Cards */}
      <section className="grid grid-cols-1 lg:grid-cols-3 gap-5">
        {/* Card 1: Reset Current SPL Session */}
        <article className="flex flex-col justify-between rounded-2xl border border-amber-500/25 bg-slate-900/75 p-5 sm:p-6">
          <div className="space-y-4">
            <div className="flex items-start justify-between gap-3">
              <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-amber-500/15 border border-amber-500/30">
                <RotateCcw className="h-5 w-5 text-amber-400" />
              </div>
              <span className="text-[11px] font-mono font-semibold uppercase tracking-wider text-amber-300">
                Session Reset
              </span>
            </div>

            <div>
              <h2 className="text-lg font-bold text-white">Reset Current SPL Session</h2>
              <p className="mt-1 text-xs leading-relaxed text-slate-400">
                Restart the selected SPL edition from a clean unstarted state without deleting the season,
                registered player profiles, or branding setup.
              </p>
            </div>

            <div className="space-y-3 border-t border-white/10 pt-3 text-xs">
              <div>
                <p className="font-semibold text-amber-300 mb-1.5">Clears for selected session:</p>
                <ul className="space-y-1 text-slate-300 list-disc pl-4">
                  <li>All match records, live scores &amp; results</li>
                  <li>Team assignments, fixtures &amp; session stats</li>
                  <li>Knockout stages, playoffs &amp; qualification data</li>
                  <li>Live broadcast config, standings &amp; announcements</li>
                </ul>
              </div>
              <div>
                <p className="font-semibold text-emerald-400 mb-1.5">Safely preserved:</p>
                <ul className="space-y-1 text-slate-400 list-disc pl-4">
                  <li>Player master profiles &amp; registrations</li>
                  <li>Hero branding, form templates &amp; global settings</li>
                  <li>Admin accounts &amp; all other SPL editions</li>
                </ul>
              </div>
            </div>
          </div>

          <div className="mt-6 pt-4 border-t border-white/10">
            <button
              type="button"
              disabled={!selectedSeason || isExecuting}
              onClick={() => openModal('reset_session')}
              className="w-full inline-flex items-center justify-center gap-2 rounded-xl bg-amber-500/15 hover:bg-amber-500/25 border border-amber-500/40 px-4 py-3 min-h-[44px] text-sm font-bold text-amber-300 hover:text-amber-200 disabled:opacity-45 disabled:cursor-not-allowed transition-colors cursor-pointer"
            >
              <RotateCcw className="h-4 w-4" />
              <span>Reset Current Session</span>
            </button>
          </div>
        </article>

        {/* Card 2: Delete Current SPL Session */}
        <article className="flex flex-col justify-between rounded-2xl border border-orange-500/30 bg-slate-900/75 p-5 sm:p-6">
          <div className="space-y-4">
            <div className="flex items-start justify-between gap-3">
              <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-orange-500/15 border border-orange-500/30">
                <Trash2 className="h-5 w-5 text-orange-400" />
              </div>
              <span className="text-[11px] font-mono font-semibold uppercase tracking-wider text-orange-300">
                Permanent Removal
              </span>
            </div>

            <div>
              <h2 className="text-lg font-bold text-white">Delete Current SPL Session</h2>
              <p className="mt-1 text-xs leading-relaxed text-slate-400">
                Permanently remove the selected SPL edition and every record exclusively tied to it.
                {selectedSeason ? (
                  <span className="block mt-1 font-semibold text-orange-300">
                    Selected: SPL {selectedSeason.seasonNumber} — {selectedSeason.editionName}
                  </span>
                ) : null}
              </p>
            </div>

            <div className="space-y-3 border-t border-white/10 pt-3 text-xs">
              <div>
                <p className="font-semibold text-orange-300 mb-1.5">Permanently deletes:</p>
                <ul className="space-y-1 text-slate-300 list-disc pl-4">
                  <li>The selected SPL edition configuration</li>
                  <li>All session matches, scores, standings &amp; playoffs</li>
                  <li>All session teams, registrations &amp; tokens</li>
                  <li>Session-only form configs &amp; branding</li>
                </ul>
              </div>
              <div>
                <p className="font-semibold text-emerald-400 mb-1.5">Safely preserved:</p>
                <ul className="space-y-1 text-slate-400 list-disc pl-4">
                  <li>All other SPL editions &amp; historical archives</li>
                  <li>Shared master player profiles &amp; audit logs</li>
                  <li>Administrator accounts &amp; authentication</li>
                </ul>
              </div>
            </div>
          </div>

          <div className="mt-6 pt-4 border-t border-white/10">
            <button
              type="button"
              disabled={!selectedSeason || isExecuting}
              onClick={() => openModal('delete_session')}
              className="w-full inline-flex items-center justify-center gap-2 rounded-xl bg-orange-500/15 hover:bg-orange-500/25 border border-orange-500/40 px-4 py-3 min-h-[44px] text-sm font-bold text-orange-300 hover:text-orange-200 disabled:opacity-45 disabled:cursor-not-allowed transition-colors cursor-pointer"
            >
              <Trash2 className="h-4 w-4" />
              <span>Delete Current Session</span>
            </button>
          </div>
        </article>

        {/* Card 3: Complete SPL Data Reset */}
        <article className="flex flex-col justify-between rounded-2xl border border-rose-500/35 bg-slate-900/75 p-5 sm:p-6">
          <div className="space-y-4">
            <div className="flex items-start justify-between gap-3">
              <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-rose-500/15 border border-rose-500/35">
                <ShieldAlert className="h-5 w-5 text-rose-400" />
              </div>
              <span className="text-[11px] font-mono font-semibold uppercase tracking-wider text-rose-300">
                Super Admin Only
              </span>
            </div>

            <div>
              <h2 className="text-lg font-bold text-white">Complete SPL Data Reset</h2>
              <p className="mt-1 text-xs leading-relaxed text-slate-400">
                Permanently wipe every tournament record across all SPL editions and return the system to a
                clean initial state.
                {overview && (
                  <span className="block mt-1 font-mono text-[11px] text-rose-300 tabular-nums">
                    Scope: {overview.totals.seasonsCount} editions · {overview.totals.matchesCount} matches ·{' '}
                    {overview.totals.teamsCount} teams · {overview.totals.registrationsCount} registrations
                  </span>
                )}
              </p>
            </div>

            <div className="space-y-3 border-t border-white/10 pt-3 text-xs">
              <div>
                <p className="font-semibold text-rose-300 mb-1.5">Permanently removes across ALL editions:</p>
                <ul className="space-y-1 text-slate-300 list-disc pl-4">
                  <li>All SPL seasons &amp; historical tournament records</li>
                  <li>All matches, scores, rankings &amp; player statistics</li>
                  <li>All registrations, team rosters &amp; lottery tokens</li>
                  <li>All playoff brackets &amp; knockout records</li>
                </ul>
              </div>
              <div>
                <p className="font-semibold text-emerald-400 mb-1.5">Strictly preserved:</p>
                <ul className="space-y-1 text-slate-400 list-disc pl-4">
                  <li>Admin accounts &amp; login credentials</li>
                  <li>Database schema, tables &amp; Supabase setup</li>
                  <li>Global application code &amp; audit trail</li>
                </ul>
              </div>
            </div>
          </div>

          <div className="mt-6 pt-4 border-t border-white/10 space-y-2">
            {!isSuperAdmin && (
              <p className="flex items-center gap-1.5 text-[11px] text-slate-400">
                <Lock className="h-3.5 w-3.5 text-rose-400 shrink-0" />
                <span>Requires Super Administrator role ({currentUser?.role || 'restricted'}).</span>
              </p>
            )}
            <button
              type="button"
              disabled={!isSuperAdmin || isExecuting}
              onClick={() => openModal('complete_reset')}
              className="w-full inline-flex items-center justify-center gap-2 rounded-xl bg-rose-600/20 hover:bg-rose-600/35 border border-rose-500/50 px-4 py-3 min-h-[44px] text-sm font-bold text-rose-200 hover:text-white disabled:opacity-45 disabled:cursor-not-allowed transition-colors cursor-pointer"
            >
              <ShieldAlert className="h-4 w-4" />
              <span>Delete All SPL Data</span>
            </button>
          </div>
        </article>
      </section>

      {/* Administrative Audit Log */}
      <section className="rounded-2xl border border-white/10 bg-slate-900/70 overflow-hidden">
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2 border-b border-white/10 px-5 py-4">
          <div className="flex items-center gap-2.5">
            <History className="h-4 w-4 text-amber-400" />
            <h2 className="text-sm font-bold text-white">Data Management Audit Log</h2>
          </div>
          <p className="text-xs text-slate-400">
            Every reset and deletion is permanently logged with timestamp and administrator identity.
          </p>
        </div>

        {!overview || overview.auditLogs.length === 0 ? (
          <div className="px-5 py-8 text-center text-xs text-slate-400">
            No data reset or session deletion operations have been executed yet.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="border-b border-white/10 bg-slate-950/50 text-[11px] uppercase tracking-wider text-slate-400">
                  <th className="px-4 py-3 font-semibold">Timestamp</th>
                  <th className="px-4 py-3 font-semibold">Action</th>
                  <th className="px-4 py-3 font-semibold">Administrator</th>
                  <th className="px-4 py-3 font-semibold">Target Scope</th>
                  <th className="px-4 py-3 font-semibold">Affected Records</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-white/5 text-slate-300">
                {overview.auditLogs.map((entry) => {
                  const badge = formatAuditActionLabel(entry.action);
                  return (
                    <tr key={entry.id} className="hover:bg-white/[0.02]">
                      <td className="px-4 py-3 whitespace-nowrap font-mono text-[11px] text-slate-400 tabular-nums">
                        {formatTimestamp(entry.createdAt)}
                      </td>
                      <td className="px-4 py-3 whitespace-nowrap">
                        <span className={`inline-flex rounded-md px-2 py-0.5 text-[11px] font-semibold ${badge.className}`}>
                          {badge.label}
                        </span>
                      </td>
                      <td className="px-4 py-3 whitespace-nowrap">
                        <div className="font-semibold text-white">{entry.adminName || 'Administrator'}</div>
                        {entry.adminEmail && (
                          <div className="text-[11px] text-slate-400">{entry.adminEmail}</div>
                        )}
                      </td>
                      <td className="px-4 py-3 whitespace-nowrap font-mono text-[11px] text-slate-300">
                        {entry.seasonSlug || (entry.action === 'data_complete_reset' ? 'All SPL Editions' : entry.entityId || '—')}
                      </td>
                      <td className="px-4 py-3 text-slate-400 max-w-md">
                        {summarizeDeletedCounts(entry.details?.deleted)}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {/* ===================================================================== */}
      {/* MODAL 1: RESET CURRENT SESSION CONFIRMATION                           */}
      {/* ===================================================================== */}
      {activeModal === 'reset_session' && selectedSeason && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 backdrop-blur-sm p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="reset-session-title"
        >
          <div className="w-full max-w-lg rounded-2xl border border-amber-500/35 bg-slate-950 p-6 shadow-2xl space-y-5">
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-center gap-3">
                <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-amber-500/15 border border-amber-500/35">
                  <AlertTriangle className="h-5 w-5 text-amber-400" />
                </div>
                <div>
                  <h3 id="reset-session-title" className="text-lg font-bold text-white">
                    Confirm Session Reset
                  </h3>
                  <p className="text-xs text-amber-300">
                    SPL {selectedSeason.seasonNumber} — {selectedSeason.editionName} ({selectedSeason.tournamentYear})
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={closeModal}
                disabled={isExecuting}
                className="rounded-lg p-1.5 text-slate-400 hover:bg-white/10 hover:text-white cursor-pointer"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <div className="rounded-xl border border-amber-500/25 bg-amber-500/10 p-3.5 text-xs text-amber-100 space-y-1.5">
              <p className="font-semibold">
                This will immediately clear operational tournament data for SPL {selectedSeason.seasonNumber}:
              </p>
              <p className="text-amber-200/90 tabular-nums">
                {selectedSeason.matchesCount} matches · {selectedSeason.teamsCount} teams ·{' '}
                {selectedSeason.standingsCount} standing rows · {selectedSeason.playoffMatchesCount} playoff matches ·
                live broadcast &amp; announcements.
              </p>
              <p className="text-emerald-300">
                Preserved: Player master records, registrations, hero branding, admin accounts, and all other editions.
              </p>
            </div>

            <div className="space-y-2">
              <label htmlFor="confirm-reset-session" className="block text-xs font-semibold text-slate-300">
                Type <span className="font-mono font-bold text-amber-300">RESET SESSION</span> to confirm:
              </label>
              <input
                id="confirm-reset-session"
                type="text"
                autoComplete="off"
                value={confirmationInput}
                onChange={(e) => setConfirmationInput(e.target.value)}
                disabled={isExecuting}
                placeholder="RESET SESSION"
                className="w-full rounded-xl border border-white/15 bg-slate-900 px-3.5 py-2.5 min-h-[44px] font-mono text-sm text-white placeholder:text-slate-600 focus:border-amber-400 focus:outline-none"
              />
            </div>

            <div className="flex flex-col-reverse sm:flex-row sm:justify-end gap-2.5 pt-2">
              <button
                type="button"
                onClick={closeModal}
                disabled={isExecuting}
                className="rounded-xl border border-white/15 bg-slate-900 px-4 py-2.5 min-h-[44px] text-sm font-semibold text-slate-300 hover:bg-slate-800 cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => void handleResetSession()}
                disabled={isExecuting || confirmationInput.trim() !== 'RESET SESSION'}
                className="inline-flex items-center justify-center gap-2 rounded-xl bg-amber-500 px-5 py-2.5 min-h-[44px] text-sm font-bold text-slate-950 hover:bg-amber-400 disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer"
              >
                {isExecuting ? (
                  <>
                    <Loader2 className="h-4 w-4 animate-spin" />
                    <span>Resetting Session...</span>
                  </>
                ) : (
                  <>
                    <RotateCcw className="h-4 w-4" />
                    <span>Confirm Reset Session</span>
                  </>
                )}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ===================================================================== */}
      {/* MODAL 2: DELETE CURRENT SESSION CONFIRMATION                          */}
      {/* ===================================================================== */}
      {activeModal === 'delete_session' && selectedSeason && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 backdrop-blur-sm p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="delete-session-title"
        >
          <div className="w-full max-w-lg rounded-2xl border border-orange-500/40 bg-slate-950 p-6 shadow-2xl space-y-5">
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-center gap-3">
                <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-orange-500/15 border border-orange-500/35">
                  <Trash2 className="h-5 w-5 text-orange-400" />
                </div>
                <div>
                  <h3 id="delete-session-title" className="text-lg font-bold text-white">
                    Permanently Delete SPL Session
                  </h3>
                  <p className="text-xs font-semibold text-orange-300">
                    SPL {selectedSeason.seasonNumber} — {selectedSeason.editionName} ({selectedSeason.tournamentYear})
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={closeModal}
                disabled={isExecuting}
                className="rounded-lg p-1.5 text-slate-400 hover:bg-white/10 hover:text-white cursor-pointer"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <div className="rounded-xl border border-orange-500/30 bg-orange-500/10 p-3.5 text-xs text-orange-100 space-y-1.5">
              <p className="font-bold">This action cannot be undone.</p>
              <p className="text-orange-200/90 tabular-nums">
                Permanently deletes edition <span className="font-mono font-bold">{selectedSeason.seasonSlug}</span>{' '}
                including {selectedSeason.matchesCount} matches, {selectedSeason.teamsCount} teams,{' '}
                {selectedSeason.registrationsCount} registrations, standings, playoffs, tokens, and form configs.
              </p>
              {selectedSeason.isActive && (
                <p className="text-amber-300">
                  Because this is the currently active session, another remaining edition will automatically become active.
                </p>
              )}
              <p className="text-emerald-300">
                Preserved: Shared master player profiles, admin accounts, and all other SPL editions.
              </p>
            </div>

            <div className="space-y-2">
              <label htmlFor="confirm-delete-session" className="block text-xs font-semibold text-slate-300">
                Type <span className="font-mono font-bold text-orange-300">DELETE SESSION</span> to confirm:
              </label>
              <input
                id="confirm-delete-session"
                type="text"
                autoComplete="off"
                value={confirmationInput}
                onChange={(e) => setConfirmationInput(e.target.value)}
                disabled={isExecuting}
                placeholder="DELETE SESSION"
                className="w-full rounded-xl border border-white/15 bg-slate-900 px-3.5 py-2.5 min-h-[44px] font-mono text-sm text-white placeholder:text-slate-600 focus:border-orange-400 focus:outline-none"
              />
            </div>

            <div className="flex flex-col-reverse sm:flex-row sm:justify-end gap-2.5 pt-2">
              <button
                type="button"
                onClick={closeModal}
                disabled={isExecuting}
                className="rounded-xl border border-white/15 bg-slate-900 px-4 py-2.5 min-h-[44px] text-sm font-semibold text-slate-300 hover:bg-slate-800 cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => void handleDeleteSession()}
                disabled={isExecuting || confirmationInput.trim() !== 'DELETE SESSION'}
                className="inline-flex items-center justify-center gap-2 rounded-xl bg-orange-600 px-5 py-2.5 min-h-[44px] text-sm font-bold text-white hover:bg-orange-500 disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer"
              >
                {isExecuting ? (
                  <>
                    <Loader2 className="h-4 w-4 animate-spin" />
                    <span>Deleting Session...</span>
                  </>
                ) : (
                  <>
                    <Trash2 className="h-4 w-4" />
                    <span>Permanently Delete Session</span>
                  </>
                )}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ===================================================================== */}
      {/* MODAL 3: COMPLETE SPL DATA RESET (TWO-STEP CONFIRMATION)              */}
      {/* ===================================================================== */}
      {activeModal === 'complete_reset' && isSuperAdmin && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 backdrop-blur-sm p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="complete-reset-title"
        >
          <div className="w-full max-w-lg rounded-2xl border border-rose-500/50 bg-slate-950 p-6 shadow-2xl space-y-5">
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-center gap-3">
                <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-rose-600/20 border border-rose-500/45">
                  <ShieldAlert className="h-5 w-5 text-rose-400" />
                </div>
                <div>
                  <h3 id="complete-reset-title" className="text-lg font-bold text-white">
                    Complete SPL Data Reset
                  </h3>
                  <p className="text-xs font-mono font-semibold text-rose-300">
                    Step {completeResetStep} of 2 · Permanent Action
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={closeModal}
                disabled={isExecuting}
                className="rounded-lg p-1.5 text-slate-400 hover:bg-white/10 hover:text-white cursor-pointer"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            {completeResetStep === 1 ? (
              <>
                <div className="rounded-xl border border-rose-500/35 bg-rose-500/10 p-4 text-xs text-rose-100 space-y-2">
                  <p className="font-bold text-rose-200 uppercase tracking-wide">
                    Warning: Permanent Multi-Season Data Erasure
                  </p>
                  <p>
                    This operation permanently erases ALL tournament data across every SPL edition — including
                    historical archives, matches, scores, teams, registrations, player statistics, and playoffs.
                  </p>
                  {overview && (
                    <p className="font-mono text-[11px] text-rose-200 tabular-nums pt-1">
                      Total impact: {overview.totals.seasonsCount} editions · {overview.totals.matchesCount} matches ·{' '}
                      {overview.totals.teamsCount} teams · {overview.totals.playersCount} players ·{' '}
                      {overview.totals.registrationsCount} registrations.
                    </p>
                  )}
                  <p className="text-emerald-300">
                    Admin accounts, database tables, Supabase configuration, and audit logs will remain preserved.
                  </p>
                </div>

                <label className="flex items-start gap-3 rounded-xl border border-white/10 bg-slate-900/80 p-3 text-xs text-slate-200 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={acknowledgedIrreversible}
                    onChange={(e) => setAcknowledgedIrreversible(e.target.checked)}
                    className="mt-0.5 h-4 w-4 rounded border-white/25 bg-slate-950 text-rose-500 focus:ring-rose-500"
                  />
                  <span>
                    I understand this permanently removes all active and historical SPL tournament data and cannot be reversed.
                  </span>
                </label>

                <div className="space-y-2">
                  <label htmlFor="confirm-complete-reset" className="block text-xs font-semibold text-slate-300">
                    Type <span className="font-mono font-bold text-rose-300">DELETE ALL SPL DATA</span> to continue:
                  </label>
                  <input
                    id="confirm-complete-reset"
                    type="text"
                    autoComplete="off"
                    value={confirmationInput}
                    onChange={(e) => setConfirmationInput(e.target.value)}
                    placeholder="DELETE ALL SPL DATA"
                    className="w-full rounded-xl border border-white/15 bg-slate-900 px-3.5 py-2.5 min-h-[44px] font-mono text-sm text-white placeholder:text-slate-600 focus:border-rose-400 focus:outline-none"
                  />
                </div>

                <div className="flex flex-col-reverse sm:flex-row sm:justify-end gap-2.5 pt-2">
                  <button
                    type="button"
                    onClick={closeModal}
                    className="rounded-xl border border-white/15 bg-slate-900 px-4 py-2.5 min-h-[44px] text-sm font-semibold text-slate-300 hover:bg-slate-800 cursor-pointer"
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    onClick={() => setCompleteResetStep(2)}
                    disabled={!acknowledgedIrreversible || confirmationInput.trim() !== 'DELETE ALL SPL DATA'}
                    className="inline-flex items-center justify-center gap-2 rounded-xl bg-rose-600/25 border border-rose-500/50 px-5 py-2.5 min-h-[44px] text-sm font-bold text-rose-100 hover:bg-rose-600/40 disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer"
                  >
                    <span>Continue to Final Confirmation</span>
                    <ArrowRight className="h-4 w-4" />
                  </button>
                </div>
              </>
            ) : (
              <>
                <div className="rounded-xl border border-rose-500/50 bg-rose-950/60 p-4 text-xs text-rose-100 space-y-2">
                  <p className="text-sm font-black text-white">Final Verification Required</p>
                  <p>
                    You are about to execute a <span className="font-bold text-rose-300">Complete SPL Data Reset</span>{' '}
                    authorized by <span className="font-semibold text-white">{currentUser?.name || currentUser?.username}</span>{' '}
                    ({currentUser?.email || 'Super Admin'}).
                  </p>
                  <p className="text-rose-200/90">
                    Once you click the button below, all tournament sessions, matches, scores, teams,
                    registrations, standings, and playoffs will be permanently deleted in a single transaction, and all
                    connected public and admin dashboards will refresh immediately.
                  </p>
                </div>

                <div className="flex flex-col-reverse sm:flex-row sm:justify-between gap-2.5 pt-2">
                  <button
                    type="button"
                    onClick={() => setCompleteResetStep(1)}
                    disabled={isExecuting}
                    className="inline-flex items-center justify-center gap-1.5 rounded-xl border border-white/15 bg-slate-900 px-4 py-2.5 min-h-[44px] text-sm font-semibold text-slate-300 hover:bg-slate-800 cursor-pointer"
                  >
                    <ChevronLeft className="h-4 w-4" />
                    <span>Back</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleCompleteReset()}
                    disabled={isExecuting}
                    className="inline-flex items-center justify-center gap-2 rounded-xl bg-rose-600 px-5 py-2.5 min-h-[44px] text-sm font-bold text-white hover:bg-rose-500 disabled:opacity-50 cursor-pointer"
                  >
                    {isExecuting ? (
                      <>
                        <Loader2 className="h-4 w-4 animate-spin" />
                        <span>Erasing All SPL Data...</span>
                      </>
                    ) : (
                      <>
                        <ShieldAlert className="h-4 w-4" />
                        <span>Confirm &amp; Delete All SPL Data</span>
                      </>
                    )}
                  </button>
                </div>
              </>
            )}
          </div>
        </div>
      )}
    </div>
  );
};
