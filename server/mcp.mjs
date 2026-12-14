/**
 * The MCP server (Streamable HTTP without streaming) that lets Claude and ChatGPT search Peter's
 * slides, look at them and put chosen slides in a new presentation. Every request carries an
 * OAuth access token (oauth.mjs), as in lb3.
 */
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import sharp from 'sharp';
import { fault } from './http.mjs';
import { LANGUAGES } from './lang.mjs';
import { statistics } from './stats.mjs';

const PROTOCOL_VERSIONS = ['2025-06-18', '2025-03-26', '2024-11-05'];
const INSTRUCTIONS = `Slides indexes the slides in Peter Parnes's own Google Slides presentations in Google Drive (all of them, back to the first ones in Drive).
- search_slides finds slides by words in their title, text, speaker notes or presentation name, and filters by language (sv, en, other, unknown) and by the years the presentations were made (from_year, to_year). Near-identical slides are grouped and shown once, newest first; group_size says how many versions there are.
- slide_statistics gives counts per year, when presentations were made and some curiosities.
- get_slide shows one slide's text and picture; slide_versions lists every version of it, newest first.
- set_slide_language sets the language of one or more slides by hand (it outlives later syncs); an empty language goes back to the guess.
- create_presentation puts chosen slides, as pictures, in a new Google Slides presentation in Peter's Drive and returns its link. Ask before creating one unless Peter asked for it.
- Each slide has a url that opens it in Google Slides, where it can be copied with its formatting.
- Answer Peter in Swedish unless asked otherwise.`;

const brief = s => ({
  id: s.id,
  title: s.title,
  presentation: s.presentation,
  slide: s.position + 1,
  created: s.created,
  modified: s.modified,
  language: s.lang,
  group_size: s.groupSize,
  url: s.url,
});

export function mcpServer({ store, sync, basket, imageDir }) {
  const int = (v, name) => {
    if (!Number.isInteger(v)) throw fault(400, `${name} ska vara ett heltal.`);
    return v;
  };
  const tools = [
    {
      name: 'search_slides',
      title: 'Sök slides',
      description: 'Search the slides. Empty query lists all, newest presentation first.',
      inputSchema: {
        type: 'object',
        properties: {
          query: { type: 'string', description: 'Words that must all occur (prefix match).' },
          language: { type: 'string', enum: LANGUAGES },
          presentation_id: { type: 'string' },
          from_year: { type: 'integer', description: 'Only presentations made this year or later.' },
          to_year: { type: 'integer', description: 'Only presentations made this year or earlier.' },
          grouped: { type: 'boolean', description: 'Show near-identical slides once (default true).' },
          limit: { type: 'integer', minimum: 1, maximum: 100 },
          offset: { type: 'integer', minimum: 0 },
        },
      },
      annotations: { readOnlyHint: true },
      run: args => {
        const r = store.search({
          q: args.query || '',
          lang: args.language || '',
          presentation: args.presentation_id || '',
          fromYear: args.from_year ?? null,
          toYear: args.to_year ?? null,
          grouped: args.grouped !== false,
          limit: Math.min(100, args.limit || 25),
          offset: args.offset || 0,
        });
        return { total: r.total, slides: r.slides.map(brief) };
      },
    },
    {
      name: 'slide_statistics',
      title: 'Statistik',
      description:
        'Statistics about the presentations: per year (by created date), per month, weekday and hour, and curiosities such as the busiest year, the largest presentation and the most reused slide.',
      inputSchema: { type: 'object', properties: {} },
      annotations: { readOnlyHint: true },
      run: () => statistics(store.db),
    },
    {
      name: 'list_presentations',
      title: 'Presentationer',
      description: 'The indexed presentations, newest first.',
      inputSchema: { type: 'object', properties: {} },
      annotations: { readOnlyHint: true },
      run: () => ({ presentations: store.presentations().map(({ error, ...p }) => p) }),
    },
    {
      name: 'get_slide',
      title: 'Visa slide',
      description: "One slide's text, speaker notes and picture.",
      inputSchema: {
        type: 'object',
        properties: { id: { type: 'integer' }, picture: { type: 'boolean', description: 'Default true.' } },
        required: ['id'],
      },
      annotations: { readOnlyHint: true },
      run: async args => {
        const d = store.detail(int(args.id, 'id'));
        const result = { ...brief(d), text: d.body, notes: d.notes };
        if (args.picture === false) return result;
        const row = store.get(d.id);
        const png = await sharp(await readFile(join(imageDir, row.image + '-s.webp')))
          .png()
          .toBuffer();
        return { result, image: png.toString('base64') };
      },
    },
    {
      name: 'slide_versions',
      title: 'Versioner av en slide',
      description: 'Every near-identical version of a slide, newest first.',
      inputSchema: { type: 'object', properties: { id: { type: 'integer' } }, required: ['id'] },
      annotations: { readOnlyHint: true },
      run: args => ({ versions: store.group(int(args.id, 'id')).map(brief) }),
    },
    {
      name: 'set_slide_language',
      title: 'Sätt språk på slides',
      description:
        'Set the language of one or more slides by hand. It is kept through later syncs. An empty language goes back to the automatic guess.',
      inputSchema: {
        type: 'object',
        properties: {
          slide_ids: { type: 'array', items: { type: 'integer' }, minItems: 1, maxItems: 500 },
          language: { type: 'string', enum: [...LANGUAGES, ''] },
        },
        required: ['slide_ids', 'language'],
      },
      annotations: { idempotentHint: true },
      run: args => {
        const ids = Array.isArray(args.slide_ids) ? args.slide_ids : [];
        if (!ids.length || ids.length > 500) throw fault(400, 'Ange 1–500 slides.');
        const lang = args.language ?? '';
        if (lang && !LANGUAGES.includes(lang)) throw fault(400, 'Okänt språk.');
        const changed = [];
        const missing = [];
        for (const id of ids) {
          try {
            changed.push(store.setLanguage(int(id, 'id'), lang));
          } catch (error) {
            if (error.status !== 404) throw error;
            missing.push(id);
          }
        }
        return {
          changed: changed.length,
          missing,
          slides: changed.map(s => ({ id: s.id, language: s.lang })),
        };
      },
    },
    {
      name: 'create_presentation',
      title: 'Skapa presentation av valda slides',
      description: 'A new Google Slides presentation with the chosen slides as full-page pictures, in order.',
      inputSchema: {
        type: 'object',
        properties: {
          slide_ids: { type: 'array', items: { type: 'integer' }, minItems: 1, maxItems: 100 },
          title: { type: 'string' },
        },
        required: ['slide_ids'],
      },
      run: args => basket.create({ slideIds: args.slide_ids, title: args.title }),
    },
    {
      name: 'sync_status',
      title: 'Synkstatus',
      description: 'When the index was last read from Drive, and whether a sync is running.',
      inputSchema: { type: 'object', properties: {} },
      annotations: { readOnlyHint: true },
      run: () => sync.status(),
    },
    {
      name: 'start_sync',
      title: 'Synka nu',
      description: 'Read new and changed presentations from Drive now (otherwise every night).',
      inputSchema: { type: 'object', properties: {} },
      run: () => sync.start(),
    },
  ];
  const byName = new Map(tools.map(t => [t.name, t]));

  async function call(message, context) {
    const { method, params = {} } = message;
    switch (method) {
      case 'initialize': {
        const asked = params.protocolVersion;
        return {
          protocolVersion: PROTOCOL_VERSIONS.includes(asked) ? asked : PROTOCOL_VERSIONS[0],
          capabilities: { tools: { listChanged: false } },
          serverInfo: { name: 'slides', title: 'Slides', version: '1.0.0' },
          instructions: INSTRUCTIONS,
        };
      }
      case 'ping':
        return {};
      case 'tools/list':
        return { tools: tools.map(({ run, ...t }) => t) };
      case 'tools/call': {
        const tool = byName.get(params.name);
        if (!tool) throw Object.assign(Error(`Okänt verktyg: ${params.name}`), { rpc: -32602 });
        try {
          const out = await tool.run(params.arguments ?? {}, context);
          if (out && out.image)
            return {
              content: [
                { type: 'text', text: JSON.stringify(out.result) },
                { type: 'image', data: out.image, mimeType: 'image/png' },
              ],
            };
          return { content: [{ type: 'text', text: JSON.stringify(out) }] };
        } catch (error) {
          if (!error.status) console.error(`MCP tool ${tool.name} failed:`, error);
          return {
            isError: true,
            content: [{ type: 'text', text: error.status ? error.message : 'Något gick fel på servern.' }],
          };
        }
      }
      default:
        throw Object.assign(Error(`Okänd metod: ${method}`), { rpc: -32601 });
    }
  }

  async function handle(message, context = {}) {
    if (!message || typeof message !== 'object' || message.jsonrpc !== '2.0')
      return { jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Ogiltig begäran.' } };
    if (message.method === undefined || message.id === undefined) return null;
    try {
      return { jsonrpc: '2.0', id: message.id, result: await call(message, context) };
    } catch (error) {
      return { jsonrpc: '2.0', id: message.id, error: { code: error.rpc ?? -32603, message: error.message } };
    }
  }

  return { tools, handle };
}
