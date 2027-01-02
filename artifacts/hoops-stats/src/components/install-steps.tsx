import { Ellipsis, EllipsisVertical, Share, TextAlignStart } from "lucide-react";
import type { InstallWay } from "@/hooks/use-install";
import { safariVersion } from "@/lib/installedApp";

const Name = ({ children }: { children: React.ReactNode }) => <strong className="text-foreground">{children}</strong>;
const icon = "mx-0.5 inline h-4 w-4 align-[-3px] text-primary";
const ShareIcon = () => <Share className={icon} role="img" aria-label="the Share button" />;

function Steps({ title, children, note }: { title: string; children: React.ReactNode; note?: React.ReactNode }) {
  return <>
    <p className="font-semibold">{title}</p>
    <ol className="mt-2 list-decimal space-y-1.5 pl-5 text-muted-foreground">{children}</ol>
    {note && <p className="mt-3 text-xs leading-relaxed text-muted-foreground">{note}</p>}
  </>;
}

const HOME_SCREEN = "Put StecStats on your home screen";
const SIGN_IN = "The first time you open it from the icon, you may need to sign in again.";

/**
 * The browser's own steps, for every way the page can't do it itself.
 * Checked Jan 2, 2027 against Apple's iPhone guide for iOS 26 and 27 and
 * Google's "Use web apps" help page.
 */
export default function InstallSteps({ way, safari = safariVersion() }: { way: Exclude<InstallWay, "button">; safari?: number }) {
  switch (way) {
    case "ios": {
      const addToHome = <li>Scroll down the list and tap <Name>Add to Home Screen</Name>.</li>;
      const add = <li>Keep <Name>Open as Web App</Name> on if you see it, then tap <Name>Add</Name>.</li>;
      if (safari < 26) return <Steps title={HOME_SCREEN} note={SIGN_IN}><li>Tap <ShareIcon /> in Safari.</li>{addToHome}{add}</Steps>;
      const Menu = safari === 26 ? Ellipsis : TextAlignStart;
      return (
        <Steps title={HOME_SCREEN} note={SIGN_IN}>
          <li>Tap <Menu className={icon} role="img" aria-label="the menu button" /> beside the address, then <Name>Share</Name>. If you already see <ShareIcon />, tap that.</li>
          {addToHome}{add}
        </Steps>
      );
    }
    case "ios-chrome":
      return (
        <Steps title={HOME_SCREEN} note={SIGN_IN}>
          <li>Tap <ShareIcon /> at the right of Chrome's address bar.</li>
          <li>Scroll down the list and tap <Name>Add to Home Screen</Name>.</li>
          <li>Tap <Name>Add</Name>.</li>
        </Steps>
      );
    case "ios-menu":
      return (
        <Steps title={HOME_SCREEN} note={<>Not in the list? Open stecstats.com in Safari and try there. {SIGN_IN}</>}>
          <li>Open your browser's menu and tap <Name>Share</Name>.</li>
          <li>Scroll down the list and tap <Name>Add to Home Screen</Name>.</li>
          <li>Tap <Name>Add</Name>.</li>
        </Steps>
      );
    case "android-chrome":
      return (
        <Steps title={HOME_SCREEN} note="Already added it? Look for the StecStats icon with your other apps.">
          <li>Tap <EllipsisVertical className={icon} role="img" aria-label="the three dots" /> at the right of Chrome's address bar.</li>
          <li>Tap <Name>Install and create shortcut</Name>. Some phones say <Name>Add to Home screen</Name>.</li>
          <li>Tap <Name>Install</Name>.</li>
        </Steps>
      );
    case "android-menu":
      return (
        <Steps title={HOME_SCREEN} note="Already added it? Look for the StecStats icon with your other apps.">
          <li>Open your browser's menu.</li>
          <li>Tap <Name>Install</Name> or <Name>Add to Home screen</Name>.</li>
        </Steps>
      );
    case "other-app":
      return (
        <Steps title="Open StecStats in your browser first">
          <li>This page is open inside another app, which can't add it to your home screen.</li>
          <li>Open <Name>Chrome</Name> or <Name>Safari</Name> and go to <Name>stecstats.com</Name>.</li>
          <li>Sign in, then tap <Name>Add app</Name> at the top.</li>
        </Steps>
      );
    case "mac-safari":
      return (
        <Steps title="Put StecStats in your Dock">
          <li>Open the <Name>File</Name> menu at the top of the screen.</li>
          <li>Choose <Name>Add to Dock</Name>.</li>
        </Steps>
      );
    case "menu":
      return <>
        <p className="font-semibold">You may already have it</p>
        <p className="mb-3 mt-1 text-muted-foreground">Search this computer for <Name>StecStats</Name>. It opens in its own window.</p>
        <Steps title="Not there?">
          <li>Open the browser's menu, the three dots at the top right.</li>
          {/Edg\//.test(navigator.userAgent)
            ? <li>Choose <Name>More tools</Name>, <Name>Apps</Name>, then <Name>Install this site as an app</Name>.</li>
            : <li>Choose <Name>Cast, save, and share</Name>, then <Name>Install page as app</Name>.</li>}
        </Steps>
      </>;
  }
}
