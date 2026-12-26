declare const __APP_BUILD__: string;

/** Stamped at build time; the same value is written to /version.json. */
export const APP_BUILD = typeof __APP_BUILD__ === "string" ? __APP_BUILD__ : "dev";
export const UPDATE_CHECK_MS = 15 * 60 * 1000;

/** True only when the server clearly reports a different published version. */
export async function isUpdateAvailable(current = APP_BUILD, fetcher: typeof fetch = fetch): Promise<boolean> {
  if (current === "dev") return false;
  try {
    const res = await fetcher("/version.json", { cache: "no-store" });
    if (!res.ok || !res.headers.get("content-type")?.includes("json")) return false;
    const { build } = await res.json();
    return typeof build === "string" && build.length > 0 && build !== current;
  } catch {
    return false;
  }
}
