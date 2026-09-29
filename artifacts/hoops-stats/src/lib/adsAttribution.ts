const STORAGE_KEY = "stec:ads-attribution";
const MAX_AGE_MS = 90 * 24 * 60 * 60 * 1000;
const CLICK_ID_PATTERN = /^[A-Za-z0-9._~-]{1,512}$/;

export type AdsAttribution = {
  gclid?: string;
  gbraid?: string;
  wbraid?: string;
  clickedAt: string;
};

type StoredAttribution = AdsAttribution & {
  version: 1;
  ownerId?: string;
};

function storage(): Storage | null {
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    return null;
  }
}

function validClickId(value: unknown): value is string {
  return typeof value === "string" && CLICK_ID_PATTERN.test(value);
}

function parseStored(raw: string | null, now: number): StoredAttribution | null {
  if (!raw) return null;
  try {
    const value: unknown = JSON.parse(raw);
    if (!value || typeof value !== "object") return null;
    const record = value as Record<string, unknown>;
    const clickKeys = (["gclid", "gbraid", "wbraid"] as const)
      .filter(key => record[key] !== undefined);
    const clickedAt = typeof record.clickedAt === "string" ? Date.parse(record.clickedAt) : NaN;
    if (
      record.version !== 1 ||
      clickKeys.length !== 1 ||
      !validClickId(record[clickKeys[0]]) ||
      !Number.isFinite(clickedAt) ||
      clickedAt > now + 5 * 60 * 1000 ||
      now - clickedAt > MAX_AGE_MS ||
      (record.ownerId !== undefined &&
        (typeof record.ownerId !== "string" || record.ownerId.length === 0 || record.ownerId.length > 256))
    ) return null;

    return {
      version: 1,
      [clickKeys[0]]: record[clickKeys[0]] as string,
      clickedAt: new Date(clickedAt).toISOString(),
      ...(typeof record.ownerId === "string" ? { ownerId: record.ownerId } : {}),
    };
  } catch {
    return null;
  }
}

function readStoredAttribution(now = Date.now()): StoredAttribution | null {
  const store = storage();
  if (!store) return null;
  try {
    const raw = store.getItem(STORAGE_KEY);
    const value = parseStored(raw, now);
    if (raw && !value) store.removeItem(STORAGE_KEY);
    return value;
  } catch {
    return null;
  }
}

function writeStoredAttribution(value: StoredAttribution): boolean {
  const store = storage();
  if (!store) return false;
  try {
    store.setItem(STORAGE_KEY, JSON.stringify(value));
    return true;
  } catch {
    return false;
  }
}

/** Captures the first valid click identifier and never overwrites a pending one. */
export function captureAdsAttributionFromUrl(url: string, now = Date.now()): void {
  if (readStoredAttribution(now)) return;
  let params: URLSearchParams;
  try {
    params = new URL(url, "https://stecstats.com").searchParams;
  } catch {
    return;
  }

  for (const key of ["gclid", "gbraid", "wbraid"] as const) {
    const value = params.get(key)?.trim();
    if (!validClickId(value)) continue;
    writeStoredAttribution({
      version: 1,
      [key]: value,
      clickedAt: new Date(now).toISOString(),
    });
    return;
  }
}

export function getPendingAdsAttribution(): (AdsAttribution & { ownerId?: string }) | null {
  const stored = readStoredAttribution();
  if (!stored) return null;
  const { version: _version, ...attribution } = stored;
  return attribution;
}

let inFlightByUser = new Map<string, Promise<boolean>>();

async function submitForUser(userId: string, getToken: () => Promise<string | null>): Promise<boolean> {
  let attribution = readStoredAttribution();
  if (!attribution || (attribution.ownerId && attribution.ownerId !== userId)) return false;

  // Claim an unowned browser attribution before any async work so another account
  // signing in on this browser cannot submit it as its own.
  if (!attribution.ownerId) {
    attribution = { ...attribution, ownerId: userId };
    if (!writeStoredAttribution(attribution)) return false;
  }

  try {
    const token = await getToken();
    if (!token) return false;
    const response = await fetch("/api/ads/attribution", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        ...(attribution.gclid ? { gclid: attribution.gclid } : {}),
        ...(attribution.gbraid ? { gbraid: attribution.gbraid } : {}),
        ...(attribution.wbraid ? { wbraid: attribution.wbraid } : {}),
        clickedAt: attribution.clickedAt,
      }),
    });
    if (!response.ok) return false;
    const result: unknown = await response.json();
    if (!result || typeof result !== "object" || (result as { ok?: unknown }).ok !== true) return false;

    const latest = readStoredAttribution();
    if (latest?.ownerId === userId && latest.clickedAt === attribution.clickedAt) {
      try { storage()?.removeItem(STORAGE_KEY); } catch {}
    }
    return true;
  } catch {
    // Keep the attributed click locally so a later authenticated retry can submit it.
    return false;
  }
}

/** Submits at most once concurrently per account; retryable failures remain pending. */
export function submitPendingAdsAttribution(
  userId: string,
  getToken: () => Promise<string | null>,
): Promise<boolean> {
  const existing = inFlightByUser.get(userId);
  if (existing) return existing;
  const submission = submitForUser(userId, getToken).finally(() => {
    inFlightByUser.delete(userId);
  });
  inFlightByUser.set(userId, submission);
  return submission;
}