// pages/_app.js
import "../styles/globals.css";
import BuddyBubble from "../components/BuddyBubble";
import AppNavBar from "../components/AppNavBar";

export default function App({ Component, pageProps }) {
  return (
    <>
      <Component {...pageProps} />
      <AppNavBar />
      <BuddyBubble />
    </>
  );
}
