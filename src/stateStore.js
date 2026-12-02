const fs = require('fs');
const path = require('path');
const config = require('./config');

const WEEKDAY_MAP = {
  Sun: 0,
  Mon: 1,
  Tue: 2,
  Wed: 3,
  Thu: 4,
  Fri: 5,
  Sat: 6,
};

const MAX_LEADS = 200;
const MAX_HISTORY_PER_LEAD = 14;

function parseTimeToMinutes(hhmm) {
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(hhmm || '').trim());
  if (!m) return null;
  const h = Number(m[1]);
  const min = Number(m[2]);
  if (h < 0 || h > 23 || min < 0 || min > 59) return null;
  return h * 60 + min;
}

function getZonedTimeParts(date, timeZone) {
  let tz = timeZone || 'Asia/Kolkata';
  let formatter;
  try {
    formatter = new Intl.DateTimeFormat('en-US', {
      timeZone: tz,
      weekday: 'short',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    });
  } catch {
    tz = 'UTC';
    formatter = new Intl.DateTimeFormat('en-US', {
      timeZone: tz,
      weekday: 'short',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    });
  }

  const parts = formatter.formatToParts(date);
  const byType = {};
  for (const p of parts) {
    byType[p.type] = p.value;
  }
  const hour = Number(byType.hour === '24' ? '0' : byType.hour);
  const minute = Number(byType.minute || '0');
  const day = WEEKDAY_MAP[byType.weekday] ?? date.getUTCDay();
  return {
    timezone: tz,
    day,
    hour,
    minute,
    minutesOfDay: hour * 60 + minute,
    hhmm: `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`,
  };
}

function isWithinSchedule(settings, now = new Date()) {
  if (!settings.scheduleEnabled) {
    return { active: true, reason: 'Schedule disabled (always active when ON)' };
  }

  const zoned = getZonedTimeParts(now, settings.timezone);
  const activeDays = Array.isArray(settings.activeDays) ? settings.activeDays : [0, 1, 2, 3, 4, 5, 6];
  if (!activeDays.includes(zoned.day)) {
    return {
      active: false,
      reason: `Outside active days (${zoned.hhmm} ${zoned.timezone})`,
      zoned,
    };
  }

  const startMin = parseTimeToMinutes(settings.startTime);
  const stopMin = parseTimeToMinutes(settings.stopTime);
  if (startMin === null || stopMin === null) {
    return { active: true, reason: 'Invalid schedule format; defaulting to active', zoned };
  }

  if (startMin === stopMin) {
    return { active: true, reason: `24h schedule (${zoned.hhmm} ${zoned.timezone})`, zoned };
  }

  let inWindow;
  if (startMin < stopMin) {
    inWindow = zoned.minutesOfDay >= startMin && zoned.minutesOfDay < stopMin;
  } else {
    // Overnight schedule, e.g., 22:00 -> 06:00
    inWindow = zoned.minutesOfDay >= startMin || zoned.minutesOfDay < stopMin;
  }

  return {
    active: inWindow,
    reason: inWindow
      ? `Inside active window ${settings.startTime}–${settings.stopTime} (${zoned.timezone})`
      : `Outside window ${settings.startTime}–${settings.stopTime} (currently ${zoned.hhmm} ${zoned.timezone})`,
    zoned,
  };
}

class StateStore {
  constructor(dataDir) {
    this.dataDir = dataDir;
    this.stateFile = path.join(dataDir, 'runtime-state.json');
    this.leadsFile = path.join(dataDir, 'leads.json');
    this.logs = [];

    this.settings = {
      botEnabled: true,
      scheduleEnabled: false,
      startTime: '09:00',
      stopTime: '21:00',
      timezone: config.timezone || 'Asia/Kolkata',
      activeDays: [0, 1, 2, 3, 4, 5, 6],
      brochureUrl: config.brochureUrl,
      priceListUrl: config.priceListUrl,
      websiteUrl: config.websiteUrl,
      offHoursReplyEnabled: false,
      offHoursMessage:
        'Thanks for messaging Fonestand! Our automated sales desk is currently offline. Please share your requirement and our team will reply during working hours, or visit https://fonestand.com.',
    };

    this.leads = {};
    this.load();
  }

  load() {
    fs.mkdirSync(this.dataDir, { recursive: true });
    if (fs.existsSync(this.stateFile)) {
      try {
        const saved = JSON.parse(fs.readFileSync(this.stateFile, 'utf8'));
        this.settings = { ...this.settings, ...saved };
      } catch {
        // Keep defaults if corrupted
      }
    }
    if (fs.existsSync(this.leadsFile)) {
      try {
        this.leads = JSON.parse(fs.readFileSync(this.leadsFile, 'utf8')) || {};
      } catch {
        this.leads = {};
      }
    }
  }

  saveSettings() {
    fs.mkdirSync(this.dataDir, { recursive: true });
    fs.writeFileSync(this.stateFile, JSON.stringify(this.settings, null, 2), 'utf8');
  }

  saveLeads() {
    fs.mkdirSync(this.dataDir, { recursive: true });
    const keys = Object.keys(this.leads);
    if (keys.length > MAX_LEADS) {
      keys
        .sort((a, b) => (this.leads[a].updatedAt || 0) - (this.leads[b].updatedAt || 0))
        .slice(0, keys.length - MAX_LEADS)
        .forEach((k) => delete this.leads[k]);
    }
    fs.writeFileSync(this.leadsFile, JSON.stringify(this.leads, null, 2), 'utf8');
  }

  updateSettings(patch) {
    const next = { ...this.settings };
    if (typeof patch.botEnabled === 'boolean') next.botEnabled = patch.botEnabled;
    if (typeof patch.scheduleEnabled === 'boolean') next.scheduleEnabled = patch.scheduleEnabled;
    if (typeof patch.startTime === 'string' && parseTimeToMinutes(patch.startTime) !== null) {
      next.startTime = patch.startTime;
    }
    if (typeof patch.stopTime === 'string' && parseTimeToMinutes(patch.stopTime) !== null) {
      next.stopTime = patch.stopTime;
    }
    if (typeof patch.timezone === 'string' && patch.timezone.trim()) {
      next.timezone = patch.timezone.trim();
    }
    if (Array.isArray(patch.activeDays)) {
      next.activeDays = patch.activeDays
        .map(Number)
        .filter((d) => Number.isInteger(d) && d >= 0 && d <= 6);
    }
    if (typeof patch.brochureUrl === 'string' && patch.brochureUrl.trim()) {
      next.brochureUrl = patch.brochureUrl.trim();
    }
    if (typeof patch.priceListUrl === 'string' && patch.priceListUrl.trim()) {
      next.priceListUrl = patch.priceListUrl.trim();
    }
    if (typeof patch.offHoursReplyEnabled === 'boolean') {
      next.offHoursReplyEnabled = patch.offHoursReplyEnabled;
    }
    if (typeof patch.offHoursMessage === 'string' && patch.offHoursMessage.trim()) {
      next.offHoursMessage = patch.offHoursMessage.trim();
    }

    this.settings = next;
    this.saveSettings();
    return this.settings;
  }

  getEffectiveStatus(waStatus, now = new Date()) {
    const schedule = isWithinSchedule(this.settings, now);
    if (waStatus !== 'connected') {
      return {
        effectiveActive: false,
        statusLabel: 'Waiting for WhatsApp connection',
        reason: 'Connect WhatsApp via QR scan first',
        schedule,
      };
    }
    if (!this.settings.botEnabled) {
      return {
        effectiveActive: false,
        statusLabel: 'Paused (Manual OFF)',
        reason: 'Bot toggle is switched OFF',
        schedule,
      };
    }
    if (!schedule.active) {
      return {
        effectiveActive: false,
        statusLabel: 'Paused (Outside Schedule)',
        reason: schedule.reason,
        schedule,
      };
    }
    return {
      effectiveActive: true,
      statusLabel: 'Active & Replying',
      reason: schedule.reason,
      schedule,
    };
  }

  getOrCreateLead(jid, name = '') {
    if (!this.leads[jid]) {
      const phone = String(jid).split('@')[0].split(':')[0];
      this.leads[jid] = {
        jid,
        phone,
        name: name || '',
        interestedProducts: [],
        quantity: null,
        boxType: null,
        boxBranding: null,
        standBranding: null,
        requestedBrochure: false,
        requestedPriceList: false,
        messages: [],
        updatedAt: Date.now(),
      };
    } else if (name && !this.leads[jid].name) {
      this.leads[jid].name = name;
    }
    return this.leads[jid];
  }

  appendMessage(jid, role, content, name = '') {
    const lead = this.getOrCreateLead(jid, name);
    lead.messages.push({ role, content, ts: Date.now() });
    if (lead.messages.length > MAX_HISTORY_PER_LEAD) {
      lead.messages = lead.messages.slice(-MAX_HISTORY_PER_LEAD);
    }
    lead.updatedAt = Date.now();
    this.saveLeads();
    return lead;
  }

  updateLeadFields(jid, updates) {
    const lead = this.getOrCreateLead(jid);
    if (Array.isArray(updates.interestedProducts) && updates.interestedProducts.length > 0) {
      const merged = new Set([...(lead.interestedProducts || []), ...updates.interestedProducts]);
      lead.interestedProducts = Array.from(merged).slice(0, 8);
    }
    for (const field of ['quantity', 'boxType', 'boxBranding', 'standBranding']) {
      if (updates[field] !== undefined && updates[field] !== null) {
        lead[field] = updates[field];
      }
    }
    if (updates.requestedBrochure) lead.requestedBrochure = true;
    if (updates.requestedPriceList) lead.requestedPriceList = true;
    lead.updatedAt = Date.now();
    this.saveLeads();
    return lead;
  }

  resetLead(jid) {
    delete this.leads[jid];
    this.saveLeads();
  }

  listLeads() {
    return Object.values(this.leads)
      .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0))
      .map((l) => ({
        jid: l.jid,
        phone: l.phone,
        name: l.name || l.phone,
        interestedProducts: l.interestedProducts || [],
        quantity: l.quantity,
        boxType: l.boxType,
        boxBranding: l.boxBranding,
        standBranding: l.standBranding,
        requestedBrochure: l.requestedBrochure,
        requestedPriceList: l.requestedPriceList,
        lastMessage: l.messages?.length ? l.messages[l.messages.length - 1] : null,
        messageCount: l.messages?.length || 0,
        updatedAt: l.updatedAt,
      }));
  }

  addLog(level, message, meta = {}) {
    this.logs.unshift({
      ts: new Date().toISOString(),
      level,
      message,
      meta,
    });
    if (this.logs.length > 80) {
      this.logs.length = 80;
    }
  }
}

module.exports = {
  StateStore,
  isWithinSchedule,
  getZonedTimeParts,
  parseTimeToMinutes,
};
