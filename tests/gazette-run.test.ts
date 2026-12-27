import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { env } from "cloudflare:workers";

/** Runs the whole monitor against an in-memory database and a fake web. */
const sqlite = new DatabaseSync(":memory:");
type Stmt = { bind: (...a: unknown[]) => Stmt; run: () => Promise<unknown>; all: () => Promise<unknown>; first: () => Promise<unknown> };
const prepare = (sql: string, args: unknown[] = []): Stmt => {
  // node:sqlite binds ?1-style parameters by position as well.
  const go = () => sqlite.prepare(sql);
  return {
    bind: (...a) => prepare(sql, a),
    run: async () => ({ meta: { changes: Number(go().run(...(args as never[])).changes) } }),
    all: async () => ({ results: go().all(...(args as never[])) }),
    first: async () => go().get(...(args as never[])) ?? null,
  };
};
const DB = { prepare, batch: async (s: Stmt[]) => { for (const x of s) await x.run(); } };

const published = new Set<number>();
const published2027 = new Set<number>();
let siteDown = false;
let bossBlocked = true;
let aiItems: unknown[] = [];
let aiFinish = "STOP";
const mails: { to: string; subject: string; html: string }[] = [];

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-12-28T09:00:00Z") });
  Object.assign(env, { DB, GEMINI_API_KEY: "k", RESEND_API_KEY: "r", SITE_URL: "https://redtheorync.com" });
  vi.stubGlobal("fetch", async (input: string, init?: RequestInit) => {
    const url = String(input);
    if (url.includes("basimevi.gov.ct.tr")) {
      if (siteDown) throw new Error("connection failed");
      const [, y, n] = url.match(/\/(\d{4})\/(\d+)\.pdf/)?.map(Number) ?? [];
      return (y === 2027 ? published2027 : published).has(n) ? new Response("%PDF-1.7 test") : new Response("<html>not found</html>", { status: n ? 404 : 200 });
    }
    if (url.includes("/upload/v1beta/files")) return new Response("{}", { headers: { "x-goog-upload-url": "https://up.test/1" } });
    if (url.startsWith("https://up.test")) return Response.json({ file: { name: "files/1", uri: "u", state: "ACTIVE" } });
    if (url.includes(":generateContent"))
      return Response.json({ candidates: [{ finishReason: aiFinish, content: { parts: [{ text: JSON.stringify({ issue_no: 1, published_on: "2026-12-28", items: aiItems }) }] } }] });
    if (url.includes("resend.com")) {
      const m = JSON.parse(String(init?.body));
      if (bossBlocked && m.to[0] === "boss@example.com") return Response.json({ message: "verify a domain" }, { status: 403 });
      mails.push({ to: m.to[0], subject: m.subject, html: m.html });
      return Response.json({ id: "1" });
    }
    return Response.json({});
  });
});
afterEach(() => vi.useRealTimers());

it("reads new issues, e-mails changes once, retries blocked mail and raises alerts", async () => {
  const { runGazette, listGazette } = await import("@/lib/data/gazette");
  const { setSettings } = await import("@/lib/settings");
  await setSettings({ boss_email: "boss@example.com", owner_email: "owner@example.com", gazette_recipients: "" });
  const law = { kind: "yasa", number: "60/2026", title: "Şirketler (Değişiklik) Yasası", amendment: true, amends: "Fasıl 113", summary: "Özet", changes: [], effective: "", page: 2 };

  // First run: starts at the latest issue only.
  for (let n = 1; n <= 260; n++) published.add(n);
  aiItems = [law];
  expect(await runGazette()).toMatchObject({ added: 1, read: 1, sent: 1 });
  expect((await listGazette()).map((r) => r.no)).toEqual([260]);
  expect(mails.map((m) => m.to)).toEqual(["owner@example.com"]);
  expect((await listGazette())[0].mail_error).toContain("boss@example.com");

  // Once mail to the partner works, only the partner gets the waiting message.
  bossBlocked = false;
  expect(await runGazette()).toMatchObject({ added: 0, read: 0, sent: 1 });
  expect(mails[1]).toMatchObject({ to: "boss@example.com" });
  expect(mails[1].html).toContain("https://basimevi.gov.ct.tr/Portals/6/2026/260.pdf#page=2");
  expect(await runGazette()).toMatchObject({ added: 0, read: 0, sent: 0 });

  // Out of order: 262 appears before 261. No legal change, so no e-mail.
  aiItems = [];
  published.add(262);
  expect(await runGazette()).toMatchObject({ added: 1, read: 1, sent: 0 });
  aiItems = [{ ...law, kind: "tasari" }];
  published.add(261);
  expect(await runGazette()).toMatchObject({ added: 1, read: 1, sent: 0 });

  // A cut-off AI answer is retried, then reported to the owner.
  aiFinish = "MAX_TOKENS";
  published.add(263);
  for (let i = 0; i < 5; i++) await runGazette(1);
  expect((await listGazette())[0]).toMatchObject({ no: 263, status: "failed" });
  expect(mails.at(-1)).toMatchObject({ to: "owner@example.com" });
  expect(mails.at(-1)!.subject).toContain("263/2026");

  // Outage: one alert after 24 hours, not one per check.
  siteDown = true;
  const before = mails.length;
  expect((await runGazette()).error).toContain("connection failed");
  vi.setSystemTime(new Date("2026-12-29T10:00:00Z"));
  await runGazette();
  await runGazette();
  expect(mails.length).toBe(before + 1);

  // A new year starts from issue 1 while the site works again.
  siteDown = false;
  aiFinish = "STOP";
  aiItems = [law];
  published2027.add(1);
  vi.setSystemTime(new Date("2027-01-04T09:00:00Z"));
  expect(await runGazette()).toMatchObject({ added: 1, read: 1, sent: 2 });
  expect((await listGazette())[0]).toMatchObject({ year: 2027, no: 1, status: "done" });
});
