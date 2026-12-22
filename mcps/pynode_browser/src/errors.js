export class BrowserError extends Error {
  constructor(code, message, details = undefined) {
    super(message);
    this.name = 'BrowserError';
    this.code = code;
    this.details = details;
  }

  toJSON() {
    return {
      code: this.code,
      message: this.message,
      ...(this.details === undefined ? {} : { details: this.details }),
    };
  }
}

export function asBrowserError(error, fallbackCode = 'BACKEND_ERROR') {
  if (error instanceof BrowserError) return error;
  return new BrowserError(fallbackCode, error instanceof Error ? error.message : String(error));
}

export function requireCondition(condition, code, message, details) {
  if (!condition) throw new BrowserError(code, message, details);
}
