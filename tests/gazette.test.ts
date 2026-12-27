import { describe, expect, it } from "vitest";
import { countChanges, findLatest, gazetteMail, parseAnalysis, parseIssueLinks } from "@/lib/gazette-core";

const law = { kind: "yasa", number: "8/2026", title: "Örnek (Değişiklik) Yasası", amendment: true, amends: "Örnek Yasası", summary: "Özet <b>", changes: ["Madde 5"], effective: "Yayım tarihi", page: 3 };
const bill = { ...law, kind: "tasari", title: "Örnek Tasarı", amendment: false };

describe("gazette", () => {
  it("finds issue links, keeps the version and ignores other hosts", () => {
    const html = `<a href="/Portals/6/2026/199.pdf?ver=2026-10-07-1&amp;x=1">199</a><a href='https://basimevi.gov.ct.tr/Portals/6/2026/197.pdf'>197</a>
      <a href="/Portals/6/2026/199.pdf">again</a><a href="https://evil.example/Portals/6/2026/300.pdf">x</a><a href="/Portals/6/2026/form.pdf">f</a>`;
    expect(parseIssueLinks(html)).toEqual([
      { year: 2026, no: 199, url: "https://basimevi.gov.ct.tr/Portals/6/2026/199.pdf?ver=2026-10-07-1&x=1" },
      { year: 2026, no: 197, url: "https://basimevi.gov.ct.tr/Portals/6/2026/197.pdf" },
    ]);
  });

  it("finds the latest issue despite single gaps", async () => {
    for (const last of [0, 1, 2, 3, 64, 199, 263]) {
      expect(await findLatest(async (n) => n >= 1 && n <= last && (n === last || n % 50 !== 0))).toBe(last);
    }
  });

  it("sorts by legal weight and does not count bills", () => {
    const a = parseAnalysis("```json\n" + JSON.stringify({ issue_no: "199", published_on: "2026-10-07", items: [bill, law] }) + "\n```");
    expect(a.items.map((i) => i.kind)).toEqual(["yasa", "tasari"]);
    expect(countChanges(a.items)).toBe(1);
  });

  it("rejects an unusable answer instead of reporting no changes", () => {
    expect(() => parseAnalysis('{"issue_no":1}')).toThrow();
    expect(() => parseAnalysis('{"items":[{"kind":"yasa"}]}')).toThrow();
  });

  it("links every change to its page and escapes AI text", () => {
    const url = "https://basimevi.gov.ct.tr/Portals/6/2026/199.pdf";
    const { items } = parseAnalysis(JSON.stringify({ items: [law, bill] }));
    const m = gazetteMail({ year: 2026, no: 199, url, published_on: "2026-10-07" }, items, "Red Theory");
    expect(m.subject).toBe("Resmî Gazete 199/2026: 1 mevzuat değişikliği");
    expect(m.html).toContain(`${url}#page=3`);
    expect(m.html).toContain("7 Ekim 2026");
    expect(m.html).toContain("Özet &lt;b&gt;");
    expect(m.html).toContain("henüz yasalaşmamıştır");
  });
});
