import React, { useState, useMemo, useCallback } from 'react';
import {
  Trophy,
  Swords,
  Users,
  MapPin,
  Calendar,
  Sparkles,
  ArrowRight,
  ExternalLink,
  Flame,
  CheckCircle2,
  Clock,
  Share2,
  Copy,
  ChevronDown,
  Activity,
  Shield,
  Star,
  PlusCircle,
  LogIn,
  X,
  Sliders,
  Menu,
  Lock,
} from 'lucide-react';
import { useTournament } from '../../context/TournamentContext';
import { HeroSectionCanvas } from './HeroSectionCanvas';
import { LiveMatchHero } from './LiveMatchHero';
import { FixturesShowcaseSection } from './FixturesShowcaseSection';
import { TeamsShowcaseSection } from './TeamsShowcaseSection';
import { YouTubeLivePlayerModal } from './YouTubeLivePlayerModal';
import { SPLLogo, SPLLogoEmblemSvg } from '../common/SPLLogo';
import { IPLPlayoffBracket } from '../knockout/IPLPlayoffBracket';
import { Match, Player } from '../../types/tournament';
import { AuthService } from '../../services/authService';
import { resolveYouTubeLiveCtaState } from '../../utils/youtube';
import {
  getFormatDisplayTitle,
  getKnockoutProgressionOrder,
  getPlayoffMatchDisplayLabel,
  inferPlayoffRound,
  normalizeMatchStatus,
  normalizePlayoffSettings,
  resolveStandingsQualificationInfo,
} from '../../utils/playoffEngine';

interface HeroHomePageProps {
  onOpenPublicRegister: () => void;
  onOpenLogin?: () => void;
  onGoToAdmin?: () => void;
}

export const HeroHomePage: React.FC<HeroHomePageProps> = ({
  onOpenPublicRegister,
  onOpenLogin,
  onGoToAdmin,
}) => {
  const {
    state,
    standings,
    realtimeStatus,
    reconnectRealtime,
    isRegistrationOpen,
    isRegistrationStatusHydrated,
    publishedHeroConfig,
    youtubeLiveConfig,
    activeSeason,
  } = useTournament();

  const activeSeasonNumber = activeSeason.seasonNumber || '3.0';
  const activeEditionName = activeSeason.editionName || 'Champion Edition';
  const activeTournamentYear = activeSeason.tournamentYear || new Date().getFullYear();

  const showNavbarRegistration = isRegistrationStatusHydrated && isRegistrationOpen;

  const [detailMatchSnapshot, setDetailMatch] = useState<Match | null>(null);
  const [copiedStandings, setCopiedStandings] = useState(false);
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [isLivestreamOpen, setIsLivestreamOpen] = useState(false);
  const [isLivestreamMinimized, setIsLivestreamMinimized] = useState(false);

  const livestreamCta = useMemo(() => resolveYouTubeLiveCtaState(youtubeLiveConfig), [youtubeLiveConfig]);

  // Automatically close & unmount player iframe if stream is disabled remotely
  React.useEffect(() => {
    if (!livestreamCta.visible && isLivestreamOpen) {
      setIsLivestreamOpen(false);
      setIsLivestreamMinimized(false);
    }
  }, [livestreamCta.visible, isLivestreamOpen]);

  const handleOpenLivestream = useCallback(() => {
    if (!livestreamCta.visible) return;
    setIsLivestreamOpen(true);
    setIsLivestreamMinimized(false);
  }, [livestreamCta.visible]);

  const handleCloseLivestream = useCallback(() => {
    setIsLivestreamOpen(false);
    setIsLivestreamMinimized(false);
  }, []);

  const handleToggleMinimizeLivestream = useCallback(() => {
    setIsLivestreamMinimized((prev) => !prev);
  }, []);

  React.useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setMobileNavOpen(false);
        setDetailMatch(null);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  // Helper lookups
  const getTeam = (teamId?: string) => state.teams.find((t) => t.id === teamId);
  const getPlayer = (playerId?: string) => state.players.find((p) => p.id === playerId);

  const formatKnockoutStageLabel = (ko: { stage?: 'ELIM' | 'QF' | 'SF' | 'F'; slot?: number; playoffRound?: any; matchLabel?: string }) => {
    return getPlayoffMatchDisplayLabel(ko, state.knockout?.format).title;
  };

  // Normalize knockout matches into unified public Match broadcast shape (strictly deduplicated by ID and ordered in tournament progression order: Q1 -> ELIM/QF -> Q2/SF -> F)
  const normalizedKnockoutMatches: Match[] = React.useMemo(() => {
    if (state.knockout?.published === false) return [];
    const seenIds = new Set<string>();
    const uniqueKo = (state.knockout?.matches || []).filter((ko) => {
      if (!ko?.id || seenIds.has(ko.id)) return false;
      seenIds.add(ko.id);
      return true;
    });
    return uniqueKo
      .sort((a, b) => {
        const pa = getKnockoutProgressionOrder(a);
        const pb = getKnockoutProgressionOrder(b);
        if (pa !== pb) return pa - pb;
        return (a.slot || 1) - (b.slot || 1);
      })
      .map((ko) => {
        const cNum = ko.court || 1;
        const cName =
          ko.courtName ||
          state.settings.courtNames?.[cNum - 1]?.trim() ||
          `Court ${cNum}`;
        const labelInfo = getPlayoffMatchDisplayLabel(ko, state.knockout?.format);
        const stageLabel = labelInfo.title;
        const stageSeq = getKnockoutProgressionOrder(ko);
        return {
          id: ko.id,
          round: 990 + stageSeq,
          court: cNum,
          courtName: cName,
          teamA: ko.teamA || '',
          teamB: ko.teamB || '',
          scoreA: ko.scoreA,
          scoreB: ko.scoreB,
          status: normalizeMatchStatus(ko.status),
          winner: ko.winner,
          time: ko.scheduledTime
            ? `${ko.scheduledDate ? `${ko.scheduledDate} ` : ''}${ko.scheduledTime}`
            : ko.time || `${stageLabel} · ${cName}`,
          date: ko.scheduledDate,
          startTime: ko.scheduledTime,
          sets: ko.sets,
          mvpPlayerId: ko.mvpPlayerId,
          version: ko.version,
          matchType: 'knockout' as const,
          stage: ko.stage,
          playoffRound: labelInfo.playoffRound,
          slot: ko.slot,
          stageLabel,
        };
      });
  }, [state.knockout?.published, state.knockout?.matches, state.knockout?.format, state.settings.courtNames]);

  // Unified broadcast + schedule list ordered in chronological tournament progression:
  // League Match 1 -> League Match 2 -> Remaining League Matches -> Knockout Match 1 (Q1/QF) -> Knockout Match 2 (ELIM/SF) -> Q2/SF -> Grand Final
  const allPublicMatches = useMemo(() => {
    const seenIds = new Set<string>(normalizedKnockoutMatches.map((m) => m.id));
    const uniqueLeague = state.matches
      .filter((m) => {
        if (!m?.id || seenIds.has(m.id)) return false;
        seenIds.add(m.id);
        return true;
      })
      .map((m) => ({
        ...m,
        status: normalizeMatchStatus(m.status),
      }))
      .sort((a, b) => {
        const roundA = Number(a.round ?? 1);
        const roundB = Number(b.round ?? 1);
        if (roundA !== roundB) return roundA - roundB;
        const slotA = Number(a.matchNumber ?? a.courtSlot ?? a.slot ?? 0);
        const slotB = Number(b.matchNumber ?? b.courtSlot ?? b.slot ?? 0);
        if (slotA !== slotB) return slotA - slotB;
        return Number(a.court ?? 1) - Number(b.court ?? 1);
      });
    return [...uniqueLeague, ...normalizedKnockoutMatches];
  }, [normalizedKnockoutMatches, state.matches]);

  // Keep opened Match Detail Modal live-synchronized when scores/status update
  const detailMatch = useMemo(() => {
    if (!detailMatchSnapshot) return null;
    return allPublicMatches.find((m) => m.id === detailMatchSnapshot.id) || detailMatchSnapshot;
  }, [detailMatchSnapshot, allPublicMatches]);

  const liveMatchesCount = allPublicMatches.filter((m) => m.status === 'live').length;

  // Dynamic Tournament Settings derived from Supabase-synced state
  const tournamentName = (state.settings.name || 'Smash Premier League').trim();
  const seasonLabel = state.settings.season || 'Official Badminton Championship';
  const venueLabel = state.settings.venue || 'Maharajganj Indoor Badminton Stadium';
  const organizerLabel = state.settings.organizer || 'Maharajganj Badminton Association Presents';
  const courtsCount = Math.max(1, Number(state.settings.courts) || 2);
  const activeCourtNames =
    state.settings.courtNames && state.settings.courtNames.length > 0
      ? state.settings.courtNames.slice(0, courtsCount)
      : Array.from({ length: courtsCount }, (_, i) => `Court ${i + 1}`);
  const courtsListLabel =
    activeCourtNames.length <= 2
      ? activeCourtNames.join(' & ')
      : `${activeCourtNames.slice(0, -1).join(', ')} & ${activeCourtNames[activeCourtNames.length - 1]}`;
  const pointsFormat = state.settings.format || String(state.settings.scoringRules?.pointTarget || 21);
  const entryFeeDisplay = state.settings.entryFee ?? 500;
  const announcementText = (state.settings.announcement || '').trim();

  // Dynamic Tournament Stage & Next Match Telemetry derived strictly from Supabase-synced state
  const currentTournamentStage = useMemo(() => {
    const koMatches = state.knockout?.matches || [];
    const format = state.knockout?.format;
    const finals = koMatches.filter((m) => m.stage === 'F');
    if (finals.some((m) => m.status === 'live' || m.status === 'paused')) return 'Grand Final Live';
    if (finals.length > 0 && finals.every((m) => m.status === 'completed')) return 'Grand Final Complete';
    if (finals.some((m) => Boolean(m.teamA && m.teamB))) return 'Grand Final';

    if (format === 'ipl_top4') {
      const q2 = koMatches.filter((m) => inferPlayoffRound(m, format) === 'Q2');
      if (q2.some((m) => m.status === 'live' || m.status === 'paused')) return 'Qualifier 2 Live';
      if (q2.some((m) => Boolean(m.teamA && m.teamB) || m.status === 'completed')) return 'Qualifier 2';

      const q1 = koMatches.filter((m) => inferPlayoffRound(m, format) === 'Q1');
      if (q1.some((m) => m.status === 'live' || m.status === 'paused')) return 'Qualifier 1 Live';
      const elim = koMatches.filter((m) => inferPlayoffRound(m, format) === 'ELIM');
      if (elim.some((m) => m.status === 'live' || m.status === 'paused')) return 'Eliminator Live';
      if (koMatches.length > 0) return 'SPL Playoffs';
    }

    const semis = koMatches.filter((m) => m.stage === 'SF');
    if (semis.some((m) => m.status === 'live' || m.status === 'paused')) return 'Semi-Finals Live';
    if (semis.some((m) => Boolean(m.teamA && m.teamB) || m.status === 'completed')) return 'Semi-Finals';

    const quarters = koMatches.filter((m) => m.stage === 'ELIM' || m.stage === 'QF');
    if (quarters.some((m) => m.status === 'live' || m.status === 'paused')) return 'Quarter-Finals Live';
    if (quarters.some((m) => Boolean(m.teamA && m.teamB) || m.status === 'completed')) return 'Quarter-Finals';

    if (state.matches.length > 0) {
      if (state.matches.every((m) => m.status === 'completed')) return 'League Stage Complete';
      return 'League Stage';
    }
    if (state.teams.length > 0) return 'Fixtures Pending';
    if (isRegistrationOpen) return 'Registration Open';
    return activeSeason.status === 'upcoming' ? 'To Be Announced' : 'Season Scheduled';
  }, [state.knockout?.matches, state.knockout?.format, state.matches, state.teams.length, isRegistrationOpen, activeSeason.status]);

  const featuredFixture = useMemo(() => {
    return (
      allPublicMatches.find((m) => m.status === 'live' && m.teamA && m.teamB) ||
      allPublicMatches.find((m) => m.status === 'paused' && m.teamA && m.teamB) ||
      allPublicMatches.find((m) => m.status === 'upcoming' && m.teamA && m.teamB) ||
      null
    );
  }, [allPublicMatches]);

  const scrollToSection = useCallback((id: string) => {
    setMobileNavOpen(false);
    const el = document.getElementById(id);
    if (el) {
      el.scrollIntoView({ behavior: 'smooth' });
    }
  }, []);

  const handleOpenMatchModal = useCallback((m: Match) => {
    setDetailMatch(m);
  }, []);

  const handleGoToFixtures = useCallback(() => {
    scrollToSection('matches-schedule');
  }, [scrollToSection]);

  const copyStandingsText = () => {
    const lines = [
      `🏸 ${state.settings.name || 'Smash Premier League Maharajganj'} — Points Table`,
      `Venue: ${state.settings.venue || 'Maharajganj Indoor Badminton Stadium'}`,
      '---------------------------------------',
      '# | Team | P | W | L | Diff | Pts',
    ];
    standings.forEach((r, idx) => {
      lines.push(`${idx + 1}. ${r.team.name} | P:${r.played} W:${r.won} L:${r.lost} Diff:${r.diff > 0 ? `+${r.diff}` : r.diff} | Pts:${r.points}`);
    });
    lines.push('---------------------------------------');
    if (standingsQualificationInfo.hasValidConfig) {
      lines.push(`🏆 Top ${standingsQualificationInfo.configuredCount} Knockout Qualification Cutoff`);
    }
    navigator.clipboard.writeText(lines.join('\n'));
    setCopiedStandings(true);
    setTimeout(() => setCopiedStandings(false), 2000);
  };

  const standingsQualificationInfo = useMemo(
    () =>
      resolveStandingsQualificationInfo({
        knockout: state.knockout,
        playoffSettings: state.settings.playoffSettings,
        totalTeamsCount: standings.length,
        rankedTeamIds: standings.map((r) => r.team.id),
        forPublicView: true,
      }),
    [state.knockout, state.settings.playoffSettings, standings]
  );

  return (
    <div className="min-h-screen bg-[#04060e] text-slate-100 selection:bg-amber-400 selection:text-slate-950 font-sans relative overflow-x-hidden">
      
      {/* Dynamic Background Badminton Arena Ambience with Blue & Gold Accents */}
      <div className="fixed inset-0 pointer-events-none z-0">
        <div className="absolute top-0 left-1/2 -translate-x-1/2 w-[1100px] h-[600px] bg-gradient-to-b from-blue-600/15 via-indigo-600/10 to-transparent blur-3xl opacity-75" />
        <div className="absolute top-[300px] -right-40 w-[600px] h-[600px] bg-amber-500/10 blur-3xl rounded-full" />
        <div className="absolute top-[800px] -left-40 w-[600px] h-[600px] bg-sky-500/8 blur-3xl rounded-full" />
        <div className="absolute top-[1600px] -right-40 w-[600px] h-[600px] bg-amber-500/8 blur-3xl rounded-full" />
      </div>

      {/* 1. HEADER / NAVIGATION BAR */}
      <header className="sticky top-0 z-40 w-full border-b border-white/10 bg-[#060813]/90 backdrop-blur-md">
        <div className="mx-auto flex h-16 sm:h-20 max-w-7xl items-center justify-between gap-2 sm:gap-4 px-3.5 sm:px-6 lg:px-8">
          
          {/* Brand Wordmark with New SPL 3.0 Championship Emblem */}
          <div className="flex items-center gap-2.5 sm:gap-3 shrink min-w-0">
              <button
              onClick={() => {
                setMobileNavOpen(false);
                window.scrollTo({ top: 0, behavior: 'smooth' });
              }}
              className="flex items-center gap-2.5 sm:gap-3 text-left group min-w-0"
            >
              {publishedHeroConfig?.logo?.applyGlobalNavbarBranding &&
              publishedHeroConfig?.logo?.customLogoUrl ? (
                <img
                  src={publishedHeroConfig.logo.customLogoUrl}
                  alt={tournamentName}
                  className="h-9 sm:h-11 w-auto max-w-[120px] object-contain shrink-0 drop-shadow-[0_4px_12px_rgba(245,158,11,0.3)] group-hover:scale-105 transition-transform"
                />
              ) : (
                <SPLLogoEmblemSvg
                  className="h-9 w-9 sm:h-11 sm:w-11 shrink-0 drop-shadow-[0_4px_12px_rgba(245,158,11,0.3)] group-hover:scale-105 transition-transform"
                  include30
                  seasonNumber={activeSeasonNumber}
                />
              )}
              <div className="min-w-0">
                <span className="font-display text-sm sm:text-base lg:text-lg font-black tracking-tight text-white uppercase truncate block leading-tight">
                  {tournamentName}
                </span>
                <span className="block text-[10px] sm:text-xs font-semibold text-amber-300/90 truncate">
                  {seasonLabel}
                </span>
              </div>
            </button>
          </div>

          {/* Center Navigation Links (Desktop) */}
          <nav aria-label="Main Tournament Sections" className="hidden md:flex items-center gap-1 lg:gap-2 text-xs sm:text-sm font-semibold text-slate-300">
            <button
              onClick={() => window.scrollTo({ top: 0, behavior: 'smooth' })}
              className="px-3 py-1.5 rounded-lg hover:text-white hover:bg-white/5 transition-colors"
            >
              Home
            </button>
            <button
              onClick={() => scrollToSection('live-match')}
              className="px-3 py-1.5 rounded-lg hover:text-white hover:bg-white/5 transition-colors flex items-center gap-1.5 text-amber-300 font-bold whitespace-nowrap"
            >
              <span
                className={`w-2 h-2 rounded-full bg-red-500 ${
                  liveMatchesCount > 0 ? 'animate-pulse' : 'opacity-70'
                }`}
              />
              <span>Live Match</span>
            </button>
            <button
              onClick={() => scrollToSection('matches-schedule')}
              className="px-3 py-1.5 rounded-lg hover:text-white hover:bg-white/5 transition-colors"
            >
              Matches
            </button>
            <button
              onClick={() => scrollToSection('teams-roster')}
              className="px-3 py-1.5 rounded-lg hover:text-white hover:bg-white/5 transition-colors"
            >
              Teams
            </button>
            <button
              onClick={() => scrollToSection('standings-table')}
              className="px-3 py-1.5 rounded-lg hover:text-white hover:bg-white/5 transition-colors"
            >
              Standings
            </button>
            <button
              onClick={() => scrollToSection('tournament-info')}
              className="px-3 py-1.5 rounded-lg hover:text-white hover:bg-white/5 transition-colors"
            >
              Venue & Rules
            </button>
          </nav>

          {/* Right Action Buttons */}
          <div className="flex items-center gap-2 sm:gap-3 shrink-0">
            {/* Athlete Registration Button (Desktop Navbar — hidden when registration is closed or hydrating) */}
            {showNavbarRegistration && (
              <button
                type="button"
                onClick={onOpenPublicRegister}
                className="hidden md:flex items-center gap-1.5 px-3.5 py-2 min-h-[38px] text-xs font-bold text-slate-950 bg-gradient-to-r from-amber-400 via-amber-300 to-yellow-400 hover:from-amber-300 hover:to-yellow-300 rounded-xl shadow-md shadow-amber-400/20 transition-all active:scale-95 whitespace-nowrap cursor-pointer"
              >
                <PlusCircle className="w-3.5 h-3.5 shrink-0" />
                <span>Register Player</span>
              </button>
            )}



            {/* Mobile Hamburger Toggle */}
            <button
              type="button"
              onClick={() => setMobileNavOpen((prev) => !prev)}
              aria-label="Toggle public navigation menu"
              aria-expanded={mobileNavOpen}
              className="md:hidden p-2 min-w-[44px] min-h-[44px] flex items-center justify-center rounded-xl text-slate-300 hover:text-white hover:bg-white/10 border border-white/10 transition-colors cursor-pointer"
            >
              {mobileNavOpen ? <X className="w-5 h-5" /> : <Menu className="w-5 h-5" />}
            </button>
          </div>

        </div>

        {/* Mobile Navigation Drawer */}
        {mobileNavOpen && (
          <div className="md:hidden border-t border-white/10 bg-[#060813]/98 backdrop-blur-xl px-4 py-4 space-y-3 animate-fade-in shadow-2xl">
            <div className="grid grid-cols-2 gap-2">
              <button
                onClick={() => scrollToSection('live-match')}
                className="flex items-center gap-2 p-3 min-h-[44px] rounded-xl bg-rose-500/15 border border-rose-500/30 text-rose-300 text-xs font-bold text-left cursor-pointer"
              >
                <span className="w-2 h-2 rounded-full bg-rose-500 animate-pulse shrink-0" />
                <span>Live Scoreboard</span>
              </button>
              <button
                onClick={() => scrollToSection('matches-schedule')}
                className="flex items-center gap-2 p-3 min-h-[44px] rounded-xl bg-white/5 border border-white/10 text-slate-200 text-xs font-bold text-left cursor-pointer"
              >
                <Swords className="w-3.5 h-3.5 text-lime-400 shrink-0" />
                <span>Match Schedule</span>
              </button>
              <button
                onClick={() => scrollToSection('teams-roster')}
                className="flex items-center gap-2 p-3 min-h-[44px] rounded-xl bg-white/5 border border-white/10 text-slate-200 text-xs font-bold text-left cursor-pointer"
              >
                <Users className="w-3.5 h-3.5 text-sky-400 shrink-0" />
                <span>The Teams ({state.teams.length})</span>
              </button>
              <button
                onClick={() => scrollToSection('standings-table')}
                className="flex items-center gap-2 p-3 min-h-[44px] rounded-xl bg-white/5 border border-white/10 text-slate-200 text-xs font-bold text-left cursor-pointer"
              >
                <Trophy className="w-3.5 h-3.5 text-amber-400 shrink-0" />
                <span>Points Table</span>
              </button>
            </div>

            <div className="pt-2 border-t border-white/10 flex flex-col gap-2">
              <button
                onClick={() => scrollToSection('tournament-info')}
                className="w-full flex items-center justify-between p-2.5 min-h-[44px] rounded-xl bg-white/[0.03] hover:bg-white/10 text-slate-300 text-xs font-semibold cursor-pointer"
              >
                <span>Venue & Tournament Rules</span>
                <MapPin className="w-4 h-4 text-amber-400 shrink-0" />
              </button>

              {showNavbarRegistration && (
                <button
                  type="button"
                  onClick={() => {
                    setMobileNavOpen(false);
                    onOpenPublicRegister();
                  }}
                  className="w-full flex items-center justify-center gap-2 py-3 px-4 min-h-[44px] rounded-xl text-xs font-black uppercase tracking-wider text-slate-950 bg-gradient-to-r from-amber-400 to-yellow-400 shadow-lg cursor-pointer"
                >
                  <PlusCircle className="w-4 h-4" />
                  <span>Register as an Athlete</span>
                </button>
              )}


            </div>
          </div>
        )}
      </header>

      {/* Main Content Sections */}
      <main className="relative z-10 space-y-14 sm:space-y-24 pb-20">
        
        {/* 2. DYNAMIC SUPABASE-SYNCED CHAMPIONSHIP HERO SECTION */}
        <HeroSectionCanvas
          heroConfig={publishedHeroConfig}
          isRegistrationOpen={isRegistrationOpen}
          tournamentName={tournamentName}
          seasonNumber={activeSeasonNumber}
          editionName={activeEditionName}
          organizerLabel={organizerLabel}
          venueLabel={venueLabel}
          announcementText={announcementText}
          currentTournamentStage={currentTournamentStage}
          teamsCount={state.teams.length}
          liveMatchesCount={liveMatchesCount}
          featuredFixture={featuredFixture}
          getTeam={getTeam}
          onOpenPublicRegister={onOpenPublicRegister}
          onScrollToSection={scrollToSection}
        />

        {/* 3. LIVE MATCH — CHAMPIONSHIP ARENA BROADCAST */}
        <section className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
          <div className="mb-5 flex flex-col sm:flex-row sm:items-end justify-between gap-3 border-b border-white/10 pb-4">
            <div className="min-w-0">
              <div className="flex items-center gap-2 text-[11px] font-mono font-bold uppercase tracking-[0.2em] text-amber-300/90">
                <span className="h-px w-6 bg-gradient-to-r from-amber-400 to-rose-500" />
                <span>SPL {activeSeasonNumber} Broadcast Desk · {venueLabel}</span>
              </div>
              <div className="mt-1.5 flex items-center gap-2.5 flex-wrap">
                <span
                  aria-hidden="true"
                  className={`inline-block w-3 h-3 rounded-full shrink-0 ${
                    liveMatchesCount > 0
                      ? 'bg-rose-500 animate-pulse shadow-[0_0_12px_rgba(244,63,94,0.85)]'
                      : 'bg-amber-400/80 shadow-[0_0_10px_rgba(245,158,11,0.5)]'
                  }`}
                />
                <h2 className="text-2xl sm:text-3xl lg:text-4xl font-black text-white font-display uppercase tracking-tight">
                  Live Match{' '}
                  <span className="bg-gradient-to-r from-amber-300 via-orange-400 to-rose-400 bg-clip-text text-transparent">
                    Broadcast
                  </span>
                </h2>
              </div>
              <p className="mt-1 text-xs sm:text-sm text-slate-400 max-w-2xl">
                Every Point Matters. Every Rally Counts.
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2.5 sm:gap-3 shrink-0 self-start sm:self-end">
              {liveMatchesCount > 0 ? (
                <div className="flex items-center gap-2 px-3 py-1.5 rounded-lg bg-[#0d0a14] border border-rose-500/40 text-rose-300 text-xs font-mono font-bold uppercase tracking-wider shadow-lg shadow-rose-950/30">
                  <span className="w-2 h-2 rounded-full bg-rose-500 animate-pulse shrink-0" />
                  <span className="tabular-nums">
                    {liveMatchesCount} Match{liveMatchesCount > 1 ? 'es' : ''} Live
                  </span>
                </div>
              ) : (
                <div className="text-[11px] font-mono font-bold uppercase tracking-wider text-slate-400">
                  {courtsCount} {courtsCount === 1 ? 'Court' : 'Courts'} Ready
                </div>
              )}
            </div>
          </div>

          <LiveMatchHero
            matches={allPublicMatches}
            teams={state.teams}
            players={state.players}
            scoringRules={state.settings.scoringRules}
            courtNames={state.settings.courtNames}
            venue={venueLabel}
            realtimeStatus={realtimeStatus}
            onRetryRealtime={reconnectRealtime}
            onOpenMatchModal={handleOpenMatchModal}
            onGoToFixtures={handleGoToFixtures}
            youtubeLiveConfig={youtubeLiveConfig}
            onWatchLive={handleOpenLivestream}
            seasonNumber={activeSeasonNumber}
            editionName={activeEditionName}
          />
        </section>

        {/* 4. REDESIGNED FIXTURES & RESULTS SECTION */}
        <FixturesShowcaseSection
          allPublicMatches={allPublicMatches}
          knockout={state.knockout}
          teams={state.teams}
          players={state.players}
          courtNames={state.settings.courtNames}
          courtsCount={courtsCount}
          courtsListLabel={courtsListLabel}
          scoringRules={state.settings.scoringRules}
          onOpenMatchModal={handleOpenMatchModal}
          seasonNumber={activeSeasonNumber}
        />

        {/* 5. REDESIGNED TEAMS SECTION */}
        <TeamsShowcaseSection
          teams={state.teams}
          players={state.players}
          matches={state.matches}
          knockout={state.knockout}
          standings={standings}
          courtNames={state.settings.courtNames}
          tournamentName={tournamentName}
          seasonNumber={activeSeasonNumber}
          registrationOpen={isRegistrationOpen}
          onOpenPublicRegister={onOpenPublicRegister}
          onSelectMatch={handleOpenMatchModal}
        />

        {/* 6. LIVE STANDINGS TABLE */}
        <section id="standings-table" className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 scroll-mt-24">
          <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4 mb-8">
            <div>
              <div className="flex items-center gap-2 text-xs font-bold uppercase tracking-wider text-amber-400">
                <Trophy className="w-4 h-4" />
                <span>Leaderboard</span>
              </div>
              <h2 className="text-3xl sm:text-4xl font-black text-white font-display uppercase tracking-tight mt-1">
                Official League Standings
              </h2>
              <p className="text-sm text-slate-400 mt-1">
                {standingsQualificationInfo.headerSubtitle}
              </p>
            </div>

            <div className="flex items-center gap-2">
              <button
                onClick={copyStandingsText}
                className="flex items-center gap-1.5 px-3.5 py-2 text-xs font-bold text-slate-300 hover:text-white bg-white/5 hover:bg-white/10 border border-white/10 rounded-xl transition-all"
              >
                <Copy className="w-3.5 h-3.5 text-lime-400" />
                <span>{copiedStandings ? 'Copied Table!' : 'Share Standings'}</span>
              </button>
            </div>
          </div>

          {standings.length === 0 ? (
            <div className="p-12 text-center rounded-3xl bg-slate-900/60 border border-white/10">
              <Trophy className="w-8 h-8 text-slate-500 mx-auto" />
              <p className="text-sm text-slate-400 mt-2">Standings will populate once teams and matches are loaded.</p>
            </div>
          ) : (
            <div className="rounded-3xl border border-white/10 bg-slate-900/80 shadow-2xl overflow-hidden">
              {/* Mobile Standings Card View (< 640px) */}
              <div className="sm:hidden divide-y divide-white/5">
                {standings.map((row, idx) => {
                  const isQualified = standingsQualificationInfo.isTeamQualified(row.team.id, idx);
                  const isCutoffRow =
                    standingsQualificationInfo.hasValidConfig &&
                    idx === standingsQualificationInfo.cutoffIndex;
                  return (
                    <div
                      key={row.team.id}
                      className={`p-4 space-y-2.5 ${
                        isCutoffRow ? 'border-b-2 border-lime-400/40' : ''
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-2.5 min-w-0">
                          <span className="w-6 text-center font-mono font-bold text-sm shrink-0">
                            {idx === 0 ? '🥇' : idx === 1 ? '🥈' : idx === 2 ? '🥉' : `#${idx + 1}`}
                          </span>
                          <span className="text-lg shrink-0">{row.team.badge || '🏸'}</span>
                          <span className="font-bold text-white text-sm truncate">{row.team.name}</span>
                          {isQualified && (
                            <span className="px-1.5 py-0.5 rounded text-[9px] font-black uppercase tracking-wider bg-lime-400/15 text-lime-400 border border-lime-400/30 shrink-0">
                              {standingsQualificationInfo.isManualMode
                                ? 'Qualified'
                                : standingsQualificationInfo.shortCutoffLabel}
                            </span>
                          )}
                        </div>
                        <div className="text-right shrink-0">
                          <span className="font-mono font-black text-base text-lime-400">{row.points}</span>
                          <span className="text-[10px] text-slate-400 uppercase font-bold ml-1">PTS</span>
                        </div>
                      </div>

                      <div className="grid grid-cols-4 gap-2 pt-1 text-center font-mono text-xs bg-white/[0.02] rounded-xl p-2 border border-white/5">
                        <div>
                          <span className="text-[9px] text-slate-400 uppercase block font-sans">Played</span>
                          <span className="font-bold text-slate-200">{row.played}</span>
                        </div>
                        <div>
                          <span className="text-[9px] text-slate-400 uppercase block font-sans">Won</span>
                          <span className="font-bold text-emerald-400">{row.won}</span>
                        </div>
                        <div>
                          <span className="text-[9px] text-slate-400 uppercase block font-sans">Lost</span>
                          <span className="font-bold text-rose-400">{row.lost}</span>
                        </div>
                        <div>
                          <span className="text-[9px] text-slate-400 uppercase block font-sans">Net Diff</span>
                          <span className="font-bold text-slate-200">
                            {row.diff > 0 ? `+${row.diff}` : row.diff}
                          </span>
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>

              {/* Tablet & Desktop Table View (>= 640px) */}
              <div className="hidden sm:block overflow-x-auto">
                <table className="w-full text-left text-sm text-slate-300">
                  <thead className="text-[11px] uppercase font-bold text-slate-400 bg-slate-950/80 border-b border-white/10 tracking-wider">
                    <tr>
                      <th scope="col" className="px-5 py-4 w-16 text-center">Rank</th>
                      <th scope="col" className="px-5 py-4">Team</th>
                      <th scope="col" className="px-3 py-4 text-center">P</th>
                      <th scope="col" className="px-3 py-4 text-center">W</th>
                      <th scope="col" className="px-3 py-4 text-center">L</th>
                      <th scope="col" className="px-3 py-4 text-center">Diff</th>
                      <th scope="col" className="px-5 py-4 text-center font-black text-lime-400">PTS</th>
                      <th scope="col" className="px-5 py-4 text-center">Recent Form</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-white/5 font-mono text-xs">
                    {standings.map((row, idx) => {
                      const isQualified = standingsQualificationInfo.isTeamQualified(row.team.id, idx);
                      const isCutoffRow =
                        standingsQualificationInfo.hasValidConfig &&
                        idx === standingsQualificationInfo.cutoffIndex;
                      return (
                        <tr
                          key={row.team.id}
                          className={`hover:bg-white/[0.04] transition-colors ${
                            isCutoffRow ? 'border-b-2 border-lime-400/40' : ''
                          }`}
                        >
                          <td className="px-5 py-4 text-center font-bold">
                            {idx === 0 ? '🥇' : idx === 1 ? '🥈' : idx === 2 ? '🥉' : idx + 1}
                          </td>

                          <td className="px-5 py-4 font-sans font-bold text-white">
                            <div className="flex items-center gap-2.5">
                              <span className="text-lg">{row.team.badge || '🏸'}</span>
                              <span>{row.team.name}</span>
                              {isQualified && (
                                <span className="hidden sm:inline px-1.5 py-0.5 rounded text-[9px] font-black uppercase tracking-wider bg-lime-400/15 text-lime-400 border border-lime-400/30">
                                  Playoff
                                </span>
                              )}
                            </div>
                          </td>

                          <td className="px-3 py-4 text-center">{row.played}</td>
                          <td className="px-3 py-4 text-center text-emerald-400 font-bold">{row.won}</td>
                          <td className="px-3 py-4 text-center text-rose-400">{row.lost}</td>
                          <td className="px-3 py-4 text-center">
                            {row.diff > 0 ? `+${row.diff}` : row.diff}
                          </td>
                          <td className="px-5 py-4 text-center font-black text-base text-lime-400">
                            {row.points}
                          </td>

                          <td className="px-5 py-4 text-center">
                            {row.form && row.form.length > 0 ? (
                              <div className="flex items-center justify-center gap-1 flex-wrap">
                                {row.form.map((f, i) => (
                                  <span
                                    key={i}
                                    className={`w-5 h-5 rounded flex items-center justify-center text-[10px] font-black ${
                                      f === 'W' ? 'bg-emerald-500 text-slate-950' : 'bg-rose-500/30 text-rose-300'
                                    }`}
                                  >
                                    {f}
                                  </span>
                                ))}
                              </div>
                            ) : (
                              <span className="text-slate-400">-</span>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>

              {/* Table Footer Cutoff Note */}
              <div className="px-4 sm:px-6 py-3.5 bg-slate-950/90 border-t border-white/5 flex flex-col sm:flex-row items-center justify-between text-xs text-slate-400 gap-2 text-center sm:text-left">
                <div className="flex items-center gap-2">
                  <span className="w-2.5 h-2.5 rounded-full bg-lime-400 shrink-0" />
                  <span>{standingsQualificationInfo.cutoffLineDescription}</span>
                </div>
                <span>BWF Badminton Standard Tiebreak Applied</span>
              </div>
            </div>
          )}
        </section>

        {/* 6B. SPL CHAMPIONSHIP PLAYOFFS — ROAD TO THE GRAND FINAL & CHAMPIONS SHOWCASE */}
        {(() => {
          const ps = normalizePlayoffSettings(state.settings.playoffSettings);
          const showSection =
            ps.enabled !== false &&
            ps.showOnPublicHomepage !== false &&
            state.knockout.published !== false &&
            state.knockout.matches.length > 0;
          if (!showSection) return null;

          const gfMatch =
            state.knockout.matches.find(
              (m) => inferPlayoffRound(m, state.knockout.format) === 'F' || m.stage === 'F'
            ) || state.knockout.matches[state.knockout.matches.length - 1];
          const gfCompleted = Boolean(gfMatch?.status === 'completed' && gfMatch.winner);
          const championTeam = gfCompleted && gfMatch?.winner ? getTeam(gfMatch.winner) : undefined;
          const runnerUpTeam =
            gfCompleted && gfMatch?.winner && gfMatch.teamA && gfMatch.teamB
              ? getTeam(gfMatch.winner === gfMatch.teamA ? gfMatch.teamB : gfMatch.teamA)
              : undefined;
          const getPairNames = (teamId?: string) => {
            const t = getTeam(teamId);
            if (!t) return '';
            return (t.players || [])
              .map((pid) => getPlayer(pid)?.name)
              .filter((n): n is string => Boolean(n))
              .join(' & ');
          };

          const bracketHeadingLabel = getFormatDisplayTitle(
            state.knockout.format,
            state.knockout.qualifyingTeamsCount
          );

          return (
            <section
              id="playoffs-bracket"
              aria-label="Road to the Grand Final Knockout Bracket"
              className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 scroll-mt-24 space-y-6"
            >
              <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
                <div>
                  <div className="flex items-center gap-2 text-xs font-bold uppercase tracking-[0.2em] text-amber-400">
                    <Trophy className="w-4 h-4" />
                    <span>{bracketHeadingLabel}</span>
                  </div>
                  <h2 className="text-3xl sm:text-4xl font-black text-white font-display uppercase tracking-tight mt-1">
                    🏆 Road to the{' '}
                    <span className="bg-gradient-to-r from-amber-200 via-amber-400 to-orange-500 bg-clip-text text-transparent">
                      Grand Final
                    </span>
                  </h2>
                  <p className="text-sm text-slate-400 mt-1">
                    Official Smash Premier League knockout progression with real-time score synchronization and automatic winner advancement.
                  </p>
                </div>
              </div>

              {championTeam && gfMatch && (
                <div className="rounded-3xl border border-amber-400/55 bg-gradient-to-br from-[#1b1204] via-[#120c04] to-[#080603] p-6 sm:p-8 shadow-[0_0_45px_-12px_rgba(245,158,11,0.45)] flex flex-col lg:flex-row lg:items-center justify-between gap-6">
                  <div className="flex flex-col sm:flex-row items-center sm:items-start gap-4 text-center sm:text-left min-w-0">
                    <div className="w-16 h-16 sm:w-20 sm:h-20 rounded-2xl bg-gradient-to-br from-amber-400/30 to-orange-500/20 border border-amber-300/60 flex items-center justify-center text-4xl shrink-0">
                      {championTeam.badge || '🏆'}
                    </div>
                    <div className="min-w-0 space-y-1">
                      <span className="text-[11px] font-black uppercase tracking-[0.22em] text-amber-300 block">
                        🏆 SMASH PREMIER LEAGUE CHAMPIONS · {seasonLabel}
                      </span>
                      <h3 className="text-2xl sm:text-4xl font-display font-black text-white uppercase tracking-tight">
                        {championTeam.name}
                      </h3>
                      <p className="text-sm text-amber-100/90 font-semibold">
                        {getPairNames(championTeam.id) || 'Official Championship Pair'}
                      </p>
                      {runnerUpTeam && (
                        <p className="text-xs text-slate-400">
                          Runner-Up: <strong className="text-slate-200">{runnerUpTeam.name}</strong>
                          {getPairNames(runnerUpTeam.id) ? ` (${getPairNames(runnerUpTeam.id)})` : ''}
                        </p>
                      )}
                    </div>
                  </div>

                  <div className="px-5 py-3.5 rounded-2xl bg-black/45 border border-amber-400/35 text-center lg:text-right shrink-0 font-mono">
                    <span className="text-[10px] font-bold uppercase tracking-widest text-amber-300 block">
                      Grand Final Score
                    </span>
                    <span className="text-xl sm:text-2xl font-black text-white tabular-nums mt-0.5 block">
                      {getTeam(gfMatch.teamA)?.name?.slice(0, 14) || 'Finalist A'} {gfMatch.scoreA ?? 0} –{' '}
                      {gfMatch.scoreB ?? 0} {getTeam(gfMatch.teamB)?.name?.slice(0, 14) || 'Finalist B'}
                    </span>
                    {gfMatch.sets && gfMatch.sets.length > 1 && (
                      <span className="text-[10px] text-amber-200/80 block mt-1 tabular-nums">
                        {gfMatch.sets.map((s, i) => `S${i + 1}: ${s.scoreA}-${s.scoreB}`).join(' · ')}
                      </span>
                    )}
                  </div>
                </div>
              )}

              <div className="rounded-3xl border border-amber-400/25 bg-[#090c17]/95 p-4 sm:p-6 shadow-2xl">
                <IPLPlayoffBracket
                  mode="public"
                  knockout={state.knockout}
                  teams={state.teams}
                  players={state.players}
                  courtNames={state.settings.courtNames}
                  seasonLabel={seasonLabel}
                  onSelectMatch={handleOpenMatchModal}
                />
              </div>
            </section>
          );
        })()}

        {/* 7. TOURNAMENT VENUE & MAHARAJGANJ COMMUNITY SECTION */}
        <section id="tournament-info" className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 scroll-mt-24">
          <div className="rounded-3xl border border-white/15 bg-gradient-to-br from-slate-900 via-[#0a0f1d] to-[#04060e] p-5 sm:p-10 shadow-2xl relative overflow-hidden">
            
            {/* Background Floodlight Beam */}
            <div className="absolute top-0 right-0 w-96 h-96 bg-lime-400/10 rounded-full blur-3xl pointer-events-none" />

            <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 items-center">
              
              <div className="lg:col-span-8 space-y-4">
                <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-amber-400/10 border border-amber-400/30 text-amber-400 text-xs font-bold uppercase tracking-wider">
                  <MapPin className="w-3.5 h-3.5" />
                  <span>Official Venue & Match Location</span>
                </div>

                <h2 className="text-2xl sm:text-4xl font-black text-white font-display uppercase tracking-tight">
                  {venueLabel}
                </h2>

                <p className="text-sm sm:text-base text-slate-300 leading-relaxed max-w-2xl">
                  Featuring {courtsCount} tournament-grade synthetic badminton {courtsCount === 1 ? 'court' : 'courts'}, calibrated arena lighting, referee observation towers, and live audience seating.
                </p>

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 sm:gap-4 pt-2 sm:pt-4">
                  <div className="p-3.5 rounded-2xl bg-white/[0.03] border border-white/5">
                    <span className="text-[11px] text-slate-400 font-bold uppercase block">Official Date</span>
                    <span className="text-sm font-bold text-white mt-1 block">
                      {state.settings.date || 'To Be Announced'}
                    </span>
                  </div>
                  <div className="p-3.5 rounded-2xl bg-white/[0.03] border border-white/5">
                    <span className="text-[11px] text-slate-400 font-bold uppercase block">Courts In Action</span>
                    <span className="text-sm font-bold text-lime-400 mt-1 block">
                      {courtsListLabel} ({courtsCount} {courtsCount === 1 ? 'Court' : 'Courts'})
                    </span>
                  </div>
                  <div className="p-3.5 rounded-2xl bg-white/[0.03] border border-white/5">
                    <span className="text-[11px] text-slate-400 font-bold uppercase block">Entry & Spot Inquiry</span>
                    <span className="text-sm font-bold text-emerald-400 mt-1 block">
                      ₹{entryFeeDisplay} per Athlete
                    </span>
                  </div>
                </div>
              </div>

              {/* Call to action card */}
              <div className="lg:col-span-4 p-5 sm:p-6 rounded-2xl bg-slate-950/80 border border-white/10 text-center space-y-4 shadow-xl">
                <span className="text-4xl">🏆</span>
                <h3 className="font-display font-black text-lg text-white uppercase">
                  {isRegistrationOpen ? 'Ready to Compete?' : 'Tournament Registration Closed'}
                </h3>
                <p className="text-xs text-slate-400 leading-relaxed">
                  {isRegistrationOpen
                    ? `Join the official athlete draft of ${tournamentName}. Open to singles and doubles competitors.`
                    : `Registration for ${tournamentName} ${activeSeasonNumber} is currently closed.`}
                </p>
                {isRegistrationOpen ? (
                  <button
                    type="button"
                    onClick={onOpenPublicRegister}
                    className="w-full py-3 px-4 min-h-[44px] rounded-xl font-display font-black uppercase tracking-wider text-xs text-slate-950 bg-gradient-to-r from-lime-400 to-emerald-400 hover:from-lime-300 hover:to-emerald-300 shadow-lg shadow-lime-400/25 active:scale-95 transition-all"
                  >
                    Register as an Athlete Now
                  </button>
                ) : (
                  <button
                    type="button"
                    disabled
                    aria-disabled="true"
                    className="w-full py-3 px-4 min-h-[44px] rounded-xl font-display font-black uppercase tracking-wider text-xs text-slate-400 bg-slate-800 border border-slate-700 cursor-not-allowed flex items-center justify-center gap-2"
                  >
                    <Lock className="w-3.5 h-3.5" />
                    <span>REGISTRATION CLOSED</span>
                  </button>
                )}
              </div>

            </div>
          </div>
        </section>

      </main>

      {/* 8. FOOTER */}
      <footer className="relative z-10 w-full border-t border-white/10 bg-[#03050c] text-xs text-slate-400 py-10">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 space-y-8">
          <div className="flex flex-col sm:flex-row items-center justify-between gap-4 text-center sm:text-left">
            <div className="flex flex-col sm:flex-row items-center gap-3">
              <SPLLogoEmblemSvg
                className="h-10 w-10 shrink-0 drop-shadow-[0_4px_12px_rgba(245,158,11,0.3)]"
                include30
                seasonNumber={activeSeasonNumber}
              />
              <div>
                <span className="font-display font-black text-white text-base uppercase block">
                  {tournamentName}
                </span>
                <span className="text-slate-400 text-xs">
                  Official Badminton Tournament Portal · {seasonLabel} · BWF {pointsFormat}-Point Rally System • {venueLabel}
                </span>
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-center gap-3 sm:gap-4">
              <button
                onClick={() => window.scrollTo({ top: 0, behavior: 'smooth' })}
                className="min-h-[44px] px-2 inline-flex items-center hover:text-lime-400 transition-colors cursor-pointer"
              >
                Back to Top ↑
              </button>
              {showNavbarRegistration && (
                <>
                  <span aria-hidden="true">•</span>
                  <button
                    onClick={onOpenPublicRegister}
                    className="min-h-[44px] px-2 inline-flex items-center hover:text-lime-400 transition-colors cursor-pointer"
                  >
                    Athlete Entry Form
                  </button>
                </>
              )}
            </div>
          </div>

          <div className="pt-6 border-t border-white/10 flex flex-col items-center justify-center gap-1.5 text-center px-2">
            <p className="font-display font-bold uppercase tracking-[0.14em] text-slate-200 text-xs sm:text-sm leading-relaxed max-w-full">
              © {activeTournamentYear} {tournamentName.toUpperCase()}
            </p>
            <p className="flex flex-col md:flex-row items-center justify-center gap-1 md:gap-2 text-xs sm:text-sm text-slate-300 font-medium leading-relaxed md:whitespace-nowrap max-w-full">
              <span>Every Champion Deserves a Great Platform</span>
              <span className="hidden md:inline text-slate-500 select-none" aria-hidden="true">
                |
              </span>
              <span>
                Built by <span className="font-bold text-amber-400">Karan Gaur</span>
              </span>
            </p>
          </div>
        </div>
      </footer>

      {/* 9. MATCH DETAIL MODAL */}
      {detailMatch && (
        <div
          role="dialog"
          aria-modal="true"
          onClick={(e) => {
            if (e.target === e.currentTarget) setDetailMatch(null);
          }}
          className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-4 bg-slate-950/85 backdrop-blur-md animate-fade-in"
        >
          <div className="w-full max-w-lg max-h-[90dvh] overflow-y-auto bg-slate-900 border border-white/15 rounded-3xl p-4 sm:p-8 shadow-2xl relative">
            <button
              onClick={() => setDetailMatch(null)}
              aria-label="Close match details"
              className="absolute top-3.5 right-3.5 p-2 min-w-[44px] min-h-[44px] flex items-center justify-center rounded-xl text-slate-400 hover:text-white hover:bg-white/10 transition-colors cursor-pointer"
            >
              <X className="w-5 h-5" />
            </button>

            <div className="flex flex-wrap items-center gap-2 text-xs font-bold uppercase tracking-wider text-lime-400 mb-1 pr-10">
              <span>{detailMatch.matchType === 'knockout' ? 'Knockout Championship' : 'Match Center Card'}</span>
              <span>•</span>
              <span>{detailMatch.courtName || state.settings.courtNames?.[detailMatch.court - 1]?.trim() || `Court ${detailMatch.court}`}</span>
            </div>

            <h3 className="text-lg sm:text-xl font-black text-white font-display uppercase tracking-tight pr-10">
              {detailMatch.matchType === 'knockout'
                ? `${detailMatch.stageLabel || 'Knockout Stage'} Breakdown`
                : `Round ${detailMatch.round} Fixture Breakdown`}
            </h3>

            {/* Scorecard Body */}
            <div className="mt-5 sm:mt-6 p-4 sm:p-5 rounded-2xl bg-slate-950 border border-white/10 space-y-4">
              <div className="flex items-center justify-between gap-3">
                <div className="flex items-center gap-2.5 min-w-0">
                  <span className="text-2xl shrink-0">{getTeam(detailMatch.teamA)?.badge || '🏸'}</span>
                  <div className="min-w-0">
                    <p className="font-bold text-white text-sm sm:text-base truncate">{getTeam(detailMatch.teamA)?.name || 'Awaiting Team'}</p>
                    <p className="text-xs text-slate-400 mt-0.5 truncate">
                      {(getTeam(detailMatch.teamA)?.players?.map(getPlayer).filter((p): p is Player => Boolean(p)).map((p) => p.name).join(' & ')) || 'Doubles Pair'}
                    </p>
                  </div>
                </div>
                <span className="text-2xl sm:text-3xl font-black font-mono text-lime-400 tabular-nums shrink-0">
                  {detailMatch.scoreA ?? 0}
                </span>
              </div>

              <div className="py-1 border-t border-b border-white/10 text-center">
                <span className="text-xs font-bold text-slate-400 uppercase">
                  {detailMatch.status === 'live'
                    ? '🔴 Live'
                    : detailMatch.status === 'paused' || detailMatch.status === 'postponed'
                    ? '⏸ Pause'
                    : detailMatch.status === 'completed'
                    ? '✅ Completed'
                    : 'Scheduled Match'}
                </span>
                {detailMatch.sets && detailMatch.sets.length > 0 && (
                  <div className="flex flex-wrap items-center justify-center gap-1.5 mt-1.5">
                    {detailMatch.sets.map((s, idx) => (
                      <span
                        key={idx}
                        className="px-2 py-0.5 rounded-full text-[10px] font-mono font-bold bg-white/10 text-slate-300 tabular-nums"
                      >
                        Set {idx + 1}: {s.scoreA}-{s.scoreB}
                      </span>
                    ))}
                  </div>
                )}
              </div>

              <div className="flex items-center justify-between gap-3">
                <div className="flex items-center gap-2.5 min-w-0">
                  <span className="text-2xl shrink-0">{getTeam(detailMatch.teamB)?.badge || '🏸'}</span>
                  <div className="min-w-0">
                    <p className="font-bold text-white text-sm sm:text-base truncate">{getTeam(detailMatch.teamB)?.name || 'Awaiting Team'}</p>
                    <p className="text-xs text-slate-400 mt-0.5 truncate">
                      {(getTeam(detailMatch.teamB)?.players?.map(getPlayer).filter((p): p is Player => Boolean(p)).map((p) => p.name).join(' & ')) || 'Doubles Pair'}
                    </p>
                  </div>
                </div>
                <span className="text-2xl sm:text-3xl font-black font-mono text-white tabular-nums shrink-0">
                  {detailMatch.scoreB ?? 0}
                </span>
              </div>
            </div>

            {/* Winner notice */}
            {detailMatch.winner && (
              <div className="mt-4 p-3 rounded-xl bg-emerald-500/10 border border-emerald-500/20 text-emerald-300 text-xs flex items-center gap-2">
                <Trophy className="w-4 h-4 text-emerald-400 shrink-0" />
                <span>Winner: <strong>{getTeam(detailMatch.winner)?.name}</strong></span>
              </div>
            )}

            <div className="mt-6 flex justify-end">
              <button
                onClick={() => setDetailMatch(null)}
                className="px-5 py-2.5 min-h-[44px] rounded-xl text-xs font-bold bg-white/10 hover:bg-white/15 text-white transition-colors cursor-pointer"
              >
                Close Scorecard
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Embedded YouTube Live Broadcast Theater + Live Scoreboard Modal */}
      <YouTubeLivePlayerModal
        config={youtubeLiveConfig}
        isOpen={isLivestreamOpen}
        isMinimized={isLivestreamMinimized}
        onClose={handleCloseLivestream}
        onToggleMinimize={handleToggleMinimizeLivestream}
        matches={allPublicMatches}
        teams={state.teams}
        players={state.players}
        courtNames={state.settings.courtNames}
        scoringRules={state.settings.scoringRules}
        realtimeStatus={realtimeStatus}
        onRetryRealtime={reconnectRealtime}
        seasonNumber={activeSeasonNumber}
        tournamentName={tournamentName}
      />

    </div>
  );
};
