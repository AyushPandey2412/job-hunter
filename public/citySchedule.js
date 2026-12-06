let cityCache = [];
let scheduleCache = [];

async function requestJson(url, options = {}) {
  const response = await fetch(url, options);
  const data = await response.json();
  if (!response.ok || data.success === false) throw new Error(data.error || `Request failed (${response.status})`);
  return data;
}

function field(labelText, control) {
  const field = document.createElement(control.tagName === 'FIELDSET' ? 'div' : 'label');
  field.className = 'schedule-field';
  const title = document.createElement('span');
  title.textContent = labelText;
  field.append(title, control);
  return field;
}

function makeButton(text, className, action) {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = className;
  button.textContent = text;
  button.addEventListener('click', action);
  return button;
}

function makeDialog(id, title, description) {
  const dialog = document.createElement('dialog');
  dialog.id = id;
  dialog.className = 'preferences-dialog settings-dialog';
  const heading = document.createElement('h2');
  heading.id = `${id}Title`;
  heading.textContent = title;
  const help = document.createElement('p');
  help.id = `${id}Help`;
  help.className = 'helper-text';
  help.textContent = description;
  dialog.setAttribute('aria-labelledby', heading.id);
  dialog.setAttribute('aria-describedby', help.id);
  dialog.append(heading, help);
  document.body.append(dialog);
  return dialog;
}

function initCityScheduleUI() {
  const cityDialog = makeDialog('cityManagerDialog', 'Target city manager',
    'Enabled cities are searched and accepted. Priority controls query order; aliases match portal spellings. Existing jobs are retained when a city is disabled.');
  const cityStatus = document.createElement('p');
  cityStatus.id = 'cityManagerStatus';
  cityStatus.setAttribute('role', 'status');
  const cityRows = document.createElement('div');
  cityRows.id = 'cityManagerRows';
  cityRows.className = 'city-manager-rows';
  const cityLogDetails = document.createElement('details');
  cityLogDetails.className = 'settings-log';
  const cityLogSummary = document.createElement('summary');
  cityLogSummary.textContent = 'Recent settings changes';
  const cityLog = document.createElement('ul');
  cityLog.id = 'citySettingsLog';
  cityLogDetails.append(cityLogSummary, cityLog);
  const cityActions = document.createElement('div');
  cityActions.className = 'settings-actions';
  cityActions.append(
    makeButton('Add city', 'btn btn-secondary', () => addCityRow(cityRows)),
    makeButton('Re-evaluate stored jobs', 'btn btn-secondary', async event => {
      event.currentTarget.disabled = true;
      try {
        const data = await requestJson('/api/cities/recheck', { method: 'POST' });
        cityStatus.textContent = `${data.result.jobsChecked} jobs checked; ${data.result.newlyEligibleRejections} prior location rejections now match enabled cities. Records were kept.`;
      } catch (error) { cityStatus.textContent = error.message; }
      finally { event.currentTarget.disabled = false; }
    })
  );
  const cityFooter = document.createElement('div');
  cityFooter.className = 'modal-footer';
  cityFooter.append(
    makeButton('Close', 'btn btn-secondary', () => cityDialog.close()),
    makeButton('Save cities', 'btn btn-primary', saveCities)
  );
  cityDialog.append(cityRows, cityActions, cityLogDetails, cityStatus, cityFooter);
  document.getElementById('btnCityManager').addEventListener('click', async () => {
    cityStatus.textContent = '';
    try { await loadCities(); cityDialog.showModal(); }
    catch (error) { cityStatus.textContent = error.message; cityDialog.showModal(); }
  });

  const scheduleDialog = makeDialog('scheduleDialog', 'Scan schedule',
    'Schedules are stored in the database. API scans run in local mode or through the gated GitHub Actions workflow; browser scans require this machine and its logged-in Chrome profile.');
  const scheduleStatus = document.createElement('p');
  scheduleStatus.id = 'scheduleStatus';
  scheduleStatus.setAttribute('role', 'status');
  const scheduleGroups = document.createElement('div');
  scheduleGroups.id = 'scheduleGroups';
  scheduleGroups.className = 'schedule-groups';
  const scheduleHistory = document.createElement('div');
  scheduleHistory.id = 'scheduleHistory';
  scheduleHistory.className = 'schedule-history';
  const taskCommand = document.createElement('pre');
  taskCommand.id = 'windowsTaskCommand';
  taskCommand.className = 'task-command';
  taskCommand.textContent = 'Windows Task Scheduler command will appear here.';
  const scheduleFooter = document.createElement('div');
  scheduleFooter.className = 'modal-footer';
  scheduleFooter.append(makeButton('Close', 'btn btn-secondary', () => scheduleDialog.close()));
  scheduleDialog.append(scheduleGroups, scheduleHistory, scheduleStatus, taskCommand, scheduleFooter);
  document.getElementById('btnSchedule').addEventListener('click', async () => {
    scheduleStatus.textContent = '';
    try { await loadSchedules(); scheduleDialog.showModal(); }
    catch (error) { scheduleStatus.textContent = error.message; scheduleDialog.showModal(); }
  });

  const filterActions = document.querySelector('.filter-actions');
  const disabledLabel = document.createElement('label');
  disabledLabel.className = 'check-choice';
  disabledLabel.htmlFor = 'showDisabledCities';
  const disabledToggle = document.createElement('input');
  disabledToggle.type = 'checkbox';
  disabledToggle.id = 'showDisabledCities';
  disabledLabel.append(disabledToggle, document.createTextNode('Show jobs from disabled cities'));
  filterActions.prepend(disabledLabel);
  disabledToggle.addEventListener('change', () => {
    refreshCityFilters();
    loadJobs();
  });
  refreshCityFilters().catch(error => {
    document.getElementById('feedMessage').textContent = `City settings unavailable: ${error.message}`;
  });
}

function addCityRow(container, city = {}) {
  const row = document.createElement('fieldset');
  row.className = 'city-manager-row';
  if (city.id) row.dataset.cityId = city.id;
  const name = document.createElement('input');
  name.className = 'city-name';
  name.value = city.name || '';
  name.required = true;
  name.maxLength = 60;
  name.setAttribute('aria-label', 'City name');
  const aliases = document.createElement('input');
  aliases.className = 'city-aliases';
  aliases.value = (city.aliases || []).filter(value => value.toLowerCase() !== (city.name || '').toLowerCase()).join(', ');
  aliases.maxLength = 500;
  aliases.setAttribute('aria-label', 'City aliases, comma separated');
  const priority = document.createElement('input');
  priority.className = 'city-priority';
  priority.type = 'number';
  priority.min = '1';
  priority.max = '1000';
  priority.value = city.priority || 100;
  priority.required = true;
  priority.setAttribute('aria-label', 'Search priority (lower number runs first)');
  const enabled = document.createElement('input');
  enabled.className = 'city-enabled';
  enabled.type = 'checkbox';
  enabled.checked = city.enabled !== false;
  enabled.setAttribute('aria-label', 'City enabled');
  const remove = makeButton('Remove', 'btn btn-secondary', () => row.remove());
  row.append(
    field('City', name),
    field('Aliases', aliases),
    field('Priority (lower first)', priority),
    field('Enabled', enabled),
    remove
  );
  container.append(row);
}

async function loadCities() {
  const data = await requestJson('/api/cities');
  cityCache = data.cities;
  const container = document.getElementById('cityManagerRows');
  if (container) {
    container.replaceChildren();
    cityCache.forEach(city => addCityRow(container, city));
  }
  await refreshCityFilters();
  await loadSettingsLog();
  return cityCache;
}

async function loadSettingsLog() {
  const data = await requestJson('/api/settings/log?limit=20');
  const list = document.getElementById('citySettingsLog');
  list.replaceChildren();
  if (!data.log.length) {
    const empty = document.createElement('li');
    empty.textContent = 'No settings changes recorded yet.';
    list.append(empty);
    return;
  }
  data.log.forEach(item => {
    let value = null;
    try { value = item.new_value ? JSON.parse(item.new_value) : null; } catch {}
    const when = Date.parse(`${item.created_at || ''}${String(item.created_at || '').includes('Z') ? '' : 'Z'}`);
    const label = value?.name ? `${value.name}${value.enabled ? ' enabled' : ' disabled'}` :
      item.setting_key.startsWith('schedule:') ? 'schedule updated' :
        item.setting_key.startsWith('city:') ? 'city removed' : 'settings migration';
    const entry = document.createElement('li');
    const detail = document.createElement('details');
    const summary = document.createElement('summary');
    summary.textContent = `${Number.isFinite(when) ? new Date(when).toLocaleString() : 'Unknown time'} · ${item.setting_key} · ${label}`;
    const values = document.createElement('pre');
    const format = raw => {
      if (!raw) return '(none)';
      try { return JSON.stringify(JSON.parse(raw), null, 2); } catch { return String(raw); }
    };
    values.textContent = `Old value:\n${format(item.old_value)}\n\nNew value:\n${format(item.new_value)}`;
    detail.append(summary, values);
    entry.append(detail);
    list.append(entry);
  });
}

async function saveCities(event) {
  const button = event.currentTarget;
  const status = document.getElementById('cityManagerStatus');
  const rows = [...document.querySelectorAll('#cityManagerRows .city-manager-row')];
  const cities = rows.map(row => ({
    id: row.dataset.cityId || undefined,
    name: row.querySelector('.city-name').value.trim(),
    aliases: row.querySelector('.city-aliases').value.split(',').map(value => value.trim()).filter(Boolean),
    priority: Number(row.querySelector('.city-priority').value),
    enabled: row.querySelector('.city-enabled').checked
  }));
  button.disabled = true;
  status.textContent = 'Saving and re-evaluating stored listings…';
  try {
    const data = await requestJson('/api/cities', {
      method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ cities })
    });
    cityCache = data.cities;
    status.textContent = `Saved ${cityCache.length} cities. ${data.recheck.jobsChecked} stored jobs re-evaluated; records were not deleted.`;
    await loadSettingsLog();
    await refreshCityFilters();
    if (typeof loadJobs === 'function') loadJobs();
    if (typeof refreshTabCounts === 'function') refreshTabCounts();
  } catch (error) { status.textContent = error.message; }
  finally { button.disabled = false; }
}

async function refreshCityFilters() {
  if (!cityCache.length) {
    const data = await requestJson('/api/cities');
    cityCache = data.cities;
  }
  const showDisabled = includeDisabledCitiesChecked();
  const visible = cityCache.filter(city => city.enabled || showDisabled);
  const select = document.getElementById('selectCity');
  const quick = document.getElementById('quickCities');
  const selected = new Set([...quick.selectedOptions].map(option => option.value));
  const activeCity = select.value;
  select.replaceChildren(new Option('All Cities & Remote', 'all'), new Option('100% Remote Only', 'remote'));
  quick.replaceChildren();
  visible.forEach(city => {
    const label = `${city.name}${city.enabled ? '' : ' (disabled)'}`;
    select.add(new Option(label, city.id));
    const option = new Option(label, city.id);
    option.selected = selected.has(city.id);
    quick.add(option);
  });
  if ([...select.options].some(option => option.value === activeCity)) select.value = activeCity;
  else select.value = 'all';
  const chips = document.getElementById('dynamicCityChips');
  chips.replaceChildren();
  cityCache.filter(city => city.enabled).forEach(city => {
    const chip = document.createElement('button');
    chip.type = 'button';
    chip.className = 'chip';
    chip.dataset.filter = city.id;
    chip.textContent = city.name;
    chips.append(chip);
  });
  document.getElementById('targetCitySummary').value = [
    ...cityCache.filter(city => city.enabled).map(city => city.name),
    'India-eligible remote'
  ].join(', ') || 'No enabled cities';
  if (typeof syncCityPicker === 'function') syncCityPicker();
}

function includeDisabledCitiesChecked() {
  return document.getElementById('showDisabledCities')?.checked === true;
}

async function loadSchedules() {
  const data = await requestJson('/api/schedule');
  document.getElementById('scheduleStatus').textContent = `Mode: ${data.mode === 'local' ? 'local scheduler' : 'GitHub Actions'}`;
  scheduleCache = data.schedules;
  const container = document.getElementById('scheduleGroups');
  container.replaceChildren();
  scheduleCache.forEach(schedule => renderScheduleGroup(container, schedule));
  renderScheduleHistory(data.history || []);
  renderWindowsTaskCommand(data.taskSchedulerCommand);
  return scheduleCache;
}

function renderScheduleGroup(container, schedule) {
  const card = document.createElement('form');
  card.className = 'schedule-card';
  card.dataset.group = schedule.group;
  const title = document.createElement('h3');
  title.textContent = schedule.group === 'api_sources' ? 'API / career-feed scan' : 'Browser portal scan';
  card.append(title);
  const enabled = document.createElement('input');
  enabled.type = 'checkbox';
  enabled.checked = schedule.enabled;
  card.append(field('Schedule enabled', enabled));
  const interval = document.createElement('input');
  interval.type = 'number';
  interval.min = '30';
  interval.max = schedule.group === 'api_sources' ? '120' : '720';
  interval.step = '5';
  interval.value = schedule.intervalMinutes;
  interval.required = true;
  card.append(field('Interval (minutes)', interval));
  const start = document.createElement('input');
  start.type = 'time';
  start.value = schedule.activeHours.start;
  card.append(field('Active from', start));
  const end = document.createElement('input');
  end.type = 'time';
  end.value = schedule.activeHours.end;
  card.append(field('Active until', end));
  const timezone = document.createElement('input');
  timezone.value = schedule.timezone;
  timezone.maxLength = 80;
  timezone.required = true;
  card.append(field('Timezone (IANA)', timezone));
  const days = document.createElement('fieldset');
  days.className = 'schedule-days';
  const dayLabels = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  dayLabels.forEach((name, day) => {
    const input = document.createElement('input');
    input.type = 'checkbox';
    input.value = day;
    input.checked = schedule.days.includes(day);
    input.setAttribute('aria-label', name);
    const label = document.createElement('label');
    label.append(input, document.createTextNode(name));
    days.append(label);
  });
  card.append(field('Days', days));
  const tiers = document.createElement('fieldset');
  tiers.className = 'schedule-tiers';
  ['24h', '3d', '7d'].forEach(tier => {
    const input = document.createElement('input');
    input.type = 'checkbox';
    input.value = tier;
    input.checked = schedule.tiers.includes(tier);
    input.setAttribute('aria-label', `${tier} freshness tier`);
    const label = document.createElement('label');
    label.append(input, document.createTextNode(tier));
    tiers.append(label);
  });
  card.append(field('Freshness tiers', tiers));
  const preview = document.createElement('p');
  preview.className = 'helper-text';
  const nextRun = schedule.previewNextRunAt
    ? new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short', timeZone: schedule.timezone }).format(new Date(schedule.previewNextRunAt))
    : 'paused';
  preview.textContent = `Next run (${schedule.timezone}): ${nextRun}`;
  card.append(preview);
  const status = document.createElement('p');
  status.className = 'helper-text';
  const locked = Date.parse(schedule.lockExpiresAt || '') > Date.now();
  const backoff = Date.parse(schedule.backoffUntil || '') > Date.now();
  status.textContent = [
    locked ? `Running (lock until ${new Date(schedule.lockExpiresAt).toLocaleTimeString()})` : '',
    backoff ? `Backoff until ${new Date(schedule.backoffUntil).toLocaleTimeString()}` : '',
    `Last completed: ${schedule.lastCompletedAt ? new Date(schedule.lastCompletedAt).toLocaleString() : 'never'}`,
    `failures: ${schedule.failureCount}`
  ].filter(Boolean).join(' · ');
  card.append(status);
  const actions = document.createElement('div');
  actions.className = 'settings-actions';
  const save = document.createElement('button');
  save.type = 'submit';
  save.className = 'btn btn-primary';
  save.textContent = 'Save schedule';
  const run = makeButton('Run now', 'btn btn-secondary', async () => {
    run.disabled = true;
    try {
      const result = await requestJson('/api/schedule/run', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ group: schedule.group })
      });
      document.getElementById('scheduleStatus').textContent = result.message;
    } catch (error) { document.getElementById('scheduleStatus').textContent = error.message; }
    finally { run.disabled = false; }
  });
  actions.append(save, run);
  card.append(actions);
  card.addEventListener('submit', async event => {
    event.preventDefault();
    save.disabled = true;
    document.getElementById('scheduleStatus').textContent = 'Saving schedule…';
    const value = {
      enabled: enabled.checked,
      intervalMinutes: Number(interval.value),
      activeHours: { start: start.value, end: end.value },
      timezone: timezone.value.trim(),
      days: [...days.querySelectorAll('input:checked')].map(input => Number(input.value)),
      tiers: [...tiers.querySelectorAll('input:checked')].map(input => input.value)
    };
    try {
      await requestJson(`/api/schedule/${schedule.group}`, {
        method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(value)
      });
      await loadSchedules();
      document.getElementById('scheduleStatus').textContent = 'Schedule saved.';
    } catch (error) { document.getElementById('scheduleStatus').textContent = error.message; }
    finally { save.disabled = false; }
  });
  container.append(card);
}

function renderScheduleHistory(history) {
  const container = document.getElementById('scheduleHistory');
  const heading = document.createElement('h3');
  heading.textContent = 'Recent scan history';
  const list = document.createElement('ul');
  list.className = 'schedule-history-list';
  if (!history.length) {
    const empty = document.createElement('li');
    empty.textContent = 'No scheduled runs yet.';
    list.append(empty);
  }
  history.forEach(run => {
    const item = document.createElement('li');
    const when = run.started_at ? new Date(run.started_at).toLocaleString() : 'Unknown time';
    item.textContent = `${when} · ${run.group_id} · ${run.status} · ${run.jobs_found} new${run.error ? ` · ${run.error}` : ''}`;
    list.append(item);
  });
  container.replaceChildren(heading, list);
}

function renderWindowsTaskCommand(taskCommand) {
  const command = document.getElementById('windowsTaskCommand');
  command.textContent = taskCommand
    ? `Print-only; this has not been installed or executed:\\n${taskCommand}`
    : 'Windows Task Scheduler setup is available only in local mode.';
}
