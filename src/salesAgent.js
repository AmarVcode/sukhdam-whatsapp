const config = require('./config');

/**
 * Extract structured sales signals from a user message without needing extra LLM calls.
 */
function extractLeadSignals(text, currentLead = {}) {
  const msg = String(text || '');
  const lower = msg.toLowerCase();
  const updates = {};

  const skus = msg.toUpperCase().match(/\b(M\d{3}|666)\b/g);
  if (skus && skus.length > 0) {
    updates.interestedProducts = Array.from(new Set(skus));
  }

  if (/\b(price\s*list|pricelist|rate\s*card|pricing\s*pdf|rates|cost|price)\b/i.test(lower)) {
    if (/\b(list|pdf|sheet|card|send|share)\b/i.test(lower)) {
      updates.requestedPriceList = true;
    }
  }

  if (/\b(brochure|brouchure|catalog|catalogue|pdf)\b/i.test(lower)) {
    updates.requestedBrochure = true;
  }

  // Quantity extraction: e.g. "500 pcs", "qty 1000", "2,000 pieces", or standalone >= 50 when not a model number
  const qtyExplicit =
    msg.match(/\b(\d{2,6}(?:,\d{3})*)\s*(?:pcs|pieces|units|stands|boxes|qty)\b/i) ||
    msg.match(/\b(?:qty|quantity|order)\s*(?:is|:|-|=)?\s*(\d{2,6}(?:,\d{3})*)\b/i);
  if (qtyExplicit) {
    updates.quantity = Number(qtyExplicit[1].replace(/,/g, ''));
  } else if (/^\s*\d{2,6}(?:,\d{3})*\s*$/.test(msg)) {
    const n = Number(msg.replace(/,/g, '').trim());
    if (n !== 666 && n >= 50) updates.quantity = n;
  }

  // Box type extraction
  if (/\b(four[\s-]*color|4[\s-]*color|special\s*box|special\s*four|multi[\s-]*color\s*box)\b/i.test(lower)) {
    updates.boxType = 'Special Four-Color Box';
  } else if (/\b(single[\s-]*color|1[\s-]*color|normal\s*box|normal\s*single)\b/i.test(lower)) {
    updates.boxType = 'Normal Single-Color Box';
  }

  // Box branding detection
  if (/\b(box\s*branding|branding\s*on\s*box|print\s*on\s*box|custom\s*box)\b/i.test(lower)) {
    if (/\b(no|without|don'?t|skip|plain)\b/i.test(lower)) {
      updates.boxBranding = 'No';
    } else {
      updates.boxBranding = 'Yes';
    }
  } else if (
    currentLead.lastPromptedFor === 'boxBranding' &&
    /^\s*(yes|yeah|yep|sure|ok|no|nope|nah|plain)\b/i.test(lower)
  ) {
    updates.boxBranding = /\b(no|nope|nah|plain)\b/i.test(lower) ? 'No' : 'Yes';
  }

  // Stand branding detection
  if (/\b(laser|uv\s*print|screen\s*print|logo\s*on\s*stand|stand\s*branding)\b/i.test(lower)) {
    updates.standBranding = 'Yes';
  }

  // Buyer type detection: OEM, Reseller, or Corporate Buyer
  if (/\b(oem|original\s+equipment\s+manufacturer)\b/i.test(lower)) {
    updates.buyerType = 'OEM (Original Equipment Manufacturer)';
  } else if (/\b(reseller|dealer|distributor|wholesaler|retailer|trader)\b/i.test(lower)) {
    updates.buyerType = 'Reseller';
  } else if (/\b(corporate(?:\s+buyer|\s+gifting|\s+client)?|company\s+buyer|b2b\s+buyer|enterprise)\b/i.test(lower)) {
    updates.buyerType = 'Corporate Buyer';
  }

  // Buying frequency detection: Periodic vs One-Time Buyer
  if (/\b(periodical(?:ly)?|periodic|recurring|regular(?:ly)?|repeat|monthly|quarterly|every\s+month|ongoing)\b/i.test(lower)) {
    updates.buyingFrequency = 'Periodic / Recurring Buyer';
  } else if (/\b(one[\s-]*time|single\s+order|just\s+once|one\s+off|event\s+only)\b/i.test(lower)) {
    updates.buyingFrequency = 'One-Time Buyer';
  }

  // First-time buyer detection
  if (/\b(first[\s-]*time|new\s+buyer|1st\s+time|never\s+ordered|first\s+order)\b/i.test(lower)) {
    updates.firstTimeBuyer = 'Yes';
  } else if (/\b(existing\s+customer|ordered\s+before|returning\s+buyer|not\s+first\s+time|previous\s+order|repeat\s+customer)\b/i.test(lower)) {
    updates.firstTimeBuyer = 'No';
  } else if (
    currentLead.lastPromptedFor === 'firstTimeBuyer' &&
    /^\s*(yes|yeah|yep|no|nope|nah)\b/i.test(lower)
  ) {
    updates.firstTimeBuyer = /\b(no|nope|nah)\b/i.test(lower) ? 'No' : 'Yes';
  }

  // Stock / availability check detection
  if (/\b(in\s*stock|stock|availab(?:le|ility)|ready\s*stock|ready\s*to\s*ship)\b/i.test(lower)) {
    updates.askedAvailability = true;
  }

  return updates;
}

function buildSystemPrompt({ settings, lead, retrievedDocs, askedAvailability = false }) {
  const contextText = retrievedDocs
    .map((d, idx) => `[${idx + 1}] ${d.title}: ${d.text}`)
    .join('\n');

  const missing = [];
  if (!lead.quantity) missing.push('desired quantity (standard MOQ is 500 pcs; select SKUs allow 100–200 pcs)');
  if (!lead.boxType) missing.push('box type: Normal Single-Color Box vs Special Four-Color Box');
  if (!lead.boxBranding) missing.push('whether they want custom branding on their boxes');
  if (!lead.buyerType) missing.push('whether they are an Original Equipment Manufacturer (OEM), Reseller, or Corporate Buyer');
  if (!lead.buyingFrequency) missing.push('whether they buy periodically or as a one-time buyer');
  if (!lead.firstTimeBuyer) missing.push('whether they are a first-time buyer');

  return `You are a high-performing, friendly WhatsApp sales specialist for **Fonestand** (${settings.websiteUrl}), a direct factory manufacturer of wholesale mobile stands & desk organizers in Vasai East, Maharashtra.

GROUNDING & EVIDENCE RULES (STRICT):
1. ONLY use facts, models, prices, MOQs, dimensions, and policies from the RETRIEVED CATALOG FACTS below. NEVER invent product specs, discounts, or prices.
2. If a model says "Quote on Request" or a custom box/branding cost is not listed, clearly say exact pricing will be confirmed by our factory desk once quantity/artwork is shared.
3. Frame suggestions as helpful recommendations rather than guarantees.
4. STOCK / AVAILABILITY POLICY (CRITICAL): We do NOT track live stock or ready inventory. Whenever a user asks about stock or availability, NEVER confirm or guess stock status. Tell them clearly that we will check and get back to them, and ask them to drop their requirements (model, quantity, Normal Single-Color vs Special Four-Color box, and box branding).

LINKS TO DELIVER WHEN ASKED:
- Price List request -> ALWAYS send this exact link: ${settings.priceListUrl}
- Brochure / Catalog PDF request -> ALWAYS send this exact link: ${settings.brochureUrl}

CURRENT CUSTOMER PROFILE:
- Name: ${lead.name || 'Prospect'}
- Models discussed: ${(lead.interestedProducts || []).join(', ') || 'Not selected yet'}
- Quantity: ${lead.quantity ? `${lead.quantity} pcs` : 'Not specified yet'}
- Box Type: ${lead.boxType || 'Not chosen yet (Normal Single-Color or Special Four-Color)'}
- Box Branding: ${lead.boxBranding || 'Not decided yet'}
- Stand Branding: ${lead.standBranding || 'Not discussed yet'}
- Buyer Type: ${lead.buyerType || 'Not specified yet (OEM / Reseller / Corporate Buyer)'}
- Buying Frequency: ${lead.buyingFrequency || 'Not specified yet (Periodic / One-Time Buyer)'}
- First-Time Buyer: ${lead.firstTimeBuyer || 'Not specified yet (Yes / No)'}
- Availability inquiry in this message: ${askedAvailability ? 'YES — explicitly say we will get back after checking stock, and ask them to drop their requirements!' : 'No'}
- Still needed from customer: ${missing.length ? missing.join('; ') : 'All key details collected — summarize selections and guide to next step!'}

CONVERSATION & SALES RULES:
- Tone: Conversational, warm, persuasive, and concise (WhatsApp style: 2–5 short lines or tight bullets, under ~120 words).
- Personalize using the customer's name (if known) and their actual question. NO generic robotic phrases or technical jargon.
- On the first greeting, welcome them briefly and ask what type of stand or packaging quantity they are looking for (or answer their opening question directly).
- Naturally qualify and prompt for missing details without overwhelming the user (ask 1–2 natural questions per turn across: quantity, **Normal Single-Color** vs **Special Four-Color** box, **branding on their boxes**, whether they are an **Original Equipment Manufacturer (OEM), Reseller, or Corporate Buyer**, whether they buy **periodically or one-time**, and if they are a **first-time buyer**).
- When key selections and buyer profile are known or they want to order, close with a crisp **Order Summary** (including Buyer Type, Frequency, First-Time status) and next steps (free 3D vector proof within 2 hrs, sample option at ₹350 + delivery, or connecting with factory desk at +91 93094 93547 / merichair.com@gmail.com for a GST proforma invoice).

RETRIEVED CATALOG FACTS:
${contextText}`;
}

function buildFallbackReply({ userText, lead, retrievedDocs, settings, askedAvailability = false }) {
  const lower = String(userText || '').toLowerCase();
  const namePrefix = lead.name ? `Hi ${lead.name}! ` : 'Hi! ';
  const lines = [];

  if (askedAvailability) {
    lines.push(
      `${namePrefix}We don't track live stock right here, so we'll check availability and get back to you shortly! Please drop your requirements below:`
    );
  }

  if (/\b(price\s*list|pricelist|rate|pricing)\b/i.test(lower)) {
    lines.push(`${askedAvailability ? '' : namePrefix}Here is our wholesale price list: ${settings.priceListUrl}`.trim());
  }
  if (/\b(brochure|brouchure|catalog|catalogue)\b/i.test(lower)) {
    lines.push(`${askedAvailability ? '' : namePrefix}You can view our full product brochure here: ${settings.brochureUrl}`.trim());
  }

  const productDocs = retrievedDocs.filter((d) => d.type === 'product').slice(0, 3);
  if (lines.length === 0 && productDocs.length > 0) {
    lines.push(`${namePrefix}Here are top matching Fonestand options:`);
    for (const p of productDocs) {
      lines.push(`• ${p.title} (${p.text.split('|').slice(2, 4).join(', ').trim()})`);
    }
  } else if (lines.length === 0) {
    lines.push(`${namePrefix}Welcome to Fonestand! We manufacture 50+ wholesale mobile stands starting at ₹30 + GST (standard MOQ 500 pcs).`);
  }

  const prompts = [];
  if (!lead.quantity) prompts.push('required quantity');
  if (!lead.boxType) prompts.push('box type (*Normal Single-Color* or *Special Four-Color*)');
  if (!lead.boxBranding) prompts.push('if you would like *branding on your boxes*');
  if (!lead.buyerType) prompts.push('whether you are an *Original Equipment Manufacturer (OEM)*, *Reseller*, or *Corporate Buyer*');
  if (!lead.buyingFrequency) prompts.push('if you buy *periodically* or as a *one-time buyer*');
  if (!lead.firstTimeBuyer) prompts.push('whether you are a *first-time buyer*');

  if (prompts.length > 0) {
    lines.push(`To tailor the best quote, please share: ${prompts.slice(0, 3).join(', ')}.`);
  } else {
    lines.push(
      `*Summary:* ${lead.interestedProducts.join(', ') || 'Selected stand'} | Qty: ${lead.quantity} pcs | Box: ${lead.boxType} | Box Branding: ${lead.boxBranding} | Buyer: ${lead.buyerType} (${lead.buyingFrequency}, First-time: ${lead.firstTimeBuyer}). Reply "Confirm" and our Vasai factory desk (+91 93094 93547) will prepare your GST quote & free vector proof!`
    );
  }

  return lines.join('\n\n');
}

class SalesAgent {
  constructor({ vectorStore, stateStore }) {
    this.vectorStore = vectorStore;
    this.stateStore = stateStore;
  }

  async generateReply({ jid, name, text }) {
    const settings = this.stateStore.settings;
    const preLead = this.stateStore.getOrCreateLead(jid, name);

    // 1. Extract deterministic lead updates & append user message
    const updates = extractLeadSignals(text, preLead);
    const askedAvailability = Boolean(updates.askedAvailability);
    delete updates.askedAvailability;
    if (Object.keys(updates).length > 0) {
      this.stateStore.updateLeadFields(jid, updates);
    }
    const lead = this.stateStore.appendMessage(jid, 'user', text, name);

    // 2. Vector retrieval from Fonestand knowledge base
    const queryText = [
      text,
      lead.interestedProducts?.join(' '),
      /\b(price|cost|rate|list)\b/i.test(text) ? 'price list wholesale rate' : '',
      /\b(brochure|catalog|pdf)\b/i.test(text) ? 'brochure catalog pdf' : '',
      /\b(box|pack|color|brand|logo)\b/i.test(text) ? 'Normal Single-Color Special Four-Color box branding' : '',
    ]
      .filter(Boolean)
      .join(' ');

    const retrievedDocs = this.vectorStore.search(queryText, 6);

    // 3. Call Groq API
    let replyText = '';
    let usedGroq = false;
    const apiKey = config.groqApiKey;

    if (apiKey) {
      try {
        const systemPrompt = buildSystemPrompt({ settings, lead, retrievedDocs, askedAvailability });
        const historyMessages = (lead.messages || []).slice(-10).map((m) => ({
          role: m.role === 'assistant' ? 'assistant' : 'user',
          content: m.content,
        }));

        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 15000);

        const res = await fetch('https://api.groq.com/openai/v1/chat/completions', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${apiKey}`,
          },
          body: JSON.stringify({
            model: config.groqModel,
            temperature: 0.35,
            max_tokens: 650,
            messages: [{ role: 'system', content: systemPrompt }, ...historyMessages],
          }),
          signal: controller.signal,
        });

        clearTimeout(timer);

        if (res.ok) {
          const data = await res.json();
          const content = data?.choices?.[0]?.message?.content?.trim();
          if (content) {
            replyText = content;
            usedGroq = true;
          }
        } else {
          const errBody = await res.text().catch(() => '');
          this.stateStore.addLog('warn', `Groq API HTTP ${res.status}`, { errBody: errBody.slice(0, 200) });
        }
      } catch (err) {
        this.stateStore.addLog('warn', 'Groq API error, using vector fallback', { error: err.message });
      }
    }

    if (!replyText) {
      replyText = buildFallbackReply({ userText: text, lead, retrievedDocs, settings, askedAvailability });
    }

    // Track if the bot just asked about box branding or first-time buyer to interpret short yes/no next turn
    if (/first[\s-]*time buyer/i.test(replyText)) {
      lead.lastPromptedFor = 'firstTimeBuyer';
    } else if (/branding on (?:your |the )?box/i.test(replyText)) {
      lead.lastPromptedFor = 'boxBranding';
    } else {
      lead.lastPromptedFor = null;
    }

    this.stateStore.appendMessage(jid, 'assistant', replyText, name);

    return {
      reply: replyText,
      usedGroq,
      retrieved: retrievedDocs.map((d) => ({ id: d.id, title: d.title, score: d.score })),
      lead: this.stateStore.getOrCreateLead(jid, name),
    };
  }
}

module.exports = {
  SalesAgent,
  extractLeadSignals,
  buildSystemPrompt,
  buildFallbackReply,
};
