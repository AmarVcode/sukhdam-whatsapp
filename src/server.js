const path = require('path');
const express = require('express');
const config = require('./config');
const { CompactVectorStore } = require('./vectorStore');
const { StateStore } = require('./stateStore');
const { SalesAgent } = require('./salesAgent');
const { WhatsAppService } = require('./whatsappService');

function getMemoryStats() {
  const mem = process.memoryUsage();
  const rssMb = Number((mem.rss / (1024 * 1024)).toFixed(1));
  const heapUsedMb = Number((mem.heapUsed / (1024 * 1024)).toFixed(1));
  return {
    rssMb,
    heapUsedMb,
    limitMb: config.maxMemoryMb,
    withinLimit: rssMb < config.maxMemoryMb,
  };
}

function createApp() {
  const app = express();
  app.use(express.json({ limit: '256kb' }));

  const catalogPath = path.join(config.dataDir, 'catalog.json');
  const vectorPath = path.join(config.dataDir, 'vectors.json');

  const vectorStore = new CompactVectorStore(vectorPath);
  vectorStore.ensureLoaded(catalogPath);

  const stateStore = new StateStore(config.dataDir);
  const salesAgent = new SalesAgent({ vectorStore, stateStore });
  const whatsappService = new WhatsAppService({
    authDir: config.authDir,
    stateStore,
    salesAgent,
  });

  const sseClients = new Set();

  function buildDashboardPayload() {
    const wa = whatsappService.getSnapshot();
    const effective = stateStore.getEffectiveStatus(wa.status);
    return {
      whatsapp: wa,
      effective,
      settings: stateStore.settings,
      memory: getMemoryStats(),
      vectorCount: vectorStore.records.length,
    };
  }

  function broadcastState() {
    if (sseClients.size === 0) return;
    const payload = `data: ${JSON.stringify(buildDashboardPayload())}\n\n`;
    for (const res of sseClients) {
      res.write(payload);
    }
  }

  whatsappService.on('update', broadcastState);

  const scheduleTicker = setInterval(broadcastState, 30000);
  scheduleTicker.unref();

  app.get('/health', (_req, res) => {
    const mem = getMemoryStats();
    res.json({
      ok: true,
      service: 'fonestand-whatsapp-bot',
      whatsappStatus: whatsappService.status,
      vectors: vectorStore.records.length,
      memory: mem,
    });
  });

  app.get('/api/state', (_req, res) => {
    res.json(buildDashboardPayload());
  });

  app.get('/api/events', (req, res) => {
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders();

    sseClients.add(res);
    res.write(`data: ${JSON.stringify(buildDashboardPayload())}\n\n`);

    const keepAlive = setInterval(() => {
      res.write(': ping\n\n');
    }, 20000);

    req.on('close', () => {
      clearInterval(keepAlive);
      sseClients.delete(res);
    });
  });

  app.post('/api/whatsapp/connect', async (_req, res) => {
    const snapshot = await whatsappService.connect();
    broadcastState();
    res.json({ ok: true, whatsapp: snapshot });
  });

  app.post('/api/whatsapp/disconnect', async (req, res) => {
    const clearAuth = Boolean(req.body?.clearAuth);
    const snapshot = await whatsappService.disconnect(clearAuth);
    broadcastState();
    res.json({ ok: true, whatsapp: snapshot });
  });

  app.post('/api/bot/toggle', (req, res) => {
    const enabled = Boolean(req.body?.enabled);
    const settings = stateStore.updateSettings({ botEnabled: enabled });
    broadcastState();
    res.json({ ok: true, settings, effective: stateStore.getEffectiveStatus(whatsappService.status) });
  });

  app.post('/api/schedule', (req, res) => {
    const settings = stateStore.updateSettings({
      scheduleEnabled: Boolean(req.body?.scheduleEnabled),
      startTime: req.body?.startTime,
      stopTime: req.body?.stopTime,
      timezone: req.body?.timezone,
      activeDays: req.body?.activeDays,
      offHoursReplyEnabled: Boolean(req.body?.offHoursReplyEnabled),
      offHoursMessage: req.body?.offHoursMessage,
    });
    broadcastState();
    res.json({ ok: true, settings, effective: stateStore.getEffectiveStatus(whatsappService.status) });
  });

  app.post('/api/chat/test', async (req, res) => {
    const message = String(req.body?.message || '').trim();
    if (!message) {
      return res.status(400).json({ ok: false, error: 'Message is required' });
    }
    const result = await salesAgent.generateReply({
      jid: 'web-test@s.whatsapp.net',
      name: String(req.body?.name || 'Test Buyer'),
      text: message,
    });
    res.json({ ok: true, reply: result.reply, usedGroq: result.usedGroq });
  });

  app.post('/api/chat/test/reset', (_req, res) => {
    stateStore.resetLead('web-test@s.whatsapp.net');
    res.json({ ok: true });
  });

  const publicDir = path.resolve(__dirname, '../public');
  app.use(express.static(publicDir));

  app.get('*', (_req, res) => {
    res.sendFile(path.join(publicDir, 'index.html'));
  });

  return { app, whatsappService, stateStore, vectorStore, salesAgent };
}

if (require.main === module) {
  const { app, whatsappService } = createApp();
  app.listen(config.port, '0.0.0.0', () => {
    console.log(`Fonestand WhatsApp Bot server listening on http://localhost:${config.port}`);
    if (whatsappService.hasSavedSession()) {
      console.log('Saved WhatsApp session detected — auto-reconnecting...');
      whatsappService.connect().catch((err) => {
        console.error('Auto-reconnect failed:', err.message);
      });
    }
  });
}

module.exports = { createApp, getMemoryStats };
