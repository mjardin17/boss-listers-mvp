// Sale drafts for one card. Approving marks the wording as approved; it does not post anything.
import { useEffect, useState } from "react";
import css from "./CardBatch.module.css";

function Draft({ draft, disabled, send }) {
  const [title, setTitle] = useState(draft.title);
  const [description, setDescription] = useState(draft.description);
  useEffect(() => { setTitle(draft.title); setDescription(draft.description); }, [draft.title, draft.description]);
  const changed = title !== draft.title || description !== draft.description;
  return (
    <div className={css.draft}>
      <label className={css.field}><span>Title</span><input value={title} disabled={disabled} onChange={(event) => setTitle(event.target.value)} /></label>
      <label className={css.field}><span>Description</span><textarea rows={8} value={description} disabled={disabled} onChange={(event) => setDescription(event.target.value)} /></label>
      {draft.outdated && <p className={css.warn}>The card details changed after you edited this wording. Check it still matches.</p>}
      <p className={css.note}>
        {draft.price ? `Price $${draft.price.toFixed(2)}. ` : ""}
        {draft.missing.length ? `Still needs ${draft.missing.join(" and ")}.` : draft.status === "approved" ? "Approved. Not posted." : "Waiting for your approval."}
      </p>
      <div className={css.draftButtons}>
        {changed && <button type="button" disabled={disabled} onClick={() => send({ editDraft: { site: draft.site, title, description } })}>Save wording</button>}
        {!changed && draft.status !== "approved" && <button type="button" disabled={disabled || draft.missing.length > 0} onClick={() => send({ approveDraft: draft.site })}>Approve {draft.label} draft</button>}
      </div>
    </div>
  );
}

export default function CardDrafts({ drafts, disabled, send }) {
  const sites = Object.values(drafts);
  const [open, setOpen] = useState(sites[0].site);
  return (
    <section className={css.drafts} aria-label="Sale drafts">
      <div className={css.tabs} role="group" aria-label="Site">
        {sites.map((draft) => (
          <button key={draft.site} type="button" aria-current={open === draft.site ? "true" : undefined} onClick={() => setOpen(draft.site)}>
            {draft.label} {draft.status === "approved" && <span>Approved</span>}
          </button>
        ))}
      </div>
      <Draft key={open} draft={drafts[open]} disabled={disabled} send={send} />
    </section>
  );
}
