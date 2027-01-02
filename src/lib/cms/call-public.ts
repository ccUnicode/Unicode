import {
  CMS_AREA_IDS,
  type CmsAreaId,
  type CmsCallAreaRequirement,
  type CmsCallPublicSettings,
  type CmsCallScheduleStage,
} from '../../types/cms';

export interface RawRecruitmentStageDate {
  id?: string;
  name?: string;
  title?: string;
  startsAt?: string | null;
  startDate?: string | null;
  endsAt?: string | null;
  endDate?: string | null;
  description?: string | null;
  status?: 'upcoming' | 'active' | 'completed';
  order?: number;
}

export interface RawRecruitmentAreaProfile {
  areaId?: string;
  summary?: string;
  whatWeLookFor?: unknown;
  weValue?: unknown;
  whatYouWin?: unknown;
  status?: 'published' | 'pending_review' | 'draft' | string;
  updatedBy?: string | null;
  updatedAt?: string | null;
  /** Propuesta pendiente de revisión: NUNCA debe exponerse en la vista pública /call */
  proposal?: unknown;
}

export interface RawRecruitmentApplicationLinks {
  publicCallPath?: string | null;
  applicationFormPath?: string | null;
  externalFormUrl?: string | null;
  guideUrl?: string | null;
}

export interface RecruitmentPublicSnapshot {
  available: boolean;
  reason?: string | null;
  deploymentReady?: boolean;
  config: {
    title: string;
    enabled: boolean;
    opensAt: string | null;
    closesAt?: string | null;
    extensionAt?: string | null;
    areas: { id: string; name?: string; enabled: boolean }[];
    stageDates?: RawRecruitmentStageDate[];
    areaProfiles?: Record<string, RawRecruitmentAreaProfile | undefined>;
    applicationLinks?: RawRecruitmentApplicationLinks | null;
    publicCall?: Record<string, unknown> | null;
  };
}

export interface PublicCallViewModel {
  isOpen: boolean;
  isUpcoming: boolean;
  showDetails: boolean;
  title: string;
  subtitle: string;
  heroDescription: string;
  bannerImageUrl: string | null;
  registrationUrl: string;
  opensAt: string | null;
  closesAt: string | null;
  extensionAt: string | null;
  scheduleStages: CmsCallScheduleStage[];
  areaRequirements: CmsCallAreaRequirement[];
}

const DEFAULT_AREA_NAMES: Record<CmsAreaId, string> = {
  ID: 'Investigación y Desarrollo',
  GTH: 'Gestión del Talento Humano',
  ACD: 'Académica',
  RRPP: 'Relaciones Públicas',
  DCC: 'Dirección de Comunicación y Contenido',
  LGE: 'Logística y Gestión de Eventos',
  FIN: 'Finanzas',
};

const LIMA_DATE_FORMATTER = new Intl.DateTimeFormat('es-PE', {
  timeZone: 'America/Lima',
  day: '2-digit',
  month: 'short',
  year: 'numeric',
});

/**
 * Formats an ISO date string into a readable Spanish date in Lima timezone.
 */
export function formatCallDate(isoDate: string | null | undefined): string {
  if (!isoDate) return '';
  const parsed = Date.parse(isoDate);
  if (Number.isNaN(parsed)) return '';
  return LIMA_DATE_FORMATTER.format(parsed);
}

/**
 * Formats a stage start/end ISO date range for display on `/call`.
 */
export function formatCallDateRange(startDate: string, endDate: string): string {
  const start = formatCallDate(startDate);
  const end = formatCallDate(endDate);
  if (start && end) return `${start} – ${end}`;
  return start || end || 'Por confirmar';
}

function cleanStringList(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((item): item is string => typeof item === 'string')
    .map((item) => item.trim())
    .filter(Boolean);
}

function isValidAreaId(value: string): value is CmsAreaId {
  return (CMS_AREA_IDS as readonly string[]).includes(value);
}

/**
 * Sanitizes and resolves the public registration URL (`applicationLinks` / `publicCall`),
 * rejecting unsafe schemes (`javascript:`, `data:`) and defaulting safely to `/postular`.
 */
export function resolveSafeCallRegistrationUrl(
  ...candidates: Array<string | null | undefined>
): string {
  for (const raw of candidates) {
    if (typeof raw !== 'string') continue;
    const trimmed = raw.trim();
    if (!trimmed) continue;

    if (trimmed.startsWith('/') && !trimmed.startsWith('//') && !trimmed.includes('\\')) {
      return trimmed;
    }

    try {
      const parsed = new URL(trimmed);
      if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
        return parsed.toString();
      }
    } catch {
      // Ignore malformed candidate and try next fallback
    }
  }

  return '/postular';
}

function computeStageStatus(
  startDate: string,
  endDate: string,
  nowMs: number,
  explicitStatus?: 'upcoming' | 'active' | 'completed',
): 'upcoming' | 'active' | 'completed' {
  const startMs = startDate ? Date.parse(startDate) : NaN;
  const endMs = endDate ? Date.parse(endDate) : NaN;

  if (!Number.isNaN(endMs) && nowMs > endMs) {
    return 'completed';
  }
  if (!Number.isNaN(startMs)) {
    if (nowMs < startMs) return 'upcoming';
    if (Number.isNaN(endMs) || nowMs <= endMs) return 'active';
  }
  if (
    explicitStatus === 'completed' ||
    explicitStatus === 'active' ||
    explicitStatus === 'upcoming'
  ) {
    return explicitStatus;
  }
  return 'upcoming';
}

/**
 * Maps `recruitment_config.settings.stageDates` (saved by CMS-16 / PR #192)
 * into sorted `CmsCallScheduleStage` items for `/call`.
 */
export function mapStageDatesToScheduleStages(
  rawStages: readonly RawRecruitmentStageDate[],
  nowMs = Date.now(),
): CmsCallScheduleStage[] {
  return rawStages
    .filter((stage): stage is RawRecruitmentStageDate => Boolean(stage && typeof stage === 'object'))
    .map((stage, index) => {
      const startDate =
        typeof stage.startsAt === 'string'
          ? stage.startsAt
          : typeof stage.startDate === 'string'
            ? stage.startDate
            : '';
      const endDate =
        typeof stage.endsAt === 'string'
          ? stage.endsAt
          : typeof stage.endDate === 'string'
            ? stage.endDate
            : '';
      const title =
        (typeof stage.name === 'string' && stage.name.trim()) ||
        (typeof stage.title === 'string' && stage.title.trim()) ||
        `Etapa ${index + 1}`;

      return {
        id:
          typeof stage.id === 'string' && stage.id.trim()
            ? stage.id.trim()
            : `stage-${index + 1}`,
        title,
        description: typeof stage.description === 'string' ? stage.description.trim() : '',
        startDate,
        endDate,
        status: computeStageStatus(startDate, endDate, nowMs, stage.status),
        order: typeof stage.order === 'number' && Number.isFinite(stage.order) ? stage.order : index + 1,
      };
    })
    .sort((a, b) => a.order - b.order);
}

/**
 * Maps `recruitment_config.settings.areaProfiles` (saved by CMS-16 / PR #192)
 * into public `CmsCallAreaRequirement` cards.
 *
 * Security / editorial invariant:
 * - Reads ONLY published top-level fields (`summary`, `whatWeLookFor`, `weValue`, `whatYouWin`).
 * - NEVER reads or exposes `profile.proposal`.
 * - Excludes `status === 'draft'` and entries without any published baseline content
 *   (e.g., an area with an unapproved first proposal and empty baseline).
 */
export function mapAreaProfilesToRequirements(
  rawProfiles: Record<string, RawRecruitmentAreaProfile | undefined>,
  rawAreas: readonly { id: string; name?: string; enabled?: boolean }[] = [],
): CmsCallAreaRequirement[] {
  const areaMetaById = new Map<
    CmsAreaId,
    { name?: string; enabled: boolean }
  >();

  for (const area of rawAreas) {
    if (!area || typeof area.id !== 'string') continue;
    const upperId = area.id.trim().toUpperCase();
    if (!isValidAreaId(upperId)) continue;
    areaMetaById.set(upperId, {
      name: typeof area.name === 'string' && area.name.trim() ? area.name.trim() : undefined,
      enabled: area.enabled !== false,
    });
  }

  const orderedIds: CmsAreaId[] =
    areaMetaById.size > 0
      ? Array.from(areaMetaById.keys())
      : [...CMS_AREA_IDS];

  const results: CmsCallAreaRequirement[] = [];

  for (const areaId of orderedIds) {
    const profile = rawProfiles[areaId] ?? rawProfiles[areaId.toLowerCase()];
    if (!profile || typeof profile !== 'object') continue;

    // Never expose draft profiles
    if (profile.status === 'draft') continue;

    // Read EXCLUSIVELY top-level published fields; completely ignore `profile.proposal`
    const summary = typeof profile.summary === 'string' ? profile.summary.trim() : '';
    const whatWeLookFor = cleanStringList(profile.whatWeLookFor);
    const weValue = cleanStringList(profile.weValue);
    const whatYouWin = cleanStringList(profile.whatYouWin);

    const hasPublishedContent =
      Boolean(summary) ||
      whatWeLookFor.length > 0 ||
      weValue.length > 0 ||
      whatYouWin.length > 0;

    // If status is `pending_review` (or anything else) without published baseline content, skip it
    if (!hasPublishedContent) continue;

    const areaMeta = areaMetaById.get(areaId);
    const enabled = areaMeta ? areaMeta.enabled : true;

    results.push({
      areaId,
      name: areaMeta?.name || DEFAULT_AREA_NAMES[areaId] || areaId,
      description: summary,
      requirements: whatWeLookFor,
      weValue,
      whatYouWin,
      profiles: [],
      enabled,
    });
  }

  return results;
}

/**
 * Combines the authoritative recruitment availability snapshot (`publicConfig()`)
 * with CMS-managed public metadata (`stageDates`, `areaProfiles`, `applicationLinks`
 * from CMS-16 / PR #192 and `publicCall` from CMS-15), preserving zero regressions.
 */
export function buildPublicCallViewModel(
  recruitment: RecruitmentPublicSnapshot,
  cmsSettings: CmsCallPublicSettings,
  nowMs = Date.now(),
): PublicCallViewModel {
  const isOpen = Boolean(recruitment.available);
  const opensAtMs = recruitment.config.opensAt ? Date.parse(recruitment.config.opensAt) : NaN;
  const isUpcoming =
    !isOpen &&
    Boolean(recruitment.config.enabled) &&
    recruitment.deploymentReady !== false &&
    !Number.isNaN(opensAtMs) &&
    opensAtMs > nowMs;

  const showDetails = isOpen || isUpcoming;

  const enabledRecruitmentAreas = new Set(
    (recruitment.config.areas ?? [])
      .filter((area) => area.enabled)
      .map((area) => area.id.toUpperCase()),
  );

  // 1. Stages: prefer `recruitment.config.stageDates` (CMS-16 panel), fallback to `cmsSettings.scheduleStages`
  const scheduleStages = Array.isArray(recruitment.config.stageDates)
    ? mapStageDatesToScheduleStages(recruitment.config.stageDates, nowMs)
    : [...(cmsSettings.scheduleStages ?? [])].sort((a, b) => a.order - b.order);

  // 2. Area profiles: prefer `recruitment.config.areaProfiles` (CMS-16 panel, published-only),
  //    fallback to `cmsSettings.areaRequirements`
  const rawAreaRequirements =
    recruitment.config.areaProfiles &&
    typeof recruitment.config.areaProfiles === 'object' &&
    !Array.isArray(recruitment.config.areaProfiles)
      ? mapAreaProfilesToRequirements(
          recruitment.config.areaProfiles,
          recruitment.config.areas ?? [],
        )
      : (cmsSettings.areaRequirements ?? []);

  const areaRequirements = rawAreaRequirements.filter((req) => {
    if (!req.enabled) return false;
    if (enabledRecruitmentAreas.size === 0) return true;
    return enabledRecruitmentAreas.has(req.areaId.toUpperCase());
  });

  // 3. Public metadata (`publicCall`, `applicationLinks` & `cmsSettings`)
  const inlinePublicCall =
    recruitment.config.publicCall && typeof recruitment.config.publicCall === 'object'
      ? recruitment.config.publicCall
      : null;

  const inlineSubtitle =
    inlinePublicCall && typeof inlinePublicCall.subtitle === 'string'
      ? inlinePublicCall.subtitle.trim()
      : '';
  const inlineHeroDescription =
    inlinePublicCall && typeof inlinePublicCall.heroDescription === 'string'
      ? inlinePublicCall.heroDescription.trim()
      : '';
  const inlineBannerUrl =
    inlinePublicCall && typeof inlinePublicCall.bannerImageUrl === 'string'
      ? inlinePublicCall.bannerImageUrl.trim()
      : '';
  const inlineRegistrationUrl =
    inlinePublicCall && typeof inlinePublicCall.registrationUrl === 'string'
      ? inlinePublicCall.registrationUrl.trim()
      : '';

  const links = recruitment.config.applicationLinks ?? null;
  const customCmsRegUrl =
    cmsSettings.registrationUrl && cmsSettings.registrationUrl !== '/postular'
      ? cmsSettings.registrationUrl
      : undefined;

  const registrationUrl = resolveSafeCallRegistrationUrl(
    links?.externalFormUrl,
    inlineRegistrationUrl || undefined,
    customCmsRegUrl,
    links?.applicationFormPath,
    cmsSettings.registrationUrl,
    '/postular',
  );

  return {
    isOpen,
    isUpcoming,
    showDetails,
    title: recruitment.config.title || cmsSettings.title || 'Convocatoria General',
    subtitle: inlineSubtitle || cmsSettings.subtitle || 'Proceso de Selección UNICODE',
    heroDescription:
      inlineHeroDescription ||
      cmsSettings.heroDescription ||
      'Encuentra el área donde puedes aportar a UNICODE. Completa tus datos y responde cuatro preguntas en un video de hasta 3 minutos y medio.',
    bannerImageUrl: inlineBannerUrl || cmsSettings.bannerImageUrl || null,
    registrationUrl,
    opensAt: recruitment.config.opensAt ?? cmsSettings.opensAt ?? null,
    closesAt: recruitment.config.closesAt ?? cmsSettings.closesAt ?? null,
    extensionAt: recruitment.config.extensionAt ?? cmsSettings.extensionAt ?? null,
    scheduleStages,
    areaRequirements,
  };
}

export interface HeroCallPresentationInput {
  recruitment: RecruitmentPublicSnapshot;
  subtitle?: string | null;
  heroDescription?: string | null;
  bannerImageUrl?: string | null;
  registrationUrl?: string | null;
}

export interface HeroCallPresentation {
  isCallOpen: boolean;
  isUpcoming: boolean;
  showAreas: boolean;
  titleLine: string;
  subtitleLine: string | null;
  heroDescription: string;
  bannerImageUrl: string;
  ctaHref: string;
  isExternalCta: boolean;
}

/**
 * Resolves the exact CTA link and title/subtitle lines rendered by `hero-call.astro`
 * across open, scheduled (`isUpcoming`), and closed call states.
 */
export function resolveHeroCallPresentation(
  input: HeroCallPresentationInput,
  nowMs = Date.now(),
): HeroCallPresentation {
  const { recruitment } = input;
  const isCallOpen = Boolean(recruitment.available);
  const opensAtMs = recruitment.config.opensAt ? Date.parse(recruitment.config.opensAt) : NaN;
  const isUpcoming =
    !isCallOpen &&
    Boolean(recruitment.config.enabled) &&
    recruitment.deploymentReady !== false &&
    !Number.isNaN(opensAtMs) &&
    opensAtMs > nowMs;
  const showAreas = isCallOpen || isUpcoming;

  const resolvedSubtitle = input.subtitle?.trim() || 'Proceso de Selección UNICODE';
  const callTitle = recruitment.config.title?.trim() || 'Convocatoria General';
  const ctaHref = resolveSafeCallRegistrationUrl(input.registrationUrl, '/postular');
  const isExternalCta = /^https?:\/\//i.test(ctaHref);

  return {
    isCallOpen,
    isUpcoming,
    showAreas,
    titleLine: showAreas ? callTitle : resolvedSubtitle,
    subtitleLine:
      showAreas && resolvedSubtitle && resolvedSubtitle !== callTitle
        ? resolvedSubtitle
        : null,
    heroDescription:
      input.heroDescription?.trim() ||
      'Encuentra el área donde puedes aportar a UNICODE. Completa tus datos y responde cuatro preguntas en un video de hasta 3 minutos y medio.',
    bannerImageUrl: input.bannerImageUrl?.trim() || '/convocatoria-hero.webp',
    ctaHref,
    isExternalCta,
  };
}
