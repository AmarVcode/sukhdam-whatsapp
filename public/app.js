const el = (id) => document.getElementById(id);

let scheduleDirty = false;
let selectedDays = new Set([0, 1, 2, 3, 4, 5, 6]);

async function api(url, method = 'GET', body = null) {
  const res = await fetch(url, {
    method,
    headers: body ? { 'Content-Type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  return res.json();
}

function renderDaysPicker() {
  document.querySelectorAll('#daysPicker .day-chip').forEach((btn) => {
    const day = Number(btn.dataset.day);
    btn.classList.toggle('active', selectedDays.has(day));
  });
}

function renderState(state) {
  const { whatsapp, effective, settings, memory, vectorCount } = state;

  const memPill = el('memoryPill');
  memPill.textContent = `RAM: ${memory.rssMb} / ${memory.limitMb} MB`;
  memPill.className = `pill ${memory.withinLimit ? 'pill-ok' : 'pill-warn'}`;

  el('vectorPill').textContent = `Vectors: ${vectorCount}`;

  const effPill = el('effectivePill');
  effPill.textContent = effective.statusLabel;
  effPill.className = `pill ${effective.effectiveActive ? 'pill-ok' : 'pill-warn'}`;

  el('waDisconnectedBox').classList.toggle('hidden', whatsapp.status !== 'disconnected');
  el('waConnectingBox').classList.toggle('hidden', whatsapp.status !== 'connecting');
  el('waQrBox').classList.toggle('hidden', whatsapp.status !== 'qr');
  el('waConnectedBox').classList.toggle('hidden', whatsapp.status !== 'connected');
  el('waLockedToggleHint').classList.toggle('hidden', whatsapp.status === 'connected');

  const waBadge = el('waBadge');
  const badgeMap = {
    disconnected: ['Disconnected', 'badge-gray'],
    connecting: ['Connecting', 'badge-warn'],
    qr: ['Scan QR', 'badge-blue'],
    connected: ['Connected', 'badge-green'],
  };
  const [badgeText, badgeCls] = badgeMap[whatsapp.status] || ['Unknown', 'badge-gray'];
  waBadge.textContent = badgeText;
  waBadge.className = `badge ${badgeCls}`;

  if (whatsapp.status === 'qr' && whatsapp.qrDataUrl) {
    el('qrImage').src = whatsapp.qrDataUrl;
  }

  if (whatsapp.status === 'connected' && whatsapp.connectedUser) {
    el('connectedMeta').textContent = `${whatsapp.connectedUser.name} (${whatsapp.connectedUser.id.split(':')[0]})`;
  }

  const waErr = el('waError');
  if (whatsapp.lastError) {
    waErr.textContent = whatsapp.lastError;
    waErr.classList.remove('hidden');
  } else {
    waErr.classList.add('hidden');
  }

  el('botEnabledToggle').checked = Boolean(settings.botEnabled);
  el('botToggleSub').textContent = settings.botEnabled
    ? effective.effectiveActive
      ? 'Bot is ON and actively replying to customers'
      : `Bot is ON, waiting on schedule: ${effective.reason}`
    : 'Bot is switched OFF — incoming WhatsApp chats will be ignored';

  if (!scheduleDirty) {
    el('scheduleEnabled').checked = Boolean(settings.scheduleEnabled);
    el('startTime').value = settings.startTime || '09:00';
    el('stopTime').value = settings.stopTime || '21:00';
    el('timezone').value = settings.timezone || 'Asia/Kolkata';
    el('offHoursReplyEnabled').checked = Boolean(settings.offHoursReplyEnabled);
    el('offHoursMessage').value = settings.offHoursMessage || '';
    selectedDays = new Set(settings.activeDays || [0, 1, 2, 3, 4, 5, 6]);
    renderDaysPicker();
  }

  const schedBadge = el('scheduleStatusBadge');
  if (!settings.scheduleEnabled) {
    schedBadge.textContent = '24/7 When ON';
    schedBadge.className = 'badge badge-gray';
  } else if (effective.schedule?.active) {
    schedBadge.textContent = 'Inside Active Window';
    schedBadge.className = 'badge badge-green';
  } else {
    schedBadge.textContent = 'Outside Window';
    schedBadge.className = 'badge badge-warn';
  }
  el('scheduleReasonText').textContent = effective.schedule?.reason || '';
}

el('btnConnect').addEventListener('click', () => api('/api/whatsapp/connect', 'POST'));
el('btnCancelConnect').addEventListener('click', () => api('/api/whatsapp/disconnect', 'POST', { clearAuth: false }));
el('btnCancelQr').addEventListener('click', () => api('/api/whatsapp/disconnect', 'POST', { clearAuth: false }));
el('btnDisconnect').addEventListener('click', () => api('/api/whatsapp/disconnect', 'POST', { clearAuth: false }));
el('btnLogout').addEventListener('click', () => api('/api/whatsapp/disconnect', 'POST', { clearAuth: true }));

el('botEnabledToggle').addEventListener('change', async (e) => {
  await api('/api/bot/toggle', 'POST', { enabled: e.target.checked });
});

document.querySelectorAll('#daysPicker .day-chip').forEach((btn) => {
  btn.addEventListener('click', () => {
    scheduleDirty = true;
    const day = Number(btn.dataset.day);
    if (selectedDays.has(day)) selectedDays.delete(day);
    else selectedDays.add(day);
    renderDaysPicker();
  });
});

['scheduleEnabled', 'startTime', 'stopTime', 'timezone', 'offHoursReplyEnabled', 'offHoursMessage'].forEach((id) => {
  el(id).addEventListener('input', () => {
    scheduleDirty = true;
  });
});

el('scheduleForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  scheduleDirty = false;
  await api('/api/schedule', 'POST', {
    scheduleEnabled: el('scheduleEnabled').checked,
    startTime: el('startTime').value,
    stopTime: el('stopTime').value,
    timezone: el('timezone').value,
    activeDays: Array.from(selectedDays),
    offHoursReplyEnabled: el('offHoursReplyEnabled').checked,
    offHoursMessage: el('offHoursMessage').value,
  });
});

api('/api/state').then(renderState).catch(() => {});
const evtSource = new EventSource('/api/events');
evtSource.onmessage = (event) => {
  try {
    renderState(JSON.parse(event.data));
  } catch {
    // ignore malformed frame
  }
};

function appendChatBubble(role, text) {
  const box = el('chatMessages');
  const empty = box.querySelector('.chat-empty');
  if (empty) empty.remove();
  const div = document.createElement('div');
  div.className = `msg ${role === 'user' ? 'msg-user' : 'msg-bot'}`;
  div.textContent = text;
  box.appendChild(div);
  while (box.children.length > 20) {
    box.removeChild(box.firstElementChild);
  }
  box.scrollTop = box.scrollHeight;
}

el('chatTestForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const input = el('chatTestInput');
  const btn = el('btnSendTest');
  const message = input.value.trim();
  if (!message) return;
  input.value = '';
  btn.disabled = true;
  appendChatBubble('user', message);
  try {
    const res = await api('/api/chat/test', 'POST', { message });
    appendChatBubble('bot', res.ok ? res.reply : `Error: ${res.error || 'Failed to reply'}`);
  } catch {
    appendChatBubble('bot', 'Network error while testing bot.');
  } finally {
    btn.disabled = false;
    input.focus();
  }
});

el('btnResetTestChat').addEventListener('click', async () => {
  await api('/api/chat/test/reset', 'POST');
  el('chatMessages').innerHTML =
    '<div class="chat-empty muted small">Chat reset. Try: "Hi, send price list", "Is M501 in stock?", or "Need 500 pcs of M501".</div>';
});
