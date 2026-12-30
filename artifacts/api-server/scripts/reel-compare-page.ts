export interface ComparedReel {
  name: string; width: number; height: number; seconds: number; sizeMb: number; mbps: number; total: number; clipFrames: number[];
}

/** A private page that plays today's reel and the 1080p one in step, one over the other. */
export function reelComparePage(reels: ComparedReel[]): string {
  const now = reels.find((r) => r.name === "standard")!;
  const sharp = reels.find((r) => r.name === "sharp-1080")!;
  // Clips can differ by a frame between the two, so each clip is lined up on its own start.
  const startsOf = (r: ComparedReel) => {
    let at = 0;
    return r.clipFrames.map((frames) => { const start = at; at += frames; return Math.round((start / 30) * 1000) / 1000; });
  };
  const card = (title: string, r: ComparedReel) => `<div><b>${title}</b><span>${Math.round(r.sizeMb)} MB</span><a href="${r.name}.mp4">Watch alone</a></div>`;
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Reel test: 720p and 1080p</title><style>
:root{color-scheme:dark}*{box-sizing:border-box}body{margin:0;background:#0f1115;color:#f3f4f6;font:16px/1.45 system-ui,sans-serif}main{max-width:1280px;margin:auto;padding:16px}
h1{font-size:22px;margin:0 0 4px}p{margin:0 0 12px;color:#b6bcc8}
#stage{position:relative;aspect-ratio:16/9;background:#000;overflow:hidden;border-radius:10px;touch-action:pan-y}
#stage video{position:absolute;inset:0;width:100%;height:100%;object-fit:contain;transform-origin:var(--x,50%) var(--y,45%);transform:scale(var(--z,1))}
#b{clip-path:inset(0 0 0 var(--cut,50%))}
#line{position:absolute;top:0;bottom:0;left:var(--cut,50%);width:3px;margin-left:-1px;background:#ff7a1a;pointer-events:none}
.tag{position:absolute;top:10px;padding:3px 9px;border-radius:6px;background:#000b;font-weight:700;pointer-events:none}#ta{left:10px}#tb{right:10px}
#wait{position:absolute;inset:auto 0 12px;text-align:center;font-weight:600;text-shadow:0 1px 4px #000}
input[type=range]{width:100%;height:36px;accent-color:#ff7a1a;margin:6px 0}
.row{display:flex;flex-wrap:wrap;gap:8px;margin:4px 0 14px}button{min-height:44px;padding:0 16px;border:1px solid #3b4252;border-radius:8px;background:#1b1f28;color:inherit;font:inherit;font-weight:600}button[aria-pressed=true]{background:#ff7a1a;border-color:#ff7a1a;color:#111}
.cards{display:grid;grid-template-columns:1fr 1fr;gap:10px}.cards div{display:grid;gap:4px;padding:12px;border:1px solid #2b303c;border-radius:10px}.cards a{color:#ff9a4d;padding:6px 0}
</style></head><body><main>
<h1>Same reel, today's 720p and the 1080p test</h1><p>Drag the slider across the picture. Both play in step. Only your account can open this page.</p>
<div id="stage"><video id="a" src="${now.name}.mp4" playsinline preload="auto"></video><video id="b" src="${sharp.name}.mp4" playsinline muted preload="auto"></video><i id="line"></i><span class="tag" id="ta">Today, 720p</span><span class="tag" id="tb">Test, 1080p</span><span id="wait" hidden>Loading both videos...</span></div>
<input id="cut" type="range" min="0" max="100" value="50" aria-label="Where the picture changes from 720p to 1080p">
<div class="row"><button id="play">Play</button><button id="prev">Previous clip</button><button id="next">Next clip</button><button id="zoom" aria-pressed="false">Zoom in 2x</button><button data-cut="100">All 720p</button><button data-cut="50">Half and half</button><button data-cut="0">All 1080p</button></div>
<div class="cards">${card("Today, 720p", now)}${card("Test, 1080p", sharp)}</div>
</main><script>
const $=s=>document.querySelector(s),a=$('#a'),b=$('#b'),stage=$('#stage'),starts=${JSON.stringify(startsOf(now))},sharp=${JSON.stringify(startsOf(sharp))};let want=false;
const cut=v=>{stage.style.setProperty('--cut',v+'%');$('#cut').value=v;$('#ta').hidden=v<12;$('#tb').hidden=v>88};
$('#cut').oninput=e=>cut(+e.target.value);document.querySelectorAll('[data-cut]').forEach(x=>x.onclick=()=>cut(+x.dataset.cut));
const match=t=>{let i=starts.length-1;while(i>0&&starts[i]>t)i--;return Math.min(sharp[i]+t-starts[i],(sharp[i+1]??1e9)-.04)};
const settle=()=>{b.currentTime=match(a.currentTime)};a.onseeked=()=>{if(!want)settle()};
const ready=()=>a.readyState>2&&b.readyState>2&&!a.seeking&&!b.seeking;
const tick=()=>{const ok=ready();$('#wait').hidden=ok||!want;if(want&&ok){const off=match(a.currentTime)-b.currentTime;b.playbackRate=Math.abs(off)<.015?1:1+Math.max(-.2,Math.min(.2,off));if(Math.abs(off)>.3)settle();else if(a.paused){a.play().catch(()=>{want=false});b.play().catch(()=>{})}}else if(!a.paused){a.pause();b.pause();if(!want)settle()}$('#play').textContent=want?'Pause':'Play'};
setInterval(tick,100);
const go=t=>{t+=.05;a.currentTime=t;b.currentTime=match(t)};
$('#play').onclick=()=>{want=!want;if(want){a.play().catch(()=>{});b.play().catch(()=>{})}tick()};
a.onended=()=>{want=false};
$('#next').onclick=()=>go(starts.find(s=>s>a.currentTime+.3)??0);$('#prev').onclick=()=>go([...starts].reverse().find(s=>s<a.currentTime-1.5)??0);
$('#zoom').onclick=e=>{const on=e.target.getAttribute('aria-pressed')!=='true';e.target.setAttribute('aria-pressed',on);stage.style.setProperty('--z',on?2:1)};
stage.onclick=e=>{const r=stage.getBoundingClientRect();stage.style.setProperty('--x',(e.clientX-r.left)/r.width*100+'%');stage.style.setProperty('--y',(e.clientY-r.top)/r.height*100+'%')};
</script></body></html>`;
}
