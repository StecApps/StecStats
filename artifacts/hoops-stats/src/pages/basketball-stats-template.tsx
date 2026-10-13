import { useEffect } from "react";
import { Link } from "wouter";
import {
  ArrowDown,
  ArrowRight,
  Check,
  Download,
  FileSpreadsheet,
  LockKeyhole,
  Upload,
} from "lucide-react";
import MarketingHeader from "@/components/marketing-header";
import { rememberTemplateVisit, trackTemplateDownloadClick, trackTemplateSignupClick } from "@/lib/marketingFunnel";

const EXCEL_DOWNLOAD_URL = `${import.meta.env.BASE_URL}basketball-stats-template.xlsx`;
const CSV_DOWNLOAD_URL = `${import.meta.env.BASE_URL}basketball-stats-template.csv`;

const columnGroups = [
  {
    number: "01",
    title: "Game details",
    columns: ["Team Name", "Opponent", "Date", "Result W/L", "Team Score", "Opponent Score"],
  },
  {
    number: "02",
    title: "Player",
    columns: ["Player Name"],
  },
  {
    number: "03",
    title: "Player stats",
    columns: [
      "FT Made",
      "FT Attempted",
      "2PT Made",
      "2PT Attempted",
      "3PT Made",
      "3PT Attempted",
      "Assists",
      "Rebounds",
      "Steals",
      "Turnovers",
      "Blocks",
    ],
  },
];

function usePageMetadata() {
  useEffect(() => {
    const previousTitle = document.title;
    document.title = "Free Basketball Stats Spreadsheet | StecStats";

    const description =
      "Download a free basketball game-stats Excel template with no sign-up. Fill in one row per player per game, then create a free StecStats account to import and track your stats.";
    const changed: Array<{ element: HTMLMetaElement; previous: string | null; created: boolean }> = [];

    const setMeta = (attribute: "name" | "property", key: string, content: string) => {
      let element = document.head.querySelector<HTMLMetaElement>(`meta[${attribute}="${key}"]`);
      const created = !element;
      if (!element) {
        element = document.createElement("meta");
        element.setAttribute(attribute, key);
        document.head.appendChild(element);
      }
      changed.push({ element, previous: element.getAttribute("content"), created });
      element.setAttribute("content", content);
    };

    setMeta("name", "description", description);
    setMeta("property", "og:title", "Free Basketball Stats Spreadsheet | StecStats");
    setMeta("property", "og:description", description);

    return () => {
      document.title = previousTitle;
      changed.forEach(({ element, previous, created }) => {
        if (created) element.remove();
        else if (previous === null) element.removeAttribute("content");
        else element.setAttribute("content", previous);
      });
    };
  }, []);
}

export default function BasketballStatsTemplate() {
  usePageMetadata();
  useEffect(() => { rememberTemplateVisit(); }, []);

  return (
    <div className="flex min-h-[100dvh] flex-col bg-background text-foreground">
      <MarketingHeader onSignupClick={trackTemplateSignupClick} />

      <main className="flex-1">
        <section className="relative overflow-hidden border-b border-border/60">
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-0 [background:radial-gradient(ellipse_55%_55%_at_78%_33%,hsl(var(--primary)/0.13),transparent_76%)]"
          />
           <div className="relative mx-auto grid max-w-screen-xl min-w-0 grid-cols-[minmax(0,1fr)] gap-12 px-4 pb-16 pt-14 sm:px-6 md:grid-cols-[minmax(0,1.05fr)_minmax(0,.95fr)] md:items-center md:gap-10 md:px-8 md:pb-24 md:pt-24">
             <div className="min-w-0 max-w-2xl">
              <p className="mb-6 inline-flex items-center gap-2 rounded-full border border-primary/30 bg-primary/10 px-3 py-1.5 text-[0.68rem] font-bold uppercase tracking-[0.2em] text-primary">
                <FileSpreadsheet className="h-3.5 w-3.5" aria-hidden="true" />
                 Free Excel + CSV templates
              </p>
               <h1 className="font-display text-[clamp(2.5rem,10vw,4.25rem)] font-bold uppercase leading-[0.92] tracking-tight text-secondary md:text-6xl lg:text-[5.5rem]">
                 Free basketball stats sheet for every game.
              </h1>
              <p className="mt-7 max-w-xl text-base leading-relaxed text-muted-foreground sm:text-lg">
                 Download a ready-to-use basketball stats workbook, fill in your team&apos;s
                 numbers, and keep your own game log. Both downloads are free, with no account or card needed.
              </p>
              <div className="mt-8 flex flex-col gap-3 sm:flex-row sm:items-center">
                <a
                   href={EXCEL_DOWNLOAD_URL}
                   download="basketball-stats-template.xlsx"
                   onClick={() => trackTemplateDownloadClick("xlsx")}
                  data-testid="link-download-basketball-stats-template"
                  className="inline-flex min-h-12 items-center justify-center gap-2 rounded-md bg-primary px-6 py-3 text-sm font-bold uppercase tracking-wide text-primary-foreground transition-colors hover:bg-primary/90 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
                >
                  <Download className="h-4 w-4" aria-hidden="true" />
                   Download Excel template
                </a>
                <a
                  href="#how-it-works"
                  data-testid="link-how-template-works"
                  className="inline-flex min-h-12 items-center justify-center gap-2 rounded-md border border-border bg-card/60 px-6 py-3 text-sm font-semibold text-foreground transition-colors hover:bg-accent focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
                >
                  How it works
                  <ArrowDown className="h-4 w-4 text-primary" aria-hidden="true" />
                </a>
              </div>
              <p className="mt-3 text-sm text-muted-foreground">
                Prefer a plain file?{" "}
                <a href={CSV_DOWNLOAD_URL} download="basketball-stats-template.csv" onClick={() => trackTemplateDownloadClick("csv")} className="font-semibold text-primary underline underline-offset-4 hover:text-primary/80">
                  Download the CSV version
                </a>
              </p>
              <div className="mt-6 rounded-lg border border-primary/25 bg-card/80 p-5" data-testid="template-free-account-benefit">
                <p className="flex items-center gap-2 text-sm font-bold text-foreground">
                  <Check className="h-4 w-4 shrink-0 text-primary" aria-hidden="true" />
                  Turn your filled sheet into season stats.
                </p>
                <p className="mt-2 text-sm leading-relaxed text-muted-foreground">
                  Create a free StecStats account to import your Excel or CSV file, review
                  the column mapping, and track one player&apos;s current-season stats and basic box scores.
                </p>
                <Link
                  href="/sign-up"
                  onClick={trackTemplateSignupClick}
                  data-testid="link-sign-up-template-import"
                  className="mt-4 inline-flex min-h-11 items-center gap-2 rounded-md border border-primary/40 px-4 py-2 text-sm font-semibold text-primary transition-colors hover:bg-primary/10 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
                >
                  Create free account to import
                  <ArrowRight className="h-4 w-4" aria-hidden="true" />
                </Link>
                <p className="mt-3 text-xs leading-relaxed text-muted-foreground">
                  No card required. Download now; create an account only when you want to import.
                  Video and highlights require Pro.
                </p>
              </div>
            </div>

             <div className="relative min-w-0 w-full max-w-xl justify-self-center md:justify-self-end" aria-label="Preview of a basketball stats sheet">
              <div aria-hidden="true" className="absolute -inset-3 rotate-[2deg] rounded-xl border border-primary/20 bg-primary/[0.04]" />
              <div className="relative overflow-hidden rounded-xl border border-border bg-card shadow-[0_24px_80px_hsl(var(--background)/0.45)]">
                <div className="flex items-center justify-between gap-3 border-b border-border bg-background/60 px-5 py-4">
                  <div className="flex items-center gap-3">
                    <span className="flex h-9 w-9 items-center justify-center rounded-md border border-primary/30 bg-primary/10 text-primary">
                      <FileSpreadsheet className="h-5 w-5" aria-hidden="true" />
                    </span>
                    <div>
                       <p className="text-sm font-bold text-foreground">basketball-stats-template.xlsx</p>
                       <p className="text-[0.65rem] uppercase tracking-[0.16em] text-muted-foreground">Game stats / Excel</p>
                    </div>
                  </div>
                  <span className="hidden rounded border border-primary/30 px-2 py-1 text-[0.6rem] font-bold uppercase tracking-widest text-primary sm:inline-block">
                    Free
                  </span>
                </div>
                <div className="border-b border-border bg-primary/[0.06] px-5 py-5">
                  <p className="text-[0.65rem] font-bold uppercase tracking-[0.2em] text-primary">The format</p>
                  <p className="mt-2 font-display text-2xl font-bold uppercase leading-tight text-secondary sm:text-3xl">
                    One player. One game. One row.
                  </p>
                </div>
                <div className="overflow-x-auto">
                  <table className="w-full min-w-[420px] border-collapse text-left text-xs">
                    <caption className="sr-only">Illustrative preview of selected columns in the CSV template</caption>
                    <thead className="bg-background/50 text-[0.62rem] uppercase tracking-wider text-muted-foreground">
                      <tr>
                        {["Date", "Opponent", "Player Name", "FT", "2PT", "3PT"].map((heading) => (
                          <th key={heading} scope="col" className="whitespace-nowrap border-b border-r border-border/70 px-3 py-3 font-semibold last:border-r-0">
                            {heading}
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody className="text-foreground/85">
                      <tr>
                        {["03/14/2025", "Eastview", "A. Rivers", "3/4", "5/8", "2/5"].map((value, i) => (
                          <td key={i} className="whitespace-nowrap border-b border-r border-border/70 px-3 py-3 font-mono last:border-r-0">
                            {value}
                          </td>
                        ))}
                      </tr>
                      <tr>
                        {["03/14/2025", "Eastview", "M. Carter", "1/2", "4/7", "1/3"].map((value, i) => (
                          <td key={i} className="whitespace-nowrap border-r border-border/70 px-3 py-3 font-mono last:border-r-0">
                            {value}
                          </td>
                        ))}
                      </tr>
                    </tbody>
                  </table>
                </div>
                <p className="border-t border-border px-5 py-3 text-xs text-muted-foreground">
                  Preview shows selected columns. The download includes all 18 fields.
                </p>
              </div>
              <div className="relative mt-3 flex items-center justify-end gap-2 text-[0.65rem] font-semibold uppercase tracking-[0.16em] text-muted-foreground">
                <span className="h-1.5 w-1.5 rounded-full bg-primary" />
                Made for coaches and families
              </div>
            </div>
          </div>
        </section>

        <section id="how-it-works" className="mx-auto max-w-screen-xl scroll-mt-28 px-4 py-16 sm:px-6 md:px-8 md:py-24">
          <div className="mb-9 flex flex-col gap-3 md:mb-12 md:flex-row md:items-end md:justify-between">
            <div>
              <p className="text-xs font-bold uppercase tracking-[0.24em] text-primary">From sheet to season</p>
              <h2 className="mt-3 font-display text-3xl font-bold uppercase leading-none text-secondary sm:text-4xl">
                Three steps. No guesswork.
              </h2>
            </div>
            <p className="max-w-md text-sm leading-relaxed text-muted-foreground">
              Use the file in your spreadsheet editor. When your numbers are ready, bring them into
              StecStats.
            </p>
          </div>

          <div className="grid gap-px overflow-hidden rounded-lg border border-border bg-border md:grid-cols-3">
            <div className="bg-card p-6 sm:p-7">
              <div className="mb-7 flex items-center justify-between">
                <span className="font-display text-3xl font-bold text-primary">01</span>
                <Download className="h-5 w-5 text-primary" aria-hidden="true" />
              </div>
               <h3 className="font-display text-xl font-bold uppercase text-foreground">Download the workbook</h3>
              <p className="mt-3 text-sm leading-relaxed text-muted-foreground">
                 Get a formatted Excel workbook, or choose the plain CSV. No sign-up or card required.
              </p>
            </div>
            <div className="bg-card p-6 sm:p-7">
              <div className="mb-7 flex items-center justify-between">
                <span className="font-display text-3xl font-bold text-primary">02</span>
                <FileSpreadsheet className="h-5 w-5 text-primary" aria-hidden="true" />
              </div>
              <h3 className="font-display text-xl font-bold uppercase text-foreground">Fill in each game</h3>
              <p className="mt-3 text-sm leading-relaxed text-muted-foreground">
                Use one row per player per game. Replace or remove all example data before you
                import; keep the column headings.
              </p>
            </div>
            <div className="bg-card p-6 sm:p-7">
              <div className="mb-7 flex items-center justify-between">
                <span className="font-display text-3xl font-bold text-primary">03</span>
                <Upload className="h-5 w-5 text-primary" aria-hidden="true" />
              </div>
              <h3 className="font-display text-xl font-bold uppercase text-foreground">Import and track</h3>
              <p className="mt-3 text-sm leading-relaxed text-muted-foreground">
                Create a free account, upload your filled CSV or Excel (.xlsx) game-stats file,
                check the column mapping and preview, then track one player&apos;s stats across
                games in the current season.
              </p>
            </div>
          </div>
          <div className="mt-8 grid gap-6 rounded-lg border border-border bg-card p-6 sm:p-7 md:grid-cols-2 md:items-center" data-testid="template-product-proof">
            <div>
              <p className="text-xs font-bold uppercase tracking-[0.2em] text-primary">What your numbers become</p>
              <h3 className="mt-3 font-display text-2xl font-bold uppercase leading-tight text-foreground">
                From a spreadsheet row to a basic box score.
              </h3>
              <p className="mt-3 text-sm leading-relaxed text-muted-foreground">
                StecStats imports the player, game details, and made/attempted shots from
                your file. Review the mapped rows before confirming the import, then
                find the game and its player stats in your account.
              </p>
              <p className="mt-3 text-sm leading-relaxed text-muted-foreground">
                Start with one player and current-season stats on Free. Unlimited players,
                full career stats, video, and highlights are Pro features.
              </p>
            </div>
            <div className="min-w-0 rounded-md border border-border bg-background/60 p-5">
              <p className="text-xs font-semibold text-muted-foreground">Illustrative example · not customer data or an app screenshot</p>
              <p className="mt-3 font-semibold text-foreground">A. Rivers vs. Eastview</p>
              <p className="mt-2 text-sm leading-relaxed text-muted-foreground">
                Template row: 3/4 free throws, 5/8 two-pointers, 2/5 three-pointers.
              </p>
              <dl className="mt-4 grid grid-cols-3 gap-3 border-t border-border pt-4">
                {[
                  ["Points", "19"],
                  ["Field goals", "7/13"],
                  ["Free throws", "3/4"],
                ].map(([label, value]) => (
                  <div key={label}>
                    <dt className="text-xs text-muted-foreground">{label}</dt>
                    <dd className="mt-1 font-display text-2xl font-bold text-primary">{value}</dd>
                  </div>
                ))}
              </dl>
              <p className="mt-3 text-xs leading-relaxed text-muted-foreground">
                3 free-throw points + 10 two-point points + 6 three-point points = 19 points.
              </p>
            </div>
          </div>
        </section>

        <section className="border-y border-border/60 bg-card/35">
          <div className="mx-auto grid max-w-screen-xl gap-10 px-4 py-16 sm:px-6 md:grid-cols-[minmax(0,.8fr)_minmax(0,1.2fr)] md:gap-16 md:px-8 md:py-20">
            <div>
              <p className="text-xs font-bold uppercase tracking-[0.24em] text-primary">Inside the template</p>
              <h2 className="mt-3 font-display text-3xl font-bold uppercase leading-[1.05] text-secondary sm:text-4xl">
                The columns your game needs.
              </h2>
              <p className="mt-5 max-w-sm text-sm leading-relaxed text-muted-foreground">
                Each row ties a player&apos;s stat line to a team and game. Repeat the game details
                for every player in that game. Enter made and attempted shots separately, and use
                W or L for the result.
              </p>
              <div className="mt-6 flex items-start gap-3 rounded-md border border-primary/25 bg-primary/[0.07] p-4 text-sm leading-relaxed text-foreground/85">
                <LockKeyhole className="mt-0.5 h-4 w-4 shrink-0 text-primary" aria-hidden="true" />
                <p>These are the fields to map during import. Review the preview before confirming your upload.</p>
              </div>
            </div>
            <div className="space-y-3">
              {columnGroups.map((group) => (
                <div key={group.number} className="grid gap-3 rounded-lg border border-border bg-card p-5 sm:grid-cols-[145px_1fr] sm:gap-5 sm:p-6">
                  <div>
                    <span className="font-mono text-xs text-primary">{group.number} /</span>
                    <h3 className="mt-1 font-display text-lg font-bold uppercase text-foreground">{group.title}</h3>
                  </div>
                  <ul className="flex flex-wrap gap-2" aria-label={`${group.title} columns`}>
                    {group.columns.map((column) => (
                      <li key={column} className="rounded border border-border bg-background/65 px-2.5 py-1.5 text-xs font-medium text-foreground/85">
                        {column}
                      </li>
                    ))}
                  </ul>
                </div>
              ))}
            </div>
          </div>
        </section>

        <section className="mx-auto max-w-screen-xl px-4 py-16 sm:px-6 md:px-8 md:py-24">
          <div className="relative overflow-hidden rounded-xl border border-primary/25 bg-card px-6 py-10 sm:px-10 md:px-14 md:py-14">
            <div aria-hidden="true" className="pointer-events-none absolute right-0 top-0 h-full w-2/3 [background:radial-gradient(ellipse_at_top_right,hsl(var(--primary)/0.14),transparent_70%)]" />
            <div className="relative flex flex-col gap-8 md:flex-row md:items-end md:justify-between">
              <div className="max-w-xl">
                <p className="text-xs font-bold uppercase tracking-[0.24em] text-primary">When the sheet is filled</p>
                <h2 className="mt-3 font-display text-3xl font-bold uppercase leading-tight text-secondary sm:text-4xl">
                  Let the season add up.
                </h2>
                <p className="mt-4 text-sm leading-relaxed text-muted-foreground sm:text-base">
                  Import your filled Excel or CSV file and track one player&apos;s current-season
                  stats and basic box scores with a free account. No card required.
                  Unlimited players, full career stats, video, and highlights require Pro.
                </p>
              </div>
              <div className="flex shrink-0 flex-col gap-3 sm:flex-row md:flex-col lg:flex-row">
                <Link
                  href="/sign-up"
                  data-testid="link-sign-up-for-stats"
                  onClick={trackTemplateSignupClick}
                  className="inline-flex min-h-12 items-center justify-center gap-2 rounded-md bg-primary px-6 py-3 text-sm font-bold uppercase tracking-wide text-primary-foreground transition-colors hover:bg-primary/90 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
                >
                  Start tracking free
                  <ArrowRight className="h-4 w-4" aria-hidden="true" />
                </Link>
                <Link
                  href="/pricing"
                  data-testid="link-view-pricing"
                  className="inline-flex min-h-12 items-center justify-center rounded-md border border-border bg-background/50 px-6 py-3 text-sm font-semibold text-foreground transition-colors hover:bg-accent focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
                >
                  See plans
                </Link>
              </div>
            </div>
          </div>
        </section>
      </main>

      <footer className="border-t border-border/60 px-4 py-6 text-center text-xs text-muted-foreground">
        StecStats · A place for every game&apos;s numbers.
      </footer>
    </div>
  );
}