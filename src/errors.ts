/** The single error type of this package; `code` says which failure it is. */
export class HarmonyError extends Error {
  code: string;
  details: Record<string, unknown> | undefined;
  constructor(code: string, message: string, details?: Record<string, unknown>) {
    super(message);
    this.code = code;
    this.details = details;
    this.name = "HarmonyError";
  }
}
