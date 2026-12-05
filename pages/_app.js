// pages/_app.js
import "../styles/globals.css";
import BuddyBubble from "../components/BuddyBubble";

export default function App({ Component, pageProps }) {
  return (
    <>
      <Component {...pageProps} />
      <BuddyBubble />
    </>
  );
}
