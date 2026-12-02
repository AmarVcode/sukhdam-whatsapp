# Fonestand WhatsApp Sales Bot (Baileys + Groq + Vector RAG)

Lightweight, Render-ready (< 400 MB) WhatsApp sales assistant for **Fonestand** (`https://fonestand.com`).

## Features
- **Baileys WhatsApp Integration**: Scan QR code directly from the web UI (`Scan & Connect WhatsApp`), with persistent multi-file auth and clean Disconnect / Logout.
- **Post-Connect Bot ON / OFF Toggle**: Switch automated replies ON or OFF anytime from the dashboard once connected.
- **Custom Start / Stop Schedule**: Configure active hours (`Start Time`, `Stop Time`, `Timezone`, `Active Days`) including overnight windows and an optional off-hours auto-reply.
- **Groq API + Compact Vector Store**:
  - 58 indexed documents covering all 50 catalog stand models, specs, MOQs, box types (**Normal Single-Color Box** & **Special Four-Color Box**), branding options, and FAQs stored in `data/vectors.json` (~190 KB).
  - Delivers `https://fonestand.com/price-list.pdf` for price list inquiries and `https://fonestand.com/brouchure.pdf` for brochure inquiries.
  - Keeps only a small bounded in-memory LRU window (max 30 active chats, 2h TTL) to avoid extra RAM/disk usage.
- **Under 400 MB Render Footprint**: Pure Node.js + Baileys + compact TF-IDF/feature-hashed vector search (no Chromium, no PyTorch/Transformers).

## Local Setup
1. Copy `.env.example` to `.env` and set `GROQ_API_KEY`.
2. Install dependencies & build vector index:
   ```bash
   npm install --omit=dev
   npm run index
   ```
3. Start the server:
   ```bash
   npm start
   ```
4. Open `http://localhost:3000` in your browser, click **Scan & Connect WhatsApp**, scan the QR code, and toggle the bot ON/OFF or set your custom schedule.

## Deploy on Render
- Blueprint included in `render.yaml` (`npm install --omit=dev && npm run index`, start command `npm start`, health check `/health`).
- Add `GROQ_API_KEY` in Render Environment Variables.
- **Note on WhatsApp Auth Persistence**: Render's free tier uses an ephemeral filesystem (so redeploying/sleeping may require re-scanning the QR code). On paid Render instances, mount a Persistent Disk at `/opt/render/project/src/auth_info` (or set `AUTH_DIR` & `DATA_DIR` to the mounted disk path) to retain your WhatsApp login across deploys.
