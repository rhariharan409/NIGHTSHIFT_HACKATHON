let scenarios = [];
const runHistories = {}; // scenarioId -> array of run records
let currentScenarioId = null;
let cachedTechDebtResult = null;

function escapeHtml(str) {
  if (!str) return '';
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;');
}

async function init() {
  try {
    const res = await fetch('/api/scenarios');
    scenarios = await res.json();
    buildNav();
    window.addEventListener('hashchange', router);
    router();
  } catch (err) {
    document.getElementById('page').innerHTML = `<div class="panel"><p style="color:var(--danger)">Failed to load scenarios: ${escapeHtml(err.message)}</p></div>`;
  }
}

function buildNav() {
  const nav = document.getElementById('nav');
  const scenns = scenarios.slice(0, 6);
  const desks = scenarios.slice(6);

  let html = `<a href="#/" class="nav-link" data-route="/">Overview</a>`;
  html += `<div class="nav-group-label">Six-hour run</div>`;
  html += `<a href="#/night" class="nav-link" data-route="/night">Night Session (all 9)</a>`;
  html += `<a href="#/tools" class="nav-link" data-route="/tools">Omega &amp; Tirion usage</a>`;
  html += `<a href="#/archive" class="nav-link" data-route="/archive">Audit Logs</a>`;
  
  html += `<div class="nav-group-label">Scenarios</div>`;
  for (const s of scenns) {
    html += `<a href="#/s/${escapeHtml(s.id)}" class="nav-link" data-route="/s/${escapeHtml(s.id)}">${escapeHtml(s.title)}</a>`;
  }

  if (desks.length > 0) {
    html += `<div class="nav-group-label">Desks</div>`;
    for (const d of desks) {
      html += `<a href="#/s/${escapeHtml(d.id)}" class="nav-link" data-route="/s/${escapeHtml(d.id)}">${escapeHtml(d.title)}</a>`;
    }
  }

  nav.innerHTML = html;
}

function updateActiveNav(hash) {
  document.querySelectorAll('.nav-link').forEach(link => {
    const route = link.getAttribute('data-route');
    if (hash === route || (hash === '' && route === '/')) {
      link.classList.add('active');
    } else {
      link.classList.remove('active');
    }
  });
}

function router() {
  const hash = window.location.hash.slice(1) || '/';
  updateActiveNav(hash);

  if (hash === '/' || hash === '') {
    renderOverview();
  } else if (hash === '/night') {
    renderNight();
  } else if (hash === '/tools') {
    renderTools();
  } else if (hash === '/archive') {
    renderArchive();
  } else if (hash.startsWith('/s/')) {
    const id = hash.slice(3);
    if (isLiveEvent(id)) void renderLiveEvent(id); else void renderScenario(id);
  } else {
    document.getElementById('page').innerHTML = `<div class="panel"><h2>Not Found</h2><p>Page not found.</p></div>`;
  }
}

function renderOverview() {
  const page = document.getElementById('page');
  let html = `
    <div style="margin-bottom: 32px;">
      <div class="eyebrow">Control Room</div>
      <h1 style="font-size: 2.25rem; font-weight: 700; margin-bottom: 8px;">Night Shift control room</h1>
      <p style="color: var(--muted); font-size: 1.05rem;">Overview of all active scenarios and operational desks.</p>
    </div>
    <a href="#/night" class="overview-row" style="border-color: var(--primary);">
      <div>
        <div class="overview-title">Night Session: all 9 events, six hours, audited</div>
        <div class="overview-desc">Start, pull the plug, resume, watch the live audit timeline, download the verified audit package.</div>
      </div>
      <div style="font-family: 'IBM Plex Mono', monospace; font-size: 0.85rem; color: var(--primary);">Open &rarr;</div>
    </a>
    <div class="nav-group-label" style="padding-left:0">Run one scenario on its own</div>
    <div style="display: flex; flex-direction: column; gap: 12px;">
  `;

  for (const s of scenarios) {
    html += `
      <a href="#/s/${escapeHtml(s.id)}" class="overview-row">
        <div>
          <div class="overview-title">${escapeHtml(s.title)}</div>
          <div class="overview-desc">${escapeHtml(s.description)}</div>
        </div>
        <div style="font-family: 'IBM Plex Mono', monospace; font-size: 0.85rem; color: var(--primary);">Open &rarr;</div>
      </a>
    `;
  }

  html += `</div>`;
  page.innerHTML = html;
}

async function renderScenario(id) {
  const s = scenarios.find(item => item.id === id);
  const page = document.getElementById('page');

  if (!s) {
    page.innerHTML = `<div class="panel"><h2>Scenario Not Found</h2><p>The scenario "${escapeHtml(id)}" does not exist.</p></div>`;
    return;
  }

  if (!runHistories[id]) {
    runHistories[id] = [];
  }

  currentScenarioId = id;
  const isTechDebt = (id === 'techdebt');

  page.innerHTML = `
    <div style="margin-bottom: 24px;">
      <div class="eyebrow">${escapeHtml(s.id)}</div>
      <h1 style="font-size: 2rem; font-weight: 700; margin-bottom: 8px;">${escapeHtml(s.title)}</h1>
      <p style="color: var(--muted); font-size: 1rem; margin-bottom: 16px;">${escapeHtml(s.description)}</p>
      
      <div style="display: flex; gap: 12px; align-items: center;">
        <button id="btnRunDry" class="btn btn-primary">Run (dry)</button>
        ${s.hasFix ? `<button id="btnApplyFix" class="btn btn-secondary">Apply fix</button>` : ''}
        <span id="runBadge" class="badge" style="display: none;"><span class="badge-dot"></span><span id="runBadgeText">Ready</span></span>
      </div>
    </div>

    <!-- Stat Row -->
    <div class="stat-row" id="statRow">
      <div class="stat-box">
        <div class="stat-label">Audit Events</div>
        <div class="stat-value" id="statEvents">-</div>
      </div>
      <div class="stat-box">
        <div class="stat-label">Success Rate</div>
        <div class="stat-value" id="statSuccessRate">-</div>
      </div>
      <div class="stat-box">
        <div class="stat-label">Avg Step Time</div>
        <div class="stat-value" id="statAvgTime">-</div>
      </div>
      <div class="stat-box">
        <div class="stat-label">Last Activity</div>
        <div class="stat-value" id="statLastActivity" style="font-size: 1.1rem; padding-top: 6px;">-</div>
      </div>
    </div>

    <!-- Tabs -->
    <div class="tabs">
      ${isTechDebt ? `<button class="tab-btn active" onclick="switchScenarioTab('findings')">Findings</button>` : ''}
      <button class="tab-btn ${!isTechDebt ? 'active' : ''}" onclick="switchScenarioTab('output')">Run Output</button>
      <button class="tab-btn" onclick="switchScenarioTab('report')">Report</button>
      <button class="tab-btn" onclick="switchScenarioTab('audit')">Audit Trail</button>
      <button class="tab-btn" onclick="switchScenarioTab('history')">Run History (${runHistories[id].length})</button>
    </div>

    <!-- Tab Contents -->
    ${isTechDebt ? `
    <div id="tabContentFindings" class="scenario-tab">
      <div class="panel">
        <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 12px;">
          <h3 style="font-size: 1.1rem; margin: 0;">Tech Debt Findings</h3>
          <div id="techdebtFilterContainer"></div>
        </div>
        <div id="techdebtSummary" style="margin-bottom: 12px; font-weight: 500; color: var(--muted);"></div>
        <div id="techdebtFindingsContainer">Scanning...</div>
      </div>
    </div>
    ` : ''}

    <div id="tabContentOutput" class="scenario-tab" ${isTechDebt ? 'style="display: none;"' : ''}>
      <div class="panel">
        <h3 style="margin-bottom: 12px; font-size: 1.1rem;">Live Output</h3>
        <pre id="runOutput" class="output">Click "Run (dry)" to execute this scenario.</pre>
      </div>
    </div>

    <div id="tabContentReport" class="scenario-tab" style="display: none;">
      <div class="panel">
        <h3 style="margin-bottom: 12px; font-size: 1.1rem;">Execution Report</h3>
        <div id="reportContainer" style="font-size: 0.95rem; line-height: 1.6;">Loading report...</div>
      </div>
    </div>

    <div id="tabContentAudit" class="scenario-tab" style="display: none;">
      <div class="panel">
        <h3 style="margin-bottom: 12px; font-size: 1.1rem;">Audit Events (Newest First)</h3>
        <div id="auditTableContainer">Loading audit events...</div>
      </div>
    </div>

    <div id="tabContentHistory" class="scenario-tab" style="display: none;">
      <div class="panel">
        <h3 style="margin-bottom: 12px; font-size: 1.1rem;">Recent Run History (Last 10)</h3>
        <div id="historyTableContainer">No runs recorded yet in this session.</div>
      </div>
    </div>
  `;

  document.getElementById('btnRunDry').addEventListener('click', () => executeRun(id, 'dry'));
  if (s.hasFix) {
    document.getElementById('btnApplyFix').addEventListener('click', () => {
      if (confirm('Are you sure you want to apply the fix?')) {
        void executeRun(id, 'apply');
      }
    });
  }

  if (isTechDebt) {
    void loadTechDebtFindings();
  }

  await loadScenarioData(id);
}

function switchScenarioTab(tabName) {
  document.querySelectorAll('.tab-btn').forEach(btn => btn.classList.remove('active'));
  document.querySelectorAll('.scenario-tab').forEach(tab => tab.style.display = 'none');

  const isTechDebt = currentScenarioId === 'techdebt';
  let btnIndex = 0;
  if (isTechDebt) {
    if (tabName === 'findings') btnIndex = 0;
    else if (tabName === 'output') btnIndex = 1;
    else if (tabName === 'report') btnIndex = 2;
    else if (tabName === 'audit') btnIndex = 3;
    else if (tabName === 'history') btnIndex = 4;
  } else {
    if (tabName === 'output') btnIndex = 0;
    else if (tabName === 'report') btnIndex = 1;
    else if (tabName === 'audit') btnIndex = 2;
    else if (tabName === 'history') btnIndex = 3;
  }

  const btns = document.querySelectorAll('.tabs .tab-btn');
  if (btns[btnIndex]) btns[btnIndex].classList.add('active');

  if (tabName === 'findings') {
    document.getElementById('tabContentFindings').style.display = 'block';
    void loadTechDebtFindings();
  } else if (tabName === 'output') {
    document.getElementById('tabContentOutput').style.display = 'block';
  } else if (tabName === 'report') {
    document.getElementById('tabContentReport').style.display = 'block';
  } else if (tabName === 'audit') {
    document.getElementById('tabContentAudit').style.display = 'block';
  } else if (tabName === 'history') {
    document.getElementById('tabContentHistory').style.display = 'block';
  }
}

async function loadTechDebtFindings() {
  const container = document.getElementById('techdebtFindingsContainer');
  const summaryDiv = document.getElementById('techdebtSummary');
  const filterContainer = document.getElementById('techdebtFilterContainer');
  if (!container) return;

  container.innerHTML = 'Scanning...';
  if (summaryDiv) summaryDiv.textContent = '';
  if (filterContainer) filterContainer.innerHTML = '';

  try {
    const res = await fetch('/api/techdebt/scan');
    if (!res.ok) {
      const errData = await res.json().catch(() => ({}));
      throw new Error(errData.error || 'Failed to scan tech debt');
    }
    const data = await res.json();
    cachedTechDebtResult = data;
    renderTechDebtFindingsView();
  } catch (err) {
    container.innerHTML = `<p style="color: var(--danger);">Failed to load tech debt findings: ${escapeHtml(err.message)}</p>`;
  }
}

function renderTechDebtFindingsView() {
  if (!cachedTechDebtResult) return;
  const container = document.getElementById('techdebtFindingsContainer');
  const summaryDiv = document.getElementById('techdebtSummary');
  const filterContainer = document.getElementById('techdebtFilterContainer');
  if (!container) return;

  const { scannedFiles, issues } = cachedTechDebtResult;
  const totalIssues = issues.length;
  const autoFixableCount = issues.filter(i => i.autoFixable).length;

  if (summaryDiv) {
    summaryDiv.textContent = `Files scanned: ${scannedFiles} | Total issues: ${totalIssues} | Auto-fixable: ${autoFixableCount}`;
  }

  const rules = Array.from(new Set(issues.map(i => i.rule))).sort((a, b) => a.localeCompare(b));
  const currentFilter = document.getElementById('techdebtRuleSelect')?.value || 'All';

  if (filterContainer) {
    filterContainer.innerHTML = `
      <label style="font-size: 0.85rem; color: var(--muted); margin-right: 6px;">Rule Filter:</label>
      <select id="techdebtRuleSelect" onchange="renderTechDebtFindingsView()" style="padding: 4px 8px; border-radius: 4px; border: 1px solid var(--border); background: var(--bg); color: var(--text); font-size: 0.85rem;">
        <option value="All" ${currentFilter === 'All' ? 'selected' : ''}>All</option>
        ${rules.map(r => `<option value="${escapeHtml(r)}" ${currentFilter === r ? 'selected' : ''}>${escapeHtml(r)}</option>`).join('')}
      </select>
    `;
  }

  const selectedRule = document.getElementById('techdebtRuleSelect')?.value || 'All';
  const filteredIssues = selectedRule === 'All' ? issues : issues.filter(i => i.rule === selectedRule);

  if (filteredIssues.length === 0) {
    container.innerHTML = `<p style="color: var(--muted);">No findings match the selected filter.</p>`;
    return;
  }

  let html = `
    <table class="table">
      <thead>
        <tr>
          <th class="mono">File</th>
          <th class="mono">Line</th>
          <th class="mono">Rule</th>
          <th class="mono">Severity</th>
          <th class="mono">Auto-fixable</th>
          <th class="mono">Message</th>
        </tr>
      </thead>
      <tbody>
  `;

  for (const issue of filteredIssues) {
    const file = escapeHtml(issue.file);
    const line = escapeHtml(issue.line);
    const rule = escapeHtml(issue.rule);
    const severity = escapeHtml(issue.severity);
    const autoFixable = issue.autoFixable ? 'Yes' : 'No';
    const message = escapeHtml(issue.message);

    html += `
      <tr>
        <td class="mono">${file}</td>
        <td class="mono">${line}</td>
        <td class="mono">${rule}</td>
        <td class="mono">${severity}</td>
        <td class="mono">${autoFixable}</td>
        <td>${message}</td>
      </tr>
    `;
  }

  html += `</tbody></table>`;
  container.innerHTML = html;
}

async function loadScenarioData(id) {
  renderHistory(id);
  await Promise.all([
    loadStatsAndAudit(id),
    loadReport(id)
  ]);
}

async function loadStatsAndAudit(id) {
  try {
    const res = await fetch('/api/audit/' + id);
    const events = await res.json();

    // Compute stats
    const totalEvents = events.length;
    let successCount = 0;
    let totalDuration = 0;
    let durationCount = 0;
    let latestTime = null;

    for (const ev of events) {
      const status = String(ev.status || (ev.error ? 'failed' : 'success')).toLowerCase();
      if (status === 'success' || status === 'ok' || status === 'completed') {
        successCount++;
      }
      if (typeof ev.durationMs === 'number') {
        totalDuration += ev.durationMs;
        durationCount++;
      }
      const timeStr = ev.timestamp || ev.time;
      if (timeStr) {
        const t = new Date(timeStr).getTime();
        if (!isNaN(t) && (!latestTime || t > latestTime)) {
          latestTime = t;
        }
      }
    }

    const successRate = totalEvents > 0 ? Math.round((successCount / totalEvents) * 100) + '%' : '0%';
    const avgTime = durationCount > 0 ? Math.round(totalDuration / durationCount) + ' ms' : '0 ms';
    const lastActivity = latestTime ? new Date(latestTime).toLocaleTimeString() : 'N/A';

    document.getElementById('statEvents').textContent = totalEvents;
    document.getElementById('statSuccessRate').textContent = successRate;
    document.getElementById('statAvgTime').textContent = avgTime;
    document.getElementById('statLastActivity').textContent = lastActivity;

    // Render audit table (newest first, max 100)
    const sortedEvents = [...events].reverse().slice(0, 100);
    const auditContainer = document.getElementById('auditTableContainer');
    
    if (sortedEvents.length === 0) {
      auditContainer.innerHTML = `<p style="color: var(--muted);">No audit events found for this scenario.</p>`;
      return;
    }

    let tableHtml = `
      <table class="table">
        <thead>
          <tr>
            <th class="mono">Time</th>
            <th class="mono">Agent</th>
            <th class="mono">Action</th>
            <th class="mono">Status</th>
            <th class="mono">Duration</th>
          </tr>
        </thead>
        <tbody>
    `;

    for (const ev of sortedEvents) {
      const time = escapeHtml(ev.timestamp || ev.time || 'N/A');
      const agent = escapeHtml(ev.agentId || 'unknown');
      const action = escapeHtml(ev.actionType || 'action');
      const status = escapeHtml(ev.status || (ev.error ? 'failed' : 'success'));
      const duration = ev.durationMs !== undefined ? escapeHtml(ev.durationMs) + ' ms' : '-';
      const isFailed = status.toLowerCase() === 'failed' || status.toLowerCase() === 'error' || ev.error;

      tableHtml += `
        <tr>
          <td class="mono" style="font-size: 0.8rem;">${time}</td>
          <td class="mono">${agent}</td>
          <td>${action}</td>
          <td><span class="badge ${isFailed ? 'badge-fail' : 'badge-ok'}"><span class="badge-dot"></span>${status}</span></td>
          <td class="mono">${duration}</td>
        </tr>
      `;
    }

    tableHtml += `</tbody></table>`;
    auditContainer.innerHTML = tableHtml;
  } catch (err) {
    document.getElementById('auditTableContainer').innerHTML = `<p style="color:var(--danger)">Failed to load audit events: ${escapeHtml(err.message)}</p>`;
  }
}

async function loadReport(id) {
  const container = document.getElementById('reportContainer');
  try {
    const res = await fetch('/api/report/' + id);
    const text = await res.text();
    container.innerHTML = renderMarkdown(text);
  } catch (err) {
    container.innerHTML = `<p style="color:var(--danger)">Failed to load report: ${escapeHtml(err.message)}</p>`;
  }
}

function renderMarkdown(md) {
  if (!md) return '<p>No report yet.</p>';
  const lines = md.split('\n');
  let html = '';
  for (const line of lines) {
    const esc = escapeHtml(line);
    if (line.startsWith('# ')) {
      html += `<h2 style="font-size: 1.5rem; margin-top: 16px; margin-bottom: 8px;">${esc.slice(2)}</h2>`;
    } else if (line.startsWith('## ')) {
      html += `<h3 style="font-size: 1.25rem; margin-top: 14px; margin-bottom: 6px;">${esc.slice(3)}</h3>`;
    } else if (line.startsWith('### ')) {
      html += `<h4 style="font-size: 1.1rem; margin-top: 12px; margin-bottom: 4px;">${esc.slice(4)}</h4>`;
    } else if (line.trim() === '') {
      html += '<br>';
    } else {
      html += `<p style="margin-bottom: 8px;">${esc}</p>`;
    }
  }
  return html;
}

function renderHistory(id) {
  const history = runHistories[id] || [];
  const container = document.getElementById('historyTableContainer');

  if (history.length === 0) {
    container.innerHTML = `<p style="color: var(--muted);">No runs recorded yet in this session.</p>`;
    return;
  }

  let html = `
    <table class="table">
      <thead>
        <tr>
          <th class="mono">Time</th>
          <th class="mono">Mode</th>
          <th class="mono">Status</th>
          <th class="mono">Duration</th>
        </tr>
      </thead>
      <tbody>
  `;

  for (const h of history) {
    const isOk = h.status === 'Done';
    html += `
      <tr>
        <td class="mono">${escapeHtml(h.time)}</td>
        <td class="mono">${escapeHtml(h.mode)}</td>
        <td><span class="badge ${isOk ? 'badge-ok' : 'badge-fail'}"><span class="badge-dot"></span>${escapeHtml(h.status)}</span></td>
        <td class="mono">${escapeHtml(h.duration)} ms</td>
      </tr>
    `;
  }

  html += `</tbody></table>`;
  container.innerHTML = html;
}

async function executeRun(id, mode) {
  const outputPre = document.getElementById('runOutput');
  const badge = document.getElementById('runBadge');
  const badgeText = document.getElementById('runBadgeText');
  
  badge.style.display = 'inline-flex';
  badge.className = 'badge badge-run';
  badgeText.textContent = 'Running';
  outputPre.textContent = 'Initializing run (' + mode + ')...\n';
  
  const startTime = Date.now();

  try {
    const res = await fetch('/api/run/' + id, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Nightshift': '1',
        ...(mode === 'apply' ? { 'X-Confirm': 'yes' } : {})
      },
      body: JSON.stringify({ mode })
    });

    const data = await res.json();
    if (!res.ok) {
      throw new Error(data.error || 'Failed to start run');
    }

    const runId = data.runId;
    const es = new EventSource('/api/stream/' + runId);

    es.onmessage = (event) => {
      try {
        const msg = JSON.parse(event.data);
        if (msg.text) {
          if (msg.text.includes('[DONE]')) {
            es.close();
            return;
          }
          outputPre.textContent += msg.text;
          outputPre.scrollTop = outputPre.scrollHeight;
        }
      } catch {
        if (event.data === '[DONE]') {
          es.close();
        }
      }
    };

    es.onerror = () => {
      es.close();
    };

    // Wait until stream closes or completes by polling output or waiting
    // We can also poll or listen to close via stream. Since EventSource doesn't have an explicit close event easily without custom marker, let's watch outputPre text or check when process exits.
    // Alternatively, check when stream completes or add a poller / check interval.
    const checkInterval = setInterval(async () => {
      // Check if process exited or output contains [Process exited
      const text = outputPre.textContent;
      if (text.includes('[Process exited')) {
        clearInterval(checkInterval);
        es.close();
        const duration = Date.now() - startTime;
        const failed = text.includes('exited with code 1') || text.includes('failed');
        const status = failed ? 'Failed' : 'Done';
        
        badge.className = failed ? 'badge badge-fail' : 'badge badge-ok';
        badgeText.textContent = status;

        // Record history (max 10)
        if (!runHistories[id]) runHistories[id] = [];
        runHistories[id].unshift({
          time: new Date().toLocaleTimeString(),
          mode,
          status,
          duration
        });
        if (runHistories[id].length > 10) runHistories[id].pop();

        // Reload stats, report, audit table
        await loadScenarioData(id);
      }
    }, 500);

  } catch (err) {
    outputPre.textContent += '\nError: ' + err.message;
    badge.className = 'badge badge-fail';
    badgeText.textContent = 'Failed';
  }
}

document.addEventListener('DOMContentLoaded', init);
