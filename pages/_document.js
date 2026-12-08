import NextDocument, { Html, Head, Main, NextScript } from "next/document";

// /research installs as its own phone app ("Scout": opens straight into the product checker, with a Scan barcode shortcut).
// The manifest has to be in the first <link rel="manifest"> the browser sees, so it is chosen here, per page, not in the page.
function pwaFor(page) {
  if (page === "/research") return { manifest: "/manifest-research.json", touchIcon: "/research-apple-touch.png", title: "Scout", theme: "#0c121c" };
  return { manifest: "/manifest.json", touchIcon: "/apple-touch-icon.png", title: "Boss Listers", theme: "#111827" };
}

export default class Document extends NextDocument {
  render() {
    const pwa = pwaFor(this.props.__NEXT_DATA__ && this.props.__NEXT_DATA__.page);
    return (
    <Html lang="en">
      <Head>
        <meta charSet="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        <meta name="theme-color" content={pwa.theme} />
        <meta name="description" content="Multi-marketplace reseller listing dashboard" />
        <meta name="apple-mobile-web-app-capable" content="yes" />
        <meta name="apple-mobile-web-app-title" content={pwa.title} />
        <meta name="apple-mobile-web-app-status-bar-style" content="black-translucent" />
        <link rel="manifest" href={pwa.manifest} />
        <link rel="icon" href="/favicon.ico" />
        <link rel="apple-touch-icon" href={pwa.touchIcon} />
      </Head>
      <body>
        <Main />
        <NextScript />
        <script
          dangerouslySetInnerHTML={{
            __html: `
              if ('serviceWorker' in navigator) {
                navigator.serviceWorker.register('/sw.js').catch(() => {});
              }
            `,
          }}
        />
      </body>
    </Html>
    );
  }
}
