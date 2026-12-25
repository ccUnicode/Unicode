/**
 * Motor genérico de la máquina de estados editorial dual del CMS Unicode.
 * Centraliza capacidades por rol (`admin`, `dcc`, `director`, `delegate`),
 * matriz de transiciones permitidas, control de ámbito (`area_scope`) y
 * validación de comentarios obligatorios en devoluciones a borrador.
 */
import type {
  CmsActor,
  CmsAreaScope,
  CmsAuditAction,
  CmsContentStatus,
  CmsEditorialCapabilities,
} from '../../types/cms';
import { CmsError } from './errors';

export const MIN_REJECTION_COMMENT_LENGTH = 5;
export const MAX_REVIEW_COMMENT_LENGTH = 1000;

const CONTROL_CHARS_REGEX = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/;

export const ALLOWED_STATUS_TRANSITIONS: Record<CmsContentStatus, readonly CmsContentStatus[]> = {
  draft: ['pending_review', 'published', 'archived'],
  pending_review: ['draft', 'published', 'archived'],
  published: ['draft', 'archived'],
  archived: ['draft', 'published'],
};

const GLOBAL_INITIAL_STATUSES: readonly CmsContentStatus[] = [
  'draft',
  'pending_review',
  'published',
  'archived',
];

const DELEGATE_ALLOWED_TRANSITIONS: Record<CmsContentStatus, readonly CmsContentStatus[]> = {
  draft: ['pending_review', 'published', 'archived'],
  pending_review: [],
  published: ['draft', 'archived'],
  archived: ['draft', 'published'],
};

export function assertCmsActorActive(actor: CmsActor): void {
  if (!actor.is_active) {
    throw new CmsError('forbidden', 'Tu cuenta no tiene acceso activo al CMS.', 403);
  }
}

export function canActorAccessArea(actor: CmsActor, targetArea: CmsAreaScope): boolean {
  if (!actor.is_active) return false;
  return actor.area_scope === 'ALL' || actor.area_scope === targetArea;
}

export function assertCmsAreaAccess(
  actor: CmsActor,
  targetArea: CmsAreaScope,
  entityLabel = 'registros',
): void {
  assertCmsActorActive(actor);
  if (actor.area_scope === 'ALL') return;
  if (targetArea !== actor.area_scope) {
    throw new CmsError(
      'forbidden',
      `Tu cuenta (${actor.area_scope}) no tiene permisos sobre ${entityLabel} del área ${targetArea}.`,
      403,
    );
  }
}

export function getCmsEditorialCapabilities(actor: CmsActor): CmsEditorialCapabilities {
  if (!actor.is_active) {
    return {
      role: actor.role,
      areaScope: actor.area_scope,
      isGlobalScope: false,
      canPublishDirect: false,
      canApproveReviews: false,
      canArchive: false,
      canRestore: false,
      canHardDelete: false,
      canSubmitForReview: false,
      allowedInitialStatuses: [],
    };
  }

  if (actor.role === 'admin' || actor.role === 'dcc') {
    const isGlobalScope = actor.area_scope === 'ALL';
    return {
      role: actor.role,
      areaScope: actor.area_scope,
      isGlobalScope,
      canPublishDirect: true,
      canApproveReviews: true,
      canArchive: true,
      canRestore: true,
      canHardDelete: actor.role === 'admin' && isGlobalScope,
      canSubmitForReview: true,
      allowedInitialStatuses: GLOBAL_INITIAL_STATUSES,
    };
  }

  if (actor.role === 'director') {
    return {
      role: actor.role,
      areaScope: actor.area_scope,
      isGlobalScope: false,
      canPublishDirect: true,
      canApproveReviews: true,
      canArchive: true,
      canRestore: true,
      canHardDelete: false,
      canSubmitForReview: true,
      allowedInitialStatuses: GLOBAL_INITIAL_STATUSES,
    };
  }

  return {
    role: actor.role,
    areaScope: actor.area_scope,
    isGlobalScope: false,
    canPublishDirect: true,
    canApproveReviews: false,
    canArchive: true,
    canRestore: true,
    canHardDelete: false,
    canSubmitForReview: true,
    allowedInitialStatuses: GLOBAL_INITIAL_STATUSES,
  };
}

export function getAllowedEditorialTransitions(
  actor: CmsActor,
  currentStatus: CmsContentStatus,
  entityAreaScope: CmsAreaScope,
): readonly CmsContentStatus[] {
  if (!canActorAccessArea(actor, entityAreaScope)) {
    return [];
  }

  if (actor.role === 'delegate') {
    return DELEGATE_ALLOWED_TRANSITIONS[currentStatus];
  }

  return ALLOWED_STATUS_TRANSITIONS[currentStatus];
}

export interface CmsEditorialActionBarState {
  capabilities: CmsEditorialCapabilities;
  allowedTransitions: readonly CmsContentStatus[];
  canDirectPublish: boolean;
  canSaveDraft: boolean;
  canSubmitReview: boolean;
  canRejectToDraft: boolean;
  canArchive: boolean;
  canRestore: boolean;
  isAwaitingReview: boolean;
}

export function getEditorialActionBarState(
  actor: CmsActor,
  currentStatus: CmsContentStatus,
  entityAreaScope: CmsAreaScope,
): CmsEditorialActionBarState {
  const capabilities = getCmsEditorialCapabilities(actor);
  const hasAreaAccess = canActorAccessArea(actor, entityAreaScope);
  const allowedTransitions = getAllowedEditorialTransitions(
    actor,
    currentStatus,
    entityAreaScope,
  );

  return {
    capabilities,
    allowedTransitions,
    canDirectPublish: capabilities.canPublishDirect && allowedTransitions.includes('published'),
    canSaveDraft:
      hasAreaAccess &&
      (currentStatus === 'draft' ||
        (currentStatus === 'published' && allowedTransitions.includes('draft'))),
    canSubmitReview: allowedTransitions.includes('pending_review'),
    canRejectToDraft:
      capabilities.canApproveReviews &&
      currentStatus === 'pending_review' &&
      allowedTransitions.includes('draft'),
    canArchive: capabilities.canArchive && allowedTransitions.includes('archived'),
    canRestore:
      capabilities.canRestore &&
      currentStatus === 'archived' &&
      allowedTransitions.includes('draft'),
    isAwaitingReview:
      hasAreaAccess && currentStatus === 'pending_review' && !capabilities.canApproveReviews,
  };
}

export interface CmsEventFormActionVisibility {
  capabilities: CmsEditorialCapabilities;
  showPublishDirect: boolean;
  publishLabel: 'Publicar Directamente' | 'Aprobar y Publicar';
  showSubmitReview: boolean;
  showSaveDraft: boolean;
  showReturnToDraft: boolean;
  showArchive: boolean;
  showRestore: boolean;
  showAwaitingReviewNotice: boolean;
}

export function getEventFormActionVisibility(
  actor: CmsActor,
  mode: 'create' | 'edit',
  currentStatus: CmsContentStatus,
  entityAreaScope: CmsAreaScope,
): CmsEventFormActionVisibility {
  const state = getEditorialActionBarState(actor, currentStatus, entityAreaScope);

  return {
    capabilities: state.capabilities,
    showPublishDirect: state.canDirectPublish,
    publishLabel:
      currentStatus === 'pending_review' ? 'Aprobar y Publicar' : 'Publicar Directamente',
    showSubmitReview: state.canSubmitReview,
    showSaveDraft: state.canSaveDraft,
    showReturnToDraft: mode === 'edit' && state.canRejectToDraft,
    showArchive: mode === 'edit' && state.canArchive,
    showRestore: mode === 'edit' && state.canRestore,
    showAwaitingReviewNotice: mode === 'edit' && state.isAwaitingReview,
  };
}

export function validateReviewComment(
  value: unknown,
  options: { required?: boolean; minLength?: number } = {},
): string | undefined {
  const required = options.required ?? false;
  const minLength = options.minLength ?? MIN_REJECTION_COMMENT_LENGTH;

  if (value === undefined || value === null) {
    if (required) {
      throw new CmsError(
        'validation_error',
        `Debes ingresar un comentario de revisión de al menos ${minLength} caracteres para devolver a borrador.`,
        400,
        { review_comment: `Obligatorio (mínimo ${minLength} caracteres).` },
      );
    }
    return undefined;
  }

  if (typeof value !== 'string') {
    throw new CmsError(
      'validation_error',
      'El campo comentario de revisión (review_comment) debe ser texto.',
      400,
      { review_comment: 'Debe ser texto.' },
    );
  }

  const cleaned = value.trim().normalize('NFC');
  if (!cleaned) {
    if (required) {
      throw new CmsError(
        'validation_error',
        `Debes ingresar un comentario de revisión de al menos ${minLength} caracteres para devolver a borrador.`,
        400,
        { review_comment: `Obligatorio (mínimo ${minLength} caracteres).` },
      );
    }
    return undefined;
  }

  if (CONTROL_CHARS_REGEX.test(cleaned)) {
    throw new CmsError(
      'validation_error',
      'El campo comentario de revisión (review_comment) contiene caracteres de control no permitidos.',
      400,
      { review_comment: 'Contiene caracteres no permitidos.' },
    );
  }

  if (cleaned.length > MAX_REVIEW_COMMENT_LENGTH) {
    throw new CmsError(
      'validation_error',
      `El campo comentario de revisión (review_comment) no puede exceder ${MAX_REVIEW_COMMENT_LENGTH} caracteres.`,
      400,
      { review_comment: `Máximo ${MAX_REVIEW_COMMENT_LENGTH} caracteres.` },
    );
  }

  if (required && cleaned.length < minLength) {
    throw new CmsError(
      'validation_error',
      `El motivo de devolución debe tener al menos ${minLength} caracteres.`,
      400,
      { review_comment: `Mínimo ${minLength} caracteres.` },
    );
  }

  return cleaned;
}

export function validateRejectionComment(value: unknown): string {
  return validateReviewComment(value, {
    required: true,
    minLength: MIN_REJECTION_COMMENT_LENGTH,
  })!;
}

export function resolveEditorialTransition(
  actor: CmsActor,
  fromStatus: CmsContentStatus,
  toStatus: CmsContentStatus,
  options: { entityAreaScope?: CmsAreaScope; reviewComment?: string | null } = {},
): CmsAuditAction {
  assertCmsActorActive(actor);
  if (options.entityAreaScope !== undefined) {
    assertCmsAreaAccess(actor, options.entityAreaScope);
  }

  if (fromStatus === toStatus) {
    throw new CmsError(
      'invalid_transition',
      `El registro ya se encuentra en estado '${toStatus}'.`,
      400,
    );
  }

  if (!ALLOWED_STATUS_TRANSITIONS[fromStatus].includes(toStatus)) {
    throw new CmsError(
      'invalid_transition',
      `Transición editorial no permitida de '${fromStatus}' a '${toStatus}'.`,
      400,
    );
  }

  if (actor.role === 'delegate' && fromStatus === 'pending_review') {
    throw new CmsError(
      'forbidden',
      'Solo Directores de Área, DCC o Admin pueden aprobar, devolver o archivar registros en revisión (pending_review).',
      403,
    );
  }

  if (fromStatus === 'pending_review' && toStatus === 'draft') {
    validateRejectionComment(options.reviewComment);
  }

  if (toStatus === 'pending_review') return 'submit_review';
  if (toStatus === 'published') return 'approve_publish';
  if (toStatus === 'archived') return 'archive';
  if (fromStatus === 'archived' && toStatus === 'draft') return 'restore';
  return 'reject_to_draft';
}
