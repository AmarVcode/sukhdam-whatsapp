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

// Keep active chat memory bounded for <400MB Render hosting
const MAX_ACTIVE_CHATS = 30;
const MAX_HISTORY_PER_CHAT = 16;
const CHAT_TTL_MS = 2 * 60 * 60 * 1000;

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

    // Ephemeral bounded LRU cache for active conversation turns only
    this.activeChats = new Map();
    this.load();
  }

  load() {
    fs.mkdirSync(this.dataDir, { recursive: true });
    if (fs.existsSync(this.stateFile)) {
      try {
        const saved = JSON.parse(fs.readFileSync(this.stateFile, 'utf8'));
        this.settings = {
          ...this.settings,
          ...saved,
          brochureUrl: config.brochureUrl,
          priceListUrl: config.priceListUrl,
          websiteUrl: config.websiteUrl,
        };
      } catch {
        // Keep defaults if corrupted
      }
    }
  }

  saveSettings() {
    fs.mkdirSync(this.dataDir, { recursive: true });
    fs.writeFileSync(this.stateFile, JSON.stringify(this.settings, null, 2), 'utf8');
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

  pruneExpiredChats(now = Date.now()) {
    for (const [jid, chat] of this.activeChats.entries()) {
      if (now - chat.updatedAt > CHAT_TTL_MS) {
        this.activeChats.delete(jid);
      }
    }
    while (this.activeChats.size > MAX_ACTIVE_CHATS) {
      const oldestKey = this.activeChats.keys().next().value;
      this.activeChats.delete(oldestKey);
    }
  }

  getOrCreateLead(jid, name = '') {
    const now = Date.now();
    let chat = this.activeChats.get(jid);
    if (chat && now - chat.updatedAt > CHAT_TTL_MS) {
      this.activeChats.delete(jid);
      chat = null;
    }

    if (!chat) {
      chat = {
        jid,
        name: name || '',
        userNeeds: null,
        interestedProducts: [],
        quantity: null,
        boxType: null,
        boxBranding: null,
        standBranding: null,
        buyerType: null,
        buyingFrequency: null,
        firstTimeBuyer: null,
        lastPromptedFor: null,
        messages: [],
        updatedAt: now,
      };
      this.activeChats.set(jid, chat);
      this.pruneExpiredChats(now);
    } else {
      if (name && !chat.name) chat.name = name;
      // Refresh LRU insertion order
      this.activeChats.delete(jid);
      chat.updatedAt = now;
      this.activeChats.set(jid, chat);
    }

    return chat;
  }

  appendMessage(jid, role, content, name = '') {
    const chat = this.getOrCreateLead(jid, name);
    chat.messages.push({ role, content });
    if (chat.messages.length > MAX_HISTORY_PER_CHAT) {
      chat.messages = chat.messages.slice(-MAX_HISTORY_PER_CHAT);
    }
    chat.updatedAt = Date.now();
    return chat;
  }

  updateLeadFields(jid, updates) {
    const chat = this.getOrCreateLead(jid);
    if (Array.isArray(updates.interestedProducts) && updates.interestedProducts.length > 0) {
      const merged = new Set([...(chat.interestedProducts || []), ...updates.interestedProducts]);
      chat.interestedProducts = Array.from(merged).slice(0, 6);
    }
    for (const field of [
      'userNeeds',
      'quantity',
      'boxType',
      'boxBranding',
      'standBranding',
      'buyerType',
      'buyingFrequency',
      'firstTimeBuyer',
    ]) {
      if (updates[field] !== undefined && updates[field] !== null) {
        chat[field] = updates[field];
      }
    }
    chat.updatedAt = Date.now();
    return chat;
  }

  resetLead(jid) {
    this.activeChats.delete(jid);
  }

  addLog(level, message) {
    if (level === 'error' || level === 'warn') {
      console[level](`[${level.toUpperCase()}] ${message}`);
    }
  }
}

module.exports = {
  StateStore,
  isWithinSchedule,
  getZonedTimeParts,
  parseTimeToMinutes,
};
