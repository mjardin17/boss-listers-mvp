"use client";

export default function DashboardError({ error }: { error: Error }) {
  return (
    <section className="rounded-lg border border-rose-400/40 bg-rose-950/40 p-5 text-rose-100" role="alert">
      <p className="font-semibold">The analytics dashboard hit an error.</p>
      <p className="mt-2">{error.message || "Something went wrong loading this page."}</p>
    </section>
  );
}
