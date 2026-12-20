import { Html, Head, Main, NextScript } from "next/document";

const PAGE_MANIFESTS = { "/buddy-live": "/manifest-buddy.json", "/home": "/manifest-home.json" };

export default function Document(props) {
  // One manifest per page, so each home-screen icon opens its own page.
  const manifest = PAGE_MANIFESTS[props.__NEXT_DATA__?.page] || "/manifest.json";
  return (
    <Html lang="en">
      <Head>
        <meta charSet="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        <meta name="theme-color" content="#111827" />
        <meta name="description" content="Multi-marketplace reseller listing dashboard" />
        <meta name="apple-mobile-web-app-capable" content="yes" />
        <meta name="apple-mobile-web-app-title" content="Boss Listers" />
        <meta name="apple-mobile-web-app-status-bar-style" content="black-translucent" />
        <link rel="manifest" href={manifest} />
        <link rel="icon" href="/favicon.ico" />
        <link rel="apple-touch-icon" href="/apple-touch-icon.png" />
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
