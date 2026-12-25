export class BgAgentValidationError extends Error {
  readonly status = 400 as const;
  constructor(message: string) {
    super(message);
    this.name = "BgAgentValidationError";
  }
}

export class BgAgentTosViolationError extends Error {
  readonly status = 422 as const;
  readonly code = "tos_violation" as const;
  constructor(message: string) {
    super(message);
    this.name = "BgAgentTosViolationError";
  }
}

export class BgAgentEndpointError extends Error {
  readonly status = 422 as const;
  readonly code = "endpoint_not_allowed" as const;
  constructor(message: string) {
    super(message);
    this.name = "BgAgentEndpointError";
  }
}

export class BgAgentNotFoundError extends Error {
  readonly status = 404 as const;
  constructor(message = "Background agent not found.") {
    super(message);
    this.name = "BgAgentNotFoundError";
  }
}

export class BgAgentForbiddenError extends Error {
  readonly status = 403 as const;
  constructor(
    message = "You do not have permission to manage this background agent.",
  ) {
    super(message);
    this.name = "BgAgentForbiddenError";
  }
}

export class BgAgentConflictError extends Error {
  readonly status = 409 as const;
  constructor(message: string) {
    super(message);
    this.name = "BgAgentConflictError";
  }
}
