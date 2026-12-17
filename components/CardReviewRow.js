// One scanned card in the review queue.
import { useEffect, useState } from "react";
import CardDrafts from "./CardDrafts";
import css from "./CardBatch.module.css";

const CONFIDENCE = { high: "High confidence", medium: "Medium confidence", low: "Low confidence", picked: "You picked this", typed: "You typed this" };
const CONDITIONS = ["Near Mint", "Lightly Played", "Moderately Played", "Heavily Played", "Damaged"];
const money = (value) => Number(value).toLocaleString("en-US", { style: "currency", currency: "USD" });

/** The official picture. TCGplayer first, because TCGdex's picture server is often slow or down. */
function MatchPicture({ choice }) {
  const spare = choice.finishes.find((finish) => finish.productId)?.productId;
  const sources = [spare && `https://tcgplayer-cdn.tcgplayer.com/product/${spare}_in_1000x1000.jpg`, choice.image].filter(Boolean);
  const [at, setAt] = useState(0);
  if (!sources[at]) return <span className={css.noPicture}>No picture</span>;
  return <img src={sources[at]} alt={`${choice.name}, ${choice.set}`} loading="lazy" onError={() => setAt(at + 1)} />;
}

function Field({ label, value, onSave, disabled, ...input }) {
  const [text, setText] = useState(value ?? "");
  useEffect(() => setText(value ?? ""), [value]);
  const save = () => { if (String(text).trim() !== String(value ?? "")) onSave(String(text).trim()); };
  return (
    <label className={css.field}>
      <span>{label}</span>
      <input {...input} value={text} disabled={disabled} onChange={(event) => setText(event.target.value)} onBlur={save}
        onKeyDown={(event) => { if (event.key === "Enter") event.currentTarget.blur(); }} />
    </label>
  );
}

function noSuggestion(card) {
  if (!card.fields.player) return "No suggestion until the card is known.";
  if (card.fields.scan.evidence?.seen?.specialStamp) return "No suggestion: this card looks stamped, and the only price found is for the plain card.";
  return card.fields.variant ? "TCGplayer has no price for this version." : "Pick the version to see a suggestion.";
}

function Price({ card, disabled, send }) {
  const { suggestion } = card;
  return (
    <div className={css.price}>
      <Field label="Your price ($)" inputMode="decimal" placeholder="Blank" value={card.price ?? ""} disabled={disabled} onSave={(price) => send({ price })} />
      {suggestion ? (
        <div className={css.suggestion}>
          <p><b>{money(suggestion.amount)}</b> suggested for {suggestion.version}</p>
          <small>{suggestion.source}</small>
          <button type="button" disabled={disabled} onClick={() => send({ useSuggestion: true })}>Use suggestion</button>
        </div>
      ) : <p className={css.note}>{noSuggestion(card)}</p>}
      <p className={css.note}>eBay sold prices: turned off</p>
    </div>
  );
}

export default function CardReviewRow({ card, busy, onChange, onIdentify }) {
  const { fields } = card;
  const { scan } = fields;
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const disabled = busy || saving;
  const picked = scan.choices.find((choice) => choice.id === scan.pickedId);
  const finishes = picked?.finishes || [];

  async function send(patch) {
    setSaving(true);
    setError("");
    try { await onChange(card.id, patch); } catch (problem) { setError(problem.message); } finally { setSaving(false); }
  }

  const name = fields.player || (busy ? "Reading this card" : "Not identified");
  return (
    <li className={css.row} aria-busy={disabled}>
      {card.frontImageUrl
        ? <a className={css.crop} href={card.frontImageUrl} target="_blank" rel="noreferrer"><img src={card.frontImageUrl} alt={`Your photo of ${name}`} /></a>
        : <span className={css.crop}>Picture not available</span>}

      <div className={css.facts}>
        <div className={css.name}>
          <h3>{name}</h3>
          {scan.confidence && <span className={css.confidence} data-level={scan.confidence}>{CONFIDENCE[scan.confidence]}</span>}
        </div>
        <dl>
          {[["Set", fields.set], ["Number", fields.cardNumber], ["Rarity", fields.rarity], ["Version", fields.variant]].map(([label, value]) => (
            <div key={label}><dt>{label}</dt><dd data-blank={value ? undefined : ""}>{value || "Blank"}</dd></div>
          ))}
        </dl>
        {scan.flags.length > 0 && card.needsReview && <ul className={css.flags} aria-label="Check these">{scan.flags.map((flag) => <li key={flag.code}>{flag.text}</li>)}</ul>}
        {scan.brainHint && card.needsReview && (
          <p className={css.note} role="status">
            <strong>{scan.brainHint.message}:</strong>{" "}
            {[scan.brainHint.suggested?.name, scan.brainHint.suggested?.set, scan.brainHint.suggested?.number, scan.brainHint.suggested?.variant].filter(Boolean).join(" · ")}
          </p>
        )}

        {!picked && scan.choices.length > 0 && (
          <fieldset className={css.choices} disabled={disabled}>
            <legend>Which one is it?</legend>
            {scan.choices.map((choice) => (
              <button key={choice.id} type="button" onClick={() => send({ pickId: choice.id })}>
                <MatchPicture choice={choice} /><b>{choice.set}</b><span>{choice.name} {choice.number}</span>
              </button>
            ))}
          </fieldset>
        )}

        <div className={css.controls}>
          {finishes.length > 1 && (
            <label className={css.field}><span>Version</span>
              <select value={fields.variant || ""} disabled={disabled} onChange={(event) => send({ variant: event.target.value })}>
                <option value="" disabled>Pick the version</option>
                {finishes.map((finish) => <option key={finish.label} value={finish.label}>{finish.label}{finish.market && (finish.special || !scan.evidence?.seen?.specialStamp) ? `, TCGplayer ${money(finish.market)}` : ""}</option>)}
              </select>
            </label>
          )}
          <label className={css.field}><span>Condition</span>
            <select value={fields.conditionNotes || ""} disabled={disabled} onChange={(event) => send({ condition: event.target.value })}>
              <option value="">Not set</option>
              {CONDITIONS.map((condition) => <option key={condition}>{condition}</option>)}
            </select>
          </label>
          <Field label="Copies" type="number" min="1" value={card.onHand} disabled={disabled} onSave={(count) => send({ onHand: Number(count) })} />
        </div>

        <details className={css.byHand}>
          <summary>Type the card details</summary>
          <div className={css.controls}>
            <Field label="Name" value={fields.player} disabled={disabled} onSave={(player) => send({ player })} />
            <Field label="Set" value={fields.set} disabled={disabled} onSave={(set) => send({ set })} />
            <Field label="Number" value={fields.cardNumber} disabled={disabled} onSave={(cardNumber) => send({ cardNumber })} />
          </div>
        </details>
      </div>

      <div className={css.decide}>
        <Price card={card} disabled={disabled} send={send} />
        {card.needsReview ? (
          <>
            <button type="button" className={css.confirm} disabled={disabled} onClick={() => send({ confirm: true })}>Card is right</button>
            <button type="button" className={css.quiet} disabled={disabled} onClick={() => onIdentify(card.id)}>{busy ? "Reading" : "Identify again"}</button>
          </>
        ) : (
          <label className={css.sale}>
            <input type="checkbox" checked={scan.forSale} disabled={disabled} onChange={(event) => send({ forSale: event.target.checked })} />
            Write sale drafts for this card
          </label>
        )}
        {error && <p className={css.error} role="alert">{error}</p>}
      </div>

      {scan.forSale && scan.drafts && <CardDrafts drafts={scan.drafts} disabled={disabled} send={send} />}
    </li>
  );
}
