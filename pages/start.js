import Link from "next/link";
import Head from "next/head";

// Main screen: every seller category gets an equal tile. Nothing here is
// card-only; Card Brain is one tile among the rest.
const CATEGORIES = [
  { name: "Trading cards", note: "Pokémon, sports, MTG, graded", href: "/card-brain" },
  { name: "Diecast & toys", note: "Hot Wheels, Matchbox, figures", href: "/inventory/add-product?category=Collectibles" },
  { name: "Comics & books", note: "Comics, manga, paperbacks", href: "/inventory/add-product?category=Books" },
  { name: "Collectibles", note: "Coins, memorabilia, vintage", href: "/inventory/add-product?category=Collectibles" },
  { name: "Electronics", note: "Games, consoles, gadgets", href: "/inventory/add-product?category=Electronics" },
  { name: "Clothing", note: "Shoes, jackets, accessories", href: "/inventory/add-product?category=Clothing" },
  { name: "Home & other", note: "Anything else you sell", href: "/inventory/add-product?category=Home" },
];

const NEXT = [
  { name: "My stock", href: "/stock" },
  { name: "Orders", href: "/orders" },
  { name: "Where it sells", href: "/channels" },
  { name: "Videos", href: "/video-drafts" },
  { name: "Ask Buddy", href: "/command" },
];

const CSS = `
.st{min-height:100vh;background:#0e1411;color:#f3f1ea;font-family:system-ui,-apple-system,Segoe UI,sans-serif;padding:20px 16px 40px}
.st-in{max-width:1100px;margin:0 auto}
.st h1{font-size:clamp(2rem,6vw,3.4rem);line-height:1;letter-spacing:-.03em;margin:8px 0 10px}
.st p.sub{font-size:1.05rem;margin:0 0 26px;max-width:46ch}
.st-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:12px}
.st-tile{display:flex;flex-direction:column;justify-content:flex-end;min-height:150px;padding:18px;background:#1b2a22;color:#f3f1ea;text-decoration:none;border-radius:0;transition:transform .15s,background .15s}
.st-tile:nth-child(3n+2){background:#223528}
.st-tile:nth-child(3n){background:#17231c}
.st-tile:hover,.st-tile:focus-visible{background:#f0b429;color:#0e1411;transform:translateY(-3px);outline:none}
.st-tile b{font-size:1.5rem;letter-spacing:-.02em}
.st-tile span{margin-top:4px;font-size:.95rem}
.st h2{font-size:1.4rem;margin:34px 0 12px}
.st-row{display:flex;flex-wrap:wrap;gap:10px}
.st-row a{padding:14px 20px;background:#f3f1ea;color:#0e1411;text-decoration:none;font-weight:700}
.st-row a:hover,.st-row a:focus-visible{background:#f0b429;outline:none}
@media (prefers-reduced-motion:reduce){.st-tile{transition:none}}
`;

export default function Start() {
  return (
    <main className="st">
      <Head><title>BossListers — what are you selling?</title></Head>
      <style dangerouslySetInnerHTML={{ __html: CSS }} />
      <div className="st-in">
        <h1>What are you selling today?</h1>
        <p className="sub">Pick a category, add photos, review the draft, approve. Nothing posts without your tap.</p>
        <nav className="st-grid" aria-label="Categories">
          {CATEGORIES.map((c) => (
            <Link key={c.name} href={c.href} className="st-tile"><b>{c.name}</b><span>{c.note}</span></Link>
          ))}
        </nav>
        <h2>Then</h2>
        <div className="st-row">
          {NEXT.map((n) => <Link key={n.name} href={n.href}>{n.name}</Link>)}
        </div>
      </div>
    </main>
  );
}
