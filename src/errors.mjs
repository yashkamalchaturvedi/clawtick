// Browser-safe: no Node built-ins, so the demo backend can run inside a page.

export class ClawtickError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.name = "ClawtickError";
    this.status = status;
  }
}
