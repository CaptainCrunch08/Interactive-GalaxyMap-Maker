import { CloudApiError } from "./cloudMapsApi";

export function galaxyOpenErrorMessage(err: unknown): string {
  if (err instanceof CloudApiError) {
    if (err.status === 401 || err.code === "signed_out") {
      return "Sign in to open this galaxy.";
    }
    if (err.status === 403) {
      return "You do not have access to this galaxy.";
    }
    if (err.status === 404) {
      return "That galaxy could not be found.";
    }
  }
  return "That galaxy could not be opened.";
}
