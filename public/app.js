// State
let currentFilter = 'all';
let currentView = 'all7d';
let gridApi;
let requestVersion = 0;
let currentSearch = '';
let allJobs = [];

// DOM Elements
const jobsListEl = document.getElementById('jobsList');
const rejectionListEl = document.getElementById('rejectionList');
const searchInput = document.getElementById('searchInput');
const btnScanNow = document.getElementById('btnScanNow');
const scanIcon = document.getElementById('scanIcon');
const scanDialog = document.getElementById('scanDialog');
const scanApiButton = document.getElementById('btnRunApiScan');
const scanBrowserButton = document.getElementById('btnRunBrowserScan');
const scanDialogStatus = document.getElementById('scanDialogStatus');
const btnStopScan = document.getElementById('btnStopScan');
const companyCloud = document.getElementById('companyCloud');
const companiesCount = document.getElementById('companiesCount');
const resultsCount = document.getElementById('resultsCount');

// Dropdowns
const selectCity = document.getElementById('selectCity');
const selectStack = document.getElementById('selectStack');
const selectRole = document.getElementById('selectRole');
const selectTier = document.getElementById('selectTier');
const selectSort = document.getElementById('selectSort');
const selectSource = document.getElementById('selectSource');
const selectMinScore = document.getElementById('selectMinScore');
const selectStatus = document.getElementById('selectStatus');
const selectTrack = document.getElementById('selectTrack');
const selectFitLabel = document.getElementById('selectFitLabel');
const btnSortToggle = document.getElementById('btnSortToggle');
const sortToggleIcon = document.getElementById('sortToggleIcon');
const sortToggleText = document.getElementById('sortToggleText');

// Stats Elements
const statTotal = document.getElementById('statTotal');
const statNew = document.getElementById('statNew');
const statApplied = document.getElementById('statApplied');
const statInterview = document.getElementById('statInterview');
const statRejected = document.getElementById('statRejected');
const statShortlistRate = document.getElementById('statShortlistRate');

// Discord Modal Elements
const discordModal = document.getElementById('discordModal');
const btnDiscordModal = document.getElementById('btnDiscordModal');
const btnCloseDiscordModal = document.getElementById('btnCloseDiscordModal');
const btnCancelModal = document.getElementById('btnCancelModal');
const btnSendTestWebhook = document.getElementById('btnSendTestWebhook');
const webhookInput = document.getElementById('webhookInput');
const testResult = document.getElementById('testResult');

// Filter Rules Modal Elements
const filterModal = document.getElementById('filterModal');
const btnFilterModal = document.getElementById('btnFilterModal');
const btnCloseFilterModal = document.getElementById('btnCloseFilterModal');
const btnCloseFilterModalBtn = document.getElementById('btnCloseFilterModalBtn');

// ----------------------------------------------------------------------------
// INITIALIZATION
// ----------------------------------------------------------------------------
document.addEventListener('DOMContentLoaded', () => {
  initPreferencesUI();
  initCityScheduleUI();
  initGrid();
  loadStats();
  loadJobs();
  loadCompanies();
  loadScheduler();

  setupScanDialog();
  initSSE();
  setupEventListeners();
});

// ----------------------------------------------------------------------------
// FETCH DATA
// ----------------------------------------------------------------------------
async function loadStats() {
  try {
    const res = await fetch('/api/stats');
    const data = await res.json();
    if (data.success && data.stats) {
      statTotal.textContent = data.stats.total;
      refreshTabCounts();
      statNew.textContent = data.stats.new;
      statApplied.textContent = data.stats.applied;
      statInterview.textContent = data.stats.interview;
      statRejected.textContent = data.stats.rejected;
      statShortlistRate.textContent = `${data.stats.shortlistRate}%`;
    }
  } catch (err) {
    console.error('Failed to load stats:', err);
  }
}

async function loadJobs() {
  syncCityPicker();
  try {
    const version = ++requestVersion;
    if (currentView === 'rejected') {
      jobsListEl.hidden = true;
      rejectionListEl.hidden = false;
      const response = await fetch('/api/rejections?limit=500');
      const data = await response.json();
      if (version !== requestVersion) return;
      if (!response.ok || !data.success) throw new Error(data.error || 'Unable to load rejected listings');
      renderRejections(data.rejections);
      if (resultsCount) resultsCount.textContent = `${data.count} Rejected`;
      return;
    }
    jobsListEl.hidden = false;
    rejectionListEl.hidden = true;
    let url = `/api/jobs?limit=1000`;
    const quality = document.getElementById('matchQuality')?.value;
    if (quality && quality !== 'all') url += `&matchQuality=${encodeURIComponent(quality)}`;
    if (currentView === 'applied') url += '&status=applied';
    else if (['24h', '3d', '7d', 'all7d'].includes(currentView)) url += `&freshness=${currentView}`;
    else if (currentView === 'bestfit') url += '&fitLabel=best%20fit';
    else if (currentView === 'ai_python') url += '&track=ai_python';
    else if (currentView === 'recent' || currentView === 'older') url += `&age=${currentView}`;
    else if (currentView === 'saved') url += '&savedOnly=true';
    url += extraQuery();

    // Dropdown filters
    const cityVal = selectCity ? selectCity.value : 'all';
    const stackVal = selectStack ? selectStack.value : 'all';
    const roleVal = selectRole ? selectRole.value : 'all';
    const tierVal = selectTier ? selectTier.value : 'all';
    const sortVal = selectSort ? selectSort.value : 'freshness';
    const sourceVal = selectSource ? selectSource.value : 'all';
    const minScoreVal = selectMinScore ? selectMinScore.value : '';
    const statusVal = selectStatus ? selectStatus.value : 'all';
    const trackVal = selectTrack ? selectTrack.value : 'all';
    const fitLabelVal = selectFitLabel ? selectFitLabel.value : 'all';

    if (cityVal && cityVal !== 'all') {
      url += `&location=${encodeURIComponent(cityVal)}`;
    }
    if (stackVal && stackVal !== 'all') {
      url += `&stack=${encodeURIComponent(stackVal)}`;
    }
    if (roleVal && roleVal !== 'all') {
      url += `&role=${encodeURIComponent(roleVal)}`;
    }
    if (tierVal && tierVal !== 'all') {
      url += `&tier=${encodeURIComponent(tierVal)}`;
    }
    if (sortVal) {
      url += `&sortBy=${encodeURIComponent(sortVal)}`;
    }
    if (sourceVal && sourceVal !== 'all') url += `&source=${encodeURIComponent(sourceVal)}`;
    if (minScoreVal) url += `&minScore=${encodeURIComponent(minScoreVal)}`;
    if (statusVal === 'saved') url += '&savedOnly=true';
    else if (statusVal && statusVal !== 'all') url += `&status=${encodeURIComponent(statusVal)}`;
    if (trackVal !== 'all') url += `&track=${encodeURIComponent(trackVal)}`;
    if (fitLabelVal !== 'all') url += `&fitLabel=${encodeURIComponent(fitLabelVal)}`;

    // Status filter from chip (if applied or interview)
    if (currentView !== 'applied' && (currentFilter === 'applied' || currentFilter === 'interview')) {
      url += `&status=${currentFilter}`;
    }

    if (currentSearch) {
      url += `&search=${encodeURIComponent(currentSearch)}`;
    }
    if (typeof includeDisabledCitiesChecked === 'function' && includeDisabledCitiesChecked()) {
      url += '&includeDisabledCities=true';
    }

    const res = await fetch(url);
    const data = await res.json();
    if (version !== requestVersion) return;
    if (!res.ok || !data.success) throw new Error(data.error || 'Unable to load jobs');
    if (data.success) {
      document.getElementById('feedMessage').textContent = '';
      allJobs = data.jobs;
      if (selectSource) {
        const current = selectSource.value;
        const sources = [...new Set(allJobs.map(job => job.source).filter(Boolean))].sort();
        selectSource.innerHTML = '<option value="all">All Sources</option>' +
          sources.map(source => `<option value="${escapeHtml(source)}">${escapeHtml(source)}</option>`).join('');
        if (sources.includes(current)) selectSource.value = current;
      }
      if (resultsCount) {
        resultsCount.textContent = `${allJobs.length} Jobs`;
      }
      renderJobs(allJobs);
      if (allJobs.length === 1000) document.getElementById('feedMessage').textContent = 'Showing the first 1,000 matches. Narrow your filters to find more.';
    }
  } catch (err) {
    document.getElementById('feedMessage').innerHTML = `
      <div class="empty-state">
        <i class="fa-solid fa-triangle-exclamation text-red"></i>
        <p>Error loading jobs. Make sure the server is running.</p>
      </div>
    `;
  }
}

async function loadCompanies() {
  try {
    const res = await fetch('/api/companies');
    const data = await res.json();
    if (data.success && data.companies) {
      companiesCount.textContent = `${data.companies.length} Boards`;
      companyCloud.innerHTML = data.companies
        .map(c => `<span class="company-pill">${escapeHtml(c.name)}</span>`)
        .join('');
    }
  } catch (err) {
    console.error('Failed to load companies:', err);
  }
}

// ----------------------------------------------------------------------------
// RENDER JOBS
// ----------------------------------------------------------------------------
function escapeHtml(value) {
  const el = document.createElement('span'); el.textContent = value ?? ''; return el.innerHTML;
}
function initGrid() {
  if (!window.agGrid) { document.getElementById('feedMessage').textContent = 'Grid could not load. Check your connection and reload.'; return; }
  jobsListEl.replaceChildren();
  gridApi = agGrid.createGrid(jobsListEl, {
    theme: 'legacy', rowData: [], pagination: true, paginationPageSize: 25,
    paginationPageSizeSelector: [10, 25, 50, 100], rowHeight: 64,
    getRowId: p => String(p.data.id),
    defaultColDef: { sortable: true, filter: true, resizable: true, minWidth: 140 },
    columnDefs: [
      { field: 'title', headerName: 'Job', minWidth: 260, flex: 2, wrapText: true, autoHeight: true,
        cellRenderer: p => {
          const link = document.createElement('a'); link.textContent = p.value;
          try { const url = new URL(p.data.job_url); if (['http:', 'https:'].includes(url.protocol)) link.href = url.href; } catch {}
          link.target = '_blank'; link.rel = 'noopener noreferrer'; link.className = 'grid-job-link'; return link;
        } },
      { field: 'company_name', headerName: 'Company', flex: 1 },
      { field: 'location', headerName: 'Location', minWidth: 170 },
      { field: 'freshness_bucket', headerName: 'Freshness', minWidth: 120 },
      { field: 'track', headerName: 'Track', minWidth: 130, valueFormatter: p => p.value === 'ai_python' ? 'AI / Python' : 'Full Stack' },
      { field: 'fit_label', headerName: 'Fit label', minWidth: 120 },
      { field: 'skill_gaps', headerName: 'Learning gaps', minWidth: 220, valueFormatter: p => (p.value || []).join(', ') },
      { field: 'salary_min', colId: 'salary', headerName: 'Salary (reported)', minWidth: 240, filter: 'agNumberColumnFilter', valueFormatter: p => !p.data.salary_range || p.data.salary_range === 'Competitive' ? 'Not specified' : p.data.salary_range,
        comparator: (a, b, nodeA, nodeB) => `${nodeA.data.salary_currency}/${nodeA.data.salary_period}`.localeCompare(`${nodeB.data.salary_currency}/${nodeB.data.salary_period}`) || (a ?? -1) - (b ?? -1) },
      { field: 'work_mode', headerName: 'Work mode', minWidth: 140, valueFormatter: p => p.value === 'unknown' ? 'Not specified' : p.value },
      { field: 'experience_level', headerName: 'Experience', minWidth: 190 },
      { field: 'remote_eligibility', headerName: 'Remote region (check listing)', minWidth: 230, valueFormatter: p => p.value === 'unknown' ? 'Not confirmed' : p.value === 'restricted' ? 'Other region' : p.value === 'not-applicable' ? '—' : p.value },
      { field: 'salary_min', headerName: 'Salary minimum', hide: true },
      { field: 'salary_max', headerName: 'Salary maximum', hide: true },
      { field: 'salary_currency', headerName: 'Currency', hide: true },
      { field: 'salary_period', headerName: 'Pay period', hide: true },
      { field: 'match_quality', headerName: 'Match quality', minWidth: 180, valueFormatter: p => ({strong:'Strong match',possible:'Possible match','insufficient-details':'Review: missing details',excluded:'Outside preferences'}[p.value] || 'Not assessed') },
      { field: 'match_reasons', headerName: 'Why it matches', minWidth: 320, wrapText: true, autoHeight: true, valueFormatter: p => { try { return JSON.parse(p.value || '[]').join(' · '); } catch { return ''; } } },
      { field: 'match_score', headerName: 'Preference score', minWidth: 150, valueFormatter: p => `${p.value || 0}/100` },
      { field: 'availability', headerName: 'Link status', minWidth: 170, cellRenderer: p => {
        const button = document.createElement('button'); button.className = 'btn-status';
        button.textContent = ({listed:'Listed at source',reachable:'Link reachable',closed:'Closed',unknown:'Check link'}[p.value] || 'Check link');
        button.onclick = async () => { button.disabled = true; try { const response = await fetch(`/api/jobs/${p.data.id}/verify`,{method:'POST'}); const result = await response.json(); if (!response.ok) throw new Error(result.error); loadJobs(); } catch (error) { document.getElementById('feedMessage').textContent = error.message; } finally { button.disabled = false; } }; return button;
      } },
      { field: 'tech_stack', headerName: 'Skills', minWidth: 210, valueFormatter: p => (p.value || []).join(', ') },
      { headerName: 'Posted / found', colId: 'age', minWidth: 170, valueGetter: p => p.data.posted_at || p.data.first_seen_at || p.data.discovered_at, valueFormatter: p => `${formatTimeAgo(p.value)}${p.data.posted_estimated ? ' · estimated' : ''}` },
      { field: 'status', headerName: 'Status', minWidth: 150, cellRenderer: p => {
        const select = document.createElement('select'); select.className = 'grid-status'; select.setAttribute('aria-label', `Status for ${p.data.title}`);
        ['new', 'applied', 'interview', 'rejected', 'ignored'].forEach(status => { const option = new Option(status, status); select.add(option); });
        select.value = p.value; select.onchange = () => updateStatus(p.data.id, select.value); return select;
      } },
      { headerName: 'Saved', colId: 'saved', minWidth: 110, sortable: false, filter: false, cellRenderer: p => {
        const button = document.createElement('button'); button.className = 'btn-status'; button.textContent = p.data.saved ? '? Saved' : '? Save';
        button.onclick = async () => { button.disabled = true; try { await saveJobDetails(p.data, { saved: !p.data.saved }); } catch (error) { document.getElementById('feedMessage').textContent = error.message; } finally { button.disabled = false; } }; return button;
      } },
      { headerName: 'Notes', colId: 'notes', minWidth: 120, sortable: false, filter: false, cellRenderer: notesRenderer },
      { headerName: 'Recruiter', colId: 'recruiter', minWidth: 160, sortable: false, filter: false, cellRenderer: p => {
        const button = document.createElement('button'); button.className = 'btn-status'; button.textContent = 'Find recruiter';
        button.onclick = () => window.openRecruiter(p.data); return button;
      } },
      { headerName: 'Track', colId: 'actions', minWidth: 150, sortable: false, filter: false, cellRenderer: p => {
        const button = document.createElement('button'); button.className = 'btn-apply'; button.textContent = p.data.status === 'applied' ? 'Applied ✓' : 'Easy Apply';
        button.disabled = p.data.status === 'applied';
        button.onclick = async () => {
          button.disabled = true;
          button.textContent = 'Checking…';
          try {
            const response = await fetch(`/api/jobs/${p.data.id}/easy-apply`, { method: 'POST' });
            const result = await response.json();
            if (!response.ok || !result.success) throw new Error(result.error || 'Easy Apply failed.');
            document.getElementById('feedMessage').textContent = result.message || 'Easy Apply finished.';
            if (result.status === 'submitted') { loadJobs(); loadStats(); }
          } catch (error) {
            document.getElementById('feedMessage').textContent = error.message;
          } finally {
            button.disabled = p.data.status === 'applied';
            if (!button.disabled) button.textContent = 'Easy Apply';
          }
        };
        return button;
      } },
      { headerName: 'Feedback', colId: 'feedback', minWidth: 150, sortable: false, filter: false, cellRenderer: p => {
        const button = document.createElement('button');
        button.className = 'btn-status';
        button.textContent = p.data.status === 'ignored' ? 'Marked not relevant' : 'Mark not relevant';
        button.disabled = p.data.status === 'ignored';
        button.onclick = async () => {
          button.disabled = true;
          await updateStatus(p.data.id, 'ignored');
          loadJobs();
        };
        return button;
      } }
    ]
  });
}
function renderJobs(jobs) { gridApi?.setGridOption('rowData', jobs || []); }
function renderRejections(rejections) {
  rejectionListEl.replaceChildren();
  if (!rejections?.length) {
    const empty = document.createElement('p');
    empty.className = 'helper-text';
    empty.textContent = 'No rejected listings were recorded for the latest scrape run.';
    rejectionListEl.append(empty);
    return;
  }
  const table = document.createElement('table');
  table.className = 'rejection-table';
  const headers = ['Title', 'Company', 'Location', 'Source', 'Reason', 'Job link'];
  const head = table.createTHead().insertRow();
  headers.forEach(label => { const cell = document.createElement('th'); cell.textContent = label; head.append(cell); });
  const body = table.createTBody();
  for (const rejection of rejections) {
    const row = body.insertRow();
    const reason = rejection.location_eligible
      ? `Location now eligible under current city settings. Other filters still need review. Original: ${rejection.reason}`
      : rejection.reason;
    [rejection.title, rejection.company_name, rejection.location, rejection.source, reason].forEach(value => {
      const cell = row.insertCell();
      cell.textContent = value || '—';
    });
    const linkCell = row.insertCell();
    if (rejection.job_url) {
      const link = document.createElement('a');
      link.textContent = 'Open listing';
      try {
        const url = new URL(rejection.job_url);
        if (['http:', 'https:'].includes(url.protocol)) link.href = url.href;
      } catch {}
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      linkCell.append(link);
    } else linkCell.textContent = '—';
  }
  rejectionListEl.append(table);
}
let cloudWorkflowUrl = null;
function updateScanControls(runningGroups = []) {
  const isRunning = runningGroups.length > 0;
  const cloudApi = !!cloudWorkflowUrl;
  document.getElementById('apiSourcePicker').hidden = cloudApi;
  document.querySelector('[data-select-all="api"]').hidden = cloudApi;
  document.querySelector('#apiSourcePicker').closest('.scan-option').querySelector('.scan-option-heading p').textContent = cloudApi
    ? 'Cloud scans are started in GitHub Actions.' : 'Fast, cloud friendly sources';
  scanApiButton.disabled = isRunning || (!cloudApi && !document.querySelector('#apiSourcePicker input:checked'));
  scanBrowserButton.disabled = isRunning || !!cloudWorkflowUrl || !document.querySelector('#browserSourcePicker input:checked');
  btnStopScan.hidden = !isRunning || !!cloudWorkflowUrl;
  scanApiButton.textContent = cloudWorkflowUrl ? 'Open GitHub Actions' : 'Run API scan';
  document.getElementById('browserScanAvailability').textContent = cloudWorkflowUrl
    ? 'Browser scans are available only from a local machine with the Chrome profile.'
    : 'Runs on this machine and requires the scraper Chrome window to stay open.';
}

function setupScanDialog() {
  loadScanOptions();
  btnScanNow.addEventListener('click', () => {
    scanDialogStatus.textContent = '';
    updateScanControls([]);
    if (!scanDialog.open) scanDialog.showModal();
  });
  document.getElementById('btnCloseScanDialog').addEventListener('click', () => scanDialog.close());
  document.getElementById('btnCloseScanDialogTop').addEventListener('click', () => scanDialog.close());
  btnStopScan.addEventListener('click', stopScan);
  document.querySelectorAll('[data-select-all]').forEach(button => button.addEventListener('click', () => {
    const picker = document.getElementById(button.dataset.selectAll === 'api' ? 'apiSourcePicker' : 'browserSourcePicker');
    const boxes = [...picker.querySelectorAll('input[type="checkbox"]')];
    const select = boxes.some(box => !box.checked);
    boxes.forEach(box => { box.checked = select; });
    button.textContent = select ? 'Clear' : 'Select all';
    updateScanControls();
  }));
  document.querySelectorAll('.source-picker').forEach(picker => picker.addEventListener('change', () => updateScanControls()));
  scanApiButton.addEventListener('click', () => {
    if (cloudWorkflowUrl) {
      window.open(cloudWorkflowUrl, '_blank', 'noopener,noreferrer');
      scanDialogStatus.textContent = 'Opened GitHub Actions. Choose Run workflow there to start the API scan.';
      return;
    }
    startScan('api_sources', [...document.querySelectorAll('#apiSourcePicker input:checked')].map(input => input.value));
  });
  scanBrowserButton.addEventListener('click', () => startScan('browser_scraper', [...document.querySelectorAll('#browserSourcePicker input:checked')].map(input => input.value)));
}

async function loadScanOptions() {
  try {
    const response = await fetch('/api/scan-options');
    const result = await response.json();
    if (!response.ok || !result.success) throw new Error(result.error || 'Could not load scan sources');
    renderScanSources('apiSourcePicker', result.api || []);
    renderScanSources('browserSourcePicker', result.browser || []);
    updateScanControls();
  } catch (error) {
    document.querySelectorAll('.source-picker').forEach(el => { el.textContent = error.message; });
  }
}

function renderScanSources(containerId, sources) {
  const container = document.getElementById(containerId);
  container.replaceChildren();
  for (const source of sources) {
    const label = document.createElement('label'); label.className = 'source-choice';
    const input = document.createElement('input'); input.type = 'checkbox'; input.value = source.id;
    const name = document.createElement('span'); name.textContent = source.name;
    label.append(input, name); container.append(label);
  }
  if (!sources.length) container.textContent = 'No sources are configured.';
}

async function startScan(group, selected) {
  const scanName = group === 'api_sources' ? 'API / career-feed' : 'Browser portal';
  updateScanControls(['starting']);
  scanDialogStatus.textContent = `Starting ${scanName.toLowerCase()} scan…`;
  try {
    const response = await fetch('/api/schedule/run', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ group, ...(group === 'api_sources' ? { sources: selected } : { sites: selected }) })
    });
    const result = await response.json();
    if (!response.ok || !result.success) throw new Error(result.error || 'Unable to start scan');
    scanDialogStatus.textContent = `${scanName} started with ${selected.length} selected source${selected.length === 1 ? '' : 's'}.`;
    await loadScheduler();
  } catch (error) {
    scanDialogStatus.textContent = error.message;
    await loadScheduler();
  }
}

async function stopScan() {
  btnStopScan.disabled = true;
  scanDialogStatus.textContent = 'Requesting a safe stop…';
  try {
    const response = await fetch('/api/schedule/stop', { method: 'POST' });
    const result = await response.json();
    if (!response.ok || !result.success) throw new Error(result.error || 'Could not stop scan');
    scanDialogStatus.textContent = result.message;
  } catch (error) { scanDialogStatus.textContent = error.message; }
  finally { btnStopScan.disabled = false; await loadScheduler(); }
}

async function loadScheduler() {
  loadDiscoveryReport();
  try {
    const response = await fetch('/api/scheduler'); const state = await response.json();
    cloudWorkflowUrl = state.workflowUrl || null;
    const runningGroups = state.runningGroups || (state.running ? ['api_sources'] : []);
    const isRunning = runningGroups.length > 0;
    const runningLabel = runningGroups.map(group => group === 'browser_scraper' ? 'browser portals' : 'API sources').join(' + ');
    btnScanNow.title = cloudWorkflowUrl ? 'Choose a scan type' : 'Choose API or browser scan';
    document.getElementById('engineStatus').textContent = isRunning
      ? `Scanning ${runningLabel}…`
      : `Every ${state.intervalMinutes} min · ${state.error ? 'Last scan failed' : state.lastCompletedAt ? 'Last scan ' + formatTimeAgo(state.lastCompletedAt) : 'Waiting for first scan'}`;
    btnScanNow.disabled = isRunning;
    scanIcon.classList.toggle('fa-spin', isRunning);
    updateScanControls(runningGroups);
    if (state.stopping) scanDialogStatus.textContent = 'Stopping after the current request…';
  } catch {}
}
async function loadDiscoveryReport() {
  try {
    const response = await fetch('/api/discovery-report');
    if (!response.ok) return;
    const { report } = await response.json();
    if (!report.sources) return;
    const completedAt = Date.parse(report.completedAt || report.startedAt || '');
    const scanAgeMs = Number.isFinite(completedAt) ? Date.now() - completedAt : Infinity;
    const scanAge = Number.isFinite(completedAt) ? formatTimeAgo(report.completedAt || report.startedAt) : 'time unknown';
    const staleLabel = scanAgeMs > 24 * 60 * 60 * 1000 ? ' · stale report' : '';
    document.getElementById('discoverySummary').textContent = `Last source scan ${scanAge}${staleLabel}: ${report.totalJobsChecked || 0} listings checked · ${report.newJobsFound || 0} new matches · ${report.failedSources || 0} sources failed`;
    const container = document.getElementById('discoverySources');
    container.replaceChildren();
    for (const source of report.sources) {
      const row = document.createElement('details');
      const title = document.createElement('summary');
      title.textContent = `${source.name}: ${source.status} · ${source.totalChecked} checked · ${source.newFound} new · ${source.duplicates || 0} duplicates · ${source.rejected || 0} rejected${source.truncated ? ' · scan limit reached' : ''}`;
      row.append(title);
      const text = document.createElement('p');
      text.textContent = [source.error, ...(source.warnings || []), ...Object.entries(source.rejectionReasons || {}).sort((a, b) => b[1] - a[1]).slice(0, 5).map(([reason, count]) => `${count}: ${reason}`)].filter(Boolean).join(' | ');
      row.append(text);
      container.append(row);
    }
  } catch {}
}

// ----------------------------------------------------------------------------
// ACTIONS & EVENTS
// ----------------------------------------------------------------------------
async function updateStatus(jobId, newStatus) {
  try {
    const res = await fetch(`/api/jobs/${jobId}/status`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ status: newStatus })
    });
    const data = await res.json();
    if (data.success) {
      loadStats();
      loadJobs();
    } else { throw new Error(data.error || 'Unable to save status'); }
  } catch (err) {
    document.getElementById('feedMessage').textContent = err.message;
  }
}

function setActiveFilterChip(value) {
  document.querySelectorAll('.filter-bar > .filter-chips .chip[data-filter]').forEach(chip => {
    chip.classList.toggle('active', chip.dataset.filter === value);
  });
}

function setupEventListeners() {
  document.querySelectorAll('[data-view]').forEach(button => button.addEventListener('click', () => {
    currentView = button.dataset.view;
    document.getElementById('companyShortcuts').hidden = currentView !== 'companies';
    currentFilter = 'all';
    setActiveFilterChip('all');
    document.querySelectorAll('[data-view]').forEach(tab => { tab.classList.toggle('active', tab === button); tab.setAttribute('aria-selected', String(tab === button)); });
    loadJobs();
  }));
  // Helper: Sync sort toggle UI icon and label
  function updateSortToggleUI(sortVal) {
    if (!sortToggleIcon || !sortToggleText) return;
    const isAsc = ['oldest', 'score_asc', 'company_asc'].includes(sortVal);
    if (isAsc) {
      sortToggleIcon.className = 'fa-solid fa-arrow-up-wide-short';
      sortToggleText.textContent = 'ASC';
    } else {
      sortToggleIcon.className = 'fa-solid fa-arrow-down-wide-short';
      sortToggleText.textContent = 'DESC';
    }
  }

  // Dropdown Listeners
  [selectCity, selectStack, selectRole, selectTier, selectSource, selectMinScore, selectStatus, selectTrack, selectFitLabel].forEach(el => {
    if (el) {
      el.addEventListener('change', () => {
        if (el === selectCity) document.querySelectorAll('#quickCities option').forEach(option => { option.selected = false; });
        loadJobs();
      });
    }
  });

  if (selectSort) {
    selectSort.addEventListener('change', () => {
      updateSortToggleUI(selectSort.value);
      loadJobs();
    });
  }

  // Sort Direction Toggle Button
  if (btnSortToggle) {
    btnSortToggle.addEventListener('click', () => {
      const current = selectSort ? selectSort.value : 'freshness';
      let nextVal = 'newest';

      if (current === 'freshness') nextVal = 'newest';
      else if (current === 'newest') nextVal = 'oldest';
      else if (current === 'oldest') nextVal = 'newest';
      else if (current === 'score') nextVal = 'score_asc';
      else if (current === 'score_asc') nextVal = 'score';
      else if (current === 'company_asc') nextVal = 'company_desc';
      else if (current === 'company_desc') nextVal = 'company_asc';
      else nextVal = current.includes('asc') ? 'newest' : 'oldest';

      if (selectSort) selectSort.value = nextVal;
      updateSortToggleUI(nextVal);
      loadJobs();
    });
  }

  // Quick Sort Chips
  document.querySelectorAll('.chip-sort').forEach(chip => {
    chip.addEventListener('click', () => {
      const sortVal = chip.getAttribute('data-sort');
      if (selectSort && sortVal) {
        selectSort.value = sortVal;
        updateSortToggleUI(sortVal);
        loadJobs();
      }
    });
  });

  // Filter Chips (Quick sync with dropdowns)
  document.querySelector('.filter-bar > .filter-chips')?.addEventListener('click', event => {
      const chip = event.target.closest('.chip[data-filter]');
      if (!chip) return;
      setActiveFilterChip(chip.dataset.filter);
      const val = chip.dataset.filter;
      currentFilter = val;

      if (val === 'all' || val === 'remote' || [...selectCity.options].some(option => option.value === val)) {
        document.querySelectorAll('#quickCities option').forEach(option => { option.selected = false; });
        if (selectCity) selectCity.value = val;
      } else if (['mnc', 'startup'].includes(val)) {
        if (selectTier) selectTier.value = val;
      }
      loadJobs();
  });

  // Search input debounced
  let debounceTimer;
  searchInput.addEventListener('input', (e) => {
    clearTimeout(debounceTimer);
    debounceTimer = setTimeout(() => {
      currentSearch = e.target.value.trim();
      loadJobs();
    }, 250);
  });

  // Discord Modal
  btnDiscordModal.addEventListener('click', () => {
    discordModal.classList.add('show');
  });

  const closeDiscordModal = () => {
    discordModal.classList.remove('show');
    testResult.className = 'test-result';
    testResult.style.display = 'none';
  };

  btnCloseDiscordModal.addEventListener('click', closeDiscordModal);
  btnCancelModal.addEventListener('click', closeDiscordModal);

  // Filter Rules Modal
  btnFilterModal.addEventListener('click', () => {
    filterModal.classList.add('show');
  });

  const closeFilterModal = () => {
    filterModal.classList.remove('show');
  };

  btnCloseFilterModal.addEventListener('click', closeFilterModal);
  btnCloseFilterModalBtn.addEventListener('click', closeFilterModal);

  // Send Test Webhook
  btnSendTestWebhook.addEventListener('click', async () => {
    const webhookUrl = webhookInput.value.trim();
    if (!webhookUrl) {
      testResult.textContent = 'Please enter a webhook URL first.';
      testResult.className = 'test-result error';
      return;
    }

    btnSendTestWebhook.disabled = true;
    testResult.textContent = 'Sending test alert...';
    testResult.className = 'test-result';
    testResult.style.display = 'block';

    try {
      const res = await fetch('/api/discord/test', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ webhookUrl, save: true })
      });
      const data = await res.json();
      btnSendTestWebhook.disabled = false;

      if (data.success) {
        webhookInput.value = '';
        testResult.textContent = 'Webhook saved. Test alert sent to Discord.';
        testResult.className = 'test-result success';
      } else {
        testResult.textContent = `❌ Error: ${data.error || 'Failed to send'}`;
        testResult.className = 'test-result error';
      }
    } catch (err) {
      btnSendTestWebhook.disabled = false;
      testResult.textContent = `❌ Error: ${err.message}`;
      testResult.className = 'test-result error';
    }
  });
}

// ----------------------------------------------------------------------------
// REAL-TIME SERVER-SENT EVENTS (SSE)
// ----------------------------------------------------------------------------
function initSSE() {
  let liveRefreshTimer;
  if (typeof EventSource !== 'undefined') {
    const events = new EventSource('/api/stream');
    events.addEventListener('scan_started', event => {
      const { group } = JSON.parse(event.data);
      scanDialogStatus.textContent = `${group === 'browser_scraper' ? 'Browser portal' : 'API / career-feed'} scan started.`;
      if (!liveRefreshTimer) liveRefreshTimer = setInterval(() => { loadJobs(); loadStats(); }, 10000);
      loadScheduler();
    });
    events.addEventListener('scan_completed', event => {
      const result = JSON.parse(event.data);
      if (result.status === 'failed') scanDialogStatus.textContent = `${result.group} scan failed: ${result.error || 'See server logs.'}`;
      else if (result.status === 'skipped') scanDialogStatus.textContent = `${result.group} scan was skipped (${result.reason || 'already running'}).`;
      else scanDialogStatus.textContent = `${result.group === 'browser_scraper' ? 'Browser portal' : 'API / career-feed'} scan finished. Refreshing saved jobs…`;
      if (liveRefreshTimer) { clearInterval(liveRefreshTimer); liveRefreshTimer = null; }
      loadJobs();
      loadStats();
      loadScheduler();
    });
    events.addEventListener('new_jobs_found', () => {
      loadJobs();
      loadStats();
    });
  }
  setInterval(() => { loadJobs(); loadStats(); loadScheduler(); }, 60000);
}

// Helper: Format Time Ago
function formatTimeAgo(dateString) {
  if (!dateString) return 'Not specified';
  const now = new Date();
  const past = new Date(/^\d{4}-\d{2}-\d{2} \d{2}:/.test(dateString) ? dateString.replace(' ', 'T') + 'Z' : dateString);
  const diffSec = Math.floor((now - past) / 1000);

  if (diffSec < 60) return 'Just now';
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHour = Math.floor(diffMin / 60);
  if (diffHour < 24) return `${diffHour}h ago`;
  return `${Math.floor(diffHour / 24)}d ago`;
}

async function refreshTabCounts() {
  try {
    const response = await fetch('/api/view-counts'); const data = await response.json();
    if (!response.ok) return;
    const labels = {
      '24h': ['Last 24h', 'freshness24h'], '3d': ['Last 3 days', 'freshness3d'],
      '7d': ['Last 7 days', 'freshness7d'], all7d: ['All (7d)', 'all7d'],
      bestfit: ['Best fit', 'bestFit'], ai_python: ['AI / Python', 'aiPython'],
      rejected: ['Rejected', 'rejections'],
      recent: [`Fresh (${data.freshDays} days)`, 'recent'], older: ['Older jobs', 'older'],
      applied: ['Applied', 'applied'], companies: ['Companies', 'companies'], saved: ['Saved', 'saved']
    };
    document.querySelectorAll('[data-view]').forEach(tab => {
      const [label, key] = labels[tab.dataset.view] || [tab.dataset.view, tab.dataset.view];
      tab.textContent = `${label} (${data.counts[key] || 0})`;
    });
  } catch {}
}
