import Link from "next/link";
import Head from "next/head";

// Main screen: one action. BossListers works out the category from the photos.
const CSS = `
.st{min-height:100vh;display:flex;flex-direction:column;justify-content:center;background:#0e1411;color:#f3f1ea;font-family:system-ui,-apple-system,Segoe UI,sans-serif;padding:24px 16px}
.st h1{font-size:clamp(2.2rem,8vw,4rem);line-height:1;letter-spacing:-.03em;margin:0 0 12px}
.st p{font-size:1.1rem;margin:0 0 28px;max-width:40ch}
.st a{display:block;text-align:center;padding:34px 20px;background:#f0b429;color:#0e1411;font-size:1.8rem;font-weight:800;text-decoration:none;max-width:520px}
.st a:hover,.st a:focus-visible{background:#f3f1ea;outline:none}
`;

export default function Start() {
  return (
    <main className="st">
      <Head><title>BossListers</title></Head>
      <style dangerouslySetInnerHTML={{ __html: CSS }} />
      <h1>Add items</h1>
      <p>Take or pick photos. BossListers finds the category and drafts the listing. Nothing posts until you approve.</p>
      <Link href="/capture">Add photos</Link>
    </main>
  );
}
