#!/usr/bin/env node
// Забирает соревнования и результаты из TopHeats API и складывает их в data/ для сайта vesti-surfing.ru.
// Ключ берётся только из переменной окружения TOPHEATS_KEY (секрет репозитория). В файлы и логи он не попадает.
import { readFile, writeFile, mkdir, readdir, unlink } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { join } from 'node:path';

const API = 'https://topheats.ru/api/v1';
const KEY = (process.env.TOPHEATS_KEY || '').trim();
const OUT = process.env.OUT_DIR || 'data';
if (!KEY) {
  console.error('TOPHEATS_KEY не задан');
  process.exit(1);
}

const cfg = JSON.parse(await readFile('config.json', 'utf8'));
const DAY = 864e5;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let calls = 0;

async function api(path, params = {}) {
  const url = new URL(API + path);
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== null) url.searchParams.set(k, String(v));
  }
  for (let attempt = 1; attempt <= 4; attempt++) {
    if (calls++) await sleep(cfg.request_gap_ms ?? 800);
    let res;
    try {
      res = await fetch(url, {
        headers: { Authorization: `Bearer ${KEY}`, Accept: 'application/json' },
        signal: AbortSignal.timeout(30000),
      });
    } catch (e) {
      if (attempt === 4) throw new Error(`сеть: ${path}`);
      await sleep(5000 * attempt);
      continue;
    }
    if (res.ok) return (await res.json()).data;
    let code = '';
    try {
      code = (await res.json()).error?.code || '';
    } catch {}
    const retryAfter = Number(res.headers.get('retry-after'));
    if (res.status === 429 || (res.status === 403 && retryAfter)) {
      const wait = Math.min(retryAfter || 60, 120);
      console.log(`${res.status} ${path}: жду ${wait} с`);
      await sleep(wait * 1000);
      continue;
    }
    if (res.status >= 500 && attempt < 4) {
      await sleep(5000 * attempt);
      continue;
    }
    throw new Error(`${res.status} ${code} ${path}`);
  }
  throw new Error(`не удалось: ${path}`);
}

// Даты TopHeats приходят в UTC. Если время 00:00 — это просто дата; иначе переводим в местное время события.
function localDate(iso, offsetMin) {
  if (!iso) return null;
  if (/T00:00:00(\.000)?Z$/.test(iso)) return iso.slice(0, 10);
  return new Date(Date.parse(iso) + (offsetMin || 0) * 60000).toISOString().slice(0, 10);
}

// «Фамилия Имя Отчество» → «Фамилия Имя»
const shortName = (s) => (s || '').trim().split(/\s+/).slice(0, 2).join(' ');

const lower = (s) => (s || '').toLowerCase();
function isHidden(e) {
  if ((cfg.hide_ids || []).map(String).includes(String(e.id))) return true;
  if (e.status === 'cancelled') return true;
  if ((cfg.hide_words || []).some((w) => lower(e.name).includes(lower(w)))) return true;
  if ((cfg.hide_organisers || []).some((o) => lower(e.organiser?.name).includes(lower(o)))) return true;
  return false;
}
function kindOf(e) {
  const intl =
    (cfg.international_ids || []).map(String).includes(String(e.id)) ||
    (cfg.international_organisers || []).some((o) => lower(e.organiser?.name).includes(lower(o)));
  return intl ? 'Международное' : 'Национальное';
}

async function readJson(file) {
  try {
    return JSON.parse(await readFile(file, 'utf8'));
  } catch {
    return null;
  }
}
async function writeIfChanged(file, data, compareKey) {
  const old = await readJson(file);
  const same = old && JSON.stringify(old[compareKey]) === JSON.stringify(data[compareKey]);
  if (same) return false;
  await writeFile(file, JSON.stringify(data) + '\n');
  return true;
}

// 1. Список соревнований
const from = new Date(Date.now() - cfg.history_days * DAY).toISOString().slice(0, 10) + 'T00:00:00Z';
const raw = [];
for (let page = 1; ; page++) {
  const d = await api('/events', { sport_id: cfg.sport_id, locale: 'ru', from, page, limit: 100 });
  raw.push(...d.items);
  if (!d.items.length || page * d.limit >= d.total) break;
}
const events = raw.filter((e) => !isHidden(e));
console.log(`соревнований: ${raw.length}, показываем: ${events.length}`);

// 2. Результаты: идущие — каждый запуск; завершённые — один раз и затем раз в час первые несколько дней
const resDir = join(OUT, 'results');
await mkdir(resDir, { recursive: true });
const now = Date.now();
const firstRunOfHour = new Date().getUTCMinutes() < 10;
const isLive = (e) => e.status === 'live' || e.status === 'break';
const endMs = (e) => Date.parse(e.end_at || e.start_at);

const need = events
  .filter((e) => {
    if (isLive(e)) return true;
    if (e.status !== 'finish') return false;
    if (!existsSync(join(resDir, `${e.id}.json`))) return true;
    return firstRunOfHour && now - endMs(e) < cfg.refresh_finished_days * DAY;
  })
  .sort((a, b) => isLive(b) - isLive(a) || endMs(b) - endMs(a))
  .slice(0, Number(process.env.MAX_RESULTS) || cfg.max_results_per_run);

async function fetchResults(id) {
  const divisions = [];
  const max = cfg.max_rows_per_division;
  for (let page = 1; ; page++) {
    const d = await api(`/events/${id}/results`, { page, limit: 20, result_page: 1, result_limit: 100 });
    for (const dv of d.items) {
      let rows = dv.results?.items || [];
      const total = dv.results?.total || rows.length;
      for (let rp = 2; rows.length < Math.min(total, max); rp++) {
        const more = await api(`/events/${id}/results`, {
          division_id: dv.id, page: 1, limit: 20, result_page: rp, result_limit: 100,
        });
        const extra = more.items?.[0]?.results?.items || [];
        if (!extra.length) break;
        rows = rows.concat(extra);
      }
      divisions.push({
        id: String(dv.id),
        name: [dv.name, dv.discipline?.name].filter(Boolean).join(' · '),
        total,
        rows: rows.slice(0, max).map((r) => ({
          p: r.place ?? null,
          n: shortName(r.athlete?.name),
          r: r.result?.display ?? null,
        })),
      });
    }
    if (!d.items.length || page * d.limit >= d.total) break;
  }
  return divisions;
}

let changedResults = 0;
for (const e of need) {
  try {
    const divisions = await fetchResults(e.id);
    const file = join(resDir, `${e.id}.json`);
    const data = { id: String(e.id), name: e.name.trim(), url: e.url, updated: new Date().toISOString(), divisions };
    if (await writeIfChanged(file, data, 'divisions')) changedResults++;
  } catch (err) {
    console.log(`результаты ${e.id}: ${err.message}`);
  }
}
console.log(`результаты: запрошено ${need.length}, изменилось ${changedResults}`);

// Убираем файлы результатов скрытых или ушедших из окна событий
const keep = new Set(events.map((e) => `${e.id}.json`));
for (const f of await readdir(resDir)) {
  if (f.endsWith('.json') && !keep.has(f)) await unlink(join(resDir, f));
}

// 3. Итоговый список для сайта (с подиумами)
const out = [];
for (const e of events) {
  const res = await readJson(join(resDir, `${e.id}.json`));
  const podium = (res?.divisions || [])
    .map((d) => ({ d: d.name, top: d.rows.filter((r) => r.p >= 1 && r.p <= 3).sort((a, b) => a.p - b.p).map((r) => ({ p: r.p, n: r.n })) }))
    .filter((d) => d.top.length);
  out.push({
    id: String(e.id),
    name: e.name.trim(),
    start: localDate(e.start_at, e.utc_offset),
    end: localDate(e.end_at || e.start_at, e.utc_offset),
    status: e.status,
    place: e.location || null,
    org: e.organiser?.name || null,
    kind: kindOf(e),
    image: e.cover_url || null,
    url: e.url || null,
    reg: e.registration_url || null,
    results: !!res,
    podium,
  });
}
out.sort((a, b) => (b.start || '').localeCompare(a.start || ''));

const changed = await writeIfChanged(join(OUT, 'events.json'), { updated: new Date().toISOString(), events: out }, 'events');
console.log(changed ? 'events.json обновлён' : 'events.json без изменений');
