/**
 * Android hands the sign-in return link (hoopsstats://sso-callback?...) to the
 * router as well as to the sign-in flow that is waiting for it. The router has
 * no such screen, so without this the parent would land on "not found" just as
 * they finish signing in. iPhone's sign-in sheet keeps the link to itself.
 */
export function redirectSystemPath({ path, initial }: { path: string; initial: boolean }): string {
  if (/(?:^|\/)sso-callback(?:[?#/]|$)/.test(path)) return initial ? '/' : '';
  return path;
}
