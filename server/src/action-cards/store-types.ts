import type {
  ActionCard,
  ActionCardSourceKind,
  ActionCardStatus,
  ActionCardStopReason,
  AwaySummaryCounts,
  ProposeActionCardInput,
  ResolveActionCardInput,
  UpdateActionCardInput,
} from "@openbot/shared/action-card";

export const DEFAULT_ACTION_CARD_LIST_LIMIT = 100;
export const MAX_ACTION_CARD_LIST_LIMIT = 200;

export class ActionCardNotFoundError extends Error {
  constructor(cardId: string) {
    super(`Action card ${cardId} was not found.`);
    this.name = "ActionCardNotFoundError";
  }
}

export class ActionCardValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ActionCardValidationError";
  }
}

export class ActionCardConflictError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ActionCardConflictError";
  }
}

export class ActionCardRefusedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ActionCardRefusedError";
  }
}

export type UpdateActionCardScope = {
  botId: string;
  sourceKind: ActionCardSourceKind;
};

export type ActionCardListFilters = {
  status?: ActionCardStatus;
  stopReason?: ActionCardStopReason;
  botId?: string;
  scopeSummaryToBot?: boolean;
  includeResolved?: boolean;
  limit?: number;
};

export type ActionCardListResult = {
  cards: ActionCard[];
  summary: AwaySummaryCounts;
};

export type UpsertActionCardInput = ProposeActionCardInput & {
  ownerUserId: string;
  botId: string;
  channelId?: string | null;
  sourceKind: ActionCardSourceKind;
};

export type UpsertActionCardResult = {
  card: ActionCard;
  created: boolean;
};

export type ResolveActionCardOptions = {
  /** When true, `approval-gate` cards require a matching SHA-256 `actionDigest` on approve. */
  requireApprovalDigest?: boolean;
};

export type ActionCardStoreOptions = {
  now?: () => Date;
  generateId?: () => string;
  /** Enforce non-empty SHA-256 `actionDigest` on every `approval-gate` approval. */
  requireApprovalDigest?: boolean;
};

export type ActionCardStore = {
  readonly requireApprovalDigest?: boolean;
  getForOwner(ownerUserId: string, cardId: string): Promise<ActionCard | null>;
  findBySource(
    ownerUserId: string,
    sourceKind: ActionCardSourceKind,
    sourceRef: string,
  ): Promise<ActionCard | null>;
  listForOwner(
    ownerUserId: string,
    filters?: ActionCardListFilters,
  ): Promise<ActionCardListResult>;
  upsertCard(input: UpsertActionCardInput): Promise<UpsertActionCardResult>;
  updateCard(
    ownerUserId: string,
    input: UpdateActionCardInput,
    scope?: UpdateActionCardScope,
  ): Promise<ActionCard>;
  resolveCard(
    ownerUserId: string,
    cardId: string,
    input: ResolveActionCardInput,
    options?: ResolveActionCardOptions,
  ): Promise<ActionCard>;
  deleteCard(
    ownerUserId: string,
    cardId: string,
    scope?: UpdateActionCardScope,
  ): Promise<{ deleted: true; card: ActionCard }>;
};
