import Link from "next/link";
import Head from "next/head";

// Main screen: one action, full-bleed. BossListers works out the category.
const CSS = `
.st{min-height:100vh;min-height:100dvh;display:grid;grid-template-columns:1fr 1fr;background:#0e1411;color:#f3f1ea;font-family:system-ui,-apple-system,"Segoe UI",sans-serif}
.st-copy{display:flex;flex-direction:column;justify-content:flex-end;padding:clamp(20px,4vw,56px)}
.st h1{font-size:clamp(3.4rem,11vw,9rem);line-height:.86;letter-spacing:-.05em;margin:0 0 24px;font-weight:800}
.st p{font-size:clamp(1.05rem,1.6vw,1.35rem);line-height:1.45;margin:0;max-width:30ch}
.st-link{display:inline-block;margin-top:24px;color:#f0b429;font-size:clamp(1.05rem,1.6vw,1.25rem);font-weight:700;text-decoration:none}
.st-link:hover,.st-link:focus-visible{color:#f3f1ea;text-decoration:underline;outline:none}
.st-go{display:flex;align-items:flex-end;justify-content:flex-start;padding:clamp(20px,4vw,56px);background:#f0b429;color:#0e1411;text-decoration:none;font-size:clamp(3rem,9vw,7.5rem);line-height:.9;letter-spacing:-.045em;font-weight:800;transition:background .15s}
.st-go:hover,.st-go:focus-visible{background:#f3f1ea;outline:none}
.st-go:active{background:#e0a31f}
@media (max-width:760px){.st{grid-template-columns:1fr;grid-template-rows:auto 1fr}.st-copy{padding-top:48px}.st h1{font-size:clamp(3.4rem,20vw,6rem)}}
`;

export default function Start() {
  return (
    <main className="st">
      <Head><title>BossListers</title></Head>
      <style dangerouslySetInnerHTML={{ __html: CSS }} />
      <section className="st-copy">
        <h1>Add<br />items</h1>
        <p>Pick photos of anything you sell. BossListers finds the category and drafts the listing. Nothing posts until you approve.</p>
        <Link href="/mission" className="st-link">This week&apos;s mission →</Link>
      </section>
      <Link href="/capture" className="st-go">Add photos</Link>
    </main>
  );
}
