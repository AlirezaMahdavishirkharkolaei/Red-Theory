import { adminLang, adminT } from "@/lib/admin-i18n";
import { requireUser } from "@/lib/auth";
import { parseJson } from "@/lib/db";
import { formatDate } from "@/lib/i18n/format";
import { gazetteHealth, listGazette } from "@/lib/data/gazette";
import { KIND_LABEL, type GazetteItem } from "@/lib/gazette-core";
import { AdminPage, Table, small, td } from "@/components/admin/ui";
import { ActionButton } from "@/components/admin/ActionForm";
import { Badge } from "@/components/ui/misc";
import { checkGazetteNow, retryGazette } from "@/app/(system)/admin/actions";

export default async function Gazette() {
  await requireUser(["admin", "lawyer"], "/admin/login");
  const [t, lang, health, rows] = await Promise.all([adminT(), adminLang(), gazetteHealth(), listGazette()]);
  return (
    <AdminPage
      title={t("Official Gazette")}
      lead={t("New issues are read hourly from 05:00 to 17:00 UTC. Legal changes are e-mailed with a link to the official PDF.")}
      actions={<ActionButton action={checkGazetteNow} variant="gold">{t("Check now")}</ActionButton>}
    >
      <div className="flex flex-wrap items-center gap-3 text-ui-sm text-ivory-muted">
        <Badge tone={!health ? "muted" : health.ok ? "success" : "danger"}>{t(!health ? "Not checked yet" : health.ok ? "Site reachable" : "Site not reachable")}</Badge>
        {health && <span>{formatDate(health.checkedAt, lang, true)}</span>}
        {health?.error && <span className="break-words">{health.error}</span>}
      </div>
      <Table head={["Issue", "Legal changes", "E-mailed to"].map(t)} empty={rows.length ? undefined : t("No issues found yet.")}>
        {rows.map((r) => {
          const items = parseJson<GazetteItem[]>(r.items, []);
          const sent = parseJson<string[]>(r.sent_to, []);
          return (
            <tr key={r.id}>
              <td className={`${td} whitespace-nowrap`}>
                <a href={r.url} target="_blank" rel="noreferrer" className="text-gold-light hover:underline">{r.no}/{r.year} ↗</a>
                {r.published_on && <span className="block text-ui-sm text-ivory-muted">{r.published_on}</span>}
              </td>
              <td className={`${td} max-w-2xl`}>
                {r.status === "failed" ? (
                  <form action={retryGazette} className="flex flex-wrap items-center gap-3">
                    <input type="hidden" name="id" value={r.id} />
                    <Badge tone="danger">{t("Could not be read")}</Badge>
                    <button className={small}>{t("Try again")}</button>
                  </form>
                ) : r.status !== "done" ? (
                  <Badge tone="muted">{t("Waiting to be read")}</Badge>
                ) : items.length === 0 ? (
                  <span className="text-ivory-muted">{t("No legal changes")}</span>
                ) : (
                  <ul className="space-y-3">
                    {items.map((i, n) => (
                      <li key={n}>
                        <a href={`${r.url}${i.page ? `#page=${i.page}` : ""}`} target="_blank" rel="noreferrer" className="hover:text-gold-light">{i.title}</a>
                        <span className="block text-ui-sm text-ivory-muted">{KIND_LABEL[i.kind]}{i.number ? ` · ${i.number}` : ""}</span>
                        <span className="block text-ui-sm text-ivory-muted">{i.summary}</span>
                      </li>
                    ))}
                  </ul>
                )}
                {r.error && <span className="mt-2 block break-words text-ui-sm text-danger">{r.error}</span>}
              </td>
              <td className={`${td} text-ui-sm`}>
                {sent.length ? sent.join(", ") : "—"}
                {r.mail_error && <span className="mt-1 block break-words text-danger">{r.mail_error}</span>}
              </td>
            </tr>
          );
        })}
      </Table>
    </AdminPage>
  );
}
