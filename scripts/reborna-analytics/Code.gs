/**
 * REBORNA / SEARCH INTELLIGENCE
 * Free, Google-native Search Console + GA4 importer for the Reborna reporting Sheet.
 * Attach to the spreadsheet: Extensions > Apps Script.
 * First run: installReborna(); grants Google OAuth and installs a daily trigger.
 * Safe to rerun; source dates are upserted, never blindly appended.
 *
 * The sheet is private. No API tokens, service-account keys or passwords are stored.
 * Scope is read-only against Google analytics; spreadsheet updates are limited to
 * the bound workbook. Google Search Console data can lag 2-3 days or longer.
 */
const REBORNA_TABS = Object.freeze({
  gscDaily: 'GSC Daily',
  gscPages: 'GSC Pages',
  gscQueries: 'GSC Queries',
  gscCountries: 'GSC Countries',
  gaDaily: 'GA4 Daily',
  gaPages: 'GA4 Pages',
  gaCountries: 'GA4 Countries',
  gaWeekly: 'GA4 Weekly',
  log: 'Run Log',
  config: 'Config'
});

function onOpen() {
  SpreadsheetApp.getUi()
    .createMenu('Reborna analytics')
    .addItem('Import latest complete data', 'refreshReborna')
    .addItem('Re-import full 120-day history', 'refreshRebornaHistorical')
    .addSeparator()
    .addItem('Install daily refresh', 'installReborna')
    .addToUi();
}

/** Run once after copying Code.gs + appsscript.json into the bound project. */
function installReborna() {
  const existing = ScriptApp.getProjectTriggers()
    .filter(trigger => trigger.getHandlerFunction() === 'refreshReborna');
  existing.slice(1).forEach(ScriptApp.deleteTrigger);
  if (!existing.length) {
    ScriptApp.newTrigger('refreshReborna').timeBased().everyDays(1).atHour(6).create();
  }
  refreshRebornaHistorical();
}

/** Daily trigger entry point. */
function refreshReborna() { refreshRebornaInternal_(false); }

/** One-time/human-invoked initial history refresh. */
function refreshRebornaHistorical() { refreshRebornaInternal_(true); }

function refreshRebornaInternal_(historical) {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(10000)) throw new Error('Another Reborna import is already running.');
  try {
    const ss = SpreadsheetApp.getActiveSpreadsheet();
    if (!ss) throw new Error('Open the reporting Sheet and create a bound script via Extensions > Apps Script.');
    const cfg = settings_(ss);
    const days = historical ? cfg.historyDays : cfg.refreshDays;
    const results = [];

    const gscEnd = utcDateOffset_(-cfg.gscLagDays);
    const gscStart = utcDateOffset_(-(cfg.gscLagDays + days - 1));
    const gscConfigurations = [
      {tab: REBORNA_TABS.gscDaily, dimensions: ['date']},
      {tab: REBORNA_TABS.gscPages, dimensions: ['date', 'page']},
      {tab: REBORNA_TABS.gscQueries, dimensions: ['date', 'query']},
      {tab: REBORNA_TABS.gscCountries, dimensions: ['date', 'country']}
    ];
    for (const item of gscConfigurations) {
      try {
        const rows = fetchSearchConsole_(cfg.gscProperty, gscStart, gscEnd, item.dimensions);
        replaceDateWindow_(ss.getSheetByName(item.tab), rows, gscStart);
        recordRun_(ss, item.tab, 'SUCCESS', gscEnd, rows.length, 'Finalised GSC data only; some rare/anonymised queries may be excluded.');
        results.push({source: item.tab, ok: true});
      } catch (error) {
        recordRun_(ss, item.tab, 'ERROR', gscEnd, 0, safeError_(error));
        results.push({source: item.tab, ok: false});
      }
    }

    const gaEnd = utcDateOffset_(-cfg.gaLagDays);
    const gaStart = utcDateOffset_(-(cfg.gaLagDays + days - 1));
    const gaConfigurations = [
      {tab: REBORNA_TABS.gaDaily, dimensions: ['date'], metrics: ['activeUsers', 'totalUsers', 'sessions', 'screenPageViews', 'engagedSessions']},
      {tab: REBORNA_TABS.gaPages, dimensions: ['date', 'landingPagePlusQueryString'], metrics: ['sessions', 'screenPageViews']},
      {tab: REBORNA_TABS.gaCountries, dimensions: ['date', 'country'], metrics: ['activeUsers', 'sessions']}
    ];
    for (const item of gaConfigurations) {
      try {
        const rows = fetchAnalytics_(cfg.gaProperty, gaStart, gaEnd, item.dimensions, item.metrics);
        replaceDateWindow_(ss.getSheetByName(item.tab), rows, gaStart);
        recordRun_(ss, item.tab, 'SUCCESS', gaEnd, rows.length, 'GA4 may undercount visitors who decline consent; no synthetic users added.');
        results.push({source: item.tab, ok: true});
      } catch (error) {
        recordRun_(ss, item.tab, 'ERROR', gaEnd, 0, safeError_(error));
        results.push({source: item.tab, ok: false});
      }
    }

    // Weekly GA4 totals are queried WITHOUT a date dimension so activeUsers
    // and totalUsers are genuinely distinct over each full seven-day period.
    // Summing daily users would overcount returning visitors.
    try {
      const weekday = new Date().getUTCDay();
      const mostRecentSundayOffset = weekday === 0 ? -7 : -weekday;
      const weeks = historical ? Math.min(20, Math.ceil(days / 7) + 1) : 3;
      const weeklyRows = [];
      for (let i = 0; i < weeks; i++) {
        const weekEnd = utcDateOffset_(mostRecentSundayOffset - 7 * i);
        const weekStart = shiftIsoDate_(weekEnd, -6);
        const figures = fetchAnalyticsWeekly_(cfg.gaProperty, weekStart, weekEnd);
        if (figures) weeklyRows.push([sheetDate_(weekStart), sheetDate_(weekEnd), ...figures]);
      }
      replaceWeeklyRows_(ss.getSheetByName(REBORNA_TABS.gaWeekly), weeklyRows);
      recordRun_(ss, REBORNA_TABS.gaWeekly, 'SUCCESS',
        utcDateOffset_(mostRecentSundayOffset), weeklyRows.length,
        'Unique active/total users queried directly for each whole week, not summed from daily users.');
      results.push({source: REBORNA_TABS.gaWeekly, ok: true});
    } catch (error) {
      recordRun_(ss, REBORNA_TABS.gaWeekly, 'ERROR', '', 0, safeError_(error));
      results.push({source: REBORNA_TABS.gaWeekly, ok: false});
    }

    const errors = results.filter(result => !result.ok).map(result => result.source);
    ss.getSheetByName(REBORNA_TABS.config).getRange('B10').setValue(
      errors.length ? 'PARTIAL — check Run Log: ' + errors.join(', ') :
        'CONNECTED — all 8 Google imports completed ' + Utilities.formatDate(new Date(), 'Europe/London', 'dd MMM yyyy HH:mm')
    );
    if (errors.length === results.length) {
      throw new Error('No Google source could be imported. Open Run Log; confirm your Google account has Search Console/GA4 access and both APIs are enabled.');
    }
  } finally {
    lock.releaseLock();
  }
}

function settings_(ss) {
  const values = ss.getSheetByName(REBORNA_TABS.config).getRange('A2:B8').getValues();
  const m = Object.fromEntries(values.map(([key, value]) => [String(key), value]));
  const positive = (key, fallback) => Math.max(1, Math.min(365, Math.floor(Number(m[key]) || fallback)));
  const gscProperty = String(m['Search Console property'] || '').trim();
  const gaProperty = String(m['GA4 property'] || '').trim();
  if (!gscProperty.startsWith('sc-domain:')) throw new Error('Config: set your canonical Search Console domain property.');
  if (!/^\d+$/.test(gaProperty)) throw new Error('Config: GA4 property must be a numeric property ID.');
  return {
    gscProperty,
    gaProperty,
    gscLagDays: positive('GSC complete-data lag (days)', 3),
    gaLagDays: positive('GA4 complete-data lag (days)', 1),
    historyDays: positive('First import history (days)', 120),
    refreshDays: positive('Daily refresh window (days)', 10)
  };
}

function fetchSearchConsole_(site, startDate, endDate, dimensions) {
  const endpoint = 'https://www.googleapis.com/webmasters/v3/sites/' +
    encodeURIComponent(site) + '/searchAnalytics/query';
  const rows = [];
  const limit = 25000;
  for (let offset = 0; offset <= 100000; offset += limit) {
    const payload = {
      startDate, endDate, dimensions, rowLimit: limit, startRow: offset,
      type: 'web', dataState: 'final'
    };
    const response = googlePost_(endpoint, payload);
    const batch = response.rows || [];
    for (const item of batch) {
      const keys = item.keys || [];
      const date = sheetDate_(keys[0]);
      const figures = [Number(item.clicks || 0), Number(item.impressions || 0),
        Number(item.ctr || 0), Number(item.position || 0)];
      rows.push(dimensions.length === 1 ? [date, ...figures] : [date, String(keys[1] || ''), ...figures]);
    }
    if (batch.length < limit) return rows;
  }
  throw new Error('Search Console row limit exceeded: reduce import window in Config.');
}

function fetchAnalytics_(property, startDate, endDate, dimensions, metrics) {
  const endpoint = 'https://analyticsdata.googleapis.com/v1beta/properties/' +
    encodeURIComponent(property) + ':runReport';
  const rows = [];
  const limit = 10000;
  for (let offset = 0; offset <= 100000; offset += limit) {
    const payload = {
      dateRanges: [{startDate, endDate}],
      dimensions: dimensions.map(name => ({name})),
      metrics: metrics.map(name => ({name})),
      limit: String(limit), offset: String(offset),
      keepEmptyRows: false
    };
    const response = googlePost_(endpoint, payload);
    const batch = response.rows || [];
    for (const item of batch) {
      const keys = (item.dimensionValues || []).map(entry => entry.value);
      const dateToken = String(keys[0] || '');
      const date = sheetDate_(dateToken.length === 8 ?
        dateToken.slice(0, 4) + '-' + dateToken.slice(4, 6) + '-' + dateToken.slice(6, 8) : dateToken);
      const figures = (item.metricValues || []).map(entry => Number(entry.value || 0));
      rows.push(dimensions.length === 1 ? [date, ...figures] : [date, String(keys[1] || ''), ...figures]);
    }
    if (batch.length < limit) return rows;
  }
  throw new Error('GA4 report exceeded row limit: reduce import window in Config.');
}

function fetchAnalyticsWeekly_(property, startDate, endDate) {
  const endpoint = 'https://analyticsdata.googleapis.com/v1beta/properties/' +
    encodeURIComponent(property) + ':runReport';
  const metrics = ['activeUsers', 'totalUsers', 'sessions', 'screenPageViews', 'engagedSessions'];
  const report = googlePost_(endpoint, {
    dateRanges: [{startDate, endDate}], metrics: metrics.map(name => ({name})),
    keepEmptyRows: false
  });
  if (!report.rows || !report.rows.length) return null;
  return (report.rows[0].metricValues || []).map(value => Number(value.value || 0));
}

function replaceWeeklyRows_(sheet, newRows) {
  if (!sheet) throw new Error('GA4 Weekly tab is missing.');
  const width = sheet.getLastColumn(), last = sheet.getLastRow();
  const previous = last > 1 ? sheet.getRange(2, 1, last - 1, width).getValues() : [];
  const replacedWeeks = new Set(newRows.map(row => normaliseSheetDate_(row[0])));
  const kept = previous.filter(row => row[0] && !replacedWeeks.has(normaliseSheetDate_(row[0])));
  const all = kept.concat(newRows).sort((a,b) => a[0].getTime() - b[0].getTime());
  if (last > 1) sheet.getRange(2, 1, last - 1, width).clearContent();
  if (all.length) {
    if (sheet.getMaxRows() < all.length + 1) {
      sheet.insertRowsAfter(sheet.getMaxRows(), all.length + 1 - sheet.getMaxRows());
    }
    sheet.getRange(2, 1, all.length, width).setValues(all);
    sheet.getRange(2, 1, all.length, 2).setNumberFormat('yyyy-mm-dd');
  }
}

function shiftIsoDate_(iso, days) {
  const date = new Date(iso + 'T12:00:00Z');
  date.setUTCDate(date.getUTCDate() + days);
  return Utilities.formatDate(date, 'Etc/UTC', 'yyyy-MM-dd');
}

function googlePost_(url, payload) {
  const token = ScriptApp.getOAuthToken();
  for (let attempt = 0; attempt < 4; attempt++) {
    const response = UrlFetchApp.fetch(url, {
      method: 'post', contentType: 'application/json',
      headers: {Authorization: 'Bearer ' + token},
      payload: JSON.stringify(payload), muteHttpExceptions: true
    });
    const status = response.getResponseCode();
    const body = response.getContentText();
    if (status >= 200 && status < 300) return JSON.parse(body || '{}');
    if ([429, 500, 502, 503].includes(status) && attempt < 3) {
      Utilities.sleep(1000 * Math.pow(2, attempt));
      continue;
    }
    let message = body.slice(0, 500);
    try { message = JSON.parse(body)?.error?.message || message; } catch (_) {}
    throw new Error('Google API HTTP ' + status + ': ' + message);
  }
  throw new Error('Google API did not respond.');
}

/** Replace just the refreshed date window. Rows older than the window are kept. */
function replaceDateWindow_(sheet, latestRows, startDate) {
  if (!sheet) throw new Error('A required source tab is missing from this workbook.');
  const width = sheet.getLastColumn();
  const last = sheet.getLastRow();
  const previous = last > 1 ? sheet.getRange(2, 1, last - 1, width).getValues() : [];
  const retained = previous.filter(row => row[0] && normaliseSheetDate_(row[0]) < startDate);
  const combined = retained.concat(latestRows)
    .filter(row => row[0] instanceof Date)
    .sort((a, b) => a[0].getTime() - b[0].getTime() || String(a[1]).localeCompare(String(b[1])));
  // Delete old contents without clearing header styles or formatting.
  if (last > 1) sheet.getRange(2, 1, last - 1, width).clearContent();
  if (combined.length) {
    if (sheet.getMaxRows() < combined.length + 1) {
      sheet.insertRowsAfter(sheet.getMaxRows(), combined.length + 1 - sheet.getMaxRows());
    }
    sheet.getRange(2, 1, combined.length, width).setValues(combined);
    sheet.getRange(2, 1, combined.length, 1).setNumberFormat('yyyy-mm-dd');
    if (sheet.getName().startsWith('GSC')) {
      const ctrColumn = width === 5 ? 4 : 5;
      const positionColumn = width === 5 ? 5 : 6;
      sheet.getRange(2, ctrColumn, combined.length, 1).setNumberFormat('0.00%');
      sheet.getRange(2, positionColumn, combined.length, 1).setNumberFormat('0.0');
    }
  }
}

function recordRun_(ss, source, result, through, count, note) {
  const sheet = ss.getSheetByName(REBORNA_TABS.log);
  sheet.appendRow([source, result, new Date(), through, count, note]);
  sheet.getRange(sheet.getLastRow(), 3).setNumberFormat('yyyy-mm-dd hh:mm');
}
function safeError_(error) {return String(error && error.message || error).slice(0, 700);}
function utcDateOffset_(offset) {
  const date = new Date();
  const utc = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate() + offset));
  return Utilities.formatDate(utc, 'Etc/UTC', 'yyyy-MM-dd');
}
function sheetDate_(iso) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(iso || ''))) throw new Error('Unexpected analytics date: ' + iso);
  return new Date(iso + 'T12:00:00Z');
}
function normaliseSheetDate_(value) {
  if (value instanceof Date) return Utilities.formatDate(value, 'Etc/UTC', 'yyyy-MM-dd');
  return String(value).slice(0, 10);
}
