const fs = require('fs');
const path = require('path');

const STOP_WORDS = new Set([
  'a', 'an', 'and', 'are', 'as', 'at', 'be', 'by', 'for', 'from', 'has', 'he',
  'in', 'is', 'it', 'its', 'of', 'on', 'or', 'that', 'the', 'to', 'was', 'will',
  'with', 'you', 'your', 'we', 'our', 'can', 'i', 'me', 'my', 'please', 'hi',
  'hello', 'want', 'need', 'give', 'send', 'tell', 'about', 'what', 'how',
]);

const DENSE_DIM = 128;

/**
 * Tokenize text into normalized unigrams, bigrams, and SKU tokens.
 */
function tokenize(text) {
  const clean = String(text || '')
    .toLowerCase()
    .replace(/₹/g, ' rs ')
    .replace(/[^a-z0-9+]+/g, ' ')
    .trim();

  if (!clean) return [];

  const rawTokens = clean.split(/\s+/).filter(Boolean);
  const tokens = [];

  for (let i = 0; i < rawTokens.length; i += 1) {
    const t = rawTokens[i];
    if (STOP_WORDS.has(t) && !/^m?\d{3,4}$/.test(t)) continue;
    tokens.push(t);
    if (i + 1 < rawTokens.length) {
      const next = rawTokens[i + 1];
      if (!STOP_WORDS.has(next)) {
        tokens.push(`${t}_${next}`);
      }
    }
  }
  return tokens;
}

/**
 * Deterministic 32-bit FNV-1a hash for feature hashing into compact dense vectors.
 */
function fnv1a(str) {
  let h = 0x811c9dc5;
  for (let i = 0; i < str.length; i += 1) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

function l2NormalizeArray(vec) {
  let sumSq = 0;
  for (let i = 0; i < vec.length; i += 1) sumSq += vec[i] * vec[i];
  const norm = Math.sqrt(sumSq);
  if (norm === 0) return vec;
  return vec.map((v) => Number((v / norm).toFixed(5)));
}

function l2NormalizeSparse(sparse) {
  let sumSq = 0;
  for (const val of Object.values(sparse)) sumSq += val * val;
  const norm = Math.sqrt(sumSq);
  if (norm === 0) return sparse;
  const out = {};
  for (const [k, v] of Object.entries(sparse)) {
    out[k] = Number((v / norm).toFixed(5));
  }
  return out;
}

function dotSparse(a, b) {
  let sum = 0;
  for (const [k, v] of Object.entries(a)) {
    if (b[k] !== undefined) sum += v * b[k];
  }
  return sum;
}

function dotDense(a, b) {
  let sum = 0;
  for (let i = 0; i < a.length; i += 1) {
    sum += a[i] * b[i];
  }
  return sum;
}

/**
 * Convert catalog.json into retrieval-ready documents.
 */
function buildDocumentsFromCatalog(catalog) {
  const docs = [];
  const { company, founder, packagingAndBranding, products, faqs } = catalog;

  docs.push({
    id: 'company-overview',
    type: 'company',
    title: 'Fonestand Company, Links & Terms',
    text: [
      `${company.name} (est. ${company.established || 'Dec 25, 2016'}) official website: ${company.website}.`,
      `Brochure PDF: ${company.brochureUrl}. Price List PDF: ${company.priceListUrl}. Quote portal: ${company.quoteUrl || company.website}.`,
      `Factory address: ${company.location}. GSTIN: ${company.gstin}.`,
      `Primary WhatsApp: ${company.whatsappPrimary}, Secondary: ${company.phoneSecondary}, Email: ${company.email}.`,
      `Dispatch time: ${company.dispatchTime}. Sample policy: ${company.samplePolicy}.`,
      `GST policy: ${company.gstPolicy}. Payment terms: ${company.paymentTerms || ''}.`,
      `MOQ policy: ${company.standardMoq}. Colors: ${company.finishesAndColors || ''}.`,
    ].join(' '),
  });

  if (founder) {
    docs.push({
      id: 'founder-profile',
      type: 'founder',
      title: `Founder ${founder.name} (${founder.title})`,
      text: [
        `${founder.name} is the Founder of Fonestand (${company.aboutUrl || company.website}).`,
        founder.patents,
        founder.background,
        founder.mentorship,
        `Notable inventions: ${(founder.notableInventions || []).join('; ')}.`,
        `Social impact: ${founder.socialImpact}`,
      ].join(' '),
    });
  }

  docs.push({
    id: 'commercial-logistics-terms',
    type: 'policy',
    title: 'Payment, Shipping, Replacement & Artwork Terms',
    text: [
      `Payment: ${company.paymentTerms || ''}`,
      `Logistics: ${company.logisticsPartners || ''}`,
      `Replacement: ${company.replacementPolicy || ''}`,
      `Artwork: ${packagingAndBranding.artworkGuidelines || ''}`,
    ].join(' '),
  });

  docs.push({
    id: 'packaging-box-types',
    type: 'packaging',
    title: 'Box Types & Box Branding Options',
    text: [
      'Box Packaging Options:',
      ...packagingAndBranding.boxTypes.map((b) => `${b.name}: ${b.description} Best for: ${b.bestFor}`),
      `Box branding: ${packagingAndBranding.boxBrandingOption}`,
      `Export packing: ${packagingAndBranding.exportPacking}`,
    ].join(' '),
  });

  docs.push({
    id: 'product-branding-methods',
    type: 'branding',
    title: 'Logo Branding Methods on Stands & Boxes',
    text: [
      'Custom Logo & Branding Capabilities:',
      ...packagingAndBranding.productBrandingMethods,
      `Box branding: ${packagingAndBranding.boxBrandingOption}`,
    ].join(' '),
  });

  for (let i = 0; i < faqs.length; i += 1) {
    const f = faqs[i];
    docs.push({
      id: `faq-${i + 1}`,
      type: 'faq',
      title: f.topic,
      text: `${f.topic}: ${f.content}`,
    });
  }

  for (const p of products) {
    const details = [
      `Model ${p.sku} - ${p.name}`,
      `Category: ${p.category}`,
      `Wholesale Rate: ${p.wholesaleRate}`,
      `Standard MOQ: ${p.moq}`,
    ];
    if (p.description) details.push(`Details: ${p.description}`);
    if (p.priceListMoq) details.push(`Price List MOQ: ${p.priceListMoq}`);
    if (p.material) details.push(`Material: ${p.material}`);
    if (p.surface) details.push(`Surface Coating: ${p.surface}`);
    if (p.weight) details.push(`Weight: ${p.weight}`);
    if (p.individualBox) details.push(`Individual Box Size: ${p.individualBox}`);
    if (p.masterCarton) details.push(`Master Carton: ${p.masterCarton}`);
    if (p.url) details.push(`URL: ${p.url}`);
    details.push('Available with Normal Single-Color Box or Special Four-Color Box and custom box/stand branding.');

    docs.push({
      id: `product-${p.sku.toLowerCase()}`,
      type: 'product',
      sku: p.sku.toUpperCase(),
      title: `${p.sku}: ${p.name}`,
      text: details.join(' | '),
    });
  }

  return docs;
}

class CompactVectorStore {
  constructor(vectorFilePath) {
    this.vectorFilePath = vectorFilePath;
    this.idf = {};
    this.records = [];
    this.loaded = false;
  }

  buildFromCatalog(catalogPath) {
    const catalog = JSON.parse(fs.readFileSync(catalogPath, 'utf8'));
    const docs = buildDocumentsFromCatalog(catalog);
    const df = {};
    const docTokens = docs.map((doc) => {
      const toks = tokenize(`${doc.title} ${doc.text}`);
      const seen = new Set(toks);
      for (const t of seen) df[t] = (df[t] || 0) + 1;
      return toks;
    });

    const N = docs.length;
    const idf = {};
    for (const [term, count] of Object.entries(df)) {
      idf[term] = Number((Math.log((N + 1) / (count + 1)) + 1).toFixed(4));
    }

    const records = docs.map((doc, idx) => {
      const toks = docTokens[idx];
      const tf = {};
      for (const t of toks) tf[t] = (tf[t] || 0) + 1;

      const sparse = {};
      const dense = new Array(DENSE_DIM).fill(0);
      for (const [term, freq] of Object.entries(tf)) {
        const w = (1 + Math.log(freq)) * (idf[term] || 1);
        sparse[term] = w;
        const h = fnv1a(term);
        const bucket = h % DENSE_DIM;
        const sign = (h & 1) === 0 ? 1 : -1;
        dense[bucket] += sign * w;
      }

      return {
        id: doc.id,
        type: doc.type,
        sku: doc.sku || null,
        title: doc.title,
        text: doc.text,
        sparse: l2NormalizeSparse(sparse),
        dense: l2NormalizeArray(dense),
      };
    });

    this.idf = idf;
    this.records = records;
    this.loaded = true;

    fs.mkdirSync(path.dirname(this.vectorFilePath), { recursive: true });
    fs.writeFileSync(
      this.vectorFilePath,
      JSON.stringify({ version: 1, dim: DENSE_DIM, idf, records }),
      'utf8'
    );

    return { count: records.length, bytes: fs.statSync(this.vectorFilePath).size };
  }

  load() {
    if (!fs.existsSync(this.vectorFilePath)) return false;
    const data = JSON.parse(fs.readFileSync(this.vectorFilePath, 'utf8'));
    this.idf = data.idf || {};
    this.records = data.records || [];
    this.loaded = true;
    return true;
  }

  ensureLoaded(catalogPath) {
    if (this.loaded) return;
    if (!this.load() && catalogPath && fs.existsSync(catalogPath)) {
      this.buildFromCatalog(catalogPath);
    }
  }

  embedQuery(query) {
    const toks = tokenize(query);
    const tf = {};
    for (const t of toks) tf[t] = (tf[t] || 0) + 1;

    const sparse = {};
    const dense = new Array(DENSE_DIM).fill(0);
    for (const [term, freq] of Object.entries(tf)) {
      const w = (1 + Math.log(freq)) * (this.idf[term] || 1.2);
      sparse[term] = w;
      const h = fnv1a(term);
      const bucket = h % DENSE_DIM;
      const sign = (h & 1) === 0 ? 1 : -1;
      dense[bucket] += sign * w;
    }

    return {
      sparse: l2NormalizeSparse(sparse),
      dense: l2NormalizeArray(dense),
    };
  }

  search(query, topK = 6) {
    if (!this.loaded) return [];
    const { sparse, dense } = this.embedQuery(query);
    const upperQuery = String(query || '').toUpperCase();
    const skuMentions = new Set(upperQuery.match(/\b(M\d{3}|L360-[WB]|SS-F3|666)\b/g) || []);

    const scored = this.records.map((rec) => {
      const sparseScore = dotSparse(sparse, rec.sparse);
      const denseScore = dotDense(dense, rec.dense);
      let score = sparseScore * 0.75 + Math.max(0, denseScore) * 0.25;
      if (rec.sku && skuMentions.has(rec.sku)) {
        score += 1.0;
      }
      return {
        id: rec.id,
        type: rec.type,
        sku: rec.sku,
        title: rec.title,
        text: rec.text,
        score: Number(score.toFixed(4)),
      };
    });

    scored.sort((a, b) => b.score - a.score);
    return scored.slice(0, topK);
  }
}

module.exports = {
  CompactVectorStore,
  tokenize,
  buildDocumentsFromCatalog,
};
