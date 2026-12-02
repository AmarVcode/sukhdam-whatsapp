const fs = require('fs');
const path = require('path');
const EventEmitter = require('events');
const pino = require('pino');
const QRCode = require('qrcode');
const {
  default: makeWASocket,
  useMultiFileAuthState,
  DisconnectReason,
  fetchLatestBaileysVersion,
  Browsers,
} = require('@whiskeysockets/baileys');

function isIgnoredJid(jid) {
  if (!jid || typeof jid !== 'string') return true;
  if (jid.endsWith('@g.us')) return true;
  if (jid === 'status@broadcast' || jid.endsWith('@broadcast')) return true;
  if (jid.endsWith('@newsletter') || jid.endsWith('@call')) return true;
  return !(jid.endsWith('@s.whatsapp.net') || jid.endsWith('@lid'));
}

function isDirectUserMessage(msg) {
  const key = msg?.key;
  if (!key || key.fromMe) return false;
  if (key.participant) return false; // Group / community participant message
  return !isIgnoredJid(key.remoteJid);
}

function extractTextFromMessage(msg) {
  const m = msg?.message;
  if (!m) return '';
  if (m.conversation) return m.conversation;
  if (m.extendedTextMessage?.text) return m.extendedTextMessage.text;
  if (m.imageMessage?.caption) return m.imageMessage.caption;
  if (m.videoMessage?.caption) return m.videoMessage.caption;
  if (m.documentMessage?.caption) return m.documentMessage.caption;
  if (m.buttonsResponseMessage?.selectedDisplayText) return m.buttonsResponseMessage.selectedDisplayText;
  if (m.listResponseMessage?.title) return m.listResponseMessage.title;
  return '';
}

class WhatsAppService extends EventEmitter {
  constructor({ authDir, stateStore, salesAgent }) {
    super();
    this.authDir = authDir;
    this.stateStore = stateStore;
    this.salesAgent = salesAgent;

    this.sock = null;
    this.status = 'disconnected'; // disconnected | connecting | qr | connected
    this.qrDataUrl = null;
    this.qrRaw = null;
    this.connectedUser = null;
    this.lastError = null;
    this.manualDisconnect = false;
    this.reconnectTimer = null;
    this.jidQueues = new Map();
    this.offHoursNotified = new Map();
  }

  hasSavedSession() {
    return fs.existsSync(path.join(this.authDir, 'creds.json'));
  }

  getSnapshot() {
    return {
      status: this.status,
      qrDataUrl: this.qrDataUrl,
      connectedUser: this.connectedUser,
      lastError: this.lastError,
      hasSavedSession: this.hasSavedSession(),
    };
  }

  emitUpdate() {
    this.emit('update', this.getSnapshot());
  }

  async connect() {
    if (this.status === 'connecting' || this.status === 'connected' || this.status === 'qr') {
      if (this.sock) return this.getSnapshot();
    }

    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }

    this.manualDisconnect = false;
    this.lastError = null;
    this.status = 'connecting';
    this.qrDataUrl = null;
    this.emitUpdate();

    try {
      fs.mkdirSync(this.authDir, { recursive: true });
      const { state, saveCreds } = await useMultiFileAuthState(this.authDir);

      let version;
      try {
        const latest = await fetchLatestBaileysVersion();
        version = latest.version;
      } catch {
        version = undefined;
      }

      const sock = makeWASocket({
        ...(version ? { version } : {}),
        auth: state,
        logger: pino({ level: 'silent' }),
        browser: Browsers.ubuntu('Chrome'),
        printQRInTerminal: false,
        syncFullHistory: false,
        markOnlineOnConnect: false,
        generateHighQualityLinkPreview: false,
        shouldIgnoreJid: isIgnoredJid,
      });

      this.sock = sock;

      sock.ev.on('creds.update', saveCreds);

      sock.ev.on('connection.update', async (update) => {
        if (this.sock !== sock) return;
        const { connection, lastDisconnect, qr } = update;

        if (qr) {
          this.qrRaw = qr;
          this.status = 'qr';
          try {
            this.qrDataUrl = await QRCode.toDataURL(qr, { width: 280, margin: 2 });
          } catch {
            this.qrDataUrl = null;
          }
          this.stateStore.addLog('info', 'QR code generated — ready to scan');
          this.emitUpdate();
        }

        if (connection === 'open') {
          this.status = 'connected';
          this.qrDataUrl = null;
          this.qrRaw = null;
          this.lastError = null;
          this.connectedUser = {
            id: sock.user?.id || '',
            name: sock.user?.name || 'WhatsApp Business',
          };
          this.stateStore.addLog('info', `WhatsApp connected as ${this.connectedUser.id}`);
          this.emitUpdate();
        }

        if (connection === 'close') {
          const statusCode =
            lastDisconnect?.error?.output?.statusCode || lastDisconnect?.error?.statusCode;
          const loggedOut = statusCode === DisconnectReason.loggedOut;

          this.sock = null;
          this.connectedUser = null;
          this.qrDataUrl = null;

          if (this.manualDisconnect) {
            this.status = 'disconnected';
            this.stateStore.addLog('info', 'WhatsApp disconnected manually');
            this.emitUpdate();
            return;
          }

          if (loggedOut) {
            this.status = 'disconnected';
            this.lastError = 'Logged out from WhatsApp. Click Scan & Connect to link again.';
            this.clearAuthFiles();
            this.stateStore.addLog('warn', 'WhatsApp session logged out; auth cleared');
            this.emitUpdate();
            return;
          }

          this.status = 'connecting';
          this.lastError = `Connection interrupted (code ${statusCode || 'unknown'}). Reconnecting...`;
          this.stateStore.addLog('warn', this.lastError);
          this.emitUpdate();

          this.reconnectTimer = setTimeout(() => {
            if (!this.manualDisconnect) {
              this.connect().catch((err) => {
                this.lastError = err.message;
                this.status = 'disconnected';
                this.emitUpdate();
              });
            }
          }, 3000);
        }
      });

      sock.ev.on('messages.upsert', async ({ messages, type }) => {
        if (type !== 'notify' || !Array.isArray(messages)) return;
        for (const msg of messages) {
          this.enqueueIncomingMessage(msg);
        }
      });
    } catch (err) {
      this.status = 'disconnected';
      this.lastError = err.message;
      this.stateStore.addLog('error', 'Failed to initialize WhatsApp socket', { error: err.message });
      this.emitUpdate();
    }

    return this.getSnapshot();
  }

  enqueueIncomingMessage(msg) {
    if (!isDirectUserMessage(msg)) return;
    const jid = msg.key.remoteJid;

    const prev = this.jidQueues.get(jid) || Promise.resolve();
    const next = prev
      .then(() => this.handleIncomingMessage(msg))
      .catch((err) => {
        this.stateStore.addLog('error', `Failed handling message from ${jid}`, { error: err.message });
      })
      .finally(() => {
        if (this.jidQueues.get(jid) === next) {
          this.jidQueues.delete(jid);
        }
      });
    this.jidQueues.set(jid, next);
  }

  async handleIncomingMessage(msg) {
    if (!isDirectUserMessage(msg)) return;
    const jid = msg.key.remoteJid;
    const text = extractTextFromMessage(msg).trim();
    if (!text) return;

    // Skip stale messages older than 2 minutes on reconnect
    const tsSec = Number(msg.messageTimestamp || 0);
    if (tsSec && Date.now() / 1000 - tsSec > 120) return;

    const pushName = msg.pushName || '';
    const effective = this.stateStore.getEffectiveStatus(this.status);

    if (!effective.effectiveActive) {
      this.stateStore.addLog('info', `Skipped reply to ${pushName || jid}: ${effective.statusLabel}`);

      // Optional off-hours auto-responder if bot is ON but outside schedule
      const settings = this.stateStore.settings;
      if (
        settings.botEnabled &&
        settings.offHoursReplyEnabled &&
        !effective.schedule.active &&
        this.sock
      ) {
        const lastSent = this.offHoursNotified.get(jid) || 0;
        if (Date.now() - lastSent > 3600000) {
          if (this.offHoursNotified.size > 50) {
            this.offHoursNotified.clear();
          }
          this.offHoursNotified.set(jid, Date.now());
          await this.sock.sendMessage(jid, { text: settings.offHoursMessage });
        }
      }
      this.emitUpdate();
      return;
    }

    this.stateStore.addLog('info', `Incoming message from ${pushName || jid}`, { text: text.slice(0, 100) });

    try {
      if (this.sock) {
        await this.sock.sendPresenceUpdate('composing', jid).catch(() => {});
      }

      const result = await this.salesAgent.generateReply({
        jid,
        name: pushName,
        text,
      });

      if (this.sock && this.status === 'connected') {
        await this.sock.sendMessage(jid, { text: result.reply });
        await this.sock.sendPresenceUpdate('paused', jid).catch(() => {});
      }

      this.stateStore.addLog('info', `Replied to ${pushName || jid}`, {
        usedGroq: result.usedGroq,
        topDoc: result.retrieved?.[0]?.title,
      });
      this.emitUpdate();
    } catch (err) {
      this.stateStore.addLog('error', `Reply error for ${jid}`, { error: err.message });
    }
  }

  clearAuthFiles() {
    if (fs.existsSync(this.authDir)) {
      fs.rmSync(this.authDir, { recursive: true, force: true });
    }
  }

  async disconnect(clearAuth = false) {
    this.manualDisconnect = true;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }

    const activeSock = this.sock;
    this.sock = null;
    this.status = 'disconnected';
    this.qrDataUrl = null;
    this.qrRaw = null;
    this.connectedUser = null;

    if (activeSock) {
      try {
        if (clearAuth) {
          await activeSock.logout().catch(() => {});
        }
        activeSock.end(undefined);
      } catch {
        // ignore close errors
      }
    }

    if (clearAuth) {
      this.clearAuthFiles();
      this.stateStore.addLog('info', 'Logged out and cleared WhatsApp auth session');
    } else {
      this.stateStore.addLog('info', 'WhatsApp disconnected');
    }

    this.emitUpdate();
    return this.getSnapshot();
  }
}

module.exports = {
  WhatsAppService,
  extractTextFromMessage,
  isIgnoredJid,
  isDirectUserMessage,
};
