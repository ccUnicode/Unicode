import type {
  CmsCallAreaRequirement,
  CmsCallPublicSettings,
  CmsCallScheduleStage,
} from '../../types/cms';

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
    areas: { id: string; enabled: boolean }[];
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

/**
 * Combines the authoritative recruitment availability snapshot (`publicConfig()`)
 * with CMS-managed public metadata (`recruitment_config.settings.publicCall`),
 * preserving zero regressions on recruitment rules.
 */
export function buildPublicCallViewModel(
  recruitment: RecruitmentPublicSnapshot,
  cmsSettings: CmsCallPublicSettings,
  nowMs = Date.now()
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
      .map((area) => area.id.toUpperCase())
  );

  const scheduleStages = [...(cmsSettings.scheduleStages ?? [])].sort((a, b) => a.order - b.order);

  const areaRequirements = (cmsSettings.areaRequirements ?? []).filter((req) => {
    if (!req.enabled) return false;
    if (enabledRecruitmentAreas.size === 0) return true;
    return enabledRecruitmentAreas.has(req.areaId.toUpperCase());
  });

  return {
    isOpen,
    isUpcoming,
    showDetails,
    title: recruitment.config.title || cmsSettings.title || 'Convocatoria General',
    subtitle: cmsSettings.subtitle || 'Proceso de Selección UNICODE',
    heroDescription:
      cmsSettings.heroDescription ||
      'Encuentra el área donde puedes aportar a UNICODE. Completa tus datos y responde cuatro preguntas en un video de hasta 3 minutos y medio.',
    bannerImageUrl: cmsSettings.bannerImageUrl || null,
    registrationUrl: cmsSettings.registrationUrl || '/postular',
    opensAt: recruitment.config.opensAt ?? cmsSettings.opensAt ?? null,
    closesAt: recruitment.config.closesAt ?? cmsSettings.closesAt ?? null,
    extensionAt: recruitment.config.extensionAt ?? cmsSettings.extensionAt ?? null,
    scheduleStages,
    areaRequirements,
  };
}
