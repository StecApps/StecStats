export interface ApprovedFilmReplacementPlan {
  gameId: number;
  ownerId: number;
  durationMs: number;
  expectedObjectPath: string;
  replacementObjectPath: string;
}

export function parseApprovedFilmReplacement(raw: string): ApprovedFilmReplacementPlan {
  const value: unknown = JSON.parse(raw);
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("Invalid approved film replacement");
  }
  const record = value as Record<string, unknown>;
  const keys = ["gameId", "ownerId", "durationMs", "expectedObjectPath", "replacementObjectPath"];
  if (Object.keys(record).length !== keys.length || keys.some(key => !(key in record))) {
    throw new Error("Invalid approved film replacement fields");
  }
  for (const key of ["gameId", "ownerId", "durationMs"]) {
    if (typeof record[key] !== "number" || !Number.isSafeInteger(record[key]) || record[key] <= 0) {
      throw new Error("Invalid approved film replacement ID or duration");
    }
  }
  if (typeof record.expectedObjectPath !== "string" || typeof record.replacementObjectPath !== "string") {
    throw new Error("Invalid approved film replacement paths");
  }
  const plan = record as unknown as ApprovedFilmReplacementPlan;
  const prefix = `/objects/uploads/${plan.ownerId}/`;
  if (
    !plan.expectedObjectPath.startsWith(prefix)
    || !plan.replacementObjectPath.startsWith(prefix)
    || plan.expectedObjectPath === plan.replacementObjectPath
    || [plan.expectedObjectPath, plan.replacementObjectPath].some(path =>
      path.includes("..") || path.includes("?") || path.includes("#"))
  ) {
    throw new Error("Replacement must use two distinct owner-scoped film objects");
  }
  return plan;
}