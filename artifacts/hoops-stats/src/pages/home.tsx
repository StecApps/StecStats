import './home.css';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'wouter';
import { ArrowRight, ChevronDown, RotateCcw, Undo2, LockKeyhole, CircleHelp, Play } from 'lucide-react';
import { DemoShotCounter as StatCounter } from '@/components/marketing/demo-shot-counter';
import { clearPendingCheckoutIntent } from '@/lib/checkout-intent';
import { trackEvent } from '@/lib/analytics';
import { trackSignupCtaClick } from '@/lib/marketingFunnel';
import { GooglePlayBadge, GooglePlayTrademark } from '@/components/google-play-badge';

type ShotType = 'two' | 'three' | 'free';
type ShotCounts = Record<ShotType, { made: number; attempt: number }>;
type ScoringAction = { type: ShotType; made: boolean };


const openingCounts: ShotCounts = {
  two: { made: 4, attempt: 6 },
  three: { made: 0, attempt: 2 },
  free: { made: 0, attempt: 0 },
};

const pointsFor = (counts: ShotCounts) => counts.two.made * 2 + counts.three.made * 3 + counts.free.made;

export default function Home() {
  const [actions, setActions] = useState<ScoringAction[]>([]);
  const [notice, setNotice] = useState('');
  const demoEngagementTracked = useRef(false);
  // The demo stays entirely in memory and never writes a real game.
  const shots = useMemo(() => actions.reduce<ShotCounts>((counts, action) => {
    counts[action.type].attempt += 1;
    counts[action.type].made += action.made ? 1 : 0;
    return counts;
  }, structuredClone(openingCounts)), [actions]);
  const points = pointsFor(shots);
  useEffect(() => {
    if (!notice) return;
    const timer = window.setTimeout(() => setNotice(''), 1600);
    return () => window.clearTimeout(timer);
  }, [notice, actions]);
  const playerScoreAtOpen = pointsFor(openingCounts);
  const teamScore = 26 + points - playerScoreAtOpen;
  const totalMade = shots.two.made + shots.three.made;
  const totalAttempts = shots.two.attempt + shots.three.attempt;

  const recordShot = (type: ShotType, made: boolean) => {
    if (!demoEngagementTracked.current) {
      demoEngagementTracked.current = true;
      trackEvent("sample_scoring_demo_used", { location: "home" });
    }
    setActions((current) => [...current, { type, made }]);
    setNotice(made ? 'Made shot added' : 'Miss recorded');
  };

  const undoAction = (actionIndex: number) => {
    const action = actions[actionIndex];
    if (!action) return;
    setActions((current) => current.filter((_, index) => index !== actionIndex));
    setNotice('Last tap undone');
  };

  const undoLast = () => undoAction(actions.length - 1);
  const undoType = (type: ShotType, made: boolean) => {
    setActions(current => {
      const index = current.map(action => action.type === type && action.made === made).lastIndexOf(true);
      return index < 0 ? current : current.filter((_, position) => position !== index);
    });
    setNotice('Tap undone');
  };

  const resetDemo = () => {
    setActions([]);
    setNotice('Demo reset');
  };

  return (
    <div className="dark stec-home scoring-first">
      <header className="sf-header">
        <div className="sf-header-inner">
          <Link href="/" className="sf-brand" aria-label="StecStats home">
            <img src="/logo.png" alt="StecStats" />
          </Link>
          <nav className="sf-nav" aria-label="Main navigation">
            <Link href="/pricing">Pricing</Link>
            <Link href="/sign-in">Sign in</Link>
            <Link href="/sign-up" onClick={() => { trackSignupCtaClick("home_header"); clearPendingCheckoutIntent(); }} className="sf-nav-cta">Start free <ArrowRight size={15} /></Link>
          </nav>
        </div>
      </header>

      <main>
        <section className="sf-stage">
          <div className="sf-stage-inner">
            <div className="sf-intro">
              <div className="sf-eyebrow"><span className="sf-eyebrow-dot" /> A better view from the bleachers</div>
              <h1>Every bucket.<br /><em>Right there.</em></h1>
              <p className="sf-intro-copy">A simple game log for the player you came to watch.</p>
              <div className="sf-intro-actions">
                <Link href="/sign-up" onClick={() => { trackSignupCtaClick("home_hero"); clearPendingCheckoutIntent(); }} className="sf-primary-cta">Create a free account <ArrowRight size={16} /></Link>
                <span className="sf-no-card">No credit card</span>
              </div>
              <GooglePlayBadge />
              <div className="sf-free-note">
                <span className="sf-check">✓</span>
                <span><strong>Free to follow one player</strong><br />One team · current-season stats</span>
              </div>
              <div className="sf-pro-note">
                <LockKeyhole size={14} />
                <span>Multi-team career stats and video are Pro. <Link href="/pricing">Try Pro free for 14 days</Link>.</span>
              </div>
            </div>

            <section className="sf-demo" aria-label="Interactive sample scoring demonstration">
              <div className="sf-demo-topline">
                <div className="sf-live-label"><span className="sf-demo-dot" /> DEMO <span className="sf-demo-sep">/</span> SAMPLE GAME</div>
                <button className="sf-reset" type="button" onClick={resetDemo} aria-label="Reset sample game">
                  <RotateCcw size={14} /> Reset
                </button>
              </div>

              <div className="sf-game-snapshot" aria-label="Still frame from a StecStats basketball game clip with a sample score overlay">
                <img src="/images/home-game-still.jpg" width="1280" height="720" decoding="async" fetchPriority="high" alt="Youth basketball players on court during a real StecStats game clip" />
                <div className="sf-video-sheen" />
                <div className="sf-clip-caption"><Play size={12} fill="currentColor" /><span>GAME CLIP</span><i /> FRAME FROM A REAL GAME</div>
                <div className="sf-video-scorebug">
                  <span className="sf-scorebug-label">SAMPLE SCORE OVERLAY</span>
                  <div className="sf-scorebug-match">
                    <span>WESTSIDE</span><strong>{teamScore}</strong><i>–</i><strong>24</strong><span>RIVERSIDE</span>
                  </div>
                  <span className="sf-scorebug-clock">Q3 · 04:18</span>
                </div>
              </div>

              <div className="sf-scoreboard">
                <div className="sf-game-meta">
                  <span>WESTSIDE SPARKS U13</span>
                  <span className="sf-quarter">Q3 <i /> 04:18</span>
                  <span>RIVERSIDE</span>
                </div>
                <div className="sf-scoreline">
                  <div className="sf-side-score"><span className="sf-team-mark">W</span><strong>{teamScore}</strong></div>
                  <div className="sf-score-dash">:</div>
                  <div className="sf-side-score sf-opponent"><strong>24</strong><span className="sf-team-mark">R</span></div>
                </div>
                <div className="sf-player-line">
                  <div className="sf-player-avatar">MC</div>
                  <div className="sf-player-name"><strong>Maya Chen</strong><span>#12 · GUARD</span></div>
                  <div className="sf-player-stat"><strong>{points}</strong><span>PTS</span></div>
                  <div className="sf-player-stat"><strong>{totalMade}/{totalAttempts}</strong><span>FG</span></div>
                  <div className="sf-player-stat sf-pct"><strong>{totalAttempts ? Math.round((totalMade / totalAttempts) * 100) : 0}%</strong><span>FG%</span></div>
                </div>
              </div>

              <div className="sf-counter-heading">
                <div><span className="sf-counter-title">Log a shot</span><span className="sf-counter-subtitle">Tap the result as it happens</span></div>
                <div className="sf-count-hint"><span>MADE</span><span className="sf-count-slash">/</span><span>ATT</span></div>
              </div>
              <div className="sf-counters">
                <div className="sf-counter-wrap">
                  <StatCounter canUndoMake={actions.some(a => a.type === 'two' && a.made)} canUndoMiss={actions.some(a => a.type === 'two' && !a.made)} label="2-POINT" made={shots.two.made} attempt={shots.two.attempt} onMake={() => recordShot('two', true)} onMiss={() => recordShot('two', false)} onUndoMake={() => undoType('two', true)} onUndoMiss={() => undoType('two', false)} />
                </div>
                <div className="sf-counter-wrap">
                  <StatCounter canUndoMake={actions.some(a => a.type === 'three' && a.made)} canUndoMiss={actions.some(a => a.type === 'three' && !a.made)} label="3-POINT" made={shots.three.made} attempt={shots.three.attempt} onMake={() => recordShot('three', true)} onMiss={() => recordShot('three', false)} onUndoMake={() => undoType('three', true)} onUndoMiss={() => undoType('three', false)} />
                </div>
                <div className="sf-counter-wrap sf-free-throw">
                  <StatCounter canUndoMake={actions.some(a => a.type === 'free' && a.made)} canUndoMiss={actions.some(a => a.type === 'free' && !a.made)} label="FREE THROW" made={shots.free.made} attempt={shots.free.attempt} onMake={() => recordShot('free', true)} onMiss={() => recordShot('free', false)} onUndoMake={() => undoType('free', true)} onUndoMiss={() => undoType('free', false)} />
                </div>
              </div>
              <div className="sf-demo-footer">
                <button className="sf-undo" type="button" onClick={undoLast} disabled={!actions.length}><Undo2 size={14} /> Undo last tap</button>
                <span className="sf-privacy"><CircleHelp size={13} /> Sample data only. Not a live game.</span>
                <span className={`sf-notice ${notice ? 'is-visible' : ''}`} role="status">{notice}</span>
              </div>
            </section>
          </div>
          <div className="sf-stage-bottom">
            <span>MADE FOR THE PARENTS IN THE STANDS</span>
            <ChevronDown size={15} />
            <span>Simple to start. Easy to keep.</span>
          </div>
        </section>

        <section className="sf-proof" aria-label="What you get">
          <div className="sf-proof-inner">
            <div className="sf-proof-lead"><span className="sf-section-mark">01</span><strong>One player.<br />A season of progress.</strong></div>
            <div className="sf-proof-item"><span className="sf-proof-icon">01</span><div><strong>Track the game</strong><span>Shots, rebounds, assists and more.</span></div></div>
            <div className="sf-proof-item"><span className="sf-proof-icon">02</span><div><strong>See the season</strong><span>Game-by-game stats, in one place.</span></div></div>
            <div className="sf-proof-end"><Link href="/sign-up" onClick={() => { trackSignupCtaClick("home_proof"); clearPendingCheckoutIntent(); }}>Keep their season <ArrowRight size={15} /></Link></div>
          </div>
        </section>
      </main>

      <footer className="sf-footer">
        <span className="sf-footer-brand">StecStats <i /> Basketball, kept close. <i /> © Stecco LLC</span>
        <GooglePlayTrademark />
        <nav aria-label="Legal">
          <Link href="/privacy">Privacy Policy</Link>
          <Link href="/terms">Terms of Service</Link>
          <Link href="/account-deletion">Account Deletion</Link>
        </nav>
        <Link href="/basketball-stats-template">Free stats templates</Link>
      </footer>
    </div>
  );
}
