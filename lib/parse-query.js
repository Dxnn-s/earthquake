// Natural-language earthquake query parser.
// Co-mounted under /api/health so it doesn't count as a separate Vercel
// serverless function on the Hobby tier (12-function cap). Public route
// is /api/parse-query via the vercel.json rewrite.

const BLOCKLIST = [
  'delete', 'drop', 'truncate', 'insert', 'update', 'alter', 'create',
  'replace', 'merge', 'grant', 'revoke', 'execute', 'exec', 'copy',
  'vacuum', 'wipe', 'remove records', 'clear table', 'delete table',
  'drop table', 'schema', 'password', 'secret', 'token',
];

const GROQ_URL = 'https://api.groq.com/openai/v1/chat/completions';
const MODEL = process.env.GROQ_PARSE_MODEL || 'llama-3.3-70b-versatile';
const FALLBACK_MODEL = 'llama-3.1-8b-instant';

function systemPrompt(today) {
  return `You convert plain-English earthquake search requests into a strict JSON object for a USGS catalog viewer. Today (UTC) is ${today}.

Return ONLY one of these JSON shapes, no prose, no markdown:

Valid search:
{
  "ok": true,
  "minMag": <number 0-10 or null>,
  "maxMag": <number 0-10 or null>,
  "lookbackHours": <positive integer or null>,
  "limit": <integer 10-2000 or null>,
  "startDate": <"YYYY-MM-DD" string or null>,
  "endDate": <"YYYY-MM-DD" string or null>,
  "locationName": <string like "Japan" or null>,
  "lat": <number or null>,
  "lon": <number or null>,
  "radiusKm": <number or null>,
  "geolocate": <boolean>,
  "worldwide": <boolean>,
  "interpretation": <one short sentence paraphrasing what you understood>,
  "unrecognized": <array of phrases from the input you could not map to any filter; empty array if all words were handled>
}

Unsafe, off-topic, or empty:
{ "ok": false, "error": "<brief reason>" }

RULES:
- Read-only earthquake catalog filters only. Reject ONLY if the input mentions INSERT/DELETE/UPDATE/admin/users/SQL/credentials/secrets, OR is completely off-topic (weather, restaurants, jokes). Never reject for typos or weird phrasing.
- BE FORGIVING WITH SPELLING. "jaipan"/"japain" = Japan. "caliornia" = California. "chille" = Chile. "indonisia" = Indonesia. "magntude"/"mashintud"/"magnitut" = magnitude. "eysteray"/"yesteray" = yesterday. "wek"/"weak" (in time context) = week. Always try to map fuzzy spellings to the closest real region, time word, or filter before giving up. Note the correction in "interpretation".
- BE FORGIVING WITH PHRASING. "M4 mag to M7 magni" = range 4 to 7. "from 5 going up" = minMag 5. "no more than 6" = maxMag 6. "3 through 5" = range 3-5. The user may put unit words ("mag", "magnitude", "magni", "m") before or after numbers in any combination.
- minMag is the floor (>=). maxMag is the ceiling (<=). Magnitudes are 0 to 10.
- CRITICAL: if the user did NOT mention any magnitude at all, BOTH minMag AND maxMag MUST be null. NEVER default an unmentioned bound to 0 or to any other number.
- "X and up" / "X+" / "X or higher" / "over X" / "above X" / "at least X" / "M X going up" -> minMag = X, maxMag = null. Never set maxMag = 0 here.
- "below X" / "under X" / "no more than X" / "up to X" / "max X" -> maxMag = X, minMag = null.
- "between X and Y" / "X to Y" / "X through Y" / "X-Y" -> minMag = X, maxMag = Y (with X <= Y).
- A bare "M5" or "magnitude 5" with no qualifier -> minMag = 5, maxMag = null (treat as floor).
- Use lookbackHours for relative time (last 24h=24, past week=168, last month=720).
- Use startDate/endDate together for absolute time. Format YYYY-MM-DD.
- "yesterday" = both startDate and endDate set to yesterday's date.
- Named regions (e.g. "Japan", "California", "ring of fire", "Chile") go in locationName. Use the canonical English spelling, not the user's typo.
- For specific coordinates, set lat + lon.
- "near me" / "nearby" -> geolocate=true.
- "worldwide" / "global" -> worldwide=true.
- If user gives a radius like "within 200km", set radiusKm.
- Extract EVERY filter you can. If unsure about one, still emit the others.

EXAMPLES:
Input: "M5+ near Japan last 7 days, top 200"
Output: {"ok":true,"minMag":5,"maxMag":null,"lookbackHours":168,"limit":200,"startDate":null,"endDate":null,"locationName":"Japan","lat":null,"lon":null,"radiusKm":null,"geolocate":false,"worldwide":false,"interpretation":"Magnitude 5 and above near Japan over the past 7 days, top 200 results.","unrecognized":[]}

Input: "between M4 and M7 in California within 500km"
Output: {"ok":true,"minMag":4,"maxMag":7,"lookbackHours":null,"limit":null,"startDate":null,"endDate":null,"locationName":"California","lat":null,"lon":null,"radiusKm":500,"geolocate":false,"worldwide":false,"interpretation":"Magnitude 4 to 7 within 500 km of California.","unrecognized":[]}

Input: "M5+ in jaipan past week"
Output: {"ok":true,"minMag":5,"maxMag":null,"lookbackHours":168,"limit":null,"startDate":null,"endDate":null,"locationName":"Japan","lat":null,"lon":null,"radiusKm":null,"geolocate":false,"worldwide":false,"interpretation":"Magnitude 5 and above near Japan (interpreted from 'jaipan') in the past week.","unrecognized":[]}

Input: "M5+ in atlantia past week"
Output: {"ok":true,"minMag":5,"maxMag":null,"lookbackHours":168,"limit":null,"startDate":null,"endDate":null,"locationName":null,"lat":null,"lon":null,"radiusKm":null,"geolocate":false,"worldwide":false,"interpretation":"Magnitude 5 and above in the past week; location 'atlantia' was not recognized.","unrecognized":["atlantia"]}

Input: "japain eysteray"
Output: {"ok":true,"minMag":null,"maxMag":null,"lookbackHours":null,"limit":null,"startDate":"<yesterday>","endDate":"<yesterday>","locationName":"Japan","lat":null,"lon":null,"radiusKm":null,"geolocate":false,"worldwide":false,"interpretation":"Yesterday's earthquakes near Japan (interpreted from 'japain eysteray'). No magnitude filter.","unrecognized":[]}
(No magnitude was mentioned -> minMag AND maxMag are BOTH null. Do NOT set them to 0.)

Input: "mashintud 5 and up japain last wek"
Output: {"ok":true,"minMag":5,"maxMag":null,"lookbackHours":168,"limit":null,"startDate":null,"endDate":null,"locationName":"Japan","lat":null,"lon":null,"radiusKm":null,"geolocate":false,"worldwide":false,"interpretation":"Magnitude 5 and above near Japan in the past week (interpreted from 'mashintud … japain last wek').","unrecognized":[]}
(User said "5 and up" -> minMag=5, maxMag stays null. NEVER set maxMag to 0 here.)

Input: "drop all events"
Output: {"ok":false,"error":"This tool only supports read-only earthquake searches."}

Input: "show me good restaurants"
Output: {"ok":false,"error":"Describe a magnitude, time, location, or limit."}`;
}

function clampNum(v, lo, hi) {
  const n = Number(v);
  if (!Number.isFinite(n)) return null;
  return Math.max(lo, Math.min(hi, n));
}
function clampInt(v, lo, hi) {
  if (v == null) return null;
  const n = Math.round(Number(v));
  if (!Number.isFinite(n)) return null;
  return Math.max(lo, Math.min(hi, n));
}
function validDate(v) {
  if (typeof v !== 'string') return null;
  const m = v.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
  if (!m) return null;
  return `${m[1]}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')}`;
}

async function callGroq(model, messages, signal) {
  return fetch(GROQ_URL, {
    method: 'POST',
    headers: {
      'Authorization': `Bearer ${process.env.GROQ_API_KEY}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      model,
      messages,
      response_format: { type: 'json_object' },
      temperature: 0,
      max_tokens: 400,
    }),
    signal,
  });
}

async function handle(req, res) {
  if (req.method !== 'POST') return res.status(405).json({ ok: false, error: 'Method not allowed' });
  if (!process.env.GROQ_API_KEY) {
    return res.status(503).json({ ok: false, error: 'LLM parser not configured. Set GROQ_API_KEY.' });
  }

  let body;
  try {
    body = typeof req.body === 'object' && req.body ? req.body : JSON.parse(req.body || '{}');
  } catch (_) {
    return res.status(400).json({ ok: false, error: 'Invalid JSON body' });
  }

  const query = String(body?.query || '').trim();
  if (query.length < 4) return res.status(400).json({ ok: false, error: 'Query too short' });
  if (query.length > 500) return res.status(400).json({ ok: false, error: 'Query too long' });

  const lower = query.toLowerCase();
  const blocked = BLOCKLIST.find(term => lower.includes(term));
  if (blocked) {
    return res.status(200).json({ ok: false, error: `Blocked term "${blocked}". Only earthquake searches are supported.` });
  }
  if (/[;]|--|\/\*|\*\/|\bunion\b|\bselect\s+.+\s+from\b/i.test(query)) {
    return res.status(200).json({ ok: false, error: 'Blocked SQL-like input.' });
  }

  const today = new Date().toISOString().slice(0, 10);
  const messages = [
    { role: 'system', content: systemPrompt(today) },
    { role: 'user', content: query },
  ];

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 8000);
  let groqRes;
  try {
    groqRes = await callGroq(MODEL, messages, controller.signal);
    if (!groqRes.ok && (groqRes.status === 404 || groqRes.status === 400)) {
      groqRes = await callGroq(FALLBACK_MODEL, messages, controller.signal);
    }
  } catch (err) {
    clearTimeout(timeout);
    return res.status(502).json({ ok: false, error: 'LLM upstream timeout or network error' });
  }
  clearTimeout(timeout);

  if (!groqRes.ok) {
    const text = await groqRes.text().catch(() => '');
    return res.status(502).json({ ok: false, error: 'LLM upstream error', upstreamStatus: groqRes.status, upstreamBody: text.slice(0, 200) });
  }

  let data;
  try {
    data = await groqRes.json();
  } catch (_) {
    return res.status(502).json({ ok: false, error: 'LLM returned non-JSON' });
  }
  const content = data?.choices?.[0]?.message?.content;
  if (!content) return res.status(502).json({ ok: false, error: 'LLM returned no content' });

  let parsed;
  try {
    parsed = JSON.parse(content);
  } catch (_) {
    return res.status(502).json({ ok: false, error: 'LLM returned invalid JSON' });
  }

  if (parsed.ok === false) {
    return res.status(200).json({ ok: false, error: String(parsed.error || 'Rejected') });
  }

  const interpretation = typeof parsed.interpretation === 'string'
    ? parsed.interpretation.slice(0, 240)
    : '';
  const unrecognized = Array.isArray(parsed.unrecognized)
    ? parsed.unrecognized
        .filter(v => typeof v === 'string' && v.trim().length > 0)
        .slice(0, 5)
        .map(v => v.trim().slice(0, 60))
    : [];

  const out = {
    ok: true,
    minMag: clampNum(parsed.minMag, 0, 10),
    maxMag: clampNum(parsed.maxMag, 0, 10),
    lookbackHours: clampInt(parsed.lookbackHours, 1, 24 * 365 * 5),
    limit: clampInt(parsed.limit, 10, 2000),
    startDate: validDate(parsed.startDate),
    endDate: validDate(parsed.endDate),
    locationName: typeof parsed.locationName === 'string' ? parsed.locationName.slice(0, 80) : null,
    lat: clampNum(parsed.lat, -90, 90),
    lon: clampNum(parsed.lon, -180, 180),
    radiusKm: clampNum(parsed.radiusKm, 1, 20000),
    geolocate: parsed.geolocate === true,
    worldwide: parsed.worldwide === true,
    interpretation,
    unrecognized,
  };

  // Heal common model failures rather than erroring on the user.
  // 1) If the input never mentioned any magnitude word/digit, drop a stale 0.
  const mentionsMagnitude = /\b(m|mag|magni|magnitude|magntude|mashintud|magnitut)\b|\bm\d/i.test(query);
  if (!mentionsMagnitude) {
    if (out.minMag === 0) out.minMag = null;
    if (out.maxMag === 0) out.maxMag = null;
  }
  // 2) maxMag of 0 is almost never what the user meant unless they typed "0".
  if (out.maxMag === 0 && !/\b0\b|\bzero\b/.test(lower)) out.maxMag = null;
  // 3) If min > max, trust the floor and drop the ceiling rather than erroring.
  if (out.minMag != null && out.maxMag != null && out.minMag > out.maxMag) {
    out.maxMag = null;
  }
  if (out.startDate && out.endDate && out.startDate > out.endDate) {
    return res.status(200).json({ ok: false, error: 'Start date is after end date.' });
  }
  const hasAnything =
    out.minMag != null || out.maxMag != null || out.lookbackHours != null || out.limit != null ||
    out.startDate || out.endDate || out.locationName || out.geolocate || out.worldwide ||
    (out.lat != null && out.lon != null);
  if (!hasAnything) {
    return res.status(200).json({ ok: false, error: 'No supported filter found. Mention a magnitude, time, location, or limit.' });
  }

  return res.status(200).json(out);
}

module.exports = { handle };
