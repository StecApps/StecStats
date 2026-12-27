import './home.css';
import { useMemo, useRef, useState } from 'react';
import { Link } from 'wouter';
import { ArrowRight, Check, Maximize2, RotateCcw, Share2, Undo2, X } from 'lucide-react';
import { FREE_FEATURES, PRO_FEATURES, SEASON_PASS } from '@workspace/plan-copy';
import { clearPendingCheckoutIntent } from '@/lib/checkout-intent';
import { trackEvent } from '@/lib/analytics';
import { trackSignupCtaClick } from '@/lib/marketingFunnel';
import { GooglePlayBadge, GooglePlayTrademark } from '@/components/google-play-badge';

type ShotType = 'two' | 'three' | 'free';
type Shot = { type: ShotType; made: boolean };

const SHOTS: { type: ShotType; label: string; play: string; points: number }[] = [
  { type: 'two', label: '2-pointer', play: '2PT', points: 2 },
  { type: 'three', label: '3-pointer', play: '3PT', points: 3 },
  { type: 'free', label: 'Free throw', play: 'FT', points: 1 },
];
const shotInfo = (type: ShotType) => SHOTS.find((shot) => shot.type === type)!;

// The sample game is already under way when a visitor arrives.
const OPENING_SHOTS: Shot[] = [
  { type: 'two', made: true }, { type: 'two', made: true }, { type: 'three', made: false },
  { type: 'two', made: false }, { type: 'two', made: true },
];
const OPENING_TEAM_SCORE = 26;
const OPPONENT_SCORE = 27;

export function tallyShots(shots: Shot[]) {
  const made = shots.filter((shot) => shot.made);
  const field = shots.filter((shot) => shot.type !== 'free');
  return {
    points: made.reduce((sum, shot) => sum + shotInfo(shot.type).points, 0),
    fieldMade: field.filter((shot) => shot.made).length,
    fieldTried: field.length,
  };
}

const FAQ: { q: string; a: string }[] = [
  {
    q: 'Does it track stats by itself from the video?',
    a: "No. You tap each play and StecStats does the adding up. You can tap during the game, or later while you play back film you've uploaded.",
  },
  {
    q: 'Does family need an account to watch live?',
    a: 'No. You send them a link and it opens in the browser on their phone, tablet or computer.',
  },
  {
    q: 'What kind of game film can I upload?',
    a: 'An MP4 or MOV video up to 4 GB, from a phone, a camcorder or the team. The stats you tap are free. Saving the film and making clips from it needs Pro.',
  },
  {
    q: 'What do I need to use it?',
    a: 'A phone or tablet with a browser. You can put StecStats on your home screen so it opens like any other app. There is an Android app on Google Play too.',
  },
  {
    q: 'Can I get my stats in Excel?',
    a: 'Yes, on any plan. On the Games page of the website, download a season and you get every game plus the totals and averages in one Excel file.',
  },
  {
    q: 'Can I get Pro without a monthly subscription?',
    a: `Yes. The Season Pass is one payment of ${SEASON_PASS.price} for ${SEASON_PASS.months} months of Pro. It doesn't renew, so there's nothing to cancel.`,
  },
  {
    q: 'What happens to my stats if I cancel Pro?',
    a: 'Your saved stats stay on your account, and you go back to the Free plan.',
  },
];

// Where the taps sit along the sample film, in percent.
const FILM_TAPS: { at: number; kind: 'make' | 'miss' | 'other' }[] = [
  { at: 7, kind: 'make' }, { at: 15, kind: 'other' }, { at: 22, kind: 'miss' }, { at: 31, kind: 'make' },
  { at: 38, kind: 'other' }, { at: 47, kind: 'make' }, { at: 53, kind: 'miss' }, { at: 61, kind: 'make' },
];
const FILM_LIST: { time: string; play: string; kind: 'make' | 'miss' | 'other' }[] = [
  { time: '19:32', play: '3PT made', kind: 'make' },
  { time: '16:58', play: '2PT missed', kind: 'miss' },
  { time: '15:02', play: '2PT made', kind: 'make' },
];

/** A still of the Upload film screen, so a visitor sees what scoring film looks like. */
function FilmPicture() {
  return (
    <div className="sh-filmshot" role="img" aria-label="Game film paused with each tapped play marked along the timeline">
      <div className="sh-filmshot-frame">
        <img src="/images/home-game-still-800.webp" alt="" width="800" height="450" loading="lazy" decoding="async" />
        <b>19:32 / 32:00</b>
      </div>
      <div className="sh-reelbar">
        <i style={{ width: '61%' }} />
        {FILM_TAPS.map((tap) => <em key={tap.at} className={`sh-tap-${tap.kind}`} style={{ left: `${tap.at}%` }} />)}
      </div>
      <div className="sh-filmpad">
        {['2PT', '3PT', 'FT'].map((shot) => (
          <p key={shot}><span className="sh-make">{shot} Made</span><span className="sh-miss">{shot} Miss</span></p>
        ))}
      </div>
      <ul>
        {FILM_LIST.map((tap) => (
          <li key={tap.time}><em className={`sh-tap-${tap.kind}`} /><span>{tap.time}</span>{tap.play}</li>
        ))}
      </ul>
    </div>
  );
}

/** The page a relative lands on from the shared link, held upright. */
function FamilyPhone() {
  return (
    <div className="sh-phone" role="img" aria-label="A relative's phone showing the live game with the score on top and Jordan Lee's latest plays">
      <div className="sh-watch">
        <p className="sh-watch-score"><span>Westside</span><b>28<i>-</i>27</b><span>Riverside</span><em>Live</em></p>
        <p className="sh-watch-play"><b>3PT Made</b> Jordan Lee</p>
        <p className="sh-watch-play"><b>Rebound</b> Jordan Lee</p>
        <img src="/images/home-game-still-800.webp" alt="" width="800" height="450" loading="lazy" decoding="async" />
        <p className="sh-watch-foot"><span><Share2 size={15} aria-hidden="true" /> Share</span><span><Maximize2 size={15} aria-hidden="true" /> Fill</span></p>
      </div>
    </div>
  );
}

function AppPhone({ src, alt }: { src: string; alt: string }) {
  return (
    <div className="sh-phone">
      <img src={src} alt={alt} width="640" height="1028" loading="lazy" decoding="async" />
    </div>
  );
}

function SignupLink({ location, className, children }: { location: Parameters<typeof trackSignupCtaClick>[0]; className: string; children: React.ReactNode }) {
  return (
    <Link
      href="/sign-up"
      onClick={() => { trackSignupCtaClick(location); clearPendingCheckoutIntent(); }}
      className={className}
    >
      {children}
    </Link>
  );
}

/** One tap on the parent's pad changes what the family sees. Nothing is saved. */
function LiveDemo() {
  const [taps, setTaps] = useState<Shot[]>([]);
  const used = useRef(false);
  const stats = useMemo(() => tallyShots([...OPENING_SHOTS, ...taps]), [taps]);
  const teamScore = OPENING_TEAM_SCORE + tallyShots(taps).points;
  const recent = taps.slice(-2);

  const tap = (type: ShotType, made: boolean) => {
    if (!used.current) {
      used.current = true;
      trackEvent('sample_scoring_demo_used', { location: 'home' });
    }
    setTaps((current) => [...current, { type, made }]);
  };

  return (
    <section className="sh-demo" aria-label="Try it with a sample game">
      <figure className="sh-screen">
        <div className="sh-video">
          <picture>
            <source type="image/webp" srcSet="/images/home-game-still-800.webp 800w, /images/home-game-still.webp 1280w" sizes="(max-width: 900px) 100vw, 660px" />
            <img src="/images/home-game-still.jpg" width="1280" height="720" fetchPriority="high" alt="Youth basketball game filmed from the stands" />
          </picture>
          <span className="sh-live">Live</span>
          <ul className="sh-plays" aria-live="polite">
            {recent.map((shot, index) => (
              <li key={taps.length - recent.length + index}>
                <b>{shotInfo(shot.type).play} {shot.made ? 'made' : 'missed'}</b> Jordan Lee
              </li>
            ))}
          </ul>
          <div className="sh-scorebug">
            <span>Westside</span><strong>{teamScore}</strong>
            <i aria-hidden="true" />
            <strong>{OPPONENT_SCORE}</strong><span>Riverside</span>
          </div>
        </div>
        <figcaption>What family sees, wherever they are</figcaption>
      </figure>

      <div className="sh-pad">
        <div className="sh-pad-top">
          <div>
            <p className="sh-pad-title">What you tap from your seat</p>
            <p className="sh-pad-hint">Sample game. Go ahead, tap one.</p>
          </div>
          <dl className="sh-line">
            <div><dt>PTS</dt><dd>{stats.points}</dd></div>
            <div><dt>FG</dt><dd>{stats.fieldMade}/{stats.fieldTried}</dd></div>
          </dl>
        </div>
        <div className="sh-shots">
          {SHOTS.map((shot) => (
            <div key={shot.type} role="group" aria-label={shot.label}>
              <p>{shot.label}</p>
              <button type="button" className="sh-make" onClick={() => tap(shot.type, true)}><Check size={18} aria-hidden="true" /> Make</button>
              <button type="button" className="sh-miss" onClick={() => tap(shot.type, false)}><X size={18} aria-hidden="true" /> Miss</button>
            </div>
          ))}
        </div>
        <div className="sh-pad-foot">
          <button type="button" onClick={() => setTaps((current) => current.slice(0, -1))} disabled={!taps.length}><Undo2 size={16} aria-hidden="true" /> Undo</button>
          <button type="button" onClick={() => setTaps([])} disabled={!taps.length}><RotateCcw size={16} aria-hidden="true" /> Start over</button>
        </div>
      </div>
    </section>
  );
}

export default function Home() {
  return (
    <div className="dark stec-home">
      <header className="sh-header">
        <div className="sh-wrap">
          <Link href="/" className="sh-brand" aria-label="StecStats home">
            <img src="/logo.png" alt="StecStats" width="856" height="171" />
          </Link>
          <nav aria-label="Main navigation">
            <Link href="/pricing">Pricing</Link>
            <Link href="/sign-in">Sign in</Link>
            <SignupLink location="home_header" className="sh-button sh-button-small">Start free</SignupLink>
          </nav>
        </div>
      </header>

      <main>
        <section className="sh-hero">
          <div className="sh-wrap">
            <div className="sh-intro">
              <h1>Be there for <em>every bucket.</em></h1>
              <p>Keep your player&apos;s stats from the bleachers, film the game, and let family watch live when they can&apos;t make the trip.</p>
              <div className="sh-actions">
                <SignupLink location="home_hero" className="sh-button">Start free <ArrowRight size={18} aria-hidden="true" /></SignupLink>
                <span>Free for one player.<br />No credit card.</span>
              </div>
            </div>
            <LiveDemo />
          </div>
        </section>

        <section className="sh-gets" aria-labelledby="gets-title">
          <div className="sh-wrap">
            <h2 id="gets-title">One phone at the game. Everybody gets something.</h2>
            <div className="sh-gets-list">
              <article>
                <div>
                  <span className="sh-plan sh-plan-pro">Pro</span>
                  <h3>Family watches live</h3>
                  <p>Send one link. Grandparents tap it and see the game with the score on screen. They don&apos;t need an app or an account.</p>
                </div>
                <FamilyPhone />
              </article>
              <article>
                <div>
                  <span className="sh-plan sh-plan-pro">Pro</span>
                  <h3>Your player gets a reel</h3>
                  <p>The plays you tap become clips. After the game StecStats puts them together into a highlight reel you can share.</p>
                </div>
                <AppPhone src="/images/home-reel.webp" alt="Highlight reel screen for a 57 to 37 win over the Tigers, with a button to play every highlight" />
              </article>
              <article>
                <div>
                  <span className="sh-plan">Free</span>
                  <h3>You get the season</h3>
                  <p>Points, shooting, rebounds, assists, steals and blocks, game by game. Download the season for Excel whenever you want it. Pro keeps every season together.</p>
                </div>
                <AppPhone src="/images/home-season.webp" alt="Season screen for Jordan Lee: 10.8 points and 6.1 rebounds a game, with shooting percentages" />
              </article>
            </div>
          </div>
        </section>

        <section className="sh-steps" aria-labelledby="steps-title">
          <div className="sh-wrap">
            <h2 id="steps-title">How game day goes</h2>
            <ol>
              <li><strong>Add your player</strong><span>A name and a team is all it takes. Do it in the parking lot.</span></li>
              <li><strong>Tap what happens</strong><span>Make, miss, rebound, assist. Missed one? Undo it and keep watching.</span></li>
              <li><strong>Save the game</strong><span>The box score is there when the buzzer sounds, and it adds to the season.</span></li>
            </ol>
          </div>
        </section>

        <section className="sh-film" id="upload-film" aria-labelledby="film-title">
          <div className="sh-wrap">
            <div>
              <h2 id="film-title">Already have the film? Score it at home.</h2>
              <p>Upload a game you filmed, play it back and tap what happens. Slow it down, or skip back ten seconds when you miss one.</p>
              <p>StecStats adds up the box score from your taps. That part is free. With Pro, it also saves the film and cuts a clip of every play you tapped.</p>
              <SignupLink location="home_film" className="sh-button">Score a game free <ArrowRight size={18} aria-hidden="true" /></SignupLink>
            </div>
            <FilmPicture />
          </div>
        </section>

        <section className="sh-plans" aria-labelledby="plans-title">
          <div className="sh-wrap">
            <h2 id="plans-title">Start free. Add Pro when you want video.</h2>
            <div className="sh-plans-list">
              <article>
                <h3>Free</h3>
                <ul>{FREE_FEATURES.map((feature) => <li key={feature}>{feature}</li>)}</ul>
                <SignupLink location="home_plans" className="sh-button sh-button-quiet">Start free</SignupLink>
              </article>
              <article className="sh-pro">
                <h3>Pro</h3>
                <ul>{PRO_FEATURES.map((feature) => <li key={feature}>{feature}</li>)}</ul>
                <Link href="/pricing" className="sh-button">Try Pro free for 14 days</Link>
                <small>The trial needs a card and renews unless you cancel before it ends.</small>
              </article>
            </div>
            <div className="sh-pass">
              <div>
                <h3>Just want it for the season?</h3>
                <p>The Season Pass gives you everything in Pro for {SEASON_PASS.months} months. You pay once, about {SEASON_PASS.perMonth} a month, and it doesn&apos;t renew. There&apos;s no free trial with this one.</p>
              </div>
              <p className="sh-pass-price"><strong>{SEASON_PASS.price}</strong> once, for {SEASON_PASS.months} months</p>
              <Link href="/pricing?plan=season_pass" className="sh-button">Get the Season Pass</Link>
            </div>
          </div>
        </section>

        <section className="sh-faq" aria-labelledby="faq-title">
          <div className="sh-wrap">
            <h2 id="faq-title">Good questions</h2>
            <div>
              {FAQ.map(({ q, a }) => (
                <details key={q} onToggle={(event) => { if (event.currentTarget.open) trackEvent('home_faq_opened', { question: q }); }}>
                  <summary>{q}</summary>
                  <p>{a}</p>
                </details>
              ))}
            </div>
          </div>
        </section>

        <section className="sh-last">
          <div className="sh-wrap">
            <h2>Next game, don&apos;t lose count.</h2>
            <SignupLink location="home_footer" className="sh-button">Start free <ArrowRight size={18} aria-hidden="true" /></SignupLink>
            <GooglePlayBadge />
          </div>
        </section>
      </main>

      <footer className="sh-footer">
        <div className="sh-wrap">
          <nav aria-label="Footer">
            <Link href="/pricing">Pricing</Link>
            <Link href="/basketball-stats-template">Free stat sheets</Link>
            <a href="mailto:support@stecstats.com">Contact us</a>
            <Link href="/privacy">Privacy Policy</Link>
            <Link href="/terms">Terms of Service</Link>
            <Link href="/account-deletion">Account Deletion</Link>
          </nav>
          <p>StecStats by Stecco LLC</p>
          <GooglePlayTrademark />
        </div>
      </footer>
    </div>
  );
}
