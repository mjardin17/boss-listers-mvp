// pages/post-checker.js
// The post checker page. It only mounts the report; all checks and the retry
// rules live on the server (lib/postChecker).

import Head from "next/head";
import { useEffect, useState } from "react";
import { requireSession } from "../lib/clientAuth";
import PostChecker from "../components/PostChecker";

export default function PostCheckerPage() {
  const [ready, setReady] = useState(false);

  useEffect(() => {
    if (requireSession()) setReady(true);
  }, []);

  return (
    <main style={{ maxWidth: 820, margin: "24px auto", padding: "0 16px" }}>
      <Head>
        <title>Post checker · Boss Listers</title>
      </Head>
      <h1>Post checker</h1>
      <p>
        Each post is checked against the store&apos;s own API. Nothing is reposted unless you tap the post button
        for that store.
      </p>
      {ready ? <PostChecker /> : null}
    </main>
  );
}
