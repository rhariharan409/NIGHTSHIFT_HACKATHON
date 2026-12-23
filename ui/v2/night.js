// Night Session (the 6-hour run, all 9 events live) and Audit Logs (every
// session, downloadable). Talks to /api/night/* in night-api.mjs.
const NIGHT = { timer: null, offset: 0, stamp: null, timelineStamp: null };
const H = { 'Content-Type': 'application/json', 'X-Nightshift': '1' };
const esc = (s) => escapeHtml(s == null ? '' : String(s));

function stopNightTimer() { if (NIGHT.timer) { clearInterval(NIGHT.timer); NIGHT.timer = null; } }
window.addEventListener('hashchange', () => { if (!location.hash.startsWith('#/night')) stopNightTimer(); });

function ago(ts) {
  if (!ts) return '-';
  const s = Math.max(0, Math.round((Date.now() - Date.parse(ts)) / 1000));
  return s < 60 ? `${s}s ago` : s < 3600 ? `${Math.round(s / 60)}m ago` : `${(s / 3600).toFixed(1)}h ago`;
}
function hm(min) { if (min == null || Number.isNaN(min)) return '-'; const m = Math.max(0, Math.round(min)); return `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, '0')}m`; }

function sessionState(st) {
  const anyRunning = st.events.some((e) => e.running);
  const allFinished = Object.values(st.desks).every((d) => d.finished);
  if (!st.meta) return { label: 'No session yet', cls: '' };
  if (allFinished) return { label: 'Finished', cls: 'badge-ok' };
  if (anyRunning) return { label: 'Running', cls: 'badge-run' };
  return { label: 'Interrupted - press Resume', cls: 'badge-fail' };
}

async function renderNight() {
  stopNightTimer();
  NIGHT.offset = 0; NIGHT.timelineStamp = null;
  const page = document.getElementById('page');
  page.innerHTML = `
    <div style="margin-bottom: 24px;">
      <div class="eyebrow">Night Session</div>
      <h1 style="font-size: 2rem; font-weight: 700; margin-bottom: 8px;">Six-hour night shift</h1>
      <p style="color: var(--muted);">All 10 events run together: four Omega + Tirion desks (one of them fixes the real SonarQube issues on main) and the six-source shift. Every action is written to a hash-chained audit log.</p>
    </div>

    <div class="panel">
      <div style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:12px;">
        <div>
          <div style="font-size:1.1rem; font-weight:600;">Session <span id="nsStamp" class="mono">-</span> <span id="nsState" class="badge"><span class="badge-dot"></span><span>-</span></span></div>
          <div id="nsClock" style="color: var(--muted); margin-top: 4px;">-</div>
        </div>
        <div class="ns-controls">
          <label style="color:var(--muted)">Minutes <input id="nsMinutes" type="number" min="1" max="720" value="360" class="ns-input" style="width:80px"></label>
          <button class="btn btn-primary" onclick="nightAction('start')">Start</button>
          <button class="btn ns-btn-danger" onclick="nightAction('pull-plug')">Pull the plug</button>
          <button class="btn btn-primary" onclick="nightAction('resume')">Resume</button>
          <button class="btn btn-secondary" onclick="nightAction('stop')">Stop</button>
        </div>
      </div>
      <pre id="nsActionOut" class="output" style="display:none; margin-top:14px; max-height:200px;"></pre>
    </div>

    <div class="ns-grid" id="nsGrid"></div>

    <div class="ns-two">
      <div class="panel">
        <h3 style="font-size:1.05rem; margin-bottom:10px;">Supervisor</h3>
        <div id="nsSup" style="color:var(--muted)">-</div>
      </div>
      <div class="panel">
        <h3 style="font-size:1.05rem; margin-bottom:10px;">Gemini key pool</h3>
        <div id="nsKeys" style="color:var(--muted); margin-bottom:10px;">-</div>
        <div style="display:flex; gap:8px;">
          <input id="nsKey" type="password" autocomplete="off" placeholder="Paste a spare key (from another Google Cloud project)" class="ns-input" style="flex:1">
          <button class="btn btn-secondary" onclick="addKey()">Add to pool</button>
        </div>
        <div style="color:var(--muted); font-size:0.8rem; margin-top:8px;">When a key runs out of quota, the supervisor tests the next pool key and switches to it by itself. Keys are stored only in %USERPROFILE%\\.nightshift and never logged.</div>
      </div>
    </div>

    <div class="panel">
      <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:10px;">
        <h3 style="font-size:1.05rem;">Live audit timeline</h3>
        <label style="color:var(--muted); font-size:0.85rem;"><input type="checkbox" id="nsFollow" checked> follow</label>
      </div>
      <pre id="nsTimeline" class="output ns-timeline">Loading...</pre>
    </div>

    <div class="panel">
      <h3 style="font-size:1.05rem; margin-bottom:10px;">Download the audit log</h3>
      <div id="nsDownloads"></div>
      <div id="nsPull" style="margin-top:10px; color:var(--muted); font-size:0.85rem;"></div>
    </div>`;
  await refreshNight();
  NIGHT.timer = setInterval(refreshNight, 3000);
}

function eventCard(e) {
  const state = e.finished ? ['Finished', 'badge-ok'] : e.running ? (e.in_progress ? ['Working', 'badge-run'] : ['Waiting for next item', 'badge-run']) : (e.records ? ['Stopped', 'badge-fail'] : ['Not started', '']);
  return `
    <div class="ns-card">
      <div style="display:flex; justify-content:space-between; gap:8px; align-items:flex-start;">
        <div>
          <div class="ns-kind">${e.kind === 'desk' ? 'Desk' : 'Six-events source'}</div>
          <div class="ns-title">${esc(e.title)}</div>
        </div>
        <span class="badge ${state[1]}"><span class="badge-dot"></span>${state[0]}</span>
      </div>
      <div class="ns-stats">
        <div><span>Done</span><b>${e.done}</b></div>
        <div><span>Omega</span><b>${e.omega_calls}</b></div>
        <div><span>Tirion</span><b>${e.tirion_results}</b></div>
        <div><span>Records</span><b>${e.records}</b></div>
      </div>
      <div class="ns-foot">
        ${e.in_progress ? `<span>now: <span class="mono">${esc(e.in_progress)}</span></span>` : ''}
        <span>last: <span class="mono">${esc(e.last_event || '-')}</span> ${ago(e.last_ts)}</span>
        ${e.resumed ? `<span class="badge badge-ok">resumed ${e.resumed}x</span>` : ''}
        ${e.records ? `<span class="badge ${e.chain ? 'badge-ok' : 'badge-fail'}">chain ${e.chain ? 'intact' : 'BROKEN'}</span>` : ''}
      </div>
    </div>`;
}

async function refreshNight() {
  let st;
  try { st = await (await fetch('/api/night/status')).json(); } catch { return; }
  if (!document.getElementById('nsGrid')) { stopNightTimer(); return; }
  NIGHT.stamp = st.stamp;
  document.getElementById('nsStamp').textContent = st.stamp || '-';
  const s = sessionState(st);
  const badge = document.getElementById('nsState');
  badge.className = 'badge ' + s.cls; badge.lastElementChild.textContent = s.label;
  if (st.meta?.startedAt) {
    const el = (Date.now() - Date.parse(st.meta.startedAt)) / 60000;
    document.getElementById('nsClock').textContent = `${st.meta.minutes}-minute window · started ${new Date(st.meta.startedAt).toLocaleString()} · elapsed ${hm(el)} · remaining ${hm(st.meta.minutes - el)}`;
  }
  document.getElementById('nsGrid').innerHTML = st.events.map(eventCard).join('');

  const sup = st.supervisor;
  document.getElementById('nsSup').innerHTML = `
    <div style="margin-bottom:8px;"><span class="badge ${sup.running ? 'badge-ok' : 'badge-fail'}"><span class="badge-dot"></span>${sup.running ? 'running' : 'not running'}</span>
      <span style="margin-left:8px;">${sup.records} audit records${st.health ? ` · health ${ago(st.health.updated)}` : ''}</span></div>
    ${sup.recent.length ? `<table class="table"><tbody>${sup.recent.slice().reverse().map((r) => `<tr><td class="mono" style="white-space:nowrap">${esc(r.ts.slice(11, 19))}</td><td class="mono">${esc(r.event)}</td><td style="color:var(--muted); font-size:0.8rem">${esc(r.data?.desk || r.data?.key || r.data?.reason || r.data?.note || '')}</td></tr>`).join('')}</tbody></table>` : 'No supervisor events yet.'}`;

  if (st.health?.keys) {
    const k = st.health.keys;
    document.getElementById('nsKeys').innerHTML = `Current: <b>${esc(k.current)}</b> · pool: <b>${k.pool_size}</b> spare key(s) · used up today: <b>${k.exhausted_today}</b>`;
  } else {
    try { const k = await (await fetch('/api/night/keys')).json(); document.getElementById('nsKeys').innerHTML = `Pool: <b>${k.pool_size}</b> spare key(s)${k.fingerprints.length ? ` (${k.fingerprints.map(esc).join(', ')})` : ''}`; } catch {}
  }

  const q = st.stamp ? `stamp=${encodeURIComponent(st.stamp)}` : '';
  const desks = ['issue-triage-desk', 'overnight-incident-watcher', 'docs-drift-fixer', 'sonar-fix-desk', 'six-events'];
  document.getElementById('nsDownloads').innerHTML = st.stamp ? `
    <a class="btn btn-primary" href="/api/night/download?${q}&file=zip">Download full audit package (.zip, verified)</a>
    <span style="color:var(--muted); margin-left:10px; font-size:0.85rem;">Every audit log + timeline + summary + VERIFY.txt + SHA-256 manifest. Works while the session runs, too.</span>
    <div style="margin-top:12px; display:flex; flex-wrap:wrap; gap:8px;">
      <a class="btn btn-secondary" href="/api/night/download?${q}&file=timeline">timeline.log</a>
      <a class="btn btn-secondary" href="/api/night/download?${q}&file=summary">SUMMARY.md</a>
      ${desks.map((d) => `<a class="btn btn-secondary" href="/api/night/download?${q}&file=${d}">${d}/audit.jsonl</a>`).join('')}
      <a class="btn btn-secondary" href="/api/night/download?${q}&file=supervisor">supervisor/audit.jsonl</a>
    </div>` : 'Start a session first.';
  document.getElementById('nsPull').innerHTML = st.pull_plug.length ? `Pull-the-plug tests in this session: ${st.pull_plug.map(esc).join(' · ')}` : '';

  // Timeline: fetch only what is new.
  if (NIGHT.timelineStamp !== st.stamp) { NIGHT.offset = 0; NIGHT.timelineStamp = st.stamp; document.getElementById('nsTimeline').innerHTML = ''; }
  try {
    const t = await (await fetch(`/api/night/timeline?${q}&offset=${NIGHT.offset}`)).json();
    NIGHT.offset = t.offset;
    if (t.text) {
      const pre = document.getElementById('nsTimeline');
      pre.insertAdjacentHTML('beforeend', t.text.split('\n').filter(Boolean).map((l) => {
        const cls = /failed|gave_up|crashed|error|BROKEN|pool_empty|crash_loop/.test(l) ? 'tl-bad' : /resumed|RESUMED|repaired|auto_restarted|key\.rotated|PLUG/.test(l) ? 'tl-resume' : /verified=true|fix_merged|omega\.result|tirion\.result|checkpoint|INTACT|finish/.test(l) ? 'tl-ok' : /heartbeat/.test(l) ? 'tl-dim' : /^#/.test(l) ? 'tl-head' : '';
        return `<span class="${cls}">${esc(l)}</span>`;
      }).join('\n') + '\n');
      if (document.getElementById('nsFollow').checked) pre.scrollTop = pre.scrollHeight;
    } else if (!document.getElementById('nsTimeline').textContent) document.getElementById('nsTimeline').textContent = 'No timeline yet.';
  } catch {}
}

async function nightAction(action) {
  const words = { start: 'Start a new session', 'pull-plug': 'PULL THE PLUG: kill every desk, the collector and the supervisor at once, with no clean shutdown', resume: 'Resume the session from where each desk stopped', stop: 'Stop the session (desks are asked to finish their item first)' };
  if (!confirm(words[action] + '?')) return;
  const out = document.getElementById('nsActionOut');
  out.style.display = 'block'; out.textContent = `${action}: working...`;
  try {
    const r = await fetch('/api/night/action', { method: 'POST', headers: H, body: JSON.stringify({ action, minutes: Number(document.getElementById('nsMinutes').value) }) });
    const d = await r.json();
    out.textContent = d.error ? `${action}: ${d.error}` : (d.output || `${action}: done (exit ${d.code})`);
  } catch (e) { out.textContent = `${action}: ${e.message}`; }
  NIGHT.offset = 0; NIGHT.timelineStamp = null;
  void refreshNight();
}

async function addKey() {
  const input = document.getElementById('nsKey');
  const key = input.value.trim(); input.value = '';
  if (!key) return;
  try {
    const d = await (await fetch('/api/night/keys', { method: 'POST', headers: H, body: JSON.stringify({ key }) })).json();
    alert(d.error ? d.error : d.added ? `Added to the pool (fingerprint ${d.fingerprint}). Pool size: ${d.pool_size}.` : d.note);
  } catch (e) { alert(e.message); }
  void refreshNight();
}

async function renderArchive() {
  stopNightTimer();
  const page = document.getElementById('page');
  page.innerHTML = `<div style="margin-bottom:24px;"><div class="eyebrow">Audit Logs</div>
    <h1 style="font-size:2rem; font-weight:700; margin-bottom:8px;">Stored audit logs</h1>
    <p style="color:var(--muted);">Every session is kept in E:\\Nightshift_hackathon\\audit-logs. Download the verified package for the portal.</p></div>
    <div class="panel" id="arch">Loading...</div>`;
  const list = await (await fetch('/api/night/sessions')).json();
  document.getElementById('arch').innerHTML = list.length ? `<table class="table"><thead><tr><th>Session</th><th>Window</th><th>Started</th><th>Audit records</th><th>Status</th><th>Download</th></tr></thead><tbody>${list.map((s) => `
    <tr><td class="mono">${esc(s.stamp)}${s.current ? ' <span class="badge">current</span>' : ''}</td>
      <td>${s.minutes ? s.minutes + ' min' : '-'}</td><td>${s.started ? new Date(s.started).toLocaleString() : '-'}</td><td>${s.records}</td>
      <td>${s.finished ? '<span class="badge badge-ok">finished</span>' : '<span class="badge badge-run">open</span>'}${s.pulled ? ' <span class="badge badge-fail">plug pulled</span>' : ''}</td>
      <td style="white-space:nowrap"><a href="/api/night/download?stamp=${encodeURIComponent(s.stamp)}&file=zip">zip</a> · <a href="/api/night/download?stamp=${encodeURIComponent(s.stamp)}&file=timeline">timeline</a> · <a href="/api/night/download?stamp=${encodeURIComponent(s.stamp)}&file=summary">summary</a></td></tr>`).join('')}</tbody></table>` : 'No sessions yet.';
}

// ---------------- Omega & Tirion usage ----------------
async function renderTools() {
  stopNightTimer();
  const page = document.getElementById('page');
  page.innerHTML = `<div style="margin-bottom:24px;"><div class="eyebrow">Omega &amp; Tirion</div>
    <h1 style="font-size:2rem; font-weight:700; margin-bottom:8px;">How the two tools are used</h1>
    <p style="color:var(--muted);">Omega plans and judges; Tirion does the hands-on work in a sandbox repo and reports back with a recorded session. Numbers come from the hash-chained audit logs and from Tirion's own session records.</p></div>
    <div id="tu">Building the report (asks Tirion about each session, up to a minute the first time)...</div>`;
  await drawTools(false);
  NIGHT.timer = setInterval(() => drawTools(false), 120000);
}

async function drawTools(refresh) {
  let r;
  try { r = await (await fetch('/api/night/tools' + (refresh ? '?refresh=1' : ''))).json(); } catch (e) { return; }
  const el = document.getElementById('tu'); if (!el) { stopNightTimer(); return; }
  if (r.error) { el.innerHTML = `<div class="panel">${esc(r.error)}</div>`; return; }
  const T = r.totals, q = `stamp=${encodeURIComponent(r.stamp)}`;
  const box = (label, value, sub) => `<div class="stat-box"><div class="stat-label">${label}</div><div class="stat-value">${value}</div>${sub ? `<div style="color:var(--muted); font-size:0.8rem; margin-top:4px;">${sub}</div>` : ''}</div>`;
  const desks = ['issue-triage-desk', 'overnight-incident-watcher', 'docs-drift-fixer', 'sonar-fix-desk', 'six-events'];
  const kv = (o) => Object.entries(o || {}).map(([k, v]) => `${esc(k)} <b>${v}</b>`).join(' · ') || '-';
  el.innerHTML = `
    <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:12px;">
      <div style="color:var(--muted)">Session <span class="mono">${esc(r.stamp)}</span> · updated ${ago(r.generated)}</div>
      <div><button class="btn btn-secondary" onclick="drawTools(true)">Refresh now</button>
      <a class="btn btn-secondary" href="/api/night/download?${q}&file=tools">TOOL-USAGE.md</a>
      <a class="btn btn-secondary" href="/api/night/download?${q}&file=morning">MORNING-REPORT.md</a></div>
    </div>
    <div class="stat-row">
      ${box('Omega answers', T.omega_calls, `${T.omega_live} live model calls · ${T.omega_reused} reused after restart · ${T.omega_gave_up} gave up`)}
      ${box('Omega roles', T.omega_roles.length, esc(T.omega_roles.join(', ')))}
      ${box('Tirion sessions', T.tirion_sessions, `${T.tirion_completed} completed${T.tirion_cut_off ? ` · ${T.tirion_cut_off} cut by pull-plug, redone` : ''}`)}
      ${box('Tirion verified', T.tirion_verification_passed, 'sessions where Tirion ran the tests and repro itself and they passed')}
    </div>
    <div class="stat-row">
      ${box('Tirion events', T.tirion_events, `${T.tirion_tool_calls} tool calls · ${T.tirion_model_steps} model steps`)}
      ${box('Independently verified', T.verified_fixes, 'fixes/doc updates re-checked by pristine repro + full tests or the doc checker')}
      ${box('Commits on review branches', T.commits, `${T.docs_merged} docs merged · ${T.approvals_queued} waiting for approval`)}
      ${box('Tirion cost', '$' + Number(T.tirion_cost_usd).toFixed(4), 'estimated by Tirion, all calls priced')}
    </div>
    <div class="panel"><b>Tirion's own session audit</b> (runaway polling, repeated work, unsettled effects): ${esc(r.tirion.session_audit_line || '-')}</div>
    <div class="panel"><h3 style="font-size:1.05rem; margin-bottom:10px;">Per desk</h3>
      <table class="table"><thead><tr><th>Desk / events</th><th>Omega roles</th><th>Omega models</th><th>Tirion</th><th>Verified</th></tr></thead><tbody>
      ${desks.map((d) => { const o = r.omega[d], t = r.tirion.by_desk[d]; return `<tr><td>${esc(d)}</td><td style="font-size:0.85rem">${kv(o.by_role)}</td><td style="font-size:0.85rem">${kv(o.by_model)}${o.avg_ms ? `<div style="color:var(--muted)">avg ${o.avg_ms} ms</div>` : ''}</td>
        <td style="font-size:0.85rem">${t.results} session(s) · ${t.tool_calls} tool calls · ${t.model_steps} steps${d === 'six-events' ? ` · ${t.reviews_reused} saved reviews reused` : ''}${t.failed_attempts ? ` · ${t.failed_attempts} failed attempts (fell back to next model)` : ''}</td><td>${t.verified_fixes}</td></tr>`; }).join('')}
      </tbody></table></div>
    <div class="panel"><h3 style="font-size:1.05rem; margin-bottom:10px;">Every Tirion session (click to open its recorded transcript)</h3>
      <table class="table"><thead><tr><th>Session</th><th>Desk</th><th>Branch</th><th>Status</th><th>Verification</th><th>Events</th><th>Cost</th><th>Task</th></tr></thead><tbody>
      ${r.tirion.sessions.map((s) => `<tr><td class="mono"><a href="/api/night/tirion-session?${q}&id=${encodeURIComponent(s.id)}" target="_blank" rel="noopener">${esc(s.id)}</a></td><td>${esc(s.desk)}</td><td class="mono" style="font-size:0.8rem">${esc(s.branch || '-')}</td>
        <td>${/pull-plug/.test(s.status) ? `<span class="badge badge-fail">${esc(s.status)}</span>` : s.status === 'completed' ? '<span class="badge badge-ok">completed</span>' : esc(s.status)}</td>
        <td>${s.verification === 'passed' ? '<span class="badge badge-ok">passed</span>' : esc(s.verification === 'not_started' ? 'read-only draft' : (s.verification || '-'))}</td><td>${s.events ?? '-'}</td><td class="mono" style="font-size:0.8rem">${esc((s.cost || '-').replace(' (estimate)', ''))}</td>
        <td style="font-size:0.8rem; color:var(--muted)">${esc(s.task)}</td></tr>`).join('')}
      </tbody></table></div>`;
}

// Live page for one of the 9 events (sidebar Desks and Scenarios): the same
// data as the Night Session page, for this event only, refreshed every 3 s.
const LIVE = { timer: null, id: null };
const LIVE_SOURCES = ['alerts', 'drift', 'prs', 'techdebt', 'deps', 'flaky'];
const LIVE_LABEL = { 'issue-triage-desk': 'TRIAGE', 'overnight-incident-watcher': 'INCIDENT', 'docs-drift-fixer': 'DOCS', 'sonar-fix-desk': 'SONAR' };
function isLiveEvent(id) { return id in LIVE_LABEL || LIVE_SOURCES.includes(id); }
function stopLiveTimer() { if (LIVE.timer) { clearInterval(LIVE.timer); LIVE.timer = null; } }
window.addEventListener('hashchange', () => { if (location.hash !== '#/s/' + LIVE.id) stopLiveTimer(); });

async function renderLiveEvent(id) {
  stopLiveTimer();
  LIVE.id = id;
  document.getElementById('page').innerHTML = `
    <div style="margin-bottom: 24px;">
      <div class="eyebrow">${LIVE_SOURCES.includes(id) ? 'Six-source shift' : 'Desk'} · live from the six-hour run</div>
      <h1 style="font-size: 2rem; font-weight: 700; margin-bottom: 8px;" id="lvTitle">${esc(id)}</h1>
      <p style="color: var(--muted);">Live view of this event in the current night session. Controls (start, pull the plug, resume) are on the <a href="#/night">Night Session</a> page.</p>
    </div>
    <div class="ns-grid" id="lvCards"></div>
    <div class="panel"><h3 style="font-size:1.05rem; margin-bottom:10px;">Audit timeline for this event (latest 60 records)</h3>
      <pre id="lvTimeline" class="output" style="max-height:520px; overflow:auto;">loading...</pre></div>
    <div class="panel"><h3 style="font-size:1.05rem; margin-bottom:10px;">Run it once on its own (separate from the night)</h3>
      <p style="color:var(--muted)">The original one-off dry-run page is still here: <a href="#" id="lvOneOff">open the one-off run</a>.</p></div>`;
  document.getElementById('lvOneOff').onclick = (e) => { e.preventDefault(); stopLiveTimer(); LIVE.id = null; void renderScenario(id); };
  await refreshLive(id);
  LIVE.timer = setInterval(() => { void refreshLive(id); }, 3000);
}

async function refreshLive(id) {
  if (LIVE.id !== id) return;
  try {
    const st = await (await fetch('/api/night/status')).json();
    const ev = st.events.find((e) => e.id === id);
    const desk = ev ? st.desks[ev.desk] : null;
    if (ev) document.getElementById('lvTitle').textContent = ev.title;
    const state = !st.meta ? 'No session yet' : desk?.finished ? 'Finished' : desk?.running ? 'Running' : 'Not running (interrupted?)';
    const cards = [
      ['Session', st.stamp || '-'], ['State', state], ['Audit records', ev?.records ?? 0],
      ['Items done', ev?.done ?? '-'], ['Working on', ev?.in_progress || '-'],
      ['Omega answers', ev?.omega_calls ?? '-'], ['Tirion results', ev?.tirion_results ?? '-'],
      ['Resumed after pull-plug', ev?.resumed ?? 0], ['Audit chain', desk ? (desk.chain_intact ? 'intact' : 'BROKEN') : '-'],
      ['Last event', ev?.last_event ? `${ev.last_event} (${ago(ev.last_ts)})` : '-'],
    ];
    document.getElementById('lvCards').innerHTML = cards.map(([k, v]) => `<div class="ns-card"><div class="eyebrow">${esc(k)}</div><div style="font-size:1.25rem; font-weight:600; margin-top:6px;">${esc(v)}</div></div>`).join('');
    const t = await (await fetch('/api/night/timeline?offset=0')).json();
    const lines = String(t.text || '').split('\n').filter((l) => LIVE_SOURCES.includes(id) ? l.includes('SIX-EVT') && (l.includes(`[${id}]`) || l.includes(`omega:${id}`)) : l.includes(`  ${LIVE_LABEL[id]} `));
    const pre = document.getElementById('lvTimeline');
    pre.textContent = lines.length ? lines.slice(-60).join('\n') : 'No records for this event in the current session yet.';
    pre.scrollTop = pre.scrollHeight;
  } catch (e) { document.getElementById('lvTimeline').textContent = 'Could not reach the UI server: ' + e.message; }
}
