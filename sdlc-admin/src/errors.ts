/** Error with an HTTP status; the global error handler returns `message` to the client for 4xx/5xx < 500 codes. */
export class AppError extends Error {
  constructor(readonly statusCode: number, message: string) {
    super(message);
  }
}

export const badRequest = (message: string) => new AppError(400, message);
export const unauthorized = (message = "Sign in required") => new AppError(401, message);
export const forbidden = (message = "You do not have permission to do this") => new AppError(403, message);
export const notFound = (message = "Not found") => new AppError(404, message);
export const conflict = (message: string) => new AppError(409, message);
export const notConfigured = (what: string) =>
  new AppError(503, `${what} is not configured; add it to config/config.yaml and restart the API`);
