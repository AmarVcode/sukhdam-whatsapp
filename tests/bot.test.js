const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { CompactVectorStore } = require('../src/vectorStore');
const { StateStore, isWithinSchedule } = require('../src/stateStore');
const { extractLeadSignals, getNextQuestion, buildSystemPrompt, buildFallbackReply } = require('../src/salesAgent');
const { isIgnoredJid, isDirectUserMessage } = require('../src/whatsappService');
const { createApp } = require('../src/server');

const CATALOG_PATH = path.resolve(__dirname, '../data/catalog.json');

test('CompactVectorStore builds and retrieves exact SKUs and box packaging docs', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fs-vec-'));
  const vecPath = path.join(tmpDir, 'vectors.json');
  const store = new CompactVectorStore(vecPath);
  const stats = store.buildFromCatalog(CATALOG_PATH);

  assert.ok(stats.count >= 60, 'Expected >= 60 indexed documents (53 products + founder/company/FAQs)');
  assert.ok(stats.bytes < 600 * 1024, 'Expected compact vector file < 600 KB');

  const m501Hits = store.search('Tell me about M501 price and box size', 3);
  assert.equal(m501Hits[0].sku, 'M501');

  const l360Hits = store.search('Tell me about L360-W', 3);
  assert.equal(l360Hits[0].sku, 'L360-W');

  const founderHits = store.search('Who is the founder of Fonestand and how many patents?', 3);
  assert.ok(founderHits.some((h) => h.id === 'founder-profile'));

  const boxHits = store.search('Normal Single-Color Box vs Special Four-Color Box branding', 4);
  assert.ok(boxHits.some((h) => h.id === 'packaging-box-types'));

  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test('Schedule evaluation supports same-day, overnight, and day-of-week rules', () => {
  // 2026-12-02T10:30:00Z = 16:00 IST (Wednesday)
  const sampleDate = new Date('2026-12-02T10:30:00Z');

  const insideDay = isWithinSchedule(
    {
      scheduleEnabled: true,
      startTime: '09:00',
      stopTime: '21:00',
      timezone: 'Asia/Kolkata',
      activeDays: [0, 1, 2, 3, 4, 5, 6],
    },
    sampleDate
  );
  assert.equal(insideDay.active, true);

  const outsideDay = isWithinSchedule(
    {
      scheduleEnabled: true,
      startTime: '17:00',
      stopTime: '21:00',
      timezone: 'Asia/Kolkata',
      activeDays: [0, 1, 2, 3, 4, 5, 6],
    },
    sampleDate
  );
  assert.equal(outsideDay.active, false);

  // Overnight window 22:00 -> 06:00 at 23:00 IST (17:30Z)
  const lateNight = new Date('2026-12-02T17:30:00Z');
  const insideOvernight = isWithinSchedule(
    {
      scheduleEnabled: true,
      startTime: '22:00',
      stopTime: '06:00',
      timezone: 'Asia/Kolkata',
      activeDays: [0, 1, 2, 3, 4, 5, 6],
    },
    lateNight
  );
  assert.equal(insideOvernight.active, true);

  // Disabled weekday (Wednesday = 3 excluded)
  const wrongWeekday = isWithinSchedule(
    {
      scheduleEnabled: true,
      startTime: '09:00',
      stopTime: '21:00',
      timezone: 'Asia/Kolkata',
      activeDays: [1, 2],
    },
    sampleDate
  );
  assert.equal(wrongWeekday.active, false);
});

test('StateStore enforces connection + botEnabled + schedule for effectiveActive', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fs-state-'));
  const store = new StateStore(tmpDir);

  assert.equal(store.getEffectiveStatus('disconnected').effectiveActive, false);
  assert.equal(store.getEffectiveStatus('connected').effectiveActive, true);

  store.updateSettings({ botEnabled: false });
  assert.equal(store.getEffectiveStatus('connected').effectiveActive, false);

  store.updateSettings({ botEnabled: true, scheduleEnabled: true, startTime: '00:00', stopTime: '00:01' });
  const nowNoonUtc = new Date('2026-12-02T12:00:00Z');
  assert.equal(store.getEffectiveStatus('connected', nowNoonUtc).effectiveActive, false);

  // Verify bounded LRU cache never exceeds 30 active chats
  for (let i = 0; i < 45; i += 1) {
    store.appendMessage(`9190000000${i}@s.whatsapp.net`, 'user', 'hello');
  }
  assert.ok(store.activeChats.size <= 30, `Expected <= 30 active chats, got ${store.activeChats.size}`);

  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test('extractLeadSignals captures SKU, quantity, box type, box branding, and PDF requests', () => {
  const s1 = extractLeadSignals('Send price list and brochure for 1000 pcs of M501 in special four-color box with box branding');
  assert.deepEqual(s1.interestedProducts, ['M501']);
  assert.equal(s1.quantity, 1000);
  assert.equal(s1.boxType, 'Special Four-Color Box');
  assert.equal(s1.boxBranding, 'Yes');
  assert.equal(s1.requestedPriceList, true);
  assert.equal(s1.requestedBrochure, true);

  const s2 = extractLeadSignals('Normal single-color box, no box branding');
  assert.equal(s2.boxType, 'Normal Single-Color Box');
  assert.equal(s2.boxBranding, 'No');

  const s3 = extractLeadSignals('Is M501 available in ready stock?');
  assert.equal(s3.askedAvailability, true);

  const s4 = extractLeadSignals('I am a reseller buying periodically, and I am a first time buyer');
  assert.equal(s4.buyerType, 'Reseller');
  assert.equal(s4.buyingFrequency, 'Periodic / Recurring Buyer');
  assert.equal(s4.firstTimeBuyer, 'Yes');

  const s5 = extractLeadSignals('We are an Original Equipment Manufacturer, one-time buyer, ordered before');
  assert.equal(s5.buyerType, 'OEM (Original Equipment Manufacturer)');
  assert.equal(s5.buyingFrequency, 'One-Time Buyer');
  assert.equal(s5.firstTimeBuyer, 'No');

  const s6 = extractLeadSignals('special', { lastPromptedFor: 'boxType' });
  assert.equal(s6.boxType, 'Special Four-Color Box');

  const s7 = extractLeadSignals('I want a sample piece');
  assert.equal(s7.askedSample, true);

  const sampleFallback = buildFallbackReply({
    userText: 'I want a sample',
    lead: { interestedProducts: [], messages: [{ role: 'user', content: 'I want a sample' }] },
    retrievedDocs: [],
    settings: {
      priceListUrl: 'https://fonestand.com/price-list.pdf',
      brochureUrl: 'https://fonestand.com/brouchure.pdf',
    },
    askedSample: true,
  });
  assert.match(sampleFallback, /1 piece sample at ₹350 \+ GST/i);

  const inquirySummary = buildFallbackReply({
    userText: 'Yes',
    lead: {
      interestedProducts: ['M402'],
      userNeeds: 'M402',
      quantity: 1000,
      boxType: 'Normal Single-Color Box',
      boxBranding: 'Yes',
      buyerType: 'Reseller',
      buyingFrequency: 'Periodic / Recurring Buyer',
      firstTimeBuyer: 'Yes',
      messages: [{ role: 'user', content: 'Yes' }, { role: 'assistant', content: 'q' }],
    },
    retrievedDocs: [],
    settings: {
      priceListUrl: 'https://fonestand.com/price-list.pdf',
      brochureUrl: 'https://fonestand.com/brouchure.pdf',
    },
  });
  assert.match(inquirySummary, /Inquiry Summary:/i);
  assert.match(inquirySummary, /Our team will get in touch with you/i);
  assert.doesNotMatch(inquirySummary, /\border\b/i);

  const nextQ0 = getNextQuestion({});
  assert.equal(nextQ0.key, 'userNeeds');
  const nextQ1 = getNextQuestion({ userNeeds: 'corporate gifting', quantity: 500 });
  assert.equal(nextQ1.key, 'boxType');
  const nextQ2 = getNextQuestion({ userNeeds: 'M501', quantity: 500, boxType: 'Normal Single-Color Box', boxBranding: 'Yes' });
  assert.equal(nextQ2.key, 'buyerType');

  const prompt = buildSystemPrompt({
    settings: {
      websiteUrl: 'https://fonestand.com',
      priceListUrl: 'https://fonestand.com/price-list.pdf',
      brochureUrl: 'https://fonestand.com/brouchure.pdf',
    },
    lead: { interestedProducts: ['M501'] },
    retrievedDocs: [],
    askedAvailability: true,
  });
  assert.match(prompt, /STOCK \/ AVAILABILITY/i);

  const fallback = buildFallbackReply({
    userText: 'Is M501 available in stock?',
    lead: { interestedProducts: ['M501'], messages: [{ role: 'user', content: 'Is M501 available in stock?' }] },
    retrievedDocs: [],
    settings: {
      priceListUrl: 'https://fonestand.com/price-list.pdf',
      brochureUrl: 'https://fonestand.com/brouchure.pdf',
    },
    askedAvailability: true,
  });
  assert.match(fallback, /check stock and get back/i);
  assert.match(fallback, /drop your requirement/i);
  assert.equal((fallback.match(/\?/g) || []).length, 1);
});

test('Express API serves health, state, toggle, and schedule endpoints under 400MB', async () => {
  const { app } = createApp();
  const server = app.listen(0);
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    const healthRes = await fetch(`${baseUrl}/health`);
    assert.equal(healthRes.status, 200);
    const health = await healthRes.json();
    assert.equal(health.ok, true);
    assert.ok(health.memory.rssMb < 400, `Expected RSS < 400MB, got ${health.memory.rssMb}MB`);

    const toggleRes = await fetch(`${baseUrl}/api/bot/toggle`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ enabled: false }),
    });
    const toggleData = await toggleRes.json();
    assert.equal(toggleData.ok, true);
    assert.equal(toggleData.settings.botEnabled, false);

    // Restore botEnabled: true
    await fetch(`${baseUrl}/api/bot/toggle`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ enabled: true }),
    });

    const schedRes = await fetch(`${baseUrl}/api/schedule`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        scheduleEnabled: true,
        startTime: '09:30',
        stopTime: '20:30',
        timezone: 'Asia/Kolkata',
        activeDays: [1, 2, 3, 4, 5, 6],
      }),
    });
    const schedData = await schedRes.json();
    assert.equal(schedData.ok, true);
    assert.equal(schedData.settings.startTime, '09:30');
    assert.equal(schedData.settings.stopTime, '20:30');

    const stateRes = await fetch(`${baseUrl}/api/state`);
    const stateData = await stateRes.json();
    assert.equal('leads' in stateData, false);
    assert.equal('logs' in stateData, false);

    const chatRes = await fetch(`${baseUrl}/api/chat/test`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ message: 'Send brochure' }),
    });
    const chatData = await chatRes.json();
    assert.equal(chatData.ok, true);
    assert.ok(chatData.reply.length > 0);

    const resetRes = await fetch(`${baseUrl}/api/chat/test/reset`, { method: 'POST' });
    const resetData = await resetRes.json();
    assert.equal(resetData.ok, true);

    // Reset schedule back to default 24/7 for clean state
    await fetch(`${baseUrl}/api/schedule`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        scheduleEnabled: false,
        startTime: '09:00',
        stopTime: '21:00',
        timezone: 'Asia/Kolkata',
        activeDays: [0, 1, 2, 3, 4, 5, 6],
      }),
    });
  } finally {
    server.close();
  }
});

test('Group, broadcast, newsletter, and participant messages are strictly ignored', () => {
  assert.equal(isIgnoredJid('120363022222222@g.us'), true);
  assert.equal(isIgnoredJid('status@broadcast'), true);
  assert.equal(isIgnoredJid('12345@newsletter'), true);
  assert.equal(isIgnoredJid('919309493547@s.whatsapp.net'), false);

  assert.equal(
    isDirectUserMessage({ key: { remoteJid: '120363022222222@g.us', fromMe: false } }),
    false
  );
  assert.equal(
    isDirectUserMessage({
      key: { remoteJid: '919309493547@s.whatsapp.net', participant: '919000000001@s.whatsapp.net', fromMe: false },
    }),
    false
  );
  assert.equal(
    isDirectUserMessage({ key: { remoteJid: '919309493547@s.whatsapp.net', fromMe: true } }),
    false
  );
  assert.equal(
    isDirectUserMessage({ key: { remoteJid: '919309493547@s.whatsapp.net', fromMe: false } }),
    true
  );
});
