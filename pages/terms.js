// Public Terms of Service — required by marketplace and TikTok app review.
import Head from "next/head";
import LegalPage from "../components/LegalPage";

export default function Terms() {
  return (
    <LegalPage title="Terms of Service" updated="November 24, 2026">
      <Head><title>Terms of Service — Boss Listers</title></Head>
      <p>Boss Listers is a listing tool for resellers, run by Joshua Jardin (Jardins Outpost), New Bedford, Massachusetts, USA. By using Boss Listers you agree to these terms.</p>
      <h2>What Boss Listers does</h2>
      <p>Boss Listers helps you photograph items, write listings, make short product videos, and publish them to selling sites and social accounts that you connect yourself, such as eBay, TikTok and Facebook.</p>
      <h2>Your accounts</h2>
      <p>You connect each outside account yourself and can disconnect it at any time. Boss Listers only acts on an account after you connect it, and only to do what you ask: post or update your listings and videos.</p>
      <h2>Your content</h2>
      <p>You own your photos, listings and videos. You give Boss Listers permission to store and process them only to provide the service. You must have the right to sell the items and publish the content you post.</p>
      <h2>Third-party platforms</h2>
      <p>Your use of each connected platform is also governed by that platform's own terms, including the TikTok Terms of Service. Boss Listers is not affiliated with or endorsed by TikTok, eBay or Meta.</p>
      <h2>No warranty</h2>
      <p>Boss Listers is provided as is. We are not responsible for sales, fees, or actions taken by connected platforms.</p>
      <h2>Contact</h2>
      <p>Questions: joshua@jardinsoutpost.net</p>
    </LegalPage>
  );
}
