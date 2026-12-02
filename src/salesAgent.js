const config = require('./config');

/**
 * Extract structured sales signals from a user message without needing extra LLM calls.
 */
function extractLeadSignals(text, currentLead = {}) {
  const msg = String(text || '');
  const lower = msg.toLowerCase();
  const updates = {};

  const skus = msg.toUpperCase().match(/\b(M\d{3}|L360-[WB]|SS-F3|666)\b/g);
  if (skus && skus.length > 0) {
    updates.interestedProducts = Array.from(new Set(skus));
    updates.userNeeds = updates.interestedProducts.join(', ');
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
  } else if (currentLead.lastPromptedFor === 'boxType') {
    if (/\b(special|four|4)\b/i.test(lower)) updates.boxType = 'Special Four-Color Box';
    else if (/\b(normal|single|1)\b/i.test(lower)) updates.boxType = 'Normal Single-Color Box';
  }

  // Box branding detection
  if (/\b(box\s*branding|branding\s*on\s*box|print\s*on\s*box|custom\s*box)\b/i.test(lower)) {
    updates.boxBranding = /\b(no|without|don'?t|skip|plain)\b/i.test(lower) ? 'No' : 'Yes';
  } else if (
    currentLead.lastPromptedFor === 'boxBranding' &&
    /^\s*(yes|yeah|yep|sure|ok|no|nope|nah|plain|want\s*branding|no\s*branding)\b/i.test(lower)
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

  // Sample inquiry detection
  if (/\b(sample|samples|specimen|trial\s*piece)\b/i.test(lower)) {
    updates.askedSample = true;
    if (!currentLead.userNeeds && !updates.userNeeds) {
      updates.userNeeds = 'Evaluation sample';
    }
  }

  // Grab user needs when they describe stand category, use case, or reply to userNeeds prompt
  const isGreetingOnly = /^\s*(hi+|hello+|hey+|namaste|good\s*(morning|afternoon|evening)|hlo)\s*[!.]*$/i.test(msg);
  if (!currentLead.userNeeds && !updates.userNeeds && !isGreetingOnly) {
    const needMatch =
      /\b(360|rotat(?:ing|ry)|swivel|fold(?:able|ing)?|double[\s-]*fold|single[\s-]*fold|basic|metal|steel|stainless|s\.?s\.?|plastic|acrylic|wooden|pen\s*holder|card\s*holder|chit\s*pad|desk\s*organizer|custom|logo|gifting|corporate\s*gift|event|giveaway|promotional|coaster|horse|pyramid)\b/i.test(
        lower
      );
    if (needMatch || updates.quantity || currentLead.lastPromptedFor === 'userNeeds') {
      if (!/\b(founder|rajesh|gangar|patent|who\s+started|about\s+company)\b/i.test(lower)) {
        updates.userNeeds = msg.trim().slice(0, 140);
      }
    }
  }

  return updates;
}

/**
 * Determine the single next unanswered sales-qualification question.
 * Flow: 1) Grab user needs -> 2) Support inquiry step-by-step (one question at a time).
 */
function getNextQuestion(lead) {
  if (!lead.userNeeds && !(lead.interestedProducts && lead.interestedProducts.length) && !lead.quantity) {
    return {
      key: 'userNeeds',
      prompt: 'What type of mobile stand or requirement are you looking for? (e.g. basic metal, 360° rotating, foldable, pen/card holder, or corporate gifting)',
    };
  }
  if (!lead.quantity) {
    return {
      key: 'quantity',
      prompt: 'How many pieces are you looking for? (Standard MOQ is 500 pcs)',
    };
  }
  if (!lead.boxType) {
    return {
      key: 'boxType',
      prompt: 'Would you prefer our Normal Single-Color Box or Special Four-Color Box?',
    };
  }
  if (!lead.boxBranding) {
    return {
      key: 'boxBranding',
      prompt: 'Do you want custom branding printed on the boxes?',
    };
  }
  if (!lead.buyerType) {
    return {
      key: 'buyerType',
      prompt: 'Are you an Original Equipment Manufacturer (OEM), Reseller, or Corporate Buyer?',
    };
  }
  if (!lead.buyingFrequency) {
    return {
      key: 'buyingFrequency',
      prompt: 'Do you buy periodically or is this a one-time requirement?',
    };
  }
  if (!lead.firstTimeBuyer) {
    return {
      key: 'firstTimeBuyer',
      prompt: 'Are you a first-time buyer with us?',
    };
  }
  return null;
}

function buildSystemPrompt({ settings, lead, retrievedDocs, askedAvailability = false, askedSample = false }) {
  const contextText = retrievedDocs
    .map((d, idx) => `[${idx + 1}] ${d.title}: ${d.text}`)
    .join('\n');

  const nextQ = getNextQuestion(lead);

  return `You are a friendly WhatsApp sales specialist for **Fonestand** (${settings.websiteUrl}), a direct mobile-stand factory in Vasai East, Maharashtra (founded by Rajesh Gangar).

SALES FLOW & STRICT ONE-QUESTION RULE:
1. FIRST read the entire conversation history above carefully. NEVER repeat a greeting or re-ask anything the customer already answered above.
2. Step 1 is ALWAYS understanding the customer's needs (what stand/category/use case they want); Step 2 is supporting their **inquiry** step-by-step.
3. NEVER say "order", "for this order", or promise "we can supply" / confirmed delivery. Treat everything as an **inquiry**, note their details, and let them know **"our team will get in touch with you"**.
4. Keep every reply VERY SHORT like real WhatsApp texting: maximum 2–4 short lines (under 60 words total). No long paragraphs or fluff.
5. Ask ONLY ONE question per reply — NEVER ask 2 or more questions in the same message (do NOT add an extra opener like "How can I help you?").
6. Next single step for you: ${
    nextQ
      ? `Answer the customer's message briefly using retrieved facts (framed as an inquiry, never confirming supply/order), then ask ONLY this one question: "${nextQ.prompt}"`
      : 'All details are collected! Give a super short 3-4 line **Inquiry Summary** of their selections (do NOT say order or confirm supply) and end with: "Thank you for your inquiry! Our team will get in touch with you shortly."'
  }

GROUNDING & LINKS (STRICT):
- ONLY state models, prices, MOQs, founder facts, and specs from RETRIEVED CATALOG FACTS. Never fabricate prices or stock.
- SAMPLE POLICY (STRICT): ${askedSample ? 'Customer asked about a SAMPLE — clearly state: ' : ''}We can give **1 piece sample at ₹350 + GST** (never say sample starts at 25 pieces). Bulk production MOQ is 500 pcs (select SKUs 100–200 pcs).
- Price List link (send when asked): ${settings.priceListUrl}
- Brochure link (send when asked): ${settings.brochureUrl}
- STOCK / AVAILABILITY: We do NOT track live stock. If asked about stock/availability (${askedAvailability ? 'YES in this message' : 'No'}), clearly say we will check and get back to them, and ask them to drop their requirement (${nextQ ? nextQ.prompt : 'model & quantity'}).

KNOWN CUSTOMER DETAILS FROM ABOVE CONVERSATION:
- Name: ${lead.name || 'Prospect'}
- User Needs: ${lead.userNeeds || 'Not shared yet'}
- Models: ${(lead.interestedProducts || []).join(', ') || 'None yet'}
- Quantity: ${lead.quantity ? `${lead.quantity} pcs` : 'Unknown'}
- Box Type: ${lead.boxType || 'Unknown'}
- Box Branding: ${lead.boxBranding || 'Unknown'}
- Buyer Type: ${lead.buyerType || 'Unknown'}
- Buying Frequency: ${lead.buyingFrequency || 'Unknown'}
- First-Time Buyer: ${lead.firstTimeBuyer || 'Unknown'}

RETRIEVED CATALOG FACTS:
${contextText}`;
}

function buildFallbackReply({ userText, lead, retrievedDocs, settings, askedAvailability = false, askedSample = false }) {
  const lower = String(userText || '').toLowerCase();
  const isFirstTurn = (lead.messages || []).length <= 1;
  const greeting = isFirstTurn ? (lead.name ? `Hi ${lead.name}! ` : 'Hi! ') : '';
  const parts = [];

  if (askedAvailability) {
    parts.push(`${greeting}We'll check stock and get back to you shortly — just drop your requirement.`);
  } else if (askedSample) {
    parts.push(`${greeting}We can give 1 piece sample at ₹350 + GST.`);
  } else if (/\b(price\s*list|pricelist)\b/i.test(lower)) {
    parts.push(`${greeting}Price list: ${settings.priceListUrl}`);
  } else if (/\b(brochure|brouchure|catalog|catalogue)\b/i.test(lower)) {
    parts.push(`${greeting}Brochure: ${settings.brochureUrl}`);
  } else {
    const topProduct = retrievedDocs.find((d) => d.type === 'product');
    if (topProduct && /\b(m\d{3}|666|stand|model|price|rate)\b/i.test(lower)) {
      const rate = topProduct.text.split('|').find((x) => x.includes('Wholesale Rate'))?.trim() || '';
      parts.push(`${greeting}${topProduct.title}${rate ? ` (${rate})` : ''}.`);
    } else if (isFirstTurn) {
      parts.push(`${greeting}Welcome to Fonestand!`);
    }
  }

  const nextQ = getNextQuestion(lead);
  if (nextQ) {
    parts.push(nextQ.prompt);
  } else {
    parts.push(
      `Inquiry Summary: ${lead.interestedProducts.join(', ') || lead.userNeeds || 'Stand'} | ${lead.quantity} pcs | ${lead.boxType} | Box Branding: ${lead.boxBranding} | ${lead.buyerType}, ${lead.buyingFrequency}, First-time: ${lead.firstTimeBuyer}.\nOur team will get in touch with you shortly!`
    );
  }

  return parts.join('\n').trim();
}

function detectPromptedField(replyText, nextQ) {
  const lower = String(replyText || '').toLowerCase();
  if (/what (?:type|kind) of mobile stand|looking for/i.test(lower)) return 'userNeeds';
  if (/first[\s-]*time buyer/i.test(lower)) return 'firstTimeBuyer';
  if (/periodical|one[\s-]*time/i.test(lower)) return 'buyingFrequency';
  if (/original equipment|oem|reseller|corporate buyer/i.test(lower)) return 'buyerType';
  if (/branding.*box|box.*branding/i.test(lower)) return 'boxBranding';
  if (/single[\s-]*color|four[\s-]*color/i.test(lower)) return 'boxType';
  return nextQ ? nextQ.key : null;
}

class SalesAgent {
  constructor({ vectorStore, stateStore }) {
    this.vectorStore = vectorStore;
    this.stateStore = stateStore;
  }

  async generateReply({ jid, name, text }) {
    const settings = this.stateStore.settings;
    const preLead = this.stateStore.getOrCreateLead(jid, name);

    // 1. Reconcile any prior user messages in case details were shared earlier, then extract current turn
    const updates = extractLeadSignals(text, preLead);
    const askedAvailability = Boolean(updates.askedAvailability);
    const askedSample = Boolean(updates.askedSample);
    delete updates.askedAvailability;
    delete updates.askedSample;
    if (Object.keys(updates).length > 0) {
      this.stateStore.updateLeadFields(jid, updates);
    }
    const lead = this.stateStore.appendMessage(jid, 'user', text, name);

    // 2. Vector retrieval using recent conversation context + current message
    const recentUserText = (lead.messages || [])
      .filter((m) => m.role === 'user')
      .slice(-3)
      .map((m) => m.content)
      .join(' ');

    const queryText = [
      recentUserText,
      lead.interestedProducts?.join(' '),
      askedSample ? 'sample policy 1 piece 350 GST' : '',
      /\b(price|cost|rate|list)\b/i.test(text) ? 'price list wholesale rate' : '',
      /\b(brochure|catalog|pdf)\b/i.test(text) ? 'brochure catalog pdf' : '',
      /\b(box|pack|color|brand|logo)\b/i.test(text) ? 'Normal Single-Color Special Four-Color box branding' : '',
    ]
      .filter(Boolean)
      .join(' ');

    const retrievedDocs = this.vectorStore.search(queryText, 5);
    const nextQ = getNextQuestion(lead);

    // 3. Call Groq API with full prior conversation history
    let replyText = '';
    let usedGroq = false;
    const apiKey = config.groqApiKey;

    if (apiKey) {
      try {
        const systemPrompt = buildSystemPrompt({
          settings,
          lead,
          retrievedDocs,
          askedAvailability,
          askedSample,
        });
        const historyMessages = (lead.messages || []).map((m) => ({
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
            temperature: 0.25,
            max_tokens: 450,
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
          this.stateStore.addLog('warn', `Groq API HTTP ${res.status}: ${errBody.slice(0, 150)}`);
        }
      } catch (err) {
        this.stateStore.addLog('warn', `Groq API error, using vector fallback: ${err.message}`);
      }
    }

    if (!replyText) {
      replyText = buildFallbackReply({
        userText: text,
        lead,
        retrievedDocs,
        settings,
        askedAvailability,
        askedSample,
      });
    }

    lead.lastPromptedFor = detectPromptedField(replyText, nextQ);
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
  getNextQuestion,
  buildSystemPrompt,
  buildFallbackReply,
};
