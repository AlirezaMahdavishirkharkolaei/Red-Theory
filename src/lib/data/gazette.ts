import "server-only";
import { all, db, now, parseJson, uuid } from "@/lib/db";
import { siteUrl } from "@/lib/env";
import { audit, emailList, getSetting, getSettings, setSettings } from "@/lib/settings";
import { sendMail } from "@/lib/email/send";
import { esc, shell, toText } from "@/lib/email/layout";
import { readPdf } from "@/lib/ai/provider";
import { dayInZone } from "@/lib/time";
import { ANALYSIS_PROMPT, countChanges, findLatest, GAZETTE_ORIGIN, gazetteMail, issueUrl, parseAnalysis, parseIssueLinks, type GazetteItem } from "@/lib/gazette-core";

/**
 * Resmî Gazete monitor: finds new issues on the State Printing House site,
 * has the AI read each PDF, and e-mails the legal changes with a link.
 */

const HEADERS = { "user-agent": "RedTheory-GazetteMonitor/1.0 (+https://redtheorync.com)" };
const MAX_ATTEMPTS = 5;
const MAX_PDF = 50 * 1024 * 1024;

export interface GazetteRow {
  id: string;
  year: number;
  no: number;
  url: string;
  published_on: string | null;
  status: "pending" | "working" | "done" | "failed";
  attempts: number;
  items: string;
  changes: number;
  error: string | null;
  sent_to: string;
  mail_error: string | null;
  found_at: string;
  analysed_at: string | null;
}

export interface GazetteHealth {
  ok: boolean;
  checkedAt: string;
  downSince?: string;
  error?: string;
  alerted?: boolean;
}

export async function gazetteHealth(): Promise<GazetteHealth | null> {
  return parseJson<GazetteHealth | null>(await getSetting("_gazette_health"), null);
}

export async function listGazette(limit = 60): Promise<GazetteRow[]> {
  const database = await db();
  return all<GazetteRow>(database.prepare("SELECT * FROM gazette_issues ORDER BY year DESC, no DESC LIMIT ?").bind(limit));
}

const message = (e: unknown) => (e instanceof Error ? e.message : String(e)).slice(0, 600);

/** True when a PDF is published at `url`; throws when the site can't answer. */
async function pdfExists(url: string): Promise<boolean> {
  const res = await fetch(url, { headers: { ...HEADERS, range: "bytes=0-1023" }, signal: AbortSignal.timeout(20_000) });
  const reader = res.body?.getReader();
  try {
    if (res.status === 404 || res.status === 410) return false;
    if (!res.ok) throw new Error(`gazette site answered ${res.status}`);
    const first = await reader?.read();
    // The site can answer a missing file with an HTML page and status 200.
    return new TextDecoder("latin1").decode(first?.value?.slice(0, 1024)).includes("%PDF-");
  } finally {
    await reader?.cancel().catch(() => {});
  }
}

async function addIssue(year: number, no: number, url: string): Promise<boolean> {
  const database = await db();
  const r = await database
    .prepare("INSERT INTO gazette_issues (id, year, no, url, found_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT(year, no) DO NOTHING")
    .bind(uuid(), year, no, url, now())
    .run();
  return (r.meta?.changes ?? 0) > 0;
}

/** Records newly published issues. Monitoring starts at the latest issue on the first run. */
async function discover(): Promise<{ added: number; baseline: boolean }> {
  const database = await db();
  const today = dayInZone(new Date(), "Asia/Famagusta");
  const thisYear = Number(today.slice(0, 4));

  let links: { year: number; no: number; url: string }[] = [];
  try {
    const res = await fetch(`${GAZETTE_ORIGIN}/`, { headers: HEADERS, signal: AbortSignal.timeout(20_000) });
    if (res.ok) links = parseIssueLinks(await res.text());
    else await res.body?.cancel();
  } catch {
    /* the direct checks below decide whether the site is reachable */
  }

  const floors = parseJson<Record<string, number>>(await getSetting("_gazette_floor"), {});
  if (!Object.keys(floors).length) {
    const listed = Math.max(0, ...links.filter((l) => l.year === thisYear).map((l) => l.no));
    const latest = listed || (await findLatest((n) => pdfExists(issueUrl(thisYear, n))));
    // Outside January an empty year means the site changed, not that nothing was published.
    if (!latest && today.slice(5, 7) !== "01") throw new Error("No gazette issues found on the site — its layout may have changed");
    await setSettings({ _gazette_floor: JSON.stringify({ [thisYear]: Math.max(0, latest - 1) }) });
    if (latest) await addIssue(thisYear, latest, links.find((l) => l.year === thisYear && l.no === latest)?.url ?? issueUrl(thisYear, latest));
    return { added: latest ? 1 : 0, baseline: true };
  }

  let added = 0;
  // In January, last year's final issues can still be appearing.
  const years = today.slice(5, 7) === "01" ? [thisYear - 1, thisYear] : [thisYear];
  for (const year of years) {
    const floor = floors[year] ?? (Object.keys(floors).some((y) => Number(y) < year) ? 0 : Infinity);
    if (floor === Infinity) continue;
    const rows = await all<{ no: number }>(database.prepare("SELECT no FROM gazette_issues WHERE year = ?").bind(year));
    const known = new Set(rows.map((r) => r.no));
    for (const l of links) {
      if (l.year !== year || l.no <= floor || known.has(l.no)) continue;
      if (await addIssue(year, l.no, l.url)) added++;
      known.add(l.no);
    }
    let max = Math.max(floor, ...known);
    // Numbers published out of order: look again at the newest few gaps.
    const gaps: number[] = [];
    for (let n = max - 1; n > floor && gaps.length < 3; n--) if (!known.has(n)) gaps.push(n);
    for (const n of gaps) if (await pdfExists(issueUrl(year, n)) && (await addIssue(year, n, issueUrl(year, n)))) added++;
    // Then look past the newest one, allowing two missing numbers.
    for (let n = max + 1, tries = 0; n <= max + 3 && tries < 10; n++, tries++) {
      if (!(await pdfExists(issueUrl(year, n)))) continue;
      if (await addIssue(year, n, issueUrl(year, n))) added++;
      max = n;
    }
  }
  return { added, baseline: false };
}

/** Reads one waiting issue. Returns false when nothing is waiting. */
async function analyseNext(): Promise<boolean> {
  const database = await db();
  const stale = new Date(Date.now() - 20 * 60_000).toISOString();
  const stamp = now();
  // One statement claims the row, so a manual check and the cron never read the same issue twice.
  const row = await database
    .prepare(
      `UPDATE gazette_issues SET status = 'working', claimed_at = ?1, attempts = attempts + 1
       WHERE id = (SELECT id FROM gazette_issues WHERE attempts < ?2 AND (status = 'pending' OR (status = 'working' AND claimed_at < ?3)) ORDER BY attempts, year, no LIMIT 1)
       RETURNING *`,
    )
    .bind(stamp, MAX_ATTEMPTS, stale)
    .first<GazetteRow>();
  if (!row) return false;
  try {
    const res = await fetch(row.url, { headers: HEADERS, signal: AbortSignal.timeout(120_000) });
    if (!res.ok) throw new Error(`PDF download answered ${res.status}`);
    if (Number(res.headers.get("content-length") ?? 0) > MAX_PDF) throw new Error("PDF is larger than 50 MB");
    const pdf = await res.arrayBuffer();
    if (pdf.byteLength > MAX_PDF) throw new Error("PDF is larger than 50 MB");
    if (!new TextDecoder("latin1").decode(pdf.slice(0, 1024)).includes("%PDF-")) throw new Error("The file is not a PDF");
    const result = parseAnalysis(await readPdf(pdf, ANALYSIS_PROMPT, `This is issue ${row.no} of ${row.year}. Return the JSON object.`));
    if (result.issue_no && result.issue_no !== row.no) console.warn("gazette number mismatch", row.no, result.issue_no);
    await database
      .prepare("UPDATE gazette_issues SET status = 'done', items = ?, changes = ?, published_on = ?, error = NULL, analysed_at = ? WHERE id = ?")
      .bind(JSON.stringify(result.items), countChanges(result.items), result.published_on ?? null, now(), row.id)
      .run();
    await audit("cron", "gazette.read", "gazette", `${row.year}/${row.no}`, { changes: countChanges(result.items) });
  } catch (error) {
    const failed = row.attempts >= MAX_ATTEMPTS;
    console.error("gazette read failed", row.year, row.no, message(error));
    await database.prepare("UPDATE gazette_issues SET status = ?, error = ? WHERE id = ?").bind(failed ? "failed" : "pending", message(error), row.id).run();
    if (failed) {
      await alertOwner(
        `Resmî Gazete ${row.no}/${row.year} could not be read automatically`,
        `<p>The platform tried ${MAX_ATTEMPTS} times and could not read this issue, so any legal change in it has <strong>not</strong> been reported. Please open it and check it by hand.</p><p><a href="${esc(row.url)}">${esc(row.url)}</a></p><p>${esc(message(error))}</p>`,
      );
    }
  }
  return true;
}

async function alertOwner(title: string, body: string): Promise<boolean> {
  const s = await getSettings();
  const to = emailList(s.owner_email);
  if (!to.length) return false;
  const html = shell({ title, firm: s.firm_name || "Red Theory", body: `${body}<p><a href="${esc(await siteUrl())}/admin/gazette">Open the gazette page</a></p>` });
  return (await sendMail({ to, subject: title, html, text: toText(html) })).ok;
}

export function gazetteRecipients(s: Record<string, string>): string[] {
  const custom = emailList(s.gazette_recipients);
  return [...new Set(custom.length ? custom : [...emailList(s.boss_email), ...emailList(s.owner_email)])];
}

/** Sends unsent summaries, one message per person so one bad address can't block the others. */
async function deliver(): Promise<number> {
  const database = await db();
  const s = await getSettings();
  const recipients = gazetteRecipients(s);
  const since = new Date(Date.now() - 14 * 86_400_000).toISOString();
  const rows = await all<GazetteRow>(
    database.prepare("SELECT * FROM gazette_issues WHERE status = 'done' AND changes > 0 AND analysed_at > ? ORDER BY year, no").bind(since),
  );
  const broken = new Set<string>();
  let sent = 0;
  for (const row of rows) {
    const already = parseJson<string[]>(row.sent_to, []);
    const waiting = recipients.filter((r) => !already.includes(r) && !broken.has(r));
    if (!waiting.length) continue;
    const mail = gazetteMail(row, parseJson<GazetteItem[]>(row.items, []), s.firm_name || "Red Theory");
    let mailError: string | null = null;
    for (const to of waiting) {
      if (sent + broken.size >= 8) return sent;
      const r = await sendMail({ to, ...mail });
      if (r.ok) {
        already.push(to);
        sent++;
        await database.prepare("UPDATE gazette_issues SET sent_to = ? WHERE id = ?").bind(JSON.stringify(already), row.id).run();
      } else {
        broken.add(to);
        mailError = `${to}: ${r.error ?? "failed"}`.slice(0, 500);
      }
    }
    await database.prepare("UPDATE gazette_issues SET mail_error = ? WHERE id = ?").bind(mailError, row.id).run();
  }
  return sent;
}

export interface GazetteRun {
  added: number;
  read: number;
  sent: number;
  error?: string;
}

export async function runGazette(maxReads = 3): Promise<GazetteRun> {
  const run: GazetteRun = { added: 0, read: 0, sent: 0 };
  const before = await gazetteHealth();
  let baseline = false;
  try {
    const found = await discover();
    run.added = found.added;
    baseline = found.baseline;
    await setSettings({ _gazette_health: JSON.stringify({ ok: true, checkedAt: now() } satisfies GazetteHealth) });
  } catch (error) {
    run.error = message(error);
    const health: GazetteHealth = { ok: false, checkedAt: now(), downSince: before?.downSince ?? now(), error: run.error, alerted: before?.alerted };
    if (!health.alerted && Date.now() - Date.parse(health.downSince!) > 24 * 3600_000) {
      health.alerted = await alertOwner(
        "The Resmî Gazete site can't be reached",
        `<p>The platform has not been able to open <a href="${GAZETTE_ORIGIN}">${GAZETTE_ORIGIN}</a> for more than 24 hours. New issues are not being reported until it works again, so please check the site by hand.</p><p>${esc(run.error)}</p>`,
      );
    }
    await setSettings({ _gazette_health: JSON.stringify(health) });
  }
  // The first run can use many requests to find the latest issue; read it on its own.
  for (const limit = baseline ? 1 : maxReads; run.read < limit && (await analyseNext()); ) run.read++;
  run.sent = await deliver();
  return run;
}

export async function retryIssue(id: string): Promise<void> {
  const database = await db();
  await database.prepare("UPDATE gazette_issues SET status = 'pending', attempts = 0, error = NULL WHERE id = ? AND status = 'failed'").bind(id).run();
}
