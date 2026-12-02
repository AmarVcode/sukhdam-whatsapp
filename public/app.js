const el = (id) => document.getElementById(id);

let latestState = null;
let scheduleDirty = false;
let linksDirty = false;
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
  latestState = state;
  const { whatsapp, effective, settings, memory, vectorCount, groqConfigured, leads, logs } = state;

  // Topbar metrics
  const memPill = el('memoryPill');
  memPill.textContent = `RAM: ${memory.rssMb} / ${memory.limitMb} MB`;
  memPill.className = `pill ${memory.withinLimit ? 'pill-ok' : 'pill-warn'}`;

  el('vectorPill').textContent = `Vectors: ${vectorCount}`;

  const effPill = el('effectivePill');
  effPill.textContent = effective.statusLabel;
  effPill.className = `pill ${effective.effectiveActive ? 'pill-ok' : 'pill-warn'}`;

  const groqBadge = el('groqBadge');
  groqBadge.textContent = groqConfigured ? 'Groq Ready' : 'Vector Fallback Only';
  groqBadge.className = `badge ${groqConfigured ? 'badge-blue' : 'badge-warn'}`;

  // WhatsApp connection boxes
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

  // Bot ON/OFF toggle
  el('botEnabledToggle').checked = Boolean(settings.botEnabled);
  el('botToggleSub').textContent = settings.botEnabled
    ? effective.effectiveActive
      ? 'Bot is ON and actively replying to customers'
      : `Bot is ON, waiting on schedule: ${effective.reason}`
    : 'Bot is switched OFF — incoming WhatsApp chats will be ignored';

  // Schedule controls (only overwrite if user isn't mid-edit)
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

  if (!linksDirty) {
    el('priceListUrl').value = settings.priceListUrl || '';
    el('brochureUrl').value = settings.brochureUrl || '';
  }

  // Leads table
  el('leadCountBadge').textContent = `${leads.length} Lead${leads.length === 1 ? '' : 's'}`;
  const leadsBody = el('leadsBody');
  if (!leads.length) {
    leadsBody.innerHTML = '<tr><td colspan="7" class="muted center">No conversations yet.</td></tr>';
  } else {
    leadsBody.innerHTML = leads
      .map((l) => {
        const pdfs = [
          l.requestedPriceList ? 'Price List' : null,
          l.requestedBrochure ? 'Brochure' : null,
        ]
          .filter(Boolean)
          .join(', ') || '-';
        return `<tr>
          <td><strong>${escapeHtml(l.name)}</strong><br><span class="muted">${escapeHtml(l.phone)}</span></td>
          <td>${escapeHtml((l.interestedProducts || []).join(', ') || '-')}</td>
          <td>${l.quantity ? `${l.quantity} pcs` : '-'}</td>
          <td>${escapeHtml(l.boxType || '-')}</td>
          <td>${escapeHtml(l.boxBranding || '-')}</td>
          <td>${escapeHtml(pdfs)}</td>
          <td><button class="btn btn-secondary btn-sm" onclick="resetLead('${encodeURIComponent(l.jid)}')">Clear</button></td>
        </tr>`;
      })
      .join('');
  }

  // Logs
  const logsList = el('logsList');
  logsList.innerHTML = (logs || [])
    .map((item) => {
      const time = item.ts.slice(11, 19);
      const cls = item.level === 'warn' ? 'log-warn' : item.level === 'error' ? 'log-error' : 'log-item';
      return `<div class="${cls}">[${time}] ${escapeHtml(item.message)}</div>`;
    })
    .join('');
}

function escapeHtml(s) {
  return String(s || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

window.resetLead = async (encodedJid) => {
  await api(`/api/leads/${encodedJid}/reset`, 'POST');
};

// Event bindings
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

['priceListUrl', 'brochureUrl'].forEach((id) => {
  el(id).addEventListener('input', () => {
    linksDirty = true;
  });
});

el('linksForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  linksDirty = false;
  await api('/api/settings', 'POST', {
    priceListUrl: el('priceListUrl').value,
    brochureUrl: el('brochureUrl').value,
  });
});

function appendChatBubble(role, text) {
  const box = el('chatMessages');
  const empty = box.querySelector('.chat-empty');
  if (empty) empty.remove();
  const div = document.createElement('div');
  div.className = `msg ${role === 'user' ? 'msg-user' : 'msg-bot'}`;
  div.textContent = text;
  box.appendChild(div);
  box.scrollTop = box.scrollHeight;
}

el('chatTestForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const input = el('chatTestInput');
  const message = input.value.trim();
  if (!message) return;
  input.value = '';
  appendChatBubble('user', message);
  const res = await api('/api/chat/test', 'POST', { message, name: 'Test Buyer' });
  if (res.ok) {
    appendChatBubble('bot', res.reply);
  } else {
    appendChatBubble('bot', `Error: ${res.error || 'Failed to reply'}`);
  }
});

// Live SSE stream + initial fetch
api('/api/state').then(renderState).catch(() => {});
const evtSource = new EventSource('/api/events');
evtSource.onmessage = (event) => {
  try {
    renderState(JSON.parse(event.data));
  } catch {
    // ignore malformed frame
  }
};
